// D1 stand-in backed by real SQLite with the real migrations applied.
import { readdirSync, readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

const MIGRATIONS = new URL('../../migrations/', import.meta.url);

export function createSqliteD1() {
  const sqlite = new DatabaseSync(':memory:');
  for (const file of readdirSync(MIGRATIONS).filter((f) => f.endsWith('.sql')).sort()) {
    sqlite.exec(readFileSync(new URL(file, MIGRATIONS), 'utf8'));
  }
  const prepare = (sql, args = []) => {
    const execForBatch = () => {
      const stmt = sqlite.prepare(sql);
      if (stmt.columns().length > 0) {
        return { success: true, results: stmt.all(...args), meta: {} };
      }
      const { changes, lastInsertRowid } = stmt.run(...args);
      return { success: true, results: [], meta: { changes: Number(changes), last_row_id: Number(lastInsertRowid) } };
    };
    return {
      bind: (...values) => prepare(sql, values),
      first: async () => sqlite.prepare(sql).get(...args) ?? null,
      all: async () => ({ success: true, results: sqlite.prepare(sql).all(...args) }),
      run: async () => {
        const { changes, lastInsertRowid } = sqlite.prepare(sql).run(...args);
        return { success: true, meta: { changes: Number(changes), last_row_id: Number(lastInsertRowid) } };
      },
      _batchRun: execForBatch,
    };
  };
  let savepointSeq = 0;
  return {
    sqlite,
    prepare: (sql) => prepare(sql),
    batch: async (statements) => {
      const sp = `d1_batch_${++savepointSeq}`;
      sqlite.exec(`SAVEPOINT ${sp}`);
      try {
        const results = statements.map((statement) => statement._batchRun());
        sqlite.exec(`RELEASE SAVEPOINT ${sp}`);
        return results;
      } catch (err) {
        sqlite.exec(`ROLLBACK TO SAVEPOINT ${sp}; RELEASE SAVEPOINT ${sp}`);
        throw err;
      }
    },
  };
}
