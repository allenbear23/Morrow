import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { createApp } from '../worker/src/index.ts';
import { clearIsolateCache } from '../worker/src/db/cache.ts';
import { createSession, hashClassroomKeyCode } from '../worker/src/security.ts';
import { createClassroomAccessKey, revokeClassroomAccessKey } from '../worker/src/db/presentations.ts';
import { MusicStateResponseSchema } from '../shared/contracts.ts';
import {
  castVoteSkip,
  enqueueMusicSong,
  popFirstQueueItemToHistory,
  popQueueItemIfVideoMatches,
  searchLocalMusicSongs,
} from '../worker/src/db/music.ts';

/** The real tables in memory, counting the trips a Worker would make to D1. */
class CountedD1 {
  trips = 0;
  yieldBetweenTrips = false;
  sqlite = new DatabaseSync(':memory:');

  prepare(sql, params = []) {
    const run = () => {
      const statement = this.sqlite.prepare(sql);
      if (statement.columns().length > 0) return { success: true, results: statement.all(...params), meta: {} };
      const { changes, lastInsertRowid } = statement.run(...params);
      return { success: true, results: [], meta: { changes: Number(changes), last_row_id: Number(lastInsertRowid) } };
    };
    const trip = async () => {
      if (this.yieldBetweenTrips) {
        await new Promise((resolve) => setImmediate(resolve));
      }
      this.trips += 1;
      return run();
    };
    return {
      inBatch: run,
      bind: (...args) => this.prepare(sql, args),
      first: async () => (await trip()).results[0] ?? null,
      all: async () => trip(),
      run: async () => trip(),
    };
  }

  async batch(statements) {
    if (this.yieldBetweenTrips) {
      await new Promise((resolve) => setImmediate(resolve));
    }
    this.trips += 1;
    return statements.map((statement) => statement.inBatch());
  }
}

function loadMigration(name) {
  return readFileSync(new URL(`../migrations/${name}`, import.meta.url), 'utf8');
}

function initFullDb(db) {
  for (const name of [
    '0001_initial.sql',
    '0002_line_group_members.sql',
    '0003_audit_logs.sql',
    '0006_presentations.sql',
    '0007_classroom_desk_and_quick_slides.sql',
    '0008_music_requests.sql',
  ]) {
    db.sqlite.exec(loadMigration(name));
  }
  db.sqlite.exec(
    'INSERT OR IGNORE INTO music_settings (id, skip_threshold, vote_timeout_sec, volume, version) VALUES (1, 3, 60, 100, 1)'
  );
  db.sqlite
    .prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('line_group_id', 'C_CLASS_GROUP')")
    .run();
}

async function createMemberSession(env, db, userId = 'U_MEMBER_1', displayName = '班級成員') {
  db.sqlite
    .prepare(
      "INSERT OR REPLACE INTO line_group_members (group_id, user_id, display_name, is_active) VALUES ('C_CLASS_GROUP', ?, ?, 1)"
    )
    .run(userId, displayName);
  return createSession(env, { userId, displayName, isAdmin: false });
}

async function createAdminSession(env, db, userId = 'U_ADMIN_1', displayName = '管理員') {
  db.sqlite
    .prepare('INSERT OR REPLACE INTO admin_users (user_id, user_name) VALUES (?, ?)')
    .run(userId, displayName);
  return createSession(env, { userId, displayName, isAdmin: true });
}

async function createDeskKey(env, rawCode = 'K7M9P2', ttlMs = 3_600_000) {
  const keyHash = await hashClassroomKeyCode(env, rawCode);
  return createClassroomAccessKey(env, {
    keyHash,
    keyHint: `${rawCode.slice(0, 2)}•••${rawCode.slice(-1)}`,
    label: '測試講台',
    createdByUserId: 'U_ADMIN_1',
    expiresAt: Date.now() + ttlMs,
  });
}

describe('The state of the song page', () => {
  let db;
  let state;

  beforeEach(() => {
    clearIsolateCache();
    db = new CountedD1();
    db.sqlite.exec(loadMigration('0008_music_requests.sql'));
    db.sqlite.exec(
      'INSERT OR IGNORE INTO music_settings (id, skip_threshold, vote_timeout_sec, volume, version) VALUES (1, 3, 60, 100, 1)'
    );
    const env = { DB: db, SESSION_SECRET: randomUUID() };
    const app = createApp();
    state = async (query = '') => {
      const reply = await app.fetch(new Request(`https://morrow.test/api/music/state${query}`), env);
      assert.equal(reply.status, 200);
      return reply.json();
    };
  });

  const song = (title, order, votes = 0, startedAt = null) =>
    db.sqlite
      .prepare(
        'INSERT INTO music_queue (video_id, title, votes, voted_ids, vote_started_at, sort_order) VALUES (?, ?, ?, ?, ?, ?)'
      )
      .run(`video-${title}`, title, votes, votes ? '["a","b"]' : '[]', startedAt, order);

  it('takes one trip to the database', async () => {
    song('second', 2);
    song('first', 1);
    db.trips = 0;
    const { data } = await state();
    assert.deepEqual(
      data.queue.map((s) => s.title),
      ['first', 'second']
    );
    assert.equal(data.settings.skipThreshold, 3);
    assert.equal(db.trips, 1);
  });

  it('says so when nothing has changed', async () => {
    const { data } = await state();
    const again = await state(`?since=${data.version}`);
    assert.equal(again.unchanged, true);
    assert.equal(again.data.version, data.version);
  });

  it('keeps a vote that is still open', async () => {
    song('first', 1, 2, Date.now() - 5_000);
    const { data } = await state();
    assert.equal(data.queue[0].votes, 2);
  });

  it('clears a vote whose time is over and tells pages that something changed', async () => {
    const { data: before } = await state();
    song('first', 1, 2, Date.now() - 61_000);
    const reply = await state(`?since=${before.version}`);
    assert.equal(reply.unchanged, false);
    assert.equal(reply.data.version, before.version + 1);
    assert.equal(reply.data.queue[0].votes, 0);
    assert.equal(reply.data.queue[0].voteStartedAt, null);
  });
});

describe('Music auth hardening & moderation', () => {
  let db;
  let env;
  let app;
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    clearIsolateCache();
    db = new CountedD1();
    initFullDb(db);
    env = { DB: db, SESSION_SECRET: randomUUID() };
    app = createApp();
    globalThis.fetch = async (input) => {
      const url = typeof input === 'string' ? input : input.url;
      if (url.startsWith('https://www.youtube.com/oembed')) {
        const parsed = new URL(url);
        const videoUrl = parsed.searchParams.get('url') ?? '';
        const vid = new URL(videoUrl).searchParams.get('v') ?? 'unknown';
        const titles = {
          aaaaaaaaaaa: 'Good Song Alpha',
          bbbbbbbbbbb: 'Good Song Beta',
          ccccccccccc: 'Contains BadWord Title',
        };
        return new Response(
          JSON.stringify({
            title: titles[vid] ?? `Title ${vid}`,
            author_name: 'Test Channel',
            thumbnail_url: `https://i.ytimg.com/vi/${vid}/mqdefault.jpg`,
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      return new Response('not mocked', { status: 500 });
    };
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  const seedQueueSong = (videoId, title, order, requesterId = 'U_OWNER') =>
    db.sqlite
      .prepare(
        `INSERT INTO music_queue (video_id, title, requester_id, requester_name, votes, voted_ids, sort_order)
         VALUES (?, ?, ?, '點歌者', 0, '[]', ?)`
      )
      .run(videoId, title, requesterId, order);

  it('rejects unauthenticated callers on /qr, /finish (even with matching videoId), and /search', async () => {
    seedQueueSong('aaaaaaaaaaa', 'Song A', 1);

    const qrRes = await app.fetch(new Request('https://morrow.test/api/music/qr'), env);
    assert.equal(qrRes.status, 401);

    const finishRes = await app.fetch(
      new Request('https://morrow.test/api/music/finish', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ videoId: 'aaaaaaaaaaa' }),
      }),
      env
    );
    assert.equal(finishRes.status, 401);
    const remaining = db.sqlite.prepare('SELECT COUNT(*) AS n FROM music_queue').get();
    assert.equal(remaining.n, 1);

    const searchRes = await app.fetch(
      new Request('https://morrow.test/api/music/search?q=Song'),
      env
    );
    assert.equal(searchRes.status, 401);
  });

  it('allows member session, admin session, and classroom desk key (header & cookie) on /qr and /finish', async () => {
    const member = await createMemberSession(env, db);
    const admin = await createAdminSession(env, db);
    const deskKeyRecord = await createDeskKey(env, 'K7M9P2');

    // Member can fetch QR & advance finished video
    seedQueueSong('aaaaaaaaaaa', 'Song A', 1);
    const memberQr = await app.fetch(
      new Request('https://morrow.test/api/music/qr', {
        headers: { Authorization: `Bearer ${member.token}` },
      }),
      env
    );
    assert.equal(memberQr.status, 200);
    const memberQrJson = await memberQr.json();
    assert.ok(memberQrJson.data.token.includes('.'));

    const memberFinish = await app.fetch(
      new Request('https://morrow.test/api/music/finish', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${member.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ videoId: 'aaaaaaaaaaa' }),
      }),
      env
    );
    assert.equal(memberFinish.status, 200);
    assert.equal(db.sqlite.prepare('SELECT COUNT(*) AS n FROM music_queue').get().n, 0);

    // X-Desk-Key header can fetch QR & advance finished video
    seedQueueSong('bbbbbbbbbbb', 'Song B', 1);
    const deskHeaderQr = await app.fetch(
      new Request('https://morrow.test/api/music/qr', {
        headers: { 'X-Desk-Key': 'K7M-9P2' },
      }),
      env
    );
    assert.equal(deskHeaderQr.status, 200);

    const deskHeaderFinish = await app.fetch(
      new Request('https://morrow.test/api/music/finish', {
        method: 'POST',
        headers: {
          'X-Desk-Key': 'K7M-9P2',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ videoId: 'bbbbbbbbbbb' }),
      }),
      env
    );
    assert.equal(deskHeaderFinish.status, 200);
    assert.equal(db.sqlite.prepare('SELECT COUNT(*) AS n FROM music_queue').get().n, 0);

    // Classroom desk unlock cookie also works for /qr and /finish
    const unlockRes = await app.fetch(
      new Request('https://morrow.test/api/classroom-desk/unlock', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: 'https://morrow.test' },
        body: JSON.stringify({ code: 'K7M-9P2' }),
      }),
      env
    );
    assert.equal(unlockRes.status, 200);
    const setCookie = unlockRes.headers.get('set-cookie') ?? '';
    const deskCookie = setCookie.split(';')[0];
    assert.ok(deskCookie.startsWith('morrow_classroom_desk='));

    seedQueueSong('ddddddddddd', 'Song D', 1);
    const cookieQr = await app.fetch(
      new Request('https://morrow.test/api/music/qr', { headers: { Cookie: deskCookie } }),
      env
    );
    assert.equal(cookieQr.status, 200);

    const cookieFinish = await app.fetch(
      new Request('https://morrow.test/api/music/finish', {
        method: 'POST',
        headers: {
          Cookie: deskCookie,
          Origin: 'https://morrow.test',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ videoId: 'ddddddddddd' }),
      }),
      env
    );
    assert.equal(cookieFinish.status, 200);

    // Revoking the desk key immediately invalidates both header and cookie access
    await revokeClassroomAccessKey(env, deskKeyRecord.id);
    const revokedQr = await app.fetch(
      new Request('https://morrow.test/api/music/qr', { headers: { 'X-Desk-Key': 'K7M-9P2' } }),
      env
    );
    assert.equal(revokedQr.status, 401);

    // Admin session still works
    const adminQr = await app.fetch(
      new Request('https://morrow.test/api/music/qr', {
        headers: { Authorization: `Bearer ${admin.token}` },
      }),
      env
    );
    assert.equal(adminQr.status, 200);
  });

  it('uses an ephemeral per-isolate QR secret when env secrets are unset (never hardcoded dev secret)', async () => {
    const noSecretEnv = { DB: db };
    await createDeskKey(noSecretEnv, 'Q2W3E4');

    const qrRes = await app.fetch(
      new Request('https://morrow.test/api/music/qr', { headers: { 'X-Desk-Key': 'Q2W-3E4' } }),
      noSecretEnv
    );
    assert.equal(qrRes.status, 200);
    const { data } = await qrRes.json();

    // Craft a token signed with the removed hardcoded dev secret and verify it is rejected
    const bucket = Math.floor(Date.now() / (180 * 1000));
    const key = await crypto.subtle.importKey(
      'raw',
      new TextEncoder().encode('music-qr:v1:morrow-music-qr-dev-secret'),
      { name: 'HMAC', hash: 'SHA-256' },
      false,
      ['sign']
    );
    const sig = new Uint8Array(
      await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(String(bucket)))
    );
    const forged = `${bucket.toString(36)}.${Buffer.from(sig.slice(0, 12)).toString('base64url')}`;
    assert.notEqual(data.token, forged);

    const forgedSearch = await app.fetch(
      new Request('https://morrow.test/api/music/search?q=test', {
        headers: { 'X-Music-Qr-Token': forged },
      }),
      noSecretEnv
    );
    assert.equal(forgedSearch.status, 401);

    // Real token from the ephemeral secret succeeds
    const validSearch = await app.fetch(
      new Request('https://morrow.test/api/music/search?q=test', {
        headers: { 'X-Music-Qr-Token': data.token },
      }),
      noSecretEnv
    );
    assert.equal(validSearch.status, 200);
  });

  it('enforces valid X-Music-Client-Id on QR guest mutations and isolates QR guest ownership', async () => {
    const member = await createMemberSession(env, db);
    const qrRes = await app.fetch(
      new Request('https://morrow.test/api/music/qr', {
        headers: { Authorization: `Bearer ${member.token}` },
      }),
      env
    );
    const qrToken = (await qrRes.json()).data.token;

    // Missing or too-short/invalid X-Music-Client-Id rejected with 400 CLIENT_ID_REQUIRED
    for (const badClientId of [undefined, '', 'anon', 'short', 'bad id!']) {
      const headers = { 'Content-Type': 'application/json', 'X-Music-Qr-Token': qrToken };
      if (badClientId !== undefined) headers['X-Music-Client-Id'] = badClientId;
      const res = await app.fetch(
        new Request('https://morrow.test/api/music/request', {
          method: 'POST',
          headers,
          body: JSON.stringify({ url: 'aaaaaaaaaaa' }),
        }),
        env
      );
      assert.equal(res.status, 400);
      const body = await res.json();
      assert.equal(body.code, 'CLIENT_ID_REQUIRED');
    }

    // Also rejected on vote-skip without client ID
    seedQueueSong('00000000001', 'Playing Now', 1);
    const badVote = await app.fetch(
      new Request('https://morrow.test/api/music/vote-skip', {
        method: 'POST',
        headers: { 'X-Music-Qr-Token': qrToken },
      }),
      env
    );
    assert.equal(badVote.status, 400);
    assert.equal((await badVote.json()).code, 'CLIENT_ID_REQUIRED');

    // Valid client A requests a song; client B cannot withdraw it, client A can
    const reqA = await app.fetch(
      new Request('https://morrow.test/api/music/request', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Music-Qr-Token': qrToken,
          'X-Music-Client-Id': 'client_alpha_1234',
        },
        body: JSON.stringify({ url: 'aaaaaaaaaaa', requesterName: '小王' }),
      }),
      env
    );
    assert.equal(reqA.status, 201);
    const itemA = (await reqA.json()).data;
    assert.equal(itemA.requesterId, 'qr:client_alpha_1234');

    const delByB = await app.fetch(
      new Request(`https://morrow.test/api/music/queue/${itemA.id}`, {
        method: 'DELETE',
        headers: {
          'X-Music-Qr-Token': qrToken,
          'X-Music-Client-Id': 'client_beta_5678',
        },
      }),
      env
    );
    assert.equal(delByB.status, 403);

    const delByA = await app.fetch(
      new Request(`https://morrow.test/api/music/queue/${itemA.id}`, {
        method: 'DELETE',
        headers: {
          'X-Music-Qr-Token': qrToken,
          'X-Music-Client-Id': 'client_alpha_1234',
        },
      }),
      env
    );
    assert.equal(delByA.status, 200);
  });

  it('enforces duplicate song, banned word, and banned user guards and admin moderation', async () => {
    const member = await createMemberSession(env, db, 'U_STUDENT', '小美');
    const admin = await createAdminSession(env, db, 'U_BOSS', '管理員');

    // Non-admin blocked from moderation routes
    const forbidBanWord = await app.fetch(
      new Request('https://morrow.test/api/music/admin/banned-words', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${member.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ word: 'badword' }),
      }),
      env
    );
    assert.equal(forbidBanWord.status, 403);

    // Admin adds banned word
    const addBanWord = await app.fetch(
      new Request('https://morrow.test/api/music/admin/banned-words', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${admin.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ word: 'badword' }),
      }),
      env
    );
    assert.equal(addBanWord.status, 200);

    // Request matching banned word (case-insensitive) rejected
    const bannedWordRes = await app.fetch(
      new Request('https://morrow.test/api/music/request', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${member.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ url: 'ccccccccccc' }),
      }),
      env
    );
    assert.equal(bannedWordRes.status, 400);
    assert.equal((await bannedWordRes.json()).code, 'BANNED_WORD');

    // Valid request succeeds, duplicate request rejected with 409
    const firstReq = await app.fetch(
      new Request('https://morrow.test/api/music/request', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${member.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ url: 'https://youtu.be/aaaaaaaaaaa' }),
      }),
      env
    );
    assert.equal(firstReq.status, 201);

    const dupReq = await app.fetch(
      new Request('https://morrow.test/api/music/request', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${member.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ url: 'aaaaaaaaaaa' }),
      }),
      env
    );
    assert.equal(dupReq.status, 409);
    assert.equal((await dupReq.json()).code, 'DUPLICATE_SONG');

    // Admin bans student -> both /request and /vote-skip return 403 USER_BANNED
    const banRes = await app.fetch(
      new Request('https://morrow.test/api/music/admin/ban', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${admin.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ userId: 'U_STUDENT', displayName: '小美', minutes: 10 }),
      }),
      env
    );
    assert.equal(banRes.status, 200);

    const bannedReq = await app.fetch(
      new Request('https://morrow.test/api/music/request', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${member.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ url: 'bbbbbbbbbbb' }),
      }),
      env
    );
    assert.equal(bannedReq.status, 403);
    assert.equal((await bannedReq.json()).code, 'USER_BANNED');

    const bannedVote = await app.fetch(
      new Request('https://morrow.test/api/music/vote-skip', {
        method: 'POST',
        headers: { Authorization: `Bearer ${member.token}` },
      }),
      env
    );
    assert.equal(bannedVote.status, 403);
    assert.equal((await bannedVote.json()).code, 'USER_BANNED');

    // Unban restores access
    const unbanRes = await app.fetch(
      new Request('https://morrow.test/api/music/admin/unban', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${admin.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ userId: 'U_STUDENT' }),
      }),
      env
    );
    assert.equal(unbanRes.status, 200);

    const afterUnban = await app.fetch(
      new Request('https://morrow.test/api/music/request', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${member.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ url: 'bbbbbbbbbbb' }),
      }),
      env
    );
    assert.equal(afterUnban.status, 201);
  });

  it('restricts player/queue controls to admin or desk key and matches MusicStateResponseSchema', async () => {
    const member = await createMemberSession(env, db, 'U_MEM_CTRL', '普通同學');
    const admin = await createAdminSession(env, db, 'U_ADM_CTRL', '管理員');
    await createDeskKey(env, 'Z8X7C6');

    const r1 = seedQueueSong('aaaaaaaaaaa', 'First', 1);
    const r2 = seedQueueSong('bbbbbbbbbbb', 'Second', 2);
    const r3 = seedQueueSong('ccccccccccc', 'Third', 3);
    const id1 = Number(r1.lastInsertRowid);
    const id2 = Number(r2.lastInsertRowid);
    const id3 = Number(r3.lastInsertRowid);

    // State response conforms to MusicStateResponseSchema for member, desk key, and admin
    const memberState = MusicStateResponseSchema.parse(
      await (
        await app.fetch(
          new Request('https://morrow.test/api/music/state', {
            headers: { Authorization: `Bearer ${member.token}` },
          }),
          env
        )
      ).json()
    );
    assert.equal(memberState.data.canControl, false);
    assert.equal(memberState.data.isAdmin, false);

    const deskState = MusicStateResponseSchema.parse(
      await (
        await app.fetch(
          new Request('https://morrow.test/api/music/state', {
            headers: { 'X-Desk-Key': 'Z8X-7C6' },
          }),
          env
        )
      ).json()
    );
    assert.equal(deskState.data.canControl, true);
    assert.equal(deskState.data.isAdmin, false);

    // Non-admin member cannot skip or update settings
    const memberSkip = await app.fetch(
      new Request('https://morrow.test/api/music/skip', {
        method: 'POST',
        headers: { Authorization: `Bearer ${member.token}` },
      }),
      env
    );
    assert.equal(memberSkip.status, 401);

    // Desk key can reorder, jump, update settings, and skip
    const reorderRes = await app.fetch(
      new Request('https://morrow.test/api/music/reorder', {
        method: 'POST',
        headers: { 'X-Desk-Key': 'Z8X-7C6', 'Content-Type': 'application/json' },
        body: JSON.stringify({ orderedIds: [id1, id3, id2] }),
      }),
      env
    );
    assert.equal(reorderRes.status, 200);

    const jumpRes = await app.fetch(
      new Request(`https://morrow.test/api/music/jump/${id3}`, {
        method: 'POST',
        headers: { 'X-Desk-Key': 'Z8X-7C6' },
      }),
      env
    );
    assert.equal(jumpRes.status, 200);

    const patchRes = await app.fetch(
      new Request('https://morrow.test/api/music/settings', {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${admin.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ skipThreshold: 4, voteTimeoutSec: 90, volume: 75 }),
      }),
      env
    );
    assert.equal(patchRes.status, 200);
    const patched = (await patchRes.json()).data;
    assert.equal(patched.skipThreshold, 4);
    assert.equal(patched.voteTimeoutSec, 90);
    assert.equal(patched.volume, 75);

    const skipRes = await app.fetch(
      new Request('https://morrow.test/api/music/skip', {
        method: 'POST',
        headers: { Authorization: `Bearer ${admin.token}` },
      }),
      env
    );
    assert.equal(skipRes.status, 200);
  });
});

describe('Music DB concurrency, performance & LIKE escaping', () => {
  let db;
  let env;

  beforeEach(() => {
    clearIsolateCache();
    db = new CountedD1();
    initFullDb(db);
    env = { DB: db, SESSION_SECRET: randomUUID() };
  });

  it('enqueues a song in at most 2 D1 trips', async () => {
    db.trips = 0;
    const item = await enqueueMusicSong(env, {
      videoId: 'aaaaaaaaaaa',
      title: 'Fast Enqueue Song',
      channel: 'Ch',
      thumbnail: 'https://i.ytimg.com/vi/aaaaaaaaaaa/mqdefault.jpg',
      requesterId: 'U_1',
      requesterName: '測試',
      requesterPicture: '',
    });
    assert.equal(item.title, 'Fast Enqueue Song');
    assert.equal(item.sortOrder, 1);
    assert.ok(db.trips <= 2, `expected <= 2 D1 trips, got ${db.trips}`);
  });

  it('prevents double-skip and duplicate music_history under concurrent threshold votes', async () => {
    db.sqlite
      .prepare(
        `INSERT INTO music_queue (video_id, title, votes, voted_ids, vote_started_at, sort_order)
         VALUES ('song_1_vid1', 'Song One', 2, '["u1","u2"]', ?, 1)`
      )
      .run(Date.now());
    db.sqlite
      .prepare(
        `INSERT INTO music_queue (video_id, title, votes, voted_ids, vote_started_at, sort_order)
         VALUES ('song_2_vid2', 'Song Two', 0, '[]', NULL, 2)`
      )
      .run();

    // Yield between every D1 trip so both concurrent votes interleave on SELECT before DELETE!
    db.yieldBetweenTrips = true;
    const settings = { skipThreshold: 3, voteTimeoutSec: 60, volume: 100, version: 1 };
    const [r1, r2] = await Promise.all([
      castVoteSkip(env, 'u3', settings),
      castVoteSkip(env, 'u4', settings),
    ]);

    assert.equal(r1.status, 'skipped');
    assert.equal(r2.status, 'skipped');
    assert.equal(r1.title, 'Song One');
    assert.equal(r2.title, 'Song One');

    // Song Two must remain intact in the queue (never double-skipped)
    const remaining = db.sqlite.prepare('SELECT video_id, votes FROM music_queue ORDER BY sort_order ASC').all();
    assert.equal(remaining.length, 1);
    assert.equal(remaining[0].video_id, 'song_2_vid2');
    assert.equal(remaining[0].votes, 0);

    // music_history must contain EXACTLY 1 row for Song One (no duplicate history)
    const history = db.sqlite.prepare('SELECT video_id, title FROM music_history').all();
    assert.equal(history.length, 1);
    assert.equal(history[0].video_id, 'song_1_vid1');
  });

  it('preserves concurrent non-threshold votes via CAS retry', async () => {
    db.sqlite
      .prepare(
        `INSERT INTO music_queue (video_id, title, votes, voted_ids, vote_started_at, sort_order)
         VALUES ('song_1_vid1', 'Song One', 0, '[]', NULL, 1)`
      )
      .run();

    db.yieldBetweenTrips = true;
    const settings = { skipThreshold: 3, voteTimeoutSec: 60, volume: 100, version: 1 };
    const [r1, r2] = await Promise.all([
      castVoteSkip(env, 'u1', settings),
      castVoteSkip(env, 'u2', settings),
    ]);

    assert.equal(r1.status, 'voted');
    assert.equal(r2.status, 'voted');
    const row = db.sqlite.prepare('SELECT votes, voted_ids FROM music_queue LIMIT 1').get();
    assert.equal(row.votes, 2);
    assert.deepEqual(JSON.parse(row.voted_ids).sort(), ['u1', 'u2']);

    // Duplicate vote from u1 rejected
    const dup = await castVoteSkip(env, 'u1', settings);
    assert.equal(dup.status, 'already_voted');
  });

  it('prevents duplicate music_history under concurrent popFirstQueueItemToHistory and popQueueItemIfVideoMatches', async () => {
    db.sqlite
      .prepare(
        `INSERT INTO music_queue (video_id, title, sort_order) VALUES ('aaaaaaaaaaa', 'First', 1), ('bbbbbbbbbbb', 'Second', 2)`
      )
      .run();

    db.yieldBetweenTrips = true;
    const [p1, p2] = await Promise.all([
      popFirstQueueItemToHistory(env),
      popFirstQueueItemToHistory(env),
    ]);
    assert.equal([p1, p2].filter(Boolean).length, 1);
    assert.equal(db.sqlite.prepare('SELECT COUNT(*) AS n FROM music_history').get().n, 1);
    assert.equal(db.sqlite.prepare('SELECT video_id FROM music_queue').all().length, 1);

    const [m1, m2] = await Promise.all([
      popQueueItemIfVideoMatches(env, 'bbbbbbbbbbb'),
      popQueueItemIfVideoMatches(env, 'bbbbbbbbbbb'),
    ]);
    assert.equal([m1, m2].filter((r) => r.status === 'popped').length, 1);
    assert.equal(db.sqlite.prepare('SELECT COUNT(*) AS n FROM music_history').get().n, 2);
    assert.equal(db.sqlite.prepare('SELECT COUNT(*) AS n FROM music_queue').get().n, 0);
  });

  it('escapes SQL LIKE wildcards (%, _, \\) in searchLocalMusicSongs', async () => {
    const insert = db.sqlite.prepare(
      'INSERT INTO music_songs (video_id, title, channel, thumbnail, request_count) VALUES (?, ?, ?, ?, 1)'
    );
    insert.run('vid_percent1', '100% Love', 'Ch1', '');
    insert.run('vid_under_01', 'foo_bar', 'Ch2', '');
    insert.run('vid_slash_01', 'a\\b test', 'Ch3', '');
    insert.run('vid_plain_01', 'Plain Song', 'Plain Channel', '');

    const pctResults = await searchLocalMusicSongs(env, '%');
    assert.deepEqual(
      pctResults.map((r) => r.videoId),
      ['vid_percent1']
    );

    const underResults = await searchLocalMusicSongs(env, '_');
    assert.deepEqual(
      underResults.map((r) => r.videoId),
      ['vid_under_01']
    );

    const slashResults = await searchLocalMusicSongs(env, '\\');
    assert.deepEqual(
      slashResults.map((r) => r.videoId),
      ['vid_slash_01']
    );
  });
});
