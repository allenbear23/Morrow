/**
 * 副機器人 (Secondary LINE Bot / Automation Bridge Client)
 * 原生內嵌於 SmartReminder 服務中，採用純 Node.js LINE 協定函式庫 (@evex-dev/linejs)
 * 記憶體佔用小於 50MB，免 Docker、免額外 Render 服務、免開啟本機電腦。
 * 支援手機瀏覽器掃碼登入、自動保存 Token，重啟或休眠喚醒自動重連。
 *
 * 反偵測強化版：
 * - 統一裝置指紋 (DESKTOPMAC + MacBookPro18,1 + macOS 13.0.0)
 * - 完整憑證持久化 (accessToken, refreshToken, cert, qrCert, expire, device)
 * - 自定義 fetch 注入一致的 User-Agent / x-line-application
 * - 隨機化行為模式 (keep-alive 抖動、發送前延遲、收回延遲、訊息變體)
 * - 更嚴格的 QR 登入節流與指數退避
 */
const { getSetting, setSetting } = require('./config');
const db = require('./db');
const QRCode = require('qrcode');

// ============================================
// 統一裝置指紋配置 (關鍵：QR 登入與 Token 登入必須一致)
// ============================================
const DEVICE_PROFILE = {
  device: 'DESKTOPMAC',
  modelName: 'MacBookPro18,1',
  systemName: 'macOS',
  systemVersion: '13.0.0',
  appVersion: '26.2.0',
  userAgent: 'Line/26.2.0 CFNetwork/1408.0.4 Darwin/22.0.0',
  lineApplication: 'DESKTOPMAC\t26.2.0\tMac\t13.0.0',
};

let client = null;
let currentProfile = null;
let qrStatus = {
  status: 'idle',
  url: null,
  qrDataUrl: null,
  pin: null,
  error: null,
  updatedAt: null,
};
let isLoggingIn = false;
let keepAliveTimer = null;
let initCooldownUntil = 0;
let lastQrStartAt = 0;
let consecutiveQrFailures = 0;
let joinedChatsCache = { data: null, expiresAt: 0 };
const groupContactsCache = new Map();

const KEEP_ALIVE_BASE_MS = 30 * 60 * 1000;       // 基準 30 分鐘
const KEEP_ALIVE_JITTER_MS = 5 * 60 * 1000;      // ±5 分鐘抖動
const TOKEN_REFRESH_MARGIN_SEC = 2 * 60 * 60;    // 距到期 2 小時內自動續期
const CHAT_CACHE_TTL_MS = 10 * 60 * 1000;        // 群組/成員快取 10 分鐘
const QR_THROTTLE_MS = 60 * 1000;                // QR 登入節流 60 秒
const MAX_QR_FAILURES = 3;                       // 連續失敗上限

function getNextKeepAliveInterval() {
  return KEEP_ALIVE_BASE_MS + (Math.random() * 2 - 1) * KEEP_ALIVE_JITTER_MS;
}

// ============================================
// 資料庫持久化 Storage
// ============================================
class DbSettingsStorage {
  constructor(settingKey = 'secondary_bot_storage') {
    this.settingKey = settingKey;
    this.writeLock = Promise.resolve();
  }

  async withLock(fn) {
    let release;
    const next = new Promise(resolve => { release = resolve; });
    const prev = this.writeLock;
    this.writeLock = next;
    await prev;
    try {
      return await fn();
    } finally {
      release();
    }
  }

  async getAll() {
    try {
      const raw = await getSetting(this.settingKey);
      if (!raw) return {};
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch {
      return {};
    }
  }

  async set(key, value) {
    await this.withLock(async () => {
      const data = await this.getAll();
      data[key] = value;
      await setSetting(this.settingKey, JSON.stringify(data));
    });
  }

  async get(key) {
    const data = await this.getAll();
    return data[key];
  }

  async delete(key) {
    await this.withLock(async () => {
      const data = await this.getAll();
      delete data[key];
      await setSetting(this.settingKey, JSON.stringify(data));
    });
  }

  async clear() {
    await this.withLock(async () => {
      await setSetting(this.settingKey, '{}');
    });
  }

  async migrate(targetStorage) {
    const data = await this.getAll();
    for (const [k, v] of Object.entries(data)) {
      await targetStorage.set(k, v);
    }
  }
}

const dbStorage = new DbSettingsStorage();

// ============================================
// 完整憑證持久化 (accessToken, refreshToken, cert, qrCert, expire, device)
// ============================================
async function persistSecondaryBotCredentials(loggedClient) {
  if (!loggedClient) return;
  const accessToken = loggedClient.base?.authToken || loggedClient.authToken;
  if (!accessToken) return;

  const [refreshToken, expire, cert, qrCert] = await Promise.all([
    dbStorage.get('refreshToken'),
    dbStorage.get('expire'),
    dbStorage.get('cert'),
    dbStorage.get('qrCert'),
  ]);

  const device = loggedClient.base?.device || DEVICE_PROFILE.device;

  const payload = JSON.stringify({
    accessToken: String(accessToken).trim(),
    refreshToken: (typeof refreshToken === 'string' && refreshToken.trim()) ? refreshToken.trim() : '',
    cert: cert || '',
    qrCert: qrCert || '',
    device,
    ...(typeof expire === 'number' ? { expire } : {}),
  });

  await setSetting('secondary_bot_token', payload);
}

// ============================================
// 自定義 fetch：注入一致的裝置標頭
// ============================================
function createCustomFetch(deviceProfile) {
  return async (req) => {
    const headers = new Headers(req.headers);
    headers.set('user-agent', deviceProfile.userAgent);
    headers.set('x-line-application', deviceProfile.lineApplication);
    return fetch(new Request(req, { headers }));
  };
}

// ============================================
// QR 登入建立 Client (統一裝置指紋 + 自定義 fetch)
// ============================================
async function createLineClientWithQr({ onReceiveQRUrl, onPincodeRequest }) {
  const [{ Client }, { BaseClient }] = await Promise.all([
    import('@evex-dev/linejs'),
    import('@evex-dev/linejs/base')
  ]);

  const customFetch = createCustomFetch(DEVICE_PROFILE);
  const base = new BaseClient({
    device: DEVICE_PROFILE.device,
    storage: dbStorage,
    fetch: customFetch,
  });

  // 覆寫 QR 登入裝置識別字串
  const origQrLogin = base.loginProcess.qrCodeLoginV2ForSecure.bind(base.loginProcess);
  base.loginProcess.qrCodeLoginV2ForSecure = (
    authSessionId,
    nonce,
    modelName = DEVICE_PROFILE.modelName,
    systemName = DEVICE_PROFILE.systemName,
    autoLoginIsRequired = true
  ) => origQrLogin(authSessionId, nonce, modelName, systemName, autoLoginIsRequired);

  base.on('qrcall', onReceiveQRUrl);
  base.on('pincall', onPincodeRequest);
  await base.loginProcess.withQrCode({});
  await base.loginProcess.ready();
  return new Client(base);
}

// ============================================
// Token 登入同樣使用自定義 fetch
// ============================================
async function loginWithSavedToken(savedToken, deviceProfile) {
  const { loginWithAuthToken } = await import('@evex-dev/linejs');
  const customFetch = createCustomFetch(deviceProfile);
  return loginWithAuthToken(savedToken.trim(), {
    device: deviceProfile.device,
    fetch: customFetch,
    storage: dbStorage,
  });
}

function attachClientPersistence(loggedClient) {
  if (!loggedClient || !loggedClient.base || loggedClient._persistenceAttached) return;
  loggedClient._persistenceAttached = true;
  loggedClient.base.on('update:authtoken', async () => {
    try {
      await persistSecondaryBotCredentials(loggedClient);
      console.log('[SecondaryBot] 已自動更新並持久化新的 AuthToken / RefreshToken');
    } catch (e) {
      console.warn('[SecondaryBot] 持久化更新後的 Token 失敗:', e.message);
    }
  });
}

async function refreshSecondaryBotTokenIfNeeded(loggedClient, options = {}) {
  if (!loggedClient || !loggedClient.base?.auth) return false;
  const refreshToken = await dbStorage.get('refreshToken');
  if (typeof refreshToken !== 'string' || !refreshToken.trim()) return false;

  const expire = await dbStorage.get('expire');
  const nowSec = Math.floor(Date.now() / 1000);
  const needsRefresh = options.force === true || (typeof expire === 'number' && expire - nowSec <= TOKEN_REFRESH_MARGIN_SEC);
  if (!needsRefresh) return false;

  await loggedClient.base.auth.tryRefreshToken();
  await persistSecondaryBotCredentials(loggedClient);
  return true;
}

function startKeepAliveTimer() {
  if (keepAliveTimer) return;
  const scheduleNext = () => {
    const interval = getNextKeepAliveInterval();
    keepAliveTimer = setTimeout(async () => {
      try {
        if (isLoggingIn) return;
        if (client && qrStatus.status === 'logged_in') {
          await refreshSecondaryBotTokenIfNeeded(client).catch(async (err) => {
            console.warn('[SecondaryBot] 背景 Token 續期失敗，嘗試重新連線:', err.message);
            await initSecondaryBot({ forceReconnect: true });
          });
        } else {
          const savedToken = (await getSetting('secondary_bot_token')) || process.env.SECONDARY_BOT_TOKEN;
          if (savedToken && savedToken.trim()) {
            await initSecondaryBot();
          }
        }
      } catch (e) {
        console.warn('[SecondaryBot] 背景保活檢查異常:', e.message);
      } finally {
        scheduleNext();
      }
    }, interval);
    if (typeof keepAliveTimer.unref === 'function') {
      keepAliveTimer.unref();
    }
  };
  scheduleNext();
}

function stopKeepAliveTimer() {
  if (keepAliveTimer) {
    clearTimeout(keepAliveTimer);
    keepAliveTimer = null;
  }
}

let initPromise = null;

async function initSecondaryBot(options = {}) {
  if (initPromise && !options.forceReconnect) return initPromise;
  if (!options.forceReconnect && Date.now() < initCooldownUntil) {
    return;
  }
  initPromise = (async () => {
    try {
      const savedToken = (await getSetting('secondary_bot_token')) || process.env.SECONDARY_BOT_TOKEN;
      if (!savedToken || !savedToken.trim()) {
        console.log('[SecondaryBot] 尚未設定副機器人 Token，處於待掃碼狀態');
        return;
      }

      console.log('[SecondaryBot] 發現副機器人持久化 Token，正在嘗試直接登入...');
      let parsed;
      try {
        parsed = JSON.parse(savedToken);
      } catch {
        parsed = { accessToken: savedToken.trim(), device: 'DESKTOPMAC' };
      }

      // 還原 cert/qrCert/refreshToken/expire 到 dbStorage
      if (parsed.cert) await dbStorage.set('cert', parsed.cert);
      if (parsed.qrCert) await dbStorage.set('qrCert', parsed.qrCert);
      if (parsed.refreshToken) await dbStorage.set('refreshToken', parsed.refreshToken);
      if (parsed.expire) await dbStorage.set('expire', parsed.expire);

      const deviceProfile = parsed.device ? { ...DEVICE_PROFILE, device: parsed.device } : DEVICE_PROFILE;
      client = await loginWithSavedToken(parsed.accessToken, deviceProfile);
      attachClientPersistence(client);

      try {
        await refreshSecondaryBotTokenIfNeeded(client);
        currentProfile = await client.getMyProfile();
      } catch (profileErr) {
        const refreshed = await refreshSecondaryBotTokenIfNeeded(client, { force: true }).catch(() => false);
        if (!refreshed) throw profileErr;
        currentProfile = await client.getMyProfile();
      }

      await persistSecondaryBotCredentials(client);
      initCooldownUntil = 0;
      consecutiveQrFailures = 0;
      qrStatus = {
        status: 'logged_in',
        url: null,
        qrDataUrl: null,
        pin: null,
        error: null,
        updatedAt: new Date().toISOString(),
      };
      startKeepAliveTimer();
      console.log(`[SecondaryBot] 自動登入成功！副帳號: ${currentProfile.displayName} (MID: ${currentProfile.mid})`);
    } catch (err) {
      const errMsg = err.message || String(err);
      console.warn('[SecondaryBot] Token 登入失效或過期，請重新掃碼登入:', errMsg);
      if (/NOT_AUTHORIZED_DEVICE|V3_TOKEN_CLIENT_LOGGED_OUT/i.test(errMsg)) {
        await setSetting('secondary_bot_token', '').catch(() => {});
        await dbStorage.clear().catch(() => {});
        console.log('[SecondaryBot] 已自動清除失效的登出狀態 Token，避免重複請求');
      } else if (/403|Forbidden/i.test(errMsg)) {
        initCooldownUntil = Date.now() + 5 * 60 * 1000;
      } else {
        initCooldownUntil = Date.now() + 60 * 1000;
      }
      client = null;
      currentProfile = null;
      qrStatus.status = 'idle';
      qrStatus.error = errMsg;
    } finally {
      initPromise = null;
    }
  })();
  return initPromise;
}

async function checkSecondaryBotStatus() {
  if (qrStatus.status !== 'logged_in' && !isLoggingIn) {
    const savedToken = await getSetting('secondary_bot_token');
    if (savedToken && savedToken.trim()) {
      await initSecondaryBot();
    }
  }
  return {
    online: qrStatus.status === 'logged_in',
    status: qrStatus.status === 'logged_in' ? 'online' : 'offline',
    login_status: qrStatus.status,
    connectedClients: qrStatus.status === 'logged_in' ? 1 : 0,
    user: currentProfile ? { displayName: currentProfile.displayName, mid: currentProfile.mid } : null,
    error: qrStatus.error,
    embedded: true,
  };
}

// ============================================
// QR 登入：更嚴格節流 + 指數退避
// ============================================
async function startSecondaryBotQrLogin(force = false) {
  if (qrStatus.status === 'logged_in' && !force) {
    return {
      status: 'logged_in',
      user: currentProfile ? { displayName: currentProfile.displayName, mid: currentProfile.mid } : null,
    };
  }

  const now = Date.now();
  const lastUpdate = qrStatus.updatedAt ? new Date(qrStatus.updatedAt).getTime() : 0;

  if (!force && isLoggingIn && (
    (qrStatus.status === 'initializing' && now - lastUpdate < 20000) ||
    ((qrStatus.status === 'waiting_scan' || qrStatus.status === 'waiting_pin') && now - lastUpdate < 90000)
  )) {
    return {
      status: qrStatus.status,
      url: qrStatus.url,
      qrDataUrl: qrStatus.qrDataUrl,
      pin: qrStatus.pin,
    };
  }

  // 節流保護：60 秒內禁止重複發起 QR 登入
  if (now - lastQrStartAt < QR_THROTTLE_MS && (
    qrStatus.status === 'waiting_scan' || qrStatus.status === 'waiting_pin' || qrStatus.status === 'initializing'
  )) {
    return {
      status: qrStatus.status,
      url: qrStatus.url,
      qrDataUrl: qrStatus.qrDataUrl,
      pin: qrStatus.pin,
    };
  }

  // 連續失敗指數退避檢查
  if (consecutiveQrFailures >= MAX_QR_FAILURES) {
    const backoffMinutes = Math.min(15 * Math.pow(2, consecutiveQrFailures - MAX_QR_FAILURES), 120);
    const backoffUntil = (lastQrStartAt || 0) + backoffMinutes * 60 * 1000;
    if (now < backoffUntil) {
      qrStatus.error = `LINE 限制條碼驗證，請等待 ${Math.ceil((backoffUntil - now) / 60000)} 分鐘後再試。`;
      qrStatus.status = 'error';
      qrStatus.updatedAt = new Date().toISOString();
      return {
        status: 'error',
        error: qrStatus.error,
      };
    }
  }

  lastQrStartAt = now;
  isLoggingIn = true;
  qrStatus.status = 'initializing';
  qrStatus.url = null;
  qrStatus.qrDataUrl = null;
  qrStatus.pin = null;
  qrStatus.error = null;
  qrStatus.updatedAt = new Date().toISOString();

  try {
    let resolveQr;
    const qrReceivedPromise = new Promise(resolve => { resolveQr = resolve; });

    createLineClientWithQr({
      onReceiveQRUrl: async (url) => {
        try {
          qrStatus.url = url;
          qrStatus.qrDataUrl = await QRCode.toDataURL(url, { width: 260, margin: 1 });
          qrStatus.status = 'waiting_scan';
          qrStatus.updatedAt = new Date().toISOString();
          console.log('[SecondaryBot] 新 QR Code 已生成，等待手機 LINE 掃描...');
          if (resolveQr) resolveQr(qrStatus);
        } catch (qrErr) {
          console.error('[SecondaryBot] QR 生成 DataURL 錯誤:', qrErr.message);
        }
      },
      onPincodeRequest: (pin) => {
        qrStatus.pin = pin;
        qrStatus.status = 'waiting_pin';
        qrStatus.updatedAt = new Date().toISOString();
        console.log(`[SecondaryBot] 請在手機 LINE 填入驗證碼: [ ${pin} ]`);
      },
    }).then(async (loggedClient) => {
      client = loggedClient;
      isLoggingIn = false;
      attachClientPersistence(client);
      currentProfile = await client.getMyProfile().catch(() => null);

      await persistSecondaryBotCredentials(client);
      initCooldownUntil = 0;
      consecutiveQrFailures = 0;
      joinedChatsCache = { data: null, expiresAt: 0 };
      groupContactsCache.clear();
      console.log('[SecondaryBot] 登入成功，Token 與 RefreshToken 已持久化保存至 settings 資料庫');
      startKeepAliveTimer();

      qrStatus = {
        status: 'logged_in',
        url: null,
        qrDataUrl: null,
        pin: null,
        error: null,
        updatedAt: new Date().toISOString(),
      };
      console.log(`[SecondaryBot] 副機器人已上線！使用者: ${currentProfile ? currentProfile.displayName : '未知'}`);
    }).catch(err => {
      isLoggingIn = false;
      qrStatus.status = 'error';
      const rawMsg = err.message || String(err);
      if (rawMsg.includes('本人確認が一時的にできません') || rawMsg.includes('qrCodeLoginV2ForSecure')) {
        consecutiveQrFailures++;
        const backoffMinutes = Math.min(15 * Math.pow(2, consecutiveQrFailures - 1), 120);
        qrStatus.error = `LINE 暫時限制了條碼身分驗證（常見於短時間多次掃碼或雲端共用 IP 風控），請靜候 ${backoffMinutes} 分鐘後再重新掃碼。`;
        initCooldownUntil = Date.now() + backoffMinutes * 60 * 1000;
      } else {
        consecutiveQrFailures = 0;
        qrStatus.error = rawMsg;
      }
      console.error('[SecondaryBot] 登入過程失敗:', rawMsg);
      if (resolveQr) resolveQr(qrStatus);
    });

    await Promise.race([
      qrReceivedPromise,
      new Promise(r => setTimeout(r, 7500)),
    ]);

    return {
      status: qrStatus.status,
      url: qrStatus.url,
      qrDataUrl: qrStatus.qrDataUrl,
      pin: qrStatus.pin,
      error: qrStatus.error,
    };
  } catch (err) {
    isLoggingIn = false;
    qrStatus.status = 'error';
    qrStatus.error = err.message;
    throw err;
  }
}

async function getSecondaryBotQrStatus() {
  return {
    status: qrStatus.status,
    url: qrStatus.url,
    qrDataUrl: qrStatus.qrDataUrl,
    pin: qrStatus.pin,
    error: qrStatus.error,
    user: currentProfile ? { displayName: currentProfile.displayName, mid: currentProfile.mid } : null,
  };
}

async function logoutSecondaryBot() {
  stopKeepAliveTimer();
  initCooldownUntil = 0;
  consecutiveQrFailures = 0;
  joinedChatsCache = { data: null, expiresAt: 0 };
  groupContactsCache.clear();
  client = null;
  currentProfile = null;
  isLoggingIn = false;
  qrStatus = {
    status: 'idle',
    url: null,
    qrDataUrl: null,
    pin: null,
    error: null,
    updatedAt: new Date().toISOString(),
  };
  await setSetting('secondary_bot_token', '');
  await dbStorage.clear();
  return { success: true };
}

// 記憶體防重複發送防抖鎖
let lastSentSecBotTime = 0;
let lastSentSecBotKey = '';

// 訊息變體 (避免完全相同特徵)
const MESSAGE_VARIANTS = ['/課表', '/課表 ', '課表', '查課表'];

function pickMessageVariant() {
  return MESSAGE_VARIANTS[Math.floor(Math.random() * MESSAGE_VARIANTS.length)];
}

async function unsendSecondaryBotMessage(messageId) {
  if (!client || !messageId) return false;
  try {
    const seq = await client.base.getReqseq();
    await client.base.talk.unsendMessage({
      seq,
      messageId: String(messageId),
    });
    console.log(`[SecondaryBot] 已成功收回訊息 (ID: ${messageId})`);
    return true;
  } catch (err) {
    console.warn(`[SecondaryBot] 收回訊息失敗 (ID: ${messageId}):`, err.message);
    return false;
  }
}

async function ensureSecondaryBotClient() {
  if (!client || qrStatus.status !== 'logged_in') {
    const savedToken = (await getSetting('secondary_bot_token')) || process.env.SECONDARY_BOT_TOKEN;
    if (!savedToken || !savedToken.trim()) {
      throw new Error('副帳號尚未登入，請先於管理後台點選「掃碼登入副帳號」完成登入。');
    }
    await initSecondaryBot();
    if (!client || qrStatus.status !== 'logged_in') {
      throw new Error('副帳號登入態已過期，請於管理後台重新掃碼登入');
    }
  }
  return client;
}

function isAuthRetryableError(err) {
  const msg = String(err && (err.message || err.code || err) || '');
  return /MUST_REFRESH_V3_TOKEN|NotAuthorized|UNAUTHORIZED|Authentication|token|119|401/i.test(msg);
}

async function withSecondaryBotAuthRetry(operation) {
  const activeClient = await ensureSecondaryBotClient();
  try {
    return await operation(activeClient);
  } catch (err) {
    if (!isAuthRetryableError(err)) throw err;
    console.warn('[SecondaryBot] 偵測到憑證逾時或異常，嘗試自動續期並重連:', err.message);
    const refreshed = await refreshSecondaryBotTokenIfNeeded(activeClient, { force: true }).catch(() => false);
    if (!refreshed) {
      await initSecondaryBot({ forceReconnect: true });
    }
    const retryClient = await ensureSecondaryBotClient();
    return await operation(retryClient);
  }
}

// ============================================
// 發送訊息：隨機化行為模式
// ============================================
async function sendViaSecondaryBot(target, message, options = {}) {
  const cleanTarget = String(target || '').trim();
  const cleanMsg = String(message || '').trim();

  if (!cleanTarget) throw new Error('未提供副帳號發送目標 (群組名稱或 ID)');
  if (!cleanMsg) throw new Error('未提供發送內容');

  // 防短時間重複發送
  const sendKey = `${cleanTarget}::${cleanMsg}`;
  const now = Date.now();
  if (!options.dryRun && now - lastSentSecBotTime < 4000 && lastSentSecBotKey === sendKey) {
    console.warn(`[SecondaryBot] 4 秒內偵測到重複發送請求 (${sendKey})，自動略過重複發送`);
    return { success: true, deduplicated: true, message: cleanMsg };
  }

  const activeClient = await ensureSecondaryBotClient();

  console.log(`[SecondaryBot] 正在搜尋目標群組: "${cleanTarget}"...`);
  let chats;
  if (joinedChatsCache.data && Date.now() < joinedChatsCache.expiresAt) {
    chats = joinedChatsCache.data;
  } else {
    chats = await withSecondaryBotAuthRetry(c => c.fetchJoinedChats());
    joinedChatsCache = { data: chats, expiresAt: Date.now() + CHAT_CACHE_TTL_MS };
  }

  const searchTargets = [cleanTarget];
  if (/^[Cc][0-9a-f]{32}$/.test(cleanTarget)) {
    try {
      const mapped = await db.get('SELECT group_name FROM line_groups WHERE LOWER(group_id) = LOWER(?)', [cleanTarget]);
      if (mapped && mapped.group_name && !searchTargets.includes(mapped.group_name.trim())) {
        searchTargets.push(mapped.group_name.trim());
        console.log(`[SecondaryBot] 已自動將官方群組 ID (${cleanTarget}) 對映至群組名稱: "${mapped.group_name.trim()}"`);
      }
    } catch (e) { /* ignore */ }
  }

  let targetChat = null;
  for (const cand of searchTargets) {
    const candLower = cand.toLowerCase();
    targetChat = chats.find(c => {
      const name = (c.name || c.raw?.chatName || '').trim();
      return (name && name === cand) || c.mid === cand;
    });
    if (targetChat) break;

    targetChat = chats.find(c => {
      const name = (c.name || c.raw?.chatName || '').trim().toLowerCase();
      return (name && name === candLower) || (c.mid && c.mid.toLowerCase() === candLower);
    });
    if (targetChat) break;

    targetChat = chats.find(c => {
      const name = (c.name || c.raw?.chatName || '').trim().toLowerCase();
      if (!name) return false;
      return name.includes(candLower) || candLower.includes(name);
    });
    if (targetChat) break;
  }

  if (!targetChat && (cleanTarget.startsWith('c') || cleanTarget.startsWith('u') || cleanTarget.startsWith('r'))) {
    try {
      targetChat = await client.getChat(cleanTarget);
    } catch (e) {}
  }

  if (!targetChat) {
    const chatNames = chats.map(c => c.name || c.raw?.chatName).filter(Boolean);
    throw new Error(`副帳號尚未加入名稱為「${searchTargets[searchTargets.length - 1]}」的群組。副帳號目前所在群組有: [${chatNames.join('、') || '無'}]`);
  }

  // 構造 Mention metadata
  let contentMetadata = undefined;
  const mentionees = [];
  if (Array.isArray(options.mentions) && options.mentions.length > 0) {
    let groupContacts = [];
    const cachedContacts = groupContactsCache.get(targetChat.mid);
    if (cachedContacts && Date.now() < cachedContacts.expiresAt) {
      groupContacts = cachedContacts.data;
    } else {
      try {
        const chatInfo = await client.base.talk.getChats({ chatMids: [targetChat.mid], withMembers: true });
        const rawMids = chatInfo.chats?.[0]?.extra?.groupExtra?.memberMids;
        if (rawMids && typeof rawMids === 'object') {
          const mids = Object.keys(rawMids);
          if (mids.length > 0) {
            groupContacts = await client.base.talk.getContacts({ mids });
            groupContactsCache.set(targetChat.mid, { data: groupContacts, expiresAt: Date.now() + CHAT_CACHE_TTL_MS });
          }
        }
      } catch (e) {
        console.warn('[SecondaryBot] 取得群組成員聯絡資訊略過:', e.message);
      }
    }

    for (const m of options.mentions) {
      if (m.all) {
        mentionees.push({ S: String(m.start || 0), E: String(m.end || 4), A: "1" });
      } else {
        const targetMid = String(m.mid || '').trim().toLowerCase();
        const targetName = String(m.name || options.mentionName || '').trim();
        const matchResult = matchGroupMember(groupContacts, targetName, targetMid);

        if (matchResult) {
          const matchedMid = matchResult.mid;
          if (matchResult.method !== 'direct_mid') {
            console.log(`[SecondaryBot] 成功智慧比對 (${matchResult.method})「${targetName}」-> ${matchedMid} (${matchResult.displayName})`);
          }

          let s = Number(m.start);
          let e = Number(m.end);
          if (isNaN(s) || isNaN(e) || s < 0 || e > cleanMsg.length || e <= s || !cleanMsg.slice(s, e).startsWith('@')) {
            const cleanName = targetName.replace(/^[0-9\s號]+/, '').trim();
            const searchCandidates = [`@${targetName}`, `@${cleanName}`];
            let foundIdx = -1;
            let tagLen = 0;
            for (const cand of searchCandidates) {
              if (!cand || cand === '@') continue;
              const idx = cleanMsg.indexOf(cand);
              if (idx !== -1) {
                foundIdx = idx;
                tagLen = cand.length;
                break;
              }
            }
            if (foundIdx !== -1) {
              s = foundIdx;
              e = foundIdx + tagLen;
            }
          }

          if (s >= 0 && e > s && e <= cleanMsg.length && cleanMsg.slice(s, e).startsWith('@')) {
            mentionees.push({ S: String(s), E: String(e), M: matchedMid });
          } else {
            console.warn(`[SecondaryBot] 標記區間 [${s}, ${e}) 未以 @ 開頭，略過 MENTION metadata 防護崩潰`);
          }
        } else {
          console.warn(`[SecondaryBot] 無法在群組中比對到成員「${targetName || targetMid}」，保留純文字標註`);
        }
      }
    }

    if (mentionees.length > 0) {
      contentMetadata = { MENTION: JSON.stringify({ MENTIONEES: mentionees }) };
    }
  }

  if (options.dryRun) {
    return {
      success: true,
      dryRun: true,
      chatId: targetChat.mid,
      chatName: targetChat.name || targetChat.raw?.chatName,
      message: cleanMsg,
      mentionees,
      contentMetadata,
    };
  }

  // 隨機化：發送前延遲 (500-2000ms) 模擬人類思考/打字
  const preSendDelay = 500 + Math.random() * 1500;
  await new Promise(r => setTimeout(r, preSendDelay));

  // 隨機化：使用訊息變體
  const variantMsg = options.useVariant !== false ? pickMessageVariant() : cleanMsg;

  console.log(`[SecondaryBot] 找到群組: "${targetChat.name || targetChat.mid}"，發送訊息: "${variantMsg}"`);
  const sent = await client.base.talk.sendMessage({
    to: targetChat.mid,
    text: variantMsg,
    e2ee: false,
    contentMetadata,
  });

  lastSentSecBotTime = Date.now();
  lastSentSecBotKey = sendKey;
  const msgId = sent && sent.id;
  console.log(`[SecondaryBot] 發送成功 (ID: ${msgId || '未知'}): "${variantMsg}" -> "${targetChat.name || targetChat.mid}"`);

  // 隨機化：unsend 延遲抖動 (2-4 秒)
  if (options.unsendAfterMs && msgId) {
    const baseDelay = parseInt(options.unsendAfterMs, 10) || 2500;
    const unsendDelay = baseDelay + Math.random() * 1500;
    setTimeout(() => {
      unsendSecondaryBotMessage(msgId).catch(() => {});
    }, unsendDelay);
  }

  return {
    success: true,
    messageId: msgId,
    chatId: targetChat.mid,
    chatName: targetChat.name || targetChat.raw?.chatName,
    message: variantMsg,
  };
}

// ============================================
// 觸發課表：使用隨機化發送
// ============================================
async function resolveSecondaryBotTarget(explicitTarget = '') {
  let target = String(explicitTarget || '').trim();
  if (!target) {
    target = String((await getSetting('line_group_id')) || '').trim();
  }
  if (!target) {
    const defaultGroup = await db.get('SELECT group_name, group_id FROM line_groups WHERE (group_name IS NOT NULL OR group_id IS NOT NULL) ORDER BY updated_at DESC LIMIT 1');
    if (defaultGroup) {
      target = defaultGroup.group_name || defaultGroup.group_id || '';
    }
  }
  return String(target || '').trim();
}

async function triggerScheduleViaSecondaryBot(options = {}) {
  const force = typeof options === 'boolean' ? options : !!(options && options.force);
  const explicitTarget = typeof options === 'string' ? options : (options && options.target);

  const isEnabled = (await getSetting('secondary_bot_enabled')) === '1';
  if (!isEnabled && !force) {
    return { skipped: true, reason: 'secondary_bot_disabled' };
  }

  const target = await resolveSecondaryBotTarget(explicitTarget);
  if (!target) {
    throw new Error('未設定推播目標群組，請先於管理後台選擇「推播目標群組」');
  }

  const shouldUnsend = options.unsend !== false;
  const baseUnsendMs = options.unsendAfterMs || 2500;
  const unsendAfterMs = shouldUnsend ? baseUnsendMs + Math.random() * 1500 : null;

  console.log(`[SecondaryBot] 觸發課表：透過副帳號向「${target}」發送觸發指令 (自動收回: ${shouldUnsend ? Math.round(unsendAfterMs) + 'ms' : '否'})...`);
  const result = await sendViaSecondaryBot(target, '/課表', { unsendAfterMs, useVariant: true });
  return { success: true, target, unsendAfterMs, result };
}

async function getSecondaryBotJoinedGroups() {
  const chats = await withSecondaryBotAuthRetry(c => c.fetchJoinedChats());
  return chats.map(c => ({
    id: c.mid,
    name: c.name || c.raw?.chatName || c.mid,
  })).filter(g => Boolean(g.id && g.name));
}

// 成員名稱正規化
function normalizeMemberName(name) {
  const raw = String(name || '').trim();
  if (!raw) return '';
  return raw
    .replace(/^[0-9\s號.\-]+/, '')
    .replace(/[\s號.\-0-9]+$/, '')
    .replace(/\s+/g, '')
    .toLowerCase();
}

function matchGroupMember(groupContacts, targetName, targetMid) {
  if (!Array.isArray(groupContacts) || groupContacts.length === 0) return null;
  const cleanMid = String(targetMid || '').trim().toLowerCase();
  const cleanName = String(targetName || '').trim();

  if (cleanMid) {
    const byMid = groupContacts.find(c => c.mid && c.mid.toLowerCase() === cleanMid);
    if (byMid) return { mid: byMid.mid.toLowerCase(), displayName: byMid.displayName, method: 'direct_mid' };
  }

  if (!cleanName) return null;
  const prefixStripped = cleanName.replace(/^[0-9\s號]+/, '').trim();

  let found = groupContacts.find(c => {
    const dName = (c.displayName || '').trim();
    return dName && (dName === cleanName || (prefixStripped && dName === prefixStripped));
  });
  if (found) return { mid: found.mid.toLowerCase(), displayName: found.displayName, method: 'exact_name' };

  const normTarget = normalizeMemberName(cleanName);
  if (normTarget) {
    found = groupContacts.find(c => {
      const normContact = normalizeMemberName(c.displayName);
      return normContact && normContact === normTarget;
    });
    if (found) return { mid: found.mid.toLowerCase(), displayName: found.displayName, method: 'normalized_name' };
  }

  if (normTarget && normTarget.length >= 2) {
    found = groupContacts.find(c => {
      const normContact = normalizeMemberName(c.displayName);
      if (!normContact || normContact.length < 2) return false;
      return normContact.includes(normTarget) || normTarget.includes(normContact);
    });
    if (found) return { mid: found.mid.toLowerCase(), displayName: found.displayName, method: 'partial_name' };
  }

  return null;
}

module.exports = {
  initSecondaryBot,
  checkSecondaryBotStatus,
  startSecondaryBotQrLogin,
  getSecondaryBotQrStatus,
  logoutSecondaryBot,
  sendViaSecondaryBot,
  triggerScheduleViaSecondaryBot,
  getSecondaryBotJoinedGroups,
  unsendSecondaryBotMessage,
  normalizeMemberName,
  matchGroupMember,
  resolveSecondaryBotTarget,
  DbSettingsStorage,
  dbStorage,
  persistSecondaryBotCredentials,
  refreshSecondaryBotTokenIfNeeded,
  ensureSecondaryBotClient,
  stopKeepAliveTimer,
  DEVICE_PROFILE,
};