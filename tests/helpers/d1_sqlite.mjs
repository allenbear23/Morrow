// D1 stand-in backed by real SQLite with the real migrations applied.
import { readdirSync, readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

const MIGRATIONS = new URL('../../migrations/', import.meta.url);

export function createSqliteD1() {
  const sqlite = new DatabaseSync(':memory:');
  for (const file of readdirSync(MIGRATIONS).filter((f) => f.endsWith('.sql')).sort()) {
    sqlite.exec(readFileSync(new URL(file, MIGRATIONS), 'utf8'));
  }
  const prepare = (sql, args = []) => ({
    bind: (...values) => prepare(sql, values),
    first: async () => sqlite.prepare(sql).get(...args) ?? null,
    all: async () => ({ success: true, results: sqlite.prepare(sql).all(...args) }),
    run: async () => {
      const { changes, lastInsertRowid } = sqlite.prepare(sql).run(...args);
      return { success: true, meta: { changes, last_row_id: Number(lastInsertRowid) } };
    },
  });
  return {
    sqlite,
    prepare: (sql) => prepare(sql),
    batch: async (statements) => {
      const results = [];
      for (const statement of statements) results.push(await statement.run());
      return results;
    },
  };
}
