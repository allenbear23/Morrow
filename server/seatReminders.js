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
  random_cycle: '循環抽籤 (不重複)'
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
      if (pool.includes(targetSeat)) return targetSeat;
      const findNext = pool.find(s => s >= targetSeat);
      return findNext !== undefined ? findNext : pool[0];
    }
  }
  const lastSeat = curState.last_seat;
  if (lastSeat !== undefined && lastSeat !== null) {
    const idx = pool.indexOf(lastSeat);
    if (idx !== -1) {
      return pool[(idx + 1) % pool.length];
    }
  }
  return pool[0];
}

/**
 * 取得所有座號提醒項目
 */
async function getAllSeatReminders() {
  const rows = await db.all('SELECT * FROM seat_reminders ORDER BY id ASC');
  return rows.map(r => {
    let state = {};
    try {
      state = typeof r.current_state === 'string' ? JSON.parse(r.current_state || '{}') : (r.current_state || {});
    } catch {
      state = {};
    }
    const sendFormat = ['text', 'both', 'card'].includes(r.send_format) ? r.send_format : 'text';
    return {
      ...r,
      send_format: sendFormat,
      send_format_label: FORMAT_LABELS[sendFormat] || sendFormat,
      current_state: state,
      next_seat: computeNextOrderSeat(r, state),
      mode_label: MODE_LABELS[r.mode] || r.mode
    };
  });
}

/**
 * 依 ID 取得單一提醒
 */
async function getSeatReminderById(id) {
  const row = await db.get('SELECT * FROM seat_reminders WHERE id = ?', [id]);
  if (!row) return null;
  let state = {};
  try {
    state = typeof row.current_state === 'string' ? JSON.parse(row.current_state || '{}') : (row.current_state || {});
  } catch {
    state = {};
  }
  const sendFormat = ['text', 'both', 'card'].includes(row.send_format) ? row.send_format : 'text';
  return {
    ...row,
    send_format: sendFormat,
    send_format_label: FORMAT_LABELS[sendFormat] || sendFormat,
    current_state: state,
    next_seat: computeNextOrderSeat(row, state),
    mode_label: MODE_LABELS[row.mode] || row.mode
  };
}

/**
 * 建立新的座號提醒
 */
async function createSeatReminder(data) {
  const title = String(data.title || '').trim();
  if (!title) throw new Error('請輸入提醒名稱');

  const content = String(data.content || '').trim();
  const mode = ['order', 'random', 'random_cycle'].includes(data.mode) ? data.mode : 'order';
  const countPerTime = Math.max(1, Math.min(20, parseInt(data.count_per_time, 10) || 1));
  const seatMin = Math.max(1, parseInt(data.seat_min, 10) || 1);
  const seatMax = Math.max(seatMin, parseInt(data.seat_max, 10) || 45);
  const excludeSeats = String(data.exclude_seats || '').trim();
  const scheduleTime = String(data.schedule_time || '07:30').trim();
  const scheduleDays = String(data.schedule_days || '1,2,3,4,5').trim();
  const sendFormat = ['text', 'both', 'card'].includes(data.send_format) ? data.send_format : 'text';
  const isActive = data.is_active === 0 || data.is_active === false ? 0 : 1;

  let stateObj = {};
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
  const mode = data.mode !== undefined ? (['order', 'random', 'random_cycle'].includes(data.mode) ? data.mode : existing.mode) : existing.mode;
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

  if (data.next_seat !== undefined && data.next_seat !== null && String(data.next_seat).trim() !== '') {
    const nextSeatNum = parseInt(data.next_seat, 10);
    const pool = getSeatPool(seatMin, seatMax, excludeSeats);
    if (!isNaN(nextSeatNum) && pool.includes(nextSeatNum)) {
      const state = typeof existing.current_state === 'string' ? JSON.parse(existing.current_state || '{}') : { ...(existing.current_state || {}) };
      state.next_seat = nextSeatNum;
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
  await db.run('UPDATE seat_reminders SET current_state = ? WHERE id = ?', ['{}', id]);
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
        const targetSeat = parseInt(state.next_seat, 10);
        const idx = pool.indexOf(targetSeat);
        if (idx !== -1) {
          startIndex = idx;
        } else {
          const findNext = pool.findIndex(s => s >= targetSeat);
          startIndex = findNext !== -1 ? findNext : 0;
        }
        delete state.next_seat;
      } else {
        const lastSeat = state.last_seat;
        if (lastSeat !== undefined && lastSeat !== null) {
          const idx = pool.indexOf(lastSeat);
          if (idx !== -1) {
            startIndex = (idx + 1) % pool.length;
          }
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
    }
  }

  state.last_assigned = pickedSeats;
  state.last_assigned_at = new Date().toISOString();

  // 比對 users 資料表找出對應座號的同學與 LINE User ID
  const users = await db.all('SELECT user_id, seat_number, display_name FROM users WHERE seat_number IS NOT NULL');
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

  if (!options.dryRun) {
    await db.run(
      'UPDATE seat_reminders SET current_state = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?',
      [JSON.stringify(nextState), id]
    );
  }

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
    let secondaryBotSent = false;
    const isSecondaryBotEnabled = (await getSetting('secondary_bot_enabled')) === '1';

    // 1. 若啟用副帳號，優先以副帳號在群組發送具有官方藍字 @標記 (Mention) 的文字提醒
    if (isSecondaryBotEnabled && reminder.send_format !== 'card') {
      try {
        const { sendViaSecondaryBot } = require('./secondaryBot');
        const target = (await getSetting('secondary_bot_target')) || (await getSetting('line_group_id'));
        if (target) {
          let mentionMsg = `【${reminder.title}】\n今日排定人員：\n`;
          const mentions = [];
          assignedList.forEach((item, idx) => {
            const atText = `@${item.name || (item.seat + '號')}`;
            const start = mentionMsg.length;
            mentionMsg += atText;
            const end = mentionMsg.length;
            mentionMsg += (item.name ? ` (${item.seat}號)` : '') + (idx < assignedList.length - 1 ? '、' : '');
            if (item.userId && String(item.userId).startsWith('U')) {
              mentions.push({
                start,
                end,
                mid: String(item.userId).trim()
              });
            }
          });

          if (reminder.content && reminder.content.trim()) {
            mentionMsg += `\n\n任務說明：\n${reminder.content.trim()}`;
          }

          const secRes = await sendViaSecondaryBot(target, mentionMsg, { mentions });
          console.log(`[SeatReminder] 已由副帳號成功發送藍字標註提醒:`, secRes);
          secondaryBotSent = true;
        }
      } catch (secErr) {
        console.warn('[SeatReminder] 副帳號發送標註失敗，切換回主機官方 Push:', secErr.message);
      }
    }

    // 2. 官方主機器人推播：若副帳號已發送文字，則僅補發卡片；若未發送則發送完整 messagesToSend
    let officialMessages = messagesToSend;
    if (secondaryBotSent) {
      officialMessages = reminder.send_format === 'both' ? [flexMessage] : [];
    }

    if (officialMessages.length > 0) {
      const token = await getSetting('line_channel_access_token');
      const groupId = await getSetting('line_group_id');

      if (!token || !groupId) {
        throw new Error('未設定完整的 LINE Token 或目標 Group ID，無法推播');
      }

      console.log('[SeatReminder] 主機器人官方推播 payload debug:');
      console.log(JSON.stringify(officialMessages, null, 2));

      linePushResult = await sendLinePushMessage(token, groupId, officialMessages);
    }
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
  const jsDay = d.getDay(); // 0 is Sun, 1 is Mon...
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  const targetDateKey = `${yyyy}-${mm}-${dd}`;

  const allReminders = await getAllSeatReminders();
  const activeReminders = allReminders.filter(r => r.is_active === 1);

  if (activeReminders.length === 0) return [];

  // 比對 users 資料表取得座號對應之學生姓名
  const users = await db.all('SELECT user_id, seat_number, display_name FROM users WHERE seat_number IS NOT NULL');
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

    // 若該提醒當日已執行過，直接沿用當日已排定名單
    if (state.last_assigned && state.last_assigned_date === targetDateKey) {
      pickedSeats = state.last_assigned;
    } else if (reminder.mode === 'order') {
      // 依序輪替：預測下一次排定的號碼
      let startIndex = 0;
      if (state.next_seat !== undefined && state.next_seat !== null && String(state.next_seat).trim() !== '') {
        const targetSeat = parseInt(state.next_seat, 10);
        const idx = pool.indexOf(targetSeat);
        startIndex = idx !== -1 ? idx : (pool.findIndex(s => s >= targetSeat) !== -1 ? pool.findIndex(s => s >= targetSeat) : 0);
      } else if (state.last_seat !== undefined && state.last_seat !== null) {
        const idx = pool.indexOf(state.last_seat);
        if (idx !== -1) {
          startIndex = (idx + 1) % pool.length;
        }
      }
      for (let i = 0; i < count; i++) {
        pickedSeats.push(pool[(startIndex + i) % pool.length]);
      }
    } else {
      // 隨機或循環抽籤
      if (Array.isArray(state.last_assigned) && state.last_assigned.length > 0) {
        pickedSeats = state.last_assigned;
      } else {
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
  MODE_LABELS,
  FORMAT_LABELS
};
