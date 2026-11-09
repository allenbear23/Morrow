const cron = require('node-cron');
const db = require('./db');
const { getSetting, setSetting } = require('./config');
const { getWeatherForecast } = require('./weather');
const { getScheduledDutiesForDate } = require('./seatReminders');
/**
 * 日期 / 假日工具 (公開、可直接被 server/index.js 與 UI 使用)
 */

function pad2(n) { return String(n).padStart(2, "0"); }

function formatDateKey(d) {
  const year = d instanceof Date ? d.getFullYear() : new Date(d).getFullYear();
  const month = d instanceof Date ? d.getMonth() : Number(d.slice(5, 7)) - 1;
  const day = d instanceof Date ? d.getDate() : Number(d.slice(8, 10));
  return year + "-" + pad2(month + 1) + "-" + pad2(day);
}

/**
 * 判斷是否為週末(週六、日)，回傳 ISO yyyy-mm-dd。
 */
function isWeekend(date) {
  const d = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  const day = d.getDay();
  return day === 0 || day === 6;
}

/**
 * 返回目標日期的下一個「平日」(週一至週五)的 ISO 字串。
 * 若目標本身就是週一，會回傳週一本身；
 * 若目標是週五，會回傳下禮拜一；假日會自動往前跳到最近的平日。
 *
 * 核心規則：
 *   預覽卡片看到的是「假日後第一個平日」；
 *   發送邏輯為「在假日前一個平日下午，就發送假日後第一個平日的課表」。
 */
function nextBusinessDay(startDate, opts) {
  const year = startDate.getFullYear();
  const month = startDate.getMonth();
  const day = startDate.getDate();
  const holidays = opts && opts.holidays || {};

  for (let k = 0; k < 500; k++) {
    const candidate = new Date(year, month, day + k + 1);
    const key = formatDateKey(candidate);
    if (!holidays[key] && !isWeekend(candidate)) return { date: candidate, iso: key };
  }
  return { date: new Date(year, month, day + 1), iso: formatDateKey(new Date(year, month, day + 1)) };
}

/* 包裝後給原邏輯使用的下一平日，讓「發送」端與「預覽」端可以統一規則。 */
function nextBusinessDayForSend(iso, holidays) {
  const parts = iso.split("-").map(Number);
  return nextBusinessDay(new Date(parts[0], parts[1] - 1, parts[2]), { holidays });
}

function applyBusinessDay(date) {
  const d = date instanceof Date ? date : new Date(String(date).split("-").map(Number));
  return nextBusinessDayForSend(formatDateKey(d), HOLIDAYS);
}

function isHoliday(iso) {
  return Boolean(HOLIDAYS[iso]);
}

function holidayName(iso) {
  return HOLIDAYS[iso] || null;
}

/* 維護原本的導出接口，避免 schedule 底層直接被引用者壞掉 */
module.exports = {
  ...module.exports,
  formatDateKey: formatDateKey,
  isWeekend: isWeekend,
  nextBusinessDay: nextBusinessDay,
  nextBusinessDayForSend: nextBusinessDayForSend,
  applyBusinessDay: applyBusinessDay,
  isHoliday: isHoliday,
  holidayName: holidayName
};

const { sendLinePushMessage } = require('./line');

let activeCronJob = null;
let activeSeatReminderJobs = [];

const DAY_NAMES = ['週日', '週一', '週二', '週三', '週四', '週五', '週六'];
const FULL_DAY_NAMES = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'];

const PERIOD_INFOS = [
  { period: 1, name: '第一節', time: '08:10~09:00' },
  { period: 2, name: '第二節', time: '09:10~10:00' },
  { period: 3, name: '第三節', time: '10:10~11:00' },
  { period: 4, name: '第四節', time: '11:10~12:00' },
  { period: 5, name: '第五節', time: '13:00~13:50' },
  { period: 6, name: '第六節', time: '14:00~14:50' },
  { period: 7, name: '第七節', time: '15:10~16:00' },
  { period: 9, name: '其他事項', time: '' }
];

// 國定假日 (115學年度上學期 2026-08-31 ~ 2027-01 期間之放假日)
// 與週末等同處理：推播跳過，不發送課表卡片
const HOLIDAYS = {
  '2026-09-25': '中秋節',
  '2026-09-28': '教師節',
  '2026-10-09': '國慶補假',
  '2026-10-26': '光復紀念補假',
  '2026-12-25': '行憲紀念日',
  '2027-01-01': '元旦'
};

// 定期考試日期 (115學年度上學期，本班高二 10 班參與之次數)
// 段考日：課程暫停，卡片改顯示「明日為第X次定期考」，其他事項照常列出
const EXAMS = [
  { key: '2026-10-13', end: '2026-10-14', name: '第1次定期考' },
  { key: '2026-12-01', end: '2026-12-02', name: '第2次定期考' },
  { key: '2027-01-18', end: '2027-01-20', name: '第3次定期考' }
];

// 查詢指定日期所屬之段考 (若無回傳 null)
function findExamByDate(dateStr) {
  for (const exam of EXAMS) {
    if (dateStr >= exam.key && dateStr <= exam.end) return exam;
  }
  return null;
}

// 計算距離下一個段考開始日的天數 (以目標日為主角，>=0)
function getNextExamCountdown(targetDateStr) {
  let next = null;
  for (const exam of EXAMS) {
    if (exam.key >= targetDateStr && (!next || exam.key < next.key)) next = exam;
  }
  if (!next) return null;
  const [y, m, d] = next.key.split('-').map(Number);
  const startDate = new Date(y, m - 1, d);
  const [ty, tm, td] = targetDateStr.split('-').map(Number);
  const targetDate = new Date(ty, tm - 1, td);
  const days = Math.round((startDate - targetDate) / 86400000);
  return { exam: next, days };
}

// 單雙週課程：物理(雙)/化學(單) — 偶數週(雙週)上物理，奇數週(單週)上化學
function resolveGeneticsSubject(subject, weekNum) {
  if (subject === '物理(雙)/化學(單)' || subject === '物理(雙)<br>)/化學(單') {
    return (weekNum % 2 === 0) ? '物理' : '化學';
  }
  return subject;
}

const SCHEDULE_MATRIX = {
  1: { // 星期一
    1: '選修化學-物質與能',
    2: '選修化學-物質與能',
    3: '體育',
    4: '國語文',
    5: '數學',
    6: '數學',
    7: '基本設計',
    9: '其他事項'
  },
  2: { // 星期二
    1: '選修物理-力學一',
    2: '選修物理-力學一',
    3: '英語文',
    4: '英語文',
    5: '國語文',
    6: '數學',
    7: '數學',
    9: '其他事項'
  },
  3: { // 星期三
    1: '音樂',
    2: '英語文',
    3: '體育',
    4: '新媒體藝術',
    5: '國語文',
    6: '國語文',
    7: '班會',
    9: '其他事項'
  },
  4: { // 星期四
    1: '物理',
    2: '物理(雙)/化學(單)',
    3: '化學',
    4: '英語文',
    5: '音樂',
    6: '地理',
    7: '地理',
    9: '其他事項'
  },
  5: { // 星期五
    1: '美術',
    2: '美術',
    3: '彈性學習',
    4: '彈性學習',
    5: '綜合活動',
    6: '資料科學',
    7: '資料科學',
    9: '其他事項'
  }
};

const SEMESTER_START = new Date(2026, 7, 31); // 2026-08-31
const TOTAL_WEEKS = 21;

function calculateWeek(date) {
  const diffDays = Math.floor((date - SEMESTER_START) / 86400000);
  const week = Math.floor(diffDays / 7) + 1;
  if (week < 1) return 1;
  if (week > TOTAL_WEEKS) return TOTAL_WEEKS;
  return week;
}

async function getAllTodos() {
  const row = await db.get('SELECT data FROM todos WHERE key = ?', ['all']);
  if (!row) return {};
  try {
    return JSON.parse(row.data);
  } catch {
    return {};
  }
}

/**
 * 辨識事項分類與代表色 (不使用任何表情符號)
 */
function categorizeTodoItem(target) {
  if (!target) return { type: 'other', label: '事項', color: '#475569', tagBg: '#F1F5F9', textColor: '#334155' };
  let text = typeof target === 'string' ? target : (target.text || '');
  const explicitCat = typeof target === 'object' ? target.category : null;
  if (explicitCat === 'exam') return { type: 'exam', label: '考試', color: '#EF4444', tagBg: '#FEE2E2', textColor: '#DC2626' };
  if (explicitCat === 'homework') return { type: 'homework', label: '作業', color: '#F59E0B', tagBg: '#FEF3C7', textColor: '#D97706' };
  if (explicitCat === 'bring') return { type: 'bring', label: '帶東西', color: '#10B981', tagBg: '#D1FAE5', textColor: '#059669' };
  if (explicitCat === 'other') return { type: 'other', label: '事項', color: '#475569', tagBg: '#F1F5F9', textColor: '#334155' };

  if (/^(\[考試\]|【考試】|\[考\]|【考】)/i.test(text)) {
    return { type: 'exam', label: '考試', color: '#EF4444', tagBg: '#FEE2E2', textColor: '#DC2626' };
  }
  if (/^(\[作業\]|【作業】|\[作\]|【作】)/i.test(text)) {
    return { type: 'homework', label: '作業', color: '#F59E0B', tagBg: '#FEF3C7', textColor: '#D97706' };
  }
  if (/^(\[帶東西\]|【帶東西】|\[帶\]|【帶】)/i.test(text)) {
    return { type: 'bring', label: '帶東西', color: '#10B981', tagBg: '#D1FAE5', textColor: '#059669' };
  }
  if (/^(\[事項\]|【事項】|\[待辦\]|【待辦】|\[事\]|【事】)/i.test(text)) {
    return { type: 'other', label: '事項', color: '#475569', tagBg: '#F1F5F9', textColor: '#334155' };
  }

  const lower = text.toLowerCase();
  if (
    text.includes('考') || text.includes('測驗') || text.includes('小考') || text.includes('段考') || text.includes('模考') || text.includes('聽寫') || text.includes('默寫') ||
    lower.includes('test') || lower.includes('exam') || lower.includes('quiz')
  ) {
    return { type: 'exam', label: '考試', color: '#EF4444', tagBg: '#FEE2E2', textColor: '#DC2626' };
  }
  if (
    text.includes('作業') || text.includes('報告') || text.includes('功課') || text.includes('習作') || text.includes('學習單') || text.includes('練習') || text.includes('卷') || text.includes('講義') ||
    lower.includes('hw') || lower.includes('homework') || lower.includes('report') || lower.includes('assignment')
  ) {
    return { type: 'homework', label: '作業', color: '#F59E0B', tagBg: '#FEF3C7', textColor: '#D97706' };
  }
  if (
    text.includes('帶') || text.includes('準備') || text.includes('器材') || text.includes('用具') || text.includes('課本') || text.includes('球拍') || text.includes('泳衣') ||
    lower.includes('bring') || lower.includes('prepare') || lower.includes('take')
  ) {
    return { type: 'bring', label: '帶東西', color: '#10B981', tagBg: '#D1FAE5', textColor: '#059669' };
  }
  return { type: 'other', label: '事項', color: '#475569', tagBg: '#F1F5F9', textColor: '#334155' };
}

function cleanTaskText(text, cat) {
  if (!text) return "";
  let cleaned = text.trim();
  if (cat === 'exam') {
    cleaned = cleaned.replace(/^(\[考試\]|【考試】|考試[:：\s]*)/i, '').trim();
  } else if (cat === 'homework') {
    cleaned = cleaned.replace(/^(\[作業\]|【作業】|作業[:：\s]*)/i, '').trim();
  } else if (cat === 'bring') {
    cleaned = cleaned.replace(/^(\[帶東西\]|【帶東西】|帶東西[:：\s]*|\[帶\]|【帶】|帶[:：\s]*)/i, '').trim();
  } else {
    cleaned = cleaned.replace(/^(\[事項\]|【事項】|事項[:：\s]*|\[待辦\]|【待辦】|待辦[:：\s]*)/i, '').trim();
  }
  return cleaned || text;
}

/**
 * 取得明日課表與待辦
 */
async function getTomorrowScheduleData(referenceDate = new Date()) {
  const targetDate = new Date(referenceDate);
  const refDay = referenceDate.getDay(); // 0 is Sun, 1 is Mon, ..., 5 is Fri, 6 is Sat

  // 星期五晚上預覽與推播下禮拜一 (+3天)；週末若查詢也是下禮拜一
  let addDays = 1;
  if (refDay === 5) {
    addDays = 3; // 星期五 -> 下週一
  } else if (refDay === 6) {
    addDays = 2; // 星期六 -> 下週一
  } else if (refDay === 0) {
    addDays = 1; // 星期日 -> 星期一
  } else {
    addDays = 1; // 星期一至四 -> 明日
  }

  targetDate.setDate(targetDate.getDate() + addDays);

  const jsDay = targetDate.getDay(); // 0 is Sun, 1 is Mon...
  const dayOfWeek = jsDay === 0 ? 7 : jsDay;
  const dayName = DAY_NAMES[jsDay];
  const fullDayName = FULL_DAY_NAMES[jsDay];
  const weekNum = calculateWeek(targetDate);

  const yyyy = targetDate.getFullYear();
  const mm = String(targetDate.getMonth() + 1).padStart(2, '0');
  const dd = String(targetDate.getDate()).padStart(2, '0');
  const targetDateStr = `${yyyy}-${mm}-${dd}`;

  const todosAll = await getAllTodos();
  const classesWithTodos = [];
  const importantTasks = [];

  const isWeekend = dayOfWeek === 6 || dayOfWeek === 7;
  // 國定假日與週末同視為無排定課程 (推播內容一致)
  const isHoliday = !!HOLIDAYS[targetDateStr];
  // 定期考日：課程暫停，但保留「其他事項」並照常發送卡片
  const exam = findExamByDate(targetDateStr);
  const isFromFriday = (refDay === 5);

  if (!isWeekend && !isHoliday) {
    const daySubjects = SCHEDULE_MATRIX[dayOfWeek] || {};

    PERIOD_INFOS.forEach(p => {
      // 段考日：課程暫停，僅保留「其他事項」待辦
      if (exam && p.period !== 9) return;
      const rawSubject = daySubjects[p.period] || '';
      // 單雙週交替課程依目標週次解析 (物理(雙)/化學(單) → 依週次決定)
      const subject = resolveGeneticsSubject(rawSubject, weekNum);
      const slotKey = `w${weekNum}_${p.period}-${dayOfWeek}`;
      const slotTodos = (todosAll[slotKey] || []).filter(t => !t.done);

      // 若該堂課沒有任何待辦事項，則不納入顯示
      if (slotTodos.length > 0) {
        classesWithTodos.push({
          period: p.period,
          periodName: p.name,
          time: p.time,
          subject: p.period === 9 ? '其他事項' : (subject || '自習/彈性'),
          todos: slotTodos
        });

        slotTodos.forEach(item => {
          const cat = categorizeTodoItem(item.text);
          importantTasks.push({
            periodName: p.name,
            subject: p.period === 9 ? '其他事項' : (subject || '自習/彈性'),
            text: item.text,
            ...cat
          });
        });
      }
    });
  }

  const targetMonth = targetDate.getMonth() + 1;
  const targetDateNum = targetDate.getDate();
  const displayDateTitle = `${targetMonth}月${targetDateNum}日 ${fullDayName}`;

  // 取得隔天天氣預報 (預設啟用，地區預設臺北市)
  const weatherEnabled = (await getSetting('weather_enabled')) !== '0';
  const weatherLocation = (await getSetting('weather_location')) || '臺北市';
  let weather = null;
  if (weatherEnabled) {
    weather = await getWeatherForecast(targetDateStr, weatherLocation);
  }

  // 取得目標上課日預計排定之班級輪值（值日生、排打掃等）
  const scheduledDuties = await getScheduledDutiesForDate(targetDate).catch(err => {
    console.warn('[Scheduler] 取得目標日輪值名單失敗:', err.message);
    return [];
  });

  // 格式化為純文字 (清晰、無贅字，直接列出堂次與事項)
  const examCountdown = getNextExamCountdown(targetDateStr);
  let text = `${displayDateTitle}\n`;
  if (weather) {
    text += `天氣預報：${weather.singleLineText}\n`;
  }
  text += `━━━━━━━━━━━━━━━\n`;

  if (isHoliday) {
    text += `明日為${HOLIDAYS[targetDateStr]}，國定假日放假。\n`;
  } else if (exam) {
    text += `明日為 ${exam.name}。\n`;
    // 段考日照常列出「其他事項」待辦
    classesWithTodos.forEach((c, idx) => {
      text += c.period === 9 ? `【其他事項】\n` : `【${c.periodName} ${c.subject}】\n`;
      c.todos.forEach(t => {
        const cat = categorizeTodoItem(t.text);
        const cleanText = cleanTaskText(t.text, cat.type);
        const authorSuffix = t.author && (t.author.displayName || t.author.name) ? ` (${t.author.displayName || t.author.name})` : '';
        text += `[${cat.label}] ${cleanText}${authorSuffix}\n`;
      });
      if (idx < classesWithTodos.length - 1) text += `\n`;
    });
  } else if (isWeekend) {
    text += `明日為週末無排定課程。\n`;
  } else if (classesWithTodos.length === 0) {
    text += `明日無排定事項。\n`;
  } else {
    classesWithTodos.forEach((c, idx) => {
      text += c.period === 9 ? `【其他事項】\n` : `【${c.periodName} ${c.subject}】\n`;
      c.todos.forEach(t => {
        const cat = categorizeTodoItem(t.text);
        const cleanText = cleanTaskText(t.text, cat.type);
        const authorSuffix = t.author && (t.author.displayName || t.author.name) ? ` (${t.author.displayName || t.author.name})` : '';
        text += `[${cat.label}] ${cleanText}${authorSuffix}\n`;
      });
      if (idx < classesWithTodos.length - 1) text += `\n`;
    });
  }

  // 段考倒數 (以明日為主角)：非段考日顯示距下一次段考還有多少天
  if (!exam && examCountdown) {
    const { exam: nextExam, days } = examCountdown;
    text += `\n距 ${nextExam.name} 還有 ${days} 天\n`;
  }

  // 班級輪值（值日生、排打掃等）
  if (scheduledDuties && scheduledDuties.length > 0) {
    text += `\n━━━━━━━━━━━━━━━\n【班級輪值】\n`;
    scheduledDuties.forEach(d => {
      text += `${d.title}：${d.assignedList.map(a => a.label).join('、')}\n`;
    });
  }

  // 大字清晰極簡留白版 Flex Message 卡片
  const flexClassItems = [];

  function buildTodoItemRow(t) {
    const cat = categorizeTodoItem(t.text);
    const cleanContent = cleanTaskText(t.text, cat.type);
    const authorName = t.author && (t.author.displayName || t.author.name)
      ? String(t.author.displayName || t.author.name).replace(/^\[\d+\]\s*/, '').trim()
      : '';

    const rowContents = [
      {
        type: 'box',
        layout: 'horizontal',
        backgroundColor: cat.tagBg,
        cornerRadius: 'sm',
        width: '46px',
        paddingTop: 'xs',
        paddingBottom: 'xs',
        justifyContent: 'center',
        alignItems: 'center',
        flex: 0,
        contents: [
          {
            type: 'text',
            text: cat.label,
            size: 'xxs',
            color: cat.textColor,
            weight: 'bold',
            align: 'center',
            flex: 0
          }
        ]
      },
      {
        type: 'text',
        text: cleanContent,
        size: 'sm',
        color: '#1E293B',
        weight: 'bold',
        margin: 'md',
        flex: 1,
        wrap: true
      },
      ...(authorName ? [
        {
          type: 'text',
          text: authorName,
          size: 'xxs',
          color: '#94A3B8',
          flex: 0,
          align: 'end',
          margin: 'sm'
        }
      ] : [])
    ];

    return {
      type: 'box',
      layout: 'horizontal',
      margin: 'sm',
      alignItems: 'center',
      contents: rowContents
    };
  }

  if (isHoliday) {
    flexClassItems.push({
      type: 'box',
      layout: 'vertical',
      backgroundColor: '#FEF2F2',
      borderColor: '#FECACA',
      borderWidth: '1px',
      cornerRadius: 'md',
      paddingAll: 'lg',
      margin: 'lg',
      alignItems: 'center',
      contents: [
        {
          type: 'text',
          text: `明日為 ${HOLIDAYS[targetDateStr]}，國定假日放假`,
          color: '#DC2626',
          size: 'sm',
          weight: 'bold',
          align: 'center'
        }
      ]
    });
  } else if (exam) {
    flexClassItems.push({
      type: 'box',
      layout: 'vertical',
      backgroundColor: '#FEF2F2',
      borderColor: '#FECACA',
      borderWidth: '1px',
      cornerRadius: 'md',
      paddingAll: 'md',
      margin: 'lg',
      alignItems: 'center',
      contents: [
        {
          type: 'text',
          text: `明日為 ${exam.name}`,
          color: '#DC2626',
          size: 'sm',
          weight: 'bold',
          align: 'center'
        }
      ]
    });
    classesWithTodos.forEach((c) => {
      const todoItems = c.todos.map(buildTodoItemRow);
      flexClassItems.push({
        type: 'box',
        layout: 'vertical',
        margin: 'lg',
        contents: [
          {
            type: 'box',
            layout: 'horizontal',
            alignItems: 'center',
            contents: [
              {
                type: 'box',
                layout: 'vertical',
                width: '3px',
                height: '13px',
                backgroundColor: '#0F172A',
                cornerRadius: 'xs',
                flex: 0,
                contents: []
              },
              {
                type: 'text',
                text: c.period === 9 ? '其他事項' : `${c.periodName} ${c.subject}`,
                size: 'md',
                weight: 'bold',
                color: '#0F172A',
                margin: 'sm',
                flex: 1
              }
            ]
          },
          ...todoItems
        ]
      });
    });
  } else if (isWeekend) {
    flexClassItems.push({
      type: 'box',
      layout: 'vertical',
      backgroundColor: '#F8FAFC',
      cornerRadius: 'md',
      paddingAll: 'lg',
      margin: 'lg',
      alignItems: 'center',
      contents: [
        {
          type: 'text',
          text: '明日為週末無排定課程',
          color: '#64748B',
          size: 'sm',
          align: 'center'
        }
      ]
    });
  } else if (classesWithTodos.length === 0) {
    flexClassItems.push({
      type: 'box',
      layout: 'vertical',
      backgroundColor: '#F8FAFC',
      cornerRadius: 'md',
      paddingAll: 'lg',
      margin: 'lg',
      alignItems: 'center',
      contents: [
        {
          type: 'text',
          text: '明日無排定待辦事項',
          color: '#64748B',
          size: 'sm',
          align: 'center'
        }
      ]
    });
  } else {
    classesWithTodos.forEach((c, idx) => {
      const todoItems = c.todos.map(buildTodoItemRow);

      flexClassItems.push({
        type: 'box',
        layout: 'vertical',
        ...(idx > 0 ? { margin: 'xl' } : {}),
        contents: [
          {
            type: 'box',
            layout: 'horizontal',
            alignItems: 'center',
            contents: [
              {
                type: 'box',
                layout: 'vertical',
                width: '3px',
                height: '13px',
                backgroundColor: '#0F172A',
                cornerRadius: 'xs',
                flex: 0,
                contents: []
              },
              {
                type: 'text',
                text: c.period === 9 ? '其他事項' : `${c.periodName} ${c.subject}`,
                size: 'md',
                weight: 'bold',
                color: '#0F172A',
                margin: 'sm',
                flex: 1
              }
            ]
          },
          ...todoItems
        ]
      });

      if (idx < classesWithTodos.length - 1) {
        flexClassItems.push({
          type: 'separator',
          margin: 'xl',
          color: '#F1F5F9'
        });
      }
    });
  }

  // 段考倒數：非段考日，以精緻微邊框紫色卡片顯示
  if (!exam && examCountdown) {
    const { exam: nextExam, days } = examCountdown;
    flexClassItems.push(
      {
        type: 'box',
        layout: 'vertical',
        backgroundColor: '#F5F3FF',
        borderColor: '#DDD6FE',
        borderWidth: '1px',
        cornerRadius: 'md',
        paddingAll: 'md',
        margin: 'xl',
        alignItems: 'center',
        contents: [
          {
            type: 'text',
            text: `距 ${nextExam.name} 還有 ${days} 天`,
            size: 'sm',
            weight: 'bold',
            color: '#6D28D9',
            align: 'center'
          }
        ]
      }
    );
  }

  const siteUrl = await getSetting('site_url') || 'https://smartreminder-cwaw.onrender.com';

  const flexMessage = {
    type: 'flex',
    altText: `${displayDateTitle} 課表與待辦事項`,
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
        action: {
          type: 'uri',
          uri: siteUrl
        },
        contents: [
          {
            type: 'text',
            text: '班級行程提醒',
            size: 'xxs',
            weight: 'bold',
            color: '#94A3B8'
          },
          {
            type: 'text',
            text: displayDateTitle,
            size: 'xxl',
            weight: 'bold',
            color: '#0F172A',
            margin: 'xs',
            wrap: true
          },
          ...(weather ? [
            {
              type: 'box',
              layout: 'vertical',
              backgroundColor: '#F8FAFC',
              cornerRadius: 'md',
              paddingAll: 'md',
              margin: 'md',
              contents: [
                {
                  type: 'box',
                  layout: 'horizontal',
                  alignItems: 'center',
                  contents: [
                    {
                      type: 'text',
                      text: `${weather.cityName} ${weather.condition}`,
                      size: 'xs',
                      weight: 'bold',
                      color: '#0F172A',
                      flex: 0
                    },
                    {
                      type: 'text',
                      text: '·',
                      size: 'xs',
                      color: '#94A3B8',
                      flex: 0,
                      margin: 'xs'
                    },
                    {
                      type: 'text',
                      text: `${weather.tempMin}~${weather.tempMax}°C`,
                      size: 'xs',
                      color: '#475569',
                      flex: 0,
                      margin: 'xs'
                    },
                    {
                      type: 'text',
                      text: '·',
                      size: 'xs',
                      color: '#94A3B8',
                      flex: 0,
                      margin: 'xs'
                    },
                    {
                      type: 'text',
                      text: `降雨率 ${weather.rainProb}%`,
                      size: 'xs',
                      color: weather.rainProb >= 40 ? '#0284C7' : '#64748B',
                      weight: weather.rainProb >= 40 ? 'bold' : 'regular',
                      flex: 0,
                      margin: 'xs'
                    }
                  ]
                },
                ...(weather.tip ? [
                  {
                    type: 'text',
                    text: weather.tip,
                    size: 'xxs',
                    color: weather.rainProb >= 50 ? '#0284C7' : '#64748B',
                    margin: 'xs',
                    wrap: true
                  }
                ] : [])
              ]
            }
          ] : []),
          ...(scheduledDuties && scheduledDuties.length > 0 ? [
            {
              type: 'box',
              layout: 'vertical',
              backgroundColor: '#F8FAFC',
              borderColor: '#E2E8F0',
              borderWidth: '1px',
              cornerRadius: 'md',
              paddingAll: 'md',
              margin: 'md',
              contents: [
                {
                  type: 'box',
                  layout: 'horizontal',
                  alignItems: 'center',
                  contents: [
                    {
                      type: 'box',
                      layout: 'vertical',
                      width: '3px',
                      height: '11px',
                      backgroundColor: '#4F46E5',
                      cornerRadius: 'xs',
                      flex: 0,
                      contents: []
                    },
                    {
                      type: 'text',
                      text: '班級輪值',
                      size: 'xs',
                      weight: 'bold',
                      color: '#4F46E5',
                      margin: 'sm',
                      flex: 1
                    }
                  ]
                },
                ...scheduledDuties.map(d => ({
                  type: 'box',
                  layout: 'horizontal',
                  margin: 'sm',
                  alignItems: 'center',
                  contents: [
                    {
                      type: 'text',
                      text: d.title,
                      size: 'xs',
                      weight: 'bold',
                      color: '#0F172A',
                      flex: 0
                    },
                    {
                      type: 'text',
                      text: '·',
                      size: 'xs',
                      color: '#94A3B8',
                      margin: 'xs',
                      flex: 0
                    },
                    {
                      type: 'text',
                      text: d.assignedList.map(a => a.label).join('、'),
                      size: 'xs',
                      weight: 'bold',
                      color: '#334155',
                      margin: 'xs',
                      flex: 1,
                      wrap: true
                    }
                  ]
                }))
              ]
            }
          ] : []),
          {
            type: 'separator',
            margin: 'lg',
            color: '#E2E8F0'
          },
          {
            type: 'box',
            layout: 'vertical',
            margin: 'lg',
            contents: flexClassItems
          }
        ]
      },
      footer: {
        type: 'box',
        layout: 'vertical',
        paddingAll: 'lg',
        paddingTop: 'none',
        contents: [
          {
            type: 'button',
            action: {
              type: 'uri',
              label: '開啟課表與待辦事項',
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

  return {
    targetDateStr,
    dayName,
    weekNum,
    isWeekend,
    isFromFriday,
    displayDateTitle,
    weather,
    isHoliday,
    holidayName: isHoliday ? HOLIDAYS[targetDateStr] : null,
    classes: classesWithTodos,
    importantTasks,
    scheduledDuties: scheduledDuties || [],
    exam: exam || null,
    examCountdown: (!exam && examCountdown) ? examCountdown : null,
    textMessage: { type: 'text', text },
    flexMessage
  };
}

async function getTomorrowReminderPayload(referenceDate = new Date(), options = {}) {
  const refDay = referenceDate.getDay(); // 0 is Sun, 6 is Sat

  // 假日不要發送卡片：週五已發送下週一課表，週六與週日為週末放假日，排程不發送卡片打擾群組
  const isWeekendNow = (refDay === 0 || refDay === 6);
  if (isWeekendNow && !options.forceSend) {
    console.log(`[Scheduler] 今日 (${DAY_NAMES[refDay]}) 為週末假日，跳過發送卡片`);
    return { skipped: true, reason: 'weekend', refDay, dayName: DAY_NAMES[refDay] };
  }

  // 國定假日：與週末同等處理，今日為國定假日時不發送卡片
  const todayHoliday = HOLIDAYS[formatDateKey(referenceDate)];
  if (todayHoliday && !options.forceSend) {
    console.log(`[Scheduler] 今日 (${formatDateKey(referenceDate)}) 為國定假日「${todayHoliday}」，跳過發送卡片`);
    return { skipped: true, reason: 'holiday', date: formatDateKey(referenceDate), holidayName: todayHoliday };
  }

  // 目標日 = 下一個上課日（平常日即明日；週五即下週一；假日前一個平日即「假日後第一個平日」）
  const targetDate = applyBusinessDay(referenceDate).date;

  // getTomorrowScheduleData(x) 語意為「x 的明日」，因此需以目標日前一天作為參考日
  const refForData = new Date(targetDate);
  refForData.setDate(refForData.getDate() - 1);

  const data = await getTomorrowScheduleData(refForData);
  const { isWeekend, targetDateStr, dayName, textMessage, flexMessage } = data;

  if (isWeekend && !options.forceSend) {
    console.log(`[Scheduler] 目標日 (${targetDateStr} ${dayName}) 為週末假日，跳過發送卡片`);
    return { skipped: true, reason: 'weekend', date: targetDateStr, dayName };
  }

  // 國定假日：目標日（明日）為國定假日時跳過推播
  const targetHoliday = HOLIDAYS[targetDateStr];
  if (targetHoliday && !options.forceSend) {
    console.log(`[Scheduler] 目標日 (${targetDateStr} ${dayName}) 為國定假日「${targetHoliday}」，跳過發送卡片`);
    return { skipped: true, reason: 'holiday', date: targetDateStr, holidayName: targetHoliday };
  }

  return {
    skipped: false,
    targetDateStr,
    dayName,
    textMessage,
    flexMessage,
    data
  };
}

async function sendTomorrowReminder(referenceDate = new Date(), options = {}) {
  const todayKey = formatDateKey(referenceDate);

  // 防重複發送：若今日已透過被動回覆或早前推播發送過課表，略過主動推播以節省 Push 額度
  if (!options.forceSend) {
    const lastSentDate = await getSetting('last_daily_schedule_date');
    if (lastSentDate === todayKey) {
      console.log(`[Scheduler] 今日 (${todayKey}) 課表已發送過，略過本次排程推播以節省額度`);
      return { skipped: true, reason: 'already_sent_today', date: todayKey };
    }
  }

  // 優先嘗試使用「副機器人發送觸發訊息 -> 主機器人被動回覆課表」零額度機制
  const isSecondaryBotEnabled = (await getSetting('secondary_bot_enabled')) === '1';
  if (isSecondaryBotEnabled && !options.forceOfficialPush) {
    try {
      const { triggerScheduleViaSecondaryBot } = require('./secondaryBot');
      const triggerRes = await triggerScheduleViaSecondaryBot();
      if (triggerRes && triggerRes.success) {
        console.log('[Scheduler] 已成功由副機器人發送觸發訊息，由主機器人使用免額度 Reply 回覆');
        await setSetting('last_daily_schedule_date', todayKey);
        return {
          success: true,
          method: 'secondary_bot_trigger',
          message: '已成功透過副機器人發送觸發訊息，由主機器人免費回覆課表'
        };
      }
    } catch (secErr) {
      console.warn('[Scheduler] 副機器人觸發失敗，自動切換回主機器人 Push 發送:', secErr.message);
    }
  }

  const payload = await getTomorrowReminderPayload(referenceDate, options);
  if (payload.skipped) {
    return payload;
  }

  const token = await getSetting('line_channel_access_token');
  const groupId = await getSetting('line_group_id');

  if (!token || !groupId) {
    throw new Error('未設定完整的 LINE Token 或目標 Group ID，無法發送');
  }

  try {
    const pushResult = await sendLinePushMessage(token, groupId, [payload.flexMessage]);
    await setSetting('last_daily_schedule_date', todayKey);
    return pushResult;
  } catch (err) {
    console.error('[Scheduler] Flex Message 卡片發送失敗:', err.message);
    throw err;
  }
}
async function initSeatRemindersScheduler() {
  try {
    // 先停止所有既有排程 job，避免每次建立/更新/刪除提醒都疊加一份 cron，造成重複發送
    activeSeatReminderJobs.forEach(job => {
      try { job.stop(); } catch (e) { /* ignore */ }
    });
    activeSeatReminderJobs = [];

    const { getAllSeatReminders, executeSeatReminder } = require('./seatReminders');
    const activeReminders = (await getAllSeatReminders()).filter(r => r.is_active === 1);

    if (activeReminders.length === 0) {
      console.log('[SeatScheduler] 目前無啟用的座號提醒排程');
      return;
    }

    activeReminders.forEach(reminder => {
      const time = reminder.schedule_time || '07:30';
      const [hourStr, minStr] = time.split(':');
      const hour = parseInt(hourStr, 10);
      const minute = parseInt(minStr, 10);

      if (isNaN(hour) || isNaN(minute)) {
        console.error(`[SeatScheduler] 提醒「${reminder.title}」時間格式錯誤: ${time}`);
        return;
      }

      let days = (reminder.schedule_days || '1,2,3,4,5')
        .split(',')
        .map(d => parseInt(d.trim(), 10))
        .filter(d => !isNaN(d) && d >= 0 && d <= 6);
      if (days.length === 0) days = [1, 2, 3, 4, 5];

      const daysCron = days.join(',');
      const cronExpression = `${minute} ${hour} * * ${daysCron}`;

      console.log(`[SeatScheduler] 已排定座號提醒「${reminder.title}」(${reminder.mode_label || reminder.mode})：${time} 星期(${daysCron})`);

      const job = cron.schedule(
        cronExpression,
        async () => {
          const now = new Date();
          const todayKey = formatDateKey(now);
          const refDay = now.getDay();

          // 檢查今天是否在使用者設定的推播星期中
          if (!days.includes(refDay)) {
            console.log(`[SeatScheduler] 今天（星期${refDay}）未在「${reminder.title}」設定的推播日中，跳過推播`);
            return;
          }

          // 國定假日檢查：若為平日排程 (未主動勾選週末) 遇國定假日則跳過
          const includeWeekend = days.includes(0) || days.includes(6);
          if (!includeWeekend && HOLIDAYS[todayKey]) {
            console.log(`[SeatScheduler] 跳過座號提醒「${reminder.title}」(${todayKey} 國定假日)：${new Date().toISOString()}`);
            return;
          }

          try {
            const res = await executeSeatReminder(reminder.id, { sendLine: true, dryRun: false });
            console.log(`[SeatScheduler] 座號提醒「${reminder.title}」推播成功:`, res.assignedList.map(a => a.label).join('、'));
          } catch (err) {
            console.error(`[SeatScheduler] 座號提醒「${reminder.title}」執行失敗:`, err.message);
          }
        },
        { timezone: process.env.TZ || 'Asia/Taipei' }
      );

      activeSeatReminderJobs.push(job);
    });
  } catch (err) {
    console.error('[SeatScheduler] 初始化座號排程錯誤:', err.message);
  }
}

async function initScheduler() {
  if (activeCronJob) {
    activeCronJob.stop();
    activeCronJob = null;
  }

  // 初始化座號提醒排程
  await initSeatRemindersScheduler();

  const isActive = await getSetting('is_active') === '1';
  if (!isActive) {
    console.log('[Scheduler] 自動排程目前已停用');
    return;
  }

  let remindTime = await getSetting('remind_time') || '15:00';
  if (remindTime === '17:00') {
    remindTime = '15:00';
    await setSetting('remind_time', '15:00');
    console.log('[Scheduler] 課表推播時間已自動更新為 15:00');
  }
  const [hour, minute] = remindTime.split(':').map((v) => parseInt(v, 10));

  if (isNaN(hour) || isNaN(minute)) {
    console.error(`[Scheduler] 無效的提醒時間格式: ${remindTime}`);
    return;
  }

  const cronExpression = `${minute} ${hour} * * *`;
  console.log(`[Scheduler] 已排定每日提醒排程：${remindTime} (${cronExpression})`);

  activeCronJob = cron.schedule(
    cronExpression,
    async () => {
      console.log(`[Scheduler] 觸發每日提醒 (${new Date().toISOString()})...`);
      try {
        const result = await sendTomorrowReminder();
        if (result && result.skipped) {
          console.log(`[Scheduler] ${result.date} (${result.dayName}) 為週末假日，已自動略過推播卡片`);
        } else {
          console.log('[Scheduler] 明日課表推播成功');
        }
      } catch (error) {
        console.error('[Scheduler] 推播失敗:', error.message);
      }
    },
    { timezone: process.env.TZ || 'Asia/Taipei' }
  );
  console.log(`[Scheduler] 時區: ${process.env.TZ || 'Asia/Taipei'}`);
}

module.exports = {
  ...module.exports,
  initScheduler,
  initSeatRemindersScheduler,
  getTomorrowScheduleData,
  getTomorrowReminderPayload,
  sendTomorrowReminder,
  getSetting,
  getAllTodos
};

