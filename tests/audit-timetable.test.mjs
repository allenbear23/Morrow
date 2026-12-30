// Comprehensive regression tests for timetable, todos, Google Classroom, state & contracts
// audit fixes (F07, F08, F23, F25, F26, F27, F28, F29, F30, F36, F37, F49, P06, P08, P11, plus F01/F50 schemas).

import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createApp } from '../worker/src/index.ts';
import { ADMIN_SESSION_COOKIE, createSession } from '../worker/src/security.ts';
import { clearIsolateCache } from '../worker/src/db/cache.ts';
import {
  buildClassroomContextForAi,
  disconnectGoogleClassroom,
  syncGoogleClassroom,
} from '../worker/src/services/googleClassroom.ts';
import {
  GetTodosResponseSchema,
  MusicQrResponseSchema,
  SaveTodosConflictResponseSchema,
  SaveTodosResponseSchema,
  SeatReminderAiPlanResponseSchema,
} from '../shared/contracts.ts';
import { createSqliteD1 } from './helpers/d1_sqlite.mjs';

const REPO_ROOT = resolve(import.meta.dirname, '..');
const read = (path) => readFileSync(resolve(REPO_ROOT, path), 'utf8');

function makeEnv(db, overrides = {}) {
  return {
    DB: db,
    SITE_URL: 'https://morrow.test',
    SESSION_SECRET: 'audit-timetable-session-secret-32-chars!!',
    LINE_GROUP_ID: 'C_AUDIT_CLASS',
    GOOGLE_OAUTH_CLIENT_ID: 'audit-gc-client.apps.googleusercontent.com',
    GOOGLE_OAUTH_CLIENT_SECRET: 'audit-gc-secret',
    ENVIRONMENT: 'test',
    TRUST_CLOUDFLARE: '1',
    ...overrides,
  };
}

async function createMember(env, db, { userId, displayName, seatNumber, isAdmin = false }) {
  if (isAdmin) {
    db.sqlite
      .prepare('INSERT OR REPLACE INTO admin_users (user_id, user_name) VALUES (?, ?)')
      .run(userId, displayName);
  } else {
    db.sqlite
      .prepare(
        "INSERT OR REPLACE INTO line_group_members (group_id, user_id, display_name, is_active) VALUES ('C_AUDIT_CLASS', ?, ?, 1)"
      )
      .run(userId, displayName);
  }
  const { token } = await createSession(env, {
    userId,
    displayName,
    seatNumber,
    isAdmin,
    isEnvAdmin: isAdmin,
  });
  return { token, cookie: `${ADMIN_SESSION_COOKIE}=${encodeURIComponent(token)}` };
}

describe('F07 & F08: Todo permissions, optimistic locking (baseUpdatedAt), and F28 admin restore', () => {
  let db;
  let env;
  let app;

  beforeEach(() => {
    clearIsolateCache();
    db = createSqliteD1();
    env = makeEnv(db);
    app = createApp();
  });

  afterEach(() => {
    clearIsolateCache();
  });

  const getTodos = (token) =>
    app.fetch(
      new Request('https://morrow.test/api/todos', {
        headers: { Authorization: `Bearer ${token}` },
      }),
      env
    );

  const postTodos = (token, body) =>
    app.fetch(
      new Request('https://morrow.test/api/todos', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
      }),
      env
    );

  it('F07: rejects non-admin check/edit/delete of others and Classroom items with 403 while returning authoritative data on success', async () => {
    const alice = await createMember(env, db, { userId: 'U_F07_ALICE', displayName: 'Alice', seatNumber: 1 });
    const bob = await createMember(env, db, { userId: 'U_F07_BOB', displayName: 'Bob', seatNumber: 2 });

    const initialGet = await (await getTodos(alice.token)).json();
    assert.equal(initialGet.success, true);
    assert.ok(initialGet.updatedAt);

    const aliceItem = {
      text: '[考試] 英文單字考',
      category: 'exam',
      done: false,
      createdAt: '2026-09-10T01:00:00.000Z',
    };
    const saveAlice = await postTodos(alice.token, {
      todos: { 'w1_1-1': [aliceItem] },
      baseUpdatedAt: initialGet.updatedAt,
    });
    assert.equal(saveAlice.status, 200);
    const saveAliceJson = await saveAlice.json();
    assert.equal(saveAliceJson.success, true);
    assert.ok(saveAliceJson.updatedAt);
    assert.equal(saveAliceJson.data['w1_1-1'][0].author.userId, 'U_F07_ALICE');

    // Bob tries to toggle `done` on Alice's item -> 403 FORBIDDEN.
    const bobToggle = await postTodos(bob.token, {
      todos: {
        'w1_1-1': [{ ...saveAliceJson.data['w1_1-1'][0], done: true }],
      },
      baseUpdatedAt: saveAliceJson.updatedAt,
    });
    assert.equal(bobToggle.status, 403);
    assert.equal((await bobToggle.json()).code, 'FORBIDDEN');

    // Bob tries to edit Alice's text -> 403 FORBIDDEN.
    const bobEdit = await postTodos(bob.token, {
      todos: {
        'w1_1-1': [{ ...saveAliceJson.data['w1_1-1'][0], text: '[考試] 被改了' }],
      },
      baseUpdatedAt: saveAliceJson.updatedAt,
    });
    assert.equal(bobEdit.status, 403);

    // Bob sends versioned snapshot omitting Alice's item (delete attempt) -> 403 FORBIDDEN.
    const bobDelete = await postTodos(bob.token, {
      todos: {},
      baseUpdatedAt: saveAliceJson.updatedAt,
    });
    assert.equal(bobDelete.status, 403);

    // Alice's item remains completely intact.
    const verifyGet = await (await getTodos(alice.token)).json();
    assert.equal(verifyGet.data['w1_1-1'].length, 1);
    assert.equal(verifyGet.data['w1_1-1'][0].done, false);
    assert.equal(verifyGet.data['w1_1-1'][0].text, '[考試] 英文單字考');

    // Bob adding his own item while keeping Alice's item untouched succeeds and returns authoritative data.
    const bobAdd = await postTodos(bob.token, {
      todos: {
        'w1_1-1': [
          saveAliceJson.data['w1_1-1'][0],
          {
            text: '[作業] 國文學習單',
            category: 'homework',
            done: false,
            createdAt: '2026-09-10T02:00:00.000Z',
          },
        ],
      },
      baseUpdatedAt: saveAliceJson.updatedAt,
    });
    assert.equal(bobAdd.status, 200);
    const bobAddJson = await bobAdd.json();
    assert.equal(bobAddJson.data['w1_1-1'].length, 2);
    assert.equal(bobAddJson.data['w1_1-1'][1].author.userId, 'U_F07_BOB');
  });

  it('F08: rejects stale baseUpdatedAt with 409 CONFLICT + authoritative snapshot so concurrent writes are never clobbered', async () => {
    const admin = await createMember(env, db, { userId: 'U_F08_ADMIN', displayName: 'Admin', seatNumber: 1, isAdmin: true });
    const student = await createMember(env, db, { userId: 'U_F08_STU', displayName: 'Student', seatNumber: 5 });

    // Both Admin and Student load the initial snapshot.
    const initial = await (await getTodos(admin.token)).json();
    assert.ok(initial.updatedAt);

    // Student adds an item first.
    const stuRes = await postTodos(student.token, {
      todos: {
        'w2_3-2': [
          {
            text: '[考試] 物理小考',
            category: 'exam',
            done: false,
            createdAt: '2026-09-12T01:00:00.000Z',
          },
        ],
      },
      baseUpdatedAt: initial.updatedAt,
    });
    assert.equal(stuRes.status, 200);
    const stuJson = await stuRes.json();
    assert.notEqual(stuJson.updatedAt, initial.updatedAt);

    // Admin tries to save with the stale initial.updatedAt (which does not include Student's item).
    const staleAdminRes = await postTodos(admin.token, {
      todos: {
        'w2_1-1': [
          {
            text: '[帶] 帶計算機',
            category: 'bring',
            done: false,
            createdAt: '2026-09-12T01:00:05.000Z',
          },
        ],
      },
      baseUpdatedAt: initial.updatedAt,
    });
    assert.equal(staleAdminRes.status, 409);
    const conflictJson = SaveTodosConflictResponseSchema.parse(await staleAdminRes.json());
    assert.equal(conflictJson.code, 'CONFLICT');
    assert.equal(conflictJson.updatedAt, stuJson.updatedAt);
    assert.equal(conflictJson.data['w2_3-2'][0].text, '[考試] 物理小考');

    // Admin merges onto the latest authoritative snapshot and retries with fresh baseUpdatedAt.
    const mergedTodos = {
      ...conflictJson.data,
      'w2_1-1': [
        {
          text: '[帶] 帶計算機',
          category: 'bring',
          done: false,
          createdAt: '2026-09-12T01:00:05.000Z',
        },
      ],
    };
    const retryRes = await postTodos(admin.token, {
      todos: mergedTodos,
      baseUpdatedAt: conflictJson.updatedAt,
    });
    assert.equal(retryRes.status, 200);
    const retryJson = await retryRes.json();
    assert.equal(retryJson.data['w2_3-2'].length, 1);
    assert.equal(retryJson.data['w2_1-1'].length, 1);
  });

  it('F28: preserves verified original author and google_classroom author when admin restores a deleted item without awarding Classroom points', async () => {
    const admin = await createMember(env, db, { userId: 'U_F28_ADMIN', displayName: 'Admin', seatNumber: 1, isAdmin: true });
    const student = await createMember(env, db, { userId: 'U_F28_STU', displayName: '王小明', seatNumber: 8 });

    // Student creates an item.
    const stuCreate = await (
      await postTodos(student.token, {
        todos: {
          'w3_2-1': [
            {
              text: '[作業] 生物實驗報告',
              category: 'homework',
              done: false,
              createdAt: '2026-09-15T01:00:00.000Z',
            },
          ],
        },
      })
    ).json();
    const originalItem = stuCreate.data['w3_2-1'][0];
    assert.equal(originalItem.author.userId, 'U_F28_STU');

    // Admin deletes it.
    const delRes = await (
      await postTodos(admin.token, {
        todos: {},
        baseUpdatedAt: stuCreate.updatedAt,
      })
    ).json();
    assert.deepEqual(delRes.data, {});

    // Admin restores Student's item AND a Classroom item.
    const gcItem = {
      text: '[作業] 數學：第三章習題',
      category: 'homework',
      done: false,
      createdAt: '2026-09-15T02:00:00.000Z',
      author: {
        userId: 'google_classroom',
        name: 'Google Classroom',
        displayName: 'Google Classroom',
        pictureUrl: '',
        seatNumber: null,
      },
      source: {
        type: 'google_classroom',
        courseName: '數學',
        itemKey: 'cw:c1:w1',
      },
    };
    const restoreRes = await postTodos(admin.token, {
      todos: {
        'w3_2-1': [originalItem, gcItem],
      },
      baseUpdatedAt: delRes.updatedAt,
    });
    assert.equal(restoreRes.status, 200);
    const restoreJson = await restoreRes.json();
    assert.equal(restoreJson.data['w3_2-1'][0].author.userId, 'U_F28_STU');
    assert.equal(restoreJson.data['w3_2-1'][0].author.seatNumber, 8);
    assert.equal(restoreJson.data['w3_2-1'][1].author.userId, 'google_classroom');

    // Synthetic 'google_classroom' must NOT receive contributions.
    const gcContribs = db.sqlite
      .prepare("SELECT COUNT(*) AS cnt FROM contributions WHERE user_id = 'google_classroom'")
      .get();
    assert.equal(gcContribs.cnt, 0);
  });
});

describe('F23, F25, F29: Google Classroom sync, disconnect cleanup, AI context, and OAuth callback', () => {
  let db;
  let env;
  let app;
  const origFetch = globalThis.fetch;

  beforeEach(() => {
    clearIsolateCache();
    db = createSqliteD1();
    env = makeEnv(db, { GEMINI_API_KEY: 'test-gemini-key' });
    app = createApp();
  });

  afterEach(() => {
    globalThis.fetch = origFetch;
    clearIsolateCache();
  });

  it('F23 & F25: sync never records google_classroom in users/contributions; disconnect clears courses & unsynced items; AI context checks auth & staleness', async () => {
    const admin = await createMember(env, db, { userId: 'U_GC_AUD_ADMIN', displayName: 'GC Admin', seatNumber: 1, isAdmin: true });

    // Connect OAuth flow with 1 course, 1 upcoming coursework, and 1 unsynced announcement.
    const connectRes = await app.fetch(
      new Request('https://morrow.test/api/admin/google-classroom/connect', {
        headers: { Authorization: `Bearer ${admin.token}` },
      }),
      env
    );
    const state = new URL((await connectRes.json()).data.authUrl).searchParams.get('state');

    const futureDate = new Date(Date.now() + 3 * 86_400_000);
    const futureY = futureDate.getUTCFullYear();
    const futureM = futureDate.getUTCMonth() + 1;
    const futureD = futureDate.getUTCDate();
    const futureIso = `${futureY}-${String(futureM).padStart(2, '0')}-${String(futureD).padStart(2, '0')}`;
    const recentIso = new Date().toISOString();

    globalThis.fetch = async (url) => {
      const href = String(url);
      if (href === 'https://oauth2.googleapis.com/token') {
        return new Response(
          JSON.stringify({
            access_token: 'ya29.audit-access',
            refresh_token: '1//audit-refresh',
            expires_in: 3600,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (href.startsWith('https://openidconnect.googleapis.com/v1/userinfo')) {
        return new Response(JSON.stringify({ email: 'class@school.edu.tw' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (href.startsWith('https://classroom.googleapis.com/v1/courses?')) {
        return new Response(
          JSON.stringify({
            courses: [{ id: 'c-math', name: '高二數學', section: '210', courseState: 'ACTIVE' }],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (href.includes('/courseWork')) {
        return new Response(
          JSON.stringify({
            courseWork: [
              {
                id: 'cw-1',
                title: '數學習作第三章',
                description: '寫完 P.40-45',
                dueDate: { year: futureY, month: futureM, day: futureD },
                creationTime: recentIso,
                updateTime: recentIso,
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (href.includes('/announcements')) {
        return new Response(
          JSON.stringify({
            announcements: [
              {
                id: 'ann-1',
                text: '段考參考題庫已上傳',
                creationTime: recentIso,
                updateTime: recentIso,
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (href.includes('generativelanguage.googleapis.com')) {
        return new Response(
          JSON.stringify({
            candidates: [
              {
                content: {
                  parts: [
                    {
                      text: JSON.stringify({
                        action: 'add',
                        summary: '加入數學作業',
                        tasks: [
                          {
                            date: futureIso,
                            day_of_week: 1,
                            period: 1,
                            subject: '數學',
                            category: 'homework',
                            content: '數學習作第三章',
                          },
                        ],
                      }),
                    },
                  ],
                },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } });
    };

    const cbRes = await app.fetch(
      new Request(
        `https://morrow.test/api/admin/google-classroom/callback?code=code-ok&state=${encodeURIComponent(state)}`,
        { headers: { Cookie: admin.cookie } }
      ),
      env
    );
    assert.equal(cbRes.status, 302);
    assert.equal(cbRes.headers.get('location'), '/admin/?tab=classroom&gc_connected=1');

    // Run full sync (addTodos: true).
    const summary = await syncGoogleClassroom(env, { addTodos: true });
    assert.equal(summary.error, undefined);
    assert.ok(summary.tasksAdded >= 1);

    // F23: google_classroom must NOT exist in users or contributions.
    const gcUser = db.sqlite
      .prepare("SELECT COUNT(*) AS cnt FROM users WHERE user_id = 'google_classroom'")
      .get();
    const gcContrib = db.sqlite
      .prepare("SELECT COUNT(*) AS cnt FROM contributions WHERE user_id = 'google_classroom'")
      .get();
    assert.equal(gcUser.cnt, 0, 'google_classroom must not be written into users');
    assert.equal(gcContrib.cnt, 0, 'google_classroom must not be written into contributions');

    // Insert a stale cached item and an unsynced fresh item into DB.
    db.sqlite
      .prepare(
        `INSERT INTO google_classroom_items
         (item_key, course_id, course_name, item_type, title, description, due_date, alternate_link, published_at, updated_at, todo_synced, synced_task_count, fetched_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, ?)`
      )
      .run(
        'cw:c-math:stale-old',
        'c-math',
        '高二數學',
        'coursework',
        '去年過期作業',
        '早就截止了',
        '2020-01-01',
        '',
        '2020-01-01T00:00:00Z',
        '2020-01-01T00:00:00Z',
        Date.now()
      );

    // F25: While connected, buildClassroomContextForAi excludes stale items but includes fresh ones.
    const ctxConnected = await buildClassroomContextForAi(env);
    assert.ok(ctxConnected.includes('數學習作第三章'));
    assert.equal(ctxConnected.includes('去年過期作業'), false, 'stale item must be filtered from AI context');

    // F25: Disconnect clears courses and unsynced items, and AI context immediately returns ''.
    await disconnectGoogleClassroom(env);
    const remainingCourses = db.sqlite.prepare('SELECT COUNT(*) AS cnt FROM google_classroom_courses').get();
    const remainingUnsynced = db.sqlite
      .prepare('SELECT COUNT(*) AS cnt FROM google_classroom_items WHERE synced_task_count = 0')
      .get();
    assert.equal(remainingCourses.cnt, 0, 'courses cache must be cleared on disconnect');
    assert.equal(remainingUnsynced.cnt, 0, 'unsynced items cache must be cleared on disconnect');
    const ctxDisconnected = await buildClassroomContextForAi(env);
    assert.equal(ctxDisconnected, '', 'AI context must be empty when disconnected');
  });

  it('F29: OAuth callback redirects to gc_error=sync_failed when initial Classroom sync fails', async () => {
    const admin = await createMember(env, db, { userId: 'U_F29_ADMIN', displayName: 'F29 Admin', seatNumber: 1, isAdmin: true });
    const connectRes = await app.fetch(
      new Request('https://morrow.test/api/admin/google-classroom/connect', {
        headers: { Authorization: `Bearer ${admin.token}` },
      }),
      env
    );
    const state = new URL((await connectRes.json()).data.authUrl).searchParams.get('state');

    globalThis.fetch = async (url) => {
      const href = String(url);
      if (href === 'https://oauth2.googleapis.com/token') {
        return new Response(
          JSON.stringify({
            access_token: 'ya29.f29-access',
            refresh_token: '1//f29-refresh',
            expires_in: 3600,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (href.startsWith('https://openidconnect.googleapis.com/v1/userinfo')) {
        return new Response(JSON.stringify({ email: 'f29@school.edu.tw' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (href.startsWith('https://classroom.googleapis.com/v1/courses?')) {
        return new Response('Backend Error', { status: 503 });
      }
      return new Response('{}', { status: 200 });
    };

    const cbRes = await app.fetch(
      new Request(
        `https://morrow.test/api/admin/google-classroom/callback?code=code-f29&state=${encodeURIComponent(state)}`,
        { headers: { Cookie: admin.cookie } }
      ),
      env
    );
    assert.equal(cbRes.status, 302);
    assert.equal(cbRes.headers.get('location'), '/admin/?tab=classroom&gc_error=sync_failed');
  });
});

describe('Shared contracts & frontend audit regressions (F01, F26, F27, F28, F29, F30, F36, F37, F49, F50, P06, P08, P11)', () => {
  it('validates F01 SeatReminderAiPlanResponseSchema, F08 Todos schemas, and F50 MusicQrResponseSchema', () => {
    const planParsed = SeatReminderAiPlanResponseSchema.parse({
      success: true,
      data: [
        {
          title: '抬餐桶',
          content: '記得準時去抬餐桶',
          mode: 'order',
          count_per_time: 2,
          seat_min: 1,
          seat_max: 35,
          exclude_seats: '',
          schedule_time: '11:45',
          schedule_days: '1,2,3,4,5',
          send_format: 'text',
          is_active: true,
          next_seat: 5,
          summary: '每次 2 人',
        },
      ],
      message: '已成功分析排人邏輯！',
    });
    assert.equal(planParsed.data.length, 1);

    const qrParsed = MusicQrResponseSchema.parse({
      success: true,
      data: {
        token: 'qr-token-123',
        expiresAt: 1_900_000_000_000,
        expiresInMs: 60_000,
        rotateSec: 90,
      },
    });
    assert.equal(qrParsed.data.expiresInMs, 60_000);

    const getParsed = GetTodosResponseSchema.parse({
      success: true,
      data: {},
      updatedAt: 'v1:0123456789abcdef01234567',
    });
    assert.equal(getParsed.updatedAt, 'v1:0123456789abcdef01234567');

    const saveParsed = SaveTodosResponseSchema.parse({
      success: true,
      updatedAt: 'v1:fedcba9876543210fedcba98',
      data: {},
    });
    assert.deepEqual(saveParsed.data, {});
  });

  it('verifies frontend guards for F26, F27, F28, F29, F30, F36, F37, F49, P06, P08, P11', () => {
    const storeSrc = read('web/src/lib/store.tsx');
    const authSrc = read('web/src/lib/auth.ts');
    const dutiesSrc = read('web/src/lib/useDuties.ts');
    const nowSrc = read('web/src/lib/useNow.ts');
    const turnstileLibSrc = read('web/src/lib/turnstile.ts');
    const useTurnstileSrc = read('web/src/lib/useTurnstile.ts');
    const adminKeyFormSrc = read('web/src/components/AdminKeyForm.tsx');
    const timetableSrc = read('web/src/components/TimetableView.tsx');
    const daySheetSrc = read('web/src/components/DaySheet.tsx');
    const slotSheetSrc = read('web/src/components/SlotSheet.tsx');
    const overlaysSrc = read('web/src/components/Overlays.tsx');
    const gcSrc = read('web/src/components/admin/GoogleClassroom.tsx');

    // F08 & F27 & F36 & F37 in store.tsx / auth.ts
    assert.match(storeSrc, /baseUpdatedAt/);
    assert.match(storeSrc, /MAX_CONFLICT_RETRIES/);
    assert.match(storeSrc, /setUndo\(null\)/);
    assert.match(storeSrc, /current\?\.kind === 'slot' \? null : current/);
    assert.match(storeSrc, /isAdminShellPath/);
    assert.match(storeSrc, /authChecked/);
    assert.match(storeSrc, /storedUser\.userId !== currentUser\.userId/);
    assert.match(authSrc, /writeLocal\(KEYS\.seat, null\)/);
    assert.match(authSrc, /writeLocal\(KEYS\.pendingSlot, null\)/);

    // F07 & F28 in SlotSheet.tsx and Overlays.tsx
    assert.match(slotSheetSrc, /function canEditItem/);
    assert.match(slotSheetSrc, /await revokePromise/);
    assert.match(overlaysSrc, /\}, \[topSheet\]\);/);

    // F26 & F30 & F37 & P08 in TimetableView.tsx, DaySheet.tsx, useDuties.ts
    assert.match(timetableSrc, /today-focus is-blank/);
    assert.match(timetableSrc, /app\.authChecked && app\.user/);
    assert.match(timetableSrc, /setDutyReload\(\(n\) => n \+ 1\)/);
    assert.match(timetableSrc, /\$\{moment\.when\}值日/);
    assert.match(daySheetSrc, /目前沒有事項與值日/);
    assert.match(dutiesSrc, /window\.addEventListener\('online'/);
    assert.match(dutiesSrc, /document\.addEventListener\('visibilitychange'/);

    // F29 & P08 in GoogleClassroom.tsx
    assert.match(gcSrc, /if \(d\.skipped\)/);
    assert.match(gcSrc, /已加 \$\{/);

    // F49 & P06 in turnstile.ts, useTurnstile.ts, AdminKeyForm.tsx
    assert.match(turnstileLibSrc, /size\?: 'normal' \| 'compact' \| 'flexible'/);
    assert.match(useTurnstileSrc, /configStatus/);
    assert.match(useTurnstileSrc, /size: 'flexible'/);
    assert.match(useTurnstileSrc, /setSiteKey\(null\)/);
    assert.match(adminKeyFormSrc, /turnstile\.configStatus === 'error'/);

    // P11 in useNow.ts
    assert.match(nowSrc, /msUntilNextMinute/);
  });
});
