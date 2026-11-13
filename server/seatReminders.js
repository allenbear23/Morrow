/**
 * 客製化座號提醒系統 (Seat Reminders Service)
 * 以使用者的座號為基礎，支援依序輪替、隨機抽籤、循環抽籤等定時與即時發送工具
 * 支援文字發送並 @該座號的 LINE 使用者
 */
const db = require('./db');
const { getSetting } = require('./config');
const { sendLinePushMessage } = require('./line');

const DAY_NAMES = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'];

const MODE_LABELS = {
  order: '依序輪替',
  random: '隨機抽籤',
  random_cycle: '循環抽籤 (不重複)',
  fixed_groups: '固定分組每週輪替'
};

const FORMAT_LABELS = {
  text: '純文字訊息 (@標註)',
  both: '文字提醒 (@標註) + 視覺卡片',
  card: '僅視覺卡片'
};

/**
 * 解析排除座號字串為整數陣列
 */
function parseExcludedSeats(str) {
  if (!str || typeof str !== 'string') return [];
  return str
    .split(/[,，\s]+/)
    .map(s => parseInt(s.trim(), 10))
    .filter(n => !isNaN(n) && n > 0);
}

function normalizeDateKey(val) {
  if (!val) return null;
  const s = String(val).trim();
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null;
}

/**
 * 解析固定分組設定（支援陣列、JSON 字串或多行文字如 "3,10\n2,11"）
 */
function parseFixedGroupsInput(input) {
  if (!input) return [];
  let raw = input;
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return [];
    if (trimmed.startsWith('[')) {
      try {
        raw = JSON.parse(trimmed);
      } catch {
        raw = trimmed.split(/\r?\n/);
      }
    } else {
      raw = trimmed.split(/\r?\n/);
    }
  }
  if (!Array.isArray(raw)) return [];
  return raw
    .map(group => {
      if (Array.isArray(group)) {
        return group.map(n => parseInt(n, 10)).filter(n => !isNaN(n) && n > 0);
      }
      return String(group || '')
        .split(/[,，、\s]+/)
        .map(s => parseInt(s.trim(), 10))
        .filter(n => !isNaN(n) && n > 0);
    })
    .filter(g => g.length > 0);
}

/**
 * 依固定分組每週順延一天規則計算指定日期的座號組別
 * 例：若第 0 週週一為 group[0]，則第 1 週 group[0] 移至週二（dayIdx 1）
 */
function getFixedGroupSeatsForDate(state, targetDateOrKey) {
  const groups = parseFixedGroupsInput(state && state.fixed_groups);
  if (groups.length === 0) return [];

  const dateKey = typeof targetDateOrKey === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(targetDateOrKey.trim())
    ? targetDateOrKey.trim()
    : getTaipeiDateKey(targetDateOrKey instanceof Date ? targetDateOrKey : new Date());

  const [y, m, d] = dateKey.split('-').map(Number);
  const targetUtc = Date.UTC(y, m - 1, d);
  const jsDay = new Date(targetUtc).getUTCDay();
  if (jsDay < 1 || jsDay > 5) return [];

  const anchorKey = normalizeDateKey(state && state.anchor_week_start) || '2026-11-09';
  const [ay, am, ad] = anchorKey.split('-').map(Number);
  const anchorUtc = Date.UTC(ay, am - 1, ad);

  const targetMondayUtc = targetUtc - (jsDay - 1) * 86400000;
  const weekDiff = Math.round((targetMondayUtc - anchorUtc) / (7 * 86400000));
  const dayIdx = jsDay - 1;
  const n = groups.length;
  const groupIdx = ((dayIdx - weekDiff) % n + n) % n;

  return [...groups[groupIdx]];
}

/**
 * 取得有效座號池
 */
function getSeatPool(seatMin = 1, seatMax = 45, excludeSeats = '') {
  const min = Math.max(1, parseInt(seatMin, 10) || 1);
  const max = Math.max(min, parseInt(seatMax, 10) || 45);
  const excluded = new Set(parseExcludedSeats(excludeSeats));
  const pool = [];
  for (let i = min; i <= max; i++) {
    if (!excluded.has(i)) {
      pool.push(i);
    }
  }
  return pool;
}

/**
 * 在已排序的座號池中，尋找 >= seat 的索引（若無則回繞至 0）
 */
function findSeatIndexAtOrAfter(pool, seat) {
  if (!Array.isArray(pool) || pool.length === 0) return 0;
  const num = parseInt(seat, 10);
  if (isNaN(num)) return 0;
  const exactIdx = pool.indexOf(num);
  if (exactIdx !== -1) return exactIdx;
  const nextIdx = pool.findIndex(s => s > num);
  return nextIdx !== -1 ? nextIdx : 0;
}

/**
 * 在已排序的座號池中，尋找嚴格 > lastSeat 的下一個索引（若 lastSeat 被排除或已達尾端則順延或回繞）
 */
function findNextSeatIndexAfter(pool, lastSeat) {
  if (!Array.isArray(pool) || pool.length === 0) return 0;
  const num = parseInt(lastSeat, 10);
  if (isNaN(num)) return 0;
  const exactIdx = pool.indexOf(num);
  if (exactIdx !== -1) return (exactIdx + 1) % pool.length;
  const nextIdx = pool.findIndex(s => s > num);
  return nextIdx !== -1 ? nextIdx : 0;
}

/**
 * 從 users 資料表建立座號 -> 使用者對映表（過濾測試帳號，同座號以最近活躍者為準）
 */
async function buildSeatUserMap() {
  const users = await db.all(
    "SELECT user_id, seat_number, display_name FROM users WHERE seat_number IS NOT NULL AND user_id NOT LIKE 'U_TEST_%' ORDER BY last_seen ASC, created_at ASC"
  );
  const userMap = new Map();
  users.forEach(u => {
    if (u.seat_number != null) {
      const seatKey = parseInt(u.seat_number, 10);
      if (!isNaN(seatKey)) {
        userMap.set(seatKey, {
          userId: u.user_id || null,
          displayName: u.display_name || ''
        });
      }
    }
  });
  return userMap;
}

/**
 * 計算依序輪替項目的下一次起始座號
 */
function computeNextOrderSeat(r, state) {
  if (r.mode !== 'order') return null;
  const pool = getSeatPool(r.seat_min, r.seat_max, r.exclude_seats);
  if (pool.length === 0) return null;
  const curState = state || (typeof r.current_state === 'string' ? JSON.parse(r.current_state || '{}') : (r.current_state || {}));
  if (curState.next_seat !== undefined && curState.next_seat !== null && curState.next_seat !== '') {
    const targetSeat = parseInt(curState.next_seat, 10);
    if (!isNaN(targetSeat)) {
      return pool[findSeatIndexAtOrAfter(pool, targetSeat)];
    }
  }
  const lastSeat = curState.last_seat;
  if (lastSeat !== undefined && lastSeat !== null) {
    return pool[findNextSeatIndexAfter(pool, lastSeat)];
  }
  return pool[0];
}

function getTaipeiDateKey(date = new Date()) {
  const d = date instanceof Date ? date : new Date(date);
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Taipei' }).format(d);
}

function getOrderBatchSeats(r, state, pool) {
  if (!Array.isArray(pool) || pool.length === 0) return [];
  const count = Math.min(r.count_per_time || 1, pool.length);
  let startIndex = 0;
  if (state.next_seat !== undefined && state.next_seat !== null && String(state.next_seat).trim() !== '') {
    startIndex = findSeatIndexAtOrAfter(pool, state.next_seat);
  } else if (state.last_seat !== undefined && state.last_seat !== null) {
    startIndex = findNextSeatIndexAfter(pool, state.last_seat);
  }
  const seats = [];
  for (let i = 0; i < count; i++) {
    seats.push(pool[(startIndex + i) % pool.length]);
  }
  return seats;
}

function formatSeatReminderRow(row, todayDateKey = getTaipeiDateKey()) {
  let state = {};
  try {
    state = typeof row.current_state === 'string' ? JSON.parse(row.current_state || '{}') : (row.current_state || {});
  } catch {
    state = {};
  }
  const sendFormat = ['text', 'both', 'card'].includes(row.send_format) ? row.send_format : 'text';
  const pool = getSeatPool(row.seat_min, row.seat_max, row.exclude_seats);
  const count = pool.length > 0 ? Math.min(row.count_per_time || 1, pool.length) : 0;
  const hasExplicitNextSeat = state.next_seat !== undefined && state.next_seat !== null && String(state.next_seat).trim() !== '';

  let assignedDate = state.last_assigned_date || null;
  if (!assignedDate && state.last_assigned_at) {
    try {
      assignedDate = getTaipeiDateKey(new Date(state.last_assigned_at));
    } catch (e) {}
  }

  const validLastAssigned = count > 0
    && Array.isArray(state.last_assigned)
    && state.last_assigned.length === count
    && state.last_assigned.every(s => pool.includes(s));

  const todayAssigned = (!(row.mode === 'order' && hasExplicitNextSeat) && validLastAssigned && assignedDate === todayDateKey)
    ? state.last_assigned
    : null;

  const previewNextSeats = row.mode === 'order'
    ? getOrderBatchSeats(row, state, pool)
    : (row.mode === 'fixed_groups' ? getFixedGroupSeatsForDate(state, todayDateKey) : []);

  return {
    ...row,
    send_format: sendFormat,
    send_format_label: FORMAT_LABELS[sendFormat] || sendFormat,
    current_state: state,
    next_seat: computeNextOrderSeat(row, state),
    preview_next_seats: previewNextSeats,
    today_assigned: todayAssigned,
    has_explicit_next_seat: hasExplicitNextSeat,
    mode_label: MODE_LABELS[row.mode] || row.mode
  };
}

/**
 * 取得所有座號提醒項目
 */
async function getAllSeatReminders(targetDateKey) {
  const rows = await db.all('SELECT * FROM seat_reminders ORDER BY id ASC');
  const dateKey = targetDateKey || getTaipeiDateKey();
  return rows.map(r => formatSeatReminderRow(r, dateKey));
}

/**
 * 依 ID 取得單一提醒
 */
async function getSeatReminderById(id, targetDateKey) {
  const row = await db.get('SELECT * FROM seat_reminders WHERE id = ?', [id]);
  if (!row) return null;
  return formatSeatReminderRow(row, targetDateKey || getTaipeiDateKey());
}

/**
 * 建立新的座號提醒
 */
async function createSeatReminder(data) {
  const title = String(data.title || '').trim();
  if (!title) throw new Error('請輸入提醒名稱');

  const content = String(data.content || '').trim();
  const mode = ['order', 'random', 'random_cycle', 'fixed_groups'].includes(data.mode) ? data.mode : 'order';
  const countPerTime = Math.max(1, Math.min(20, parseInt(data.count_per_time, 10) || 1));
  const seatMin = Math.max(1, parseInt(data.seat_min, 10) || 1);
  const seatMax = Math.max(seatMin, parseInt(data.seat_max, 10) || 45);
  const excludeSeats = String(data.exclude_seats || '').trim();
  const scheduleTime = String(data.schedule_time || '07:30').trim();
  const scheduleDays = String(data.schedule_days || '1,2,3,4,5').trim();
  const sendFormat = ['text', 'both', 'card'].includes(data.send_format) ? data.send_format : 'text';
  const isActive = data.is_active === 0 || data.is_active === false ? 0 : 1;

  let stateObj = {};
  if (mode === 'fixed_groups') {
    const groups = parseFixedGroupsInput(data.fixed_groups);
    if (groups.length > 0) {
      stateObj.fixed_groups = groups;
    }
    stateObj.anchor_week_start = normalizeDateKey(data.anchor_week_start) || '2026-11-09';
  }
  if (data.next_seat !== undefined && data.next_seat !== null && String(data.next_seat).trim() !== '') {
    const nextSeatNum = parseInt(data.next_seat, 10);
    const pool = getSeatPool(seatMin, seatMax, excludeSeats);
    if (!isNaN(nextSeatNum) && pool.includes(nextSeatNum)) {
      stateObj.next_seat = nextSeatNum;
    }
  }
  const currentState = JSON.stringify(stateObj);

  const res = await db.run(`
    INSERT INTO seat_reminders (
      title, content, mode, count_per_time, seat_min, seat_max,
      exclude_seats, schedule_time, schedule_days, send_format, current_state, is_active
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `, [
    title, content, mode, countPerTime, seatMin, seatMax,
    excludeSeats, scheduleTime, scheduleDays, sendFormat, currentState, isActive
  ]);

  return await getSeatReminderById(res.lastId);
}

/**
 * 更新座號提醒
 */
async function updateSeatReminder(id, data) {
  const existing = await getSeatReminderById(id);
  if (!existing) throw new Error('找不到指定的座號提醒項目');

  const title = data.title !== undefined ? String(data.title || '').trim() : existing.title;
  if (!title) throw new Error('提醒名稱不可為空');

  const content = data.content !== undefined ? String(data.content || '').trim() : existing.content;
  const mode = data.mode !== undefined ? (['order', 'random', 'random_cycle', 'fixed_groups'].includes(data.mode) ? data.mode : existing.mode) : existing.mode;
  const countPerTime = data.count_per_time !== undefined ? Math.max(1, Math.min(20, parseInt(data.count_per_time, 10) || 1)) : existing.count_per_time;
  const seatMin = data.seat_min !== undefined ? Math.max(1, parseInt(data.seat_min, 10) || 1) : existing.seat_min;
  const seatMax = data.seat_max !== undefined ? Math.max(seatMin, parseInt(data.seat_max, 10) || 45) : existing.seat_max;
  const excludeSeats = data.exclude_seats !== undefined ? String(data.exclude_seats || '').trim() : existing.exclude_seats;
  const scheduleTime = data.schedule_time !== undefined ? String(data.schedule_time || '07:30').trim() : existing.schedule_time;
  const scheduleDays = data.schedule_days !== undefined ? String(data.schedule_days || '1,2,3,4,5').trim() : existing.schedule_days;
  const sendFormat = data.send_format !== undefined ? (['text', 'both', 'card'].includes(data.send_format) ? data.send_format : 'text') : (existing.send_format || 'text');
  const isActive = data.is_active !== undefined ? (data.is_active === 0 || data.is_active === false ? 0 : 1) : existing.is_active;

  await db.run(`
    UPDATE seat_reminders SET
      title = ?, content = ?, mode = ?, count_per_time = ?, seat_min = ?, seat_max = ?,
      exclude_seats = ?, schedule_time = ?, schedule_days = ?, send_format = ?, is_active = ?,
      updated_at = CURRENT_TIMESTAMP
    WHERE id = ?
  `, [
    title, content, mode, countPerTime, seatMin, seatMax,
    excludeSeats, scheduleTime, scheduleDays, sendFormat, isActive, id
  ]);

  if (mode === 'fixed_groups' && (data.fixed_groups !== undefined || data.anchor_week_start !== undefined)) {
    const state = typeof existing.current_state === 'string' ? JSON.parse(existing.current_state || '{}') : { ...(existing.current_state || {}) };
    if (data.fixed_groups !== undefined) {
      state.fixed_groups = parseFixedGroupsInput(data.fixed_groups);
    }
    if (data.anchor_week_start !== undefined) {
      state.anchor_week_start = normalizeDateKey(data.anchor_week_start) || state.anchor_week_start || '2026-11-09';
    }
    await db.run('UPDATE seat_reminders SET current_state = ? WHERE id = ?', [JSON.stringify(state), id]);
  }

  if (mode === 'order' && data.next_seat !== undefined && data.next_seat !== null && String(data.next_seat).trim() !== '') {
    const nextSeatNum = parseInt(data.next_seat, 10);
    const pool = getSeatPool(seatMin, seatMax, excludeSeats);
    if (isNaN(nextSeatNum) || !pool.includes(nextSeatNum)) {
      throw new Error(`指定的下次起始座號 (${data.next_seat}) 不在有效範圍 (${seatMin} ~ ${seatMax}) 或已被排除`);
    }
    if (nextSeatNum !== existing.next_seat) {
      const state = typeof existing.current_state === 'string' ? JSON.parse(existing.current_state || '{}') : { ...(existing.current_state || {}) };
      state.next_seat = nextSeatNum;
      // 明確更改起始座號時，清除先前的當日執行紀錄，讓首頁今日輪值與設定頁同步切換至新起點
      delete state.last_assigned;
      delete state.last_assigned_date;
      delete state.last_assigned_at;
      await db.run('UPDATE seat_reminders SET current_state = ? WHERE id = ?', [JSON.stringify(state), id]);
    }
  }

  return await getSeatReminderById(id);
}

/**
 * 刪除座號提醒
 */
async function deleteSeatReminder(id) {
  const res = await db.run('DELETE FROM seat_reminders WHERE id = ?', [id]);
  return res.changes > 0;
}

/**
 * 重設輪替/抽籤進度狀態
 */
async function resetSeatReminderState(id) {
  const existing = await getSeatReminderById(id);
  let nextState = {};
  if (existing && existing.mode === 'fixed_groups') {
    const oldState = existing.current_state || {};
    if (Array.isArray(oldState.fixed_groups)) {
      nextState.fixed_groups = oldState.fixed_groups;
    }
    if (oldState.anchor_week_start) {
      nextState.anchor_week_start = oldState.anchor_week_start;
    }
  }
  await db.run('UPDATE seat_reminders SET current_state = ? WHERE id = ?', [JSON.stringify(nextState), id]);
  return await getSeatReminderById(id);
}

/**
 * 核心計算：選取下一次的座號清單並比對註冊學生姓名與 LINE User ID
 */
async function pickSeatsAndMatchUsers(reminder, options = {}) {
  const pool = getSeatPool(reminder.seat_min, reminder.seat_max, reminder.exclude_seats);
  if (pool.length === 0) {
    throw new Error('目前設定的座號範圍內無可用座號（可能全被排除）');
  }

  const count = Math.min(reminder.count_per_time || 1, pool.length);
  const state = { ...(reminder.current_state || {}) };
  let pickedSeats = [];

  // 若有手動指定座號 (例如管理員手動指定本期由 1 號擔任)
  if (options && options.manualSeats) {
    const rawManual = Array.isArray(options.manualSeats) ? options.manualSeats : String(options.manualSeats).split(/[,，\s]+/);
    const validManual = rawManual
      .map(s => parseInt(s, 10))
      .filter(n => !isNaN(n) && pool.includes(n));
    if (validManual.length > 0) {
      pickedSeats = validManual;
      state.last_seat = pickedSeats[pickedSeats.length - 1];
      if (reminder.mode === 'random_cycle') {
        let drawn = Array.isArray(state.drawn_seats) ? [...state.drawn_seats] : [];
        pickedSeats.forEach(s => {
          if (!drawn.includes(s)) drawn.push(s);
        });
        state.drawn_seats = drawn;
        state.remaining_count = Math.max(0, pool.length - drawn.length);
      }
      delete state.next_seat;
    }
  }

  if (pickedSeats.length === 0) {
    if (reminder.mode === 'order') {
      // 依序輪替
      let startIndex = 0;
      if (state.next_seat !== undefined && state.next_seat !== null && String(state.next_seat).trim() !== '') {
        startIndex = findSeatIndexAtOrAfter(pool, state.next_seat);
        delete state.next_seat;
      } else {
        const lastSeat = state.last_seat;
        if (lastSeat !== undefined && lastSeat !== null) {
          startIndex = findNextSeatIndexAfter(pool, lastSeat);
        }
      }

      for (let i = 0; i < count; i++) {
        pickedSeats.push(pool[(startIndex + i) % pool.length]);
      }
      state.last_seat = pickedSeats[pickedSeats.length - 1];
    } else if (reminder.mode === 'random') {
      // 每次純隨機抽籤 (若有設定 next_seat 則優先抽出該號碼)
      if (state.next_seat !== undefined && state.next_seat !== null && String(state.next_seat).trim() !== '') {
        const targetSeat = parseInt(state.next_seat, 10);
        if (!isNaN(targetSeat) && pool.includes(targetSeat)) {
          pickedSeats.push(targetSeat);
          delete state.next_seat;
        }
      }
      const remainPool = pool.filter(s => !pickedSeats.includes(s));
      const shuffled = [...remainPool].sort(() => Math.random() - 0.5);
      while (pickedSeats.length < count && shuffled.length > 0) {
        pickedSeats.push(shuffled.pop());
      }
      pickedSeats.sort((a, b) => a - b);
    } else if (reminder.mode === 'random_cycle') {
      // 循環抽籤 (若有指定下次號碼，即使該號碼本週期已抽過，也允許再次抽出擔任)
      let drawn = Array.isArray(state.drawn_seats) ? [...state.drawn_seats] : [];
      let remaining = pool.filter(s => !drawn.includes(s));

      if (state.next_seat !== undefined && state.next_seat !== null && String(state.next_seat).trim() !== '') {
        const targetSeat = parseInt(state.next_seat, 10);
        if (!isNaN(targetSeat) && pool.includes(targetSeat)) {
          pickedSeats.push(targetSeat);
          if (!drawn.includes(targetSeat)) drawn.push(targetSeat);
          remaining = remaining.filter(s => s !== targetSeat);
          delete state.next_seat;
        }
      }

      while (pickedSeats.length < count) {
        if (remaining.length === 0) {
          drawn = [...pickedSeats];
          remaining = pool.filter(s => !pickedSeats.includes(s));
        }
        const randIdx = Math.floor(Math.random() * remaining.length);
        const picked = remaining.splice(randIdx, 1)[0];
        pickedSeats.push(picked);
        if (!drawn.includes(picked)) drawn.push(picked);
      }

      pickedSeats.sort((a, b) => a - b);
      state.drawn_seats = drawn;
      state.remaining_count = Math.max(0, pool.length - drawn.length);
    } else if (reminder.mode === 'fixed_groups') {
      const targetDate = options && options.targetDate ? new Date(options.targetDate) : new Date();
      const targetDateKey = (options && options.targetDateKey) || getTaipeiDateKey(targetDate);
      const groupSeats = getFixedGroupSeatsForDate(state, targetDateKey);
      if (groupSeats.length === 0) {
        throw new Error('固定分組未設定或非平日輪值日（僅週一至週五輪替）');
      }
      pickedSeats = groupSeats;
      state.last_seat = pickedSeats[pickedSeats.length - 1];
    }
  }

  const now = options && options.targetDate ? new Date(options.targetDate) : new Date();
  const twDateStr = (options && options.targetDateKey) || getTaipeiDateKey(now);
  state.last_assigned = pickedSeats;
  state.last_assigned_date = twDateStr;
  state.last_assigned_at = now.toISOString();

  // 比對 users 資料表找出對應座號的同學與 LINE User ID
  const userMap = await buildSeatUserMap();

  const assignedList = pickedSeats.map(seat => {
    const matched = userMap.get(seat);
    const name = matched ? matched.displayName : '';
    const userId = matched ? matched.userId : null;
    return {
      seat,
      name,
      userId,
      label: name ? `${seat} 號 (${name})` : `${seat} 號`
    };
  });

  return { pickedSeats, assignedList, nextState: state };
}

/**
 * 建立以文字發送並包含 LINE @座號使用者的文字訊息 (支援 LINE 官方 mention 規範)
 */
function buildSeatReminderTextMessage(reminder, assignedList) {
  const substitution = {};
  let text = `【${reminder.title}】\n排定同學：`;

  assignedList.forEach((item, idx) => {
    if (idx > 0) {
      text += '、';
    }

    // 具有合法 LINE userId (U 開頭) 的同學使用 Text Message v2 substitution mention
    if (item.userId && String(item.userId).startsWith('U')) {
      const placeholder = `mentionUser${idx}`;
      text += `{${placeholder}}`;
      if (item.name) {
        text += ` (${item.seat}號)`;
      }
      substitution[placeholder] = {
        type: 'mention',
        mentionee: {
          type: 'user',
          userId: String(item.userId).trim()
        }
      };
    } else {
      // 無 userId 的同學僅顯示純文字
      text += item.name ? `@${item.name} (${item.seat}號)` : `@${item.seat}號`;
    }
  });

  if (reminder.content && reminder.content.trim()) {
    text += `\n\n任務說明：\n${reminder.content.trim()}`;
  }

  const message = {
    type: 'textV2',
    text
  };

  if (Object.keys(substitution).length > 0) {
    message.substitution = substitution;
  }

  return message;
}

/**
 * 建立座號提醒專用 LINE Flex Message 卡片
 */
function buildSeatReminderFlexMessage(reminder, assignedList, siteUrl = 'https://smartreminder-cwaw.onrender.com') {
  const now = new Date();
  const month = now.getMonth() + 1;
  const date = now.getDate();
  const dayName = DAY_NAMES[now.getDay()];
  const dateStr = `${month}月${date}日 ${dayName}`;

  // 學生號碼標籤盒
  const studentRows = assignedList.map(item => {
    return {
      type: 'box',
      layout: 'horizontal',
      backgroundColor: '#F1F5F9',
      cornerRadius: 'md',
      paddingAll: 'md',
      margin: 'sm',
      alignItems: 'center',
      contents: [
        {
          type: 'box',
          layout: 'horizontal',
          backgroundColor: '#0F172A',
          cornerRadius: 'sm',
          width: '56px',
          paddingTop: 'xs',
          paddingBottom: 'xs',
          justifyContent: 'center',
          alignItems: 'center',
          flex: 0,
          contents: [
            {
              type: 'text',
              text: `${item.seat} 號`,
              size: 'sm',
              color: '#FFFFFF',
              weight: 'bold',
              align: 'center'
            }
          ]
        },
        {
          type: 'text',
          text: item.name ? item.name : '（尚未登記姓名）',
          size: 'md',
          weight: 'bold',
          color: item.name ? '#0F172A' : '#94A3B8',
          margin: 'md',
          flex: 1
        }
      ]
    };
  });

  const bodyContents = [
    {
      type: 'box',
      layout: 'horizontal',
      alignItems: 'center',
      contents: [
        {
          type: 'text',
          text: reminder.title,
          size: 'xl',
          weight: 'bold',
          color: '#0F172A',
          flex: 1
        },
        {
          type: 'box',
          layout: 'horizontal',
          backgroundColor: '#EEF2FF',
          cornerRadius: 'sm',
          paddingStart: 'sm',
          paddingEnd: 'sm',
          paddingTop: 'xs',
          paddingBottom: 'xs',
          flex: 0,
          contents: [
            {
              type: 'text',
              text: reminder.mode_label || MODE_LABELS[reminder.mode] || '座號提醒',
              size: 'xxs',
              color: '#4F46E5',
              weight: 'bold'
            }
          ]
        }
      ]
    },
    {
      type: 'text',
      text: dateStr,
      size: 'sm',
      color: '#64748B',
      margin: 'xs'
    },
    {
      type: 'separator',
      margin: 'md',
      color: '#CBD5E1'
    },
    {
      type: 'box',
      layout: 'vertical',
      margin: 'lg',
      contents: [
        {
          type: 'text',
          text: '今日排定名單：',
          size: 'sm',
          weight: 'bold',
          color: '#334155',
          margin: 'xs'
        },
        ...studentRows
      ]
    }
  ];

  if (reminder.content && reminder.content.trim()) {
    bodyContents.push({
      type: 'box',
      layout: 'vertical',
      margin: 'lg',
      backgroundColor: '#FEF3C7',
      cornerRadius: 'md',
      paddingAll: 'md',
      contents: [
        {
          type: 'text',
          text: '📝 任務說明',
          size: 'xs',
          weight: 'bold',
          color: '#92400E'
        },
        {
          type: 'text',
          text: reminder.content.trim(),
          size: 'sm',
          color: '#78350F',
          wrap: true,
          margin: 'xs'
        }
      ]
    });
  }

  const flexMessage = {
    type: 'flex',
    altText: `【${reminder.title}】${assignedList.map(a => a.label).join('、')}`,
    contents: {
      type: 'bubble',
      size: 'mega',
      action: {
        type: 'uri',
        uri: siteUrl
      },
      body: {
        type: 'box',
        layout: 'vertical',
        paddingAll: 'xl',
        contents: bodyContents
      },
      footer: {
        type: 'box',
        layout: 'vertical',
        paddingAll: 'md',
        contents: [
          {
            type: 'button',
            action: {
              type: 'uri',
              label: '開啟智慧提醒系統',
              uri: siteUrl
            },
            style: 'primary',
            color: '#0F172A',
            height: 'sm'
          }
        ]
      }
    }
  };

  return flexMessage;
}

/**
 * 執行座號提醒：計算號碼、更新狀態、並依格式以文字 (@座號同學) 或卡片推播至 LINE
 */
async function executeSeatReminder(id, options = { sendLine: true, dryRun: false }) {
  const reminder = await getSeatReminderById(id);
  if (!reminder) throw new Error('找不到指定的座號提醒項目');

  const { pickedSeats, assignedList, nextState } = await pickSeatsAndMatchUsers(reminder, options);

  const siteUrl = await getSetting('site_url') || 'https://smartreminder-cwaw.onrender.com';
  const textMessage = buildSeatReminderTextMessage(reminder, assignedList);
  const flexMessage = buildSeatReminderFlexMessage(reminder, assignedList, siteUrl);

  let linePushResult = null;
  let messagesToSend = [];

  // 依設定的格式決定要發送的訊息組合：預設為文字提醒 (支援 @該座號同學)
  if (reminder.send_format === 'card') {
    messagesToSend = [flexMessage];
  } else if (reminder.send_format === 'both') {
    messagesToSend = [textMessage, flexMessage];
  } else {
    messagesToSend = [textMessage];
  }

  if (options.sendLine) {
    const { sendViaSecondaryBot, resolveSecondaryBotTarget } = require('./secondaryBot');
    const target = await resolveSecondaryBotTarget(options.target);
    if (!target) {
      throw new Error('未設定推播目標群組，請先於管理後台選擇「推播目標群組」');
    }

    let mentionMsg = `【${reminder.title}】\n今日排定人員：\n`;
    const mentions = [];
    assignedList.forEach((item, idx) => {
      const atText = `@${item.name || (item.seat + '號')}`;
      const start = mentionMsg.length;
      mentionMsg += atText;
      const end = mentionMsg.length;
      mentionMsg += (item.name ? ` (${item.seat}號)` : '') + (idx < assignedList.length - 1 ? '、' : '');
      mentions.push({
        start,
        end,
        mid: item.userId ? String(item.userId).trim() : undefined,
        name: item.name
      });
    });

    if (reminder.content && reminder.content.trim()) {
      mentionMsg += `\n\n任務說明：\n${reminder.content.trim()}`;
    }

    linePushResult = await sendViaSecondaryBot(target, mentionMsg, {
      mentions,
      dryRun: !!options.dryRun
    });
    if (options.dryRun) {
      console.log(`[SeatReminder] [DryRun] 已完成藍字標註模擬 (${linePushResult?.chatName || target}):`, linePushResult?.mentionees);
    } else {
      console.log(`[SeatReminder] 已由副帳號成功發送藍字標註提醒:`, linePushResult);
    }
  }

  if (!options.dryRun) {
    await db.run(
      'UPDATE seat_reminders SET current_state = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?',
      [JSON.stringify(nextState), id]
    );
  }

  return {
    success: true,
    reminderId: id,
    title: reminder.title,
    assignedList,
    pickedSeats,
    textMessage,
    flexMessage,
    messagesCount: messagesToSend.length,
    linePushResult,
    dryRun: !!options.dryRun
  };
}

/**
 * 直接設定依序輪替的下次起始座號
 */
async function setSeatReminderNextSeat(id, nextSeat) {
  const reminder = await getSeatReminderById(id);
  if (!reminder) throw new Error('找不到指定的座號提醒項目');

  const pool = getSeatPool(reminder.seat_min, reminder.seat_max, reminder.exclude_seats);
  const seatNum = parseInt(nextSeat, 10);
  if (isNaN(seatNum) || !pool.includes(seatNum)) {
    throw new Error(`座號 ${nextSeat} 不在有效座號清單中（有效範圍：${reminder.seat_min} ~ ${reminder.seat_max}，且不可被排除）`);
  }

  const state = typeof reminder.current_state === 'string' ? JSON.parse(reminder.current_state || '{}') : { ...(reminder.current_state || {}) };
  state.next_seat = seatNum;
  delete state.last_assigned;
  delete state.last_assigned_date;
  delete state.last_assigned_at;

  await db.run(
    'UPDATE seat_reminders SET current_state = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?',
    [JSON.stringify(state), id]
  );

  return await getSeatReminderById(id);
}

/**
 * 取得目標日預計排定的班級輪值名單（如值日生、排打掃等）
 * 用於在每日主要課表卡片中一併呈現
 */
async function getScheduledDutiesForDate(targetDate = new Date()) {
  const d = targetDate instanceof Date ? targetDate : new Date(targetDate);
  const targetDateKey = getTaipeiDateKey(d);

  // 取得台灣時區對應的星期幾 (0:週日, 1:週一 ... 6:週六)
  const twWeekday = new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Taipei', weekday: 'short' }).format(d);
  const weekdayMap = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
  const jsDay = weekdayMap[twWeekday] !== undefined ? weekdayMap[twWeekday] : d.getDay();

  const allReminders = await getAllSeatReminders(targetDateKey);
  const activeReminders = allReminders.filter(r => r.is_active === 1);

  if (activeReminders.length === 0) return [];

  // 比對 users 資料表取得座號對應之學生姓名
  const userMap = await buildSeatUserMap();

  const duties = [];

  for (const reminder of activeReminders) {
    const days = (reminder.schedule_days || '1,2,3,4,5')
      .split(',')
      .map(s => parseInt(s.trim(), 10))
      .filter(n => !isNaN(n));

    // 若目標日星期不在推播日中，則略過
    if (!days.includes(jsDay)) continue;

    const pool = getSeatPool(reminder.seat_min, reminder.seat_max, reminder.exclude_seats);
    if (pool.length === 0) continue;

    const count = Math.min(reminder.count_per_time || 1, pool.length);
    const state = reminder.current_state || {};
    let pickedSeats = [];

    if (reminder.mode === 'fixed_groups') {
      pickedSeats = getFixedGroupSeatsForDate(state, targetDateKey);
      if (pickedSeats.length === 0) continue;
    } else if (Array.isArray(reminder.today_assigned) && reminder.today_assigned.length > 0) {
      pickedSeats = reminder.today_assigned;
    } else if (reminder.mode === 'order') {
      pickedSeats = Array.isArray(reminder.preview_next_seats) && reminder.preview_next_seats.length > 0
        ? reminder.preview_next_seats
        : getOrderBatchSeats(reminder, state, pool);
    } else {
      // 隨機或循環抽籤
      if (Array.isArray(state.last_assigned) && state.last_assigned.length > 0) {
        pickedSeats = state.last_assigned.filter(s => pool.includes(s)).slice(0, count);
      }
      if (pickedSeats.length === 0) {
        pickedSeats = pool.slice(0, count);
      }
    }

    const assignedList = pickedSeats.map(seat => {
      const matched = userMap.get(seat);
      const name = matched ? matched.displayName : '';
      return {
        seat,
        name,
        label: name ? `${seat} 號 (${name})` : `${seat} 號`
      };
    });

    duties.push({
      id: reminder.id,
      title: reminder.title,
      content: reminder.content || '',
      mode: reminder.mode,
      modeLabel: reminder.mode_label || reminder.mode,
      pickedSeats,
      assignedList,
      summaryText: `${reminder.title}：${assignedList.map(a => a.label).join('、')}`
    });
  }

  return duties;
}

module.exports = {
  getAllSeatReminders,
  getSeatReminderById,
  createSeatReminder,
  updateSeatReminder,
  deleteSeatReminder,
  resetSeatReminderState,
  setSeatReminderNextSeat,
  pickSeatsAndMatchUsers,
  buildSeatReminderTextMessage,
  buildSeatReminderFlexMessage,
  executeSeatReminder,
  getScheduledDutiesForDate,
  getFixedGroupSeatsForDate,
  parseFixedGroupsInput,
  MODE_LABELS,
  FORMAT_LABELS
};
