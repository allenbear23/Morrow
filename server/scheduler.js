const cron = require('node-cron');
const db = require('./db');
const { getSetting } = require('./config');
const { sendLinePushMessage } = require('./line');

let activeCronJob = null;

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
function categorizeTodoItem(text) {
  if (text.includes('考') || text.includes('測驗') || text.includes('小考') || text.includes('段考') || text.includes('模考')) {
    return { type: 'exam', label: '考試', color: '#EF4444', tagBg: '#FEE2E2', textColor: '#DC2626' };
  }
  if (text.includes('作業') || text.includes('報告') || text.includes('功課') || text.includes('習作') || text.includes('學習單') || text.includes('練習') || text.includes('卷')) {
    return { type: 'homework', label: '作業', color: '#F59E0B', tagBg: '#FEF3C7', textColor: '#D97706' };
  }
  if (text.includes('帶') || text.includes('準備') || text.includes('器材') || text.includes('講義') || text.includes('用具') || text.includes('課本')) {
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
  const tomorrow = new Date(referenceDate);
  tomorrow.setDate(tomorrow.getDate() + 1);

  const jsDay = tomorrow.getDay(); // 0 is Sun, 1 is Mon...
  const dayOfWeek = jsDay === 0 ? 7 : jsDay;
  const dayName = DAY_NAMES[jsDay];
  const fullDayName = FULL_DAY_NAMES[jsDay];
  const weekNum = calculateWeek(tomorrow);

  const yyyy = tomorrow.getFullYear();
  const mm = String(tomorrow.getMonth() + 1).padStart(2, '0');
  const dd = String(tomorrow.getDate()).padStart(2, '0');
  const targetDateStr = `${yyyy}-${mm}-${dd}`;

  const todosAll = await getAllTodos();
  const classesWithTodos = [];
  const importantTasks = [];

  const isWeekend = dayOfWeek === 6 || dayOfWeek === 7;

  if (!isWeekend) {
    const daySubjects = SCHEDULE_MATRIX[dayOfWeek] || {};

    PERIOD_INFOS.forEach(p => {
      const subject = daySubjects[p.period] || '';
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

  const tomorrowMonth = tomorrow.getMonth() + 1;
  const tomorrowDate = tomorrow.getDate();
  const displayDateTitle = `${tomorrowMonth}月${tomorrowDate}日 ${fullDayName}`;

  // 格式化為純文字 (清晰、無贅字，直接列出堂次與事項)
  let text = `${displayDateTitle}\n`;
  text += `高二10 ｜ 第 ${weekNum} 週\n`;
  text += `━━━━━━━━━━━━━━━\n`;

  if (isWeekend) {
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

  // 大字清晰版 Flex Message 卡片 (無多餘贅字，大字日期與星期，直接列出事項)
  const flexClassItems = [];

  if (isWeekend) {
    flexClassItems.push({
      type: 'text',
      text: '明日為週末無排定課程',
      color: '#94A3B8',
      size: 'md',
      align: 'center',
      margin: 'xl'
    });
  } else if (classesWithTodos.length === 0) {
    flexClassItems.push({
      type: 'text',
      text: '明日無排定事項',
      color: '#94A3B8',
      size: 'md',
      align: 'center',
      margin: 'xl'
    });
  } else {
    classesWithTodos.forEach((c, idx) => {
      const todoItems = c.todos.map((t) => {
        const cat = categorizeTodoItem(t.text);
        const rowContents = [
          {
            type: 'box',
            layout: 'horizontal',
            backgroundColor: cat.tagBg,
            cornerRadius: 'sm',
            paddingStart: 'sm',
            paddingEnd: 'sm',
            paddingTop: 'xs',
            paddingBottom: 'xs',
            flex: 0,
            contents: [
              {
                type: 'text',
                text: cat.label,
                size: 'xs',
                color: cat.textColor,
                weight: 'bold'
              }
            ]
          },
          {
            type: 'text',
            text: cleanTaskText(t.text, cat.type),
            size: 'md',
            color: '#1E293B',
            weight: 'bold',
            margin: 'md',
            flex: 1,
            wrap: true
          }
        ];

        if (t.author && (t.author.displayName || t.author.name)) {
          const authorName = t.author.displayName || t.author.name;
          const authorBoxContents = [];
          if (t.author.pictureUrl && t.author.pictureUrl.startsWith('https://')) {
            authorBoxContents.push({
              type: 'image',
              url: t.author.pictureUrl,
              size: 'xxs',
              aspectMode: 'cover',
              aspectRatio: '1:1'
            });
          }
          authorBoxContents.push({
            type: 'text',
            text: authorName,
            size: 'xxs',
            color: '#64748B',
            align: 'end',
            gravity: 'center'
          });
          rowContents.push({
            type: 'box',
            layout: 'horizontal',
            flex: 0,
            alignItems: 'center',
            spacing: 'xs',
            margin: 'sm',
            contents: authorBoxContents
          });
        }

        return {
          type: 'box',
          layout: 'horizontal',
          margin: 'sm',
          alignItems: 'center',
          contents: rowContents
        };
      });

      flexClassItems.push({
        type: 'box',
        layout: 'vertical',
        margin: idx === 0 ? 'none' : 'lg',
        contents: [
          {
            type: 'text',
            text: c.period === 9 ? '其他事項' : `${c.periodName} ${c.subject}`,
            size: 'lg',
            weight: 'bold',
            color: '#0F172A'
          },
          ...todoItems
        ]
      });

      if (idx < classesWithTodos.length - 1) {
        flexClassItems.push({
          type: 'separator',
          margin: 'lg',
          color: '#E2E8F0'
        });
      }
    });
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
        label: '前往課表網站',
        uri: siteUrl
      },
      body: {
        type: 'box',
        layout: 'vertical',
        paddingAll: 'xl',
        action: {
          type: 'uri',
          label: '前往課表網站',
          uri: siteUrl
        },
        contents: [
          {
            type: 'text',
            text: displayDateTitle,
            size: '3xl',
            weight: 'bold',
            color: '#0F172A'
          },
          {
            type: 'text',
            text: `高二10 ｜ 第 ${weekNum} 週`,
            size: 'xs',
            color: '#64748B',
            margin: 'xs'
          },
          {
            type: 'separator',
            margin: 'md',
            color: '#0F172A'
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
        paddingAll: 'md',
        paddingTop: 'none',
        contents: [
          {
            type: 'button',
            action: {
              type: 'uri',
              label: '開啟課表與待辦事項',
              uri: siteUrl
            },
            style: 'secondary',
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
    classes: classesWithTodos,
    importantTasks,
    textMessage: { type: 'text', text },
    flexMessage
  };
}

async function sendTomorrowReminder(referenceDate = new Date()) {
  const { targetDateStr, textMessage, flexMessage } = await getTomorrowScheduleData(referenceDate);
  const token = await getSetting('line_channel_access_token');
  const groupId = await getSetting('line_group_id');

  if (!token || !groupId) {
    throw new Error('未設定完整的 LINE Token 或目標 Group ID，無法發送');
  }

  try {
    return await sendLinePushMessage(token, groupId, [flexMessage]);
  } catch (err) {
    console.warn('Flex Message 發送失敗，嘗試純文字發送:', err.message);
    return await sendLinePushMessage(token, groupId, [textMessage]);
  }
}

async function initScheduler() {
  if (activeCronJob) {
    activeCronJob.stop();
    activeCronJob = null;
  }

  const isActive = await getSetting('is_active') === '1';
  if (!isActive) {
    console.log('[Scheduler] 自動排程目前已停用');
    return;
  }

  const remindTime = await getSetting('remind_time') || '17:00';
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
        await sendTomorrowReminder();
        console.log('[Scheduler] 明日課表推播成功');
      } catch (error) {
        console.error('[Scheduler] 推播失敗:', error.message);
      }
    },
    { timezone: process.env.TZ || 'Asia/Taipei' }
  );
  console.log(`[Scheduler] 時區: ${process.env.TZ || 'Asia/Taipei'}`);
}

module.exports = {
  initScheduler,
  getTomorrowScheduleData,
  sendTomorrowReminder,
  getSetting,
  getAllTodos
};
