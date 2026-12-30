/**
 * 副帳號外部橋接服務 (Morrow Secondary Bot Bridge)
 *
 * 以 Node.js 內建模組包裝 server/secondaryBot.js，提供受 Bearer Token 保護的 HTTP API，
 * 讓 Cloudflare Worker 可以在不引入 @evex-dev/linejs、不執行 LINE 輪詢的前提下，
 * 透過外部程序操作副帳號（狀態查詢、QR 登入、群組列表、觸發課表、測試發送、收回訊息）。
 *
 * 環境變數：
 * - SECONDARY_BOT_BRIDGE_TOKEN（必填）：呼叫端必須帶 Authorization: Bearer <token>，未設定則拒絕啟動。
 * - PORT（選填，預設 8790）
 * - HOST（選填，預設 127.0.0.1；僅監聽本機，請透過 HTTPS 反向代理／通道對外提供服務）
 *
 * 內建濫用防護（每個 handler 實例獨立計數）：全域與單一 IP 每分鐘請求上限、
 * 單一 IP 未授權嘗試上限、並行請求上限，以及本地設定 secondary_bot_enabled='0' 時的寫入停用開關。
 *
 * 注意：所有請求日誌僅記錄方法與路徑，不記錄標頭或請求內容，錯誤訊息會先遮蔽權杖。
 */
'use strict';

const http = require('node:http');
const crypto = require('node:crypto');

const DEFAULT_PORT = 8790;
const DEFAULT_HOST = '127.0.0.1';
const MAX_BODY_BYTES = 64 * 1024;
const MAX_ERROR_LENGTH = 400;
const DEFAULT_SEND_MESSAGE = '【副帳號測試發送】這是一則由副帳號發送的測試訊息。';

const RATE_LIMIT_WINDOW_MS = 60_000;
const GLOBAL_RATE_LIMIT_MAX = 300;
const CLIENT_RATE_LIMIT_MAX = 120;
const UNAUTHORIZED_RATE_LIMIT_MAX = 20;
const MAX_IN_FLIGHT_REQUESTS = 32;
const MAX_TRACKED_CLIENT_BUCKETS = 2048;
const STATE_CHANGING_PATHS = new Set(['/login-qr', '/logout', '/trigger', '/send', '/unsend']);

function sendJson(res, statusCode, payload, extraHeaders = {}) {
  const body = JSON.stringify(payload);
  const headers = {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...extraHeaders,
    'Content-Length': Buffer.byteLength(body),
  };
  res.writeHead(statusCode, headers);
  res.end(body);
}

function safeTokenEqual(provided, expected) {
  const a = crypto.createHash('sha256').update(String(provided ?? ''), 'utf8').digest();
  const b = crypto.createHash('sha256').update(String(expected ?? ''), 'utf8').digest();
  return crypto.timingSafeEqual(a, b);
}

/** Per-handler fixed-window limiter with opportunistic pruning (no external deps). */
function createWindowLimiter(windowMs, max, maxBuckets = MAX_TRACKED_CLIENT_BUCKETS) {
  const buckets = new Map();
  let lastPruneAt = 0;

  function prune(now) {
    if (now - lastPruneAt < windowMs && buckets.size <= maxBuckets) return;
    lastPruneAt = now;
    for (const [key, bucket] of buckets) {
      if (now - bucket.start >= windowMs) buckets.delete(key);
    }
    while (buckets.size > maxBuckets) {
      const oldest = buckets.keys().next().value;
      if (oldest === undefined) break;
      buckets.delete(oldest);
    }
  }

  return {
    allow(key, now = Date.now()) {
      prune(now);
      let bucket = buckets.get(key);
      if (!bucket || now - bucket.start >= windowMs) {
        bucket = { start: now, count: 0 };
        buckets.set(key, bucket);
      }
      if (bucket.count >= max) {
        return {
          allowed: false,
          retryAfterSec: Math.max(1, Math.ceil((bucket.start + windowMs - now) / 1000)),
        };
      }
      bucket.count += 1;
      return { allowed: true, retryAfterSec: 0 };
    },
  };
}

const LOOPBACK_REMOTE_ADDRESSES = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
const MAX_CLIENT_IP_LENGTH = 128;

function getClientIp(req, trustProxy = process.env.TRUST_PROXY === '1') {
  const headers = (req && req.headers) || {};
  const remote = req && req.socket && typeof req.socket.remoteAddress === 'string'
    ? req.socket.remoteAddress
    : '';
  const readHeader = (name) => {
    const raw = headers[name];
    const value = Array.isArray(raw) ? raw[0] : raw;
    return typeof value === 'string' && value.trim() ? value.trim() : '';
  };

  // Only trust the Cloudflare-injected client IP header when the peer is the
  // local tunnel (loopback). Otherwise a direct caller could spoof it and
  // bypass per-IP rate limits.
  if (LOOPBACK_REMOTE_ADDRESSES.has(remote)) {
    const cfValue = readHeader('cf-connecting-ip');
    if (cfValue) return cfValue.slice(0, MAX_CLIENT_IP_LENGTH);
  }
  // Render runs behind Cloudflare, so the observed header layout is:
  //   X-Forwarded-For: <client-supplied>, <real client>, <Cloudflare edge>, <Render proxy 10.x>
  // i.e. the LAST X-Forwarded-For entry is the Cloudflare edge / Render proxy,
  // not the client. The unforgeable client IP is CF-Connecting-IP (Cloudflare
  // also overwrites True-Client-IP), so prefer the Cloudflare headers first and
  // only fall back to XFF's last entry when no better header is present. All of
  // this is trusted only when the deployment explicitly opts in with
  // TRUST_PROXY=1.
  if (trustProxy) {
    const cfValue = readHeader('cf-connecting-ip');
    if (cfValue) return cfValue.slice(0, MAX_CLIENT_IP_LENGTH);
    const trueClientValue = readHeader('true-client-ip');
    if (trueClientValue) return trueClientValue.slice(0, MAX_CLIENT_IP_LENGTH);
    const realValue = readHeader('x-real-ip');
    if (realValue) return realValue.slice(0, MAX_CLIENT_IP_LENGTH);
    const xffHeader = headers['x-forwarded-for'];
    const xffValue = Array.isArray(xffHeader) ? xffHeader.join(',') : xffHeader;
    if (typeof xffValue === 'string' && xffValue.trim()) {
      const parts = xffValue.split(',').map((part) => part.trim()).filter(Boolean);
      const last = parts[parts.length - 1];
      if (last) return last.slice(0, MAX_CLIENT_IP_LENGTH);
    }
  }
  return remote.slice(0, MAX_CLIENT_IP_LENGTH) || 'unknown';
}

function isAuthorized(req, token) {
  const header = req.headers && req.headers.authorization;
  if (typeof header !== 'string') return false;
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  if (!match || !match[1]) return false;
  return safeTokenEqual(match[1].trim(), token);
}

/** 遮蔽權杖與常見敏感片段，並移除控制字元、限制長度。 */
function sanitizeMessage(input, token) {
  let text;
  if (input instanceof Error) text = input.message || String(input);
  else if (typeof input === 'string') text = input;
  else if (input === null || input === undefined) text = '';
  else text = String(input);

  if (token) {
    text = text.split(token).join('[redacted]');
  }
  text = text.replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [redacted]');
  text = text.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (text.length > MAX_ERROR_LENGTH) {
    text = `${text.slice(0, MAX_ERROR_LENGTH - 3)}...`;
  }
  return text || '未知錯誤';
}

function readRequestBody(req, limit = MAX_BODY_BYTES) {
  return new Promise((resolve) => {
    const declared = Number(req.headers && req.headers['content-length']);
    if (Number.isFinite(declared) && declared > limit) {
      req.resume();
      resolve({
        ok: false,
        status: 413,
        code: 'PAYLOAD_TOO_LARGE',
        error: `請求內容超過 ${Math.floor(limit / 1024)}KB 限制`,
      });
      return;
    }

    const chunks = [];
    let size = 0;
    let settled = false;

    const finish = (result) => {
      if (settled) return;
      settled = true;
      req.off('data', onData);
      req.off('end', onEnd);
      req.off('error', onError);
      resolve(result);
    };
    const onData = (chunk) => {
      size += chunk.length;
      if (size > limit) {
        req.resume();
        finish({
          ok: false,
          status: 413,
          code: 'PAYLOAD_TOO_LARGE',
          error: `請求內容超過 ${Math.floor(limit / 1024)}KB 限制`,
        });
        return;
      }
      chunks.push(chunk);
    };
    const onEnd = () => {
      finish({ ok: true, text: Buffer.concat(chunks).toString('utf8') });
    };
    const onError = () => {
      finish({ ok: false, status: 400, code: 'INVALID_BODY', error: '無法讀取請求內容' });
    };

    req.on('data', onData);
    req.on('end', onEnd);
    req.on('error', onError);
  });
}

async function readJsonObject(req, { allowEmpty = true } = {}) {
  const raw = await readRequestBody(req);
  if (!raw.ok) {
    return { ok: false, status: raw.status, payload: { success: false, error: raw.error, code: raw.code } };
  }
  const text = raw.text.trim();
  if (!text) {
    if (allowEmpty) return { ok: true, body: {} };
    return {
      ok: false,
      status: 400,
      payload: { success: false, error: '請求內容不可為空', code: 'INVALID_JSON' },
    };
  }
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    return {
      ok: false,
      status: 400,
      payload: { success: false, error: '請求內容必須為有效的 JSON 格式', code: 'INVALID_JSON' },
    };
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return {
      ok: false,
      status: 400,
      payload: { success: false, error: '請求內容必須為 JSON 物件', code: 'INVALID_JSON' },
    };
  }
  return { ok: true, body: parsed };
}

function toBool(value, fallback = false) {
  if (value === undefined || value === null) return fallback;
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return value === 1;
  if (typeof value === 'string') {
    const v = value.trim().toLowerCase();
    if (v === '1' || v === 'true' || v === 'yes') return true;
    if (v === '0' || v === 'false' || v === 'no' || v === '') return false;
  }
  return Boolean(value);
}

function validationError(error) {
  return { ok: false, status: 400, payload: { success: false, error, code: 'VALIDATION_ERROR' } };
}

function optionalStringField(value, fieldName, maxLength) {
  if (value === undefined || value === null) return { ok: true, value: undefined };
  if (typeof value !== 'string') return { ok: false, error: `${fieldName} 必須為字串` };
  const trimmed = value.trim();
  if (trimmed.length > maxLength) return { ok: false, error: `${fieldName} 長度不可超過 ${maxLength} 字元` };
  return { ok: true, value: trimmed || undefined };
}

function normalizeUser(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const displayName = typeof raw.displayName === 'string' ? raw.displayName : '';
  if (!displayName) return null;
  return {
    displayName,
    mid: typeof raw.mid === 'string' && raw.mid ? raw.mid : null,
  };
}

function normalizeQrState(raw, fallback = {}) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const status = typeof src.status === 'string' && src.status ? src.status : 'idle';
  const pinValue = src.pin === undefined || src.pin === null ? null : String(src.pin);
  return {
    status,
    url: typeof src.url === 'string' && src.url ? src.url : null,
    qrDataUrl: typeof src.qrDataUrl === 'string' && src.qrDataUrl ? src.qrDataUrl : null,
    pin: pinValue,
    error: typeof src.error === 'string' && src.error ? src.error : null,
    user: normalizeUser(src.user) || normalizeUser(fallback.user),
    deviceProfile:
      typeof src.deviceProfile === 'string'
        ? src.deviceProfile
        : typeof fallback.deviceProfile === 'string'
          ? fallback.deviceProfile
          : null,
  };
}

// '@All' 必須是獨立 token；避免把 "@Allison" 的前 4 字當成全體標註。
function findAllMentionIndex(text) {
  const re = /@All(?![A-Za-z0-9_])/g;
  let m;
  while ((m = re.exec(text)) !== null) {
    const before = m.index > 0 ? text[m.index - 1] : '';
    if (!before || !/[A-Za-z0-9_]/.test(before)) return m.index;
  }
  return -1;
}

function normalizeMentions(rawMentions) {
  const mentions = [];
  for (const item of rawMentions) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      return { ok: false, error: 'mentions 格式錯誤' };
    }
    const start = Number(item.start);
    const end = Number(item.end);
    if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end < 0) {
      return { ok: false, error: 'mentions 的 start/end 必須為非負整數' };
    }
    const entry = { start, end };
    if (item.all === true) entry.all = true;
    if (item.mid !== undefined && item.mid !== null) {
      if (typeof item.mid !== 'string') return { ok: false, error: 'mentions 的 mid 必須為字串' };
      const trimmedMid = item.mid.trim().toLowerCase();
      if (trimmedMid.length > 128) return { ok: false, error: 'mentions 的 mid 過長' };
      if (trimmedMid) entry.mid = trimmedMid;
    }
    if (item.name !== undefined && item.name !== null) {
      if (typeof item.name !== 'string') return { ok: false, error: 'mentions 的 name 必須為字串' };
      const trimmedName = item.name.trim();
      if (trimmedName.length > 100) return { ok: false, error: 'mentions 的 name 過長' };
      if (trimmedName) entry.name = trimmedName;
    }
    mentions.push(entry);
  }
  return { ok: true, mentions };
}

function ok(data) {
  return { status: 200, payload: { success: true, data } };
}

function buildRoutes() {
  return {
    '/health': {
      GET: async () => ({
        status: 200,
        payload: {
          success: true,
          data: { ok: true, service: 'morrow-secondary-bridge', timestamp: new Date().toISOString() },
        },
      }),
    },

    '/status': {
      GET: async ({ bot }) => ok(await bot.checkSecondaryBotStatus()),
    },

    '/login-qr': {
      POST: async ({ req, bot }) => {
        const parsed = await readJsonObject(req);
        if (!parsed.ok) return { status: parsed.status, payload: parsed.payload };
        const force = toBool(parsed.body.force, false);
        const data = await bot.startSecondaryBotQrLogin(force);
        return ok(normalizeQrState(data));
      },
    },

    '/qr-status': {
      GET: async ({ bot }) => ok(normalizeQrState(await bot.getSecondaryBotQrStatus())),
    },

    '/groups': {
      GET: async ({ bot }) => {
        const rawGroups = await bot.getSecondaryBotJoinedGroups();
        const list = Array.isArray(rawGroups)
          ? rawGroups
              .filter((g) => g && typeof g === 'object')
              .map((g) => ({
                id: typeof g.id === 'string' ? g.id : '',
                name: typeof g.name === 'string' ? g.name : '',
              }))
              .filter((g) => g.id && g.name)
          : [];
        return ok(list);
      },
    },

    '/logout': {
      POST: async ({ bot }) => {
        const result = await bot.logoutSecondaryBot();
        return ok(result && typeof result === 'object' ? result : { success: true });
      },
    },

    '/trigger': {
      POST: async ({ req, bot }) => {
        const parsed = await readJsonObject(req);
        if (!parsed.ok) return { status: parsed.status, payload: parsed.payload };
        const targetField = optionalStringField(parsed.body.target, 'target', 128);
        if (!targetField.ok) return validationError(targetField.error);
        const force =
          parsed.body.force === undefined ? true : toBool(parsed.body.force, true);
        const options = { force };
        if (targetField.value) options.target = targetField.value;
        const result = await bot.triggerScheduleViaSecondaryBot(options);
        return ok(result);
      },
    },

    '/send': {
      POST: async ({ req, bot }) => {
        const parsed = await readJsonObject(req);
        if (!parsed.ok) return { status: parsed.status, payload: parsed.payload };
        const body = parsed.body;

        const targetField = optionalStringField(body.target, 'target', 128);
        if (!targetField.ok) return validationError(targetField.error);
        let target = targetField.value || '';

        if (body.message !== undefined && body.message !== null && typeof body.message !== 'string') {
          return validationError('message 必須為字串');
        }
        let message = typeof body.message === 'string' ? body.message : '';
        // Trim before computing mention offsets so start/end match the text
        // secondaryBot actually sends (it trims messages itself).
        message = message.trim();

        const mentionNameField = optionalStringField(body.mentionName, 'mentionName', 100);
        if (!mentionNameField.ok) return validationError(mentionNameField.error);
        let mentionName = mentionNameField.value || '';
        const mentionMidField = optionalStringField(body.mentionMid, 'mentionMid', 128);
        if (!mentionMidField.ok) return validationError(mentionMidField.error);
        const mentionMid = (mentionMidField.value || '').toLowerCase();

        let mentionType = '';
        if (typeof body.mentionType === 'string') mentionType = body.mentionType.trim().toLowerCase();
        else if (typeof body.mention === 'string') mentionType = body.mention.trim().toLowerCase();

        let unsendAfterMs = 0;
        if (body.unsendAfterMs !== undefined && body.unsendAfterMs !== null && body.unsendAfterMs !== '') {
          const parsedMs = Number(body.unsendAfterMs);
          if (!Number.isFinite(parsedMs) || parsedMs < 0 || parsedMs > 60_000) {
            return validationError('unsendAfterMs 必須介於 0 到 60000 毫秒之間');
          }
          unsendAfterMs = Math.trunc(parsedMs);
        }

        let mentions = [];
        if (body.mentions !== undefined && body.mentions !== null) {
          if (!Array.isArray(body.mentions)) return validationError('mentions 必須為陣列');
          if (body.mentions.length > 20) return validationError('mentions 最多 20 筆');
          if (body.mentions.length > 0) {
            const normalized = normalizeMentions(body.mentions);
            if (!normalized.ok) return validationError(normalized.error);
            mentions = normalized.mentions;
          }
        }

        if (mentions.length === 0) {
          if (mentionType === 'all') {
            let idx = findAllMentionIndex(message);
            if (idx === -1) {
              message = `@All ${message}`.trim();
              idx = findAllMentionIndex(message);
            }
            mentions.push({ start: idx, end: idx + 4, all: true });
          } else if (
            mentionType === 'user' ||
            mentionType === 'member' ||
            mentionMid ||
            mentionName
          ) {
            const targetDisplayName = mentionName || '同學';
            mentionName = targetDisplayName;
            const tag = `@${targetDisplayName}`;
            if (!message.includes(tag)) {
              message = `${tag} ${message}`.trim();
            }
            const idx = message.indexOf(tag);
            const mentionEntry = { start: idx, end: idx + tag.length, name: targetDisplayName };
            if (mentionMid) mentionEntry.mid = mentionMid;
            mentions.push(mentionEntry);
          }
        }

        if (!message.trim()) {
          message = DEFAULT_SEND_MESSAGE;
        }
        // 長度上限以實際送出的最終文字（trim + mention 前綴之後）為準。
        if (message.length > 2000) return validationError('message 長度不可超過 2000 字元');

        if (!target) {
          target = await bot.resolveSecondaryBotTarget();
        }
        if (!target) {
          return {
            status: 400,
            payload: {
              success: false,
              error: '請先於設定中選擇「推播目標群組」',
              code: 'NO_TARGET',
            },
          };
        }

        const sendOptions = {};
        if (mentions.length > 0) sendOptions.mentions = mentions;
        if (mentionName) sendOptions.mentionName = mentionName;
        if (unsendAfterMs > 0) sendOptions.unsendAfterMs = unsendAfterMs;
        // Admin/test sends must go out verbatim; never let secondaryBot's
        // random message variants overwrite them.
        sendOptions.useVariant = false;

        const result = await bot.sendViaSecondaryBot(target, message, sendOptions);
        return ok(result);
      },
    },

    '/unsend': {
      POST: async ({ req, bot }) => {
        const parsed = await readJsonObject(req);
        if (!parsed.ok) return { status: parsed.status, payload: parsed.payload };
        const rawId = parsed.body.messageId;
        let messageId = '';
        if (typeof rawId === 'string') messageId = rawId.trim();
        else if (typeof rawId === 'number' && Number.isFinite(rawId)) messageId = String(rawId);
        if (!messageId) {
          return {
            status: 400,
            payload: { success: false, error: '請提供要收回的 messageId', code: 'VALIDATION_ERROR' },
          };
        }
        if (messageId.length > 128) {
          return validationError('messageId 長度不可超過 128 字元');
        }
        const unsent = await bot.unsendSecondaryBotMessage(messageId);
        return ok({ unsent: Boolean(unsent) });
      },
    },
  };
}

/**
 * 建立橋接服務的 HTTP 處理函式（不綁定埠號，方便測試注入 mock bot）。
 * @param {{ token: string, bot?: object, logger?: { log?: Function, error?: Function }, getSetting?: Function }} options
 */
function createBridgeHandler(options = {}) {
  const token = typeof options.token === 'string' ? options.token.trim() : '';
  if (!token) {
    throw new Error('缺少 SECONDARY_BOT_BRIDGE_TOKEN，拒絕啟動副帳號橋接服務');
  }
  const bot = options.bot || require('./secondaryBot');
  const logger = options.logger || console;
  const routes = buildRoutes();

  // Abuse-protection state is per handler instance so tests never share counters.
  const globalLimiter = createWindowLimiter(RATE_LIMIT_WINDOW_MS, GLOBAL_RATE_LIMIT_MAX, 4);
  const clientLimiter = createWindowLimiter(RATE_LIMIT_WINDOW_MS, CLIENT_RATE_LIMIT_MAX);
  const unauthorizedLimiter = createWindowLimiter(
    RATE_LIMIT_WINDOW_MS,
    UNAUTHORIZED_RATE_LIMIT_MAX
  );
  let inFlight = 0;
  // Set during shutdown drain: reject new work on already-open keep-alive sockets.
  let closing = false;

  const readLocalSetting =
    typeof options.getSetting === 'function'
      ? options.getSetting
      : async (key) => {
          const config = require('./config');
          if (!config || typeof config.getSetting !== 'function') return null;
          return config.getSetting(key);
        };

  async function readSecondaryBotDisabledState() {
    try {
      const value = await readLocalSetting('secondary_bot_enabled');
      const disabled = value !== null && value !== undefined && String(value) === '0';
      return { disabled, configError: null };
    } catch (err) {
      // Fail closed: if the local setting cannot be read, block state-changing
      // routes rather than risk acting while the bot may be disabled.
      const detail = sanitizeMessage(err, token);
      log(`設定讀取失敗，已停用副帳號寫入操作 (${detail})`);
      try {
        if (logger && typeof logger.error === 'function') {
          logger.error(`[secondary-bridge] 設定讀取失敗，已停用副帳號寫入操作 (${detail})`);
        }
      } catch {
        /* ignore logging failures */
      }
      return {
        disabled: true,
        configError: `無法讀取副帳號設定，已暫時停用（${detail}）`,
      };
    }
  }

  async function isSecondaryBotDisabled() {
    const state = await readSecondaryBotDisabledState();
    return state.disabled;
  }

  const log = (line) => {
    try {
      if (logger && typeof logger.log === 'function') logger.log(`[secondary-bridge] ${line}`);
    } catch {
      /* ignore logging failures */
    }
  };

  const sendRateLimited = (res, retryAfterSec) => {
    sendJson(
      res,
      429,
      { success: false, error: '請求過於頻繁，請稍後再試', code: 'RATE_LIMITED' },
      { 'Retry-After': String(retryAfterSec) }
    );
  };

  const bridgeHandler = async function bridgeHandler(req, res) {
    const method = String(req.method || 'GET').toUpperCase();
    let pathname = '/';
    try {
      const url = new URL(req.url || '/', 'http://secondary-bridge.local');
      pathname = url.pathname.replace(/\/+$/, '') || '/';
    } catch {
      sendJson(res, 400, { success: false, error: '請求路徑格式錯誤', code: 'BAD_REQUEST' });
      return;
    }

    const now = Date.now();
    const clientIp = getClientIp(req);

    const globalCheck = globalLimiter.allow('__global__', now);
    if (!globalCheck.allowed) {
      sendRateLimited(res, globalCheck.retryAfterSec);
      log(`${method} ${pathname} -> 429`);
      return;
    }
    const clientCheck = clientLimiter.allow(clientIp, now);
    if (!clientCheck.allowed) {
      sendRateLimited(res, clientCheck.retryAfterSec);
      log(`${method} ${pathname} -> 429`);
      return;
    }

    // GET /health is intentionally public so managed platforms (Render) can
    // probe liveness without the bridge token. It only reports ok/service/time.
    const isPublicHealth = method === 'GET' && pathname === '/health';

    if (closing && !isPublicHealth) {
      sendJson(res, 503, {
        success: false,
        error: '橋接服務正在關閉，請稍後再試',
        code: 'SHUTTING_DOWN',
      });
      log(`${method} ${pathname} -> 503 (shutting down)`);
      return;
    }

    if (!isPublicHealth && !isAuthorized(req, token)) {
      const attempt = unauthorizedLimiter.allow(clientIp, now);
      if (!attempt.allowed) {
        sendRateLimited(res, attempt.retryAfterSec);
        log(`${method} ${pathname} -> 429 (unauthorized limit)`);
        return;
      }
      sendJson(
        res,
        401,
        { success: false, error: '未授權：缺少或錯誤的橋接權杖', code: 'UNAUTHORIZED' },
        { 'WWW-Authenticate': 'Bearer' }
      );
      log(`${method} ${pathname} -> 401`);
      return;
    }

    if (inFlight >= MAX_IN_FLIGHT_REQUESTS) {
      sendJson(
        res,
        503,
        { success: false, error: '橋接服務忙碌中，請稍後再試', code: 'BUSY' }
      );
      log(`${method} ${pathname} -> 503`);
      return;
    }

    inFlight += 1;
    try {
      const route = routes[pathname];
      if (!route) {
        sendJson(res, 404, { success: false, error: '找不到請求的端點', code: 'NOT_FOUND' });
        log(`${method} ${pathname} -> 404`);
        return;
      }
      if (!Object.prototype.hasOwnProperty.call(route, method)) {
        const allow = Object.keys(route).join(', ');
        sendJson(
          res,
          405,
          { success: false, error: '不支援的 HTTP 方法', code: 'METHOD_NOT_ALLOWED' },
          { Allow: allow }
        );
        log(`${method} ${pathname} -> 405`);
        return;
      }

      const isDisabledCheckedRoute =
        (method === 'POST' && STATE_CHANGING_PATHS.has(pathname)) ||
        (method === 'GET' && pathname === '/groups');
      if (isDisabledCheckedRoute) {
        if (await isSecondaryBotDisabled()) {
          sendJson(
            res,
            403,
            { success: false, error: '副帳號功能已停用', code: 'SECONDARY_BOT_DISABLED' }
          );
          log(`${method} ${pathname} -> 403`);
          return;
        }
      }

      if (method === 'GET' && pathname === '/status') {
        const disabledState = await readSecondaryBotDisabledState();
        if (disabledState.disabled) {
          sendJson(res, 200, {
            success: true,
            data: {
              online: false,
              status: 'offline',
              login_status: 'idle',
              connectedClients: 0,
              user: null,
              error: disabledState.configError,
              embedded: true,
              deviceProfile: null,
            },
          });
          log(
            `${method} ${pathname} -> 200 (${disabledState.configError ? 'config-error' : 'disabled'})`
          );
          return;
        }
      }

      try {
        const outcome = await route[method]({ req, bot, token });
        sendJson(res, outcome.status || 200, outcome.payload, outcome.headers || {});
        log(`${method} ${pathname} -> ${outcome.status || 200}`);
      } catch (err) {
        const message = sanitizeMessage(err, token);
        log(`${method} ${pathname} -> 500 (${message})`);
        if (!res.headersSent) {
          sendJson(res, 500, { success: false, error: message, code: 'BRIDGE_ERROR' });
        } else if (!res.writableEnded) {
          res.end();
        }
      }
    } finally {
      inFlight -= 1;
    }
  };

  bridgeHandler.markClosing = () => {
    closing = true;
  };

  return bridgeHandler;
}

function createBridgeServer(options = {}) {
  let activeRequests = 0;
  const handler = createBridgeHandler(options);
  const server = http.createServer((req, res) => {
    activeRequests += 1;
    void handler(req, res)
      .catch(() => {
        if (!res.headersSent) {
          sendJson(res, 500, { success: false, error: '橋接服務內部錯誤', code: 'BRIDGE_ERROR' });
        } else if (!res.writableEnded) {
          res.end();
        }
      })
      .finally(() => {
        activeRequests -= 1;
      });
  });
  server.requestTimeout = 15_000;
  server.headersTimeout = 10_000;
  server.keepAliveTimeout = 5_000;
  server.getInFlightCount = () => activeRequests;
  server.markClosing = () => {
    if (typeof handler.markClosing === 'function') handler.markClosing();
  };
  return server;
}

// Render allows up to ~60s of shutdown time. Keep the lease while requests are
// draining (renewal keeps running until the drain succeeds); if in-flight work
// is still running when the grace window ends, the lease is NOT released and
// SQLite stays open so it simply expires by TTL.
const DEFAULT_SHUTDOWN_GRACE_MS = 20_000;

async function shutdownBridgeServer(server, bot, options = {}) {
  const graceMs =
    typeof options.graceMs === 'number' && Number.isFinite(options.graceMs) && options.graceMs >= 0
      ? options.graceMs
      : DEFAULT_SHUTDOWN_GRACE_MS;
  const configMod = options.configMod || require('./config');
  const deadline = Date.now() + graceMs;

  if (bot && typeof bot.stopKeepAliveTimer === 'function') {
    try {
      bot.stopKeepAliveTimer();
    } catch {
      /* ignore */
    }
  }

  // Stop startup warm-up retries and lease renewal early, but keep lease
  // ownership until in-flight requests and pending credential writes are
  // drained: releasing earlier would let the replacement instance restore the
  // same LINE session while this instance could still rotate its refresh token.
  if (server && typeof server.stopWarmupRetry === 'function') {
    try {
      server.stopWarmupRetry();
    } catch {
      /* ignore */
    }
  }
  const stopLeaseRenewal = () => {
    if (bot && typeof bot.stopInstanceLeaseRenewal === 'function') {
      try {
        bot.stopInstanceLeaseRenewal();
      } catch {
        /* ignore */
      }
    }
  };

  const drainAll = (async () => {
    if (server) {
      try {
        if (typeof server.closeIdleConnections === 'function') {
          server.closeIdleConnections();
        }
        // Do not await the close callback: a keep-alive client may hold a
        // connection open after its handler finished. What matters is that no
        // request handler is still running (getInFlightCount === 0) before the
        // bot session is shut down and the lease is released.
        server.close(() => {});
      } catch {
        /* ignore */
      }
    }
    if (server && typeof server.getInFlightCount === 'function') {
      while (server.getInFlightCount() > 0 && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 25));
      }
      if (server.getInFlightCount() > 0) return false;
    }
    // No handler is running now: fence new requests on kept-alive sockets before
    // stopping the LINE session so nothing can start during shutdown.
    if (server) {
      try {
        if (typeof server.markClosing === 'function') server.markClosing();
        if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
      } catch {
        /* ignore */
      }
    }
    stopLeaseRenewal();
    if (bot && typeof bot.shutdownSecondaryBot === 'function') {
      await bot.shutdownSecondaryBot().catch(() => {});
    }
    if (configMod && typeof configMod.flushAllPendingSettings === 'function') {
      await configMod.flushAllPendingSettings().catch(() => {});
    }
    return true;
  })();

  const remainingMs = Math.max(0, deadline - Date.now());
  const deadlinePromise = new Promise((resolve) => {
    const t = setTimeout(() => resolve(false), remainingMs);
    if (typeof t.unref === 'function') t.unref();
  });

  const drained = await Promise.race([drainAll.catch(() => false), deadlinePromise]);

  if (!drained) {
    // Do NOT release the lease or close SQLite: a request/session write may
    // still be running and could rotate the LINE token after a replacement
    // instance takes over. Leaving the lease to expire (TTL 60s) is safe; the
    // replacement retries acquisition for up to 2 minutes.
    console.warn(
      '[secondary-bridge] 關機期限內仍有請求或憑證寫入未完成，保留租約至 TTL 到期，不關閉 SQLite'
    );
    stopLeaseRenewal();
    return;
  }

  // In-flight requests are drained and pending credential writes flushed, so it
  // is now safe to hand the lease to the replacement instance. Best-effort:
  // release failures must never block shutdown.
  if (bot && typeof bot.releaseInstanceLease === 'function') {
    try {
      await bot.releaseInstanceLease();
    } catch {
      /* ignore */
    }
  }

  if (configMod && typeof configMod.closeSqliteDb === 'function') {
    configMod.closeSqliteDb();
  }
}

function resolveBridgeConfig(env = process.env) {
  const token =
    typeof env.SECONDARY_BOT_BRIDGE_TOKEN === 'string' ? env.SECONDARY_BOT_BRIDGE_TOKEN.trim() : '';
  if (!token) {
    throw new Error('缺少 SECONDARY_BOT_BRIDGE_TOKEN，拒絕啟動副帳號橋接服務');
  }
  const rawPort = Number(env.PORT);
  const port = Number.isInteger(rawPort) && rawPort > 0 && rawPort < 65536 ? rawPort : DEFAULT_PORT;
  const rawHost = typeof env.HOST === 'string' ? env.HOST.trim() : '';
  const host = rawHost || DEFAULT_HOST;
  return { token, port, host };
}

/**
 * `server/secondaryBot.js` previously passed a Node `http(s).Agent` as the
 * `dispatcher` fetch option. Node's built-in fetch (undici) only accepts undici
 * dispatchers, so keep this idempotent compat wrapper exported for safety.
 */
function installFetchDispatcherCompat(target = globalThis) {
  if (!target || typeof target.fetch !== 'function') return false;
  if (target.fetch.__morrowBridgeCompat === true) return false;
  const nativeFetch = target.fetch;
  const wrapped = function fetchWithoutInvalidDispatcher(input, init) {
    if (
      init &&
      typeof init === 'object' &&
      init.dispatcher != null &&
      typeof init.dispatcher.dispatch !== 'function'
    ) {
      const { dispatcher: _ignored, ...rest } = init;
      return nativeFetch.call(this, input, rest);
    }
    return nativeFetch.call(this, input, init);
  };
  wrapped.__morrowBridgeCompat = true;
  target.fetch = wrapped;
  return true;
}

/**
 * 啟動暖機：Render 重啟後 `/health` 不會初始化 LINE client，若等到第一次 Worker
 * `/status`（5 秒逾時）或 `/trigger`（10 秒逾時）才 lazy 登入，可能因逾時而 fallback。
 * 因此啟動後非阻塞呼叫一次 `checkSecondaryBotStatus()`（內含單飛／冷卻的登入邏輯）。
 *
 * - `secondary_bot_enabled === '0'` → 跳過。
 * - 讀取設定失敗 → 跳過（不可讓啟動失敗；正式請求仍走 fail-closed）。
 * - `bot.acquireInstanceLease()` 回傳 false（舊部署仍持有跨實例租約）→ 跳過暖機；
 *   若取得租約時丟錯則回報未暖機並由外層重試（不建立 LINE client；重試最多 2 分鐘）。
 * - bot 沒有 `checkSecondaryBotStatus`（測試用 stub）→ 跳過。
 * - `checkSecondaryBotStatus()` 失敗時向外拋出，由呼叫端遮蔽權杖後記錄。
 */
async function warmSecondaryBotOnStartup(bot, token, logger = console, deps = {}) {
  const readSetting =
    typeof deps.getSetting === 'function'
      ? deps.getSetting
      : async (key) => {
          const config = require('./config');
          return config.getSetting(key);
        };
  const warn = (line) => {
    try {
      if (logger && typeof logger.warn === 'function') logger.warn(line);
    } catch {
      /* ignore logging failures */
    }
  };

  let enabled;
  try {
    enabled = await readSetting('secondary_bot_enabled');
  } catch (err) {
    warn(
      `[secondary-bridge] 啟動暖機略過：無法讀取 secondary_bot_enabled (${sanitizeMessage(err, token)})`
    );
    return false;
  }

  if (enabled !== null && enabled !== undefined && String(enabled) === '0') return false;

  // Render zero-downtime deploys overlap old and new instances; only the holder
  // of the cross-instance lease may perform LINE session work.
  if (bot && typeof bot.acquireInstanceLease === 'function') {
    let acquired = false;
    try {
      acquired = await bot.acquireInstanceLease();
    } catch (err) {
      // Retry instead of warming up without a lease: initSecondaryBot would skip
      // the restore anyway, and reporting success here would stop the retries.
      warn(
        `[secondary-bridge] 取得 instance lease 失敗，稍後重試 (${sanitizeMessage(err, token)})`
      );
      return false;
    }
    if (!acquired) {
      warn('[secondary-bridge] 其他實例持有 instance lease，略過本次啟動暖機');
      return false;
    }
  }

  if (!bot || typeof bot.checkSecondaryBotStatus !== 'function') return false;

  await bot.checkSecondaryBotStatus();
  return true;
}

const WARMUP_RETRY_INTERVAL_MS = 5_000;
const WARMUP_RETRY_WINDOW_MS = 2 * 60 * 1000;

/**
 * Runs the startup warm-up once and, if it did not succeed (e.g. the previous
 * deploy still holds the instance lease), retries every 5s for up to 2 minutes.
 * Never delays server.listen() and returns a stop() function for shutdown.
 */
function scheduleWarmupWithRetry(bot, token, logger = console) {
  let stopped = false;
  let retryTimer = null;
  const deadline = Date.now() + WARMUP_RETRY_WINDOW_MS;

  const stop = () => {
    stopped = true;
    if (retryTimer) {
      clearTimeout(retryTimer);
      retryTimer = null;
    }
  };

  const run = () =>
    warmSecondaryBotOnStartup(bot, token, logger).then(
      (warmed) => {
        if (warmed) stop();
        return warmed;
      },
      (err) => {
        try {
          if (logger && typeof logger.warn === 'function') {
            logger.warn(`[secondary-bridge] 副帳號啟動暖機失敗: ${sanitizeMessage(err, token)}`);
          }
        } catch {
          /* ignore logging failures */
        }
        return false;
      }
    );

  const scheduleNext = () => {
    if (stopped || Date.now() >= deadline) return;
    retryTimer = setTimeout(() => {
      retryTimer = null;
      if (stopped) return;
      void run().then((warmed) => {
        if (!warmed) scheduleNext();
      });
    }, WARMUP_RETRY_INTERVAL_MS);
    if (typeof retryTimer.unref === 'function') retryTimer.unref();
  };

  void run().then((warmed) => {
    if (!warmed) scheduleNext();
  });

  return stop;
}

function startBridgeServer(env = process.env) {
  const config = resolveBridgeConfig(env);
  installFetchDispatcherCompat();
  const bot = require('./secondaryBot');
  const server = createBridgeServer({ token: config.token, bot });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(config.port, config.host, () => {
      console.log(`[secondary-bridge] 已啟動，監聽 http://${config.host}:${config.port}`);
      // Non-blocking warm-up: never delay the listen promise, and never leak the
      // bridge token through an error message. Retries cover the window where
      // the old deploy still holds the instance lease.
      const stopWarmupRetry = scheduleWarmupWithRetry(bot, config.token);
      server.stopWarmupRetry = stopWarmupRetry;
      server.once('close', () => stopWarmupRetry());
      resolve({ server, config, bot });
    });
  });
}

if (require.main === module) {
  let config;
  try {
    config = resolveBridgeConfig(process.env);
  } catch (err) {
    console.error(`[secondary-bridge] ${sanitizeMessage(err)}`);
    process.exit(1);
  }

  void startBridgeServer(process.env)
    .then(({ server, bot }) => {
      let shuttingDown = false;
      const handleSignal = (signal) => {
        if (shuttingDown) return;
        shuttingDown = true;
        console.log(`[secondary-bridge] 收到 ${signal}，正在優雅關閉橋接服務...`);
        void shutdownBridgeServer(server, bot)
          .catch(() => {})
          .finally(() => {
            process.exit(0);
          });
      };
      process.once('SIGTERM', () => handleSignal('SIGTERM'));
      process.once('SIGINT', () => handleSignal('SIGINT'));
    })
    .catch((err) => {
      console.error(`[secondary-bridge] 啟動失敗：${sanitizeMessage(err, config.token)}`);
      process.exit(1);
    });
}

module.exports = {
  createBridgeHandler,
  createBridgeServer,
  shutdownBridgeServer,
  getClientIp,
  resolveBridgeConfig,
  installFetchDispatcherCompat,
  startBridgeServer,
  warmSecondaryBotOnStartup,
  sanitizeMessage,
  MAX_BODY_BYTES,
};
