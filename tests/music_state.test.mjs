import { afterEach, beforeEach, describe, it, mock } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHmac, randomUUID } from 'node:crypto';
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

  const qrTokenFor = async (authToken) => {
    const res = await app.fetch(
      new Request('https://morrow.test/api/music/qr', {
        headers: authToken ? { Authorization: `Bearer ${authToken}` } : {},
      }),
      env
    );
    assert.equal(res.status, 200);
    return (await res.json()).data.token;
  };

  const mintGuestBadge = async (qrToken) => {
    const res = await app.fetch(
      new Request('https://morrow.test/api/music/guest', {
        method: 'POST',
        headers: qrToken ? { 'X-Music-Qr-Token': qrToken } : {},
      }),
      env
    );
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.success, true);
    return body.data;
  };

  const requestSong = (headers, url, extraBody = {}) =>
    app.fetch(
      new Request('https://morrow.test/api/music/request', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...headers },
        body: JSON.stringify({ url, ...extraBody }),
      }),
      env
    );

  const stateFor = async (headers = {}) => {
    const res = await app.fetch(new Request('https://morrow.test/api/music/state', { headers }), env);
    assert.equal(res.status, 200);
    return MusicStateResponseSchema.parse(await res.json());
  };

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

  it('restricts /qr and /finish to admin session and classroom desk key (header & cookie), rejecting regular members', async () => {
    const member = await createMemberSession(env, db);
    const admin = await createAdminSession(env, db);
    const deskKeyRecord = await createDeskKey(env, 'K7M9P2');

    // SEC-03 & SEC-02: Regular members are rejected (403) on /qr and /finish.
    seedQueueSong('aaaaaaaaaaa', 'Song A', 1);
    const memberQr = await app.fetch(
      new Request('https://morrow.test/api/music/qr', {
        headers: { Authorization: `Bearer ${member.token}` },
      }),
      env
    );
    assert.equal(memberQr.status, 403);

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
    assert.equal(memberFinish.status, 403);
    assert.equal(db.sqlite.prepare('SELECT COUNT(*) AS n FROM music_queue').get().n, 1);

    // Admin can fetch QR; /finish requires an explicit valid videoId.
    const adminQrFirst = await app.fetch(
      new Request('https://morrow.test/api/music/qr', {
        headers: { Authorization: `Bearer ${admin.token}` },
      }),
      env
    );
    assert.equal(adminQrFirst.status, 200);
    const adminQrFirstJson = await adminQrFirst.json();
    assert.ok(adminQrFirstJson.data.token.includes('.'));

    const missingVideoFinish = await app.fetch(
      new Request('https://morrow.test/api/music/finish', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${admin.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({}),
      }),
      env
    );
    assert.equal(missingVideoFinish.status, 400);
    assert.equal(db.sqlite.prepare('SELECT COUNT(*) AS n FROM music_queue').get().n, 1);

    const adminFinishFirst = await app.fetch(
      new Request('https://morrow.test/api/music/finish', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${admin.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ videoId: 'aaaaaaaaaaa' }),
      }),
      env
    );
    assert.equal(adminFinishFirst.status, 200);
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

    // The unlocked big screen submits as its stable desk identity, not a throwaway guest badge.
    const deskRequest = await app.fetch(
      new Request('https://morrow.test/api/music/request', {
        method: 'POST',
        headers: {
          Cookie: deskCookie,
          Origin: 'https://morrow.test',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ url: 'eeeeeeeeeee', requesterName: '大螢幕' }),
      }),
      env
    );
    assert.equal(deskRequest.status, 201);
    const deskItem = (await deskRequest.json()).data;
    assert.equal(deskItem.requesterId, 'desk:stage');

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

  it('requires a server-issued guest badge for QR guest mutations and isolates QR guest ownership', async () => {
    const admin = await createAdminSession(env, db);
    const qrToken = await qrTokenFor(admin.token);

    // A bare QR token (even with a self-reported client ID) can no longer mutate.
    const bareReq = await requestSong(
      { 'X-Music-Qr-Token': qrToken, 'X-Music-Client-Id': 'client_alpha_1234' },
      'aaaaaaaaaaa',
      { requesterName: '小王' }
    );
    assert.equal(bareReq.status, 401);
    assert.equal((await bareReq.json()).code, 'GUEST_TOKEN_REQUIRED');

    seedQueueSong('00000000001', 'Playing Now', 1);
    const bareVote = await app.fetch(
      new Request('https://morrow.test/api/music/vote-skip', {
        method: 'POST',
        headers: { 'X-Music-Qr-Token': qrToken, 'X-Music-Client-Id': 'client_alpha_1234' },
      }),
      env
    );
    assert.equal(bareVote.status, 401);
    assert.equal((await bareVote.json()).code, 'GUEST_TOKEN_REQUIRED');
    assert.equal(db.sqlite.prepare('SELECT COUNT(*) AS n FROM music_queue').get().n, 1);

    // A valid QR token exchanges for a server-signed badge with a random hex identity.
    const badgeA = await mintGuestBadge(qrToken);
    const badgeB = await mintGuestBadge(qrToken);
    assert.match(badgeA.guestId, /^qr:[a-f0-9]{32}$/);
    assert.match(badgeA.guestToken, /^g1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{43}$/);
    assert.notEqual(badgeA.guestId, badgeB.guestId);
    assert.ok(badgeA.expiresAt > Date.now() + 11 * 60 * 60 * 1000);
    assert.ok(badgeA.expiresAt <= Date.now() + 12 * 60 * 60 * 1000 + 1000);

    // Guest A requests a song; the response describes the caller's own item.
    const reqA = await requestSong(
      {
        'X-Music-Qr-Token': qrToken,
        'X-Music-Guest-Token': badgeA.guestToken,
        'X-Music-Client-Id': 'client_alpha_1234',
      },
      'aaaaaaaaaaa',
      { requesterName: '小王' }
    );
    assert.equal(reqA.status, 201);
    const itemA = (await reqA.json()).data;
    assert.equal(itemA.requesterId, badgeA.guestId);
    assert.equal(itemA.isMine, true);
    assert.equal(itemA.requesterName, '小王');

    // Guest B (another badge) cannot withdraw A's song; guest A can.
    const delByB = await app.fetch(
      new Request(`https://morrow.test/api/music/queue/${itemA.id}`, {
        method: 'DELETE',
        headers: { 'X-Music-Qr-Token': qrToken, 'X-Music-Guest-Token': badgeB.guestToken },
      }),
      env
    );
    assert.equal(delByB.status, 403);

    const delByA = await app.fetch(
      new Request(`https://morrow.test/api/music/queue/${itemA.id}`, {
        method: 'DELETE',
        headers: { 'X-Music-Qr-Token': qrToken, 'X-Music-Guest-Token': badgeA.guestToken },
      }),
      env
    );
    assert.equal(delByA.status, 200);
    assert.equal(db.sqlite.prepare('SELECT COUNT(*) AS n FROM music_queue').get().n, 1);
  });

  it('refuses QR-token-only mutations with client-reported IDs and gives classroom-stage no privilege', async () => {
    const admin = await createAdminSession(env, db);
    const qrToken = await qrTokenFor(admin.token);
    const seeded = seedQueueSong('aaaaaaaaaaa', 'Owned by claimed id', 1, 'qr:client_alpha_1234');

    // Create: valid QR token + self-reported IDs (including the old classroom-stage id) -> 401.
    for (const clientId of ['client_alpha_1234', 'classroom-stage']) {
      const res = await requestSong(
        { 'X-Music-Qr-Token': qrToken, 'X-Music-Client-Id': clientId },
        'bbbbbbbbbbb'
      );
      assert.equal(res.status, 401);
      assert.equal((await res.json()).code, 'GUEST_TOKEN_REQUIRED');
    }
    // Same when the QR token is supplied in the JSON body instead of the header.
    const bodyQr = await app.fetch(
      new Request('https://morrow.test/api/music/request', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Music-Client-Id': 'classroom-stage' },
        body: JSON.stringify({ url: 'bbbbbbbbbbb', qrToken }),
      }),
      env
    );
    assert.equal(bodyQr.status, 401);
    assert.equal((await bodyQr.json()).code, 'GUEST_TOKEN_REQUIRED');

    // Withdraw: claiming the owner's client ID without a badge -> 401, row untouched.
    const del = await app.fetch(
      new Request(`https://morrow.test/api/music/queue/${Number(seeded.lastInsertRowid)}`, {
        method: 'DELETE',
        headers: { 'X-Music-Qr-Token': qrToken, 'X-Music-Client-Id': 'client_alpha_1234' },
      }),
      env
    );
    assert.equal(del.status, 401);
    assert.equal((await del.json()).code, 'GUEST_TOKEN_REQUIRED');
    assert.equal(db.sqlite.prepare('SELECT COUNT(*) AS n FROM music_queue').get().n, 1);

    // Vote: classroom-stage without a badge -> 401.
    const vote = await app.fetch(
      new Request('https://morrow.test/api/music/vote-skip', {
        method: 'POST',
        headers: { 'X-Music-Qr-Token': qrToken, 'X-Music-Client-Id': 'classroom-stage' },
      }),
      env
    );
    assert.equal(vote.status, 401);
    assert.equal((await vote.json()).code, 'GUEST_TOKEN_REQUIRED');

    // State: QR token + client ID without a badge is anonymous, never classroom-stage.
    const st = await stateFor({ 'X-Music-Qr-Token': qrToken, 'X-Music-Client-Id': 'classroom-stage' });
    assert.equal(st.data.canControl, false);
    assert.equal(st.data.queue.length, 1);
    assert.equal(st.data.queue[0].requesterId, '');
    assert.equal(st.data.queue[0].isMine, false);
    assert.equal(db.sqlite.prepare('SELECT COUNT(*) AS n FROM music_queue').get().n, 1);
  });

  it('isolates guest ownership and redacts other guests identifiers in state', async () => {
    const member = await createMemberSession(env, db);
    const admin = await createAdminSession(env, db);
    const qrToken = await qrTokenFor(admin.token);
    const badgeA = await mintGuestBadge(qrToken);
    const badgeB = await mintGuestBadge(qrToken);

    // Guest A queues first, guest B second.
    const reqA = await requestSong(
      { 'X-Music-Guest-Token': badgeA.guestToken },
      'aaaaaaaaaaa',
      { requesterName: '小美' }
    );
    assert.equal(reqA.status, 201);
    const itemA = (await reqA.json()).data;
    const reqB = await requestSong(
      { 'X-Music-Guest-Token': badgeB.guestToken },
      'bbbbbbbbbbb',
      { requesterName: '小華' }
    );
    assert.equal(reqB.status, 201);
    const itemB = (await reqB.json()).data;

    db.sqlite
      .prepare('UPDATE music_queue SET requester_picture = ? WHERE id = ?')
      .run('https://example.test/avatar-a.png', itemA.id);

    // Guest A sees only their own requesterId; B and pictures are hidden.
    const stA = await stateFor({ 'X-Music-Guest-Token': badgeA.guestToken });
    assert.equal(stA.data.queue[0].id, itemA.id);
    assert.equal(stA.data.queue[0].requesterId, badgeA.guestId);
    assert.equal(stA.data.queue[0].isMine, true);
    assert.equal(stA.data.queue[0].requesterName, '小美');
    assert.equal(stA.data.queue[0].requesterPicture, '');
    assert.equal(stA.data.queue[1].id, itemB.id);
    assert.equal(stA.data.queue[1].requesterId, '');
    assert.equal(stA.data.queue[1].isMine, false);
    assert.equal(stA.data.queue[1].requesterName, '小華');

    // Guest B cannot see A's requesterId (nor A's picture) and cannot withdraw A's song.
    const stB = await stateFor({ 'X-Music-Guest-Token': badgeB.guestToken });
    assert.equal(stB.data.queue[0].requesterId, '');
    assert.equal(stB.data.queue[0].isMine, false);
    assert.equal(stB.data.queue[0].requesterPicture, '');
    assert.equal(stB.data.queue[1].requesterId, badgeB.guestId);
    assert.equal(stB.data.queue[1].isMine, true);

    // Guest B still cannot withdraw A's song: A's song is currently playing, so
    // the playing guard answers first and nothing is deleted.
    const delByB = await app.fetch(
      new Request(`https://morrow.test/api/music/queue/${itemA.id}`, {
        method: 'DELETE',
        headers: { 'X-Music-Guest-Token': badgeB.guestToken },
      }),
      env
    );
    assert.equal(delByB.status, 400);
    assert.equal((await delByB.json()).code, 'CANNOT_WITHDRAW_PLAYING');

    // And guest A cannot withdraw B's queued song: ownership is checked per badge.
    const delOtherByA = await app.fetch(
      new Request(`https://morrow.test/api/music/queue/${itemB.id}`, {
        method: 'DELETE',
        headers: { 'X-Music-Guest-Token': badgeA.guestToken },
      }),
      env
    );
    assert.equal(delOtherByA.status, 403);
    assert.equal((await delOtherByA.json()).code, 'FORBIDDEN');
    assert.equal(db.sqlite.prepare('SELECT COUNT(*) AS n FROM music_queue').get().n, 2);

    // Anonymous viewers see no requesterId and nothing flagged as theirs.
    const anon = await stateFor();
    assert.ok(anon.data.queue.every((item) => item.requesterId === '' && item.isMine === false));
    assert.ok(anon.data.queue.every((item) => item.requesterPicture === ''));
    assert.deepEqual(anon.data.queue.map((item) => item.requesterName), ['小美', '小華']);
    // An invalid guest token on the public state endpoint is simply anonymous.
    const stale = await stateFor({ 'X-Music-Guest-Token': 'g1.invalid.token' });
    assert.ok(stale.data.queue.every((item) => item.requesterId === '' && item.isMine === false));

    // Admin viewers still see full requester identifiers and pictures.
    const stAdmin = await stateFor({ Authorization: `Bearer ${admin.token}` });
    assert.equal(stAdmin.data.queue[0].requesterId, badgeA.guestId);
    assert.equal(stAdmin.data.queue[0].requesterPicture, 'https://example.test/avatar-a.png');
    assert.equal(stAdmin.data.queue[1].requesterId, badgeB.guestId);

    // Vote-skip identity: A's vote is keyed by A's badge; only A sees votedByMe.
    const voteA = await app.fetch(
      new Request('https://morrow.test/api/music/vote-skip', {
        method: 'POST',
        headers: { 'X-Music-Guest-Token': badgeA.guestToken },
      }),
      env
    );
    assert.equal(voteA.status, 200);
    assert.equal((await voteA.json()).votes, 1);
    const votedRow = db.sqlite.prepare('SELECT votes, voted_ids FROM music_queue WHERE id = ?').get(itemA.id);
    assert.equal(votedRow.votes, 1);
    assert.deepEqual(JSON.parse(votedRow.voted_ids), [badgeA.guestId]);

    const stA2 = await stateFor({ 'X-Music-Guest-Token': badgeA.guestToken });
    const stB2 = await stateFor({ 'X-Music-Guest-Token': badgeB.guestToken });
    const anon2 = await stateFor();
    assert.equal(stA2.data.queue[0].votedByMe, true);
    assert.equal(stB2.data.queue[0].votedByMe, false);
    assert.equal(anon2.data.queue[0].votedByMe, false);
  });

  it('redacts requester identifiers from history and leaderboards for everyone except admins', async () => {
    const member = await createMemberSession(env, db, 'U_MEMBER_SECRET', '班級成員');
    const admin = await createAdminSession(env, db, 'U_ADMIN_SECRET', '管理員');
    await createDeskKey(env, 'H7K2M9');
    const qrToken = await qrTokenFor(admin.token);
    const badge = await mintGuestBadge(qrToken);

    // One LINE member request and one QR guest request (both become music_users rows).
    const memberReq = await app.fetch(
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
    assert.equal(memberReq.status, 201);
    const guestReq = await requestSong(
      { 'X-Music-Guest-Token': badge.guestToken },
      'bbbbbbbbbbb',
      { requesterName: '小王' }
    );
    assert.equal(guestReq.status, 201);

    db.sqlite
      .prepare('UPDATE music_users SET picture_url = ? WHERE user_id = ?')
      .run('https://example.test/member.png', 'U_MEMBER_SECRET');

    // Move both songs to history through the classroom desk (non-admin: identifier redacted).
    for (let i = 0; i < 2; i += 1) {
      const skip = await app.fetch(
        new Request('https://morrow.test/api/music/skip', {
          method: 'POST',
          headers: { 'X-Desk-Key': 'H7K2M9' },
        }),
        env
      );
      assert.equal(skip.status, 200);
      assert.equal((await skip.json()).data.requesterId, '');
    }

    const historyRes = await app.fetch(new Request('https://morrow.test/api/music/history'), env);
    assert.equal(historyRes.status, 200);
    const anonHistoryText = await historyRes.text();
    assert.ok(!anonHistoryText.includes('U_MEMBER_SECRET'));
    assert.ok(!anonHistoryText.includes(badge.guestId));
    assert.ok(!anonHistoryText.includes('qr:'));
    const anonHistory = JSON.parse(anonHistoryText).data;
    assert.equal(anonHistory.length, 2);
    assert.ok(anonHistory.every((item) => item.requesterId === ''));
    assert.deepEqual(
      anonHistory.map((item) => item.requesterName).sort(),
      ['班級成員', '小王'].sort()
    );

    const memberHistory = await (
      await app.fetch(
        new Request('https://morrow.test/api/music/history', {
          headers: { Authorization: `Bearer ${member.token}` },
        }),
        env
      )
    ).json();
    assert.ok(memberHistory.data.every((item) => item.requesterId === ''));

    const adminHistory = await (
      await app.fetch(
        new Request('https://morrow.test/api/music/history', {
          headers: { Authorization: `Bearer ${admin.token}` },
        }),
        env
      )
    ).json();
    assert.ok(adminHistory.data.some((item) => item.requesterId === 'U_MEMBER_SECRET'));
    assert.ok(adminHistory.data.some((item) => item.requesterId === badge.guestId));

    // Leaderboards: anonymous/member see names and counts only; admin sees IDs and pictures.
    const boardRes = await app.fetch(new Request('https://morrow.test/api/music/leaderboards'), env);
    assert.equal(boardRes.status, 200);
    assert.equal(boardRes.headers.get('cache-control'), 'no-store');
    const anonBoardText = await boardRes.text();
    assert.ok(!anonBoardText.includes('U_MEMBER_SECRET'));
    assert.ok(!anonBoardText.includes('U_ADMIN_SECRET'));
    assert.ok(!anonBoardText.includes('qr:'));
    assert.ok(!anonBoardText.includes('example.test'));
    const anonBoard = JSON.parse(anonBoardText).data;
    assert.equal(anonBoard.users.length, 2);
    assert.ok(
      anonBoard.users.every((u) => u.userId === '' && u.pictureUrl === '' && u.requestCount === 1)
    );
    assert.deepEqual(
      anonBoard.users.map((u) => u.displayName).sort(),
      ['班級成員', '小王'].sort()
    );
    assert.equal(anonBoard.songs.length, 2);

    const memberBoard = await (
      await app.fetch(
        new Request('https://morrow.test/api/music/leaderboards', {
          headers: { Authorization: `Bearer ${member.token}` },
        }),
        env
      )
    ).json();
    assert.ok(memberBoard.data.users.every((u) => u.userId === '' && u.pictureUrl === ''));

    const adminBoard = await (
      await app.fetch(
        new Request('https://morrow.test/api/music/leaderboards', {
          headers: { Authorization: `Bearer ${admin.token}` },
        }),
        env
      )
    ).json();
    const adminMemberRow = adminBoard.data.users.find((u) => u.userId === 'U_MEMBER_SECRET');
    assert.ok(adminMemberRow);
    assert.equal(adminMemberRow.pictureUrl, 'https://example.test/member.png');
    assert.ok(adminBoard.data.users.some((u) => u.userId === badge.guestId));

    // /finish: a non-admin Classroom Desk never receives the requesterId; an admin does.
    seedQueueSong('ccccccccccc', 'Desk finishing', 1, 'U_OTHER_SECRET');
    const deskFinish = await app.fetch(
      new Request('https://morrow.test/api/music/finish', {
        method: 'POST',
        headers: { 'X-Desk-Key': 'H7K-2M9', 'Content-Type': 'application/json' },
        body: JSON.stringify({ videoId: 'ccccccccccc' }),
      }),
      env
    );
    assert.equal(deskFinish.status, 200);
    assert.equal((await deskFinish.json()).data.requesterId, '');

    seedQueueSong('ddddddddddd', 'Admin finishing', 1, 'U_OTHER_SECRET_2');
    const adminFinish = await app.fetch(
      new Request('https://morrow.test/api/music/finish', {
        method: 'POST',
        headers: { Authorization: `Bearer ${admin.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ videoId: 'ddddddddddd' }),
      }),
      env
    );
    assert.equal(adminFinish.status, 200);
    assert.equal((await adminFinish.json()).data.requesterId, 'U_OTHER_SECRET_2');
  });

  it('rejects forged, tampered, expired, or cross-domain guest badges', async () => {
    const admin = await createAdminSession(env, db);
    const qrToken = await qrTokenFor(admin.token);

    // Minting requires a valid QR token.
    const noQr = await app.fetch(
      new Request('https://morrow.test/api/music/guest', { method: 'POST' }),
      env
    );
    assert.equal(noQr.status, 401);
    assert.equal(noQr.headers.get('cache-control'), 'no-store');
    assert.equal((await noQr.json()).code, 'QR_TOKEN_REQUIRED_OR_EXPIRED');

    for (const badQr of ['', 'garbage', 'zzzzz.bad']) {
      const res = await app.fetch(
        new Request('https://morrow.test/api/music/guest', {
          method: 'POST',
          headers: badQr ? { 'X-Music-Qr-Token': badQr } : {},
        }),
        env
      );
      assert.equal(res.status, 401);
      assert.equal((await res.json()).code, 'QR_TOKEN_REQUIRED_OR_EXPIRED');
    }

    const badge = await mintGuestBadge(qrToken);
    const [prefix, payloadPart, sigPart] = badge.guestToken.split('.');
    assert.equal(prefix, 'g1');

    // The QR token may also be supplied in the JSON body.
    const bodyMint = await app.fetch(
      new Request('https://morrow.test/api/music/guest', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ qrToken }),
      }),
      env
    );
    assert.equal(bodyMint.status, 200);
    const bodyBadge = (await bodyMint.json()).data;
    assert.match(bodyBadge.guestId, /^qr:[a-f0-9]{32}$/);
    assert.notEqual(bodyBadge.guestToken, badge.guestToken);

    // Guest tokens are not accepted as QR tokens (domain separation).
    const guestAsQr = await app.fetch(
      new Request('https://morrow.test/api/music/guest', {
        method: 'POST',
        headers: { 'X-Music-Qr-Token': badge.guestToken },
      }),
      env
    );
    assert.equal(guestAsQr.status, 401);
    assert.equal((await guestAsQr.json()).code, 'QR_TOKEN_REQUIRED_OR_EXPIRED');

    const payload = JSON.parse(Buffer.from(payloadPart, 'base64url').toString('utf8'));
    const tamperedPayload = Buffer.from(
      JSON.stringify({ ...payload, id: 'f'.repeat(32) })
    ).toString('base64url');
    const flippedSig = `${sigPart.slice(0, -1)}${sigPart.endsWith('A') ? 'B' : 'A'}`;
    const secret = env.SESSION_SECRET;
    const signWithKey = (keyPrefix, payloadObj) => {
      const encoded = Buffer.from(JSON.stringify(payloadObj)).toString('base64url');
      const input = `g1.${encoded}`;
      const sig = createHmac('sha256', `${keyPrefix}${secret}`).update(input).digest('base64url');
      return `${input}.${sig}`;
    };
    const qrDomainSigned = signWithKey('music-qr:v1:', payload);

    const rejected = [
      `${prefix}.${tamperedPayload}.${sigPart}`, // id swapped, old signature
      `${prefix}.${payloadPart}.${flippedSig}`, // signature tampered
      `${prefix}.${payloadPart}`, // missing signature
      'g1.only-two.parts.extra', // malformed shape
      'not-a-token', // garbage
      `g0.${payloadPart}.${sigPart}`, // wrong version prefix
      qrDomainSigned, // signed with the QR key domain instead of the guest key
      signWithKey('music-guest:v1:', {
        ...payload,
        exp: payload.exp - 12 * 60 * 60 * 1000 - 60_000,
      }), // expired
      signWithKey('music-guest:v1:', { ...payload, id: 'NOT-HEX-ID' }), // bad id format
      signWithKey('music-guest:v1:', {
        ...payload,
        exp: payload.exp + 365 * 24 * 60 * 60 * 1000,
      }), // exp beyond the allowed TTL
      qrToken, // raw QR token is not a guest badge
    ];

    for (const token of rejected) {
      const res = await app.fetch(
        new Request('https://morrow.test/api/music/request', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Music-Guest-Token': token },
          body: JSON.stringify({ url: 'aaaaaaaaaaa' }),
        }),
        env
      );
      assert.equal(res.status, 401, `token should be rejected: ${token.slice(0, 24)}`);
      assert.equal((await res.json()).code, 'GUEST_TOKEN_REQUIRED');

      // The same rejection table must hold for keyword search (no auth bypass there either).
      const searchRes = await app.fetch(
        new Request('https://morrow.test/api/music/search?q=Song', {
          headers: { 'X-Music-Guest-Token': token },
        }),
        env
      );
      assert.equal(searchRes.status, 401, `search should reject: ${token.slice(0, 24)}`);
      assert.equal((await searchRes.json()).code, 'QR_TOKEN_REQUIRED_OR_EXPIRED');
    }
    // Cross-site cookie-style mutation is rejected before anything else.
    const crossSite = await app.fetch(
      new Request('https://morrow.test/api/music/request', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://evil.example',
          'X-Music-Guest-Token': badge.guestToken,
        },
        body: JSON.stringify({ url: 'bbbbbbbbbbb' }),
      }),
      env
    );
    assert.equal(crossSite.status, 403);
    assert.equal((await crossSite.json()).code, 'CSRF_ORIGIN_MISMATCH');
    const crossSiteMint = await app.fetch(
      new Request('https://morrow.test/api/music/guest', {
        method: 'POST',
        headers: { Origin: 'https://evil.example', 'X-Music-Qr-Token': qrToken },
      }),
      env
    );
    assert.equal(crossSiteMint.status, 403);
    assert.equal((await crossSiteMint.json()).code, 'CSRF_ORIGIN_MISMATCH');

    assert.equal(db.sqlite.prepare('SELECT COUNT(*) AS n FROM music_queue').get().n, 0);

    // The real badge still works for the same request.
    const okReq = await requestSong(
      { 'X-Music-Guest-Token': badge.guestToken },
      'aaaaaaaaaaa',
      { requesterName: '小明' }
    );
    assert.equal(okReq.status, 201);
  });

  it('keeps guest badges usable after the QR token expires, enforces badge TTL, and keys votes by badge identity', async () => {
    const admin = await createAdminSession(env, db);
    const start = Date.now();
    mock.timers.enable({ apis: ['Date'], now: start });
    try {
      const qrToken = await qrTokenFor(admin.token);
      const badgeA = await mintGuestBadge(qrToken);
      const badgeB = await mintGuestBadge(qrToken);
      assert.equal(badgeA.expiresAt, start + 12 * 60 * 60 * 1000);

      // 10 minutes later every QR bucket (current + previous 3-minute bucket) is stale.
      mock.timers.tick(10 * 60 * 1000);
      const staleQrMint = await app.fetch(
        new Request('https://morrow.test/api/music/guest', {
          method: 'POST',
          headers: { 'X-Music-Qr-Token': qrToken },
        }),
        env
      );
      assert.equal(staleQrMint.status, 401);
      assert.equal((await staleQrMint.json()).code, 'QR_TOKEN_REQUIRED_OR_EXPIRED');

      // Badge-only mutations still work without any QR token.
      const reqA = await requestSong(
        { 'X-Music-Guest-Token': badgeA.guestToken },
        'aaaaaaaaaaa',
        { requesterName: '小美' }
      );
      assert.equal(reqA.status, 201);
      assert.equal((await reqA.json()).data.requesterId, badgeA.guestId);

      // Even when a stale QR token is also sent, the valid badge is what counts.
      const reqStaleQr = await requestSong(
        { 'X-Music-Qr-Token': qrToken, 'X-Music-Guest-Token': badgeA.guestToken },
        'bbbbbbbbbbb'
      );
      assert.equal(reqStaleQr.status, 201);
      assert.equal((await reqStaleQr.json()).data.requesterId, badgeA.guestId);

      // Keyword search accepts the valid badge after every QR bucket has expired...
      const searchWithBadge = await app.fetch(
        new Request('https://morrow.test/api/music/search?q=Song', {
          headers: { 'X-Music-Guest-Token': badgeA.guestToken },
        }),
        env
      );
      assert.equal(searchWithBadge.status, 200);

      // ...but refuses an invalid badge when no valid QR token or session is present.
      const searchWithBadgeFor = (guestToken) =>
        app.fetch(
          new Request('https://morrow.test/api/music/search?q=Song', {
            headers: { 'X-Music-Guest-Token': guestToken },
          }),
          env
        );
      const forgedBadgeSearch = await searchWithBadgeFor('g1.invalid.signature');
      assert.equal(forgedBadgeSearch.status, 401);
      const tamperedBadgeSearch = await searchWithBadgeFor(
        badgeA.guestToken.replace(/\.[^.]+$/, `.${'A'.repeat(43)}`)
      );
      assert.equal(tamperedBadgeSearch.status, 401);

      // Votes are keyed by the badge's qr:<id>, so the same badge cannot vote twice...
      const voteA1 = await app.fetch(
        new Request('https://morrow.test/api/music/vote-skip', {
          method: 'POST',
          headers: { 'X-Music-Guest-Token': badgeA.guestToken },
        }),
        env
      );
      assert.equal(voteA1.status, 200);
      assert.equal((await voteA1.json()).votes, 1);

      const voteA2 = await app.fetch(
        new Request('https://morrow.test/api/music/vote-skip', {
          method: 'POST',
          headers: { 'X-Music-Guest-Token': badgeA.guestToken },
        }),
        env
      );
      assert.equal(voteA2.status, 409);
      assert.equal((await voteA2.json()).code, 'ALREADY_VOTED');

      // ...while another badge counts as another voter.
      const voteB = await app.fetch(
        new Request('https://morrow.test/api/music/vote-skip', {
          method: 'POST',
          headers: { 'X-Music-Guest-Token': badgeB.guestToken },
        }),
        env
      );
      assert.equal(voteB.status, 200);
      assert.equal((await voteB.json()).votes, 2);
      const votedIds = JSON.parse(
        db.sqlite
          .prepare('SELECT voted_ids FROM music_queue ORDER BY sort_order ASC LIMIT 1')
          .get().voted_ids
      );
      assert.deepEqual(votedIds.sort(), [badgeA.guestId, badgeB.guestId].sort());

      // Once the 12-hour badge TTL passes, the same token is rejected (by mutations and search).
      mock.timers.tick(12 * 60 * 60 * 1000);
      const expiredReq = await requestSong(
        { 'X-Music-Guest-Token': badgeA.guestToken },
        'ccccccccccc'
      );
      assert.equal(expiredReq.status, 401);
      assert.equal((await expiredReq.json()).code, 'GUEST_TOKEN_REQUIRED');
      const expiredSearch = await app.fetch(
        new Request('https://morrow.test/api/music/search?q=Song', {
          headers: { 'X-Music-Guest-Token': badgeA.guestToken },
        }),
        env
      );
      assert.equal(expiredSearch.status, 401);
      assert.equal((await expiredSearch.json()).code, 'QR_TOKEN_REQUIRED_OR_EXPIRED');
    } finally {
      mock.timers.reset();
    }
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
    assert.equal(memberSkip.status, 403);

    // Unauthenticated callers cannot query lyrics for arbitrary unqueued videos
    const unqueuedLyrics = await app.fetch(
      new Request('https://morrow.test/api/music/lyrics?videoId=zzzzzzzzzzz&title=Test'),
      env
    );
    assert.equal(unqueuedLyrics.status, 403);

    // Repeated invalid X-Desk-Key guesses are rate-limited (429)
    let bruteRes;
    for (let i = 0; i < 11; i++) {
      bruteRes = await app.fetch(
        new Request('https://morrow.test/api/music/skip', {
          method: 'POST',
          headers: { 'X-Desk-Key': `BAD-KEY-${i}`, 'cf-connecting-ip': '203.0.113.77' },
        }),
        env
      );
    }
    assert.equal(bruteRes.status, 429);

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

  it('guards POST /api/music/recommend and resolves Gemini picks while filtering queued and banned songs', async () => {
    const app = createApp();
    db.sqlite
      .prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('line_group_id', 'C_CLASS_GROUP')")
      .run();
    const recEnv = { ...env, GEMINI_API_KEY: 'test-gemini-key' };
    const member = await createMemberSession(recEnv, db, 'U_REC_MEMBER');

    // 1. Unauthenticated request is rejected with 401.
    const unauth = await app.fetch(
      new Request('https://morrow.test/api/music/recommend', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ preset: 'energetic', count: 3 }),
      }),
      recEnv
    );
    assert.equal(unauth.status, 401);
    assert.equal((await unauth.json()).code, 'QR_TOKEN_REQUIRED_OR_EXPIRED');

    // Seed local music_songs, one already queued song, and one banned word.
    const insertSong = db.sqlite.prepare(
      'INSERT INTO music_songs (video_id, title, channel, thumbnail, request_count) VALUES (?, ?, ?, ?, 1)'
    );
    insertSong.run('queuedVid01', '稻香 - 周杰倫', '杰威爾音樂', 'https://i.ytimg.com/vi/queuedVid01/mqdefault.jpg');
    insertSong.run('bannedVid01', '禁忌之歌', 'BadBand', 'https://i.ytimg.com/vi/bannedVid01/mqdefault.jpg');
    insertSong.run('pickVid0001', '晴天 - 周杰倫', '杰威爾音樂', 'https://i.ytimg.com/vi/pickVid0001/mqdefault.jpg');
    db.sqlite
      .prepare("INSERT INTO music_queue (video_id, title, sort_order) VALUES ('queuedVid01', '稻香 - 周杰倫', 1)")
      .run();
    db.sqlite.prepare("INSERT INTO music_banned_words (word) VALUES ('禁忌')").run();

    const origFetch = globalThis.fetch;
    globalThis.fetch = async (input) => {
      const url = typeof input === 'string' ? input : input.url;
      if (url.includes('generativelanguage.googleapis.com')) {
        return new Response(
          JSON.stringify({
            candidates: [
              {
                content: {
                  parts: [
                    {
                      text: JSON.stringify([
                        { title: '稻香', artist: '周杰倫', reason: '已在佇列中' },
                        { title: '禁忌之歌', artist: 'BadBand', reason: '含禁用字' },
                        { title: '晴天', artist: '周杰倫', reason: '經典青春回憶' },
                      ]),
                    },
                  ],
                },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      throw new Error(`Unexpected fetch: ${url}`);
    };

    try {
      const res = await app.fetch(
        new Request('https://morrow.test/api/music/recommend', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${member.token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ preset: 'mandopop', prompt: '青春', count: 3, refresh: true }),
        }),
        recEnv
      );
      assert.equal(res.status, 200);
      const json = await res.json();
      assert.equal(json.success, true);
      assert.equal(json.data.length, 1);
      assert.equal(json.data[0].videoId, 'pickVid0001');
      assert.equal(json.data[0].reason, '經典青春回憶');
      assert.equal(json.data[0].source, 'history');

      // 3. Fails closed with 403 TURNSTILE_FAILED when Turnstile is configured and token is missing.
      const tsRes = await app.fetch(
        new Request('https://morrow.test/api/music/recommend', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${member.token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ preset: 'mandopop', count: 3 }),
        }),
        { ...recEnv, CLOUDFLARE_TURNSTILE_SECRET_KEY: 'test-turnstile-secret' }
      );
      assert.equal(tsRes.status, 403);
      assert.equal((await tsRes.json()).code, 'TURNSTILE_FAILED');
    } finally {
      globalThis.fetch = origFetch;
    }
  });
});
