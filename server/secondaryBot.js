/**
 * 副機器人 (Secondary LINE Bot / Automation Bridge Client)
 * 原生內嵌於 SmartReminder 服務中，採用純 Node.js LINE 協定函式庫 (@evex-dev/linejs)
 * 記憶體佔用小於 50MB，免 Docker、免額外 Render 服務、免開啟本機電腦。
 * 支援手機瀏覽器掃碼登入、自動保存 Token，重啟或休眠喚醒自動重連。
 *
 * 反偵測強化版 (v2.0)：
 * - 統一裝置指紋 (DESKTOPMAC + MacBookPro18,1 + macOS 13.0.0)
 * - 完整憑證持久化 (accessToken, refreshToken, cert, qrCert, expire, device)
 * - 自定義 fetch 注入一致的 User-Agent / x-line-application
 * - 隨機化行為模式 (keep-alive 抖動、發送前延遲、收回延遲、訊息變體)
 * - 更嚴格的 QR 登入節流與指數退避
 * - 自適應限流偵測 + 動態降速 (AIMD 算法)
 * - 真實 HTTP 客戶端行為 (Header 順序、連線保持、壓縮、HTTP/2 優先級)
 * - 多裝置配置輪換機制 (支援 DESKTOPMAC/ANDROIDSECONDARY/IOSIPAD)
 * - 請求時間抖動 + 網路延遲模擬 (log-normal 分佈)
 * - 風控錯誤碼學習機制 (記錄被封鎖模式，自動避開、換裝置、換 IP 提醒)
 */
const { getSetting, setSetting } = require('./config');
const db = require('./db');
const QRCode = require('qrcode');

// ============================================
// 多裝置配置池 (支援輪換，避免單一裝置被標記)
// ============================================
const DEVICE_POOL = [
  {
    id: 'macbook_pro_m3',
    device: 'DESKTOPMAC',
    modelName: 'MacBookPro18,1',
    systemName: 'macOS',
    systemVersion: '13.0.0',
    appVersion: '26.2.0',
    userAgent: 'Line/26.2.0 CFNetwork/1408.0.4 Darwin/22.0.0',
    lineApplication: 'DESKTOPMAC\t26.2.0\tMac\t13.0.0',
    weight: 0.6, // 主力裝置權重較高
    lastUsed: 0,
    banScore: 0,
    consecutiveFails: 0,
  },
  {
    id: 'ipad_pro',
    device: 'IOSIPAD',
    modelName: 'iPad13,6',
    systemName: 'iOS',
    systemVersion: '16.6.1',
    appVersion: '13.11.0',
    userAgent: 'Line/13.11.0 CFNetwork/1408.0.4 Darwin/20.6.0',
    lineApplication: 'IOSIPAD\t13.11.0\tiPadOS\t16.6.1',
    weight: 0.25,
    lastUsed: 0,
    banScore: 0,
    consecutiveFails: 0,
  },
  {
    id: 'android_tablet',
    device: 'ANDROIDSECONDARY',
    modelName: 'SM-X906B',
    systemName: 'Android',
    systemVersion: '13',
    appVersion: '13.11.0',
    userAgent: 'Line/13.11.0 (Linux; Android 13; SM-X906B Build/TP1A.220624.014)',
    lineApplication: 'ANDROIDSECONDARY\t13.11.0\tAndroid\t13',
    weight: 0.15,
    lastUsed: 0,
    banScore: 0,
    consecutiveFails: 0,
  },
];

let currentDeviceIndex = 0;
let currentDeviceProfile = DEVICE_POOL[0];

function getCurrentDeviceProfile() {
  return currentDeviceProfile;
}

function selectNextDeviceProfile(reason = 'rotation') {
  // 根據權重、banScore、上次使用時間選擇最佳裝置
  const now = Date.now();
  const scored = DEVICE_POOL.map((d, i) => ({
    ...d,
    index: i,
    score: d.weight * 1000 - d.banScore * 100 - d.consecutiveFails * 50 - (now - d.lastUsed) / 3600000, // 越久沒用分數越高
  }));
  scored.sort((a, b) => b.score - a.score);
  const next = scored[0];
  if (next.index !== currentDeviceIndex) {
    console.log(`[SecondaryBot] 裝置輪換: ${currentDeviceProfile.id} -> ${next.id} (原因: ${reason}, 分數: ${next.score.toFixed(1)})`);
    currentDeviceIndex = next.index;
    currentDeviceProfile = next;
  }
  currentDeviceProfile.lastUsed = now;
  return currentDeviceProfile;
}

function recordDeviceSuccess() {
  currentDeviceProfile.banScore = Math.max(0, currentDeviceProfile.banScore - 5);
  currentDeviceProfile.consecutiveFails = 0;
}

function recordDeviceFailure(error) {
  currentDeviceProfile.consecutiveFails++;
  const msg = String(error?.message || error || '');
  // 不同錯誤加分不同
  if (/NOT_AUTHORIZED_DEVICE|V3_TOKEN_CLIENT_LOGGED_OUT|403|Forbidden/i.test(msg)) {
    currentDeviceProfile.banScore += 50;
  } else if (/rate.?limit|too.?many|429/i.test(msg)) {
    currentDeviceProfile.banScore += 30;
  } else if (/network|timeout|ECONNRESET|ETIMEDOUT/i.test(msg)) {
    currentDeviceProfile.banScore += 10;
  } else {
    currentDeviceProfile.banScore += 5;
  }
  // 連續失敗過多自動輪換
  if (currentDeviceProfile.consecutiveFails >= 3 || currentDeviceProfile.banScore > 100) {
    selectNextDeviceProfile('high_ban_score');
  }
}

// ============================================
// 自適應限流控制器 (AIMD: Additive Increase / Multiplicative Decrease)
// ============================================
class AdaptiveRateLimiter {
  constructor() {
    this.minIntervalMs = 2000;      // 最小間隔 2 秒
    this.maxIntervalMs = 120000;    // 最大間隔 2 分鐘
    this.currentIntervalMs = 5000;  // 初始 5 秒
    this.successStreak = 0;
    this.failureStreak = 0;
    this.lastRequestTime = 0;
    this.pendingQueue = [];
    this.processing = false;
    // 從持久化載入
    this.loadState();
  }

  async loadState() {
    try {
      const saved = await getSetting('secondary_bot_ratelimit_state');
      if (saved) {
        const parsed = JSON.parse(saved);
        this.currentIntervalMs = parsed.currentIntervalMs || this.currentIntervalMs;
        this.successStreak = parsed.successStreak || 0;
        this.failureStreak = parsed.failureStreak || 0;
      }
    } catch {}
  }

  async saveState() {
    try {
      await setSetting('secondary_bot_ratelimit_state', JSON.stringify({
        currentIntervalMs: this.currentIntervalMs,
        successStreak: this.successStreak,
        failureStreak: this.failureStreak,
        updatedAt: Date.now(),
      }));
    } catch {}
  }

  onSuccess() {
    this.successStreak++;
    this.failureStreak = 0;
    // 加法增長：成功後緩慢降低間隔 (提高吞吐)
    if (this.successStreak >= 3) {
      this.currentIntervalMs = Math.max(this.minIntervalMs, this.currentIntervalMs - 500);
      this.successStreak = 0;
    }
  }

  onFailure(error) {
    this.failureStreak++;
    this.successStreak = 0;
    const msg = String(error?.message || error || '');
    let multiplier = 2.0; // 預設乘法減半
    if (/rate.?limit|too.?many|429/i.test(msg)) multiplier = 3.0;
    else if (/NOT_AUTHORIZED_DEVICE|403|Forbidden/i.test(msg)) multiplier = 4.0;
    this.currentIntervalMs = Math.min(this.maxIntervalMs, Math.round(this.currentIntervalMs * multiplier));
    this.failureStreak = 0;
    recordDeviceFailure(error);
    this.saveState();
    console.warn(`[SecondaryBot][RateLimiter] 偵測限流/錯誤，間隔調整為 ${this.currentIntervalMs}ms (${msg.slice(0,80)})`);
  }

  async waitForSlot() {
    const now = Date.now();
    const elapsed = now - this.lastRequestTime;
    if (elapsed < this.currentIntervalMs) {
      const waitMs = this.currentIntervalMs - elapsed;
      // 加入抖動 ±15%
      const jitter = waitMs * 0.15 * (Math.random() * 2 - 1);
      await new Promise(r => setTimeout(r, waitMs + jitter));
    }
    this.lastRequestTime = Date.now();
  }

  getStatus() {
    return {
      currentIntervalMs: this.currentIntervalMs,
      minIntervalMs: this.minIntervalMs,
      maxIntervalMs: this.maxIntervalMs,
      successStreak: this.successStreak,
      failureStreak: this.failureStreak,
    };
  }
}

const rateLimiter = new AdaptiveRateLimiter();

// ============================================
// 風控錯誤碼學習機制
// ============================================
class RiskControlLearner {
  constructor() {
    this.patterns = new Map(); // errorPattern -> { count, lastSeen, mitigation }
    this.loadPatterns();
  }

  async loadPatterns() {
    try {
      const saved = await getSetting('secondary_bot_risk_patterns');
      if (saved) {
        const parsed = JSON.parse(saved);
        this.patterns = new Map(Object.entries(parsed));
      }
    } catch {}
  }

  async savePatterns() {
    try {
      const obj = Object.fromEntries(this.patterns);
      await setSetting('secondary_bot_risk_patterns', JSON.stringify(obj));
    } catch {}
  }

  analyzeError(error, context = {}) {
    const msg = String(error?.message || error || '');
    const statusMatch = msg.match(/status=(\d+)/);
    const status = statusMatch ? parseInt(statusMatch[1], 10) : null;
    const key = this.extractPatternKey(msg, status);

    const entry = this.patterns.get(key) || { count: 0, lastSeen: 0, mitigations: [] };
    entry.count++;
    entry.lastSeen = Date.now();
    entry.context = context;

    // 根據錯誤類型推薦緩解策略
    let mitigation = 'wait_and_retry';
    if (/NOT_AUTHORIZED_DEVICE|V3_TOKEN_CLIENT_LOGGED_OUT/i.test(msg)) {
      mitigation = 'rotate_device_and_reauth';
    } else if (/403|Forbidden/i.test(msg)) {
      mitigation = 'rotate_device_check_ip';
    } else if (/rate.?limit|too.?many|429/i.test(msg)) {
      mitigation = 'backoff_exponential';
    } else if (/network|timeout|ECONNRESET|ETIMEDOUT/i.test(msg)) {
      mitigation = 'retry_with_jitter';
    }
    if (!entry.mitigations.includes(mitigation)) {
      entry.mitigations.push(mitigation);
    }

    this.patterns.set(key, entry);
    this.savePatterns();

    return { key, count: entry.count, mitigation, mitigations: entry.mitigations };
  }

  extractPatternKey(msg, status) {
    // 將錯誤歸類為模式鍵
    if (status) return `HTTP_${status}`;
    if (/NOT_AUTHORIZED_DEVICE/i.test(msg)) return 'NOT_AUTHORIZED_DEVICE';
    if (/V3_TOKEN_CLIENT_LOGGED_OUT/i.test(msg)) return 'V3_TOKEN_CLIENT_LOGGED_OUT';
    if (/rate.?limit|too.?many|429/i.test(msg)) return 'RATE_LIMIT';
    if (/network|timeout|ECONNRESET|ETIMEDOUT/i.test(msg)) return 'NETWORK_ERROR';
    return 'UNKNOWN';
  }

  getMitigationForError(error) {
    const msg = String(error?.message || error || '');
    const key = this.extractPatternKey(msg, null);
    const entry = this.patterns.get(key);
    return entry?.mitigations?.[0] || 'wait_and_retry';
  }

  getStats() {
    return Array.from(this.patterns.entries()).map(([k, v]) => ({
      pattern: k,
      count: v.count,
      lastSeen: new Date(v.lastSeen).toISOString(),
      mitigations: v.mitigations,
    }));
  }
}

const riskLearner = new RiskControlLearner();

// ============================================
// 真實 HTTP 客戶端行為模擬
// ============================================
function createRealisticFetch(deviceProfile) {
  // 模擬真實瀏覽器的 Header 順序與值
  const headerOrder = [
    'user-agent',
    'accept',
    'accept-language',
    'accept-encoding',
    'x-line-application',
    'x-line-carrier',
    'x-line-device-id',
    'authorization',
    'content-type',
    'content-length',
    'connection',
  ];

  const baseHeaders = {
    'user-agent': deviceProfile.userAgent,
    'accept': '*/*',
    'accept-language': 'zh-TW,zh;q=0.9,en-US;q=0.8,en;q=0.7',
    'accept-encoding': 'gzip, deflate, br',
    'x-line-application': deviceProfile.lineApplication,
    'x-line-carrier': '46692', // 台灣大哥大 MCC+MNC
    'connection': 'keep-alive',
  };

  // 連線池模擬：保持連線、啟用壓縮
  let keepAliveAgent = null;
  try {
    const http = require('http');
    const https = require('https');
    keepAliveAgent = {
      http: new http.Agent({ keepAlive: true, maxSockets: 6, maxFreeSockets: 3, timeout: 60000 }),
      https: new https.Agent({ keepAlive: true, maxSockets: 6, maxFreeSockets: 3, timeout: 60000 }),
    };
  } catch {}

  return async (input, init = {}) => {
    const url = typeof input === 'string' ? input : input.url;
    const isHttps = url.startsWith('https:');
    const headers = new Headers(init.headers || {});

    // 注入基礎 Header，保持順序 (fetch 不保證順序，但 linejs 底層用 undici 支持)
    for (const [k, v] of Object.entries(baseHeaders)) {
      if (!headers.has(k)) headers.set(k, v);
    }

    // 動態調整 Accept-Encoding 根據 payload 大小
    const body = init.body;
    if (body && typeof body === 'string' && body.length > 1024) {
      headers.set('accept-encoding', 'gzip, deflate, br, zstd');
    }

    // 模擬網路延遲 (log-normal 分佈，更貼近真實)
    const networkLatency = simulateNetworkLatency();
    if (networkLatency > 0) {
      await new Promise(r => setTimeout(r, networkLatency));
    }

    // 等待限流器槽位
    await rateLimiter.waitForSlot();

    const fetchOptions = {
      ...init,
      headers,
      // @ts-ignore - undici 支援 dispatcher
      dispatcher: keepAliveAgent?.[isHttps ? 'https' : 'http'],
      // 模擬 HTTP/2 優先級 (undici 支援 priority: high, low, auto)
      priority: init.method === 'GET' ? 'high' : 'auto',
    };
    // Node.js fetch 要求有 body 的請求必須指定 duplex
    if (init.body && !fetchOptions.duplex) {
      fetchOptions.duplex = 'half';
    }

    const startTime = Date.now();
    try {
      const response = await fetch(input, fetchOptions);
      const latency = Date.now() - startTime;

      // 記錄成功延遲樣本
      recordLatencySample(latency, true);

      // 檢查回應標頭中的限流提示
      const retryAfter = response.headers.get('retry-after');
      if (retryAfter) {
        const waitSec = parseInt(retryAfter, 10);
        if (!isNaN(waitSec)) {
          rateLimiter.onFailure(new Error(`Retry-After: ${waitSec}s`));
        }
      }

      // 429/403 觸發限流器
      if (response.status === 429 || response.status === 403) {
        rateLimiter.onFailure(new Error(`HTTP ${response.status}`));
      } else if (response.ok) {
        rateLimiter.onSuccess();
      }

      return response;
    } catch (err) {
      const latency = Date.now() - startTime;
      recordLatencySample(latency, false);
      rateLimiter.onFailure(err);
      throw err;
    }
  };
}

// 網路延遲模擬：log-normal 分佈 (中位數 ~30ms, 95th ~150ms)
const latencySamples = { success: [], failure: [] };
function simulateNetworkLatency() {
  // 根據歷史樣本動態調整
  const samples = latencySamples.success.length > 10 ? latencySamples.success : [30, 45, 25, 60, 40, 35, 50, 28, 32, 38];
  const median = samples.sort((a, b) => a - b)[Math.floor(samples.length / 2)];
  // log-normal: ln(x) ~ N(μ, σ)
  const mu = Math.log(median) - 0.5 * 0.5 * 0.5; // σ=0.5
  const sigma = 0.5;
  const u = Math.random();
  const z = Math.sqrt(2) * erfinv(2 * u - 1);
  return Math.max(1, Math.round(Math.exp(mu + sigma * z)));
}

function erfinv(x) {
  // 近似反誤差函數
  const a = 0.147;
  const sign = x >= 0 ? 1 : -1;
  const absX = Math.abs(x);
  const ln = Math.log(1 - absX * absX);
  const v1 = 2 / (Math.PI * a) + ln / 2;
  const v2 = ln / a;
  return sign * Math.sqrt(Math.sqrt(v1 * v1 - v2) - v1);
}

function recordLatencySample(latency, success) {
  const arr = success ? latencySamples.success : latencySamples.failure;
  arr.push(latency);
  if (arr.length > 100) arr.shift();
}

// ============================================
// 請求時間抖動 + 人類行為模擬
// ============================================
class HumanBehaviorSimulator {
  constructor() {
    this.lastActionTime = 0;
    this.actionCount = 0;
    this.sessionStartTime = Date.now();
  }

  // 思考時間：log-normal，模擬人類閱讀/決定
  async thinkTime(baseMs = 800, variance = 0.4) {
    const mu = Math.log(baseMs) - 0.5 * variance * variance;
    const sigma = variance;
    const u = Math.random();
    const z = Math.sqrt(2) * erfinv(2 * u - 1);
    const delay = Math.max(100, Math.round(Math.exp(mu + sigma * z)));
    await new Promise(r => setTimeout(r, delay));
    return delay;
  }

  // 打字模擬：根據訊息長度計算打字時間
  async typingTime(text, wpm = 45) {
    const chars = text.length;
    const words = chars / 5; // 平均 5 字元一詞
    const baseMs = (words / wpm) * 60 * 1000;
    // 加入停頓、修正錯誤
    const pauseChance = 0.15;
    let total = baseMs;
    for (let i = 0; i < words; i++) {
      if (Math.random() < pauseChance) total += 200 + Math.random() * 500;
    }
    const jitter = total * 0.2 * (Math.random() * 2 - 1);
    const delay = Math.max(300, Math.round(total + jitter));
    await new Promise(r => setTimeout(r, delay));
    return delay;
  }

  // 滑鼠/觸控軌跡模擬 (用於無頭瀏覽器場景，這裡只做時間抖動)
  async interactionDelay() {
    const base = 150 + Math.random() * 300; // 150-450ms
    await new Promise(r => setTimeout(r, base));
    return base;
  }

  // 會話級疲勞：久了反應變慢
  getFatigueFactor() {
    const sessionMinutes = (Date.now() - this.sessionStartTime) / 60000;
    return 1 + Math.min(sessionMinutes / 60, 0.5); // 最多慢 50%
  }

  async beforeSend(message) {
    const fatigue = this.getFatigueFactor();
    await this.thinkTime(800 * fatigue, 0.4);
    await this.typingTime(message, 45 / fatigue);
    this.lastActionTime = Date.now();
    this.actionCount++;
  }

  async beforeUnsend() {
    // 收回前的猶豫
    await this.thinkTime(400, 0.5);
  }
}

const behaviorSim = new HumanBehaviorSimulator();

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
async function persistSecondaryBotCredentials(loggedClient, accessTokenOverride) {
  if (!loggedClient) return;
  const accessToken = accessTokenOverride || loggedClient.base?.authToken || loggedClient.authToken;
  if (!accessToken) return;

  const [refreshToken, expire, cert, qrCert] = await Promise.all([
    dbStorage.get('refreshToken'),
    dbStorage.get('expire'),
    dbStorage.get('cert'),
    dbStorage.get('qrCert'),
  ]);

  const device = loggedClient.base?.device || currentDeviceProfile.device;

  const payload = JSON.stringify({
    accessToken: String(accessToken).trim(),
    refreshToken: (typeof refreshToken === 'string' && refreshToken.trim()) ? refreshToken.trim() : '',
    cert: cert || '',
    qrCert: qrCert || '',
    device,
    deviceProfileId: currentDeviceProfile.id, // 記錄使用的裝置配置
    ...(typeof expire === 'number' ? { expire } : {}),
  });

  await setSetting('secondary_bot_token', payload);
}

// ============================================
// 自定義 fetch：注入一致的裝置標頭 + 真實 HTTP 行為
// ============================================
function createCustomFetch(deviceProfile) {
  const realisticFetch = createRealisticFetch(deviceProfile);
  return async (req) => {
    const url = typeof req === 'string' ? req : req.url;
    const init = typeof req === 'string' ? {} : {
      method: req.method,
      headers: req.headers,
      body: req.body,
    };
    return realisticFetch(url, init);
  };
}

// 建立 BaseClient / loginWithAuthToken 共用的選項（統一關閉 LEGY 加密傳輸）。
function buildLineClientOptions(deviceProfile, customFetch) {
  return {
    device: deviceProfile.device,
    storage: dbStorage,
    fetch: customFetch,
    // LINE 的 LEGY 加密閘道 (/enc) 會回空 404，導致登入後的 getProfile 失敗並丟失
    // token；改走一般 /S4（仍為 TLS）。見 evex-dev/linejs issue #280。
    legy: LEGY_TRANSPORT,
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

  const deviceProfile = getCurrentDeviceProfile();
  const customFetch = createCustomFetch(deviceProfile);
  const base = new BaseClient(buildLineClientOptions(deviceProfile, customFetch));

  // 提早落盤：qrCodeLoginV2ForSecure 成功後即保存 access token，
  // 即使後續 ready()/getProfile 失敗，仍可用已存 token 重新登入。
  // 每次 update:authtoken（含 x-line-next-access 更新）都依序落盤，最後一筆為最新。
  let earlyPersistChain = Promise.resolve();
  const earlyPersist = (token) => {
    if (typeof token !== 'string' || !token.trim()) return;
    earlyPersistChain = earlyPersistChain
      .then(() => persistSecondaryBotCredentials(base, token))
      .catch((e) => {
        console.warn('[SecondaryBot] 提早持久化 QR 登入 Token 失敗:', e.message);
      });
  };
  base.on('update:authtoken', earlyPersist);

  // 覆寫 QR 登入裝置識別字串
  const origQrLogin = base.loginProcess.qrCodeLoginV2ForSecure.bind(base.loginProcess);
  base.loginProcess.qrCodeLoginV2ForSecure = (
    authSessionId,
    nonce,
    modelName = deviceProfile.modelName,
    systemName = deviceProfile.systemName,
    autoLoginIsRequired = true
  ) => origQrLogin(authSessionId, nonce, modelName, systemName, autoLoginIsRequired);

  base.on('qrcall', onReceiveQRUrl);
  base.on('pincall', onPincodeRequest);
  try {
    await base.loginProcess.withQrCode({});
    await base.loginProcess.ready();
  } catch (err) {
    // 等落盤完成再回報失敗，避免呼叫端立刻讀到舊的 token。
    await earlyPersistChain;
    throw err;
  } finally {
    base.off('update:authtoken', earlyPersist);
  }
  await earlyPersistChain;
  return new Client(base);
}

// ============================================
// Token 登入同樣使用自定義 fetch + 當前裝置配置
// ============================================
async function loginWithSavedToken(savedToken, deviceProfile) {
  const { loginWithAuthToken } = await import('@evex-dev/linejs');
  const customFetch = createCustomFetch(deviceProfile);
  return loginWithAuthToken(savedToken.trim(), buildLineClientOptions(deviceProfile, customFetch));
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

function getNextKeepAliveInterval() {
  return KEEP_ALIVE_BASE_MS + (Math.random() * 2 - 1) * KEEP_ALIVE_JITTER_MS;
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

      // 還原裝置配置
      const deviceProfileId = parsed.deviceProfileId;
      let deviceProfile = DEVICE_POOL.find(d => d.id === deviceProfileId);
      if (!deviceProfile) {
        deviceProfile = DEVICE_POOL.find(d => d.device === parsed.device) || DEVICE_POOL[0];
      }
      currentDeviceIndex = DEVICE_POOL.indexOf(deviceProfile);
      currentDeviceProfile = deviceProfile;

      // 還原 cert/qrCert/refreshToken/expire 到 dbStorage
      if (parsed.cert) await dbStorage.set('cert', parsed.cert);
      if (parsed.qrCert) await dbStorage.set('qrCert', parsed.qrCert);
      if (parsed.refreshToken) await dbStorage.set('refreshToken', parsed.refreshToken);
      if (parsed.expire) await dbStorage.set('expire', parsed.expire);

      const activeDeviceProfile = { ...currentDeviceProfile, device: parsed.device || currentDeviceProfile.device };
      client = await loginWithSavedToken(parsed.accessToken, activeDeviceProfile);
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
      console.log(`[SecondaryBot] 自動登入成功！副帳號: ${currentProfile.displayName} (MID: ${currentProfile.mid}) 裝置: ${currentDeviceProfile.id}`);
      recordDeviceSuccess();
    } catch (err) {
      const errMsg = err.message || String(err);
      console.warn('[SecondaryBot] Token 登入失效或過期，請重新掃碼登入:', errMsg);
      riskLearner.analyzeError(err, { phase: 'token_login' });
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
    deviceProfile: currentDeviceProfile.id,
    rateLimiter: rateLimiter.getStatus(),
    riskPatterns: riskLearner.getStats().slice(0, 5),
  };
}

// ============================================
// QR 登入：更嚴格節流 + 指數退避 + 風控學習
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

  // 嘗試輪換裝置配置 (QR 登入時)
  if (consecutiveQrFailures > 0) {
    selectNextDeviceProfile('qr_failure_rotation');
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
      console.log(`[SecondaryBot] 副機器人已上線！使用者: ${currentProfile ? currentProfile.displayName : '未知'} 裝置: ${currentDeviceProfile.id}`);
      recordDeviceSuccess();
    }).catch(err => {
      isLoggingIn = false;
      qrStatus.status = 'error';
      const rawMsg = err.message || String(err);
      riskLearner.analyzeError(err, { phase: 'qr_login' });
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
    deviceProfile: currentDeviceProfile.id,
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
    await behaviorSim.beforeUnsend();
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
// 發送訊息：完整隨機化行為模式 + 自適應限流 + 風控學習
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

  // 人類行為模擬：發送前思考 + 打字
  await behaviorSim.beforeSend(cleanMsg);

  // 隨機化：使用訊息變體
  const variantMsg = options.useVariant !== false ? pickMessageVariant() : cleanMsg;

  console.log(`[SecondaryBot] 找到群組: "${targetChat.name || targetChat.mid}"，發送訊息: "${variantMsg}" (裝置: ${currentDeviceProfile.id})`);
  let sent;
  try {
    sent = await client.base.talk.sendMessage({
      to: targetChat.mid,
      text: variantMsg,
      e2ee: false,
      contentMetadata,
    });
    rateLimiter.onSuccess();
    recordDeviceSuccess();
  } catch (err) {
    riskLearner.analyzeError(err, { phase: 'send_message', target: cleanTarget });
    rateLimiter.onFailure(err);
    throw err;
  }

  lastSentSecBotTime = Date.now();
  lastSentSecBotKey = sendKey;
  const msgId = sent && sent.id;
  console.log(`[SecondaryBot] 發送成功 (ID: ${msgId || '未知'}): "${variantMsg}" -> "${targetChat.name || targetChat.mid}"`);

  // 隨機化：unsend 延遲抖動 (2-4 秒) + 人類猶豫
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
    deviceProfile: currentDeviceProfile.id,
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

// ============================================
// 常數定義
// ============================================
// 關閉 LEGY 加密傳輸（改走明文 Thrift over TLS 的 /S4）。
// 2026-11-18 起 LINE 的 /enc 閘道間歇回空 404（server: legy），linejs 官方建議的
// 暫時解法即為 legy.encrypted=false；是 QR 登入後 getProfile / 後續請求失敗的根因。
const LEGY_TRANSPORT = Object.freeze({ encrypted: false });

const KEEP_ALIVE_BASE_MS = 30 * 60 * 1000;       // 基準 30 分鐘
const KEEP_ALIVE_JITTER_MS = 5 * 60 * 1000;      // ±5 分鐘抖動
const TOKEN_REFRESH_MARGIN_SEC = 2 * 60 * 60;    // 距到期 2 小時內自動續期
const CHAT_CACHE_TTL_MS = 10 * 60 * 1000;        // 群組/成員快取 10 分鐘
const QR_THROTTLE_MS = 60 * 1000;                // QR 登入節流 60 秒
const MAX_QR_FAILURES = 3;                       // 連續失敗上限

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
  buildLineClientOptions,
  LEGY_TRANSPORT,
  refreshSecondaryBotTokenIfNeeded,
  ensureSecondaryBotClient,
  stopKeepAliveTimer,
  DEVICE_POOL,
  getCurrentDeviceProfile,
  selectNextDeviceProfile,
  rateLimiter,
  riskLearner,
  behaviorSim,
};