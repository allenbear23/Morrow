const { getSetting } = require('./config');
const { getAllSeatReminders } = require('./seatReminders');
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
 * 規則輔助備用解析器 (當未設定 Gemini API Key 或 API 逾時時之高可用保底)
 */
function ruleBasedFallbackParse(text, maxSeat = 45) {
  const t = String(text || '').trim();

  // 1. 標題與預設任務
  let title = '班級輪值提醒';
  let content = '請依照排定座號執行任務。';
  if (/值日/i.test(t)) {
    title = '今日值日生';
    content = '負責擦黑板、維護教室整潔，放學前請確認門窗鎖妥。';
  } else if (/打掃|整潔|環境/i.test(t)) {
    title = '環境整潔打掃';
    content = '放學後請至指定外掃或內掃責任區完成整潔工作。';
  } else if (/抽查|作業/i.test(t)) {
    title = '作業抽查';
    content = '請抽到座號的同學於指定時間繳交作業至講桌。';
  } else if (/抬餐|午餐/i.test(t)) {
    title = '午餐抬餐人員';
    content = '中午第4節下課請前往餐梯領取班級午餐餐桶。';
  }

  // 2. 模式
  let mode = 'order';
  if (/不重複|循環/i.test(t)) {
    mode = 'random_cycle';
  } else if (/隨機|抽籤/i.test(t)) {
    mode = 'random';
  }

  // 3. 每次人數
  let count = 1;
  const countMatch = t.match(/(\d+|一|二|兩|三|四|五|六|七|八|九|十)\s*(?:個)?人/);
  if (countMatch) {
    const mapZh = { '一': 1, '二': 2, '兩': 2, '三': 3, '四': 4, '五': 5, '六': 6, '七': 7, '八': 8, '九': 9, '十': 10 };
    const rawC = countMatch[1];
    count = parseInt(rawC, 10) || mapZh[rawC] || 1;
  } else if (/雙人|兩位/.test(t)) {
    count = 2;
  }

  // 4. 起始座號
  let nextSeat = 1;
  const nextMatch = t.match(/(?:從|由)\s*(\d+)\s*號/);
  if (nextMatch) {
    nextSeat = parseInt(nextMatch[1], 10) || 1;
  }

  // 5. 排除座號
  let excludeSeats = '';
  const excludeMatch = t.match(/(?:排除|除外|扣除|不含)\s*([0-9\s,，和與及到\-號]+)/);
  if (excludeMatch) {
    const rawNums = excludeMatch[1].match(/\d+/g);
    if (rawNums) {
      excludeSeats = rawNums.join(', ');
    }
  }

  // 6. 時間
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

  // 7. 推播星期
  let days = '1,2,3,4,5';
  if (/平日|上課日|平日上課/i.test(t)) {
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
 * 以 Gemini 自動解析使用者輸入的排人/排值日生/打掃等自然語言邏輯
 * @param {string} userInstruction 使用者自然語言邏輯
 * @param {object} context 額外上下文（如既有提醒清單、學生名單等）
 */
async function parseSeatReminderLogicWithGemini(userInstruction, context = {}) {
  const cleanInstruction = String(userInstruction || '').trim();
  if (!cleanInstruction) {
    throw new Error('請輸入排人邏輯（例如：「幫我排平日值日生每天2人，從5號開始輪流，排除3號和18號，早上 07:30 提醒」）');
  }

  // 取得目前班級學生座號最大值與已有提醒項目，協助 AI 精準對齊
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

  const apiKey = await getGeminiApiKey();
  if (!apiKey) {
    // 降級使用規則解析保底，確保完全可用
    console.log('[SeatReminders AI] 未設定 GEMINI_API_KEY，啟用智慧規則保底解析');
    return ruleBasedFallbackParse(cleanInstruction, maxSeatNumber);
  }

  const existingReminders = (await getAllSeatReminders()).map(r => ({
    id: r.id,
    title: r.title,
    mode: r.mode,
    count_per_time: r.count_per_time,
    schedule_time: r.schedule_time,
    schedule_days: r.schedule_days
  }));

  const systemPrompt = `你是一個班級座號提醒排程設定專家。
你的任務是將使用者提供的自然語言「排人 / 排值日生 / 排打掃 / 抽籤」邏輯，轉化為系統嚴格所需的設定參數 JSON。

【班級資訊與上下文】：
- 目前班級座號範圍大約為：1 ~ ${maxSeatNumber} 號
- 系統中現有的提醒項目清單：${JSON.stringify(existingReminders)}

【排程欄位規範】：
1. action: "create" (建立新提醒) 或 "update" (修改現有提醒，若使用者的指令是針對已存在的項目如「修改值日生為...」)
2. target_id: 若 action 為 "update"，填寫現有提醒的 id；若為 "create" 則填 null
3. title: 提醒名稱（字串，如 "今日值日生"、"環境整潔打掃"、"作業抽查"、"午餐抬餐人員" 等）
4. content: 任務內容說明（字串，若使用者未特別描述，請根據職責生成簡明具體的提示，例如 "負責擦黑板、維護教室整潔"、"放學負責掃地倒垃圾"）
5. mode: "order"（依序輪替 1->2->3循環）、"random"（每次純隨機抽籤）、"random_cycle"（循環抽籤不重複抽完一輪才重置）
   - 若使用者提到「輪流」、「依序」、「照順序」、「輪替」，選擇 "order"
   - 若使用者提到「抽籤」、「隨機」、「不要重複」，選擇 "random_cycle" 或 "random"
6. count_per_time: 每次選取人數（整數，通常為 1、2、3 等，範圍 1~20，若未提及預設 1 或 2）
7. seat_min: 座號最小值（整數，預設 1）
8. seat_max: 座號最大值（整數，預設 ${maxSeatNumber}）
9. exclude_seats: 排除的座號（以逗號分隔的字串，例如 "3, 18, 25"，若無則為 ""）
10. next_seat: 若為 order 且有指定起始號碼（例如「從5號開始」），填入整數（如 5）；若未提及預設填 seat_min
11. schedule_time: 定時發送時間，必須為 "HH:MM" 24小時制格式（例如 "07:30"、"16:00"、"12:30"；若未指定值日生預設 "07:30"，打掃預設 "16:00"）
12. schedule_days: 推播星期，以逗號分隔數字（0=日, 1=一, 2=二, 3=三, 4=四, 5=五, 6=六）
    - 平日 / 上課日 / 週一到週五: "1,2,3,4,5"
    - 每天: "0,1,2,3,4,5,6"
    - 特定星期: 例如週五為 "5"，週二與週四為 "2,4"
13. send_format: "text" (文字提醒支援@標註，預設推薦), "both" (文字+卡片), "card" (僅視覺卡片)
14. summary: 簡短的繁體中文一句話總結（例如：「已設定平日 07:30 依序輪替 2 位值日生，排除 3、18 號，從 5 號開始輪。」）

【輸出格式】：
請直接輸出單一合法的 JSON 物件，勿包含 Markdown 代碼標籤（例如 \`\`\`json），亦勿包含任何多餘文字。`;

  const modelInfo = await getPreferredGeminiModel(apiKey);
  const endpoint = `https://generativelanguage.googleapis.com/${modelInfo.version}/models/${modelInfo.name}:generateContent?key=${apiKey}`;

  const payload = {
    system_instruction: {
      parts: [{ text: systemPrompt }]
    },
    contents: [
      {
        role: 'user',
        parts: [{ text: cleanInstruction }]
      }
    ],
    generationConfig: {
      temperature: 0.1,
      response_mime_type: 'application/json'
    }
  };

  let data;
  try {
    const resp = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });

    if (!resp.ok) {
      console.warn(`[SeatReminders AI] Gemini API 回應異常 (${resp.status})，切換至智慧規則解析`);
      return ruleBasedFallbackParse(cleanInstruction, maxSeatNumber);
    }
    data = await resp.json();
  } catch (err) {
    console.warn('[SeatReminders AI] 呼叫 Gemini 網路失敗，切換至智慧規則解析:', err.message);
    return ruleBasedFallbackParse(cleanInstruction, maxSeatNumber);
  }

  const rawText = data?.candidates?.[0]?.content?.parts?.[0]?.text || '';
  if (!rawText) {
    return ruleBasedFallbackParse(cleanInstruction, maxSeatNumber);
  }

  let parsed = null;
  try {
    const cleaned = rawText.replace(/```json/gi, '').replace(/```/g, '').trim();
    parsed = JSON.parse(cleaned);
  } catch (err) {
    return ruleBasedFallbackParse(cleanInstruction, maxSeatNumber);
  }

  // 防呆與預設值正規化
  const seatMin = Math.max(1, parseInt(parsed.seat_min, 10) || 1);
  const seatMax = Math.max(seatMin, parseInt(parsed.seat_max, 10) || maxSeatNumber);
  const countPerTime = Math.max(1, Math.min(20, parseInt(parsed.count_per_time, 10) || 1));
  const mode = ['order', 'random', 'random_cycle'].includes(parsed.mode) ? parsed.mode : 'order';

  let nextSeat = parseInt(parsed.next_seat, 10);
  if (isNaN(nextSeat) || nextSeat < seatMin || nextSeat > seatMax) {
    nextSeat = seatMin;
  }

  let scheduleTime = String(parsed.schedule_time || '07:30').trim();
  if (!/^\d{1,2}:\d{2}$/.test(scheduleTime)) {
    scheduleTime = '07:30';
  } else {
    const [h, m] = scheduleTime.split(':');
    scheduleTime = `${String(parseInt(h, 10)).padStart(2, '0')}:${m}`;
  }

  let scheduleDays = String(parsed.schedule_days || '1,2,3,4,5').trim();
  const validDays = scheduleDays.split(/[,，\s]+/).filter(d => ['0', '1', '2', '3', '4', '5', '6'].includes(d));
  if (validDays.length === 0) {
    scheduleDays = '1,2,3,4,5';
  } else {
    scheduleDays = Array.from(new Set(validDays)).join(',');
  }

  const sendFormat = ['text', 'both', 'card'].includes(parsed.send_format) ? parsed.send_format : 'text';

  const normalizedResult = {
    action: parsed.action === 'update' ? 'update' : 'create',
    target_id: parsed.target_id ? parseInt(parsed.target_id, 10) : null,
    title: String(parsed.title || '班級座號提醒').trim(),
    content: String(parsed.content || '').trim(),
    mode,
    count_per_time: countPerTime,
    seat_min: seatMin,
    seat_max: seatMax,
    exclude_seats: String(parsed.exclude_seats || '').trim(),
    next_seat: nextSeat,
    schedule_time: scheduleTime,
    schedule_days: scheduleDays,
    send_format: sendFormat,
    is_active: 1,
    summary: String(parsed.summary || `已設定「${parsed.title}」排程`).trim()
  };

  return normalizedResult;
}

module.exports = {
  parseSeatReminderLogicWithGemini,
  getGeminiApiKey
};
