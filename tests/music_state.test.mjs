import { beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { createApp } from '../worker/src/index.ts';
import { clearIsolateCache } from '../worker/src/db/cache.ts';

/** The real tables in memory, counting the trips a Worker would make to D1. */
class CountedD1 {
  trips = 0;
  sqlite = new DatabaseSync(':memory:');

  prepare(sql, params = []) {
    const run = () => {
      const statement = this.sqlite.prepare(sql);
      if (statement.columns().length > 0) return { success: true, results: statement.all(...params), meta: {} };
      const { changes, lastInsertRowid } = statement.run(...params);
      return { success: true, results: [], meta: { changes: Number(changes), last_row_id: Number(lastInsertRowid) } };
    };
    const trip = () => {
      this.trips += 1;
      return run();
    };
    return {
      inBatch: run,
      bind: (...args) => this.prepare(sql, args),
      first: async () => trip().results[0] ?? null,
      all: async () => trip(),
      run: async () => trip(),
    };
  }

  async batch(statements) {
    this.trips += 1;
    return statements.map((statement) => statement.inBatch());
  }
}

describe('The state of the song page', () => {
  let db;
  let state;

  beforeEach(() => {
    clearIsolateCache();
    db = new CountedD1();
    db.sqlite.exec(readFileSync(new URL('../migrations/0008_music_requests.sql', import.meta.url), 'utf8'));
    db.sqlite.exec('INSERT OR IGNORE INTO music_settings (id, skip_threshold, vote_timeout_sec, volume, version) VALUES (1, 3, 60, 100, 1)');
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
      .prepare('INSERT INTO music_queue (video_id, title, votes, voted_ids, vote_started_at, sort_order) VALUES (?, ?, ?, ?, ?, ?)')
      .run(`video-${title}`, title, votes, votes ? '["a","b"]' : '[]', startedAt, order);

  it('takes one trip to the database', async () => {
    song('second', 2);
    song('first', 1);
    db.trips = 0;
    const { data } = await state();
    assert.deepEqual(data.queue.map((s) => s.title), ['first', 'second']);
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
