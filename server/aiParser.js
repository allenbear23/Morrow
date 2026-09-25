const { getSetting } = require('./config');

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

const DAY_NAMES = ['', '星期一', '星期二', '星期三', '星期四', '星期五'];
const SEMESTER_START = new Date(2026, 7, 31); // 2026-08-31 第一週週一

function calcWeekNum(dateStr) {
  try {
    const parts = dateStr.split('-');
    if (parts.length < 3) return 1;
    const y = parseInt(parts[0], 10);
    const m = parseInt(parts[1], 10);
    const d = parseInt(parts[2], 10);
    const target = new Date(y, m - 1, d);
    const diffDays = Math.floor((target - SEMESTER_START) / 86400000);
    const week = Math.floor(diffDays / 7) + 1;
    return Math.max(1, Math.min(21, week));
  } catch (e) {
    return 1;
  }
}

/**
 * 取得系統可用的 Gemini API Key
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

let cachedModelDiscovery = null;
let cachedModelTimestamp = 0;

async function discoverUsableGeminiModels(apiKey) {
  const now = Date.now();
  if (cachedModelDiscovery && cachedModelDiscovery.apiKey === apiKey && (now - cachedModelTimestamp < 10 * 60 * 1000)) {
    return cachedModelDiscovery.list;
  }

  const found = [];
  const versions = ['v1beta', 'v1'];
  for (const ver of versions) {
    try {
      const resp = await fetch(`https://generativelanguage.googleapis.com/${ver}/models?key=${apiKey}`);
      if (resp.ok) {
        const data = await resp.json();
        const models = (data.models || [])
          .filter(m => Array.isArray(m.supportedGenerationMethods) && m.supportedGenerationMethods.includes('generateContent'))
          .map(m => ({
            name: m.name.replace(/^models\//, ''),
            version: ver
          }));

        models.sort((a, b) => {
          const score = (name) => {
            if (name.includes('2.5-flash')) return 100;
            if (name.includes('2.0-flash')) return 90;
            if (name.includes('1.5-flash-latest')) return 85;
            if (name.includes('1.5-flash')) return 80;
            if (name.includes('1.5-pro')) return 70;
            if (name.includes('flash')) return 60;
            if (name.includes('gemini-pro')) return 50;
            return 10;
          };
          return score(b.name) - score(a.name);
        });

        if (models.length > 0) {
          found.push(...models);
          break;
        }
      }
    } catch (e) {
      console.warn(`[AI Parser] 探索 ${ver} 模型清單失敗:`, e.message);
    }
  }

  const defaultFallbacks = [
    { name: 'gemini-2.5-flash', version: 'v1beta' },
    { name: 'gemini-2.0-flash', version: 'v1beta' },
    { name: 'gemini-1.5-flash-latest', version: 'v1beta' },
    { name: 'gemini-1.5-flash', version: 'v1' },
    { name: 'gemini-1.5-flash', version: 'v1beta' },
    { name: 'gemini-1.5-pro', version: 'v1beta' },
    { name: 'gemini-pro', version: 'v1' }
  ];

  const result = found.length > 0 ? found : defaultFallbacks;
  cachedModelDiscovery = { apiKey, list: result };
  cachedModelTimestamp = now;
  return result;
}

/**
 * 使用 Gemini AI 將群組訊息解析為課表待辦事項
 */
async function parseTasksWithGemini(rawMessage, customApiKey = null) {
  if (!rawMessage || typeof rawMessage !== 'string' || !rawMessage.trim()) {
    throw new Error('請提供欲解析的訊息文字');
  }

  const apiKey = (customApiKey && customApiKey.trim()) || (await getGeminiApiKey());
  if (!apiKey) {
    throw new Error('未設定 Gemini API Key。請至系統設定中填寫，或於伺服器環境變數配置 GEMINI_API_KEY。');
  }

  const systemPrompt = `
你是台灣建國中學高二10班的課表管理 AI 助理。
當前基準年份為 2026 年（115學年度第一學期，學期開始日為 2026-08-31）。
高二10班每週課表架構（第1至第7節為課堂課程；「其他事項」非課程/非課堂，代號 period: 9）：
- 星期一 (Day 1): 1節 選修化學-物質與能, 2節 選修化學-物質與能, 3節 體育, 4節 國語文, 5節 數學, 6節 數學, 7節 基本設計
- 星期二 (Day 2): 1節 選修物理-力學一, 2節 選修物理-力學一, 3節 英語文, 4節 英語文, 5節 國語文, 6節 數學, 7節 數學
- 星期三 (Day 3): 1節 音樂, 2節 英語文, 3節 體育, 4節 新媒體藝術, 5節 國語文, 6節 國語文, 7節 班會
- 星期四 (Day 4): 1節 物理, 2節 物理(雙)/化學(單), 3節 化學, 4節 英語文, 5節 音樂, 6節 地理, 7節 地理
- 星期五 (Day 5): 1節 美術, 2節 美術, 3節 彈性學習, 4節 彈性學習, 5節 綜合活動, 6節 資料科學, 7節 資料科學
注意：每日最下方皆提供「其他事項」（非課堂，代號 period: 9），收錄非特定課程事項、放學後待辦、行政通知與生活雜項等。

任務要求：
分析使用者貼上的通知訊息，拆解成各單項待辦，並根據科目關鍵字匹配至最正確的日期與課堂或待辦事項。

重要解析規則：
1. 日期推斷：
   - 訊息若含區間或日期（如「9/29-10/2(二)A (三)B (四)C」），請推導各項目正確日期（2026-09-29 是週二、2026-09-30 是週三、2026-10-01 是週四）。
   - 若寫「10/6(二)」，日期為「2026-10-06」。
   - 日期一律使用標準 YYYY-MM-DD 格式。
2. 科目與時段/項目對應：
   - 包含「講義」、「L1/L2/L3單字片語」、「學資Unit...」、「ALL+雜誌」等明顯屬於「英語文」。
   - 包含「物理」、「力學」屬於「物理」或「選修物理」。
   - 包含「化學」、「物質與能」屬於「化學」或「選修化學」。
   - 包含「數學」屬於「數學」。
   - 包含「國文」、「國語文」屬於「國語文」。
   - 在該日期的課表中，選取該科目對應的節次（若該科目有連堂，優先填在第一堂課；如週二英語文為第3、4節，則填第3節）。
   - 「其他事項」不是一堂課！若事項不屬於任何課堂科目，或為放學後、行政通知、班費/繳費、全日通用待辦等，請歸入「其他事項」（此時 period 填 9，period_name 填 "其他事項"，subject 填 "其他事項"，切勿寫成「第9節」或「課堂」）。
3. 類別判定 (category 與 category_tag)：
   - 考試/測驗/小考/模考 -> category: "exam", category_tag: "考試"
   - 作業/習作/練習/學習單/檢查/報告 -> category: "homework", category_tag: "作業"
   - 帶來/講義/器材/課本/工具 -> category: "bring", category_tag: "帶東西"
   - 其他提醒事項 -> category: "course", category_tag: "事項"
4. 最終標題 (content 與 text)：
   - 請直接輸出純淨的事項內容，不要包含中括號前綴（如 [考]、[作] 等），因為前端已具備類別徽章。
   - 去除「(二)」、「(三)」、「🫵」等重複日期標記或 Emoji。
   - 範例："L1講義"、"L3單字片語"、"檢查檢討學資Unit29-40"。
5. 槽位鍵：
   - slot_key: "\${period}-\${day_of_week}" (例如第 3 節星期二為 "3-2")。

請一律回傳嚴格的 JSON 物件格式（內容不可含任何表情符號）：
{
  "summary": "一句話簡述解析結果",
  "detected_subject": "主要學科名稱（例如 英語文）",
  "tasks": [
    {
      "date": "2026-09-29",
      "day_of_week": 2,
      "day_name": "星期二",
      "period": 3,
      "period_name": "第三節",
      "subject": "英語文",
      "slot_key": "3-2",
      "category": "bring",
      "category_tag": "帶東西",
      "content": "L1講義",
      "text": "L1講義"
    }
  ]
}
`.trim();

  const candidateModels = await discoverUsableGeminiModels(apiKey);
  let lastErr = null;

  for (const item of candidateModels) {
    const model = item.name;
    const apiVer = item.version || 'v1beta';
    try {
      const endpoint = `https://generativelanguage.googleapis.com/${apiVer}/models/${model}:generateContent?key=${apiKey}`;
      let resp = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [
            {
              role: 'user',
              parts: [{ text: `${systemPrompt}\n\n待解析的訊息文字如下：\n\"\"\"\n${rawMessage}\n\"\"\"` }]
            }
          ],
          generationConfig: {
            temperature: 0.1,
            responseMimeType: 'application/json'
          }
        })
      });

      // 如果模型不支援 responseMimeType，降級為一般文本模式重試
      if (!resp.ok && resp.status === 400) {
        resp = await fetch(endpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            contents: [
              {
                role: 'user',
                parts: [{ text: `${systemPrompt}\n\n注意：請直接輸出合法且唯一的 JSON 物件，勿包含多餘註解或文字。\n\n待解析的訊息文字如下：\n\"\"\"\n${rawMessage}\n\"\"\"` }]
              }
            ],
            generationConfig: {
              temperature: 0.1
            }
          })
        });
      }

      if (!resp.ok) {
        const errBody = await resp.text();
        throw new Error(`Gemini API 回傳錯誤 (${resp.status}): ${errBody.substring(0, 200)}`);
      }

      const resJson = await resp.json();
      const candidateText = resJson?.candidates?.[0]?.content?.parts?.[0]?.text;
      if (!candidateText) {
        throw new Error('Gemini API 未回傳有效內容');
      }

      let parsedData;
      try {
        // 清理可能的 markdown 代碼塊標記
        const cleanedJson = candidateText.replace(/^```json\s*/i, '').replace(/\s*```$/, '').trim();
        parsedData = JSON.parse(cleanedJson);
      } catch (pe) {
        throw new Error('Gemini 回傳之 JSON 解析失敗: ' + pe.message);
      }

      if (!parsedData || !Array.isArray(parsedData.tasks)) {
        throw new Error('Gemini 回傳格式不符合 tasks 陣列規範');
      }

      // 補全週次、full_key 與驗證合法性
      const processedTasks = parsedData.tasks.map((task, idx) => {
        const dateStr = task.date || new Date().toISOString().split('T')[0];
        const weekNum = calcWeekNum(dateStr);
        let dow = parseInt(task.day_of_week, 10);
        if (isNaN(dow) || dow < 1 || dow > 5) {
          const parts = dateStr.split('-');
          const dObj = new Date(parseInt(parts[0], 10), parseInt(parts[1], 10) - 1, parseInt(parts[2], 10));
          dow = dObj.getDay();
          if (dow === 0 || dow === 6) dow = 1;
        }

        let period = parseInt(task.period, 10);
        if (isNaN(period) || period < 1 || (period > 7 && period !== 9)) {
          period = 9; // 預設為其他事項
        }

        const slotKey = `${period}-${dow}`;
        const fullKey = `w${weekNum}_${slotKey}`;
        const dayName = DAY_NAMES[dow] || `星期${dow}`;
        const periodInfo = PERIOD_INFOS.find(p => p.period === period) || { name: (period === 9 ? '其他事項' : `第${period}節`) };
        const subjectName = period === 9 ? '其他事項' : (SCHEDULE_MATRIX[dow]?.[period] || task.subject || '課程');

        const category = ['exam', 'homework', 'bring', 'course'].includes(task.category) ? task.category : 'other';
        const categoryTag = task.category_tag || (category === 'exam' ? '[考]' : category === 'homework' ? '[作]' : category === 'bring' ? '[帶]' : '[事]');

        const cleanNoEmoji = (str) => {
          return (str || '').replace(/[\u{1F600}-\u{1F64F}\u{1F300}-\u{1F5FF}\u{1F680}-\u{1F6FF}\u{1F700}-\u{1F77F}\u{1F780}-\u{1F7FF}\u{1F800}-\u{1F8FF}\u{1F900}-\u{1F9FF}\u{1FA00}-\u{1FA6F}\u{1FA70}-\u{1FAFF}\u{2600}-\u{26FF}\u{2700}-\u{27BF}]/gu, '').trim();
        };

        let content = cleanNoEmoji((task.content || task.text || '').replace(/^\[[^\]]+\]\s*/, '').trim());
        if (category === 'exam') {
          content = content.replace(/^(小考|測驗|段考|考試|考)[:：\s]*/i, '');
        } else if (category === 'homework') {
          content = content.replace(/^(作業|習作|報告|功課)[:：\s]*/i, '');
        } else if (category === 'bring') {
          content = content.replace(/^(帶東西|帶來|記得帶來|記得帶|帶)[:：\s]*/i, '');
        }
        content = content.trim();
        const fullText = content;

        return {
          id: `ai_${Date.now()}_${idx}`,
          date: dateStr,
          week: weekNum,
          week_num: weekNum,
          day_of_week: dow,
          day_name: dayName,
          period,
          period_num: period,
          period_name: period === 9 ? '其他事項' : periodInfo.name,
          slot_key: slotKey,
          full_key: fullKey,
          subject: subjectName,
          category,
          category_tag: categoryTag,
          content,
          task_text: content || fullText,
          text: fullText
        };
      });

      return {
        success: true,
        summary: parsedData.summary || `成功解析出 ${processedTasks.length} 筆事項`,
        detected_subject: parsedData.detected_subject || '待辦事項',
        tasks: processedTasks
      };
    } catch (err) {
      lastErr = err;
      console.warn(`[AI Parser] 模型 ${model} 呼叫失敗，嘗試下一個備用模型:`, err.message);
    }
  }

  throw lastErr || new Error('AI 解析服務異常');
}

module.exports = {
  getGeminiApiKey,
  parseTasksWithGemini,
  calcWeekNum,
  SCHEDULE_MATRIX,
  PERIOD_INFOS
};
