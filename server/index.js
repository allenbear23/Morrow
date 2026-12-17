require('dotenv').config();
if (!process.env.TZ) process.env.TZ = 'Asia/Taipei';
const express = require('express');
const compression = require('compression');
const cors = require('cors');
const path = require('path');
const crypto = require('crypto');
const fs = require('fs');
const db = require('./db');
const { getSettings, getSetting, setSetting, ENV_ONLY_KEYS } = require('./config');

// 網站版本號：取自 package.json version，用於前端頁尾顯示與除錯確認更新
const APP_VERSION = (() => {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '../package.json'), 'utf8'));
    return pkg.version || '0.0.0';
  } catch (e) {
    return '0.0.0';
  }
})();
const { initScheduler, initSeatRemindersScheduler, getTomorrowScheduleData, getTomorrowReminderPayload, sendTomorrowReminder, getAllTodos } = require('./scheduler');
const { renderPreviewCardPage, getPreviewCardData, getPreviewCardJson } = require('./ui.js');
const {
  getAllSeatReminders,
  getSeatReminderById,
  createSeatReminder,
  updateSeatReminder,
  deleteSeatReminder,
  resetSeatReminderState,
  setSeatReminderNextSeat,
  executeSeatReminder
} = require('./seatReminders');
const { parseSeatReminderLogicWithGemini, runSeatRemindersAgent } = require('./seatRemindersAi');
const {
  initSecondaryBot,
  checkSecondaryBotStatus,
  startSecondaryBotQrLogin,
  getSecondaryBotQrStatus,
  logoutSecondaryBot,
  sendViaSecondaryBot,
  triggerScheduleViaSecondaryBot,
  getSecondaryBotJoinedGroups,
  unsendSecondaryBotMessage
} = require('./secondaryBot');
const {
  sendLinePushMessage,
  sendLineReplyMessage,
  getGroupSummary,
  validateSignature,
  verifyLineIdToken,
  verifyLineAccessToken,
  exchangeLineAuthCode,
  createGroupWelcomeCard,
  createGroupBindCard,
  createGroupInfoCard,
  createUserProfileCard,
  createAiTaskConfirmationCard,
  createAiTaskDeletionCard,
  createPromptInjectionWarningCard,
  recordPushLog,
  getLineQuotaInfo,
  getLineUserProfile
} = require('./line');
const {
  createSession,
  verifySession,
  revokeSession,
  checkUserIsAdmin,
  checkRequestIsAdmin,
  recordUser,
  getUser,
  setUserAdmin,
  updateUserProfileByAdmin,
  deleteUserByAdmin,
  getUsersList,
  authenticate,
  requireAuth,
  requireAdmin,
  createRateLimiter,
  safeEqual,
  getClientIp,
  parseSeatNumber,
  SEAT_MIN,
  SEAT_MAX
} = require('./security');
const { parseTasksWithGemini, normalizeAttachments, mightBeScheduleRelated, isPromptInjectionAttempt, MAX_AI_INPUT_CHARS, MAX_QA_INPUT_CHARS, MAX_QA_ANSWER_CHARS, MAX_ATTACHMENT_COUNT, MAX_ATTACHMENT_BYTES, MAX_ATTACHMENT_TOTAL_BYTES, SCHEDULE_MATRIX } = require('./aiParser');
const { recordContributions, revokeContributions, backfillContributions, getLeaderboard } = require('./contributions');

const app = express();
app.use(compression());
const PORT = process.env.PORT || 3001;

// 啟用反向代理信任 (Render / Cloudflare 等 PaaS 環境需信任上游 Proxy 以正確取得 Client IP)
app.set('trust proxy', 1);

// 1. CORS 配置 (僅允許已知前端來源，避免任意網站讀取 API)
const SITE_URL = process.env.SITE_URL || 'https://smartreminder-cwaw.onrender.com';
const allowedOrigins = {
  [SITE_URL]: true,
  'https://smartreminder-cwaw.onrender.com': true,
  'http://localhost:3001': true,
  'http://localhost:5173': true,
  'http://127.0.0.1:3001': true
};
app.use(cors({
  origin(origin, callback) {
    // 同源請求 (無 Origin header) 直接放行
    if (!origin) return callback(null, true);
    if (allowedOrigins[origin]) return callback(null, true);
    return callback(new Error('CORS 來源不被允許'));
  },
  credentials: false
}));

// 統一的錯誤處理 (將 CORS 錯誤等轉為 403 JSON)
app.use((err, req, res, next) => {
  if (err && err.message === 'CORS 來源不被允許') {
    return res.status(403).json({ success: false, error: 'Cross-Origin 請求不被允許' });
  }
  if (err) {
    return res.status(400).json({ success: false, error: err.message });
  }
  next();
});

// 2. 嚴格安全性 HTTP 標頭防護 (OWASP 安全基準)
app.use((req, res, next) => {
  res.removeHeader('X-Powered-By');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN'); // 允許 LINE LIFF 容器嵌入
  res.setHeader('X-XSS-Protection', '1; mode=block');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  // CSP：本專案大量使用 inline script/style 與 LIFF/turnstile 外部 SDK，
  // 故 script-src/style-src 允許 'unsafe-inline'；同時封鎖 flash/object、frame
  // 嵌入來源、並限制默認來源與父層嵌入 (frame-ancestors) 以降低注入風險。
  res.setHeader(
    'Content-Security-Policy',
    [
      "default-src 'self'",
      "script-src 'self' 'unsafe-inline' 'unsafe-eval' https://static.line-scdn.net https://challenges.cloudflare.com https://access.line.me https://liff.line.me",
      "style-src 'self' 'unsafe-inline'",
      "img-src 'self' data: blob: https:",
      "font-src 'self' data:",
      "connect-src 'self' https://api.line.me https://access.line.me https://liff.line.me https://static.line-scdn.net",
      "object-src 'none'",
      "frame-src 'self' https://challenges.cloudflare.com https://access.line.me https://liff.line.me",
      "frame-ancestors 'self' https://access.line.me https://liff.line.me",
      "base-uri 'self'",
      "form-action 'self'"
    ].join('; ')
  );
  next();
});

// 3. AI 解析允許較大的 Payload（附件為 base64 JSON，會膨脹約 33%）
//    必須註冊在「3.1 全域 1mb 限制」之前，否則會先被全域限制擋下。
//    實際檔案大小仍由 normalizeAttachments 驗證：單檔 5MB、合計 10MB、最多 3 個。
app.use('/api/ai/parse-tasks', express.json({
  limit: '15mb',
  verify: (req, res, buf) => {
    req.rawBody = buf;
  }
}));

// 3.1 限制 Payload 大小並記錄 Raw Body 供 LINE 簽章驗證
app.use(express.json({
  limit: '1mb',
  verify: (req, res, buf) => {
    req.rawBody = buf;
  }
}));

// 4. 速率限制防護 (Rate Limiting) - 針對各類型端點分級防護
// 4.1 全站靜態頁面防爬防刷 (非 /api/ 請求)
const globalPageLimiter = createRateLimiter({
  windowMs: 60 * 1000,
  maxRequests: 600,
  message: '頁面請求過於頻繁，請稍後再試'
});
app.use((req, res, next) => {
  if (req.path.startsWith('/api/')) return next();
  return globalPageLimiter(req, res, next);
});

// 4.2 全域 API 基礎保護 (1 分鐘 300 次)
const generalApiLimiter = createRateLimiter({
  windowMs: 60 * 1000,
  maxRequests: 300,
  message: '請求過於頻繁，請稍後再試'
});
app.use('/api/', generalApiLimiter);

// 4.3 認證相關端點防護 (1 分鐘 30 次)
const authLimiter = createRateLimiter({
  windowMs: 60 * 1000,
  maxRequests: 30,
  message: '認證請求次數過多，請稍後再試'
});
app.use('/api/auth/', authLimiter);

// 4.4 管理員密鑰防暴力破解 (15 分鐘最多 10 次)
const adminLoginLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  maxRequests: 10,
  message: '管理員登入嘗試次數過多，為保障安全請 15 分鐘後再試'
});

// 4.5 AI 智慧解析端點防護 (高運算/耗能端點，1 分鐘最多 10 次)
const aiTaskLimiter = createRateLimiter({
  windowMs: 60 * 1000,
  maxRequests: 10,
  message: 'AI 任務解析請求過於頻繁，每分鐘上限 10 次，請稍後再試'
});

// 4.6 LINE 訊息推播端點防護 (防群組洗版與消耗 API 額度，1 分鐘最多 6 次)
const pushMessageLimiter = createRateLimiter({
  windowMs: 60 * 1000,
  maxRequests: 6,
  message: '推播發送過於頻繁，為保護群組並節省推播額度，請稍後再試'
});

// 4.7 資料庫寫入/變更端點防護 (防腳本高頻寫入，1 分鐘最多 60 次)
const writeMutationLimiter = createRateLimiter({
  windowMs: 60 * 1000,
  maxRequests: 60,
  message: '資料變更操作過於頻繁，請稍後再試'
});

// 4.8 待確認任務操作端點防護 (防暴力枚舉或重放，1 分鐘最多 30 次)
const pendingTaskLimiter = createRateLimiter({
  windowMs: 60 * 1000,
  maxRequests: 30,
  message: '任務確認操作過於頻繁，請稍後再試'
});

// 4.9 LINE Webhook 端點防護 (防惡意流量洪水，1 分鐘最多 300 次)
const webhookLimiter = createRateLimiter({
  windowMs: 60 * 1000,
  maxRequests: 300,
  message: 'Webhook 請求量過大，請稍後再試'
});

// 5. 全域認證中間件 (自動解析 Bearer Token 並掛載 req.user)
app.use(authenticate);

// 6. 靜態檔案託管 (優先託管 public 目錄)
const publicDir = path.resolve(__dirname, '../public');
const clientDist = path.resolve(__dirname, '../client/dist');

// 快取策略：
// - public/ 的主 HTML 頁面 → no-cache (每次需向源站驗證)，確保改版立即生效、版本號即時更新
// - client/dist 編譯產物 (檔名含內容 hash) → 長期快取 immutable
// - 圖片類 → 1 天快取
// - /api/ 動態資料另行由路由控制，不含於此
function staticCacheHeaders(res, filePath) {
  if (filePath && filePath.includes(`${path.sep}client${path.sep}dist${path.sep}`)) {
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
  } else if (filePath && /\.(png|jpe?g|gif|webp|svg|ico|woff2?|ttf|eot)(\?.*)?$/i.test(filePath)) {
    res.setHeader('Cache-Control', 'public, max-age=86400');
  } else if (filePath && /\.(css|js)$/i.test(filePath)) {
    if (filePath.endsWith('sw.js')) {
      res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
    } else {
      res.setHeader('Cache-Control', 'public, max-age=86400, stale-while-revalidate=604800');
    }
  } else if (filePath && /\.html?$/i.test(filePath)) {
    res.setHeader('Cache-Control', 'no-cache, must-revalidate');
  } else {
    res.setHeader('Cache-Control', 'public, max-age=0, must-revalidate');
  }
}
// 管理員專屬獨立後台路由 (非管理員一律阻擋，無法存取或下載前端程式碼)
app.get('/admin', requireAdmin, (req, res) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
  if (req.query && req.query.admin_token && req.user && req.user.isAdmin) {
    res.setHeader('Set-Cookie', `ckhs_admin_session=${encodeURIComponent(req.query.admin_token)}; Path=/; SameSite=Lax; HttpOnly; Max-Age=2592000`);
  }
  res.sendFile(path.join(__dirname, 'admin_views/admin.html'));
});

app.get('/admin/admin.js', requireAdmin, (req, res) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
  res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
  res.sendFile(path.join(__dirname, 'admin_views/admin.js'));
});

app.use(express.static(publicDir, { setHeaders: staticCacheHeaders, index: 'index.html' }));
app.use(express.static(clientDist, { setHeaders: staticCacheHeaders, index: 'index.html' }));

// 健康檢查端點 (給 Render health check 用，不經認證、不快取)
app.get('/health', (req, res) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
  res.json({ status: 'ok', version: APP_VERSION, timestamp: new Date().toISOString() });
});

// 根路徑明確服務 index.html (確保 / 正確回應)
app.get('/', (req, res) => {
  res.setHeader('Cache-Control', 'no-cache, must-revalidate');
  res.sendFile(path.join(publicDir, 'index.html'));
});

// SPA 回退路由：非 /api、非 /admin、非靜態資源的 GET 請求都回傳 index.html
// 使用 middleware 而非 route pattern，避免 path-to-regexp v6+ 相容性問題
app.use((req, res, next) => {
  if (req.method !== 'GET') return next();
  const url = req.path;
  if (url.startsWith('/api/') || url.startsWith('/admin') || url.startsWith('/vendor/') || url.startsWith('/health')) {
    return next();
  }
  // 過濾明顯的靜態資源副檔名
  if (/\.(js|css|png|jpe?g|gif|webp|svg|ico|woff2?|ttf|eot|json|txt|map)(\?.*)?$/i.test(url)) {
    return next();
  }
  res.setHeader('Cache-Control', 'no-cache, must-revalidate');
  res.sendFile(path.join(publicDir, 'index.html'));
});

// anime.js 動畫函式庫 (npm 安裝版 UMD bundle，供前台排行榜等動畫使用)
app.get('/vendor/anime.min.js', (req, res) => {
  res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
  res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
  res.sendFile(path.join(__dirname, '../node_modules/animejs/dist/bundles/anime.umd.min.js'));
});

// 6.1 貢獻分數排行榜 API (公開讀取，與 /api/todos 屬性一致)
app.get('/api/leaderboard', asyncHandler(async (req, res) => {
  try {
    const data = await getLeaderboard();
    res.json({ success: true, data });
  } catch (err) {
    console.error('[Leaderboard] 讀取失敗:', err.message);
    res.status(500).json({ success: false, error: '排行榜讀取失敗' });
  }
}));

// 6.2 回收貢獻分數 API：事項被刪除時收回該筆貢獻
// IDOR 安全防護：非管理員僅允許回收自身 (author.userId === req.user.userId) 的貢獻紀錄
app.post('/api/contributions/revoke', writeMutationLimiter, requireAuth, asyncHandler(async (req, res) => {
  try {
    const body = req.body || {};
    const rawItems = Array.isArray(body.items) ? body.items : (body.item ? [body.item] : []);
    if (rawItems.length === 0) {
      return res.status(400).json({ success: false, error: '缺少要回收的事項資料' });
    }

    const isAdmin = await checkRequestIsAdmin(req);
    const callerUid = String((req.user && req.user.userId) || '').trim();

    // IDOR 嚴格防護：非管理員僅允許回收自身事項，杜絕跨用戶竄改或惡意扣分
    const allowedItems = isAdmin
      ? rawItems
      : rawItems.filter(it => it && it.author && String(it.author.userId || '').trim() === callerUid);

    if (allowedItems.length === 0) {
      return res.status(403).json({ success: false, error: '權限不足：無法回收其他成員之貢獻積分' });
    }

    const result = await revokeContributions(allowedItems);
    if (result.removed > 0) {
      console.log(`[Contributions] 刪除事項：回收 ${result.removed} 筆貢獻紀錄 (操作者: ${callerUid})`);
    }
    res.json({ success: true, data: { removed: result.removed, total: result.total } });
  } catch (err) {
    console.warn('[Contributions] 回收貢獻失敗:', err.message);
    res.status(500).json({ success: false, error: '回收貢獻失敗' });
  }
}));

// 7. 伺服器端頁面：預覽卡片日期選擇與發送（Server-side HTML template）
app.get('/ui', asyncHandler(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store, must-revalidate');
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  try {
    await renderPreviewCardPage(req, res);
  } catch (err) {
    res.status(500).send('<p>預覽卡片載入失敗：' + String(err.message) + '</p><a href="/">返回首頁</a>');
  }
}));

app.get('/ui/preview-card', asyncHandler(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store, must-revalidate');
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  try {
    await renderPreviewCardPage(req, res);
  } catch (err) {
    res.status(500).send('<p>預覽卡片載入失敗：' + String(err.message) + '</p><a href="/">返回首頁</a>');
  }
}));

app.get('/api/ui/preview-card', requireAdmin, asyncHandler(async (req, res) => {
  try {
    const json = await getPreviewCardJson(req.query.referenceDate || req.body?.referenceDate || new Date().toISOString().slice(0, 10));
    res.json({ success: true, ...json });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
}));

// 7.1 手動發送「預覽卡片」到 LINE 群組（需管理員權限，防洗版與限額保護）
app.post('/api/ui/send-preview', pushMessageLimiter, requireAdmin, asyncHandler(async (req, res) => {
  try {
    const { referenceDate } = req.body || {};
    if (!referenceDate) {
      return res.status(400).json({ success: false, error: '缺少 referenceDate' });
    }

    // 為了避免把「假日當天」誤發送成假日本身，先把目標日對準到假日後第一個平日。
    const raw = String(referenceDate);
    const parts = raw.split('-').map(Number);
    const holidayPartsOk = !isNaN(parts[0]) && !isNaN(parts[1]) && !isNaN(parts[2]);

    const holidays = {};
    Object.keys(require('./scheduler').HOLIDAYS).forEach((k) => {
      holidays[k] = require('./scheduler').HOLIDAYS[k];
    });

    const { iso: sendIso } = require('./scheduler').nextBusinessDayForSend(raw, holidays);
    const sendIsoParts = sendIso.split('-').map(Number);
    const targetDate = new Date(sendIsoParts[0], sendIsoParts[1] - 1, sendIsoParts[2]);

    // getTomorrowScheduleData(x) 語意為「x 的明日」，故以目標日前一天為參考日取得目標日課表
    const refForData = new Date(targetDate);
    refForData.setDate(refForData.getDate() - 1);
    const data = await getTomorrowScheduleData(refForData);

    const token = await getSetting('line_channel_access_token');
    const groupId = await getSetting('line_group_id');
    if (!token || !groupId) {
      throw new Error('未設定完整的 LINE Token 或目標 Group ID，無法發送');
    }
    const result = await sendLinePushMessage(token, groupId, [data.flexMessage]);

    res.json({ success: true, message: '已手動發送預覽卡片到 LINE 群組', result, referenceDate: raw, sendDate: sendIso, sendDateTitle: data.displayDateTitle });
  } catch (err) {
    console.error('[Send-Preview] 發送預覽卡片失敗:', err.message);
    res.status(400).json({ success: false, error: err.message });
  }
}));

// 統一的 async 路由包裝器 (Express 4 不自動捕捉 async rejection)
function asyncHandler(fn) {
  return (req, res, next) => {
    Promise.resolve(fn(req, res, next)).catch(next);
  };
}

// --- API 路由 ---

// 行程快取 (15 秒，大幅降低高頻併發對資料庫負擔；管理員更動時自動失效)
const schedulesCache = new Map();
let schedulesCacheTime = 0;
const SCHEDULES_CACHE_TTL = 15 * 1000;

function invalidateSchedulesCache() {
  schedulesCache.clear();
  schedulesCacheTime = 0;
}

// 1. 取得所有行程 (公開讀取，支援可選參數 ?day_of_week=X)
app.get('/api/schedules', asyncHandler(async (req, res) => {
  try {
    const { day_of_week } = req.query;
    const cacheKey = (day_of_week !== undefined && day_of_week !== null && day_of_week !== '') ? String(day_of_week) : 'all';
    const now = Date.now();

    if (now - schedulesCacheTime < SCHEDULES_CACHE_TTL && schedulesCache.has(cacheKey)) {
      return res.json({ success: true, data: schedulesCache.get(cacheKey) });
    }

    let query = 'SELECT * FROM schedules';
    const params = [];

    if (day_of_week !== undefined && day_of_week !== null && day_of_week !== '') {
      const dowNum = parseInt(day_of_week, 10);
      if (!isNaN(dowNum)) {
        query += ' WHERE day_of_week = ?';
        params.push(dowNum);
      }
    }
    query += ' ORDER BY day_of_week ASC, start_time ASC';

    const schedules = await db.all(query, params);
    schedulesCache.set(cacheKey, schedules);
    schedulesCacheTime = now;
    res.json({ success: true, data: schedules });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
}));

// 2. 新增行程 (需管理員權限，防範越權竄改班級課表)
app.post('/api/schedules', writeMutationLimiter, requireAdmin, asyncHandler(async (req, res) => {
  try {
    const {
      title,
      category = 'course',
      day_of_week,
      start_time,
      end_time,
      location,
      instructor,
      color,
      note,
      is_recurring = 1,
      specific_date = null
    } = req.body || {};

    if (!title || !start_time || !end_time) {
      return res.status(400).json({ success: false, error: '名稱與起訖時間為必填欄位' });
    }

    // 嚴格型別校驗
    const cleanTitle = String(title).slice(0, 100);
    const cleanCategory = String(category).slice(0, 20);
    const cleanLocation = String(location || '').slice(0, 100);
    const cleanInstructor = String(instructor || '').slice(0, 50);
    const cleanColor = String(color || '#4F46E5').slice(0, 20);
    const cleanNote = String(note || '').slice(0, 500);

    const result = await db.run(`
      INSERT INTO schedules (
        title, category, day_of_week, start_time, end_time, location, instructor, color, note, is_recurring, specific_date
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `, [
      cleanTitle,
      cleanCategory,
      day_of_week ? parseInt(day_of_week, 10) : null,
      String(start_time).trim(),
      String(end_time).trim(),
      cleanLocation,
      cleanInstructor,
      cleanColor,
      cleanNote,
      is_recurring ? 1 : 0,
      specific_date ? String(specific_date).trim() : null
    ]);

    res.json({ success: true, id: result.lastId });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
}));

// 3. 更新行程 (需管理員權限，防範 IDOR 跨 ID 任意竄改)
app.put('/api/schedules/:id', writeMutationLimiter, requireAdmin, asyncHandler(async (req, res) => {
  try {
    const id = parseInt(req.params.id, 10);
    if (isNaN(id)) {
      return res.status(400).json({ success: false, error: '無效的行程 ID' });
    }

    const {
      title,
      category = 'course',
      day_of_week,
      start_time,
      end_time,
      location,
      instructor,
      color,
      note,
      is_recurring,
      specific_date
    } = req.body || {};

    const cleanTitle = String(title || '').slice(0, 100);
    const cleanCategory = String(category).slice(0, 20);
    const cleanLocation = String(location || '').slice(0, 100);
    const cleanInstructor = String(instructor || '').slice(0, 50);
    const cleanColor = String(color || '#4F46E5').slice(0, 20);
    const cleanNote = String(note || '').slice(0, 500);

    await db.run(`
      UPDATE schedules SET
        title = ?,
        category = ?,
        day_of_week = ?,
        start_time = ?,
        end_time = ?,
        location = ?,
        instructor = ?,
        color = ?,
        note = ?,
        is_recurring = ?,
        specific_date = ?
      WHERE id = ?
    `, [
      cleanTitle,
      cleanCategory,
      day_of_week ? parseInt(day_of_week, 10) : null,
      String(start_time).trim(),
      String(end_time).trim(),
      cleanLocation,
      cleanInstructor,
      cleanColor,
      cleanNote,
      is_recurring ? 1 : 0,
      specific_date ? String(specific_date).trim() : null,
      id
    ]);

    invalidateSchedulesCache();
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
}));

// 4. 刪除行程 (需管理員權限，防範 IDOR 跨 ID 任意刪除)
app.delete('/api/schedules/:id', writeMutationLimiter, requireAdmin, asyncHandler(async (req, res) => {
  try {
    const id = parseInt(req.params.id, 10);
    if (isNaN(id)) {
      return res.status(400).json({ success: false, error: '無效的行程 ID' });
    }
    await db.run('DELETE FROM schedules WHERE id = ?', [id]);
    invalidateSchedulesCache();
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
}));

// 4.5 管理員密鑰直接登入 (具備 IP 防暴力破解防護)
app.post('/api/auth/login-admin', adminLoginLimiter, asyncHandler(async (req, res) => {
  const { adminKey, customName } = req.body || {};
  const configuredAdminKey = process.env.ADMIN_KEY;

  // 未設定 ADMIN_KEY 環境變數時一律拒絕，無任何硬編碼 fallback
  if (!configuredAdminKey) {
    return res.status(503).json({
      success: false,
      error: '伺服器尚未設定 ADMIN_KEY 環境變數，管理員密鑰登入已停用'
    });
  }

  if (adminKey && safeEqual(adminKey, configuredAdminKey)) {
    const displayName = (customName || '').trim().slice(0, 50) || '系統管理員';
    const sessionToken = await createSession({
      userId: 'admin_' + Date.now().toString(36),
      displayName,
      isAdmin: true
    });
    return res.json({ success: true, sessionToken, isAdmin: true, name: displayName });
  }

  return res.status(401).json({ success: false, error: '管理員驗證金鑰錯誤' });
}));

// 4.55 管理員綁定指定 LINE 帳號為管理員 (需管理員 Session 授權)
app.post(['/api/auth/claim-admin', '/api/admin/bind'], requireAdmin, asyncHandler(async (req, res) => {
  try {
    const { targetUserId, userId } = req.body || {};
    const cleanUid = String(targetUserId || userId || '').trim();
    if (!cleanUid || !/^U[0-9a-fA-F-]{4,}$/.test(cleanUid)) {
      return res.status(400).json({ success: false, error: '請提供有效的 LINE userId (U 開頭)' });
    }
    const row = await db.get('SELECT 1 AS found FROM admin_users WHERE user_id = ?', [cleanUid]);
    if (row) {
      return res.json({ success: true, alreadyAdmin: true });
    }
    await db.run(`
      INSERT INTO admin_users (user_id, user_name) VALUES (?, ?)
      ON CONFLICT(user_id) DO UPDATE SET user_name = excluded.user_name
    `, [cleanUid, '']);
    return res.json({ success: true, alreadyAdmin: false });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
}));

// 4.58 使用者管理清單 (需管理員權限)
app.get('/api/users', requireAdmin, asyncHandler(async (req, res) => {
  try {
    res.json({ success: true, data: await getUsersList() });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
}));

// 4.59 調整使用者管理員權限 (需管理員權限，防高頻寫入)
app.post('/api/users/:userId/admin', writeMutationLimiter, requireAdmin, asyncHandler(async (req, res) => {
  try {
    const result = await setUserAdmin(req.params.userId, !!req.body.isAdmin);
    if (!result.success) {
      return res.status(result.envLocked ? 400 : 500).json({ success: false, error: result.error });
    }
    res.json({ success: true, data: await getUsersList() });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
}));

// 4.60 管理員編輯使用者 (座號、姓名，需管理員權限，防高頻寫入)
app.put('/api/users/:userId', writeMutationLimiter, requireAdmin, asyncHandler(async (req, res) => {
  try {
    const { displayName, seatNumber } = req.body || {};
    const result = await updateUserProfileByAdmin(req.params.userId, { displayName, seatNumber });
    if (!result.success) {
      return res.status(400).json({ success: false, error: result.error });
    }
    res.json({ success: true, data: await getUsersList() });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
}));

// 4.61 管理員刪除使用者 (需管理員權限，防高頻寫入)
app.delete('/api/users/:userId', writeMutationLimiter, requireAdmin, asyncHandler(async (req, res) => {
  try {
    const result = await deleteUserByAdmin(req.params.userId);
    if (!result.success) {
      return res.status(400).json({ success: false, error: result.error });
    }
    res.json({ success: true, data: await getUsersList() });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
}));

// Cloudflare Turnstile 人機驗證驗證器
async function verifyTurnstileToken(token, remoteIp) {
  const secretKey = (process.env.CLOUDFLARE_TURNSTILE_SECRET_KEY || process.env.TURNSTILE_SECRET_KEY || '1x00000000000000000000000000000000AA').trim();
  if (!token) {
    return { success: false, error: '請先完成 Cloudflare 人機驗證' };
  }
  try {
    const formData = new URLSearchParams();
    formData.append('secret', secretKey);
    formData.append('response', token);
    if (remoteIp) {
      formData.append('remoteip', remoteIp);
    }

    const response = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
      method: 'POST',
      body: formData,
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded'
      }
    });

    const data = await response.json();
    if (data.success) {
      return { success: true };
    }
    return {
      success: false,
      error: 'Cloudflare 驗證失敗，請重新完成驗證',
      details: data['error-codes'] || []
    };
  } catch (err) {
    console.error('Turnstile verification error:', err);
    return { success: false, error: '人機驗證服務連線異常，請稍後再試' };
  }
}

// 4.6 公開站點設定 (僅提供前端登入初始化所需的必要公鑰與 ID，絕不洩漏機敏密鑰)
app.get('/api/public-config', asyncHandler(async (req, res) => {
  try {
    const settings = await getSettings();
    res.json({
      success: true,
      data: {
        app_version: APP_VERSION,
        line_liff_id: (settings.line_liff_id || '2011704805-ONtwaq84').trim(),
        line_channel_id: (settings.line_channel_id || process.env.LINE_CHANNEL_ID || '2011709555').trim(),
        turnstile_site_key: (process.env.CLOUDFLARE_TURNSTILE_SITE_KEY || process.env.TURNSTILE_SITE_KEY || '1x00000000000000000000AA').trim(),
        site_url: await getSetting('site_url')
      }
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
}));

// 4.65 LINE 推播額度與歷史使用紀錄查詢 (需管理員權限)
app.get(['/api/line-quota', '/api/line/quota'], requireAdmin, asyncHandler(async (req, res) => {
  const settings = await getSettings();
  const token = (settings.line_channel_access_token || '').trim();
  const officialQuota = await getLineQuotaInfo(token);

  // 統計本地 line_push_logs（當月份）
  const now = new Date();
  const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1).toISOString();

  let localStats = { thisMonthSuccess: 0, thisMonthFailed: 0 };
  let recentLogs = [];
  try {
    const stats = await db.all(`
      SELECT status, COUNT(*) as count 
      FROM line_push_logs 
      WHERE created_at >= ? 
      GROUP BY status
    `, [startOfMonth]);
    if (Array.isArray(stats)) {
      stats.forEach(s => {
        if (s.status === 'success') localStats.thisMonthSuccess = Number(s.count);
        if (s.status === 'failed') localStats.thisMonthFailed = Number(s.count);
      });
    }

    recentLogs = await db.all(`
      SELECT id, target_id, message_type, status, error_message, created_at
      FROM line_push_logs
      ORDER BY id DESC
      LIMIT 10
    `);
  } catch (e) {
    console.warn('[LINE Quota] 本地推播紀錄查詢略過:', e.message);
  }

  res.json({
    success: true,
    data: {
      official: officialQuota,
      local: localStats,
      recentLogs: Array.isArray(recentLogs) ? recentLogs : []
    }
  });
}));

// 4.7 檢查當前管理員身分狀態
app.all('/api/auth/check-admin', asyncHandler(async (req, res) => {
  const isAdmin = await checkRequestIsAdmin(req);
  res.json({ success: true, isAdmin });
}));

// 4.8 安全 Session 簽發端點 (支援 LINE ID Token 官方驗證與 Session 持久化)
app.post('/api/auth/session', async (req, res) => {
  try {
    const { idToken, accessToken, userId, displayName, pictureUrl, seatNumber, refreshOnly } = req.body || {};

    // 0. refreshOnly：僅用現有 Bearer Token 回傳目前身分與管理員狀態，
    //    供前端在頁面重整後恢復登入狀態（不重新核發新 token）。
    if (refreshOnly) {
      const session = req.user;
      if (!session || !req.sessionToken) {
        return res.status(401).json({ success: false, error: '登入狀態已失效，請重新登入' });
      }
      return res.json({
        success: true,
        data: {
          userId: session.userId,
          displayName: session.displayName,
          seatNumber: session.seatNumber ?? null,
          pictureUrl: session.pictureUrl ?? null
        },
        sessionToken: req.sessionToken,
        isAdmin: session.isAdmin
      });
    }

    let cleanUid = userId ? String(userId).trim() : '';
    let cleanName = displayName ? String(displayName).trim() : '';
    let cleanPic = pictureUrl ? String(pictureUrl).trim() : '';
    let isLineVerified = false;

    // 1. 若前端提供 LINE ID Token，透過 LINE 官方 verify 端點執行嚴格校驗
    if (idToken) {
      try {
        const settings = await getSettings();
        const liffId = (settings.line_liff_id || '2011704805-ONtwaq84').trim();
        // Extract client ID from LIFF ID: format is "{channel_id}-{liff_id}"
        // If no '-' is present, assume the whole string is the channel ID
        const clientId = liffId ? liffId.split('-')[0] : '2011704805';
        const verified = await verifyLineIdToken(idToken, clientId);
        if (verified && verified.userId) {
          cleanUid = verified.userId;
          cleanName = verified.displayName || cleanName;
          cleanPic = verified.pictureUrl || cleanPic;
          isLineVerified = true;
        }
      } catch (verifyErr) {
        console.warn('[Auth] ID Token 驗證失敗，拒絕建立受信任 Session:', verifyErr.message);
      }
    }

    // 1.5 外部瀏覽器登入時 LIFF 通常無法提供 idToken，
    //     改用 LINE 官方 /v2/profile 以 Access Token 驗證身分。
    if (!isLineVerified && accessToken) {
      try {
        const verified = await verifyLineAccessToken(accessToken);
        if (verified && verified.userId) {
          cleanUid = verified.userId;
          cleanName = verified.displayName || cleanName;
          cleanPic = verified.pictureUrl || cleanPic;
          isLineVerified = true;
        }
      } catch (profileErr) {
        console.warn('[Auth] Access Token 驗證失敗:', profileErr.message);
      }
    }

    if (!cleanUid && !cleanName) {
      return res.status(400).json({ success: false, error: '缺少用戶身分資訊' });
    }

    // 資安強化：拒絕為未通過 LINE 官方驗證的請求建立受信任 Session。
    // 僅允許「LINE ID Token 官方驗證」或「LINE Access Token(/v2/profile) 驗證」取得之身分。
    // 任何由 client 直接提供的 userId/displayName 一律不可作為身分依據。
    if (!isLineVerified) {
      return res.status(401).json({
        success: false,
        error: 'LINE 身分驗證失敗：請使用 LINE 帳號重新登入',
        code: 'LINE_VERIFY_REQUIRED'
      });
    }

    cleanUid = cleanUid || ('line_' + Date.now().toString(36));
    cleanName = cleanName || 'LINE 使用者';

    // 若資料庫已有該使用者的座號記錄，在前端未傳入新座號時自動沿用
    const existingUser = cleanUid ? await getUser(cleanUid) : null;
    const seatInput = parseSeatNumber(seatNumber);
    // 非法座號一律忽略並沿用既有值，不可讓髒值寫進 users
    const parsedSeat = seatInput.invalid
      ? (existingUser ? existingUser.seat_number : null)
      : (seatInput.seat !== null ? seatInput.seat : (existingUser ? existingUser.seat_number : null));

    // 管理員判定：僅當通過 LINE 官方驗證且 userId 在管理員名單中才算管理員，
    // 完全不信任前端可偽造的 displayName。
    const isAdmin = await checkUserIsAdmin(cleanUid, cleanName, isLineVerified);

    const sessionToken = await createSession({
      userId: cleanUid,
      displayName: cleanName,
      isAdmin,
      pictureUrl: cleanPic,
      seatNumber: parsedSeat
    });

    if (isAdmin) {
      res.setHeader('Set-Cookie', `ckhs_admin_session=${encodeURIComponent(sessionToken)}; Path=/; SameSite=Lax; HttpOnly; Max-Age=2592000`);
    } else {
      res.setHeader('Set-Cookie', 'ckhs_admin_session=; Path=/; Expires=Thu, 01 Jan 1970 00:00:00 GMT');
    }

    res.json({
      success: true,
      data: {
        userId: cleanUid,
        displayName: cleanName,
        pictureUrl: cleanPic,
        seatNumber: parsedSeat
      },
      sessionToken,
      isAdmin,
      verified: isLineVerified
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// 4.85 更新個人座號或名稱 (存入 users 資料庫，防高頻寫入)
// 資安強化：僅允許已登入使用者更新自己的資料，uid 一律取自 session，
// 不接受 client 提供的 userId 以免跨帳號覆寫。
app.post('/api/user/profile', writeMutationLimiter, requireAuth, asyncHandler(async (req, res) => {
  const { seatNumber, displayName } = req.body || {};
  const uid = req.user.userId;
  if (!uid) {
    return res.status(400).json({ success: false, error: '缺少用戶身分' });
  }
  // 資安防偽：一般使用者之顯示名稱必須嚴格綁定 LINE 官方授權身分 (req.user.displayName)，
  // 不允許使用者隨意傳入 displayName 冒用他人名稱（管理員編輯則走專用後台端點）。
  const cleanName = (req.user && req.user.displayName) || '班級成員';
  const pic = (req.user && req.user.pictureUrl) || '';

  // 與管理員編輯路徑 (updateUserProfileByAdmin) 共用同一套座號解析/驗證，
  // 避免前端 60 / 後台 99 兩套標準造成「改了卻看不到」，也避免髒值寫進 users。
  const seatInput = parseSeatNumber(seatNumber);
  if (seatInput.invalid) {
    return res.status(400).json({ success: false, error: `座號必須為 ${SEAT_MIN} 至 ${SEAT_MAX} 之間的數字` });
  }
  const parsedSeat = seatInput.seat;

  const saved = await recordUser({
    userId: uid,
    displayName: cleanName,
    pictureUrl: pic,
    seatNumber: parsedSeat
  });

  // recordUser 失敗不可仍回 success，否則前端會顯示「已設定」但資料庫沒動。
  if (saved === false) {
    return res.status(500).json({ success: false, error: '座號寫入資料庫失敗，請稍後再試' });
  }

  res.json({
    success: true,
    data: {
      userId: uid,
      displayName: cleanName,
      seatNumber: parsedSeat
    }
  });
}));

// 4.9 伺服器端主動撤銷 Session (登出)
app.post('/api/auth/logout', asyncHandler(async (req, res) => {
  if (req.sessionToken) {
    await revokeSession(req.sessionToken);
  }
  res.setHeader('Set-Cookie', 'ckhs_admin_session=; Path=/; Expires=Thu, 01 Jan 1970 00:00:00 GMT');
  res.json({ success: true, message: '已安全登出並撤銷授權' });
}));

// 5. 取得系統設定 (嚴格限制管理員存取，對機敏 Token 進行脫敏遮罩)
app.get('/api/settings', requireAdmin, asyncHandler(async (req, res) => {
  try {
    const raw = await getSettings();
    const safeData = { ...raw };
    const hasEnvToken = !!raw.line_channel_access_token;
    const hasGeminiKey = !!raw.gemini_api_key;
    safeData.credentials_env_managed = true;
    delete safeData.line_channel_access_token;
    delete safeData.line_channel_secret;
    delete safeData.line_liff_id;
    delete safeData.gemini_api_key;
    safeData.has_token = hasEnvToken;
    safeData.has_gemini_key = hasGeminiKey;
    res.json({ success: true, data: safeData });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
}));

// 6. 更新系統設定 (嚴格限制需管理員權限，防高頻寫入)
app.post('/api/settings', writeMutationLimiter, requireAdmin, asyncHandler(async (req, res) => {
  try {
    const updates = req.body || {};

    await db.transaction(async (tx) => {
      for (const [key, value] of Object.entries(updates)) {
        if (value === undefined || value === null) continue;
        // 機敏憑證一律由環境變數管理，網頁不得寫入
        if (ENV_ONLY_KEYS.has(key)) continue;
        const strVal = String(value).trim();
        await tx.run(`
          INSERT INTO settings (key, value) VALUES (?, ?)
          ON CONFLICT(key) DO UPDATE SET value = excluded.value
        `, [key, strVal]);
      }
    });

    await initScheduler();

    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
}));

// 6.5 AI 課堂事項智慧解析 (需登入、人機驗證與高耗能 AI Rate Limiter)
// 附件為 base64 JSON，body 會膨脹約 33%，故此路徑已在上方單獨放寬 body 上限（其他路由仍為全域 1mb）
// 實際檔案限制：單檔 5MB、合計 10MB、最多 3 個，於 normalizeAttachments 驗證
app.post(
  '/api/ai/parse-tasks',
  aiTaskLimiter,
  requireAuth,
  asyncHandler(async (req, res) => {
  try {
    const turnstileToken = req.body?.turnstileToken || req.body?.['cf-turnstile-response'];
    const clientIp = getClientIp(req);
    const verification = await verifyTurnstileToken(turnstileToken, clientIp);
    if (!verification.success) {
      return res.status(403).json({
        success: false,
        error: verification.error || '人機驗證未通過，請重新驗證'
      });
    }

    const rawMsg = String(req.body?.message || req.body?.text || '').trim();

    // 先驗證附件（數量 / 單檔大小 / 總大小 / 格式），錯誤訊息直接回給使用者
    let attachments = [];
    try {
      attachments = normalizeAttachments(req.body?.attachments);
    } catch (attErr) {
      return res.status(400).json({ success: false, error: attErr.message, code: 'INVALID_ATTACHMENT' });
    }

    if (!rawMsg && attachments.length === 0) {
      return res.status(400).json({ success: false, error: '請提供欲解析的通知訊息文字，或上傳課表／聯絡簿照片。' });
    }
    if (rawMsg.length > MAX_AI_INPUT_CHARS) {
      return res.status(400).json({
        success: false,
        error: `輸入文字過長，字數限制為 ${MAX_AI_INPUT_CHARS} 字以內 (目前 ${rawMsg.length} 字)`
      });
    }
    const apiKey = req.body?.apiKey || req.body?.geminiApiKey;
    const result = await parseTasksWithGemini(rawMsg, apiKey, attachments);
    res.json(result);
  } catch (err) {
    res.status(400).json({ success: false, error: err.message, code: err.message.includes('API Key') ? 'MISSING_API_KEY' : undefined });
  }
}));

// 7. 課表待辦事項持久化 (公開讀取，寫入需登入與防刷保護)
app.get('/api/duties/today', asyncHandler(async (req, res) => {
  try {
    res.set('Cache-Control', 'no-store');
    const { getScheduledDutiesForDate } = require('./seatReminders');
    const targetDate = req.query.date ? new Date(req.query.date) : new Date();
    const duties = await getScheduledDutiesForDate(targetDate);
    res.json({ success: true, data: duties });
  } catch (err) {
    console.error('[Duties API] 取得今日輪值失敗:', err);
    res.status(500).json({ success: false, error: err.message, data: [] });
  }
}));

app.get('/api/todos', asyncHandler(async (req, res) => {
  try {
    const data = await getAllTodos();
    res.json({ success: true, data });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
}));

app.post('/api/todos', writeMutationLimiter, requireAuth, asyncHandler(async (req, res) => {
  try {
    const payload = req.body;
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      return res.status(400).json({ success: false, error: '待辦事項資料格式錯誤' });
    }

    // 安全防護：避免客戶端尚未同步即上傳空物件沖掉全班歷史資料
    const incomingKeys = Object.keys(payload);
    const existing = await getAllTodos();
    const existingKeys = Object.keys(existing || {});
    const isAdmin = await checkRequestIsAdmin(req);
    if (incomingKeys.length === 0 && existingKeys.length > 0 && (!req.query.forceClear || !isAdmin)) {
      console.warn('[Todos] 收到空資料請求，已啟動安全防護略過清空覆蓋');
      return res.json({ success: true, warning: '已啟動安全防護，保留現存事項' });
    }

    // 建立既有事項作者的快取索引（指紋：createdAt + text + category），防止既有作者被惡意竄改
    const existingAuthorMap = new Map();
    for (const [k, arr] of Object.entries(existing || {})) {
      if (!Array.isArray(arr)) continue;
      for (const item of arr) {
        if (!item || typeof item !== 'object') continue;
        const fp = `${item.createdAt || ''}|${item.text || ''}|${item.category || ''}`;
        if (!existingAuthorMap.has(fp)) {
          existingAuthorMap.set(fp, item.author || null);
        }
      }
    }

    // 當前經 LINE 官方驗證登入者的真實作者資訊（一律自 session 與 users 資料庫取得，嚴禁 client 偽造）
    const currentUid = req.user.userId;
    const userRow = currentUid ? await getUser(currentUid) : null;
    const authenticatedAuthor = {
      userId: currentUid,
      name: (userRow && userRow.display_name) || req.user.displayName || '班級成員',
      pictureUrl: (userRow && userRow.picture_url) || req.user.pictureUrl || '',
      seatNumber: (userRow && userRow.seat_number !== null) ? userRow.seat_number : (req.user.seatNumber ?? null)
    };

    // 清理非陣列的髒 key，並對所有事項強制進行「作者真實性防偽校驗」
    const sanitized = {};
    for (const [k, v] of Object.entries(payload)) {
      if (!Array.isArray(v)) continue;
      sanitized[k] = v.map(item => {
        if (!item || typeof item !== 'object') return item;
        const fp = `${item.createdAt || ''}|${item.text || ''}|${item.category || ''}`;

        let finalAuthor;
        if (existingAuthorMap.has(fp) && existingAuthorMap.get(fp)) {
          // 既有已存在的事項：非管理員嚴禁修改原作者身分，強制鎖定原始作者
          finalAuthor = isAdmin ? (item.author || existingAuthorMap.get(fp)) : existingAuthorMap.get(fp);
        } else {
          // 新增的事項：無論客戶端送上來什麼 author，伺服器一律強制簽署為當前登入者
          finalAuthor = authenticatedAuthor;
        }

        return {
          ...item,
          author: finalAuthor
        };
      });
    }

    const str = JSON.stringify(sanitized);
    if (str.length > 500000) {
      return res.status(400).json({ success: false, error: '資料大小超出上限' });
    }
    await db.run(`
      INSERT INTO todos (key, data, updated_at) VALUES ('all', ?, CURRENT_TIMESTAMP)
      ON CONFLICT(key) DO UPDATE SET data = excluded.data, updated_at = CURRENT_TIMESTAMP
    `, [str]);

    // 同步記錄貢獻分數：掃描所有帶 author.userId 的事項補登（task_key 去重，重複上傳不會重複計分）
    try {
      const allItems = [];
      for (const arr of Object.values(sanitized)) {
        if (Array.isArray(arr)) allItems.push(...arr);
      }
      const result = await recordContributions(allItems);
      if (result.inserted > 0) {
        console.log(`[Contributions] 網站儲存事項：新增 ${result.inserted} 筆貢獻紀錄`);
      }
    } catch (err) {
      console.warn('[Contributions] 網站儲存事項記分失敗:', err.message);
    }

    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
}));

// 8. 預覽明日課表推播內容 (需管理員權限)
app.get(['/api/preview-tomorrow', '/api/reminder/preview'], requireAdmin, asyncHandler(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  try {
    const data = await getTomorrowScheduleData();
    res.json({
      success: true,
      targetDate: data.targetDateStr,
      dayName: data.dayName,
      weekNum: data.weekNum,
      displayDateTitle: data.displayDateTitle,
      weather: data.weather || null,
      previewText: data.textMessage.text,
      flexMessage: data.flexMessage,
      classes: data.classes,
      importantTasks: data.importantTasks,
      isHoliday: data.isHoliday || false,
      holidayName: data.holidayName || null,
      exam: data.exam || null,
      examCountdown: data.examCountdown || null
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
}));

// 9. 手動發送測試訊息到 LINE (需管理員權限，防洗版與限額保護)
app.post(['/api/send-test', '/api/reminder/send'], pushMessageLimiter, requireAdmin, asyncHandler(async (req, res) => {
  try {
    // 手動測試發送一律強制發送 (forceSend: true)，不被週末略過限制攔截
    const result = await sendTomorrowReminder(new Date(), { forceSend: true });
    console.log('[Send-Test] 測試發送成功:', result);
    res.json({ success: true, message: '明日課表與提醒已成功推播至 LINE 群組！', result });
  } catch (err) {
    console.error('[Send-Test] 測試發送失敗:', err.message);
    res.status(400).json({ success: false, error: err.message });
  }
}));

// 9.1 客製化座號提醒系統 API (需管理員權限)
app.get('/api/seat-reminders', requireAdmin, asyncHandler(async (req, res) => {
  const items = await getAllSeatReminders();
  res.json({ success: true, data: items });
}));

app.post('/api/seat-reminders', writeMutationLimiter, requireAdmin, asyncHandler(async (req, res) => {
  const item = await createSeatReminder(req.body);
  await initSeatRemindersScheduler();
  res.json({ success: true, data: item, message: '客製化座號提醒已成功建立！' });
}));

app.put('/api/seat-reminders/:id', writeMutationLimiter, requireAdmin, asyncHandler(async (req, res) => {
  const item = await updateSeatReminder(req.params.id, req.body);
  await initSeatRemindersScheduler();
  res.json({ success: true, data: item, message: '客製化座號提醒已更新！' });
}));

app.delete('/api/seat-reminders/:id', writeMutationLimiter, requireAdmin, asyncHandler(async (req, res) => {
  await deleteSeatReminder(req.params.id);
  await initSeatRemindersScheduler();
  res.json({ success: true, message: '座號提醒已刪除' });
}));

app.post('/api/seat-reminders/:id/reset', writeMutationLimiter, requireAdmin, asyncHandler(async (req, res) => {
  const item = await resetSeatReminderState(req.params.id);
  res.json({ success: true, data: item, message: '已重設該提醒之進度紀錄' });
}));

app.post('/api/seat-reminders/:id/next-seat', writeMutationLimiter, requireAdmin, asyncHandler(async (req, res) => {
  const nextSeat = req.body && req.body.nextSeat;
  if (nextSeat === undefined || nextSeat === null || String(nextSeat).trim() === '') {
    return res.status(400).json({ success: false, error: '請提供要設定的起始座號' });
  }
  const item = await setSeatReminderNextSeat(req.params.id, nextSeat);
  res.json({ success: true, data: item, message: `已將「${item.title}」下次起始座號設定為 ${nextSeat} 號！` });
}));

app.post('/api/seat-reminders/:id/trigger', pushMessageLimiter, requireAdmin, asyncHandler(async (req, res) => {
  const sendLine = req.body && (req.body.sendLine === true || req.body.sendLine === 'true');
  const manualSeats = req.body && req.body.manualSeats ? req.body.manualSeats : null;
  const result = await executeSeatReminder(req.params.id, { sendLine, manualSeats, dryRun: false });
  res.json({
    success: true,
    data: result,
    message: sendLine ? `已排定號碼（${result.assignedList.map(a => a.label).join('、')}）並成功推播至 LINE 群組！` : `已排定號碼：${result.assignedList.map(a => a.label).join('、')}`
  });
}));

// 9.2 Gemini 智慧排人設定 API (AI 解析排程邏輯並預覽或直接套用)
app.post('/api/seat-reminders/ai-plan', writeMutationLimiter, requireAdmin, asyncHandler(async (req, res) => {
  const instruction = req.body && req.body.instruction;
  if (!instruction || !String(instruction).trim()) {
    return res.status(400).json({ success: false, error: '請提供排人邏輯（例如：幫我排平日值日生每天2人，從5號開始輪，排除3號和18號，早上 07:30 提醒）' });
  }

  const plannedSetting = await parseSeatReminderLogicWithGemini(instruction);
  res.json({
    success: true,
    data: plannedSetting,
    message: 'Gemini 已成功分析排人邏輯！'
  });
}));

app.post('/api/seat-reminders/ai-apply', writeMutationLimiter, requireAdmin, asyncHandler(async (req, res) => {
  const instruction = req.body && req.body.instruction;
  if (!instruction || !String(instruction).trim()) {
    return res.status(400).json({ success: false, error: '請提供排人邏輯（例如：幫我排平日值日生每天2人，從5號開始輪，排除3號和18號，早上 07:30 提醒）' });
  }

  const agentResult = await runSeatRemindersAgent(instruction);
  await initSeatRemindersScheduler();

  const allReminders = await getAllSeatReminders();

  res.json({
    success: true,
    message: agentResult.summary || 'Gemini 已成功完成座號排程操作',
    actionLogs: agentResult.actionLogs || [],
    reminders: allReminders
  });
}));

// 9.3 副機器人 (Secondary Bot) 自動化聯動 API (管理員專用)
app.get('/api/secondary-bot/status', requireAdmin, asyncHandler(async (req, res) => {
  res.set('Cache-Control', 'no-store, no-cache, must-revalidate, private');
  const status = await checkSecondaryBotStatus();
  res.json({ success: true, data: status });
}));

app.get('/api/secondary-bot/login-qr', requireAdmin, asyncHandler(async (req, res) => {
  res.set('Cache-Control', 'no-store, no-cache, must-revalidate, private');
  const force = req.query.force === '1' || req.query.force === 'true';
  const data = await startSecondaryBotQrLogin(force);
  res.json({ success: true, data });
}));

app.get('/api/secondary-bot/poll-status', requireAdmin, asyncHandler(async (req, res) => {
  res.set('Cache-Control', 'no-store, no-cache, must-revalidate, private');
  const data = await getSecondaryBotQrStatus();
  res.json({ success: true, data });
}));

app.get('/api/secondary-bot/groups', requireAdmin, asyncHandler(async (req, res) => {
  const groups = await getSecondaryBotJoinedGroups();
  res.json({ success: true, data: groups });
}));

app.post('/api/secondary-bot/logout', requireAdmin, asyncHandler(async (req, res) => {
  const result = await logoutSecondaryBot();
  res.json({ success: true, data: result, message: '副機器人已成功登出並清除 Token' });
}));

app.post('/api/secondary-bot/trigger', requireAdmin, asyncHandler(async (req, res) => {
  try {
    const target = req.body && req.body.target;
    console.log('[SecondaryBot Trigger] 收到測試發送請求，指定目標:', target);
    const result = await triggerScheduleViaSecondaryBot({ target, force: true });
    if (result.skipped) {
      return res.status(400).json({
        success: false,
        error: `發送略過：副帳號自動推播未啟用 (原因: ${result.reason})`
      });
    }
    res.json({
      success: true,
      data: result,
      message: `已由副帳號成功向「${result.target || target}」發送查詢指令，主機器人已回傳課表！`
    });
  } catch (err) {
    console.error('[SecondaryBot Trigger] 失敗錯誤:', err);
    res.status(500).json({
      success: false,
      error: `副帳號發送失敗：${err.message || String(err)}`
    });
  }
}));

app.post('/api/secondary-bot/send', writeMutationLimiter, requireAdmin, asyncHandler(async (req, res) => {
  try {
    let target = req.body && req.body.target;
    let message = (req.body && req.body.message) || '';
    const mentionType = req.body && (req.body.mentionType || req.body.mention);
    const mentionMid = req.body && req.body.mentionMid;
    const mentionName = req.body && (req.body.mentionName || '同學');
    const unsendAfterMs = req.body && req.body.unsendAfterMs ? parseInt(req.body.unsendAfterMs, 10) : 0;

    if (!target) {
      const { resolveSecondaryBotTarget } = require('./secondaryBot');
      target = await resolveSecondaryBotTarget();
    }
    if (!target) {
      return res.status(400).json({ success: false, error: '請先於設定中選擇「推播目標群組」' });
    }

    let mentions = [];
    if (Array.isArray(req.body && req.body.mentions) && req.body.mentions.length > 0) {
      mentions = req.body.mentions;
    } else if (mentionType === 'all') {
      // 標記全體 @All
      if (!message.includes('@All')) {
        message = `@All ${message}`.trim();
      }
      const idx = message.indexOf('@All');
      mentions.push({
        start: idx,
        end: idx + 4,
        all: true
      });
    } else if ((mentionMid && String(mentionMid).toLowerCase().startsWith('u')) || mentionName) {
      // 標記指定特定成員 (LINE 協定 MID 需為小寫，並傳入名稱以利智慧比對真實 MID)
      const targetDisplayName = mentionName || '成員';
      const tag = `@${targetDisplayName}`;
      if (!message.includes(tag)) {
        message = `${tag} ${message}`.trim();
      }
      const idx = message.indexOf(tag);
      mentions.push({
        start: idx,
        end: idx + tag.length,
        mid: mentionMid ? String(mentionMid).trim().toLowerCase() : undefined,
        name: targetDisplayName
      });
    }

    if (!message) {
      message = '【副帳號測試發送】這是一則由副帳號發送的測試訊息。';
    }

    const result = await sendViaSecondaryBot(target, message, {
      mentions: mentions.length > 0 ? mentions : undefined,
      mentionName,
      unsendAfterMs: unsendAfterMs > 0 ? unsendAfterMs : undefined
    });

    res.json({
      success: true,
      data: result,
      message: `副機器人已成功發送訊息至「${target}」！${unsendAfterMs > 0 ? ` (${unsendAfterMs / 1000} 秒後自動收回)` : ''}`
    });
  } catch (err) {
    console.error('[SecondaryBot Send] 發送失敗:', err);
    res.status(500).json({
      success: false,
      error: err.message || '副帳號發送失敗'
    });
  }
}));

app.post('/api/secondary-bot/unsend', requireAdmin, asyncHandler(async (req, res) => {
  const { messageId } = req.body || {};
  if (!messageId) {
    return res.status(400).json({ success: false, error: '請提供要收回的 messageId' });
  }
  const ok = await unsendSecondaryBotMessage(messageId);
  res.json({ success: ok, message: ok ? '訊息已收回' : '訊息收回失敗' });
}));

// 輔助函式：記錄或更新已加入的 LINE 群組資訊
async function recordLineGroup(token, groupId) {
  if (!groupId) return;
  let groupName = null;
  let pictureUrl = null;
  if (token) {
    try {
      const summary = await getGroupSummary(token, groupId);
      if (summary) {
        groupName = summary.groupName || null;
        pictureUrl = summary.pictureUrl || null;
      }
    } catch (e) {}
  }

  try {
    await db.run(`
      INSERT INTO line_groups (group_id, group_name, picture_url, updated_at)
      VALUES (?, ?, ?, CURRENT_TIMESTAMP)
      ON CONFLICT(group_id) DO UPDATE SET
        group_name = COALESCE(excluded.group_name, line_groups.group_name),
        picture_url = COALESCE(excluded.picture_url, line_groups.picture_url),
        updated_at = CURRENT_TIMESTAMP
    `, [groupId, groupName, pictureUrl]);
  } catch (err) {
    console.warn('[LINE Groups DB] 記錄群組失敗:', err.message);
  }
}

// 9.5 取得已綁定/已偵測到的所有 LINE 群組列表 (需管理員權限)
app.get('/api/groups', requireAdmin, asyncHandler(async (req, res) => {
  try {
    const settings = await getSettings();
    const token = (settings.line_channel_access_token || '').trim();
    const currentGroupId = (settings.line_group_id || '').trim();

    if (currentGroupId) {
      await recordLineGroup(token, currentGroupId);
    }
    if (settings.last_detected_group_id) {
      await recordLineGroup(token, settings.last_detected_group_id);
    }

    const groups = await db.all('SELECT * FROM line_groups ORDER BY updated_at DESC');

    for (const g of groups) {
      if (!g.group_name && token) {
        const summary = await getGroupSummary(token, g.group_id);
        if (summary && summary.groupName) {
          g.group_name = summary.groupName;
          g.picture_url = summary.pictureUrl || null;
          await db.run('UPDATE line_groups SET group_name = ?, picture_url = ? WHERE group_id = ?',
            [g.group_name, g.picture_url, g.group_id]);
        }
      }
    }

    res.json({
      success: true,
      current_group_id: currentGroupId,
      data: groups
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
}));

// 9.6 選擇推播目標群組 (需管理員權限，防高頻寫入)
app.post('/api/groups/select', writeMutationLimiter, requireAdmin, asyncHandler(async (req, res) => {
  try {
    const { groupId } = req.body || {};
    if (!groupId) {
      return res.status(400).json({ success: false, error: '未提供 groupId' });
    }

    await db.run(`
      INSERT INTO settings (key, value) VALUES ('line_group_id', ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value
    `, [groupId]);

    res.json({ success: true, line_group_id: groupId });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
}));

// --- AI 課堂事項群組自動偵測與防呆確認機制 ---
const pendingAiTasks = new Map();
const groupAiCooldowns = new Map();

// 定期清理超過 10 分鐘未確認之暫存任務
setInterval(() => {
  const now = Date.now();
  for (const [id, item] of pendingAiTasks.entries()) {
    if (now - item.createdAt > 600000) {
      pendingAiTasks.delete(id);
    }
  }
}, 60000);

async function appendTasksToTodos(tasks, authorInfo) {
  const currentTodos = (await getAllTodos()) || {};
  const committedTaskItems = [];
  for (const t of tasks) {
    const weekNum = t.week_num || 1;
    const dayOfWeek = t.day_of_week || 1;
    const periodNum = t.period_num || 1;
    
    // 首頁 slotKey 規範: ${periodNum}-${dayOfWeek} (節次-星期)
    const standardKey = `w${weekNum}_${periodNum}-${dayOfWeek}`;

    if (!currentTodos[standardKey]) {
      currentTodos[standardKey] = [];
    }
    const cat = t.category || 'other';
    const prefixes = {
      exam: '[考試] ',
      homework: '[作業] ',
      bring: '[帶東西] ',
      other: '[事項] '
    };
    const prefix = prefixes[cat] || '';
    const cleanContent = String(t.content || '').trim();
    const cleanSubject = String(t.subject || '').trim();
    let textToStore = cleanContent;
    if (cleanSubject && !cleanContent.includes(cleanSubject)) {
      textToStore = `${cleanSubject}：${cleanContent}`;
    }

    const taskItem = {
      text: prefix + textToStore,
      category: cat,
      done: false,
      author: {
        name: authorInfo?.name || '班級成員',
        displayName: authorInfo?.displayName || authorInfo?.name || '班級成員',
        pictureUrl: authorInfo?.pictureUrl || '',
        userId: authorInfo?.userId || '',
        seatNumber: authorInfo?.seatNumber || null
      },
      createdAt: new Date().toISOString()
    };
    currentTodos[standardKey].push(taskItem);
    committedTaskItems.push(taskItem);

    // 同步相容舊格式 key (防止不同版本讀取時漏失)
    const legacyKey = `w${weekNum}_${dayOfWeek}-${periodNum}`;
    if (legacyKey !== standardKey) {
      if (!currentTodos[legacyKey]) currentTodos[legacyKey] = [];
      currentTodos[legacyKey].push(taskItem);
    }
  }

  // 登錄貢獻分數 (同一批會依 task_key 去重，legacy 關鍵字副本不會重複計分)
  if (committedTaskItems.length > 0) {
    recordContributions(committedTaskItems).catch(err => {
      console.warn('[Contributions] 登錄分數失敗:', err.message);
    });
  }

  const sanitized = {};
  for (const [k, v] of Object.entries(currentTodos)) {
    if (Array.isArray(v)) sanitized[k] = v;
  }
  const str = JSON.stringify(sanitized);
  await db.run(`
    INSERT INTO todos (key, data, updated_at) VALUES ('all', ?, CURRENT_TIMESTAMP)
    ON CONFLICT(key) DO UPDATE SET data = excluded.data, updated_at = CURRENT_TIMESTAMP
  `, [str]);

  // 同步將登記人的帳號、名稱與號碼存入 users 資料庫
  if (authorInfo && authorInfo.userId) {
    await recordUser({
      userId: authorInfo.userId,
      displayName: authorInfo.displayName || authorInfo.name,
      pictureUrl: authorInfo.pictureUrl,
      seatNumber: authorInfo.seatNumber
    });
  }
}

/**
 * 依據 AI 解析結果刪除課表事項（支援 ID 精確比對與 criteria 條件比對）
 */
async function deleteTasksFromTodos(parsedResult, currentTodos) {
  const matchedIds = Array.isArray(parsedResult.matched_ids) ? parsedResult.matched_ids : [];
  const criteria = parsedResult.delete_criteria || {};
  const targets = new Set();
  const targetTexts = new Set();
  const DAY_NAMES = ['', '星期一', '星期二', '星期三', '星期四', '星期五'];

  // 1. 優先以 ID 精確匹配
  for (const id of matchedIds) {
    if (!id || typeof id !== 'string') continue;
    const lastUnderscore = id.lastIndexOf('_');
    if (lastUnderscore === -1) continue;
    const key = id.substring(0, lastUnderscore);
    const idx = parseInt(id.substring(lastUnderscore + 1), 10);
    if (currentTodos[key] && currentTodos[key][idx]) {
      const item = currentTodos[key][idx];
      targets.add(item);
      if (item.text) targetTexts.add(item.text);
    }
  }

  // 2. 若 ID 未命中，以 criteria 進行比對（必須具備具體條件，避免條件過寬造成意外刪除）
  const hasSpecificFilter = Boolean(
    (criteria.week_num && (criteria.day_of_week || criteria.period)) ||
    criteria.subject ||
    (Array.isArray(criteria.keywords) && criteria.keywords.length > 0)
  );

  if (targets.size === 0 && criteria && hasSpecificFilter) {
    const { week_num, day_of_week, period, subject, category, keywords } = criteria;
    const kwList = Array.isArray(keywords) ? keywords.filter(k => typeof k === 'string' && k.trim().length > 0) : [];

    for (const [key, items] of Object.entries(currentTodos)) {
      if (!Array.isArray(items) || items.length === 0) continue;
      const match = key.match(/^w(\d+)_(\d+)-(\d+)$/);
      if (!match) continue;
      const kWeek = parseInt(match[1], 10);
      const kP1 = parseInt(match[2], 10);
      const kP2 = parseInt(match[3], 10);

      // 週次比對
      if (week_num && kWeek !== parseInt(week_num, 10)) continue;

      // 節次與星期比對 (相容 standardKey: period-day 與 legacyKey: day-period)
      const targetP = period ? parseInt(period, 10) : null;
      const targetD = day_of_week ? parseInt(day_of_week, 10) : null;

      let slotMatches = true;
      if (targetP && targetD) {
        slotMatches = (kP1 === targetP && kP2 === targetD) || (kP1 === targetD && kP2 === targetP);
      } else if (targetP) {
        slotMatches = (kP1 === targetP || kP2 === targetP);
      } else if (targetD) {
        slotMatches = (kP1 === targetD || kP2 === targetD);
      }
      if (!slotMatches) continue;

      for (const it of items) {
        const text = it.text || '';
        let matchScore = 0;

        if (kwList.length > 0) {
          const matchedKw = kwList.some(kw => text.includes(kw));
          if (matchedKw) matchScore += 2;
        }

        if (subject && (text.includes(subject) || (it.subject && it.subject.includes(subject)))) {
          matchScore += 2;
        }

        if (category && category !== 'all') {
          if (it.category === category) {
            matchScore += 1;
          } else {
            const catMap = { exam: '考', homework: '作', bring: '帶' };
            if (catMap[category] && text.includes(catMap[category])) {
              matchScore += 1;
            }
          }
        }

        if (targetP && targetD && kwList.length === 0 && !subject) {
          matchScore += 1;
        }

        if (matchScore > 0) {
          targets.add(it);
          if (it.text) targetTexts.add(it.text);
        }
      }
    }
  }

  // 防護注入破壞：單次刪除限制最多 5 筆，若條件過於寬鬆或企圖批量清空則拒絕
  if (targets.size > 5) {
    console.warn(`[Security] 刪除比對命中過多事項 (${targets.size} 筆)，觸發防注入保護，拒絕執行批量刪除`);
    return { deletedCount: 0, deletedItems: [], error: '刪除條件過於寬鬆或涉及過多事項，已觸發防護攔截。' };
  }

  if (targets.size === 0) {
    return { deletedCount: 0, deletedItems: [] };
  }

  // 3. 執行刪除：自所有 key (包含 standard 與 legacy) 移除 targets 中的項目
  const deletedItemsList = [];

  for (const [key, items] of Object.entries(currentTodos)) {
    if (!Array.isArray(items)) continue;
    const remaining = [];
    for (const it of items) {
      if (targets.has(it) || targetTexts.has(it.text)) {
        if (!deletedItemsList.some(d => d.text === it.text)) {
          const m = key.match(/^w(\d+)_(\d+)-(\d+)$/);
          let dayName = '';
          let periodName = '';
          let slotSubject = '';
          if (m) {
            const p = parseInt(m[2], 10);
            const d = parseInt(m[3], 10);
            dayName = DAY_NAMES[d] || `星期${d}`;
            periodName = p === 9 ? '其他事項' : `第${p}節`;
            slotSubject = SCHEDULE_MATRIX[d]?.[p] || '';
          }
          deletedItemsList.push({
            ...it,
            day_name: dayName,
            period_name: periodName,
            subject: slotSubject || it.subject || ''
          });
        }
      } else {
        remaining.push(it);
      }
    }
    if (remaining.length > 0) {
      currentTodos[key] = remaining;
    } else {
      delete currentTodos[key];
    }
  }

  // 4. 收回貢獻分數
  try {
    await revokeContributions(Array.from(targets));
  } catch (err) {
    console.warn('[Contributions] 刪除事項收回分數失敗:', err.message);
  }

  // 5. 寫入資料庫
  const sanitized = {};
  for (const [k, v] of Object.entries(currentTodos)) {
    if (Array.isArray(v) && v.length > 0) sanitized[k] = v;
  }
  const str = JSON.stringify(sanitized);
  await db.run(`
    INSERT INTO todos (key, data, updated_at) VALUES ('all', ?, CURRENT_TIMESTAMP)
    ON CONFLICT(key) DO UPDATE SET data = excluded.data, updated_at = CURRENT_TIMESTAMP
  `, [str]);

  return {
    deletedCount: deletedItemsList.length,
    deletedItems: deletedItemsList
  };
}

// 9.5 取得待確認 AI 任務資料 (網頁核對頁面使用，防暴力枚舉)
app.get('/api/pending-task/:id', pendingTaskLimiter, asyncHandler(async (req, res) => {
  const taskId = req.params.id;
  const taskEntry = pendingAiTasks.get(taskId);
  if (!taskEntry) {
    return res.status(404).json({ success: false, error: '此事項已過期或已處理完畢' });
  }
  res.json({
    success: true,
    data: {
      id: taskId,
      tasks: taskEntry.tasks,
      rawText: taskEntry.rawText,
      createdAt: taskEntry.createdAt
    }
  });
}));

// 9.6 網頁確認加入課表 (憑有效 taskId 一次性 Token 授權核准寫入，防重放與限流)
app.post('/api/confirm-pending-task', pendingTaskLimiter, asyncHandler(async (req, res) => {
  const { taskId, authorName, author, authorInfo, selectedTasks } = req.body || {};
  if (!taskId) {
    return res.status(400).json({ success: false, error: '缺少 taskId 參數' });
  }

  const taskEntry = pendingAiTasks.get(taskId);
  if (!taskEntry) {
    return res.status(404).json({ success: false, error: '此事項已過期或已由其他成員處理完畢' });
  }

  // 確定要寫入的項目 (採納經使用者在核對網頁上編輯/勾選的 tasks)
  const tasksToCommit = Array.isArray(selectedTasks) && selectedTasks.length > 0 
    ? selectedTasks 
    : taskEntry.tasks;

  // 身分判定：若請求帶有已驗證 session，則強制以 session 身分為準，
  // 忽略 client 於 body 提供的 authorName/author/authorInfo，杜絕冒名寫入。
  const user = req.user || null;
  let finalName, finalPic, finalUid, finalSeat;
  if (user && user.userId) {
    finalName = String(user.displayName || user.name || '同學').slice(0, 30).trim();
    finalPic = user.pictureUrl || '';
    finalUid = user.userId;
    finalSeat = (user.seatNumber !== undefined && user.seatNumber !== null)
      ? parseInt(user.seatNumber, 10)
      : null;
  } else {
    const authData = author || authorInfo || {};
    finalName = String(authData.name || authData.displayName || authorName || '同學').slice(0, 30).trim();
    finalPic = authData.pictureUrl || '';
    finalUid = authData.userId || '';
    finalSeat = (authData.seatNumber !== undefined && authData.seatNumber !== null && authData.seatNumber !== '' && !isNaN(parseInt(authData.seatNumber, 10)))
      ? parseInt(authData.seatNumber, 10)
      : null;
  }

  // 確保帳號、名稱、號碼同步存入 users 資料庫
  if (finalUid) {
    await recordUser({
      userId: finalUid,
      displayName: finalName,
      pictureUrl: finalPic,
      seatNumber: finalSeat
    });
  }

  await appendTasksToTodos(tasksToCommit, {
    name: finalName,
    displayName: finalName,
    pictureUrl: finalPic,
    userId: finalUid,
    seatNumber: finalSeat
  });

  // 成功寫入後自記憶體移除，防止重複點擊
  pendingAiTasks.delete(taskId);

  res.json({
    success: true,
    message: '已成功將事項加入課表',
    count: tasksToCommit.length,
    author: finalName,
    seatNumber: finalSeat
  });
}));

// 9.7 網頁取消待確認任務 (防重放與限流)
app.post('/api/cancel-pending-task', pendingTaskLimiter, asyncHandler(async (req, res) => {
  const { taskId } = req.body || {};
  if (taskId && pendingAiTasks.has(taskId)) {
    pendingAiTasks.delete(taskId);
  }
  res.json({ success: true, message: '已取消' });
}));

// 網頁路由支援 /confirm-task 與 /confirm-task.html
app.get('/confirm-task', (req, res) => {
  res.sendFile(path.join(__dirname, '../public/confirm-task.html'));
});

const processedWebhookTokens = new Set();

async function buildDutiesContextForAi(daysAhead = 7) {
  try {
    const { getScheduledDutiesForDate } = require('./seatReminders');
    const dayNames = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'];
    const lines = [];
    const now = new Date();
    for (let i = 0; i <= daysAhead; i++) {
      const d = new Date(now.getTime() + i * 86400000);
      const dateKey = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Taipei' }).format(d);
      const weekdayStr = new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Taipei', weekday: 'short' }).format(d);
      const weekdayMap = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
      const dayName = dayNames[weekdayMap[weekdayStr] ?? d.getDay()];
      const duties = await getScheduledDutiesForDate(d);
      if (Array.isArray(duties) && duties.length > 0) {
        lines.push(`- ${dateKey} (${dayName}): ${duties.map(x => x.summaryText).join(' ｜ ')}`);
      }
    }
    return lines.join('\n');
  } catch (e) {
    console.warn('[AI DutiesContext] 讀取輪值排程失敗:', e.message);
    return '';
  }
}

// 10. LINE Webhook (防惡意洪水攻擊限流，支援群組查詢指令與 AI 偵測)
app.post('/api/webhook', webhookLimiter, asyncHandler(async (req, res) => {
  const settings = await getSettings();
  const channelSecret = (settings.line_channel_secret || '').trim();
  const signature = req.headers['x-line-signature'];

  // 強制驗證 Webhook 簽章防偽造：未設定 Channel Secret 或簽章不符一律拒絕
  if (!channelSecret) {
    console.warn('[LINE Webhook] 未設定 LINE_CHANNEL_SECRET，Webhook 已停用');
    return res.status(503).json({ success: false, error: 'Channel secret not configured' });
  }
  if (!signature || !validateSignature(req.rawBody, channelSecret, signature)) {
    console.warn('[LINE Webhook] 收到未經授權的 Webhook 請求 (簽章驗證失敗)');
    return res.status(401).json({ success: false, error: 'Invalid signature' });
  }

  // 立即回傳 200 給 LINE，避免逾時重發
  res.status(200).json({ success: true });

  try {
    const events = req.body.events || [];
    const token = (settings.line_channel_access_token || '').trim();
    const upsertSetting = (key, value) => db.run(`
      INSERT INTO settings (key, value) VALUES (?, ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value
    `, [key, value]);

    for (const evt of events) {
      if (evt.replyToken) {
        if (processedWebhookTokens.has(evt.replyToken)) {
          console.warn(`[LINE Webhook] 略過重複之 replyToken 事件: ${evt.replyToken}`);
          continue;
        }
        processedWebhookTokens.add(evt.replyToken);
        if (processedWebhookTokens.size > 500) {
          const first = processedWebhookTokens.values().next().value;
          processedWebhookTokens.delete(first);
        }
      }
      const source = evt.source || {};
      const groupId = source.groupId || source.roomId;

      if (groupId) {
        console.log(`[LINE Webhook] 偵測到群組 ID: ${groupId}`);
        await upsertSetting('last_detected_group_id', groupId);
        recordLineGroup(token, groupId).catch(() => {});
      }

      const siteUrl = (await getSetting('site_url')) || process.env.SITE_URL || 'https://smartreminder-cwaw.onrender.com';

      // 1. 機器人進群歡迎卡片 (僅記錄群組資訊，不自動覆蓋推播目標)
      if (evt.type === 'join' && groupId && evt.replyToken && token) {
        try {
          await recordLineGroup(token, groupId).catch(() => {});
          const welcomeCard = createGroupWelcomeCard(groupId, settings.remind_time, siteUrl);
          await sendLineReplyMessage(token, evt.replyToken, welcomeCard);
        } catch (err) {
          console.error('[LINE Webhook] join 事件處理失敗:', err.message);
        }
      }

      // 2. 處理文字與群組指令 (已改為定時由副機器人觸發，不再被動監聽 14:00 後群組訊息)
      if (evt.type === 'message' && evt.replyToken && token) {
        // 若不是文字訊息（如貼圖、圖片等），至此結束
        if (!evt.message || evt.message.type !== 'text') {
          continue;
        }

        const text = evt.message.text.trim();

        // 嚴格規範：所有查詢指令必須以 / 或 ／ 開頭，避免群組日常對話誤觸
        const isSlashCmd = text.startsWith('/') || text.startsWith('／');

        if (isSlashCmd) {
          const cleanCmd = text.replace(/^[/／]/, '').trim();
          const cleanCmdLower = cleanCmd.toLowerCase();

          if (cleanCmd === '課表' || cleanCmd === '明日課表' || cleanCmd === '明天課表') {
            try {
              const data = await getTomorrowScheduleData();
              await sendLineReplyMessage(token, evt.replyToken, data.flexMessage);

              // 記錄免額度回覆並更新當日發送標記
              const twNow = new Date(new Date().toLocaleString('en-US', { timeZone: 'Asia/Taipei' }));
              const twYear = twNow.getFullYear();
              const twMonth = String(twNow.getMonth() + 1).padStart(2, '0');
              const twDate = String(twNow.getDate()).padStart(2, '0');
              const todayKey = `${twYear}-${twMonth}-${twDate}`;
              await upsertSetting('last_daily_schedule_date', todayKey);
              settings.last_daily_schedule_date = todayKey;
              await recordPushLog({ targetId: groupId, messageType: 'secondary_bot_reply', status: 'success' });
            } catch (err) {
              console.error('[LINE Webhook] 課表查詢卡片回覆失敗:', err.message);
            }
          } else if (cleanCmdLower === '群組id' || cleanCmdLower === 'groupid') {
            // 純查詢群組 ID，不允許未經授權變更推播目標
            try {
              if (groupId) {
                const infoCard = createGroupInfoCard(groupId, groupId === settings.line_group_id, siteUrl);
                await sendLineReplyMessage(token, evt.replyToken, infoCard);
              } else {
                const personalCard = createUserProfileCard(source.userId, siteUrl);
                await sendLineReplyMessage(token, evt.replyToken, personalCard);
              }
            } catch (err) {
              console.error('[LINE Webhook] 群組資訊查詢失敗:', err.message);
            }
          } else if (cleanCmd === '綁定' || cleanCmd === '綁定群組' || cleanCmdLower === 'bind') {
            // 嚴格防護：只有系統管理員可以修改推播目標群組
            try {
              if (!groupId) {
                await sendLineReplyMessage(token, evt.replyToken, {
                  type: 'text',
                  text: 'ℹ️ 綁定指令僅限於 LINE 群組中使用。'
                });
              } else {
                const isAdmin = await checkUserIsAdmin(source.userId, '', true);
                if (!isAdmin) {
                  await sendLineReplyMessage(token, evt.replyToken, {
                    type: 'text',
                    text: '權限不足：推播群組設定僅限「系統管理員」操作。\n若需指定此群組為每日提醒推播目標，請由管理員登入網站後台設定。'
                  });
                } else {
                  await upsertSetting('line_group_id', groupId);
                  settings.line_group_id = groupId;
                  const bindCard = createGroupBindCard(groupId, siteUrl);
                  await sendLineReplyMessage(token, evt.replyToken, bindCard);
                  console.log(`[LINE Webhook] 管理員 (${source.userId}) 成功將推播群組設定為: ${groupId}`);
                }
              }
            } catch (err) {
              console.error('[LINE Webhook] 綁定處理失敗:', err.message);
            }
          } else if (cleanCmd === '介紹' || cleanCmd === '使用說明' || cleanCmd === '功能' || cleanCmd === '說明' || cleanCmdLower === 'help' || cleanCmd === '?') {
            try {
              const welcomeCard = createGroupWelcomeCard(groupId || '個人頻道', settings.remind_time, siteUrl);
              await sendLineReplyMessage(token, evt.replyToken, welcomeCard);
            } catch (err) {
              console.error('[LINE Webhook] 介紹卡片回覆失敗:', err.message);
            }
          }
        } else {
          // 班級官方推播群組所有訊息與 @威寶 處理管線
          const pushGroupId = (settings.line_group_id || '').trim();
          const isFromPushGroup = !!(pushGroupId && groupId && groupId === pushGroupId);
          const hasMention = /[@＠]威寶/i.test(text);

          // 非官方推播群組：私聊標註 @威寶 給予提示；其餘訊息直接略過
          if (!isFromPushGroup) {
            if (hasMention && !groupId && evt.replyToken) {
              await sendLineReplyMessage(token, evt.replyToken, {
                type: 'text',
                text: '@威寶 AI 課表功能僅限於「班級官方推播群組」內使用，請至班級群組中使用。'
              }).catch(() => {});
            }
            continue;
          }

          // 以下皆為「官方推播群組」訊息處理
          const cleanText = text.replace(/[@＠]威寶/gi, '').trim();

          // 分支 A：訊息「未標註 @威寶」
          // 需求：接收群組所有訊息；若有人問問題（如「明天要考數學嗎」）威寶直接回覆；
          // 但若要更改事項（新增/刪除），必須標註 @威寶，因此未標註時絕對不更動課表！
          if (!hasMention) {
            // 快速前置篩選：非課堂/課表/日程疑問或查詢，直接安靜略過
            if (!mightBeScheduleRelated(cleanText)) {
              continue;
            }

            // 智能問答字數限制：群組自然提問上限 100 字，過長直接忽略防範長文注入與洗版
            if (cleanText.length > MAX_QA_INPUT_CHARS) {
              continue;
            }

            // 提示詞注入事前防禦：若包含指令覆蓋、系統提示詞探測或越獄特徵，發送安全警告卡片
            if (isPromptInjectionAttempt(cleanText)) {
              console.warn('[LINE Webhook] 攔截群組提問之提示詞注入:', cleanText.slice(0, 50));
              try {
                const warningCard = createPromptInjectionWarningCard(cleanText, siteUrl);
                await sendLineReplyMessage(token, evt.replyToken, warningCard);
              } catch (replyErr) {
                console.error('[LINE Webhook] 提示詞注入警告卡片回覆失敗:', replyErr.message);
              }
              continue;
            }

            // 防刷屏冷卻：群組一般問答間隔 3 秒
            const now = Date.now();
            const cooldownKey = `query_${groupId}`;
            const lastTrigger = groupAiCooldowns.get(cooldownKey) || 0;
            if (now - lastTrigger < 3000) {
              continue;
            }
            groupAiCooldowns.set(cooldownKey, now);

            try {
              const allTodos = (await getAllTodos()) || {};
              const dutiesContext = await buildDutiesContextForAi();
              const parsedResult = await parseTasksWithGemini(cleanText, null, [], { allTodos, dutiesContext });

              if (parsedResult && parsedResult.action === 'answer' && parsedResult.answer) {
                // 威寶直接回覆問題答案（長度已在解析層嚴格受限）
                await sendLineReplyMessage(token, evt.replyToken, {
                  type: 'text',
                  text: parsedResult.answer
                });
              }
              // 若 parsedResult 為 add、delete 或 ignore，因使用者未標註 @威寶，嚴格禁止更改任何事項，安靜略過。
            } catch (err) {
              console.warn('[LINE Webhook] 群組問題自動回答略過或失敗:', err.message);
            }
            continue;
          }

          // 分支 B：訊息「有標註 @威寶」
          // 允許：解答問題、新增課堂事項、刪除課堂事項
          if (!cleanText || cleanText.length < 2) {
            try {
              await sendLineReplyMessage(token, evt.replyToken, {
                type: 'text',
                text: '您好！請在 @威寶 後面附上課表問題或欲登記/刪除的課堂事項。\n例如：「@威寶 明天要考數學嗎」或「@威寶 明天第三節數學小考」或「@威寶 刪除明天第三節數學考試」。'
              });
            } catch (replyErr) {
              console.error('[LINE Webhook] 提示回覆失敗:', replyErr.message);
            }
            continue;
          }

          if (cleanText.length > MAX_AI_INPUT_CHARS) {
            try {
              await sendLineReplyMessage(token, evt.replyToken, {
                type: 'text',
                text: `訊息內容過長（目前 ${cleanText.length} 字，限制 ${MAX_AI_INPUT_CHARS} 字以內）。\n請精簡通知內容後再標註 @威寶。`
              });
            } catch (replyErr) {
              console.error('[LINE Webhook] 字數超限回覆失敗:', replyErr.message);
            }
            continue;
          }

          // 提示詞注入事前防禦：若包含指令覆蓋、系統提示詞探測或越獄特徵，回覆安全警告卡片
          if (isPromptInjectionAttempt(cleanText)) {
            try {
              const warningCard = createPromptInjectionWarningCard(cleanText, siteUrl);
              await sendLineReplyMessage(token, evt.replyToken, warningCard);
            } catch (replyErr) {
              console.error('[LINE Webhook] 提示詞注入攔截回覆失敗:', replyErr.message);
            }
            continue;
          }

          const now = Date.now();
          const cooldownKey = `mention_${groupId || source.userId || 'global'}`;
          const lastTrigger = groupAiCooldowns.get(cooldownKey) || 0;

          if (now - lastTrigger >= 3000) {
            groupAiCooldowns.set(cooldownKey, now);
            try {
              const allTodos = (await getAllTodos()) || {};
              const dutiesContext = await buildDutiesContextForAi();
              const parsedResult = await parseTasksWithGemini(cleanText, null, [], { allTodos, dutiesContext });

              if (parsedResult && parsedResult.action === 'injection_blocked') {
                // 模型層級安全攔截：發送安全警告卡片
                const warningCard = createPromptInjectionWarningCard(cleanText, siteUrl);
                await sendLineReplyMessage(token, evt.replyToken, warningCard);
                continue;
              } else if (parsedResult && parsedResult.action === 'answer' && parsedResult.answer) {
                // 回覆問答
                await sendLineReplyMessage(token, evt.replyToken, {
                  type: 'text',
                  text: parsedResult.answer
                });
              } else if (parsedResult && parsedResult.action === 'delete') {
                // 有 @威寶：允許執行刪除
                const { deletedCount, deletedItems, error: delError } = await deleteTasksFromTodos(parsedResult, allTodos);
                if (delError) {
                  await sendLineReplyMessage(token, evt.replyToken, {
                    type: 'text',
                    text: delError
                  });
                } else if (deletedCount > 0) {
                  const userProfile = await getLineUserProfile(token, source.userId, groupId).catch(() => null);
                  const existingUser = source.userId ? await getUser(source.userId).catch(() => null) : null;
                  const authorName = (existingUser && existingUser.displayName) || (userProfile && userProfile.displayName) || '同學';
                  const delCard = createAiTaskDeletionCard(deletedItems, siteUrl, authorName);
                  await sendLineReplyMessage(token, evt.replyToken, delCard);
                } else {
                  await sendLineReplyMessage(token, evt.replyToken, {
                    type: 'text',
                    text: '未在課表中找到符合條件的事項可刪除。請確認事項的星期、節次、科目或內容關鍵字（例如：「@威寶 刪除明天第三節數學」）。'
                  });
                }
              } else if (parsedResult && parsedResult.tasks && parsedResult.tasks.length > 0) {
                // 有 @威寶：允許直接加入課表
                const userProfile = await getLineUserProfile(token, source.userId, groupId).catch(() => null);
                const existingUser = source.userId ? await getUser(source.userId).catch(() => null) : null;
                const authorName = (existingUser && existingUser.displayName) || (userProfile && userProfile.displayName) || '同學';
                const pictureUrl = (userProfile && userProfile.pictureUrl) || (existingUser && existingUser.pictureUrl) || '';
                const seatNumber = existingUser ? existingUser.seatNumber : null;

                await appendTasksToTodos(parsedResult.tasks, {
                  name: authorName,
                  displayName: authorName,
                  pictureUrl,
                  userId: source.userId || '',
                  seatNumber
                });

                const confirmCard = createAiTaskConfirmationCard(parsedResult.tasks, siteUrl, authorName);
                await sendLineReplyMessage(token, evt.replyToken, confirmCard);
              } else {
                await sendLineReplyMessage(token, evt.replyToken, {
                  type: 'text',
                  text: '未在訊息中辨識出具體的事項或問題。請確認包含星期、節次/科目或待辦內容（例如：明天第二節英文小考；或提問：明天要考數學嗎）。'
                });
              }
            } catch (aiErr) {
              console.warn('[LINE Webhook] AI 自動解析略過或失敗:', aiErr.message);
              await sendLineReplyMessage(token, evt.replyToken, {
                type: 'text',
                text: 'AI 解析服務暫時忙碌中，請稍後再試或直接至課表網站手動登記。'
              }).catch(() => {});
            }
          }
        }
      }

      // 3. Postback 事件處理 (防呆確認加入課表 / 忽略)
      if (evt.type === 'postback' && evt.postback && evt.postback.data && token) {
        try {
          const params = new URLSearchParams(evt.postback.data);
          const action = params.get('action');
          const taskId = params.get('taskId');

          if (action === 'confirm_ai_task' && taskId) {
            const pushGroupId = (settings.line_group_id || '').trim();
            if (pushGroupId && groupId && groupId !== pushGroupId) {
              if (evt.replyToken) {
                await sendLineReplyMessage(token, evt.replyToken, {
                  type: 'text',
                  text: '僅限班級官方推播群組成員可執行此確認操作。'
                });
              }
              continue;
            }

            const taskEntry = pendingAiTasks.get(taskId);
            if (!taskEntry) {
              if (evt.replyToken) {
                await sendLineReplyMessage(token, evt.replyToken, {
                  type: 'text',
                  text: '此確認卡片已過期或已處理完畢。'
                });
              }
            } else {
              pendingAiTasks.delete(taskId);
              const userProfile = await getLineUserProfile(token, source.userId, groupId).catch(() => null);
              const authorName = userProfile ? (userProfile.displayName || '同學') : '同學';

              await appendTasksToTodos(taskEntry.tasks, {
                name: `${authorName}`,
                pictureUrl: userProfile ? (userProfile.pictureUrl || '') : '',
                userId: source.userId || ''
              });

              const itemsDesc = taskEntry.tasks.map(t => `• ${t.day_name} ${t.period_name} (${t.subject})：${t.content}`).join('\n');
              if (evt.replyToken) {
                await sendLineReplyMessage(token, evt.replyToken, {
                  type: 'text',
                  text: `✅ 已由「${authorName}」確認將事項登記至課表！\n\n${itemsDesc}\n\n👉 開啟課表：${siteUrl}`
                });
              }
            }
          } else if (action === 'dismiss_ai_task' && taskId) {
            pendingAiTasks.delete(taskId);
            if (evt.replyToken) {
              await sendLineReplyMessage(token, evt.replyToken, {
                type: 'text',
                text: '👌 已忽略該排程項目，未寫入課表。'
              });
            }
          }
        } catch (postbackErr) {
          console.error('[LINE Webhook] Postback 處理例外:', postbackErr.message);
        }
      }
    }
  } catch (err) {
    console.error('[LINE Webhook] 處理例外:', err.message);
  }
}));

// 法律條款路由 (符合 LINE Developers 審核規範與個資法告知要求)
app.get('/privacy', (req, res) => {
  res.sendFile(path.join(publicDir, 'privacy.html'));
});

app.get('/terms', (req, res) => {
  res.sendFile(path.join(publicDir, 'terms.html'));
});

app.get(['/guide', '/tutorial'], (req, res) => {
  res.sendFile(path.join(publicDir, 'guide.html'));
});

// SPA fallback 路由
app.get(/^(?!\/api).*/, (req, res) => {
  const publicIndex = path.join(publicDir, 'index.html');
  res.sendFile(publicIndex, (err) => {
    if (err) {
      res.sendFile(path.join(clientDist, 'index.html'), (err2) => {
        if (err2) res.status(404).send('Not Found');
      });
    }
  });
});

// 全域 API 錯誤處理中介層 (防止拋出 HTML 導致前端 JSON parse 失敗)
app.use((err, req, res, next) => {
  console.error('[Unhandled Server Error]', err);
  if (res.headersSent) {
    return next(err);
  }
  const status = err.status || err.statusCode || 500;
  if (req.path && req.path.startsWith('/api/')) {
    return res.status(status).json({
      success: false,
      error: err.message || '伺服器內部錯誤',
      code: 'INTERNAL_SERVER_ERROR'
    });
  }
  res.status(status).send(`Error: ${err.message}`);
});

app.listen(PORT, async () => {
  console.log(`[Server] 安全強化後端服務已啟動於 http://localhost:${PORT}`);
  await initScheduler();
  // 開機自動嘗試以持久化 Token 登入副機器人 (不阻塞啟動)
  initSecondaryBot().catch(err => console.warn('[SecondaryBot] 初始化警告:', err.message));
  // 開機回填既有 todos 的貢獻分數 (不阻塞啟動)
  backfillContributions().catch(err => console.warn('[Contributions] 回填失敗:', err.message));
});

module.exports = app;
