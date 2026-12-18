/**
 * 副機器人獨立運行版最小資料庫查詢層 (相容舊 Express 後端的 async db.get / db.all / db.run 介面)。
 * 使用 Node.js 內建 node:sqlite，唯讀查詢 line_groups 等資料表。
 */
const { getSqliteDb } = require('./config');

function requireDb() {
  const db = getSqliteDb();
  if (!db) throw new Error('node:sqlite 不可用，無法查詢 server/database.sqlite');
  return db;
}

async function get(sql, params = []) {
  return requireDb().prepare(sql).get(...params);
}

async function all(sql, params = []) {
  return requireDb().prepare(sql).all(...params);
}

async function run(sql, params = []) {
  return requireDb().prepare(sql).run(...params);
}

module.exports = { get, all, run };
