const { getSetting } = require('./config');
const {
  getAllSeatReminders,
  getSeatReminderById,
  createSeatReminder,
  updateSeatReminder,
  deleteSeatReminder,
  resetSeatReminderState,
  setSeatReminderNextSeat,
  pickSeatsAndMatchUsers,
  buildSeatReminderTextMessage,
  executeSeatReminder
} = require('./seatReminders');
const { getUsersList } = require('./security');
const db = require('./db');

/**
 * 取得 Gemini API Key
 */
async function getGeminiApiKey() {
  if (process.env.GEMINI_API_KEY && process.env.GEMINI_API_KEY.trim()) {
    return process.env.GEMINI_API_KEY.trim();
  }
  const dbKey = await getSetting('gemini_api_key');
  if (dbKey && dbKey.trim()) {
    return dbKey.trim();
  }
  return null;
}

/**
 * 探索或使用預設可用 Gemini 模型
 */
async function getPreferredGeminiModel(apiKey) {
  const candidates = [
    { name: 'gemini-2.5-flash', version: 'v1beta' },
    { name: 'gemini-2.0-flash', version: 'v1beta' },
    { name: 'gemini-1.5-flash-latest', version: 'v1beta' },
    { name: 'gemini-1.5-flash', version: 'v1beta' }
  ];
  return candidates[0];
}

/**
 * Gemini Tools 函式宣告列表 (完備工具箱)
 */
const SEAT_REMINDER_TOOLS = [
  {
    name: 'list_seat_reminders',
    description: '查詢目前系統中所有的座號提醒排程（包含各項目的 ID、名稱、任務內容、模式、每次人數、推播時間、星期、下次起始座號、排除座號與啟用狀態）。在修改、刪除或指定座號前，請務必先調用此工具確認現有項目與 ID。',
    parameters: {
      type: 'object',
      properties: {}
    }
  },
  {
    name: 'get_seat_reminder_details',
    description: '查詢單一座號提醒項目的完整詳細資訊（包含設定參數、上次選取座號、下次預計起始座號、抽籤歷史紀錄）。',
    parameters: {
      type: 'object',
      properties: {
        id: { type: 'integer', description: '提醒項目 ID' }
      },
      required: ['id']
    }
  },
  {
    name: 'preview_seat_reminder',
    description: '模擬預覽指定座號提醒項目下一次的選取結果（回傳挑選出的座號、姓名及預計推播文字）。此操作為唯讀模擬 (Dry Run)，不會改變資料庫中的輪替進度，也不會實際發送 LINE 訊息。',
    parameters: {
      type: 'object',
      properties: {
        id: { type: 'integer', description: '提醒項目 ID' },
        count: { type: 'integer', description: '模擬選取人數（可選，預設依排程設定）' }
      },
      required: ['id']
    }
  },
  {
    name: 'trigger_seat_reminder',
    description: '手動立即觸發發送指定的座號提醒推播。會透過副機器人發送通知並 @標記對應座號的同學，同時正式推進輪替或抽籤進度。',
    parameters: {
      type: 'object',
      properties: {
        id: { type: 'integer', description: '要觸發推播的提醒項目 ID' }
      },
      required: ['id']
    }
  },
  {
    name: 'get_student_roster',
    description: '查詢班級目前的學生名冊（包含座號、學生姓名與 LINE User ID 對照表）。',
    parameters: {
      type: 'object',
      properties: {}
    }
  },
  {
    name: 'find_student',
    description: '以座號或姓名（支援模糊匹配）快速查詢單一或多位學生的資訊（座號、姓名、LINE 綁定狀態）。當使用者指定某位學生（例如「小明」或「3號」）時，可利用此工具精確查得其座號。',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: '搜尋關鍵字（學生姓名或座號數字）' }
      },
      required: ['query']
    }
  },
  {
    name: 'create_seat_reminder',
    description: '建立一個新的座號提醒/輪值項目。',
    parameters: {
      type: 'object',
      properties: {
        title: { type: 'string', description: '提醒名稱（例如：今日值日生、放學大掃除、作業抽查、午餐抬餐）' },
        content: { type: 'string', description: '任務內容與職責說明（例如：負責擦黑板與開關門窗）' },
        mode: {
          type: 'string',
          enum: ['order', 'random', 'random_cycle'],
          description: '輪替模式：order（按座號依序循環）、random_cycle（循環抽籤不重複，抽完一輪才重置）、random（每次純隨機抽籤）'
        },
        count_per_time: { type: 'integer', description: '每次選取人數（預設 1，範圍 1~20）' },
        seat_min: { type: 'integer', description: '最小座號（預設 1）' },
        seat_max: { type: 'integer', description: '最大座號（預設 45 或班級最大座號）' },
        exclude_seats: { type: 'string', description: '排除的座號（以逗號分隔，例如 "3, 18, 25"；若無則為 ""）' },
        next_seat: { type: 'integer', description: '若為順序輪替 (order)，指定下次預計起始座號（預設 1）' },
        schedule_time: { type: 'string', description: '每日提醒時間（24小時制 HH:MM 格式，例如 "07:30"、"16:00"）' },
        schedule_days: {
          type: 'string',
          description: '推播星期（數字以逗號分隔，0=週日, 1=週一, 2=週二, 3=週三, 4=週四, 5=週五, 6=週六。平日上課日請填 "1,2,3,4,5"，每天填 "0,1,2,3,4,5,6"）'
        },
        send_format: {
          type: 'string',
          enum: ['text', 'both', 'card'],
          description: '發送格式（推薦 text，支援副帳號官方藍字@標記）'
        }
      },
      required: ['title']
    }
  },
  {
    name: 'batch_create_seat_reminders',
    description: '一次批次建立多個座號提醒/輪值項目（當使用者要求同時排定多個工作，例如早自習擦黑板、中午抬餐、放學倒垃圾時使用）。',
    parameters: {
      type: 'object',
      properties: {
        reminders: {
          type: 'array',
          description: '多個提醒項目的設定陣列',
          items: {
            type: 'object',
            properties: {
              title: { type: 'string' },
              content: { type: 'string' },
              mode: { type: 'string', enum: ['order', 'random', 'random_cycle'] },
              count_per_time: { type: 'integer' },
              seat_min: { type: 'integer' },
              seat_max: { type: 'integer' },
              exclude_seats: { type: 'string' },
              next_seat: { type: 'integer' },
              schedule_time: { type: 'string' },
              schedule_days: { type: 'string' },
              send_format: { type: 'string', enum: ['text', 'both', 'card'] }
            },
            required: ['title']
          }
        }
      },
      required: ['reminders']
    }
  },
  {
    name: 'update_seat_reminder',
    description: '修改現有座號提醒項目的設定參數。',
    parameters: {
      type: 'object',
      properties: {
        id: { type: 'integer', description: '要修改的提醒項目 ID' },
        title: { type: 'string', description: '提醒名稱' },
        content: { type: 'string', description: '任務說明' },
        mode: { type: 'string', enum: ['order', 'random', 'random_cycle'], description: '輪替模式' },
        count_per_time: { type: 'integer', description: '每次人數' },
        seat_min: { type: 'integer', description: '最小座號' },
        seat_max: { type: 'integer', description: '最大座號' },
        exclude_seats: { type: 'string', description: '排除座號' },
        schedule_time: { type: 'string', description: '提醒時間 (HH:MM)' },
        schedule_days: { type: 'string', description: '推播星期 (例如 "1,2,3,4,5")' },
        send_format: { type: 'string', enum: ['text', 'both', 'card'] },
        is_active: { type: 'integer', description: '1 為啟用，0 為停用' }
      },
      required: ['id']
    }
  },
  {
    name: 'set_reminder_next_seat',
    description: '指定特定輪替提醒項目的「下次預計起始座號」（僅適用於順序輪替 order 模式）。',
    parameters: {
      type: 'object',
      properties: {
        id: { type: 'integer', description: '提醒項目 ID' },
        next_seat: { type: 'integer', description: '指定的下次起始座號' }
      },
      required: ['id', 'next_seat']
    }
  },
  {
    name: 'delete_seat_reminder',
    description: '刪除指定的座號提醒項目。',
    parameters: {
      type: 'object',
      properties: {
        id: { type: 'integer', description: '要刪除的提醒項目 ID' }
      },
      required: ['id']
    }
  },
  {
    name: 'reset_reminder_state',
    description: '重置指定提醒項目的歷史抽籤紀錄或輪值進度。',
    parameters: {
      type: 'object',
      properties: {
        id: { type: 'integer', description: '要重設的提醒項目 ID' }
      },
      required: ['id']
    }
  }
];

/**
 * 規則輔助備用解析器 (當未設定 Gemini API Key 或 API 逾時時之高可用保底)
 */
async function ruleBasedFallbackParse(text, maxSeat = 45) {
  const t = String(text || '').trim();

  // 取得現有項目以供關聯比對
  let existingList = [];
  try {
    existingList = await getAllSeatReminders();
  } catch (e) {}

  // 1. 偵測刪除意圖
  if (/(?:刪除|移除|取消)\s*(?:提醒|排程|值日生|項目)?/i.test(t)) {
    let target = existingList.find(r => t.includes(r.title));
    if (!target && existingList.length === 1) target = existingList[0];
    if (target) {
      return {
        action: 'delete',
        target_id: target.id,
        title: target.title,
        summary: `已刪除「${target.title}」排程項目。`
      };
    }
  }

  // 2. 偵測重設意圖
  if (/(?:重設|重置|清空)\s*(?:進度|抽籤|狀態|歷史)?/i.test(t)) {
    let target = existingList.find(r => t.includes(r.title));
    if (!target && existingList.length === 1) target = existingList[0];
    if (target) {
      return {
        action: 'reset',
        target_id: target.id,
        title: target.title,
        summary: `已重置「${target.title}」的輪值進度。`
      };
    }
  }

  // 3. 偵測指定起始座號意圖 (例如「將今日值日生改由 15 號開始」)
  const nextSeatMatch = t.match(/(?:從|由|換成|改成)\s*(\d+)\s*號/);
  const isExplicitSetNext = /(?:換成|改成|改由|接續)/.test(t) || (nextSeatMatch && /(?:開始|接續|輪到)/.test(t) && !/(?:建立|新增|排定|打掃|大掃除|抬餐|抽查)/.test(t));
  if (isExplicitSetNext && nextSeatMatch) {
    const nextNum = parseInt(nextSeatMatch[1], 10);
    let target = existingList.find(r => t.includes(r.title));
    if (!target && existingList.length === 1) target = existingList[0];
    if (target) {
      return {
        action: 'set_next_seat',
        target_id: target.id,
        title: target.title,
        next_seat: nextNum,
        summary: `已將「${target.title}」的下次起始座號設定為 ${nextNum} 號。`
      };
    }
  }

  // 4. 新增或修改提醒項目
  let title = '班級輪值提醒';
  let content = '請依照排定座號執行任務。';
  if (/值日/i.test(t)) {
    title = '今日值日生';
    content = '負責擦黑板、維護教室整潔，放學前請確認門窗鎖妥。';
  } else if (/打掃|掃除|大掃除|整潔|環境|外掃|內掃/i.test(t)) {
    title = '環境整潔打掃';
    content = '放學後請至指定責任區完成整潔工作。';
  } else if (/抽查|作業/i.test(t)) {
    title = '作業抽查';
    content = '請抽到座號的同學於指定時間繳交作業至講桌。';
  } else if (/抬餐|午餐/i.test(t)) {
    title = '午餐抬餐人員';
    content = '中午第4節下課請前往餐梯領取班級午餐餐桶。';
  }

  let mode = 'order';
  if (/不重複|循環/i.test(t)) {
    mode = 'random_cycle';
  } else if (/隨機|抽籤/i.test(t)) {
    mode = 'random';
  }

  let count = 1;
  const countMatch = t.match(/(\d+|一|二|兩|三|四|五|六|七|八|九|十)\s*(?:個)?人/);
  if (countMatch) {
    const mapZh = { '一': 1, '二': 2, '兩': 2, '三': 3, '四': 4, '五': 5, '六': 6, '七': 7, '八': 8, '九': 9, '十': 10 };
    const rawC = countMatch[1];
    count = parseInt(rawC, 10) || mapZh[rawC] || 1;
  } else if (/雙人|兩位|二人/i.test(t)) {
    count = 2;
  } else if (/三人|三位/i.test(t)) {
    count = 3;
  }

  let nextSeat = 1;
  if (nextSeatMatch) {
    nextSeat = parseInt(nextSeatMatch[1], 10) || 1;
  }

  let excludeSeats = '';
  const excludeMatch = t.match(/(?:排除|除外|扣除|不含|跳過|請假)\s*([0-9\s,，和與及到\-號]+)/);
  if (excludeMatch) {
    const rawNums = excludeMatch[1].match(/\d+/g);
    if (rawNums) {
      excludeSeats = rawNums.join(', ');
    }
  }

  let time = /打掃|放學/i.test(t) ? '16:00' : '07:30';
  const timeMatch = t.match(/(\d{1,2})[:：](\d{2})/);
  if (timeMatch) {
    time = `${String(parseInt(timeMatch[1], 10)).padStart(2, '0')}:${timeMatch[2]}`;
  } else {
    const hourMatch = t.match(/(?:上午|早上|下午|晚上)?\s*(\d{1,2})\s*點(?:\s*(\d{1,2})\s*分)?/);
    if (hourMatch) {
      let h = parseInt(hourMatch[1], 10);
      if (/下午|晚上/i.test(t) && h < 12) h += 12;
      const m = hourMatch[2] ? String(parseInt(hourMatch[2], 10)).padStart(2, '0') : '00';
      time = `${String(h).padStart(2, '0')}:${m}`;
    }
  }

  let days = '1,2,3,4,5';
  if (/(?:週一|星期一|禮拜一)\s*(?:到|至|~|-)\s*(?:週五|星期五|禮拜五)|平日|上課日/i.test(t)) {
    days = '1,2,3,4,5';
  } else if (/每天|每日|全週/i.test(t)) {
    days = '0,1,2,3,4,5,6';
  } else if (/週五|星期五|禮拜五/i.test(t)) {
    days = '5';
  } else if (/週一|星期一|禮拜一/i.test(t)) {
    days = '1';
  }

  return {
    action: 'create',
    target_id: null,
    title,
    content,
    mode,
    count_per_time: count,
    seat_min: 1,
    seat_max: maxSeat,
    exclude_seats: excludeSeats,
    next_seat: nextSeat,
    schedule_time: time,
    schedule_days: days,
    send_format: 'text',
    is_active: 1,
    summary: `已設定「${title}」（每次 ${count} 人，${mode === 'order' ? '順序輪替' : '抽籤'}，${time} 提醒）`
  };
}

/**
 * 執行 Agent 工具調用 (分發與執行)
 */
async function dispatchToolCall(name, args, actionLogs) {
  try {
    switch (name) {
      case 'list_seat_reminders': {
        const list = await getAllSeatReminders();
        const simplified = list.map(r => ({
          id: r.id,
          title: r.title,
          content: r.content,
          mode: r.mode,
          mode_label: r.mode_label,
          count_per_time: r.count_per_time,
          schedule_time: r.schedule_time,
          schedule_days: r.schedule_days,
          exclude_seats: r.exclude_seats,
          seat_min: r.seat_min,
          seat_max: r.seat_max,
          next_seat: r.next_seat,
          is_active: r.is_active
        }));
        return { success: true, count: simplified.length, reminders: simplified };
      }

      case 'get_seat_reminder_details': {
        const item = await getSeatReminderById(args.id);
        if (!item) return { error: `找不到 ID 為 ${args.id} 的座號提醒項目` };
        return { success: true, reminder: item };
      }

      case 'preview_seat_reminder': {
        const reminder = await getSeatReminderById(args.id);
        if (!reminder) return { error: `找不到 ID 為 ${args.id} 的座號提醒` };
        const count = args.count ? Math.max(1, Math.min(20, parseInt(args.count, 10))) : reminder.count_per_time;
        const mockReminder = { ...reminder, count_per_time: count };
        const result = await pickSeatsAndMatchUsers(mockReminder);
        const previewText = buildSeatReminderTextMessage(mockReminder, result.pickedSeats, result.matchedUsers);
        return {
          success: true,
          id: reminder.id,
          title: reminder.title,
          picked_seats: result.pickedSeats,
          matched_students: result.matchedUsers.map(u => ({ seat_number: u.seat_number, name: u.display_name, userId: u.user_id })),
          preview_text: previewText
        };
      }

      case 'trigger_seat_reminder': {
        const res = await executeSeatReminder(args.id, { isManual: true });
        actionLogs.push({ action: 'trigger', id: args.id, title: res.title, picked_seats: res.picked_seats });
        return { success: true, id: args.id, result: res };
      }

      case 'get_student_roster': {
        let users = [];
        try {
          users = await getUsersList();
        } catch (e) {
          const rows = await db.all('SELECT user_id, display_name, real_name, seat_number FROM users ORDER BY seat_number ASC');
          users = rows || [];
        }
        const roster = users
          .filter(u => u.seat_number != null)
          .map(u => ({
            seat_number: u.seat_number,
            name: u.real_name || u.display_name || `座號 ${u.seat_number}`,
            userId: u.user_id
          }));
        return { success: true, total: roster.length, roster };
      }

      case 'find_student': {
        const q = String(args.query || '').trim().toLowerCase();
        let users = [];
        try {
          users = await getUsersList();
        } catch (e) {
          users = await db.all('SELECT user_id, display_name, real_name, seat_number FROM users');
        }
        const seatQueryNum = parseInt(q, 10);
        const matched = users.filter(u => {
          if (!isNaN(seatQueryNum) && u.seat_number === seatQueryNum) return true;
          const name = (u.real_name || u.display_name || '').toLowerCase();
          return name.includes(q);
        }).map(u => ({
          seat_number: u.seat_number,
          name: u.real_name || u.display_name || `座號 ${u.seat_number}`,
          userId: u.user_id
        }));
        return { success: true, query: args.query, count: matched.length, students: matched };
      }

      case 'create_seat_reminder': {
        const item = await createSeatReminder(args);
        actionLogs.push({ action: 'create', id: item.id, title: item.title, details: args });
        return { success: true, created_id: item.id, item };
      }

      case 'batch_create_seat_reminders': {
        const list = Array.isArray(args.reminders) ? args.reminders : [];
        const createdItems = [];
        for (const r of list) {
          const item = await createSeatReminder(r);
          actionLogs.push({ action: 'create', id: item.id, title: item.title, details: r });
          createdItems.push(item);
        }
        return { success: true, count: createdItems.length, created: createdItems };
      }

      case 'update_seat_reminder': {
        const item = await updateSeatReminder(args.id, args);
        actionLogs.push({ action: 'update', id: item.id, title: item.title, details: args });
        return { success: true, updated_id: item.id, item };
      }

      case 'set_reminder_next_seat': {
        const item = await setSeatReminderNextSeat(args.id, args.next_seat);
        actionLogs.push({ action: 'set_next_seat', id: item.id, title: item.title, next_seat: args.next_seat });
        return { success: true, id: item.id, next_seat: args.next_seat, item };
      }

      case 'delete_seat_reminder': {
        const existing = await getSeatReminderById(args.id);
        const title = existing ? existing.title : `ID ${args.id}`;
        await deleteSeatReminder(args.id);
        actionLogs.push({ action: 'delete', id: args.id, title });
        return { success: true, deleted_id: args.id };
      }

      case 'reset_reminder_state': {
        const item = await resetSeatReminderState(args.id);
        actionLogs.push({ action: 'reset_state', id: item.id, title: item.title });
        return { success: true, id: item.id };
      }

      default:
        return { error: `未知的工具名稱: ${name}` };
    }
  } catch (err) {
    return { error: err.message || String(err) };
  }
}

/**
 * 完整 Agent 調用迴圈（Function Calling Loop）
 */
async function runSeatRemindersAgent(userInstruction) {
  const cleanInstruction = String(userInstruction || '').trim();
  if (!cleanInstruction) {
    throw new Error('請輸入排程指令');
  }

  const apiKey = await getGeminiApiKey();
  const actionLogs = [];

  // 若無 API Key，直接採用增強型規則解析器保底執行
  if (!apiKey) {
    console.log('[SeatReminders AI] 無 Gemini API Key，採用增強型規則解析器保底');
    const fallbackPlan = await ruleBasedFallbackParse(cleanInstruction);
    if (fallbackPlan.action === 'delete' && fallbackPlan.target_id) {
      await deleteSeatReminder(fallbackPlan.target_id);
      actionLogs.push({ action: 'delete', id: fallbackPlan.target_id, title: fallbackPlan.title });
    } else if (fallbackPlan.action === 'reset' && fallbackPlan.target_id) {
      await resetSeatReminderState(fallbackPlan.target_id);
      actionLogs.push({ action: 'reset_state', id: fallbackPlan.target_id, title: fallbackPlan.title });
    } else if (fallbackPlan.action === 'set_next_seat' && fallbackPlan.target_id) {
      await setSeatReminderNextSeat(fallbackPlan.target_id, fallbackPlan.next_seat);
      actionLogs.push({ action: 'set_next_seat', id: fallbackPlan.target_id, title: fallbackPlan.title, next_seat: fallbackPlan.next_seat });
    } else {
      const created = await createSeatReminder(fallbackPlan);
      actionLogs.push({ action: 'create', id: created.id, title: created.title });
    }
    return {
      success: true,
      summary: fallbackPlan.summary,
      actionLogs,
      plan: fallbackPlan
    };
  }

  const modelInfo = await getPreferredGeminiModel(apiKey);
  const endpoint = `https://generativelanguage.googleapis.com/${modelInfo.version}/models/${modelInfo.name}:generateContent?key=${apiKey}`;

  const systemInstructionText = `你是一個專業、聰明且精通班級座號輪值排程的 AI 助理。
你擁有系統中操作座號提醒排程、學生名冊、模擬預覽與即時推播的完整工具。
當使用者提出排程要求時，請靈活調用工具精確完成任務。

工具調用原則：
1. 查詢與確認：
   - 使用者提及修改、刪除、重置或查看現有項目時，請先呼叫 list_seat_reminders 確認項目 ID。
   - 使用者提及具體人名（如「排除小明」、「讓王大明先輪」）時，可呼叫 find_student 或 get_student_roster 查明對應座號。
2. 模擬與發送：
   - 若使用者要求「預覽下一次是誰」、「看一下排程效果」，請呼叫 preview_seat_reminder。
   - 若使用者要求「立即發送」、「測試發送一次」，請呼叫 trigger_seat_reminder。
3. 參數轉換規則：
   - 輪替模式：order（按座號依序循環）、random_cycle（循環不重複抽籤）、random（純隨機）。
   - 推播時間必須為 24 小時制 HH:MM（例如 07:30、16:00）。
   - 推播星期以逗號分隔（平日為 "1,2,3,4,5"，每天為 "0,1,2,3,4,5,6"）。
   - 排除座號以逗號分隔（例如 "3, 18"）。
   - 發送格式預設推薦 "text"，支援官方藍字 @ 標註。
4. 回應風格：
   - 執行完畢後，請用理性、簡短的繁體中文說明已完成的操作。
   - 嚴格禁止使用任何表情符號（Emoji）。
   - 勿提供多餘的情緒詞或稱讚。`;

  const contents = [
    {
      role: 'user',
      parts: [{ text: cleanInstruction }]
    }
  ];

  const toolsPayload = [
    {
      function_declarations: SEAT_REMINDER_TOOLS
    }
  ];

  let turns = 0;
  const maxTurns = 8;
  let finalSummary = '';

  while (turns < maxTurns) {
    turns++;

    const payload = {
      system_instruction: {
        parts: [{ text: systemInstructionText }]
      },
      contents,
      tools: toolsPayload,
      generationConfig: {
        temperature: 0.1
      }
    };

    let resp;
    try {
      resp = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
    } catch (netErr) {
      console.warn('[SeatReminders AI Agent] 網路異常:', netErr.message);
      break;
    }

    if (!resp.ok) {
      const errText = await resp.text().catch(() => '');
      console.warn(`[SeatReminders AI Agent] API 回應失敗 (${resp.status}): ${errText}`);
      break;
    }

    const data = await resp.json();
    const candidate = data?.candidates?.[0];
    if (!candidate || !candidate.content) {
      break;
    }

    const modelParts = candidate.content.parts || [];
    contents.push({
      role: 'model',
      parts: modelParts
    });

    // 檢查是否有 functionCall
    const functionCalls = modelParts.filter(p => p.functionCall);
    if (functionCalls.length === 0) {
      const textPart = modelParts.find(p => p.text);
      if (textPart && textPart.text) {
        finalSummary = textPart.text.trim();
      }
      break;
    }

    // 依序執行工具調用
    const responseParts = [];
    for (const fc of functionCalls) {
      const { name, args } = fc.functionCall;
      const toolResult = await dispatchToolCall(name, args || {}, actionLogs);
      responseParts.push({
        functionResponse: {
          name,
          response: toolResult
        }
      });
    }

    // 推入工具回應以進入下一輪
    contents.push({
      role: 'function',
      parts: responseParts
    });
  }

  // 若經過 Agent 未執行任何操作且無最終回覆，啟用規則保底解析
  if (actionLogs.length === 0 && !finalSummary) {
    console.log('[SeatReminders AI Agent] Agent 未產出操作，切換規則保底');
    const fallbackPlan = await ruleBasedFallbackParse(cleanInstruction);
    if (fallbackPlan.action === 'delete' && fallbackPlan.target_id) {
      await deleteSeatReminder(fallbackPlan.target_id);
      actionLogs.push({ action: 'delete', id: fallbackPlan.target_id, title: fallbackPlan.title });
    } else if (fallbackPlan.action === 'reset' && fallbackPlan.target_id) {
      await resetSeatReminderState(fallbackPlan.target_id);
      actionLogs.push({ action: 'reset_state', id: fallbackPlan.target_id, title: fallbackPlan.title });
    } else if (fallbackPlan.action === 'set_next_seat' && fallbackPlan.target_id) {
      await setSeatReminderNextSeat(fallbackPlan.target_id, fallbackPlan.next_seat);
      actionLogs.push({ action: 'set_next_seat', id: fallbackPlan.target_id, title: fallbackPlan.title, next_seat: fallbackPlan.next_seat });
    } else {
      const created = await createSeatReminder(fallbackPlan);
      actionLogs.push({ action: 'create', id: created.id, title: created.title });
    }
    finalSummary = fallbackPlan.summary;
  }

  return {
    success: true,
    summary: finalSummary || (actionLogs.length > 0 ? `已成功完成 ${actionLogs.length} 項操作。` : '操作已完成。'),
    actionLogs
  };
}

/**
 * 舊版相容介面（向下相容 /api/seat-reminders/ai-plan 與 fallback）
 */
async function parseSeatReminderLogicWithGemini(userInstruction) {
  const cleanInstruction = String(userInstruction || '').trim();
  let maxSeatNumber = 45;
  try {
    const users = await db.all('SELECT seat_number FROM users WHERE seat_number IS NOT NULL');
    if (users && users.length > 0) {
      const seats = users.map(u => parseInt(u.seat_number, 10)).filter(n => !isNaN(n) && n > 0);
      if (seats.length > 0) {
        maxSeatNumber = Math.max(...seats, 40);
      }
    }
  } catch (e) {}

  return await ruleBasedFallbackParse(cleanInstruction, maxSeatNumber);
}

module.exports = {
  runSeatRemindersAgent,
  parseSeatReminderLogicWithGemini,
  getGeminiApiKey,
  SEAT_REMINDER_TOOLS,
  ruleBasedFallbackParse
};
