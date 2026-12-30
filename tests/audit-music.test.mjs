import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { createApp } from '../worker/src/index.ts';
import { clearIsolateCache } from '../worker/src/db/cache.ts';
import { createSession } from '../worker/src/security.ts';
import { clearMusicCaches, decodeHtmlEntities } from '../worker/src/routes/music.ts';
import { clearLyricsCache, getSyncedLyrics } from '../worker/src/services/lyrics.ts';

class TestD1 {
  sqlite = new DatabaseSync(':memory:');

  prepare(sql, params = []) {
    const run = () => {
      const stmt = this.sqlite.prepare(sql);
      if (stmt.columns().length > 0) {
        return { success: true, results: stmt.all(...params), meta: {} };
      }
      const { changes, lastInsertRowid } = stmt.run(...params);
      return {
        success: true,
        results: [],
        meta: { changes: Number(changes), last_row_id: Number(lastInsertRowid) },
      };
    };
    return {
      inBatch: run,
      bind: (...args) => this.prepare(sql, args),
      first: async () => run().results[0] ?? null,
      all: async () => run(),
      run: async () => run(),
    };
  }

  async batch(statements) {
    return statements.map((s) => s.inBatch());
  }
}

function loadFile(relPath) {
  return readFileSync(new URL(`../${relPath}`, import.meta.url), 'utf8');
}

function initMusicDb(db) {
  for (const name of [
    '0001_initial.sql',
    '0002_line_group_members.sql',
    '0003_audit_logs.sql',
    '0006_presentations.sql',
    '0007_classroom_desk_and_quick_slides.sql',
    '0008_music_requests.sql',
  ]) {
    db.sqlite.exec(loadFile(`migrations/${name}`));
  }
  db.sqlite.exec(
    'INSERT OR IGNORE INTO music_settings (id, skip_threshold, vote_timeout_sec, volume, version) VALUES (1, 3, 60, 100, 1)'
  );
  db.sqlite
    .prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('line_group_id', 'C_CLASS_GROUP')")
    .run();
}

async function createMemberSession(env, db, userId, displayName = '班級同學') {
  db.sqlite
    .prepare(
      "INSERT OR REPLACE INTO line_group_members (group_id, user_id, display_name, is_active) VALUES ('C_CLASS_GROUP', ?, ?, 1)"
    )
    .run(userId, displayName);
  return createSession(env, { userId, displayName, isAdmin: false });
}

async function createAdminSession(env, db, userId = 'U_ADMIN_AUDIT', displayName = '管理員') {
  db.sqlite
    .prepare('INSERT OR REPLACE INTO admin_users (user_id, user_name) VALUES (?, ?)')
    .run(userId, displayName);
  return createSession(env, { userId, displayName, isAdmin: true });
}

describe('Music audit regression tests (F12-F14, F39-F45, F50-F51, P07)', () => {
  let db;
  let env;
  let app;
  const origFetch = globalThis.fetch;

  beforeEach(() => {
    clearIsolateCache();
    clearMusicCaches();
    clearLyricsCache();
    db = new TestD1();
    initMusicDb(db);
    env = { DB: db, SESSION_SECRET: randomUUID() };
    app = createApp();
  });

  afterEach(() => {
    globalThis.fetch = origFetch;
  });

  const getQrToken = async (adminToken) => {
    const res = await app.fetch(
      new Request('https://morrow.test/api/music/qr', {
        headers: { Authorization: `Bearer ${adminToken}` },
      }),
      env
    );
    assert.equal(res.status, 200);
    return (await res.json()).data;
  };

  const mintGuest = async (qrToken, ip = '203.0.113.50') => {
    const res = await app.fetch(
      new Request('https://morrow.test/api/music/guest', {
        method: 'POST',
        headers: {
          'X-Music-Qr-Token': qrToken,
          'cf-connecting-ip': ip,
        },
      }),
      env
    );
    assert.equal(res.status, 200);
    return (await res.json()).data;
  };

  it('F14: buckets verified QR guests individually under a shared campus NAT IP', async () => {
    const admin = await createAdminSession(env, db);
    const qr = await getQrToken(admin.token);
    const natIp = '203.0.113.50';
    const guestA = await mintGuest(qr.token, natIp);
    const guestB = await mintGuest(qr.token, natIp);
    assert.notEqual(guestA.guestId, guestB.guestId);

    // Seed one local song so /api/music/recommend with GEMINI_API_KEY succeeds quickly.
    db.sqlite
      .prepare(
        "INSERT INTO music_songs (video_id, title, channel, thumbnail, request_count) VALUES ('natVid00001', 'Sunny Day', 'Band', '', 1)"
      )
      .run();

    const recEnv = { ...env, GEMINI_API_KEY: 'test-gemini-key' };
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
                      text: JSON.stringify({
                        songs: [{ videoId: 'natVid00001', title: 'Sunny Day', artist: 'Band', reason: '好聽' }],
                      }),
                    },
                  ],
                },
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      throw new Error(`Unexpected fetch: ${url}`);
    };

    const callRecommend = (guestToken) =>
      app.fetch(
        new Request('https://morrow.test/api/music/recommend', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Music-Guest-Token': guestToken,
            'cf-connecting-ip': natIp,
          },
          body: JSON.stringify({ preset: 'chill', count: 3, refresh: true }),
        }),
        recEnv
      );

    // Guest A consumes all 8 requests in the 1-minute recommend bucket.
    for (let i = 0; i < 8; i += 1) {
      const r = await callRecommend(guestA.guestToken);
      assert.equal(r.status, 200, `Guest A request #${i + 1} should succeed`);
    }
    const ninthA = await callRecommend(guestA.guestToken);
    assert.equal(ninthA.status, 429, 'Guest A 9th request should hit rate limit');

    // Guest B sharing the exact same NAT IP still has a clean independent bucket.
    const firstB = await callRecommend(guestB.guestToken);
    assert.equal(firstB.status, 200, 'Guest B on same NAT IP must not be blocked by Guest A');
  });

  it('F40: separates lyrics cache entries by duration bucket so wrong duration cannot poison cache', async () => {
    globalThis.fetch = async (input) => {
      const url = typeof input === 'string' ? input : input.url;
      if (url.startsWith('https://lrclib.net/api/search')) {
        return new Response(
          JSON.stringify([
            {
              trackName: 'Dual Version',
              artistName: 'Artist',
              duration: 180,
              syncedLyrics: '[00:01.00]Short A\n[00:05.00]Short B\n[00:10.00]Short C',
            },
            {
              trackName: 'Dual Version',
              artistName: 'Artist',
              duration: 300,
              syncedLyrics: '[00:01.00]Long A\n[00:05.00]Long B\n[00:10.00]Long C',
            },
          ]),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      throw new Error(`Unexpected fetch: ${url}`);
    };

    const wrongDur = await getSyncedLyrics({
      videoId: 'durVid00001',
      title: 'Artist - Dual Version',
      durationSec: 180,
    });
    assert.equal(wrongDur.source, 'lrclib');
    assert.equal(wrongDur.lines[0]?.text, 'Short A');

    const rightDur = await getSyncedLyrics({
      videoId: 'durVid00001',
      title: 'Artist - Dual Version',
      durationSec: 300,
    });
    assert.equal(rightDur.source, 'lrclib');
    assert.equal(rightDur.lines[0]?.text, 'Long A');
  });

  it('F42: clears stale guest cookie on /search and /recommend and blocks banned users/guests', async () => {
    const admin = await createAdminSession(env, db);
    const qr = await getQrToken(admin.token);
    const guest = await mintGuest(qr.token);
    const member = await createMemberSession(env, db, 'U_BANNED_MEMBER');

    // 1. Stale/invalid guest cookie on /recommend and /search returns 401 and clears Set-Cookie.
    const staleRec = await app.fetch(
      new Request('https://morrow.test/api/music/recommend', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: 'morrow_music_guest=g1.invalid.token',
        },
        body: JSON.stringify({ count: 3 }),
      }),
      env
    );
    assert.equal(staleRec.status, 401);
    assert.equal((await staleRec.json()).code, 'QR_TOKEN_REQUIRED_OR_EXPIRED');
    const clearRecCookie = staleRec.headers.get('set-cookie') ?? '';
    assert.match(clearRecCookie, /morrow_music_guest=;/);
    assert.match(clearRecCookie, /Expires=Thu, 01 Jan 1970/);

    const staleSearch = await app.fetch(
      new Request('https://morrow.test/api/music/search?q=test', {
        headers: { Cookie: 'morrow_music_guest=g1.invalid.token' },
      }),
      env
    );
    assert.equal(staleSearch.status, 401);
    assert.match(staleSearch.headers.get('set-cookie') ?? '', /morrow_music_guest=;/);

    // 2. Ban both the member and the QR guest.
    const futureUntil = Date.now() + 10 * 60_000;
    db.sqlite
      .prepare(
        "INSERT OR REPLACE INTO music_users (user_id, display_name, picture_url, request_count, banned_until) VALUES (?, 'Banned', '', 0, ?)"
      )
      .run(member.user.userId, futureUntil);
    db.sqlite
      .prepare(
        "INSERT OR REPLACE INTO music_users (user_id, display_name, picture_url, request_count, banned_until) VALUES (?, 'BannedGuest', '', 0, ?)"
      )
      .run(guest.guestId, futureUntil);

    // Banned signed-in member blocked on /search and /recommend.
    const bannedMemberSearch = await app.fetch(
      new Request('https://morrow.test/api/music/search?q=song', {
        headers: { Authorization: `Bearer ${member.token}` },
      }),
      env
    );
    assert.equal(bannedMemberSearch.status, 403);
    assert.equal((await bannedMemberSearch.json()).code, 'USER_BANNED');

    const bannedMemberRec = await app.fetch(
      new Request('https://morrow.test/api/music/recommend', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${member.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ count: 3 }),
      }),
      env
    );
    assert.equal(bannedMemberRec.status, 403);
    assert.equal((await bannedMemberRec.json()).code, 'USER_BANNED');

    // Banned guest cannot bypass ban on /search or /recommend by sending a valid QR token alongside their badge.
    const bannedGuestSearch = await app.fetch(
      new Request(`https://morrow.test/api/music/search?q=song&k=${encodeURIComponent(qr.token)}`, {
        headers: { 'X-Music-Guest-Token': guest.guestToken },
      }),
      env
    );
    assert.equal(bannedGuestSearch.status, 403);
    assert.equal((await bannedGuestSearch.json()).code, 'USER_BANNED');

    const bannedGuestRec = await app.fetch(
      new Request('https://morrow.test/api/music/recommend', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Music-Guest-Token': guest.guestToken,
          'X-Music-Qr-Token': qr.token,
        },
        body: JSON.stringify({ count: 3 }),
      }),
      env
    );
    assert.equal(bannedGuestRec.status, 403);
    assert.equal((await bannedGuestRec.json()).code, 'USER_BANNED');
  });

  it('F43: decodes HTML entities, rejects non-embeddable videos, skips caching YT errors, and curates local catalog without YT_API_KEY', async () => {
    assert.equal(
      decodeHtmlEntities('Don&#39;t Stop &amp; &quot;Go&quot; &#x27;26 &lt;MV&gt;'),
      'Don\'t Stop & "Go" \'26 <MV>'
    );

    const member = await createMemberSession(env, db, 'U_F43_MEMBER');
    const ytEnv = { ...env, YT_API_KEY: 'test-yt-key' };

    // 1. Search decodes HTML entities and filters out status.embeddable === false.
    let searchCalls = 0;
    globalThis.fetch = async (input) => {
      const url = typeof input === 'string' ? input : input.url;
      if (url.includes('/youtube/v3/search')) {
        searchCalls += 1;
        if (url.includes('q=transientErr')) {
          if (searchCalls === 1) {
            return new Response('quota error', { status: 500 });
          }
          return new Response(
            JSON.stringify({
              items: [
                {
                  id: { videoId: 'retryOk0001' },
                  snippet: { title: 'Recovered &amp; Ready', channelTitle: 'Ch&#39;s' },
                },
              ],
            }),
            { status: 200, headers: { 'content-type': 'application/json' } }
          );
        }
        assert.ok(url.includes('videoEmbeddable=true'));
        return new Response(
          JSON.stringify({
            items: [
              {
                id: { videoId: 'embedOk0001' },
                snippet: { title: 'Rock &amp; Roll&#39;s Best', channelTitle: 'A &amp; B' },
              },
              {
                id: { videoId: 'noEmbed0002' },
                snippet: { title: 'Blocked MV', channelTitle: 'Label' },
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (url.includes('/youtube/v3/videos')) {
        assert.ok(url.includes('status'));
        if (url.includes('id=noEmbed0002')) {
          return new Response(
            JSON.stringify({
              items: [
                {
                  id: 'noEmbed0002',
                  snippet: { title: 'Blocked MV', channelTitle: 'Label' },
                  contentDetails: { duration: 'PT3M30S' },
                  status: { embeddable: false, privacyStatus: 'public' },
                },
              ],
            }),
            { status: 200, headers: { 'content-type': 'application/json' } }
          );
        }
        return new Response(
          JSON.stringify({
            items: [
              {
                id: 'embedOk0001',
                contentDetails: { duration: 'PT4M10S' },
                status: { embeddable: true, privacyStatus: 'public' },
              },
              {
                id: 'noEmbed0002',
                contentDetails: { duration: 'PT3M30S' },
                status: { embeddable: false, privacyStatus: 'public' },
              },
              {
                id: 'retryOk0001',
                contentDetails: { duration: 'PT2M05S' },
                status: { embeddable: true, privacyStatus: 'public' },
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      throw new Error(`Unexpected fetch: ${url}`);
    };

    const searchRes = await app.fetch(
      new Request('https://morrow.test/api/music/search?q=rock', {
        headers: { Authorization: `Bearer ${member.token}` },
      }),
      ytEnv
    );
    assert.equal(searchRes.status, 200);
    const searchJson = await searchRes.json();
    assert.equal(searchJson.data.length, 1);
    assert.equal(searchJson.data[0].videoId, 'embedOk0001');
    assert.equal(searchJson.data[0].title, "Rock & Roll's Best");
    assert.equal(searchJson.data[0].channel, 'A & B');
    assert.equal(searchJson.data[0].durationSec, 250);

    // 2. Direct request rejects non-embeddable video via status.embeddable.
    const reqBlocked = await app.fetch(
      new Request('https://morrow.test/api/music/request', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${member.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ url: 'https://youtu.be/noEmbed0002' }),
      }),
      ytEnv
    );
    assert.equal(reqBlocked.status, 400);
    const blockedJson = await reqBlocked.json();
    assert.equal(blockedJson.code, 'VIDEO_UNAVAILABLE');
    assert.match(blockedJson.error, /禁止嵌入/);

    // 3. Transient YT search error is NOT cached for 5 minutes.
    searchCalls = 0;
    const errRes1 = await app.fetch(
      new Request('https://morrow.test/api/music/search?q=transientErr', {
        headers: { Authorization: `Bearer ${member.token}` },
      }),
      ytEnv
    );
    assert.equal(errRes1.status, 200);
    assert.deepEqual((await errRes1.json()).data, []);

    const errRes2 = await app.fetch(
      new Request('https://morrow.test/api/music/search?q=transientErr', {
        headers: { Authorization: `Bearer ${member.token}` },
      }),
      ytEnv
    );
    assert.equal(errRes2.status, 200);
    const recovered = await errRes2.json();
    assert.equal(recovered.data.length, 1);
    assert.equal(recovered.data[0].videoId, 'retryOk0001');
    assert.equal(recovered.data[0].title, 'Recovered & Ready');

    // 4. Without YT_API_KEY, AI recommend short-circuits on empty local catalog and uses catalog mode when populated.
    const noYtEnv = { ...env, GEMINI_API_KEY: 'test-gemini-key' };
    let geminiCalls = 0;
    let capturedPrompt = '';
    globalThis.fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input.url;
      if (url.includes('generativelanguage.googleapis.com')) {
        geminiCalls += 1;
        capturedPrompt = String(init?.body ?? '');
        return new Response(
          JSON.stringify({
            candidates: [
              {
                content: {
                  parts: [
                    {
                      text: JSON.stringify({
                        songs: [{ videoId: 'localCat001', title: '稻香', artist: '周杰倫', reason: '輕鬆愉快' }],
                      }),
                    },
                  ],
                },
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      throw new Error(`Unexpected fetch: ${url}`);
    };

    const emptyCatalogRes = await app.fetch(
      new Request('https://morrow.test/api/music/recommend', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${member.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ preset: 'chill', count: 3, refresh: true }),
      }),
      noYtEnv
    );
    assert.equal(emptyCatalogRes.status, 200);
    assert.deepEqual((await emptyCatalogRes.json()).data, []);
    assert.equal(geminiCalls, 0, 'Should not call Gemini when local catalog is empty and YT_API_KEY is unset');

    db.sqlite
      .prepare(
        "INSERT INTO music_songs (video_id, title, channel, thumbnail, request_count) VALUES ('localCat001', '稻香', '杰威爾音樂', '', 5)"
      )
      .run();
    const localCatalogRes = await app.fetch(
      new Request('https://morrow.test/api/music/recommend', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${member.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ preset: 'chill', count: 3, refresh: true }),
      }),
      noYtEnv
    );
    assert.equal(localCatalogRes.status, 200);
    const localJson = await localCatalogRes.json();
    assert.equal(geminiCalls, 1);
    assert.ok(capturedPrompt.includes('可選曲庫清單'));
    assert.ok(capturedPrompt.includes('localCat001'));
    assert.equal(localJson.data.length, 1);
    assert.equal(localJson.data[0].videoId, 'localCat001');
    assert.equal(localJson.data[0].source, 'history');
  });

  it('F50: returns relative expiresInMs from GET /api/music/qr', async () => {
    const admin = await createAdminSession(env, db);
    const before = Date.now();
    const data = await getQrToken(admin.token);
    const after = Date.now();
    assert.equal(typeof data.expiresInMs, 'number');
    assert.ok(data.expiresInMs >= 0 && data.expiresInMs <= data.rotateSec * 1000);
    assert.ok(data.expiresAt - after <= data.expiresInMs + 50);
    assert.ok(data.expiresAt - before >= data.expiresInMs - 50);
  });

  it('F51: decrements song and user leaderboard request_count when a queued song is withdrawn', async () => {
    const member = await createMemberSession(env, db, 'U_FARMER', '刷榜同學');
    globalThis.fetch = async (input) => {
      const url = typeof input === 'string' ? input : input.url;
      if (url.startsWith('https://www.youtube.com/oembed')) {
        const videoUrl = new URL(url).searchParams.get('url') ?? '';
        const vid = new URL(videoUrl).searchParams.get('v') ?? '';
        return new Response(
          JSON.stringify({
            title: `Track ${vid}`,
            author_name: 'Ch',
            thumbnail_url: `https://i.ytimg.com/vi/${vid}/mqdefault.jpg`,
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      throw new Error(`Unexpected fetch: ${url}`);
    };

    const req1 = await app.fetch(
      new Request('https://morrow.test/api/music/request', {
        method: 'POST',
        headers: { Authorization: `Bearer ${member.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: 'https://youtu.be/songHead001' }),
      }),
      env
    );
    assert.equal(req1.status, 201);

    const req2 = await app.fetch(
      new Request('https://morrow.test/api/music/request', {
        method: 'POST',
        headers: { Authorization: `Bearer ${member.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: 'https://youtu.be/songWait002' }),
      }),
      env
    );
    assert.equal(req2.status, 201);
    const waitingItem = (await req2.json()).data;

    // Before withdraw: user has 2 requests, songWait002 has 1 request.
    const lbBefore = await (await app.fetch(new Request('https://morrow.test/api/music/leaderboards'), env)).json();
    assert.equal(lbBefore.data.users.find((u) => u.displayName === '刷榜同學')?.requestCount, 2);
    assert.equal(lbBefore.data.songs.find((s) => s.videoId === 'songWait002')?.requestCount, 1);

    // Withdraw waiting song.
    const delRes = await app.fetch(
      new Request(`https://morrow.test/api/music/queue/${waitingItem.id}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${member.token}` },
      }),
      env
    );
    assert.equal(delRes.status, 200);

    // After withdraw: user count decremented to 1, withdrawn song drops to 0 (excluded from leaderboard).
    const lbAfter = await (await app.fetch(new Request('https://morrow.test/api/music/leaderboards'), env)).json();
    assert.equal(lbAfter.data.users.find((u) => u.displayName === '刷榜同學')?.requestCount, 1);
    assert.equal(lbAfter.data.songs.find((s) => s.videoId === 'songWait002'), undefined);
    const rawSong = db.sqlite
      .prepare('SELECT request_count FROM music_songs WHERE video_id = ?')
      .get('songWait002');
    assert.equal(rawSong.request_count, 0);
  });

  it('Frontend source invariants: F12, F13, F39, F40, F41, F44, F45, P07', () => {
    const musicPage = loadFile('web/src/app/music/page.tsx');
    const playPage = loadFile('web/src/app/music/play/page.tsx');
    const adminPage = loadFile('web/src/app/music/admin/page.tsx');

    // F12: explicit URL extraction only (no bare 11-char bypass)
    assert.ok(musicPage.includes('function extractYouTubeUrlId('));
    assert.ok(!musicPage.includes('if (/^[A-Za-z0-9_-]{11}$/.test(s)) return s;'));

    // F39: queueRef + latestQueue index lookup
    assert.ok(musicPage.includes('queueRef.current'));
    assert.ok(musicPage.includes('latestQueue.findIndex'));

    // F42 & F51 & F45 & P07 on music/page.tsx
    assert.ok(musicPage.includes('recResetPendingRef'));
    assert.ok(musicPage.includes('<div className="button-row"'));
    assert.ok(musicPage.includes("size: 'flexible'"));
    assert.ok(musicPage.includes("err.code === 'USER_BANNED'"));
    assert.ok(musicPage.includes("is-stale"));

    // F13, F40, F41, F44, F50 on play/page.tsx
    assert.ok(playPage.includes('pendingFinishRef'));
    assert.ok(playPage.includes('localAdvanceIdRef'));
    assert.ok(playPage.includes('res.data.expiresInMs'));
    assert.ok(playPage.includes('readyForVideo'));
    assert.ok(playPage.includes('qrToken ? ('));
    assert.ok(playPage.includes('請解鎖控制或投票切歌'));

    // F45 on music/admin/page.tsx
    assert.ok(adminPage.includes('if (saving || !loaded) return;'));
    assert.ok(adminPage.includes('disabled={saving || !loaded}'));
    assert.ok(adminPage.includes('<ListSkeleton rows={4} />'));
    assert.ok(adminPage.includes('<InlineError message={loadError}'));
  });
});
