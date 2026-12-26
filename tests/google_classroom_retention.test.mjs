import { beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createSqliteD1 } from './helpers/d1_sqlite.mjs';
import {
  GOOGLE_CLASSROOM_ANNOUNCEMENT_RETENTION_DAYS,
  GOOGLE_CLASSROOM_UNDATED_COURSEWORK_RETENTION_DAYS,
  isStaleClassroomItem,
  pruneStaleGoogleClassroomItems,
} from '../worker/src/db/googleClassroom.ts';

// Fixed "today" so the tests never depend on the wall clock.
const TODAY = '2026-12-26';

function shiftDay(days) {
  const d = new Date(Date.UTC(2026, 11, 26));
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

const daysAgo = (days) => shiftDay(-days);

let nextItemId = 0;

function insertItem(env, overrides = {}) {
  nextItemId += 1;
  const row = {
    item_key: `item-${nextItemId}`,
    course_id: 'course-1',
    course_name: 'Course 1',
    item_type: 'coursework',
    title: `Item ${nextItemId}`,
    description: '',
    due_date: null,
    due_time: null,
    alternate_link: '',
    published_at: '',
    updated_at: '',
    todo_synced: 0,
    synced_task_count: 0,
    fetched_at: 0,
    ...overrides,
  };
  env.DB.sqlite
    .prepare(
      `INSERT INTO google_classroom_items
         (item_key, course_id, course_name, item_type, title, description,
          due_date, due_time, alternate_link, published_at, updated_at,
          todo_synced, synced_task_count, fetched_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      row.item_key,
      row.course_id,
      row.course_name,
      row.item_type,
      row.title,
      row.description,
      row.due_date,
      row.due_time,
      row.alternate_link,
      row.published_at,
      row.updated_at,
      row.todo_synced,
      row.synced_task_count,
      row.fetched_at
    );
  return row.item_key;
}

function remainingKeys(env) {
  return new Set(
    env.DB.sqlite
      .prepare('SELECT item_key FROM google_classroom_items')
      .all()
      .map((row) => row.item_key)
  );
}

function countRows(env) {
  return env.DB.sqlite.prepare('SELECT COUNT(*) AS cnt FROM google_classroom_items').get().cnt;
}

describe('Google Classroom cache retention', () => {
  let env;

  beforeEach(() => {
    env = { DB: createSqliteD1(), ENVIRONMENT: 'local' };
  });

  it('exposes the retention policy constants', () => {
    assert.equal(GOOGLE_CLASSROOM_ANNOUNCEMENT_RETENTION_DAYS, 14);
    assert.equal(GOOGLE_CLASSROOM_UNDATED_COURSEWORK_RETENTION_DAYS, 30);
  });

  it('prunes coursework once its due date has passed, keeping today and future due dates', async () => {
    const overdue = insertItem(env, { due_date: daysAgo(1), updated_at: daysAgo(0) });
    const overdueLongAgo = insertItem(env, { due_date: daysAgo(90), updated_at: daysAgo(0) });
    const dueToday = insertItem(env, { due_date: TODAY, updated_at: daysAgo(400) });
    const dueTomorrow = insertItem(env, { due_date: shiftDay(1), updated_at: '' });
    const dueLater = insertItem(env, { due_date: shiftDay(30), updated_at: '' });

    const deleted = await pruneStaleGoogleClassroomItems(env, TODAY);

    assert.equal(deleted, 2);
    const keys = remainingKeys(env);
    assert.ok(!keys.has(overdue));
    assert.ok(!keys.has(overdueLongAgo));
    assert.deepEqual([...keys].sort(), [dueToday, dueTomorrow, dueLater].sort());
  });

  it('ages undated coursework from updatedAt with publishedAt fallback', async () => {
    const stale31 = insertItem(env, { due_date: null, updated_at: daysAgo(31) });
    const stale31Timestamp = insertItem(env, {
      due_date: null,
      updated_at: `${daysAgo(31)}T12:00:00.000Z`,
    });
    const keep30 = insertItem(env, { due_date: null, updated_at: daysAgo(30) });
    const keep29 = insertItem(env, { due_date: null, updated_at: daysAgo(29) });
    const emptyDueStale = insertItem(env, { due_date: '', updated_at: daysAgo(31) });
    const fallbackPublishedFresh = insertItem(env, {
      due_date: null,
      updated_at: '',
      published_at: daysAgo(2),
    });
    const fallbackInvalidUpdatedFresh = insertItem(env, {
      due_date: null,
      updated_at: 'not-a-date',
      published_at: daysAgo(2),
    });
    const fallbackPublishedStale = insertItem(env, {
      due_date: null,
      updated_at: '',
      published_at: daysAgo(31),
    });
    const bothEmpty = insertItem(env, { due_date: null, updated_at: '', published_at: '' });
    const bothInvalid = insertItem(env, {
      due_date: null,
      updated_at: 'bad',
      published_at: 'worse',
    });

    const deleted = await pruneStaleGoogleClassroomItems(env, TODAY);

    assert.equal(deleted, 6);
    const keys = remainingKeys(env);
    for (const stale of [
      stale31,
      stale31Timestamp,
      emptyDueStale,
      fallbackPublishedStale,
      bothEmpty,
      bothInvalid,
    ]) {
      assert.ok(!keys.has(stale), `expected ${stale} to be pruned`);
    }
    assert.deepEqual(
      [...keys].sort(),
      [keep30, keep29, fallbackPublishedFresh, fallbackInvalidUpdatedFresh].sort()
    );
  });

  it('keeps announcements for 14 days and prunes older ones', async () => {
    const stale15 = insertItem(env, {
      item_type: 'announcement',
      updated_at: daysAgo(15),
    });
    const stale15Timestamp = insertItem(env, {
      item_type: 'announcement',
      updated_at: `${daysAgo(15)}T23:59:59.000Z`,
    });
    const boundary14 = insertItem(env, {
      item_type: 'announcement',
      updated_at: daysAgo(14),
    });
    const keep13 = insertItem(env, {
      item_type: 'announcement',
      updated_at: daysAgo(13),
    });
    const fallbackFresh = insertItem(env, {
      item_type: 'announcement',
      updated_at: '',
      published_at: daysAgo(3),
    });
    const fallbackStale = insertItem(env, {
      item_type: 'announcement',
      updated_at: '',
      published_at: daysAgo(15),
    });
    const fallbackInvalidUpdated = insertItem(env, {
      item_type: 'announcement',
      updated_at: 'garbage',
      published_at: daysAgo(3),
    });
    const bothEmpty = insertItem(env, {
      item_type: 'announcement',
      updated_at: '',
      published_at: '',
    });
    // Announcements ignore due_date entirely.
    const oldWithFutureDueDate = insertItem(env, {
      item_type: 'announcement',
      due_date: shiftDay(10),
      updated_at: daysAgo(15),
    });

    const deleted = await pruneStaleGoogleClassroomItems(env, TODAY);

    assert.equal(deleted, 5);
    const keys = remainingKeys(env);
    for (const stale of [
      stale15,
      stale15Timestamp,
      fallbackStale,
      bothEmpty,
      oldWithFutureDueDate,
    ]) {
      assert.ok(!keys.has(stale), `expected ${stale} to be pruned`);
    }
    assert.deepEqual(
      [...keys].sort(),
      [boundary14, keep13, fallbackFresh, fallbackInvalidUpdated].sort()
    );
  });

  it('never deletes rows that were added to the timetable (synced_task_count > 0)', async () => {
    const syncedOverdueCoursework = insertItem(env, {
      due_date: daysAgo(10),
      todo_synced: 1,
      synced_task_count: 2,
    });
    const syncedOldAnnouncement = insertItem(env, {
      item_type: 'announcement',
      updated_at: daysAgo(100),
      todo_synced: 1,
      synced_task_count: 1,
    });
    const syncedUndatedNoDates = insertItem(env, {
      due_date: null,
      updated_at: '',
      published_at: '',
      synced_task_count: 1,
    });
    const todoSyncedButNoTasks = insertItem(env, {
      due_date: daysAgo(1),
      todo_synced: 1,
      synced_task_count: 0,
    });
    const todoSyncedOldAnnouncement = insertItem(env, {
      item_type: 'announcement',
      updated_at: daysAgo(30),
      todo_synced: 1,
      synced_task_count: 0,
    });
    const freshUnsynced = insertItem(env, { due_date: shiftDay(3), synced_task_count: 0 });

    const deleted = await pruneStaleGoogleClassroomItems(env, TODAY);

    assert.equal(deleted, 2);
    assert.deepEqual(
      [...remainingKeys(env)].sort(),
      [
        syncedOverdueCoursework,
        syncedOldAnnouncement,
        syncedUndatedNoDates,
        freshUnsynced,
      ].sort()
    );
  });

  it('returns the exact number of deleted rows and is idempotent', async () => {
    insertItem(env, { due_date: daysAgo(2) });
    insertItem(env, { item_type: 'announcement', updated_at: daysAgo(20) });
    insertItem(env, { due_date: null, updated_at: daysAgo(40) });
    insertItem(env, { due_date: TODAY });
    insertItem(env, { item_type: 'announcement', updated_at: daysAgo(1) });

    assert.equal(countRows(env), 5);
    assert.equal(await pruneStaleGoogleClassroomItems(env, TODAY), 3);
    assert.equal(countRows(env), 2);
    assert.equal(await pruneStaleGoogleClassroomItems(env, TODAY), 0);
    assert.equal(countRows(env), 2);
  });

  it('returns 0 instead of throwing when the delete fails', async () => {
    const brokenEnv = {
      DB: {
        prepare() {
          throw new Error('D1 unavailable');
        },
      },
    };
    const originalConsoleError = console.error;
    console.error = () => {};
    try {
      assert.equal(await pruneStaleGoogleClassroomItems(brokenEnv, TODAY), 0);
    } finally {
      console.error = originalConsoleError;
    }
  });

  it('SQL predicate agrees with isStaleClassroomItem on edge-case values', async () => {
    const cases = [
      { item_type: 'coursework', due_date: '2026-02-30', updated_at: daysAgo(29), published_at: '' },
      { item_type: 'coursework', due_date: '2026-02-30', updated_at: daysAgo(31), published_at: '' },
      { item_type: 'coursework', due_date: '2026-13-01', updated_at: daysAgo(29), published_at: '' },
      { item_type: 'coursework', due_date: 'not-a-date', updated_at: '', published_at: daysAgo(29) },
      { item_type: 'coursework', due_date: 'not-a-date', updated_at: '', published_at: daysAgo(31) },
      { item_type: 'coursework', due_date: '', updated_at: '', published_at: daysAgo(31) },
      { item_type: 'coursework', due_date: '0050-01-01', updated_at: daysAgo(29), published_at: '' },
      { item_type: 'coursework', due_date: '0050-01-01', updated_at: daysAgo(31), published_at: '' },
      { item_type: 'coursework', due_date: null, updated_at: 'garbage', published_at: daysAgo(29) },
      { item_type: 'coursework', due_date: null, updated_at: 'garbage', published_at: daysAgo(31) },
      { item_type: 'coursework', due_date: null, updated_at: '', published_at: '' },
      { item_type: 'coursework', due_date: '2026-12-25', updated_at: daysAgo(0), published_at: daysAgo(0) },
      { item_type: 'coursework', due_date: '2026-12-26T23:59:00Z', updated_at: '', published_at: '' },
      { item_type: 'coursework', due_date: '2026-12-25T08:00:00Z', updated_at: '', published_at: '' },
      { item_type: 'coursework', due_date: null, updated_at: daysAgo(30), published_at: daysAgo(90) },
      { item_type: 'announcement', due_date: '2026-12-01', updated_at: daysAgo(14), published_at: '' },
      { item_type: 'announcement', due_date: null, updated_at: daysAgo(15), published_at: daysAgo(1) },
      { item_type: 'announcement', due_date: null, updated_at: 'garbage', published_at: daysAgo(14) },
      { item_type: 'announcement', due_date: null, updated_at: 'garbage', published_at: daysAgo(15) },
      { item_type: 'announcement', due_date: null, updated_at: '', published_at: 'garbage' },
      { item_type: 'announcement', due_date: null, updated_at: '0050-01-01', published_at: daysAgo(1) },
      { item_type: 'announcement', due_date: null, updated_at: '0050-01-01', published_at: '' },
    ];

    const inserted = cases.map((overrides) => {
      const key = insertItem(env, overrides);
      const stale = isStaleClassroomItem(
        {
          itemType: overrides.item_type,
          dueDate: overrides.due_date,
          updatedAt: overrides.updated_at,
          publishedAt: overrides.published_at,
        },
        TODAY
      );
      return { key, stale };
    });

    const expectedDeleted = inserted.filter((entry) => entry.stale);
    const deleted = await pruneStaleGoogleClassroomItems(env, TODAY);

    assert.equal(deleted, expectedDeleted.length);
    assert.deepEqual(
      [...remainingKeys(env)].sort(),
      inserted
        .filter((entry) => !entry.stale)
        .map((entry) => entry.key)
        .sort()
    );
  });
});

describe('isStaleClassroomItem', () => {
  const base = {
    itemType: 'coursework',
    dueDate: null,
    updatedAt: '',
    publishedAt: '',
  };

  it('handles announcement boundaries and date fallbacks', () => {
    const announcement = (overrides) => ({
      ...base,
      itemType: 'announcement',
      ...overrides,
    });

    assert.equal(isStaleClassroomItem(announcement({ updatedAt: daysAgo(14) }), TODAY), false);
    assert.equal(isStaleClassroomItem(announcement({ updatedAt: daysAgo(15) }), TODAY), true);
    assert.equal(
      isStaleClassroomItem(announcement({ updatedAt: `${daysAgo(14)}T23:59:59Z` }), TODAY),
      false
    );
    assert.equal(
      isStaleClassroomItem(announcement({ updatedAt: daysAgo(15), publishedAt: daysAgo(0) }), TODAY),
      true
    );
    assert.equal(isStaleClassroomItem(announcement({ publishedAt: daysAgo(13) }), TODAY), false);
    assert.equal(
      isStaleClassroomItem(announcement({ updatedAt: 'bad', publishedAt: daysAgo(13) }), TODAY),
      false
    );
    assert.equal(isStaleClassroomItem(announcement({ publishedAt: daysAgo(15) }), TODAY), true);
    assert.equal(isStaleClassroomItem(announcement({}), TODAY), true);
    assert.equal(
      isStaleClassroomItem(announcement({ updatedAt: '2026-02-30', publishedAt: 'bad' }), TODAY),
      true
    );
  });

  it('handles coursework with due dates', () => {
    const coursework = (overrides) => ({ ...base, itemType: 'coursework', ...overrides });

    assert.equal(isStaleClassroomItem(coursework({ dueDate: daysAgo(1) }), TODAY), true);
    assert.equal(isStaleClassroomItem(coursework({ dueDate: TODAY }), TODAY), false);
    assert.equal(isStaleClassroomItem(coursework({ dueDate: shiftDay(1) }), TODAY), false);
    assert.equal(
      isStaleClassroomItem(coursework({ dueDate: daysAgo(365), updatedAt: '' }), TODAY),
      true
    );
    assert.equal(
      isStaleClassroomItem(
        coursework({ dueDate: '2026-12-25T08:00:00Z', updatedAt: daysAgo(0) }),
        TODAY
      ),
      true
    );
  });

  it('handles undated coursework boundaries and fallbacks', () => {
    const undated = (overrides) => ({ ...base, itemType: 'coursework', dueDate: null, ...overrides });

    assert.equal(isStaleClassroomItem(undated({ updatedAt: daysAgo(30) }), TODAY), false);
    assert.equal(isStaleClassroomItem(undated({ updatedAt: daysAgo(31) }), TODAY), true);
    assert.equal(isStaleClassroomItem(undated({ dueDate: '', updatedAt: daysAgo(29) }), TODAY), false);
    assert.equal(isStaleClassroomItem(undated({ dueDate: '', updatedAt: daysAgo(31) }), TODAY), true);
    assert.equal(
      isStaleClassroomItem(undated({ dueDate: '2026-02-30', updatedAt: daysAgo(29) }), TODAY),
      false
    );
    assert.equal(
      isStaleClassroomItem(undated({ dueDate: 'invalid', updatedAt: daysAgo(31) }), TODAY),
      true
    );
    assert.equal(
      isStaleClassroomItem(undated({ publishedAt: daysAgo(29) }), TODAY),
      false
    );
    assert.equal(
      isStaleClassroomItem(undated({ updatedAt: 'bad', publishedAt: daysAgo(29) }), TODAY),
      false
    );
    assert.equal(
      isStaleClassroomItem(undated({ updatedAt: 'bad', publishedAt: 'worse' }), TODAY),
      true
    );
    assert.equal(isStaleClassroomItem(undated({}), TODAY), true);
  });
});
