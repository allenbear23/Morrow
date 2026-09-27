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
  const currentState = JSON.stringify({});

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
async function pickSeatsAndMatchUsers(reminder) {
  const pool = getSeatPool(reminder.seat_min, reminder.seat_max, reminder.exclude_seats);
  if (pool.length === 0) {
    throw new Error('目前設定的座號範圍內無可用座號（可能全被排除）');
  }

  const count = Math.min(reminder.count_per_time || 1, pool.length);
  const state = { ...(reminder.current_state || {}) };
  let pickedSeats = [];

  if (reminder.mode === 'order') {
    // 依序輪替
    const lastSeat = state.last_seat;
    let startIndex = 0;
    if (lastSeat !== undefined && lastSeat !== null) {
      const idx = pool.indexOf(lastSeat);
      if (idx !== -1) {
        startIndex = (idx + 1) % pool.length;
      }
    }

    for (let i = 0; i < count; i++) {
      pickedSeats.push(pool[(startIndex + i) % pool.length]);
    }
    state.last_seat = pickedSeats[pickedSeats.length - 1];
  } else if (reminder.mode === 'random') {
    // 每次純隨機抽籤
    const shuffled = [...pool].sort(() => Math.random() - 0.5);
    pickedSeats = shuffled.slice(0, count).sort((a, b) => a - b);
  } else if (reminder.mode === 'random_cycle') {
    // 循環抽籤 (抽完全部才重置循環)
    let drawn = Array.isArray(state.drawn_seats) ? [...state.drawn_seats] : [];
    let remaining = pool.filter(s => !drawn.includes(s));

    if (remaining.length < count) {
      // 剩餘人數不足一次抽取，清空循環重新開始
      drawn = [];
      remaining = [...pool];
    }

    const shuffled = [...remaining].sort(() => Math.random() - 0.5);
    pickedSeats = shuffled.slice(0, count).sort((a, b) => a - b);
    drawn.push(...pickedSeats);
    state.drawn_seats = drawn;
    state.remaining_count = pool.length - drawn.length;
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
    text += `\n\n📌 任務說明：\n${reminder.content.trim()}`;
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
          text: '📌 今日排定名單：',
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

  const { pickedSeats, assignedList, nextState } = await pickSeatsAndMatchUsers(reminder);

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
    const token = await getSetting('line_channel_access_token');
    const groupId = await getSetting('line_group_id');

    if (!token || !groupId) {
      throw new Error('未設定完整的 LINE Token 或目標 Group ID，無法推播');
    }

    console.log('[SeatReminder] 推播 payload debug:');
    console.log(JSON.stringify(messagesToSend, null, 2));

    linePushResult = await sendLinePushMessage(token, groupId, messagesToSend);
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

module.exports = {
  getAllSeatReminders,
  getSeatReminderById,
  createSeatReminder,
  updateSeatReminder,
  deleteSeatReminder,
  resetSeatReminderState,
  pickSeatsAndMatchUsers,
  buildSeatReminderTextMessage,
  buildSeatReminderFlexMessage,
  executeSeatReminder,
  MODE_LABELS,
  FORMAT_LABELS
};
