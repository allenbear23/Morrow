// 貢獻分數與排行榜系統
// 分數來源：班級成員透過 AI（@Mo / 網站貼上公告給 Mo）登記事項，每筆事項記一筆貢獻。
// 分數規則：考試 +3、作業/帶東西 +2、其他事項 +1。
const db = require('./db');
const { calcWeekNum } = require('./aiParser');

const CATEGORY_POINTS = {
  exam: 3,      // 考試/測驗資訊最重
  homework: 2,  // 作業
  bring: 2,     // 帶東西
  course: 1,    // 一般課堂事項
  other: 1
};

function pointsFor(category) {
  return CATEGORY_POINTS[category] || 1;
}

function cleanName(name) {
  // 前端寫入時會把座號併進姓名（如「13號 林祺倫」），
  // 排行榜另有座號欄位顯示，故去掉前綴避免重複。
  const raw = String(name || '').trim().replace(/^\d{1,3}\s*號\s*/, '');
  return raw.slice(0, 30) || '班級成員';
}

// 去重 key：同一筆事項 (同作者、同建立時間、同文字、同類別) 只算一次。
// appendTasksToTodos 會同步寫入 standardKey 與 legacyKey 兩份副本，此 key 能一併排除。
function makeTaskKey(item) {
  const author = item.author || {};
  const uid = String(author.userId || '').trim();
  const createdAt = String(item.createdAt || '');
  const text = String(item.text || item.content || '');
  const category = String(item.category || 'other');
  return `${uid}|${createdAt}|${text}|${category}`;
}

async function getAllExistingTaskKeys() {
  const rows = await db.all(`SELECT task_key FROM contributions`);
  return new Set((rows || []).map(r => r.task_key));
}

/**
 * 將已登記事項寫入貢獻紀錄（由 appendTasksToTodos 呼叫；含同一批次內去重）
 */
async function recordContributions(taskItems) {
  const withUid = (taskItems || []).filter(t => t && t.author && String(t.author.userId || '').trim());
  if (withUid.length === 0) return { inserted: 0, total: 0 };

  const existingKeys = await getAllExistingTaskKeys();
  const batchSeen = new Set();
  let inserted = 0;

  for (const item of withUid) {
    const key = makeTaskKey(item);
    if (existingKeys.has(key) || batchSeen.has(key)) continue;
    batchSeen.add(key);
    const author = item.author || {};
    // 貢獻時間以事項建立時間為準 (回填的舊事項會落在其原始週次，不灌進本週)
    const contributedAt = (item.createdAt && !isNaN(new Date(item.createdAt).getTime()))
      ? new Date(item.createdAt).toISOString()
      : new Date().toISOString();
    try {
      await db.run(
        `INSERT INTO contributions (user_id, display_name, seat_number, category, points, task_key, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [
          String(author.userId).trim(),
          cleanName(author.displayName || author.name || '班級成員'),
          (author.seatNumber !== undefined && author.seatNumber !== null) ? parseInt(author.seatNumber, 10) : null,
          String(item.category || 'other'),
          pointsFor(item.category),
          key,
          contributedAt
        ]
      );
      inserted++;
    } catch (err) {
      console.warn('[Contributions] 寫入貢獻失敗:', err.message);
    }
  }
  return { inserted, total: withUid.length };
}

/**
 * 回收貢獻分數：事項被刪除時移除對應的貢獻紀錄。
 * 以 makeTaskKey 精確比對（同一筆事項在 todos 中的殘留副本不算），
 * 因此刪除時不會誤傷其他人的紀錄，也不受全量覆寫影響。
 * 回傳 { removed, total }。
 */
async function revokeContributions(taskItems) {
  const list = Array.isArray(taskItems) ? taskItems : (taskItems ? [taskItems] : []);
  if (list.length === 0) return { removed: 0, total: 0 };

  const keys = [];
  const seen = new Set();
  for (const item of list) {
    if (!item) continue;
    const key = makeTaskKey(item);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    keys.push(key);
  }
  if (keys.length === 0) return { removed: 0, total: 0 };

  let removed = 0;
  // 分批處理，避免佔位符數量過多
  const CHUNK = 50;
  for (let i = 0; i < keys.length; i += CHUNK) {
    const chunk = keys.slice(i, i + CHUNK);
    const placeholders = chunk.map(() => '?').join(',');
    const res = await db.run(
      `DELETE FROM contributions WHERE task_key IN (${placeholders})`,
      chunk
    );
    removed += Number(res && res.changes) || 0;
  }
  return { removed, total: keys.length };
}

let backfillStarted = false;
/**
 * 開機回填：掃描 todos 中所有帶 author.userId 的事項，
 * 補登過去已透過管理介面/手動加法累積但尚未有貢獻紀錄的分數。
 */
async function backfillContributions() {
  if (backfillStarted) return { inserted: 0, skipped: true };
  backfillStarted = true;
  try {
    const row = await db.get(`SELECT data FROM todos WHERE key = 'all'`);
    if (!row || !row.data) return { inserted: 0 };
    let data;
    try {
      data = JSON.parse(row.data);
    } catch (e) {
      return { inserted: 0 };
    }
    const seen = new Set();
    const items = [];
    for (const [k, arr] of Object.entries(data || {})) {
      if (!Array.isArray(arr)) continue;
      for (const item of arr) {
        if (!item || !item.author || !String(item.author.userId || '').trim()) continue;
        const key = makeTaskKey(item);
        if (seen.has(key)) continue;
        seen.add(key);
        items.push(item);
      }
    }
    const result = await recordContributions(items);
    if (result.inserted > 0) {
      console.log(`[Contributions] 開機回填完成：新增 ${result.inserted} 筆貢獻紀錄`);
    }
    return result;
  } catch (err) {
    console.warn('[Contributions] 開機回填失敗:', err.message);
    return { inserted: 0 };
  }
}

// 台北時區「本週」邊界 (週一 00:00 ~ 下週一 00:00)，回傳 UTC ISO 字串
function getCurrentWeekBounds() {
  const twOffsetMs = 8 * 60 * 60 * 1000;
  const now = new Date(Date.now() + twOffsetMs);
  const day = now.getUTCDay(); // 0=日 .. 6=六
  const diffToMonday = (day === 0 ? -6 : 1 - day);
  const mondayTw = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + diffToMonday));
  const weekStartUtc = new Date(mondayTw.getTime() - twOffsetMs).toISOString();
  const weekEndUtc = new Date(mondayTw.getTime() + 7 * 86400000 - twOffsetMs).toISOString();
  const mondayDateStr = mondayTw.toISOString().slice(0, 10); // 台北週一的 YYYY-MM-DD
  const fridayDateStr = new Date(mondayTw.getTime() + 4 * 86400000).toISOString().slice(0, 10);
  const mmdd = (s) => `${s.slice(5, 7)}/${s.slice(8, 10)}`;
  return {
    weekStartUtc,
    weekEndUtc,
    weekNumber: calcWeekNum(mondayDateStr),
    weekLabel: `第 ${calcWeekNum(mondayDateStr)} 週`,
    weekRangeLabel: `${mmdd(mondayDateStr)} - ${mmdd(fridayDateStr)}`
  };
}

// 注意：Postgres (node-pg) 會將未加引號的欄位別名一律轉為小寫，
// 因此查詢別名採用小寫，JS 端再對應轉換，確保 SQLite 與 Postgres 皆可運作。
const RANK_SQL = `
  SELECT
    c.user_id AS userid,
    COALESCE(NULLIF((SELECT c2.display_name FROM contributions c2
      WHERE c2.user_id = c.user_id AND c2.display_name IS NOT NULL AND c2.display_name != ''
      ORDER BY c2.created_at DESC, c2.id DESC LIMIT 1), ''), '班級成員') AS displayname,
    (SELECT c2.seat_number FROM contributions c2
      WHERE c2.user_id = c.user_id AND c2.seat_number IS NOT NULL
      ORDER BY c2.created_at DESC, c2.id DESC LIMIT 1) AS seatnumber,
    SUM(c.points) AS points,
    COUNT(*) AS taskcount
  FROM contributions c
`;

async function queryRanking(whereSql, params) {
  const rows = await db.all(`${RANK_SQL} ${whereSql} GROUP BY c.user_id ORDER BY points DESC, taskcount DESC, c.user_id ASC`, params || []);
  return (rows || []).map((r, idx) => ({
    userId: String(r.userid || ''),
    name: cleanName(r.displayname || '班級成員'),
    seatNumber: (r.seatnumber !== undefined && r.seatnumber !== null) ? parseInt(r.seatnumber, 10) : null,
    points: Number(r.points) || 0,
    taskCount: Number(r.taskcount) || 0,
    rank: idx + 1
  }));
}

/**
 * 排行榜：all = 累計，week = 本週
 */
async function getLeaderboard() {
  const bounds = getCurrentWeekBounds();
  const [all, week, meta] = await Promise.all([
    queryRanking(''),
    queryRanking('WHERE c.created_at >= ? AND c.created_at < ?', [bounds.weekStartUtc, bounds.weekEndUtc]),
    db.get(`SELECT COUNT(*) AS totaltasks, COALESCE(SUM(points), 0) AS totalpoints, COUNT(DISTINCT user_id) AS totalusers FROM contributions`)
  ]);

  const m = meta || {};
  return {
    generatedAt: new Date().toISOString(),
    scoring: CATEGORY_POINTS,
    week: {
      label: bounds.weekLabel,
      rangeLabel: bounds.weekRangeLabel,
      weekNumber: bounds.weekNumber,
      startUtc: bounds.weekStartUtc,
      endUtc: bounds.weekEndUtc,
      list: week
    },
    all: {
      list: all
    },
    meta: {
      totalTasks: Number(m.totaltasks) || 0,
      totalPoints: Number(m.totalpoints) || 0,
      totalUsers: Number(m.totalusers) || 0
    }
  };
}

module.exports = {
  CATEGORY_POINTS,
  pointsFor,
  makeTaskKey,
  recordContributions,
  revokeContributions,
  backfillContributions,
  getLeaderboard
};