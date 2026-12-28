/**
 * 副機器人 (Secondary LINE Bot / Automation Bridge Client)
 * 原生內嵌於 SmartReminder 服務中，採用純 Node.js LINE 協定函式庫 (@evex-dev/linejs)
 * 記憶體佔用小於 50MB，免 Docker、免額外 Render 服務、免開啟本機電腦。
 * 支援手機瀏覽器掃碼登入、自動保存 Token，重啟或休眠喚醒自動重連。
 *
 * 反偵測強化版 (v2.0)：
 * - 固定裝置指紋：永久釘選 Android「追加裝置」槽位 (ANDROIDSECONDARY + SM-X906B + Android OS 16)
 *   不輪換、不切換：DESKTOPMAC 會與官方 LINE 電腦版競爭同一個桌面版槽位而互相踢出，
 *   IOSIPAD 會與真實 iPad 互踢；ANDROIDSECONDARY 是獨立槽位，可與官方電腦版共存。
 * - 完整憑證持久化 (accessToken, refreshToken, cert, qrCert, expire, device)
 * - 自定義 fetch 注入一致的 User-Agent / x-line-application
 * - 隨機化行為模式 (keep-alive 抖動、發送前延遲、收回延遲、訊息變體)
 * - 更嚴格的 QR 登入節流與指數退避
 * - 自適應限流偵測 + 動態降速 (AIMD 算法)
 * - 真實 HTTP 客戶端行為 (Header 順序、連線保持、壓縮、HTTP/2 優先級)
 * - 請求時間抖動 + 網路延遲模擬 (log-normal 分佈)
 * - 風控錯誤碼學習機制 (記錄被封鎖模式，自動避開、降速、換 IP 提醒)
 */
const { getSetting, setSetting, flushPendingSetting, hasPendingSettingWrite } = require('./config');
const db = require('./db');
const instanceLease = require('./instanceLease');
const QRCode = require('qrcode');

// ============================================
// 固定裝置配置：Android 追加裝置 (ANDROIDSECONDARY)
// 永久釘選單一不衝突槽位，永不輪換（DESKTOPMAC 與官方電腦版共用同一桌面槽位會互踢，
// IOSIPAD 會與真實 iPad 互踢；ANDROIDSECONDARY 可與官方電腦版共存）。
// ============================================
const FIXED_DEVICE_PROFILE = {
  id: 'android_secondary',
  device: 'ANDROIDSECONDARY',
  modelName: 'SM-X906B',
  systemName: 'Android OS',
  systemVersion: '16',
  appVersion: '26.6.2',
  userAgent: 'Line/26.6.2',
  lineApplication: 'ANDROIDSECONDARY\t26.6.2\tAndroid OS\t16',
  lastUsed: 0,
  banScore: 0,
  consecutiveFails: 0,
};

const LEGACY_DEVICE_ERROR = '副機器人已改為固定使用 Android 追加裝置（ANDROIDSECONDARY）登入，避免與官方電腦版競爭桌面版槽位而互相踢下線。偵測到非 ANDROIDSECONDARY 的舊版登入憑證，已清除舊登入狀態，請管理員重新掃碼登入一次。';

let currentDeviceProfile = FIXED_DEVICE_PROFILE;

function getCurrentDeviceProfile() {
  return currentDeviceProfile;
}

function recordDeviceSuccess() {
  currentDeviceProfile.banScore = Math.max(0, currentDeviceProfile.banScore - 5);
  currentDeviceProfile.consecutiveFails = 0;
}

function recordDeviceFailure(error) {
  currentDeviceProfile.consecutiveFails++;
  const msg = String(error?.message || error || '');
  // 不同錯誤加分不同（LINE 帳號限制與憑證失效同等嚴重，列為裝置高風險）
  if (isLineRestrictionError(error) || isCredentialRevokedError(error) || /NOT_AUTHORIZED_DEVICE|V3_TOKEN_CLIENT_LOGGED_OUT|403|Forbidden/i.test(msg)) {
    currentDeviceProfile.banScore += 50;
  } else if (/rate.?limit|too.?many|429/i.test(msg)) {
    currentDeviceProfile.banScore += 30;
  } else if (/network|timeout|ECONNRESET|ETIMEDOUT/i.test(msg)) {
    currentDeviceProfile.banScore += 10;
  } else {
    currentDeviceProfile.banScore += 5;
  }
  // 固定裝置槽位：無論失敗次數或 banScore 多高都永不切換裝置，僅記錄診斷資訊。
  if (currentDeviceProfile.consecutiveFails >= 3 || currentDeviceProfile.banScore > 100) {
    console.warn(`[SecondaryBot] 固定裝置 ${currentDeviceProfile.id} 失敗/風險分數偏高（consecutiveFails=${currentDeviceProfile.consecutiveFails}, banScore=${currentDeviceProfile.banScore}），維持 ANDROIDSECONDARY 不切換 (${msg.slice(0, 80)})`);
  }
}

// ============================================
// 自適應限流控制器 (AIMD: Additive Increase / Multiplicative Decrease)
// ============================================
class AdaptiveRateLimiter {
  constructor() {
    this.minIntervalMs = 2000;      // 最小間隔 2 秒
    this.maxIntervalMs = 120000;    // 最大間隔 2 分鐘
    // 程序啟動一律從 5000ms 開始，不還原任何持久化狀態（舊版 D1 膨脹值不可影響行為）。
    this.currentIntervalMs = 5000;
    this.successStreak = 0;
    this.failureStreak = 0;
    this.lastRequestTime = 0;
    // 單調遞增的槽位預約時間：併發呼叫在 await 前就同步預約下一個槽位，避免同時衝出突發請求。
    this.nextSlotAt = 0;
  }

  onSuccess() {
    this.successStreak++;
    this.failureStreak = 0;
    // 每次成功都朝 minIntervalMs 衰減（乘性減少，floor 到最小間隔）。
    this.currentIntervalMs = Math.max(this.minIntervalMs, Math.round(this.currentIntervalMs * 0.75));
  }

  onFailure(error) {
    const msg = String(error?.message || error || '');
    const status = Number(error?.status ?? error?.data?.status);
    // 只認真正的限流訊號（結構化 status=429、明確的 rate limit 字樣或 status=429 文字）；
    // 不可用裸的 "429" 子字串，否則 request-id / header 含 429 會誤判。
    const rateLimited = status === 429
      || /rate.?limit|too.?many|retry-after/i.test(msg)
      || /(?:^|[\s(=])(?:http\s*)?(?:status\s*[=:]?\s*)?429(?=$|[\s),;])/i.test(msg);
    if (!rateLimited) {
      // 403 / 裝置未授權 / LINE 帳號限制仍要計入裝置失敗（僅供風險診斷，固定裝置不輪換），但不得改變 interval。
      if (isLineRestrictionError(error) || /NOT_AUTHORIZED_DEVICE|(?:^|\s)403(?:\s|$)|HTTP\s*403\b|Forbidden/i.test(msg)) {
        recordDeviceFailure(error);
      }
      return;
    }
    this.failureStreak++;
    this.successStreak = 0;
    this.currentIntervalMs = Math.min(this.maxIntervalMs, Math.round(this.currentIntervalMs * 2));
    recordDeviceFailure(error);
    console.warn(`[SecondaryBot][RateLimiter] 偵測限流/錯誤，間隔調整為 ${this.currentIntervalMs}ms (${msg.slice(0,80)})`);
  }

  async waitForSlot(maxWaitMs = 5000) {
    // 單次等待上限為 maxWaitMs：interval 再大也不得超過，避免 bridge 請求逾時。
    const cap = Number.isFinite(maxWaitMs) && maxWaitMs > 0 ? maxWaitMs : 0;
    const now = Date.now();
    // 同步預約本次槽位（兼顧直接設定 lastRequestTime 的舊呼叫端/測試）：
    const baseNext = Math.max(
      this.nextSlotAt,
      this.lastRequestTime > 0 ? this.lastRequestTime + this.currentIntervalMs : 0
    );
    const needed = baseNext - now;
    let waitMs = 0;
    if (cap > 0 && needed > 0) {
      const baseWait = Math.min(needed, cap);
      // 加入抖動 ±15%，但總等待（含 jitter）不超過 maxWaitMs 與 needed。
      const jitter = baseWait * 0.15 * (Math.random() * 2 - 1);
      waitMs = Math.max(0, Math.min(cap, needed, baseWait + jitter));
    }
    const scheduledAt = now + waitMs;
    this.nextSlotAt = Math.max(this.nextSlotAt, scheduledAt) + this.currentIntervalMs;
    if (waitMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, waitMs));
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
const MAX_RISK_PATTERNS = 100;
const RISK_SAVE_DEBOUNCE_MS = 2000;

class RiskControlLearner {
  constructor() {
    this.patterns = new Map(); // errorPattern -> { count, lastSeen, mitigation }
    this.saveTimer = null;
    this.loadPatterns();
  }

  _trimPatterns() {
    while (this.patterns.size > MAX_RISK_PATTERNS) {
      const oldestKey = this.patterns.keys().next().value;
      if (oldestKey === undefined) break;
      this.patterns.delete(oldestKey);
    }
  }

  async loadPatterns() {
    try {
      const saved = await getSetting('secondary_bot_risk_patterns');
      if (saved) {
        const parsed = JSON.parse(saved);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          this.patterns = new Map(Object.entries(parsed));
          this._trimPatterns();
        }
      }
    } catch {}
  }

  async savePatterns() {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    try {
      this._trimPatterns();
      const obj = Object.fromEntries(this.patterns);
      await setSetting('secondary_bot_risk_patterns', JSON.stringify(obj));
    } catch {}
  }

  scheduleSavePatterns() {
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      void this.savePatterns();
    }, RISK_SAVE_DEBOUNCE_MS);
    if (typeof this.saveTimer.unref === 'function') {
      this.saveTimer.unref();
    }
  }

  analyzeError(error, context = {}) {
    const msg = String(error?.message || error || '');
    const statusMatch = msg.match(/status=(\d+)/);
    const status = statusMatch ? parseInt(statusMatch[1], 10) : null;
    const key = this.extractPatternKey(msg, status, error);

    const entry = this.patterns.get(key) || { count: 0, lastSeen: 0, mitigations: [] };
    entry.count++;
    entry.lastSeen = Date.now();
    entry.context = context;

    // 根據錯誤類型推薦緩解策略
    let mitigation = 'wait_and_retry';
    if (isLineRestrictionError(error) || getLineRestrictionCodeFromText(msg)) {
      mitigation = 'halt_and_wait_manual_reauth';
    } else if (/NOT_AUTHORIZED_DEVICE|V3_TOKEN_CLIENT_LOGGED_OUT/i.test(msg)) {
      // 裝置槽固定為 ANDROIDSECONDARY，不再輪換；工作階段失效只能重新掃碼。
      mitigation = 'reauth_pinned_device';
    } else if (/403|Forbidden/i.test(msg)) {
      mitigation = 'check_network_and_reauth';
    } else if (/rate.?limit|too.?many|429/i.test(msg)) {
      mitigation = 'backoff_exponential';
    } else if (/network|timeout|ECONNRESET|ETIMEDOUT/i.test(msg)) {
      mitigation = 'retry_with_jitter';
    }
    if (!entry.mitigations.includes(mitigation)) {
      entry.mitigations.push(mitigation);
    }

    // Refresh insertion order for LRU eviction.
    this.patterns.delete(key);
    this.patterns.set(key, entry);
    this._trimPatterns();
    this.scheduleSavePatterns();

    return { key, count: entry.count, mitigation, mitigations: entry.mitigations };
  }

  extractPatternKey(msg, status, error) {
    // 將錯誤歸類為模式鍵（LINE 帳號限制代碼優先於 HTTP status 分類）
    const restrictionCode = getLineRestrictionCode(error) || getLineRestrictionCodeFromText(msg);
    if (restrictionCode) return restrictionCode;
    if (status) return `HTTP_${status}`;
    if (/NOT_AUTHORIZED_DEVICE/i.test(msg)) return 'NOT_AUTHORIZED_DEVICE';
    if (/V3_TOKEN_CLIENT_LOGGED_OUT/i.test(msg)) return 'V3_TOKEN_CLIENT_LOGGED_OUT';
    if (/rate.?limit|too.?many|429/i.test(msg)) return 'RATE_LIMIT';
    if (/network|timeout|ECONNRESET|ETIMEDOUT/i.test(msg)) return 'NETWORK_ERROR';
    return 'UNKNOWN';
  }

  getMitigationForError(error) {
    const msg = String(error?.message || error || '');
    const key = this.extractPatternKey(msg, null, error);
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
  const baseHeaders = {
    'user-agent': deviceProfile.userAgent,
    'accept': '*/*',
    'accept-language': 'zh-TW,zh;q=0.9,en-US;q=0.8,en;q=0.7',
    'accept-encoding': 'gzip, deflate, br',
    'x-line-application': deviceProfile.lineApplication,
    'x-line-carrier': '46692', // 台灣大哥大 MCC+MNC
    'connection': 'keep-alive',
  };

  // Node.js built-in fetch (undici) manages its own HTTP/1.1 & HTTP/2 keep-alive pool;
  // do not pass Node http(s).Agent as `dispatcher` (undici rejects non-undici dispatchers).
  return async (input, init = {}) => {
    const headers = new Headers(init.headers || {});

    // 注入基礎 Header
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

    const fetchOptions = {
      ...init,
      headers,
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

      // 記錄成功延遲樣本；限流器只由 sendViaSecondaryBot 的訊息發送路徑驅動，
      // 不在一般 HTTP 請求（登入、抓群組、getChats 等）上等待或懲罰。
      recordLatencySample(latency, true);

      return response;
    } catch (err) {
      const latency = Date.now() - startTime;
      recordLatencySample(latency, false);
      throw err;
    }
  };
}

// 網路延遲模擬：log-normal 分佈 (中位數 ~30ms, 95th ~150ms, 上限 500ms)
const MAX_SIMULATED_NETWORK_LATENCY_MS = 500;
const latencySamples = { success: [], failure: [] };
function simulateNetworkLatency() {
  // 根據歷史樣本動態調整（複製後排序，避免原地 sort 破壞 FIFO 淘汰順序）
  const rawSamples = latencySamples.success.length > 10
    ? latencySamples.success
    : [30, 45, 25, 60, 40, 35, 50, 28, 32, 38];
  const sorted = [...rawSamples].sort((a, b) => a - b);
  const median = Math.max(1, sorted[Math.floor(sorted.length / 2)] || 30);
  // log-normal: ln(x) ~ N(μ, σ)
  const mu = Math.log(median) - 0.5 * 0.5 * 0.5; // σ=0.5
  const sigma = 0.5;
  const u = Math.min(1 - 1e-6, Math.max(1e-6, Math.random()));
  const z = Math.sqrt(2) * erfinv(2 * u - 1);
  return Math.min(MAX_SIMULATED_NETWORK_LATENCY_MS, Math.max(1, Math.round(Math.exp(mu + sigma * z))));
}

function erfinv(x) {
  // 近似反誤差函數
  const a = 0.147;
  const sign = x >= 0 ? 1 : -1;
  const absX = Math.min(1 - 1e-12, Math.abs(x));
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
    // 管理員/自動訊息必須在 Worker 的 15 秒逾時內完成；思考與打字模擬都要設上限。
    this.maxThinkMs = 1500;
    this.maxTypingMs = 1500;
  }

  // 思考時間：log-normal，模擬人類閱讀/決定
  async thinkTime(baseMs = 800, variance = 0.4) {
    const mu = Math.log(baseMs) - 0.5 * variance * variance;
    const sigma = variance;
    const u = Math.min(1 - 1e-6, Math.max(1e-6, Math.random()));
    const z = Math.sqrt(2) * erfinv(2 * u - 1);
    const delay = Math.min(this.maxThinkMs, Math.max(100, Math.round(Math.exp(mu + sigma * z))));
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
    const delay = Math.min(this.maxTypingMs, Math.max(300, Math.round(total + jitter)));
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
// AuthToken 同步 + 憑證/錯誤判斷工具
// ============================================
/**
 * 監聽 linejs 的 `update:authtoken` 事件：
 * - 立即同步 `base.authToken`（linejs 3.6.4 收到 x-line-next-access 時只 emit，不會自己更新）；
 * - 將 persistToken 依事件順序排入私有佇列逐一執行，單次失敗不中斷後續事件。
 * 回傳 { flush, detach }：flush 目前佇列、detach 移除 listener（不自動 flush）。
 */
function attachAuthTokenSync(base, persistToken) {
  if (!base || typeof base.on !== 'function') {
    return { flush: () => Promise.resolve(), detach: () => {} };
  }

  const persist = typeof persistToken === 'function' ? persistToken : async () => {};
  let detached = false;
  let chain = Promise.resolve();

  const handler = (token) => {
    if (detached) return;
    if (typeof token !== 'string') return;
    const trimmedToken = token.trim();
    if (!trimmedToken) return;

    base.authToken = trimmedToken;

    chain = chain
      .then(() => persist(trimmedToken))
      .catch((err) => {
        console.warn('[SecondaryBot] 自動持久化新的 AuthToken 失敗:', err?.message || String(err));
      });
  };

  base.on('update:authtoken', handler);

  return {
    flush() {
      return chain;
    },
    detach() {
      if (detached) return;
      detached = true;
      if (typeof base.off === 'function') {
        try {
          base.off('update:authtoken', handler);
        } catch {}
      }
    },
  };
}

/**
 * 合併 D1 `secondary_bot_token` JSON 與 linejs `secondary_bot_storage` 快照（純函式，不改輸入）。
 * storage 是 linejs 最新寫入，refreshToken/cert/qrCert/expire 優先採用 storage。
 */
function mergeCredentialPayload(parsed, stored) {
  const p = parsed && typeof parsed === 'object' ? parsed : {};
  const s = stored && typeof stored === 'object' ? stored : {};

  const trimString = (value) => (typeof value === 'string' ? value.trim() : '');
  const pickString = (preferred, fallback) => trimString(preferred) || trimString(fallback) || '';
  const pickFiniteNumber = (preferred, fallback) => {
    if (typeof preferred === 'number' && Number.isFinite(preferred)) return preferred;
    if (typeof fallback === 'number' && Number.isFinite(fallback)) return fallback;
    return undefined;
  };

  return {
    accessToken: trimString(p.accessToken),
    refreshToken: pickString(s.refreshToken, p.refreshToken),
    expire: pickFiniteNumber(s.expire, p.expire),
    cert: pickString(s.cert, p.cert),
    qrCert: pickString(s.qrCert, p.qrCert),
    device: trimString(p.device) || undefined,
    deviceProfileId: trimString(p.deviceProfileId) || undefined,
  };
}

function collectErrorCodeTexts(error) {
  if (typeof error === 'string') return [error];
  if (!error || typeof error !== 'object') return [];
  const texts = [];
  const message = error.message;
  if (typeof message === 'string') {
    texts.push(message);
  } else if (message && typeof message === 'object') {
    if (typeof message.message === 'string') texts.push(message.message);
    if (typeof message.code === 'string') texts.push(message.code);
    if (message.data && typeof message.data.code === 'string') texts.push(message.data.code);
  }
  if (typeof error.code === 'string') texts.push(error.code);
  if (error.data && typeof error.data.code === 'string') texts.push(error.data.code);
  return texts;
}

function getErrorDetailText(error) {
  if (typeof error === 'string') return error;
  if (error && typeof error.message === 'string' && error.message.trim()) return error.message;
  const codeTexts = collectErrorCodeTexts(error).map((text) => String(text).trim()).filter(Boolean);
  if (codeTexts.length > 0) return codeTexts.join(' | ');
  if (error === null || error === undefined) return '';
  return String(error);
}

function isCredentialRevokedError(error) {
  const text = collectErrorCodeTexts(error).join('\n');
  return /NOT_AUTHORIZED_DEVICE|V3_TOKEN_CLIENT_LOGGED_OUT/.test(text);
}

// LINE 明確回報 refresh token 已登出（V3_TOKEN_CLIENT_LOGGED_OUT）：續期必定失敗，不可再送請求。
function isDefinitiveLoggedOutError(error) {
  const text = collectErrorCodeTexts(error).join('\n');
  return /V3_TOKEN_CLIENT_LOGGED_OUT/.test(text);
}

// LINE 帳號層級限制代碼：出現時必須立刻停止所有自動操作（不續期、不重試、不重連）。
const LINE_RESTRICTION_CODE_PATTERN = /(?:^|[^A-Za-z0-9_])(ABUSE_BLOCK|BANNED|EXCESSIVE_ACCESS)(?=$|[^A-Za-z0-9_])/;
const RESTRICTION_QR_COOLDOWN_MS = 24 * 60 * 60 * 1000;

function getLineRestrictionCodeFromText(text) {
  if (typeof text !== 'string' || !text) return '';
  const match = text.match(LINE_RESTRICTION_CODE_PATTERN);
  return match ? match[1] : '';
}

function isLineRestrictionError(error) {
  return getLineRestrictionCodeFromText(collectErrorCodeTexts(error).join('\n')) !== '';
}

function getLineRestrictionCode(error) {
  const code = getLineRestrictionCodeFromText(collectErrorCodeTexts(error).join('\n'));
  return code || (isLineRestrictionError(error) ? 'RESTRICTED' : '');
}

function isQrIdentityRestrictionError(error) {
  const text = collectErrorCodeTexts(error).join('\n');
  return /E2EE_GROUP_TOO_MANY_MEMBERS|本人確認が一時的にできません/.test(text);
}

function getQrRestrictionBackoffMinutes(failures) {
  const count = (typeof failures === 'number' && Number.isInteger(failures) && failures > 0)
    ? failures
    : 1;
  return Math.min(15 * Math.pow(2, count - 1), 120);
}

/**
 * 共用副帳號認證失敗處理：限制或憑證失效時清除 session（限制另啟動 24h QR 冷卻）。
 * 回傳 true 表示屬於認證類失敗（呼叫端應停止操作），false 表示非認證錯誤。
 * session 已變更（epoch 不同或 client 已被替換）時不觸碰新 session，仍回傳 true 讓呼叫端重拋。
 */
async function handleSecondaryBotSessionFailure(error, { opEpoch, opClient } = {}) {
  const restriction = isLineRestrictionError(error);
  const revoked = !restriction && isCredentialRevokedError(error);
  if (!restriction && !revoked) return false;

  const sameEpoch = opEpoch === sessionEpoch;
  const sameClient = opClient === undefined || client === opClient;
  if (!sameEpoch || !sameClient) return true;

  if (restriction) {
    const code = getLineRestrictionCode(error) || 'RESTRICTED';
    console.warn(`[SecondaryBot] 偵測到 LINE 帳號限制（${code}），停止自動操作、清除登入狀態並暫停掃碼 24 小時`);
    void setQrRestrictionUntil(Date.now() + RESTRICTION_QR_COOLDOWN_MS);
    await clearSecondaryBotSession({ error: `LINE 限制了此副帳號（${code}），已停止自動操作並清除登入狀態，請稍後再重新掃碼。` });
    return true;
  }

  // 直接路徑（send/unsend/init/keepalive/QR）遇 revoked（含裸 NOT_AUTHORIZED_DEVICE）採保守策略直接清除；
  // 具重試語意的操作（fetchJoinedChats 等）走 withSecondaryBotAuthRetry 才有單次強制續期 + 重試，
  // 避免非冪等操作（例如 sendMessage）自動重送造成重複訊息。
  console.warn('[SecondaryBot] 偵測到登入憑證已失效（revoked），清除副帳號登入狀態');
  await clearSecondaryBotSession({ error: getErrorDetailText(error) });
  return true;
}

// ============================================
// 完整憑證持久化 (accessToken, refreshToken, cert, qrCert, expire, device)
// ============================================
// 全域序列化佇列：多次 persist 不可交錯覆寫 D1 的 secondary_bot_token。
let credentialPersistQueue = Promise.resolve();

// session epoch：每次 clearSecondaryBotSession（logout / revoked）遞增。
// 舊 session 的 listener、persist 佇列、in-flight restore/QR 流程都不得再寫回憑證或復活登入狀態。
let sessionEpoch = 0;
// clearSecondaryBotSession 進行中：期間禁止新的 restore / QR / 操作把 session 復活。
let sessionClearing = false;
// QR flow 世代：每次真正啟動新的 QR 登入流程遞增，舊 flow 的 callback / then / catch 一律不得覆寫新 flow 狀態。
let qrFlowSeq = 0;

/**
 * 建立綁定特定 session epoch 的 storage 視圖，供 linejs 直接寫入 dbStorage 時使用。
 * 讀取一律 delegate；寫入（set/delete/clear/migrate）在 epoch 已變更（logout/clear）後 no-op，
 * 避免 in-flight 的 linejs refresh / QR 流程在清除後把憑證或快照寫回 D1。
 */
function createEpochScopedStorage(epochOrGetter, isCurrentFn) {
  const getEpoch = typeof epochOrGetter === 'function' ? epochOrGetter : () => epochOrGetter;
  const isCurrent = () => getEpoch() === sessionEpoch && (typeof isCurrentFn !== 'function' || isCurrentFn());
  return {
    async getAll() {
      return dbStorage.getAll();
    },
    async get(key) {
      return dbStorage.get(key);
    },
    async set(key, value) {
      if (!isCurrent()) return;
      return dbStorage.set(key, value);
    },
    async delete(key) {
      if (!isCurrent()) return;
      return dbStorage.delete(key);
    },
    async clear() {
      if (!isCurrent()) return;
      return dbStorage.clear();
    },
    async migrate(targetStorage) {
      if (!isCurrent()) return;
      return dbStorage.migrate(targetStorage);
    },
    withLock(fn) {
      return dbStorage.withLock(fn);
    },
  };
}

function getClientAuthEpoch(loggedClient) {
  return loggedClient?.base?._authEpoch ?? loggedClient?._authEpoch;
}

// 除了 session epoch，QR client 另外綁定 flow 世代：舊 QR flow 晚到的 token 事件
// 或 storage 寫入不得覆寫新 flow 的憑證。
function isClientAuthCurrent(loggedClient) {
  const base = loggedClient?.base || loggedClient;
  if (!base) return true;
  const epoch = getClientAuthEpoch(loggedClient);
  if (typeof epoch === 'number' && epoch !== sessionEpoch) return false;
  if (typeof base._isAuthCurrent === 'function') {
    try {
      if (!base._isAuthCurrent()) return false;
    } catch {
      return false;
    }
  }
  return true;
}

function isSettingWritePending(key) {
  return typeof hasPendingSettingWrite === 'function' && hasPendingSettingWrite(key) === true;
}

/**
 * 遠端寫入失敗（pending）時嘗試 flushPendingSetting 重送，最多 retries 次。
 * 回傳 true 表示已無 pending（或無需 flush），false 表示最終仍 pending。
 */
async function tryFlushPendingSetting(key, retries = 1, delaysMs = []) {
  if (!isSettingWritePending(key)) return true;
  if (typeof flushPendingSetting !== 'function') return false;
  for (let attempt = 0; attempt < retries; attempt += 1) {
    if (attempt > 0) {
      const delay = delaysMs[Math.min(attempt - 1, delaysMs.length - 1)] || 0;
      if (delay > 0) await new Promise((resolve) => setTimeout(resolve, delay));
    }
    try {
      const ok = await flushPendingSetting(key);
      if (ok === true || !isSettingWritePending(key)) return true;
    } catch {}
  }
  return !isSettingWritePending(key);
}

function waitForCredentialPersistQueue() {
  let tail;
  const drain = async () => {
    do {
      tail = credentialPersistQueue;
      await tail.catch(() => {});
    } while (tail !== credentialPersistQueue);
  };
  return drain();
}

function persistSecondaryBotCredentials(loggedClient, accessTokenOverride) {
  const run = credentialPersistQueue.then(async () => {
    if (!loggedClient) return;

    // session 已清除（logout / revoked）或 QR flow 已過期時，舊 client 不得再把憑證寫回 D1。
    if (!isClientAuthCurrent(loggedClient)) return;

    const overrideToken = typeof accessTokenOverride === 'string' ? accessTokenOverride.trim() : '';
    const tokenSource = overrideToken || loggedClient.base?.authToken || loggedClient.authToken;
    const accessToken = typeof tokenSource === 'string' ? tokenSource.trim() : '';
    if (!accessToken) return;

    const snapshot = await dbStorage.getAll();

    // await 期間可能剛好被 logout/clear 或新的 QR flow 取代：寫入前再檢查一次。
    if (!isClientAuthCurrent(loggedClient)) return;

    // 固定裝置槽位：一律寫入 ANDROIDSECONDARY / android_secondary，不採用 client 自稱的裝置。
    const creds = mergeCredentialPayload(
      {
        accessToken,
        device: 'ANDROIDSECONDARY',
        deviceProfileId: 'android_secondary',
      },
      snapshot
    );

    const payload = JSON.stringify({
      accessToken: creds.accessToken,
      refreshToken: creds.refreshToken,
      cert: creds.cert,
      qrCert: creds.qrCert,
      device: 'ANDROIDSECONDARY',
      deviceProfileId: 'android_secondary', // 記錄使用的固定裝置配置
      ...(typeof creds.expire === 'number' ? { expire: creds.expire } : {}),
    });

    await setSetting('secondary_bot_token', payload);
  });

  credentialPersistQueue = run.then(() => {}, () => {});
  return run;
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

// 建立 BaseClient（QR 登入與 Token 還原）共用的選項（統一關閉 LEGY 加密傳輸）。
// storage 可傳入 createEpochScopedStorage(...) 以將 linejs 直接寫入綁定 session epoch。
function buildLineClientOptions(deviceProfile, customFetch, storage = dbStorage) {
  return {
    device: deviceProfile.device,
    storage,
    fetch: customFetch,
    // LINE 的 LEGY 加密閘道 (/enc) 會回空 404，導致登入後的 getProfile 失敗並丟失
    // token；改走一般 /S4（仍為 TLS）。見 evex-dev/linejs issue #280。
    legy: LEGY_TRANSPORT,
  };
}

// ============================================
// QR 登入建立 Client (統一裝置指紋 + 自定義 fetch)
// ============================================
async function createLineClientWithQr({ onReceiveQRUrl, onPincodeRequest, epoch, flow, getEpoch, isFlowCurrent: flowCurrentFn }) {
  // QR flow 開始時的 session epoch（呼叫端傳入 loginEpoch；未傳時取當下 epoch），
  // 必須在建立 BaseClient 前取得，供 scoped storage 與 listener 綁定。
  // epoch 可透過 getEpoch 動態取得（QR 成功取代舊 session 時會遞增 session epoch 並重新綁定）。
  const loginEpoch = typeof epoch === 'number' ? epoch : sessionEpoch;
  const epochGetter = typeof getEpoch === 'function' ? getEpoch : () => loginEpoch;
  const loginFlow = typeof flow === 'number' ? flow : null;

  const [{ Client }, { BaseClient }] = await Promise.all([
    import('@evex-dev/linejs'),
    import('@evex-dev/linejs/base')
  ]);

  const deviceProfile = getCurrentDeviceProfile();
  const customFetch = createCustomFetch(deviceProfile);
  const isFlowCurrent = typeof flowCurrentFn === 'function'
    ? flowCurrentFn
    : () => epochGetter() === sessionEpoch && (loginFlow === null || loginFlow === qrFlowSeq);
  const base = new BaseClient(buildLineClientOptions(
    deviceProfile,
    customFetch,
    createEpochScopedStorage(epochGetter, isFlowCurrent)
  ));

  // 綁定 QR 流程開始時的 session epoch 與 flow 世代：先設定 _authEpoch/_isAuthCurrent，
  // attachClientPersistence 看到已是 number 就不會覆寫成當下 sessionEpoch。
  base._authEpoch = loginEpoch;
  base._isAuthCurrent = isFlowCurrent;
  // 必須在 withQrCode 之前掛上：withQrCode 與後續 /S4 回應的 x-line-next-access
  // 都會 emit update:authtoken，靠 listener 立即同步 base.authToken 並依序落盤。
  // listener 終生保留，不 detach。
  attachClientPersistence(base);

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
    await base._authTokenSync?.flush?.().catch(() => {});
    throw err;
  }
  await base._authTokenSync?.flush?.().catch(() => {});
  return new Client(base);
}

function attachClientPersistence(clientOrBase) {
  if (!clientOrBase) return null;
  const base = clientOrBase.base || clientOrBase;
  if (!base) return null;
  // 同一 base 已有同步 listener 時直接沿用，避免重複註冊。
  if (base._authTokenSync) return base._authTokenSync;

  // 綁定目前的 session epoch：之後 clearSecondaryBotSession 會遞增 sessionEpoch，
  // 這個 listener 就不得再把 token 寫回（logout 後不可被 in-flight 事件還原）。
  // 呼叫端若已先綁定特定 epoch（例如 restore 的 startEpoch / QR 的 loginEpoch）則保留。
  if (typeof base._authEpoch !== 'number') base._authEpoch = sessionEpoch;

  const handle = attachAuthTokenSync(base, (token) => {
    if (!isClientAuthCurrent(base)) return Promise.resolve();
    const persistTask = persistSecondaryBotCredentials(clientOrBase, token);
    persistTask.then(
      () => {
        if (isClientAuthCurrent(base)) {
          console.log('[SecondaryBot] 已自動同步並持久化新的 AuthToken');
        }
      },
      () => {
        // 失敗已由 attachAuthTokenSync 的佇列統一 console.warn。
      }
    );
    return persistTask;
  });
  base._authTokenSync = handle;
  return handle;
}

async function discardAuthTokenSync(base) {
  if (!base) return;
  const sync = base._authTokenSync;
  if (sync) {
    try {
      sync.detach?.();
    } catch {}
    try {
      await sync.flush?.().catch?.(() => {});
    } catch {}
  }
  base._authTokenSync = null;
}

async function refreshSecondaryBotTokenIfNeeded(loggedClient, options = {}) {
  if (!loggedClient || !loggedClient.base?.auth) return false;
  const refreshToken = await dbStorage.get('refreshToken');
  if (typeof refreshToken !== 'string' || !refreshToken.trim()) return false;

  const expire = await dbStorage.get('expire');
  const nowSec = Math.floor(Date.now() / 1000);
  const needsRefresh = options.force === true || (typeof expire === 'number' && expire - nowSec <= TOKEN_REFRESH_MARGIN_SEC);
  if (!needsRefresh) return false;

  // session 已清除（或 QR flow 已過期）時不可再用舊 client 續期或寫回憑證。
  if (!isClientAuthCurrent(loggedClient)) return false;

  await loggedClient.base.auth.tryRefreshToken();

  if (!isClientAuthCurrent(loggedClient)) return false;

  await persistSecondaryBotCredentials(loggedClient);

  if (!isClientAuthCurrent(loggedClient)) return false;
  return true;
}

function getNextKeepAliveInterval() {
  return KEEP_ALIVE_BASE_MS + (Math.random() * 2 - 1) * KEEP_ALIVE_JITTER_MS;
}

async function isSecondaryBotDisabledFlag() {
  try {
    const value = await getSetting('secondary_bot_enabled');
    return value !== null && value !== undefined && String(value) === '0';
  } catch (err) {
    console.warn('[SecondaryBot] 無法確認 secondary_bot_enabled 狀態，採 fail-closed 停用自動操作:', err?.message || String(err));
    return true;
  }
}

function startKeepAliveTimer() {
  if (keepAliveTimer) return;
  keepAliveActive = true;
  const scheduleNext = () => {
    if (!keepAliveActive) return;
    const interval = getNextKeepAliveInterval();
    const timer = setTimeout(() => {
      // 本次 keepalive 所屬 session：若續期失敗時 session 已變更（logout/替換），不可清除新 session。
      const kaEpoch = sessionEpoch;
      const kaClient = client;
      const run = (async () => {
        try {
          if (!keepAliveActive || shuttingDown) return;
          if (!instanceLease.isInstanceLeaseOwner()) {
            console.warn('[SecondaryBot] instance lease 已不再由本實例持有，停止背景保活');
            stopKeepAliveTimer();
            return;
          }
          if (await isSecondaryBotDisabledFlag()) {
            stopKeepAliveTimer();
            return;
          }
          if (isLoggingIn) return;
          if (client && qrStatus.status === 'logged_in') {
            await refreshSecondaryBotTokenIfNeeded(client).catch(async (err) => {
              if (isLineRestrictionError(err)) {
                console.warn('[SecondaryBot] 背景 Token 續期偵測到 LINE 帳號限制，停止自動操作並清除登入狀態（不再自動重連）:', err?.message || String(err));
                await handleSecondaryBotSessionFailure(err, { opEpoch: kaEpoch, opClient: kaClient });
                return;
              }
              if (isCredentialRevokedError(err)) {
                console.warn('[SecondaryBot] 背景 Token 續期偵測到登入狀態已失效（revoked），清除登入狀態（不再自動重連）:', err?.message || String(err));
                await handleSecondaryBotSessionFailure(err, { opEpoch: kaEpoch, opClient: kaClient });
                return;
              }
              console.warn('[SecondaryBot] 背景 Token 續期失敗，嘗試重新連線:', err.message);
              await initSecondaryBot({ forceReconnect: true });
            });
          } else {
            const savedToken = await getSetting('secondary_bot_token');
            if (savedToken && savedToken.trim()) {
              await initSecondaryBot();
            }
          }
        } catch (e) {
          console.warn('[SecondaryBot] 背景保活檢查異常:', e.message);
        } finally {
          // stop 之後不可再排下一次；若期間已被新的 keepalive 取代也不可重複排程。
          if (keepAliveActive && keepAliveTimer === timer) {
            keepAliveTimer = null;
            scheduleNext();
          }
        }
      })();
      keepAliveInFlight = run;
      run.then(
        () => {
          if (keepAliveInFlight === run) keepAliveInFlight = null;
        },
        () => {
          if (keepAliveInFlight === run) keepAliveInFlight = null;
        }
      );
    }, interval);
    keepAliveTimer = timer;
    if (typeof keepAliveTimer.unref === 'function') {
      keepAliveTimer.unref();
    }
  };
  scheduleNext();
}

function stopKeepAliveTimer() {
  keepAliveActive = false;
  if (keepAliveTimer) {
    clearTimeout(keepAliveTimer);
    keepAliveTimer = null;
  }
}

// 跨實例租約被其他 instance 接手（例如部署切換、或本實例網路分區導致租約過期）：
// 立即停止本實例的自動化與本地 session，但不清理 D1 憑證——新持有者需要用同一組
// 憑證無縫還原，若在這裡呼叫 clearSecondaryBotSession 會把對方的登入狀態清掉。
async function handleInstanceLeaseLost() {
  console.warn('[SecondaryBot] 跨實例租約已由其他 instance 接手，停止本實例的自動操作（保留 D1 憑證）');
  if (sessionClearing) return;
  sessionEpoch += 1;
  stopKeepAliveTimer();
  clearPendingUnsendTimers();
  const activeBase = client ? (client.base || client) : null;
  client = null;
  currentProfile = null;
  joinedChatsCache = { data: null, expiresAt: 0 };
  groupContactsCache.clear();
  isLoggingIn = false;
  qrStatus = {
    status: 'idle',
    url: null,
    qrDataUrl: null,
    pin: null,
    error: '副帳號連線已由另一個橋接實例接手（部署或喚醒切換），本實例已停止自動操作。',
    updatedAt: new Date().toISOString(),
  };
  try {
    await discardAuthTokenSync(activeBase);
  } catch {
    /* ignore */
  }
}

let initPromise = null;

async function initSecondaryBot(options = {}) {
  // 服務關機中：不可再啟動 restore，避免租約釋放後才輪替 LINE token。
  if (shuttingDown) return;
  // QR 登入流程進行中（含同 tick 剛啟動、尚未進入 await 的 QR 請求）或 session 清除
  // （logout/revoked）進行中：不可啟動 restore 或同時以舊 token 還原、復活登入狀態。
  if (isLoggingIn || qrStartPending || sessionClearing) return;
  // 併發保護：已有 restore 在進行時直接共用同一個 Promise（即使 forceReconnect）。
  if (initPromise) return initPromise;
  if (!options.forceReconnect && Date.now() < initCooldownUntil) {
    return;
  }

  let runPromise;
  runPromise = (async () => {
    // 本次 restore 所屬的 session；期間若 logout/clear 遞增 sessionEpoch，本次結果全部作廢。
    const startEpoch = sessionEpoch;
    await Promise.resolve();
    let activeBase = null;
    try {
      if (await isSecondaryBotDisabledFlag()) {
        stopKeepAliveTimer();
        return;
      }
      if (sessionClearing || startEpoch !== sessionEpoch) return;

      // 跨實例租約：Render 零停機部署時舊 instance 仍可能存活；只有租約持有者可
      // 讀取/還原 LINE 憑證，避免兩個 instance 同時輪替同一組 refresh token。
      let hasLease = instanceLease.isInstanceLeaseOwner();
      if (!hasLease) {
        try {
          hasLease = await instanceLease.acquireInstanceLease();
        } catch (leaseErr) {
          console.warn('[SecondaryBot] 取得 instance lease 失敗，略過自動還原:', leaseErr?.message || String(leaseErr));
          return;
        }
      }
      if (sessionClearing || startEpoch !== sessionEpoch) return;
      if (!hasLease) {
        console.log('[SecondaryBot] 其他橋接實例持有 instance lease，略過自動還原');
        return;
      }

      // 僅從持久化設定讀取 LINE 憑證，不再退回 process.env.SECONDARY_BOT_TOKEN：
      // 避免登出／強制登出後復活舊憑證，也避免 Worker 橋接權杖環境變數誤設於 server 時外洩給 LINE。
      const savedToken = await getSetting('secondary_bot_token');
      if (sessionClearing || startEpoch !== sessionEpoch) return;
      if (!savedToken || !savedToken.trim()) {
        console.log('[SecondaryBot] 尚未設定副機器人 Token，處於待掃碼狀態');
        return;
      }

      // LINE 限制冷卻（持久化於 secondary_bot_qr_restricted_until，重啟後仍生效）：
      // 冷卻期間不可用已保存 token 自動還原，也不可建立任何 LINE client 或送請求，
      // 避免限制期間（ABUSE_BLOCK / BANNED / EXCESSIVE_ACCESS）持續用同一副帳號打 LINE。
      await ensureQrRestrictionLoaded();
      if (sessionClearing || startEpoch !== sessionEpoch) return;
      if (Date.now() < qrRestrictionUntil) {
        initCooldownUntil = qrRestrictionUntil;
        const cooldownMsg = getRestrictionCooldownMessage();
        if (!client) {
          qrStatus = {
            status: 'error',
            url: null,
            qrDataUrl: null,
            pin: null,
            error: cooldownMsg,
            updatedAt: new Date().toISOString(),
          };
        }
        console.warn('[SecondaryBot] 處於 LINE 限制冷卻期間，略過自動還原（不呼叫 LINE）:', cooldownMsg);
        return;
      }

      console.log('[SecondaryBot] 發現副機器人持久化 Token，正在嘗試直接登入...');
      let parsed;
      try {
        parsed = JSON.parse(savedToken);
      } catch {
        // 純字串（舊格式）沒有 device 欄位：不可預設成 DESKTOPMAC，交由下方 legacy 裝置檢查處理。
        parsed = { accessToken: savedToken.trim() };
      }
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        parsed = { accessToken: typeof savedToken === 'string' ? savedToken.trim() : '' };
      }

      // 合併 D1 token blob 與 linejs storage 快照（storage 為最新寫入來源）
      const snapshot = await dbStorage.getAll();
      // await 期間若已 logout/clear，不可再寫回任何憑證。
      if (sessionClearing || startEpoch !== sessionEpoch) return;
      const creds = mergeCredentialPayload(parsed, snapshot);

      // 固定裝置槽位：只還原明確標記為 ANDROIDSECONDARY 的憑證。
      // 舊版 DESKTOPMAC / IOSIPAD / 缺 device 的憑證不可靜默還原（會與官方電腦版或真實 iPad 互踢），
      // 直接清除舊 session 並要求管理員重新掃碼一次，過程中不建立 BaseClient、不呼叫 LINE。
      const savedDevice = typeof creds.device === 'string' ? creds.device.trim() : '';
      if (savedDevice !== 'ANDROIDSECONDARY') {
        console.warn(`[SecondaryBot] 偵測到非 ANDROIDSECONDARY 的舊版登入憑證（device=${savedDevice || 'missing'}），清除舊 session，需重新掃碼登入:`, LEGACY_DEVICE_ERROR);
        await clearSecondaryBotSession({ error: LEGACY_DEVICE_ERROR });
        return;
      }

      // 把合併後仍有效的憑證寫回 dbStorage，供 linejs 還原流程使用
      if (creds.refreshToken) await dbStorage.set('refreshToken', creds.refreshToken);
      if (typeof creds.expire === 'number') await dbStorage.set('expire', creds.expire);
      if (creds.cert) await dbStorage.set('cert', creds.cert);
      if (creds.qrCert) await dbStorage.set('qrCert', creds.qrCert);
      if (sessionClearing || startEpoch !== sessionEpoch) return;

      // 固定裝置配置（忽略過時或偽造的 deviceProfileId）。
      const activeDeviceProfile = currentDeviceProfile;

      const { BaseClient } = await import('@evex-dev/linejs/base');
      // 建立 BaseClient 前最後確認：期間若已開始 clear/logout，不建立連線、不改狀態。
      if (sessionClearing || startEpoch !== sessionEpoch) return;
      const createRestoreBase = () => {
        const isRestoreCurrent = () => startEpoch === sessionEpoch;
        const base = new BaseClient(buildLineClientOptions(
          activeDeviceProfile,
          createCustomFetch(activeDeviceProfile),
          createEpochScopedStorage(startEpoch, isRestoreCurrent)
        ));
        // 先綁定本次 restore 開始時的 session epoch：期間 logout 後 listener/persist 一律失效，
        // 且 linejs 直接寫入 storage 也會被 scoped storage 擋下。
        base._authEpoch = startEpoch;
        base._isAuthCurrent = isRestoreCurrent;
        attachClientPersistence(base);
        return base;
      };

      let restoredClient = null;
      let attempt1Error = null;
      let attempt2Error = null;
      let refreshedAccessToken = '';

      // 嘗試 1：storage 有 refreshToken 時先續期（官方 issue #187 建議），任何錯誤都 fallback。
      if (creds.refreshToken) {
        let base = null;
        try {
          base = createRestoreBase();
          activeBase = base;
          // LINE 的 /EXT/auth/tokenrefresh/v1 在沒有 x-line-access 標頭時會直接回 HTTP 403
          // （linejs 只有在 base.authToken 有值時才送這個標頭）。冷啟動還原時先帶上已保存的
          // accessToken（即使已過期），伺服器才能用 refreshToken 換發新的一組憑證。
          if (creds.accessToken) base.authToken = creds.accessToken;
          await base.auth.tryRefreshToken();
          // 即使後續 ready() 失敗，也要保留這次續期取得的新 accessToken 給嘗試 2。
          refreshedAccessToken = base.authToken || '';
          await base.loginProcess.ready();
          await base._authTokenSync?.flush?.().catch(() => {});
          await persistSecondaryBotCredentials(base, base.authToken);
          const { Client } = await import('@evex-dev/linejs');
          restoredClient = new Client(base);
        } catch (attemptErr) {
          attempt1Error = attemptErr;
          console.warn('[SecondaryBot] 使用 refreshToken 自動還原失敗，改用 accessToken 嘗試:', attemptErr?.message || String(attemptErr));
          await discardAuthTokenSync(base);
          if (activeBase === base) activeBase = null;
        }
      }

      // 嘗試 2：重新讀取最新 storage，以最新 accessToken（優先使用嘗試 1 續期取得者）還原。
      // 嘗試 1 若已回報 LINE 帳號限制代碼或明確強制登出（V3_TOKEN_CLIENT_LOGGED_OUT），
      // 立刻停止（不可再用 accessToken 多打一次 LINE）。
      if (
        !restoredClient &&
        !isLineRestrictionError(attempt1Error) &&
        !isDefinitiveLoggedOutError(attempt1Error)
      ) {
        if (sessionClearing || startEpoch !== sessionEpoch) return;
        const latestSnapshot = await dbStorage.getAll();
        if (sessionClearing || startEpoch !== sessionEpoch) return;
        const attempt2Creds = mergeCredentialPayload(
          { ...parsed, accessToken: refreshedAccessToken || parsed.accessToken },
          latestSnapshot
        );
        // 把合併後仍有效的憑證寫回 dbStorage（storage 優先），供 linejs 還原流程使用。
        if (attempt2Creds.refreshToken) await dbStorage.set('refreshToken', attempt2Creds.refreshToken);
        if (typeof attempt2Creds.expire === 'number') await dbStorage.set('expire', attempt2Creds.expire);
        if (attempt2Creds.cert) await dbStorage.set('cert', attempt2Creds.cert);
        if (attempt2Creds.qrCert) await dbStorage.set('qrCert', attempt2Creds.qrCert);
        if (sessionClearing || startEpoch !== sessionEpoch) return;

        if (attempt2Creds.accessToken) {
          let base = null;
          try {
            base = createRestoreBase();
            activeBase = base;
            base.authToken = attempt2Creds.accessToken;
            await base.loginProcess.ready();
            await base._authTokenSync?.flush?.().catch(() => {});
            await persistSecondaryBotCredentials(base, base.authToken);
            const { Client } = await import('@evex-dev/linejs');
            restoredClient = new Client(base);
          } catch (attemptErr) {
            attempt2Error = attemptErr;
            console.warn('[SecondaryBot] 使用 accessToken 自動還原失敗:', attemptErr?.message || String(attemptErr));
            await discardAuthTokenSync(base);
            if (activeBase === base) activeBase = null;
          }
        }
      }

      if (!restoredClient) {
        const attemptErrors = [attempt1Error, attempt2Error].filter(Boolean);
        // 限制代碼最優先（即使另一次嘗試是其他錯誤），其次才是憑證失效（revoked）。
        const finalError = attemptErrors.find((e) => isLineRestrictionError(e))
          || attemptErrors.find((e) => isCredentialRevokedError(e))
          || attempt2Error
          || attempt1Error
          || new Error('副帳號憑證無法還原，請重新掃碼登入');
        throw finalError;
      }

      // 建立 restoredClient 期間若 session 已被清除（logout/revoked），不可復活登入狀態。
      if (sessionClearing || startEpoch !== sessionEpoch) {
        await discardAuthTokenSync(restoredClient.base);
        return;
      }

      client = restoredClient;
      attachClientPersistence(client);
      // ready() 已設定 base.profile，優先沿用避免多打一次 request。
      const restoredProfile = client.base?.profile || await client.getMyProfile();
      // await 期間若 logout/clear，client 已被清為 null，不可再設定 profile/狀態。
      if (sessionClearing || startEpoch !== sessionEpoch) {
        await discardAuthTokenSync(restoredClient.base);
        return;
      }
      currentProfile = restoredProfile;
      await persistSecondaryBotCredentials(client, client.authToken);
      if (sessionClearing || startEpoch !== sessionEpoch) {
        await discardAuthTokenSync(restoredClient.base);
        return;
      }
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
      console.log(`[SecondaryBot] 自動登入成功！副帳號: ${currentProfile?.displayName || '未知'} (MID: ${currentProfile?.mid}) 裝置: ${currentDeviceProfile.id}`);
      recordDeviceSuccess();
    } catch (err) {
      // 清除 session 後才失敗的 restore：logout 已處理狀態，這裡只收尾，不可覆寫 qrStatus。
      if (sessionClearing || startEpoch !== sessionEpoch) {
        if (activeBase) {
          await discardAuthTokenSync(activeBase);
          activeBase = null;
        }
        return;
      }
      const errMsg = getErrorDetailText(err);
      const lineRestricted = isLineRestrictionError(err);
      if (lineRestricted) {
        console.warn('[SecondaryBot] LINE 限制了此副帳號，已停止自動操作並清除登入狀態（不再自動重試）:', errMsg);
      } else {
        console.warn('[SecondaryBot] Token 登入失效或過期，請重新掃碼登入:', errMsg);
      }
      riskLearner.analyzeError(err, { phase: 'token_login' });
      if (activeBase) {
        await discardAuthTokenSync(activeBase);
        activeBase = null;
      }
      // await 期間若 session 已被清除/替換，不可再覆寫新 session 狀態。
      if (sessionClearing || startEpoch !== sessionEpoch) return;
      client = null;
      currentProfile = null;
      qrStatus.status = 'idle';
      qrStatus.error = errMsg;
      qrStatus.updatedAt = new Date().toISOString();
      if (lineRestricted) {
        // LINE 限制帳號：清除憑證並暫停 QR 掃碼 24 小時，不設定短 retry 冷卻避免恢復自動流量。
        void setQrRestrictionUntil(Date.now() + RESTRICTION_QR_COOLDOWN_MS);
        await clearSecondaryBotSession({ error: `LINE 限制了此副帳號（${getLineRestrictionCode(err) || 'RESTRICTED'}），已停止自動操作並清除登入狀態，請稍後再重新掃碼。` });
        console.log('[SecondaryBot] 已因 LINE 帳號限制清除副帳號登入狀態並暫停掃碼 24 小時');
      } else if (isCredentialRevokedError(err)) {
        await clearSecondaryBotSession({ error: errMsg });
        console.log('[SecondaryBot] 已自動清除失效的登出狀態 Token，避免重複請求');
      } else if (/403|Forbidden/i.test(errMsg)) {
        initCooldownUntil = Date.now() + 5 * 60 * 1000;
      } else {
        initCooldownUntil = Date.now() + 60 * 1000;
      }
    } finally {
      if (initPromise === runPromise) initPromise = null;
    }
  })();
  initPromise = runPromise;
  return runPromise;
}

async function checkSecondaryBotStatus() {
  if (!sessionClearing && qrStatus.status !== 'logged_in' && !isLoggingIn && !qrStartPending && !client) {
    if (!(await isSecondaryBotDisabledFlag())) {
      const savedToken = await getSetting('secondary_bot_token');
      if (!sessionClearing && savedToken && savedToken.trim()) {
        await initSecondaryBot();
      }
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

// QR 身分驗證限制冷卻（LINE 風控時持久化，重啟後仍生效）
let qrRestrictionLoadPromise = null;
const QR_RESTRICTION_MAX_LOOKAHEAD_MS = 24 * 60 * 60 * 1000; // 惡意/錯誤時鐘值最多接受 24 小時冷卻

// 限制冷卻時間必須是 > 0 的 finite number，且不得超過現在 + 24 小時；其餘一律視為 0（無冷卻）。
function clampQrRestrictionUntil(until) {
  if (typeof until !== 'number' || !Number.isFinite(until) || until <= 0) return 0;
  return Math.min(until, Date.now() + QR_RESTRICTION_MAX_LOOKAHEAD_MS);
}

async function ensureQrRestrictionLoaded() {
  if (qrRestrictionLoaded) return qrRestrictionUntil;
  if (!qrRestrictionLoadPromise) {
    qrRestrictionLoadPromise = (async () => {
      try {
        const raw = await getSetting('secondary_bot_qr_restricted_until');
        // 等待遠端 GET 期間若有 setQrRestrictionUntil() 同步寫入新的冷卻（qrRestrictionLoaded=true），
        // 不可用較舊的遠端值覆寫它（否則併發的 24h 限制冷卻會被清掉）。
        if (qrRestrictionLoaded) return qrRestrictionUntil;
        if (raw === null || raw === undefined) {
          // 尚未設定（或本地模式）：視為無冷卻，但不永久快取，下次重新讀取。
          qrRestrictionUntil = 0;
          qrRestrictionLoaded = false;
        } else {
          // 讀取成功（字串含 '' / '0' 代表無冷卻）：正常解析並標記已載入。
          const parsed = Number(raw);
          qrRestrictionUntil = clampQrRestrictionUntil(parsed);
          qrRestrictionLoaded = true;
        }
      } catch {
        if (qrRestrictionLoaded) return qrRestrictionUntil;
        // 遠端讀取失敗（fail-closed）：先套 60 秒 fail-safe 冷卻，不標記已載入，下次重試。
        qrRestrictionUntil = Math.max(qrRestrictionUntil, Date.now() + 60 * 1000);
        qrRestrictionLoaded = false;
        console.warn('[SecondaryBot] 無法讀取 QR 限制冷卻狀態，先暫停掃碼 60 秒（fail-safe）');
      } finally {
        qrRestrictionLoadPromise = null;
      }
      return qrRestrictionUntil;
    })();
  }
  return qrRestrictionLoadPromise;
}

function getRestrictionCooldownMessage() {
  const remainingMs = Math.max(0, qrRestrictionUntil - Date.now());
  const minutes = Math.max(1, Math.ceil(remainingMs / 60000));
  return `LINE 暫時限制了副帳號登入（常見於短時間多次掃碼或多次嘗試），已暫停自動操作，請靜候 ${minutes} 分鐘後再重新掃碼。`;
}

/**
 * 同步更新 in-memory 冷卻狀態，並回傳背景持久化 Promise（永不 reject）。
 * 呼叫端在 request 路徑用 `void setQrRestrictionUntil(...)` 觸發，不可 await，
 * 避免遠端 PUT / pending flush 阻塞 /login-qr 或 QR 成功回應。
 */
function setQrRestrictionUntil(until) {
  qrRestrictionUntil = clampQrRestrictionUntil(until);
  qrRestrictionLoaded = true;
  const persistedValue = qrRestrictionUntil > 0 ? String(qrRestrictionUntil) : '';
  return (async () => {
    try {
      await setSetting('secondary_bot_qr_restricted_until', persistedValue);
      // 遠端寫入失敗時會留在 pending，重試 flush 最多 2 次（中間間隔 200ms）。
      const flushed = await tryFlushPendingSetting('secondary_bot_qr_restricted_until', 2, [200]);
      if (!flushed && isSettingWritePending('secondary_bot_qr_restricted_until')) {
        console.warn('[SecondaryBot] QR 限制冷卻時間尚未同步至遠端（將於下次寫入重試）');
      }
    } catch (e) {
      console.warn('[SecondaryBot] 寫入 QR 限制冷卻時間失敗:', e?.message || String(e));
    }
  })();
}

// ============================================
// QR 登入：更嚴格節流 + 身分驗證限制冷卻 + 風控學習
// ============================================
async function startSecondaryBotQrLogin(force = false) {
  // 服務關機中（租約可能即將釋放）：不可再啟動 QR 流程或呼叫 LINE。
  if (shuttingDown) {
    return { status: 'error', error: '副帳號橋接服務正在關閉，請稍後再試。' };
  }
  // session 清除進行中：不設 isLoggingIn、不呼叫 LINE、不排 QR。
  if (sessionClearing) {
    return { status: 'error', error: '副帳號正在登出中，請稍後再試。' };
  }
  // 同 tick 併發保護：第一個呼叫在任何 await 之前就同步設旗標，
  // 避免同 tick 的 initSecondaryBot 或第二個 QR 請求誤判狀態。
  if (qrStartPending) {
    return {
      status: qrStatus.status,
      url: qrStatus.url,
      qrDataUrl: qrStatus.qrDataUrl,
      pin: qrStatus.pin,
    };
  }
  qrStartPending = true;
  try {
    return await startSecondaryBotQrLoginInner(force);
  } finally {
    qrStartPending = false;
  }
}

async function startSecondaryBotQrLoginInner(force = false) {
  // 本次 QR 請求所屬的 session；流程期間若 logout/clear 遞增 sessionEpoch，結果一律作廢。
  const requestEpoch = sessionEpoch;
  const staleRequestResponse = () => ({
    status: qrStatus.status,
    url: qrStatus.url,
    qrDataUrl: qrStatus.qrDataUrl,
    pin: qrStatus.pin,
  });

  // 若背景 restore 正在進行，先等它結束，避免同時建立兩個登入 client。
  if (initPromise) {
    await initPromise.catch(() => {});
    if (requestEpoch !== sessionEpoch) return staleRequestResponse();
    if (qrStatus.status === 'logged_in' && !force) {
      return {
        status: 'logged_in',
        user: currentProfile ? { displayName: currentProfile.displayName, mid: currentProfile.mid } : null,
      };
    }
  }

  if (qrStatus.status === 'logged_in' && !force) {
    return {
      status: 'logged_in',
      user: currentProfile ? { displayName: currentProfile.displayName, mid: currentProfile.mid } : null,
    };
  }

  const checkQrRestrictionCooldown = () => {
    if (Date.now() >= qrRestrictionUntil) return null;
    const remainingMs = qrRestrictionUntil - Date.now();
    const minutes = Math.max(1, Math.ceil(remainingMs / 60000));
    const error = `LINE 暫時限制了條碼身分驗證，請靜候 ${minutes} 分鐘後再重新掃碼。`;
    // 已登入狀態不可被冷卻查詢翻成 error；只回傳錯誤訊息，不改 qrStatus。
    if (qrStatus.status !== 'logged_in') {
      qrStatus.status = 'error';
      qrStatus.error = error;
      qrStatus.url = null;
      qrStatus.qrDataUrl = null;
      qrStatus.pin = null;
      qrStatus.updatedAt = new Date().toISOString();
    }
    return { status: 'error', error };
  };

  // 先看 in-memory 冷卻：已知冷卻或 fail-safe 期間直接回錯誤，不重複遠端 GET。
  const cachedCooldown = checkQrRestrictionCooldown();
  if (cachedCooldown) return cachedCooldown;

  // LINE 條碼身分驗證限制冷卻：無論 force 都必須擋下，不可再呼叫 LINE。
  await ensureQrRestrictionLoaded();
  if (requestEpoch !== sessionEpoch) return staleRequestResponse();
  const loadedCooldown = checkQrRestrictionCooldown();
  if (loadedCooldown) return loadedCooldown;

  // 跨實例租約：QR 登入同樣只能由租約持有者發起，避免部署重疊時舊 instance
  // 一邊續期、新 instance 一邊換發新 token。
  let hasQrLease = instanceLease.isInstanceLeaseOwner();
  if (!hasQrLease) {
    try {
      hasQrLease = await instanceLease.acquireInstanceLease();
    } catch (leaseErr) {
      console.warn('[SecondaryBot] 取得 instance lease 失敗，暫停 QR 登入:', leaseErr?.message || String(leaseErr));
      hasQrLease = false;
    }
  }
  if (requestEpoch !== sessionEpoch) return staleRequestResponse();
  if (!hasQrLease) {
    const leaseError = '副帳號橋接服務正在切換（另一個實例持有連線），請稍後再試。';
    if (qrStatus.status !== 'logged_in') {
      qrStatus.status = 'error';
      qrStatus.error = leaseError;
      qrStatus.url = null;
      qrStatus.qrDataUrl = null;
      qrStatus.pin = null;
      qrStatus.updatedAt = new Date().toISOString();
    }
    return { status: 'error', error: leaseError };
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

  // 已登入 client 的 QR 狀態快照（在改變 qrStatus 前）：force QR 失敗時維持 logged_in，
  // 避免已可用的 client 被一次失敗的 QR 流程打成 offline。
  const previousLoggedInQr = qrStatus.status === 'logged_in' ? { ...qrStatus } : null;

  // 通過所有前置檢查、真正啟動新的 QR flow 前：遞增 flow 世代並綁定 session epoch。
  const loginFlow = ++qrFlowSeq;
  let loginEpoch = sessionEpoch;
  const isCurrentFlow = () => loginEpoch === sessionEpoch && loginFlow === qrFlowSeq;

  // 固定裝置槽位：QR 登入一律使用 ANDROIDSECONDARY，失敗次數再多也不切換裝置。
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
      epoch: loginEpoch,
      flow: loginFlow,
      getEpoch: () => loginEpoch,
      isFlowCurrent: isCurrentFlow,
      onReceiveQRUrl: async (url) => {
        try {
          if (!isCurrentFlow()) return;
          qrStatus.url = url;
          const qrDataUrl = await QRCode.toDataURL(url, { width: 260, margin: 1 });
          if (!isCurrentFlow()) return;
          qrStatus.qrDataUrl = qrDataUrl;
          qrStatus.status = 'waiting_scan';
          qrStatus.updatedAt = new Date().toISOString();
          console.log('[SecondaryBot] 新 QR Code 已生成，等待手機 LINE 掃描...');
          if (resolveQr) resolveQr(qrStatus);
        } catch (qrErr) {
          console.error('[SecondaryBot] QR 生成 DataURL 錯誤:', qrErr.message);
        }
      },
      onPincodeRequest: (pin) => {
        if (!isCurrentFlow()) return;
        qrStatus.pin = pin;
        qrStatus.status = 'waiting_pin';
        qrStatus.updatedAt = new Date().toISOString();
        console.log(`[SecondaryBot] 請在手機 LINE 填入驗證碼: [ ${pin} ]`);
      },
    }).then(async (loggedClient) => {
      // QR flow 已失效（logout/clear 或已有更新 flow）：只收尾這次連線，不可復活或覆寫新狀態。
      const abandonStaleLogin = async () => {
        await discardAuthTokenSync(loggedClient.base);
        if (resolveQr) resolveQr({ ...qrStatus });
      };

      if (!isCurrentFlow()) {
        await abandonStaleLogin();
        return;
      }
      // 已有其他已登入 client（例如登入後 force 重新掃碼）：提交新 QR session 前先遞增
      // session epoch、把新 client 重新綁到新 epoch，並停用舊 client 的 listener。
      // 舊 session 晚到的 refresh / token 事件 / storage 寫入都必須失效，不可覆寫新 session 的憑證。
      const previousClient = client;
      if (previousClient && previousClient !== loggedClient) {
        sessionEpoch += 1;
        loginEpoch = sessionEpoch;
        if (loggedClient.base) loggedClient.base._authEpoch = loginEpoch;
        const previousBase = previousClient.base || previousClient;
        const newBase = loggedClient.base || loggedClient;
        if (previousBase && previousBase !== newBase) {
          void discardAuthTokenSync(previousBase);
        }
      }
      attachClientPersistence(loggedClient);
      consecutiveQrFailures = 0;
      // QR 已成功：背景清除限制冷卻（不阻塞登入成功流程）。
      void setQrRestrictionUntil(0);
      if (!isCurrentFlow()) {
        await abandonStaleLogin();
        return;
      }
      const profile = loggedClient.base?.profile || await loggedClient.getMyProfile().catch((profileErr) => {
        console.warn('[SecondaryBot] 取得個人資料失敗:', profileErr?.message || String(profileErr));
        return null;
      });
      if (!isCurrentFlow()) {
        await abandonStaleLogin();
        return;
      }

      try {
        await persistSecondaryBotCredentials(loggedClient, loggedClient.authToken);
      } catch (persistErr) {
        console.warn('[SecondaryBot] 持久化登入憑證失敗:', persistErr?.message || String(persistErr));
      }
      if (!isCurrentFlow()) {
        await abandonStaleLogin();
        return;
      }
      // 所有 await 與檢查完成後才同步提交 client / profile / logged_in 狀態，
      // 避免舊 flow 在 await 期間留下半套狀態或蓋掉新 flow。
      client = loggedClient;
      currentProfile = profile;
      initCooldownUntil = 0;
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
      // 所有 await 完成且 qrStatus 已切為 logged_in 後才解除 isLoggingIn，
      // 避免 /status 在登入完成前重複觸發 initSecondaryBot restore。
      isLoggingIn = false;
      console.log(`[SecondaryBot] 副機器人已上線！使用者: ${currentProfile?.displayName || '未知'} 裝置: ${currentDeviceProfile.id}`);
      recordDeviceSuccess();
      if (resolveQr) resolveQr(qrStatus);
    }).catch(async (err) => {
      if (!isCurrentFlow()) {
        // 舊 flow / 舊 session 的失敗：不可覆寫 qrStatus / isLoggingIn，僅回覆現有狀態。
        if (resolveQr) resolveQr({ ...qrStatus });
        return;
      }
      const rawMsg = getErrorDetailText(err);
      const restrictionError = isQrIdentityRestrictionError(err);
      const lineRestricted = isLineRestrictionError(err);
      isLoggingIn = false;
      riskLearner.analyzeError(err, { phase: 'qr_login' });
      if (lineRestricted) {
        // LINE 帳號層級限制：無論是否有 in-memory client 都清除已保存憑證（避免下次 restore 再打 LINE）、
        // 停止所有自動流量並暫停掃碼 24 小時。
        consecutiveQrFailures = 0;
        const qrEpoch = sessionEpoch;
        const lineRestrictionMsg = `LINE 限制了此副帳號（${getLineRestrictionCode(err) || 'RESTRICTED'}），已暫停掃碼，請稍後再試。`;
        void setQrRestrictionUntil(Date.now() + RESTRICTION_QR_COOLDOWN_MS);
        await clearSecondaryBotSession({ error: lineRestrictionMsg });
        // 只有本次 clear 造成的 epoch 遞增且 QR flow 未被取代時，才可寫入限制錯誤訊息；
        // 期間若有新的 QR flow / 其他清除，保留現有狀態。
        if (qrFlowSeq === loginFlow && sessionEpoch === qrEpoch + 1) {
          qrStatus = {
            status: 'error',
            url: null,
            qrDataUrl: null,
            pin: null,
            error: lineRestrictionMsg,
            updatedAt: new Date().toISOString(),
          };
        }
        console.error('[SecondaryBot] 登入過程失敗（LINE 限制了此副帳號，已停止自動操作）:', rawMsg);
        if (resolveQr) resolveQr(qrStatus);
        return;
      }

      if (previousLoggedInQr && client) {
        // 已登入 client 仍可用：force QR 失敗不可讓 /status 掉成 offline，維持 logged_in 並附上錯誤。
        if (restrictionError) {
          consecutiveQrFailures++;
          const backoffMinutes = getQrRestrictionBackoffMinutes(consecutiveQrFailures);
          const until = Date.now() + backoffMinutes * 60 * 1000;
          void setQrRestrictionUntil(until);
          qrStatus = {
            ...previousLoggedInQr,
            error: `LINE 暫時限制了條碼身分驗證（常見於短時間多次掃碼或雲端共用 IP 風控），請靜候 ${backoffMinutes} 分鐘後再重新掃碼。`,
            updatedAt: new Date().toISOString(),
          };
        } else {
          consecutiveQrFailures = 0;
          qrStatus = {
            ...previousLoggedInQr,
            error: rawMsg,
            updatedAt: new Date().toISOString(),
          };
        }
        console.error('[SecondaryBot] 登入過程失敗（已登入 client 維持線上）:', rawMsg);
        if (resolveQr) resolveQr(qrStatus);
        return;
      }

      qrStatus.status = 'error';
      if (restrictionError) {
        consecutiveQrFailures++;
        const backoffMinutes = getQrRestrictionBackoffMinutes(consecutiveQrFailures);
        const until = Date.now() + backoffMinutes * 60 * 1000;
        // setQrRestrictionUntil 同步套用 in-memory 冷卻；先回錯誤、背景持久化，
        // 避免遠端 PUT / pending flush 阻塞 /login-qr 回應與輪詢。
        void setQrRestrictionUntil(until);
        qrStatus.error = `LINE 暫時限制了條碼身分驗證（常見於短時間多次掃碼或雲端共用 IP 風控），請靜候 ${backoffMinutes} 分鐘後再重新掃碼。`;
      } else {
        consecutiveQrFailures = 0;
        qrStatus.error = rawMsg;
      }
      qrStatus.updatedAt = new Date().toISOString();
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
    // 只有目前 flow 的同步錯誤才可改狀態；舊 flow 不可覆寫新 flow。
    if (isCurrentFlow()) {
      isLoggingIn = false;
      const errMsg = getErrorDetailText(err);
      if (isLineRestrictionError(err)) {
        // LINE 帳號層級限制：無論是否有 in-memory client 都清除已保存憑證並暫停掃碼 24 小時
        // （同步套用 in-memory 冷卻，背景持久化）。
        consecutiveQrFailures = 0;
        const qrEpoch = sessionEpoch;
        void setQrRestrictionUntil(Date.now() + RESTRICTION_QR_COOLDOWN_MS);
        const lineRestrictionMsg = `LINE 限制了此副帳號（${getLineRestrictionCode(err) || 'RESTRICTED'}），已暫停掃碼，請稍後再試。`;
        await clearSecondaryBotSession({ error: lineRestrictionMsg });
        if (qrFlowSeq === loginFlow && sessionEpoch === qrEpoch + 1) {
          qrStatus = {
            status: 'error',
            url: null,
            qrDataUrl: null,
            pin: null,
            error: lineRestrictionMsg,
            updatedAt: new Date().toISOString(),
          };
        }
      } else if (previousLoggedInQr && client) {
        qrStatus = { ...previousLoggedInQr, error: errMsg, updatedAt: new Date().toISOString() };
      } else {
        qrStatus.status = 'error';
        qrStatus.error = errMsg;
        qrStatus.updatedAt = new Date().toISOString();
      }
    }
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

const pendingUnsendTimers = new Set();

function clearPendingUnsendTimers() {
  for (const timer of pendingUnsendTimers) {
    clearTimeout(timer);
  }
  pendingUnsendTimers.clear();
}

// 清除目前副帳號 session（logout 與憑證 revoked 共用）：
// 先同步遞增 session epoch + 清空狀態（讓 in-flight restore / QR / persist 全部失效，且 clearing 期間
// /status 不再回 online），再停用同步 listener、等已排隊的憑證寫入結束，最後清 D1，
// 避免舊 token 被寫回或 logout 後被還原復活。
async function clearSecondaryBotSession({ error = null } = {}) {
  // 1) 任何 await 前同步完成：進入 clearing、遞增 epoch、停 keepalive、取消待收回計時器、抓出舊 base。
  sessionClearing = true;
  sessionEpoch += 1;
  const clearEpoch = sessionEpoch;
  stopKeepAliveTimer();
  clearPendingUnsendTimers();
  const activeBase = client ? (client.base || client) : null;

  // 2) 同步清空狀態：clear 進行中 /status 不可再看到 online，restore / QR 也不得復活登入。
  client = null;
  currentProfile = null;
  joinedChatsCache = { data: null, expiresAt: 0 };
  groupContactsCache.clear();
  initCooldownUntil = 0;
  isLoggingIn = false;
  qrStatus = {
    status: 'idle',
    url: null,
    qrDataUrl: null,
    pin: null,
    error: error || null,
    updatedAt: new Date().toISOString(),
  };

  try {
    // 3) 停用舊 base 的 token listener，並等已排隊的憑證寫入結束。
    await discardAuthTokenSync(activeBase);
    if (sessionEpoch !== clearEpoch) return;

    await waitForCredentialPersistQueue();
    if (sessionEpoch !== clearEpoch) return;

    // 4) 清除遠端/本地 token；每次 await 後與副作用前都確認 epoch 未變（不可清到新 session）。
    await setSetting('secondary_bot_token', '').catch(() => {});
    if (sessionEpoch !== clearEpoch) return;
    // 遠端寫入失敗會留在 pending：最多再 flush 1 次（避免 /logout 超過 Worker 15 秒 timeout）。
    const tokenFlushed = await tryFlushPendingSetting('secondary_bot_token', 1, []).catch(() => false);
    if (sessionEpoch !== clearEpoch) return;
    if (!tokenFlushed && isSettingWritePending('secondary_bot_token')) {
      console.warn('[SecondaryBot] 無法從遠端清除副帳號憑證（將於下次寫入重試），重啟後可能自動還原');
    }

    // 5) 清除 storage 快照；其 pending flush 改為背景，不阻塞 /logout 回應。
    await dbStorage.clear().catch(() => {});
    if (sessionEpoch !== clearEpoch) return;
    void tryFlushPendingSetting('secondary_bot_storage', 1, [])
      .catch(() => false)
      .then((storageFlushed) => {
        if (sessionEpoch === clearEpoch && !storageFlushed && isSettingWritePending('secondary_bot_storage')) {
          console.warn('[SecondaryBot] 無法從遠端清除副帳號儲存快照（將於下次寫入重試）');
        }
      });
  } finally {
    // 第二個 clear 進來時 sessionEpoch 已不同：舊 clear 的 finally 不可重設旗標。
    if (sessionEpoch === clearEpoch) sessionClearing = false;
  }
}

async function logoutSecondaryBot() {
  stopKeepAliveTimer();
  initCooldownUntil = 0;
  consecutiveQrFailures = 0;
  joinedChatsCache = { data: null, expiresAt: 0 };
  groupContactsCache.clear();
  isLoggingIn = false;
  await clearSecondaryBotSession({ error: null });
  return { success: true };
}

// 記憶體防重複發送防抖鎖（原子化 Map：in-flight + 4 秒 TTL，避免併發重複發送）
const SEND_DEDUP_TTL_MS = 4000;
const MAX_SEND_DEDUP_ENTRIES = 256;
const recentSendDedup = new Map();

function pruneRecentSendDedup(now) {
  for (const [k, expiresAt] of recentSendDedup) {
    if (expiresAt <= now) recentSendDedup.delete(k);
  }
  while (recentSendDedup.size > MAX_SEND_DEDUP_ENTRIES) {
    const oldest = recentSendDedup.keys().next().value;
    if (oldest === undefined) break;
    recentSendDedup.delete(oldest);
  }
}

const MAX_GROUP_CONTACTS_CACHE = 64;

function getCachedGroupContacts(chatMid) {
  const entry = groupContactsCache.get(chatMid);
  if (!entry) return null;
  if (Date.now() >= entry.expiresAt) {
    groupContactsCache.delete(chatMid);
    return null;
  }
  // Refresh LRU order.
  groupContactsCache.delete(chatMid);
  groupContactsCache.set(chatMid, entry);
  return entry.data;
}

function setCachedGroupContacts(chatMid, data) {
  groupContactsCache.delete(chatMid);
  groupContactsCache.set(chatMid, { data, expiresAt: Date.now() + CHAT_CACHE_TTL_MS });
  while (groupContactsCache.size > MAX_GROUP_CONTACTS_CACHE) {
    const oldest = groupContactsCache.keys().next().value;
    if (oldest === undefined) break;
    groupContactsCache.delete(oldest);
  }
}

// 訊息變體 (避免完全相同特徵)。
// 每個變體都必須是主帳號 Worker webhook 會確定回覆課表的指令：webhook 會 trim 後
// 去掉開頭 ASCII `/` 或全形 `／`，再比對 SCHEDULE_COMMANDS（`課表`）。
// 不可使用無斜線的「課表」（會落入 AI 問答、非確定性）或「查課表」（非指令、不會回覆）。
const MESSAGE_VARIANTS = ['/課表', '／課表'];

function pickMessageVariant() {
  return MESSAGE_VARIANTS[Math.floor(Math.random() * MESSAGE_VARIANTS.length)];
}

async function unsendSecondaryBotMessage(messageId, expectedSession = null) {
  // 關機中：不可再對 LINE 發出收回請求（租約可能已交棒給新實例）。
  if (shuttingDown) return false;
  if (!client || !messageId || sessionClearing || Date.now() < qrRestrictionUntil) return false;
  if (
    expectedSession &&
    (sessionEpoch !== expectedSession.epoch || client !== expectedSession.client)
  ) {
    return false;
  }
  const opEpoch = sessionEpoch;
  const opClient = client;
  try {
    await behaviorSim.beforeUnsend();
    // await 期間若發生登出、憑證失效、帳號限制或 session 更換，立刻中止收回。
    if (
      sessionClearing ||
      sessionEpoch !== opEpoch ||
      client !== opClient ||
      Date.now() < qrRestrictionUntil
    ) {
      return false;
    }
    const seq = await opClient.base.getReqseq();
    if (
      sessionClearing ||
      sessionEpoch !== opEpoch ||
      client !== opClient ||
      Date.now() < qrRestrictionUntil
    ) {
      return false;
    }
    await opClient.base.talk.unsendMessage({
      seq,
      messageId: String(messageId),
    });
    console.log(`[SecondaryBot] 已成功收回訊息 (ID: ${messageId})`);
    return true;
  } catch (err) {
    console.warn(`[SecondaryBot] 收回訊息失敗 (ID: ${messageId}):`, err?.message || String(err));
    // 收回失敗若為憑證失效/帳號限制，仍清除 session（不重試），維持回傳 false。
    await handleSecondaryBotSessionFailure(err, { opEpoch, opClient });
    return false;
  }
}

async function ensureSecondaryBotClient() {
  if (shuttingDown) {
    throw new Error('副帳號橋接服務正在關閉，請稍後再試');
  }
  if (sessionClearing) {
    throw new Error('副帳號正在登出中，請稍後再試');
  }
  if (!client || qrStatus.status !== 'logged_in') {
    const savedToken = await getSetting('secondary_bot_token');
    if (sessionClearing) {
      throw new Error('副帳號正在登出中，請稍後再試');
    }
    if (!savedToken || !savedToken.trim()) {
      throw new Error('副帳號尚未登入，請先於管理後台點選「掃碼登入副帳號」完成登入。');
    }
    // 限制冷卻期間不可觸發 restore（避免對 LINE 發出任何請求），並回報冷卻訊息。
    await ensureQrRestrictionLoaded();
    if (sessionClearing) {
      throw new Error('副帳號正在登出中，請稍後再試');
    }
    if (Date.now() < qrRestrictionUntil) {
      throw new Error(getRestrictionCooldownMessage());
    }
    await initSecondaryBot();
    if (sessionClearing) {
      throw new Error('副帳號正在登出中，請稍後再試');
    }
    if (!client || qrStatus.status !== 'logged_in') {
      if (!instanceLease.isInstanceLeaseOwner()) {
        throw new Error('副帳號橋接服務正在切換（另一個實例持有連線），請稍後再試。');
      }
      throw new Error('副帳號登入態已過期，請於管理後台重新掃碼登入');
    }
  }
  // 已有 client 但租約已過期/被接手時也不可再送請求：嘗試重新取得租約，
  // 失敗即 fail-closed，避免舊 instance 與新 instance 同時使用同一組 refresh token。
  if (!instanceLease.isInstanceLeaseOwner()) {
    let reacquired = false;
    try {
      reacquired = await instanceLease.acquireInstanceLease();
    } catch {
      /* treat as not owner */
    }
    if (!reacquired) {
      throw new Error('副帳號橋接服務正在切換（另一個實例持有連線），請稍後再試。');
    }
  }
  return client;
}

function isAuthRetryableError(err) {
  if (isCredentialRevokedError(err)) return true;
  const status = Number(err?.status ?? err?.data?.status);
  if (status === 401 || status === 119) return true;
  const text = collectErrorCodeTexts(err).join('\n');
  if (!text) return false;
  return (
    /(?:^|[^A-Za-z0-9_])(MUST_REFRESH_V3_TOKEN|NOT_AUTHORIZED_DEVICE|V3_TOKEN_CLIENT_LOGGED_OUT|AUTHENTICATION_FAILED|INVALID_AUTH_TOKEN|NotAuthorized|UNAUTHORIZED)(?=$|[^A-Za-z0-9_])/i.test(text) ||
    /(?:^|[\s(=])(?:http\s*)?(?:status\s*[=:]?\s*)?(?:401|119)(?=$|[\s),;])/i.test(text) ||
    /\b(?:auth(?:entication)?|access|refresh)\s+token\b/i.test(text)
  );
}

async function withSecondaryBotAuthRetry(operation) {
  const activeClient = await ensureSecondaryBotClient();
  const opEpoch = sessionEpoch;
  const opClient = activeClient;
  // 過期請求偵測：session 被清除/更換（epoch 變）或目前 client 已被換掉（新版 QR/restore）。
  const isStale = () => sessionEpoch !== opEpoch || client !== opClient;

  const runRetryOperation = async (targetClient) => {
    const isTargetStale = () => sessionEpoch !== opEpoch || client !== targetClient;
    try {
      return await operation(targetClient);
    } catch (retryErr) {
      if (isTargetStale()) throw retryErr;
      if (isLineRestrictionError(retryErr)) {
        await handleSecondaryBotSessionFailure(retryErr, { opEpoch, opClient: targetClient });
        throw new Error(`LINE 限制了此副帳號（${getLineRestrictionCode(retryErr) || 'RESTRICTED'}），已停止自動操作並清除登入狀態，請稍後再重新掃碼。`);
      }
      if (isCredentialRevokedError(retryErr)) {
        console.warn('[SecondaryBot] 強制續期/重連後重試仍偵測到登入狀態失效（revoked），將清除副帳號登入狀態');
        await handleSecondaryBotSessionFailure(retryErr, { opEpoch, opClient: targetClient });
        throw new Error('副帳號登入狀態已失效，請於管理後台重新掃碼登入。');
      }
      throw retryErr;
    }
  };

  try {
    return await operation(activeClient);
  } catch (err) {
    // LINE 帳號層級限制（ABUSE_BLOCK / BANNED / EXCESSIVE_ACCESS）：不續期、不重試、不重連，
    // 立刻清除登入狀態並暫停 QR 掃碼 24 小時。
    if (isLineRestrictionError(err)) {
      if (isStale()) throw err;
      await handleSecondaryBotSessionFailure(err, { opEpoch, opClient });
      throw new Error(`LINE 限制了此副帳號（${getLineRestrictionCode(err) || 'RESTRICTED'}），已停止自動操作並清除登入狀態，請稍後再重新掃碼。`);
    }
    if (!isAuthRetryableError(err)) throw err;

    // 憑證已被 LINE 登出/裝置未授權：只嘗試一次續期，失敗就清除狀態並要求重新掃碼，
    // 不呼叫 initSecondaryBot({ forceReconnect: true }) 反覆用同一組失效憑證登入。
    if (isCredentialRevokedError(err)) {
      const errMsg = getErrorDetailText(err);
      // 過期請求（已 logout / 已被新 session 取代）不可再續期或清除任何狀態。
      if (isStale()) throw err;
      if (isDefinitiveLoggedOutError(err)) {
        // LINE 已明確回報 V3_TOKEN_CLIENT_LOGGED_OUT：refresh token 已失效，強制續期必定失敗且多打一次 LINE。
        console.warn('[SecondaryBot] 偵測到 Token 已被 LINE 強制登出（V3_TOKEN_CLIENT_LOGGED_OUT），直接清除登入狀態:', errMsg);
        await handleSecondaryBotSessionFailure(err, { opEpoch, opClient });
        throw new Error('副帳號登入狀態已失效，請於管理後台重新掃碼登入。');
      }
      console.warn('[SecondaryBot] 偵測到登入狀態已失效（revoked），嘗試強制續期一次:', errMsg);
      let refreshErr = null;
      const refreshed = await refreshSecondaryBotTokenIfNeeded(activeClient, { force: true })
        .then((ok) => ok === true)
        .catch((caught) => {
          refreshErr = caught;
          console.warn('[SecondaryBot] 強制續期失敗，將清除登入狀態:', caught?.message || String(caught));
          return false;
        });
      // 續期期間 session 已被清除/替換：不可清掉或覆寫新的 session。
      if (isStale()) throw err;
      if (refreshErr && isLineRestrictionError(refreshErr)) {
        await handleSecondaryBotSessionFailure(refreshErr, { opEpoch, opClient });
        throw new Error(`LINE 限制了此副帳號（${getLineRestrictionCode(refreshErr) || 'RESTRICTED'}），已停止自動操作並清除登入狀態，請稍後再重新掃碼。`);
      }
      if (refreshed) {
        if (isStale()) throw err;
        return await runRetryOperation(activeClient);
      }
      if (isStale()) throw err;
      await handleSecondaryBotSessionFailure(refreshErr && isCredentialRevokedError(refreshErr) ? refreshErr : err, { opEpoch, opClient });
      throw new Error('副帳號登入狀態已失效，請於管理後台重新掃碼登入。');
    }

    console.warn('[SecondaryBot] 偵測到憑證逾時或異常，嘗試自動續期並重連:', err?.message || String(err));
    if (isStale()) throw err;
    let refreshErr = null;
    const refreshed = await refreshSecondaryBotTokenIfNeeded(activeClient, { force: true })
      .then((ok) => ok === true)
      .catch((caught) => {
        refreshErr = caught;
        return false;
      });
    if (isStale()) throw err;
    if (refreshErr && isLineRestrictionError(refreshErr)) {
      await handleSecondaryBotSessionFailure(refreshErr, { opEpoch, opClient });
      throw new Error(`LINE 限制了此副帳號（${getLineRestrictionCode(refreshErr) || 'RESTRICTED'}），已停止自動操作並清除登入狀態，請稍後再重新掃碼。`);
    }
    if (refreshErr && isCredentialRevokedError(refreshErr)) {
      await handleSecondaryBotSessionFailure(refreshErr, { opEpoch, opClient });
      throw new Error('副帳號登入狀態已失效，請於管理後台重新掃碼登入。');
    }
    if (refreshed) {
      if (isStale()) throw err;
      return await runRetryOperation(activeClient);
    }
    // 只有仍屬於同一 session 的請求才可觸發強制重連，避免過期請求覆寫新 session。
    if (isStale()) throw err;
    await initSecondaryBot({ forceReconnect: true });
    // 重連期間 session 被清除/替換：不可用新 session 重試過期請求。
    if (sessionEpoch !== opEpoch) throw err;
    const retryClient = await ensureSecondaryBotClient();
    // ensure 期間若 session 又變了、client 尚未被換成新的（重連未生效），或又被換掉，放棄這次重試。
    if (sessionEpoch !== opEpoch || client !== retryClient || retryClient === opClient) throw err;
    return await runRetryOperation(retryClient);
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

  // 原子化防短時間重複發送：在第一個 await 前即同步佔位，避免併發重複發送。
  const sendKey = `${cleanTarget}::${cleanMsg}`;
  let dedupReserved = false;
  if (!options.dryRun) {
    const now = Date.now();
    pruneRecentSendDedup(now);
    const existingExpiresAt = recentSendDedup.get(sendKey);
    if (existingExpiresAt && existingExpiresAt > now) {
      console.warn(`[SecondaryBot] 4 秒內偵測到重複發送請求 (${sendKey})，自動略過重複發送`);
      return { success: true, deduplicated: true, message: cleanMsg };
    }
    // In-flight 期間給較寬的佔位上限，發送完成後會更新為 now + SEND_DEDUP_TTL_MS；失敗則移除以允許重試。
    recentSendDedup.set(sendKey, now + 30_000);
    dedupReserved = true;
  }

  try {
    await ensureSecondaryBotClient();
    let opEpoch = sessionEpoch;
    let opClient = client;

    const assertOpSessionCurrent = () => {
      if (sessionClearing) {
        throw new Error('副帳號正在登出中，請稍後再試');
      }
      if (Date.now() < qrRestrictionUntil) {
        throw new Error(getRestrictionCooldownMessage());
      }
      if (!opClient || sessionEpoch !== opEpoch || client !== opClient) {
        throw new Error('副帳號登入狀態已變更或失效，已中止發送。');
      }
    };

    // 認證類失敗（憑證失效 / LINE 帳號限制）：交共用 helper 清除 session，並停止本次操作。
    // 先記錄失敗當下 session 是否仍屬於本次操作：clear 會同步遞增 epoch 並清空 client，
    // 所以必須在任何 await 前判斷，才能在清除成功時回傳 friendly error、session 已被替換時重拋原錯誤。
    const throwIfAuthFailure = async (error) => {
      const isAuthFailure = isLineRestrictionError(error) || isCredentialRevokedError(error);
      if (!isAuthFailure) return;
      const wasCurrent = sessionEpoch === opEpoch && client === opClient;
      await handleSecondaryBotSessionFailure(error, { opEpoch, opClient });
      if (!wasCurrent) throw error;
      if (isLineRestrictionError(error)) {
        throw new Error(`LINE 限制了此副帳號（${getLineRestrictionCode(error) || 'RESTRICTED'}），已停止自動操作並清除登入狀態，請稍後再重新掃碼。`);
      }
      throw new Error('副帳號登入狀態已失效，請於管理後台重新掃碼登入。');
    };

    console.log(`[SecondaryBot] 正在搜尋目標群組: "${cleanTarget}"...`);
    let chats;
    if (joinedChatsCache.data && Date.now() < joinedChatsCache.expiresAt) {
      chats = joinedChatsCache.data;
    } else {
      chats = await withSecondaryBotAuthRetry(c => c.fetchJoinedChats());
      // 若 fetchJoinedChats 觸發了強制重連，client 可能已更新為新實例；
      // 重新綁定 opEpoch/opClient，避免後續 sendMessage 發生限制/revoked 時被誤判為過期 client。
      opEpoch = sessionEpoch;
      opClient = client;
      assertOpSessionCurrent();
      joinedChatsCache = { data: chats, expiresAt: Date.now() + CHAT_CACHE_TTL_MS };
    }

    const searchTargets = [cleanTarget];
    if (/^[Cc][0-9a-f]{32}$/.test(cleanTarget)) {
      try {
        // 先走 PRIMARY KEY 精確索引查詢，避免 LOWER(group_id) 全表掃描。
        let mapped = await db.get('SELECT group_name FROM line_groups WHERE group_id = ?', [cleanTarget]);
        if (!mapped) {
          const altId = cleanTarget[0] === 'C'
            ? `c${cleanTarget.slice(1).toLowerCase()}`
            : `C${cleanTarget.slice(1).toLowerCase()}`;
          mapped = await db.get('SELECT group_name FROM line_groups WHERE group_id = ?', [altId]);
        }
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
      assertOpSessionCurrent();
      try {
        targetChat = await opClient.getChat(cleanTarget);
      } catch (e) {
        await throwIfAuthFailure(e);
      }
    }

    if (!targetChat) {
      const chatNames = chats.map(c => c.name || c.raw?.chatName).filter(Boolean);
      throw new Error(`副帳號尚未加入名稱為「${searchTargets[searchTargets.length - 1]}」的群組。副帳號目前所在群組有: [${chatNames.join('、') || '無'}]`);
    }

    // 構造 Mention metadata
    let contentMetadata = undefined;
    const mentionees = [];
    if (Array.isArray(options.mentions) && options.mentions.length > 0) {
      let groupContacts = getCachedGroupContacts(targetChat.mid) || [];
      if (groupContacts.length === 0) {
        assertOpSessionCurrent();
        try {
          const chatInfo = await opClient.base.talk.getChats({ chatMids: [targetChat.mid], withMembers: true });
          const rawMids = chatInfo.chats?.[0]?.extra?.groupExtra?.memberMids;
          if (rawMids && typeof rawMids === 'object') {
            const mids = Object.keys(rawMids);
            if (mids.length > 0) {
              assertOpSessionCurrent();
              groupContacts = await opClient.base.talk.getContacts({ mids });
              setCachedGroupContacts(targetChat.mid, groupContacts);
            }
          }
        } catch (e) {
          await throwIfAuthFailure(e);
          console.warn('[SecondaryBot] 取得群組成員聯絡資訊略過:', e.message);
        }
      }

      for (const m of options.mentions) {
        if (m.all) {
          let s = Number(m.start);
          let e = Number(m.end);
          const allAt = (start, end) => !isNaN(start) && !isNaN(end) && start >= 0 && end > start
            && end <= cleanMsg.length && cleanMsg.slice(start, end) === '@All'
            && isAllMentionBoundary(cleanMsg, start);
          // 與 user mention 相同的區間防護：區間超出訊息、不是完整 '@All' token 時，
          // 重新定位合法的 '@All'；找不到就不加入 mentionee，避免送出壞 metadata。
          if (!allAt(s, e)) {
            const idx = findAllMentionIndex(cleanMsg);
            if (idx !== -1) {
              s = idx;
              e = idx + '@All'.length;
            }
          }
          if (allAt(s, e)) {
            mentionees.push({ S: String(s), E: String(e), A: "1" });
          } else {
            console.warn(`[SecondaryBot] 標記區間 [${s}, ${e}) 不是有效的 @All 區間，略過 MENTION metadata 防護崩潰`);
          }
        } else {
          const targetMid = String(m.mid || '').trim().toLowerCase();
          const targetName = String(m.name || options.mentionName || '').trim();
          const matchResult = matchGroupMember(groupContacts, targetName, targetMid);

          if (matchResult) {
            const matchedMid = matchResult.mid;
            if (matchResult.method !== 'direct_mid') {
              console.log(`[SecondaryBot] 成功智慧比對 (${matchResult.method})「${targetName}」-> ${matchedMid} (${matchResult.displayName})`);
            }

            const cleanName = targetName.replace(/^[0-9\s號]+/, '').trim();
            const displayName = String(matchResult.displayName || '').trim();
            const allowedTags = [`@${targetName}`, `@${cleanName}`, `@${displayName}`].filter((t) => t.length > 1);
            const tagAt = (start, end) => !isNaN(start) && !isNaN(end) && start >= 0 && end > start
              && end <= cleanMsg.length && allowedTags.includes(cleanMsg.slice(start, end));
            let s = Number(m.start);
            let e = Number(m.end);
            if (!tagAt(s, e)) {
              let foundIdx = -1;
              let tagLen = 0;
              for (const cand of allowedTags) {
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

            if (tagAt(s, e)) {
              mentionees.push({ S: String(s), E: String(e), M: matchedMid });
            } else {
              console.warn(`[SecondaryBot] 標記區間 [${s}, ${e}) 與標註名稱「${targetName}」不符，略過 MENTION metadata 防護崩潰`);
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
    assertOpSessionCurrent();

    // 隨機化：只有明確 useVariant === true 且沒有任何 mention 時才使用訊息變體（預設不替換）
    const variantMsg = (options.useVariant === true && !(Array.isArray(options.mentions) && options.mentions.length > 0)) ? pickMessageVariant() : cleanMsg;

    // 真正送出前才等待限流槽位（dryRun 已在上面提前 return）；單次等待有上限（3 秒），
    // 留足夠預算給 behaviorSim 與 LINE API，避免超過 Worker 的 15 秒逾時。
    await rateLimiter.waitForSlot(3000);
    assertOpSessionCurrent();

    console.log(`[SecondaryBot] 找到群組: "${targetChat.name || targetChat.mid}"，發送訊息: "${variantMsg}" (裝置: ${currentDeviceProfile.id})`);
    let sent;
    try {
      sent = await opClient.base.talk.sendMessage({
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
      await throwIfAuthFailure(err);
      throw err;
    }

    if (dedupReserved) {
      recentSendDedup.set(sendKey, Date.now() + SEND_DEDUP_TTL_MS);
    }
    const msgId = sent && sent.id;
    console.log(`[SecondaryBot] 發送成功 (ID: ${msgId || '未知'}): "${variantMsg}" -> "${targetChat.name || targetChat.mid}"`);

    // 隨機化：unsend 延遲抖動 (2-4 秒) + 人類猶豫；綁定 session epoch/client 並於 clear 時取消。
    if (options.unsendAfterMs && msgId) {
      const baseDelay = parseInt(options.unsendAfterMs, 10) || 2500;
      const unsendDelay = baseDelay + Math.random() * 1500;
      const expectedSession = { epoch: opEpoch, client: opClient };
      const timer = setTimeout(() => {
        pendingUnsendTimers.delete(timer);
        unsendSecondaryBotMessage(msgId, expectedSession).catch(() => {});
      }, unsendDelay);
      pendingUnsendTimers.add(timer);
      if (typeof timer.unref === 'function') {
        timer.unref();
      }
    }

    return {
      success: true,
      messageId: msgId,
      chatId: targetChat.mid,
      chatName: targetChat.name || targetChat.raw?.chatName,
      message: variantMsg,
      deviceProfile: currentDeviceProfile.id,
    };
  } catch (err) {
    if (dedupReserved) {
      recentSendDedup.delete(sendKey);
    }
    throw err;
  }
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

// @All 必須是獨立 token（避免把 "@Allison" 的前 4 字當成全體標註）
function isAllMentionBoundary(text, idx) {
  const before = idx > 0 ? text[idx - 1] : '';
  const after = idx + 4 < text.length ? text[idx + 4] : '';
  return (!before || !/[A-Za-z0-9_]/.test(before)) && (!after || !/[A-Za-z0-9_]/.test(after));
}

function findAllMentionIndex(text) {
  const re = /@All(?![A-Za-z0-9_])/g;
  let m;
  while ((m = re.exec(text)) !== null) {
    if (isAllMentionBoundary(text, m.index)) return m.index;
  }
  return -1;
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
let qrStartPending = false;
let keepAliveTimer = null;
let keepAliveActive = false;
let keepAliveInFlight = null;
// Set once shutdown starts: no new LINE work/persistence may begin, and shutdown
// waits for tracked work before the bridge releases its instance lease.
let shuttingDown = false;
let initCooldownUntil = 0;
let lastQrStartAt = 0;
let consecutiveQrFailures = 0;
let qrRestrictionUntil = 0;
let qrRestrictionLoaded = false;
let joinedChatsCache = { data: null, expiresAt: 0 };
const groupContactsCache = new Map();

async function shutdownSecondaryBot() {
  // Stop accepting new work first, but do NOT bump the session epoch yet: an
  // in-flight restore/keepalive may be waiting on LINE token rotation, and the
  // rotated access/refresh token must still be persisted before the lease is
  // released. Bumping the epoch here would make persist/isClientAuthCurrent
  // discard it, stranding the next instance on a stale refresh token.
  shuttingDown = true;
  stopKeepAliveTimer();
  clearPendingUnsendTimers();
  if (initPromise) {
    try {
      await initPromise;
    } catch {
      /* ignore restore errors during shutdown */
    }
  }
  if (keepAliveInFlight) {
    try {
      await keepAliveInFlight;
    } catch {
      /* ignore keepalive errors during shutdown */
    }
  }
  // Persist whatever those operations rotated while the old epoch was current.
  await waitForCredentialPersistQueue().catch(() => {});

  // Now fence late callbacks (QR/unsend/stragglers) so nothing can write after
  // the bridge releases the lease, then flush again for anything queued before.
  sessionEpoch += 1;
  if (riskLearner && riskLearner.saveTimer) {
    await riskLearner.savePatterns().catch(() => {});
  }
  await waitForCredentialPersistQueue().catch(() => {});
}

// 租約遺失時停止本實例的自動化（保留 D1 憑證給新持有者）。
instanceLease.setInstanceLeaseLostHandler(() => handleInstanceLeaseLost());

module.exports = {
  initSecondaryBot,
  checkSecondaryBotStatus,
  startSecondaryBotQrLogin,
  getSecondaryBotQrStatus,
  logoutSecondaryBot,
  clearSecondaryBotSession,
  shutdownSecondaryBot,
  acquireInstanceLease: instanceLease.acquireInstanceLease,
  releaseInstanceLease: instanceLease.releaseInstanceLease,
  stopInstanceLeaseRenewal: instanceLease.stopInstanceLeaseRenewal,
  isInstanceLeaseOwner: instanceLease.isInstanceLeaseOwner,
  handleInstanceLeaseLost,
  sendViaSecondaryBot,
  triggerScheduleViaSecondaryBot,
  getSecondaryBotJoinedGroups,
  unsendSecondaryBotMessage,
  normalizeMemberName,
  matchGroupMember,
  isAllMentionBoundary,
  findAllMentionIndex,
  resolveSecondaryBotTarget,
  DbSettingsStorage,
  dbStorage,
  persistSecondaryBotCredentials,
  waitForCredentialPersistQueue,
  attachAuthTokenSync,
  attachClientPersistence,
  mergeCredentialPayload,
  isAuthRetryableError,
  isCredentialRevokedError,
  isDefinitiveLoggedOutError,
  isLineRestrictionError,
  getLineRestrictionCode,
  RESTRICTION_QR_COOLDOWN_MS,
  isQrIdentityRestrictionError,
  getQrRestrictionBackoffMinutes,
  buildLineClientOptions,
  LEGY_TRANSPORT,
  refreshSecondaryBotTokenIfNeeded,
  ensureSecondaryBotClient,
  stopKeepAliveTimer,
  clearPendingUnsendTimers,
  simulateNetworkLatency,
  recordLatencySample,
  latencySamples,
  getCurrentDeviceProfile,
  rateLimiter,
  riskLearner,
  behaviorSim,
  AdaptiveRateLimiter,
};