// Integration tests for Google Classroom sync cache retention:
// stale API coursework/announcements must not enter google_classroom_items,
// pre-existing stale cache rows without timetable records are pruned on sync,
// and already-added timetable records are preserved.

import { describe, it, beforeEach, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import { createSqliteD1 } from './helpers/d1_sqlite.mjs';
import { saveGoogleClassroomAuth } from '../worker/src/db/googleClassroom.ts';
import { getAllTodos } from '../worker/src/db/repositories.ts';
import { syncGoogleClassroom } from '../worker/src/services/googleClassroom.ts';
import { addDaysToKey, getTaipeiNowParts } from '../shared/dates.ts';

const SESSION_SECRET = 'unit-test-classroom-session-fixture';
const ACCESS_TOKEN = 'unit-test-classroom-access-fixture';
const FAKE_GEMINI_KEY = 'test-gemini-key';
const API_BASE = 'https://classroom.googleapis.com/v1';
const GEMINI_URL_PREFIX = 'https://generativelanguage.googleapis.com/v1beta/models/';
const COURSE_ID = 'course-1001';
const COURSE_NAME = '測試課程';
const COURSE_LINK = 'https://classroom.google.com/c/course-1001';
const DAY_MS = 86_400_000;
// 2026-12-26 12:00:00 Asia/Taipei: fixed clock away from Taipei midnight.
const FIXED_NOW_MS = Date.UTC(2026, 11, 26, 4, 0, 0);
const FIXED_TODAY_KEY = '2026-12-26';
const FIXED_FUTURE_KEY = '2026-12-28';

const COURSES_PATH = '/courses?courseStates=ACTIVE&pageSize=30';
const COURSEWORK_PATH = `/courses/${COURSE_ID}/courseWork?pageSize=12&orderBy=updateTime%20desc`;
const ANNOUNCEMENTS_PATH = `/courses/${COURSE_ID}/announcements?pageSize=8&orderBy=updateTime%20desc`;

const originalFetch = globalThis.fetch;
const textEncoder = new TextEncoder();

async function encryptAccessToken(plaintext) {
  const material = await crypto.subtle.digest(
    'SHA-256',
    textEncoder.encode(`google-classroom-aes:v1:${SESSION_SECRET}`)
  );
  const key = await crypto.subtle.importKey('raw', material, { name: 'AES-GCM' }, false, [
    'encrypt',
  ]);
  const iv = new Uint8Array(12);
  crypto.getRandomValues(iv);
  const cipher = new Uint8Array(
    await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, textEncoder.encode(plaintext))
  );
  const b64url = (bytes) => Buffer.from(bytes).toString('base64url');
  return `v1.${b64url(iv)}.${b64url(cipher)}`;
}

function dueDateFromKey(dateKey) {
  const [year, month, day] = dateKey.split('-').map(Number);
  return { year, month, day };
}

function isoDaysBefore(nowMs, days) {
  return new Date(nowMs - days * DAY_MS).toISOString();
}

function jsonResponse(payload) {
  return new Response(JSON.stringify(payload), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
}

async function createClassroomEnv(overrides = {}, wrapDb = (db) => db) {
  const d1 = createSqliteD1();
  const env = {
    DB: wrapDb(d1),
    SESSION_SECRET,
    ENVIRONMENT: 'local',
    ...overrides,
  };
  await saveGoogleClassroomAuth(env, {
    accountEmail: 'student@example.test',
    encryptedAccessToken: await encryptAccessToken(ACCESS_TOKEN),
    encryptedRefreshToken: '',
    tokenExpiresAt: Date.now() + 3_600_000,
    scope: 'unit-test-scope',
  });
  return { d1, env };
}

function buildGeminiAddResponse(tasks) {
  return jsonResponse({
    candidates: [
      {
        content: {
          parts: [
            {
              text: JSON.stringify({
                success: true,
                action: 'add',
                summary: `成功解析出 ${tasks.length} 筆事項`,
                tasks,
              }),
            },
          ],
        },
      },
    ],
  });
}

function geminiPromptText(geminiRequest) {
  const parts = geminiRequest.body?.contents?.[0]?.parts ?? [];
  return parts.map((part) => part.text ?? '').join('\n');
}

function installClassroomFetchMock({ courseWork, announcements, onGemini }) {
  const requests = [];
  const geminiRequests = [];
  globalThis.fetch = async (input, init = {}) => {
    const url =
      typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (url.startsWith(GEMINI_URL_PREFIX)) {
      const body = typeof init.body === 'string' ? JSON.parse(init.body) : null;
      const request = { url, method: init.method, body };
      geminiRequests.push(request);
      if (!onGemini) {
        throw new Error(`Unexpected Gemini fetch in Google Classroom cache test: ${url}`);
      }
      return onGemini(request);
    }
    requests.push(url);
    const headers = new Headers(init.headers);
    if (headers.get('authorization') !== `Bearer ${ACCESS_TOKEN}`) {
      throw new Error('Unexpected Google Classroom Authorization header');
    }
    if (url === `${API_BASE}${COURSES_PATH}`) {
      return jsonResponse({
        courses: [{ id: COURSE_ID, name: COURSE_NAME, alternateLink: COURSE_LINK }],
      });
    }
    if (url === `${API_BASE}${COURSEWORK_PATH}`) {
      return jsonResponse({ courseWork });
    }
    if (url === `${API_BASE}${ANNOUNCEMENTS_PATH}`) {
      return jsonResponse({ announcements });
    }
    // Any unexpected URL (token refresh, real network) fails loudly.
    throw new Error(`Unexpected fetch in Google Classroom cache test: ${url}`);
  };
  return { requests, geminiRequests };
}

function futureGeminiTask() {
  return {
    date: FIXED_FUTURE_KEY,
    day_of_week: 1,
    day_name: '週一',
    period: 3,
    period_name: '第3節',
    subject: '體育',
    slot_key: '3-1',
    category: 'homework',
    category_tag: '[作]',
    content: '帶運動服',
    text: '帶運動服',
  };
}

function classroomTodosFrom(todos) {
  return Object.values(todos)
    .filter(Array.isArray)
    .flat()
    .filter(
      (todo) =>
        todo.author?.userId === 'google_classroom' || todo.source?.type === 'google_classroom'
    );
}

async function insertCachedItem(d1, item) {
  await d1
    .prepare(
      `INSERT INTO google_classroom_items
         (item_key, course_id, course_name, item_type, title, description,
          due_date, due_time, alternate_link, published_at, updated_at,
          todo_synced, synced_task_count, synced_tasks_json, fetched_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .bind(
      item.itemKey,
      COURSE_ID,
      COURSE_NAME,
      item.itemType,
      item.title,
      item.description,
      item.dueDate,
      null,
      COURSE_LINK,
      item.publishedAt,
      item.updatedAt,
      item.todoSynced,
      item.syncedTaskCount,
      item.syncedTasksJson,
      item.fetchedAt
    )
    .run();
}

function readCachedRows(d1) {
  return d1.sqlite.prepare('SELECT * FROM google_classroom_items ORDER BY item_key').all();
}

describe('Google Classroom sync cache retention', () => {
  beforeEach(() => {
    mock.timers.enable({ apis: ['Date'], now: FIXED_NOW_MS });
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    mock.timers.reset();
  });

  it('stores only fresh API items and prunes stale cached rows without timetable records', async () => {
    // Fixed clock: 2026-12-26 12:00 Asia/Taipei.
    const nowMs = Date.now();
    assert.equal(getTaipeiNowParts(new Date(nowMs)).dateKey, FIXED_TODAY_KEY);
    const todayKey = FIXED_TODAY_KEY;
    const yesterdayKey = addDaysToKey(todayKey, -1);
    const futureKey = addDaysToKey(todayKey, 5);
    const lastYearKey = `${Number(todayKey.slice(0, 4)) - 1}-03-15`;
    const recentIso = isoDaysBefore(nowMs, 1);

    const courseWork = [
      {
        id: 'cw-future',
        title: '未來到期作業',
        description: '下週要交的作業',
        alternateLink: `${COURSE_LINK}/a/cw-future`,
        creationTime: recentIso,
        updateTime: recentIso,
        dueDate: dueDateFromKey(futureKey),
      },
      {
        id: 'cw-today',
        title: '今天到期作業',
        description: '今天截止的作業',
        alternateLink: `${COURSE_LINK}/a/cw-today`,
        creationTime: recentIso,
        updateTime: recentIso,
        dueDate: dueDateFromKey(todayKey),
      },
      {
        id: 'cw-yesterday',
        title: '昨天到期作業',
        description: '已過期一天的作業',
        alternateLink: `${COURSE_LINK}/a/cw-yesterday`,
        creationTime: recentIso,
        updateTime: recentIso,
        dueDate: dueDateFromKey(yesterdayKey),
      },
      {
        id: 'cw-last-year',
        title: '去年到期作業',
        description: '很久以前已過期的作業',
        alternateLink: `${COURSE_LINK}/a/cw-last-year`,
        creationTime: recentIso,
        updateTime: recentIso,
        dueDate: dueDateFromKey(lastYearKey),
      },
      {
        id: 'cw-undated-old',
        title: '無截止日舊作業',
        description: '四十天前更新',
        creationTime: isoDaysBefore(nowMs, 40),
        updateTime: isoDaysBefore(nowMs, 40),
      },
      {
        id: 'cw-undated-recent',
        title: '無截止日近期作業',
        description: '兩天前更新',
        creationTime: isoDaysBefore(nowMs, 2),
        updateTime: isoDaysBefore(nowMs, 2),
      },
    ];
    const announcements = [
      {
        id: 'ann-recent',
        text: '近期公告\n請記得帶課本',
        alternateLink: `${COURSE_LINK}/a/ann-recent`,
        creationTime: isoDaysBefore(nowMs, 2),
        updateTime: isoDaysBefore(nowMs, 2),
      },
      {
        id: 'ann-old',
        text: '過期公告\n這是三十天前的公告',
        alternateLink: `${COURSE_LINK}/a/ann-old`,
        creationTime: isoDaysBefore(nowMs, 30),
        updateTime: isoDaysBefore(nowMs, 30),
      },
    ];

    const { d1, env } = await createClassroomEnv();
    const { requests } = installClassroomFetchMock({ courseWork, announcements });

    const staleUnsyncedKey = `cw:${COURSE_ID}:legacy-expired-unsynced`;
    const staleSyncedKey = `cw:${COURSE_ID}:legacy-expired-synced`;
    const staleSyncedTasksJson = JSON.stringify([
      {
        slotKey: 'w1_1-1',
        date: addDaysToKey(todayKey, -7),
        week: 1,
        dayOfWeek: 1,
        dayName: '週一',
        period: 1,
        periodName: '第1節',
        subject: '測試',
        category: 'homework',
        text: '[作業] 既有已加入課表的舊作業',
        addedAt: isoDaysBefore(nowMs, 25),
      },
    ]);
    const staleSyncedDueDate = addDaysToKey(todayKey, -20);
    const staleSyncedFetchedAt = nowMs - 25 * DAY_MS;

    await insertCachedItem(d1, {
      itemKey: staleUnsyncedKey,
      itemType: 'coursework',
      title: '既有過期未同步作業',
      description: '這筆舊快取沒有加入課表，應該被清除',
      dueDate: addDaysToKey(todayKey, -10),
      publishedAt: isoDaysBefore(nowMs, 20),
      updatedAt: isoDaysBefore(nowMs, 20),
      todoSynced: 0,
      syncedTaskCount: 0,
      syncedTasksJson: '[]',
      fetchedAt: nowMs - 20 * DAY_MS,
    });
    await insertCachedItem(d1, {
      itemKey: staleSyncedKey,
      itemType: 'coursework',
      title: '既有過期已加入課表作業',
      description: '這筆舊快取已加入課表，應該保留',
      dueDate: staleSyncedDueDate,
      publishedAt: isoDaysBefore(nowMs, 25),
      updatedAt: isoDaysBefore(nowMs, 25),
      todoSynced: 1,
      syncedTaskCount: 1,
      syncedTasksJson: staleSyncedTasksJson,
      fetchedAt: staleSyncedFetchedAt,
    });

    const summary = await syncGoogleClassroom(env, { addTodos: false });

    assert.equal(summary.error, undefined);
    assert.equal(summary.skipped, undefined);
    assert.equal(summary.coursesSynced, 1);
    // 8 API items returned (6 coursework + 2 announcements); only 4 are fresh.
    assert.equal(summary.itemsFetched, 4);
    assert.equal(summary.tasksAdded, 0);

    const rows = readCachedRows(d1);
    const rowByKey = new Map(rows.map((row) => [row.item_key, row]));

    const expectedKeys = [
      `ann:${COURSE_ID}:ann-recent`,
      `cw:${COURSE_ID}:cw-future`,
      `cw:${COURSE_ID}:cw-today`,
      `cw:${COURSE_ID}:cw-undated-recent`,
      staleSyncedKey,
    ].sort();
    assert.deepEqual(
      rows.map((row) => row.item_key),
      expectedKeys
    );

    for (const staleKey of [
      `cw:${COURSE_ID}:cw-yesterday`,
      `cw:${COURSE_ID}:cw-last-year`,
      `cw:${COURSE_ID}:cw-undated-old`,
      `ann:${COURSE_ID}:ann-old`,
      staleUnsyncedKey,
    ]) {
      assert.equal(rowByKey.has(staleKey), false, `${staleKey} must not be cached`);
    }

    const freshAnnouncement = rowByKey.get(`ann:${COURSE_ID}:ann-recent`);
    assert.ok(freshAnnouncement);
    assert.equal(freshAnnouncement.item_type, 'announcement');
    assert.equal(freshAnnouncement.title, '近期公告');
    assert.equal(freshAnnouncement.description, '近期公告\n請記得帶課本');
    assert.equal(freshAnnouncement.due_date, null);
    assert.equal(freshAnnouncement.course_name, COURSE_NAME);
    assert.equal(freshAnnouncement.todo_synced, 0);
    assert.equal(freshAnnouncement.synced_task_count, 0);

    const freshToday = rowByKey.get(`cw:${COURSE_ID}:cw-today`);
    assert.ok(freshToday);
    assert.equal(freshToday.item_type, 'coursework');
    assert.equal(freshToday.title, '今天到期作業');
    assert.equal(freshToday.due_date, todayKey);
    assert.equal(freshToday.due_time, null);

    const freshFuture = rowByKey.get(`cw:${COURSE_ID}:cw-future`);
    assert.ok(freshFuture);
    assert.equal(freshFuture.due_date, futureKey);

    const freshUndated = rowByKey.get(`cw:${COURSE_ID}:cw-undated-recent`);
    assert.ok(freshUndated);
    assert.equal(freshUndated.due_date, null);
    assert.equal(freshUndated.title, '無截止日近期作業');

    const kept = rowByKey.get(staleSyncedKey);
    assert.ok(kept);
    assert.equal(kept.title, '既有過期已加入課表作業');
    assert.equal(kept.description, '這筆舊快取已加入課表，應該保留');
    assert.equal(kept.due_date, staleSyncedDueDate);
    assert.equal(kept.todo_synced, 1);
    assert.equal(kept.synced_task_count, 1);
    assert.equal(kept.synced_tasks_json, staleSyncedTasksJson);
    assert.equal(kept.fetched_at, staleSyncedFetchedAt);

    assert.deepEqual(
      requests.sort(),
      [
        `${API_BASE}${ANNOUNCEMENTS_PATH}`,
        `${API_BASE}${COURSES_PATH}`,
        `${API_BASE}${COURSEWORK_PATH}`,
      ].sort()
    );

    const authRow = d1.sqlite.prepare('SELECT last_synced_at, last_error FROM google_classroom_auth').get();
    assert.ok(authRow.last_synced_at > 0);
    assert.equal(authRow.last_error, '');
  });

  it('reports only fresh items in itemsFetched when most API items are stale', async () => {
    // Fixed clock: 2026-12-26 12:00 Asia/Taipei.
    const nowMs = Date.now();
    const todayKey = FIXED_TODAY_KEY;
    const freshKey = addDaysToKey(todayKey, 3);
    const recentIso = isoDaysBefore(nowMs, 1);

    const { d1, env } = await createClassroomEnv();
    installClassroomFetchMock({
      courseWork: [
        {
          id: 'cw-only-fresh',
          title: '近期作業',
          description: '還沒到期',
          creationTime: recentIso,
          updateTime: recentIso,
          dueDate: dueDateFromKey(freshKey),
        },
        {
          id: 'cw-past',
          title: '已截止作業',
          description: '過期',
          creationTime: recentIso,
          updateTime: recentIso,
          dueDate: dueDateFromKey(addDaysToKey(todayKey, -2)),
        },
        {
          id: 'cw-undated-old',
          title: '很舊的無截止日作業',
          description: '過期',
          creationTime: isoDaysBefore(nowMs, 45),
          updateTime: isoDaysBefore(nowMs, 45),
        },
      ],
      announcements: [
        {
          id: 'ann-old',
          text: '二十天前的公告',
          creationTime: isoDaysBefore(nowMs, 20),
          updateTime: isoDaysBefore(nowMs, 20),
        },
      ],
    });

    const summary = await syncGoogleClassroom(env, { addTodos: false });

    assert.equal(summary.error, undefined);
    assert.equal(summary.itemsFetched, 1);
    const rows = readCachedRows(d1);
    assert.deepEqual(
      rows.map((row) => row.item_key),
      [`cw:${COURSE_ID}:cw-only-fresh`]
    );
    assert.equal(rows[0].due_date, freshKey);
  });

  it('never sends legacy stale unsynced items to Gemini when addTodos is enabled', async () => {
    const { d1, env } = await createClassroomEnv({ GEMINI_API_KEY: FAKE_GEMINI_KEY });
    const nowMs = Date.now();
    const staleCourseworkKey = `cw:${COURSE_ID}:legacy-stale-undated`;
    const staleAnnouncementKey = `ann:${COURSE_ID}:legacy-stale-announcement`;

    // Legacy stale undated coursework (updatedAt 45 days ago, never synced).
    await insertCachedItem(d1, {
      itemKey: staleCourseworkKey,
      itemType: 'coursework',
      title: '過期無截止日舊作業',
      description: '四十五天前更新且從未同步',
      dueDate: null,
      publishedAt: isoDaysBefore(nowMs, 45),
      updatedAt: isoDaysBefore(nowMs, 45),
      todoSynced: 0,
      syncedTaskCount: 0,
      syncedTasksJson: '[]',
      fetchedAt: nowMs - 45 * DAY_MS,
    });
    // Legacy stale announcement with an empty updated_at (falls back to published_at).
    await insertCachedItem(d1, {
      itemKey: staleAnnouncementKey,
      itemType: 'announcement',
      title: '四十五天前舊公告',
      description: '四十五天前舊公告\n請家長留意',
      dueDate: null,
      publishedAt: isoDaysBefore(nowMs, 45),
      updatedAt: '',
      todoSynced: 0,
      syncedTaskCount: 0,
      syncedTasksJson: '[]',
      fetchedAt: nowMs - 45 * DAY_MS,
    });

    let geminiCalls = 0;
    const { geminiRequests } = installClassroomFetchMock({
      courseWork: [],
      announcements: [],
      onGemini: () => {
        geminiCalls += 1;
        return buildGeminiAddResponse([futureGeminiTask()]);
      },
    });

    const summary = await syncGoogleClassroom(env, { addTodos: true });

    assert.equal(summary.error, undefined);
    assert.equal(summary.coursesSynced, 1);
    assert.equal(summary.itemsFetched, 0);
    assert.equal(summary.tasksAdded, 0);
    assert.equal(geminiCalls, 0);
    assert.equal(geminiRequests.length, 0);

    assert.deepEqual(readCachedRows(d1), []);
    assert.deepEqual(classroomTodosFrom(await getAllTodos(env)), []);
  });

  it('syncs only fresh unsynced items to Gemini and prunes stale cached rows', async () => {
    const { d1, env } = await createClassroomEnv({ GEMINI_API_KEY: FAKE_GEMINI_KEY });
    const nowMs = Date.now();
    const freshKey = `cw:${COURSE_ID}:legacy-fresh-undated`;
    const staleKey = `cw:${COURSE_ID}:legacy-stale-undated`;
    const freshTitle = '近期無截止日作業';
    const staleTitle = '過期無截止日舊作業';

    await insertCachedItem(d1, {
      itemKey: freshKey,
      itemType: 'coursework',
      title: freshTitle,
      description: '兩天前更新且尚未同步',
      dueDate: null,
      publishedAt: isoDaysBefore(nowMs, 2),
      updatedAt: isoDaysBefore(nowMs, 2),
      todoSynced: 0,
      syncedTaskCount: 0,
      syncedTasksJson: '[]',
      fetchedAt: nowMs - 2 * DAY_MS,
    });
    await insertCachedItem(d1, {
      itemKey: staleKey,
      itemType: 'coursework',
      title: staleTitle,
      description: '四十五天前更新且尚未同步',
      dueDate: null,
      publishedAt: isoDaysBefore(nowMs, 45),
      updatedAt: isoDaysBefore(nowMs, 45),
      todoSynced: 0,
      syncedTaskCount: 0,
      syncedTasksJson: '[]',
      fetchedAt: nowMs - 45 * DAY_MS,
    });

    const { geminiRequests } = installClassroomFetchMock({
      courseWork: [],
      announcements: [],
      onGemini: () => buildGeminiAddResponse([futureGeminiTask()]),
    });

    const summary = await syncGoogleClassroom(env, { addTodos: true });

    assert.equal(summary.error, undefined);
    assert.equal(summary.coursesSynced, 1);
    assert.equal(summary.itemsFetched, 0);
    assert.equal(summary.tasksAdded, 1);

    assert.equal(geminiRequests.length, 1);
    assert.match(geminiRequests[0].url, /^https:\/\/generativelanguage\.googleapis\.com\/v1beta\/models\//);
    const prompt = geminiPromptText(geminiRequests[0]);
    assert.ok(prompt.includes(freshTitle), 'Gemini prompt should include the fresh item');
    assert.ok(!prompt.includes(staleTitle), 'Gemini prompt should not include the stale item');

    const rows = readCachedRows(d1);
    assert.deepEqual(
      rows.map((row) => row.item_key),
      [freshKey]
    );
    const freshRow = rows[0];
    assert.equal(freshRow.todo_synced, 1);
    assert.ok(freshRow.synced_task_count >= 1);
    const syncedTasks = JSON.parse(freshRow.synced_tasks_json);
    assert.equal(syncedTasks.length, 1);
    assert.equal(syncedTasks[0].date, FIXED_FUTURE_KEY);
    assert.equal(syncedTasks[0].slotKey, 'w18_3-1');
    assert.ok(syncedTasks[0].text.includes('帶運動服'));

    const todos = await getAllTodos(env);
    assert.equal((todos['w18_3-1'] ?? []).length, 1);
    const classroomTodos = classroomTodosFrom(todos);
    assert.equal(classroomTodos.length, 1);
    assert.ok(classroomTodos[0].text.includes('帶運動服'));
    assert.equal(classroomTodos[0].source?.type, 'google_classroom');
    assert.equal(classroomTodos[0].source?.itemKey, freshKey);
    assert.equal(classroomTodos[0].author?.userId, 'google_classroom');
  });

  it('keeps stale rows away from Gemini even when pruning fails', async () => {
    const { d1, env } = await createClassroomEnv(
      { GEMINI_API_KEY: FAKE_GEMINI_KEY },
      (db) => ({
        prepare(sql) {
          if (/DELETE\s+FROM\s+google_classroom_items/i.test(sql)) {
            throw new Error('simulated prune failure');
          }
          return db.prepare(sql);
        },
        batch: (statements) => db.batch(statements),
      })
    );
    const nowMs = Date.now();
    const staleCourseworkKey = `cw:${COURSE_ID}:legacy-stale-undated`;
    const staleAnnouncementKey = `ann:${COURSE_ID}:legacy-stale-announcement`;

    await insertCachedItem(d1, {
      itemKey: staleCourseworkKey,
      itemType: 'coursework',
      title: '過期無截止日舊作業',
      description: '四十五天前更新且從未同步',
      dueDate: null,
      publishedAt: isoDaysBefore(nowMs, 45),
      updatedAt: isoDaysBefore(nowMs, 45),
      todoSynced: 0,
      syncedTaskCount: 0,
      syncedTasksJson: '[]',
      fetchedAt: nowMs - 45 * DAY_MS,
    });
    await insertCachedItem(d1, {
      itemKey: staleAnnouncementKey,
      itemType: 'announcement',
      title: '四十五天前舊公告',
      description: '四十五天前舊公告\n請家長留意',
      dueDate: null,
      publishedAt: isoDaysBefore(nowMs, 45),
      updatedAt: '',
      todoSynced: 0,
      syncedTaskCount: 0,
      syncedTasksJson: '[]',
      fetchedAt: nowMs - 45 * DAY_MS,
    });

    let geminiCalls = 0;
    const { geminiRequests } = installClassroomFetchMock({
      courseWork: [],
      announcements: [],
      onGemini: () => {
        geminiCalls += 1;
        return buildGeminiAddResponse([futureGeminiTask()]);
      },
    });

    const originalConsoleError = console.error;
    console.error = () => {};
    let summary;
    try {
      summary = await syncGoogleClassroom(env, { addTodos: true });
    } finally {
      console.error = originalConsoleError;
    }

    assert.equal(summary.error, undefined);
    assert.equal(summary.tasksAdded, 0);
    assert.equal(geminiCalls, 0);
    assert.equal(geminiRequests.length, 0);
    // Prune failed, so the rows remain cached but are still never sent to Gemini.
    assert.deepEqual(
      readCachedRows(d1).map((row) => row.item_key).sort(),
      [staleAnnouncementKey, staleCourseworkKey].sort()
    );
    assert.deepEqual(classroomTodosFrom(await getAllTodos(env)), []);
  });

  it('drops cached rows that become stale in the API response', async () => {
    const { d1, env } = await createClassroomEnv({ GEMINI_API_KEY: FAKE_GEMINI_KEY });
    const nowMs = Date.now();
    const movedEarlierKey = `cw:${COURSE_ID}:cw-moved-earlier`;
    const agedUndatedKey = `cw:${COURSE_ID}:cw-aged-undated`;
    const agedAnnouncementKey = `ann:${COURSE_ID}:ann-aged`;

    // Cached rows still look fresh, but the latest API response says they are stale.
    await insertCachedItem(d1, {
      itemKey: movedEarlierKey,
      itemType: 'coursework',
      title: '截止日被提前的作業',
      description: '原本下週截止',
      dueDate: FIXED_FUTURE_KEY,
      publishedAt: isoDaysBefore(nowMs, 2),
      updatedAt: isoDaysBefore(nowMs, 2),
      todoSynced: 0,
      syncedTaskCount: 0,
      syncedTasksJson: '[]',
      fetchedAt: nowMs - 2 * DAY_MS,
    });
    await insertCachedItem(d1, {
      itemKey: agedUndatedKey,
      itemType: 'coursework',
      title: '被改舊的無截止日作業',
      description: '快取仍顯示兩天前更新',
      dueDate: null,
      publishedAt: isoDaysBefore(nowMs, 2),
      updatedAt: isoDaysBefore(nowMs, 2),
      todoSynced: 0,
      syncedTaskCount: 0,
      syncedTasksJson: '[]',
      fetchedAt: nowMs - 2 * DAY_MS,
    });
    await insertCachedItem(d1, {
      itemKey: agedAnnouncementKey,
      itemType: 'announcement',
      title: '被改舊的公告',
      description: '快取仍顯示兩天前更新',
      dueDate: null,
      publishedAt: isoDaysBefore(nowMs, 2),
      updatedAt: isoDaysBefore(nowMs, 2),
      todoSynced: 0,
      syncedTaskCount: 0,
      syncedTasksJson: '[]',
      fetchedAt: nowMs - 2 * DAY_MS,
    });

    const pastDueKey = addDaysToKey(FIXED_TODAY_KEY, -2);
    let geminiCalls = 0;
    const { geminiRequests } = installClassroomFetchMock({
      courseWork: [
        {
          id: 'cw-moved-earlier',
          title: '截止日被提前的作業',
          description: '老師已改成兩天前截止',
          alternateLink: `${COURSE_LINK}/a/cw-moved-earlier`,
          creationTime: isoDaysBefore(nowMs, 2),
          updateTime: isoDaysBefore(nowMs, 1),
          dueDate: dueDateFromKey(pastDueKey),
        },
        {
          id: 'cw-aged-undated',
          title: '被改舊的無截止日作業',
          description: 'API 顯示四十五天前更新',
          alternateLink: `${COURSE_LINK}/a/cw-aged-undated`,
          creationTime: isoDaysBefore(nowMs, 45),
          updateTime: isoDaysBefore(nowMs, 45),
        },
      ],
      announcements: [
        {
          id: 'ann-aged',
          text: '被改舊的公告\n已是三十天前的公告',
          alternateLink: `${COURSE_LINK}/a/ann-aged`,
          creationTime: isoDaysBefore(nowMs, 30),
          updateTime: isoDaysBefore(nowMs, 30),
        },
      ],
      onGemini: () => {
        geminiCalls += 1;
        return buildGeminiAddResponse([futureGeminiTask()]);
      },
    });

    const summary = await syncGoogleClassroom(env, { addTodos: true });

    assert.equal(summary.error, undefined);
    assert.equal(summary.itemsFetched, 0);
    assert.equal(summary.tasksAdded, 0);
    assert.equal(geminiCalls, 0);
    assert.equal(geminiRequests.length, 0);
    assert.deepEqual(readCachedRows(d1), []);
    assert.deepEqual(classroomTodosFrom(await getAllTodos(env)), []);
  });
});
