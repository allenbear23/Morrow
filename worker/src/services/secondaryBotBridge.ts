// Worker-side client for the external secondary LINE account bridge.
// Worker never imports @evex-dev/linejs or runs LINE polling: it only calls the
// bridge over HTTP with a bearer token read from the SECONDARY_BOT_TOKEN secret.

import {
  isPublicHttpsUrl,
  type SecondaryBotGroup,
  type SecondaryBotQrState,
  type SecondaryBotSendRequest,
} from '../../../shared/contracts.ts';
import { getSettings } from '../db/repositories.ts';
import { readEnvString, type WorkerEnv } from '../env.ts';

// Bridge cold starts on Render's free tier can take ~8-60s; allow a waking
// bridge time to answer while staying well under the 15-minute cron wall limit.
export const BRIDGE_TIMEOUTS = {
  status: 15_000,
  loginQr: 20_000,
  default: 15_000,
} as const;

/** Maximum bridge response body we are willing to buffer. */
export const MAX_BRIDGE_RESPONSE_BYTES = 256 * 1024;

const QR_STATUSES: readonly string[] = [
  'idle',
  'initializing',
  'waiting_scan',
  'waiting_pin',
  'logged_in',
  'error',
];

export interface SecondaryBotConfig {
  readonly enabled: boolean;
  readonly targetGroupId: string | null;
  readonly configuredTargetGroupId: string | null;
  readonly bridgeUrl: string;
  readonly bridgeUrlRaw: string;
  readonly bridgeUrlInvalid: boolean;
  readonly bridgeUrlEnvLocked: boolean;
  readonly token: string;
  readonly tokenConfigured: boolean;
  readonly ready: boolean;
}

export type BridgeErrorCode =
  | 'SECONDARY_BOT_BRIDGE_ERROR'
  | 'SECONDARY_BOT_DISABLED'
  | 'SECONDARY_BOT_NOT_CONFIGURED'
  | 'SECONDARY_BOT_WAKING';

export interface BridgeFailure {
  readonly ok: false;
  readonly code: BridgeErrorCode;
  readonly error: string;
  readonly reason: string;
}

export type BridgeResult<T> = { readonly ok: true; readonly data: T } | BridgeFailure;

export interface BridgeBotStatus {
  readonly online: boolean;
  readonly status: string | null;
  readonly loginStatus: string | null;
  readonly user: { readonly displayName: string; readonly mid: string | null } | null;
  readonly error: string | null;
  readonly deviceProfile: string | null;
}

export interface BridgeTriggerResult {
  readonly skipped: boolean;
  readonly reason: string | null;
  readonly target: string;
  readonly messageId: string | null;
  readonly chatName: string | null;
  readonly unsendAfterMs: number | null;
}

export interface BridgeSendResult {
  readonly messageId: string | null;
  readonly chatId: string | null;
  readonly chatName: string | null;
  readonly message: string | null;
  readonly deduplicated: boolean;
}

/** Normalize and validate an admin-supplied bridge base URL (public https only, no credentials). */
export function normalizeBridgeBaseUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (!isPublicHttpsUrl(trimmed)) return null;
  try {
    const parsed = new URL(trimmed);
    const path = parsed.pathname.replace(/\/+$/, '');
    return `${parsed.origin}${path}`;
  } catch {
    return null;
  }
}

/** Redact tokens / bearer headers and normalize error text before it reaches logs or responses. */
export function sanitizeBridgeText(input: string, token = ''): string {
  let text = input;
  if (token) {
    text = text.split(token).join('[redacted]');
  }
  text = text.replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [redacted]');
  text = text.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
  return text.length > 300 ? `${text.slice(0, 297)}...` : text;
}

export async function resolveSecondaryBotConfig(env: WorkerEnv): Promise<SecondaryBotConfig> {
  const settings = await getSettings(env);
  const enabled = (settings.secondary_bot_enabled ?? '0') === '1';
  const configuredTarget = (settings.secondary_bot_target ?? '').trim();
  const mainTarget = (settings.line_group_id ?? '').trim();
  const targetGroupId = configuredTarget || mainTarget || null;

  // Environment variable explicitly wins over the D1 setting; when set, the URL is
  // locked from admin edits (enforced in PATCH /api/secondary-bot/settings).
  const envBridgeUrl = readEnvString(env, 'SECONDARY_BOT_URL');
  const dbBridgeUrl = (settings.secondary_bot_url ?? '').trim();
  const rawUrl = envBridgeUrl || dbBridgeUrl;
  const bridgeUrlEnvLocked = Boolean(envBridgeUrl);
  const normalizedUrl = normalizeBridgeBaseUrl(rawUrl);
  const bridgeUrl = normalizedUrl ?? '';
  const token = readEnvString(env, 'SECONDARY_BOT_TOKEN');
  const tokenConfigured = Boolean(token);

  return {
    enabled,
    targetGroupId,
    configuredTargetGroupId: configuredTarget || null,
    bridgeUrl,
    bridgeUrlRaw: rawUrl,
    bridgeUrlInvalid: Boolean(rawUrl && !normalizedUrl),
    bridgeUrlEnvLocked,
    token,
    tokenConfigured,
    ready: enabled && Boolean(bridgeUrl) && tokenConfigured,
  };
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asNonEmptyStringOrNull(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value : null;
}

function normalizeUser(raw: unknown): { displayName: string; mid: string | null } | null {
  const rec = asRecord(raw);
  if (!rec) return null;
  const displayName = asNonEmptyStringOrNull(rec.displayName);
  if (!displayName) return null;
  return { displayName, mid: asNonEmptyStringOrNull(rec.mid) };
}

function normalizeBridgeStatus(raw: unknown, token: string): BridgeBotStatus | null {
  const rec = asRecord(raw);
  if (!rec) return null;
  const errorRaw = asNonEmptyStringOrNull(rec.error);
  return {
    online: rec.online === true,
    status: asNonEmptyStringOrNull(rec.status),
    loginStatus:
      asNonEmptyStringOrNull(rec.login_status) ?? asNonEmptyStringOrNull(rec.loginStatus),
    user: normalizeUser(rec.user),
    error: errorRaw ? sanitizeBridgeText(errorRaw, token) : null,
    deviceProfile: asNonEmptyStringOrNull(rec.deviceProfile),
  };
}

const QR_DATA_URL_RE = /^data:image\/(png|webp);base64,[A-Za-z0-9+/=]+$/;

function sanitizeQrUrl(value: unknown): string | null {
  const raw = asNonEmptyStringOrNull(value);
  if (!raw) return null;
  const trimmed = raw.trim();
  if (/[\u0000-\u001f\u007f\s]/.test(trimmed)) return null;
  if (/^line:\/\/[^\s]+$/i.test(trimmed)) {
    return trimmed;
  }
  if (!isPublicHttpsUrl(trimmed)) return null;
  try {
    const host = new URL(trimmed).hostname.toLowerCase();
    if (host === 'line.me' || host.endsWith('.line.me')) {
      return trimmed;
    }
  } catch {
    return null;
  }
  return null;
}

function sanitizeQrDataUrl(value: unknown): string | null {
  const raw = asNonEmptyStringOrNull(value);
  if (!raw) return null;
  const trimmed = raw.trim();
  return QR_DATA_URL_RE.test(trimmed) ? trimmed : null;
}

function normalizeQrState(raw: unknown, token: string): SecondaryBotQrState | null {
  const rec = asRecord(raw);
  if (!rec) return null;
  const rawStatus = asNonEmptyStringOrNull(rec.status);
  const status = rawStatus && QR_STATUSES.includes(rawStatus)
    ? (rawStatus as SecondaryBotQrState['status'])
    : 'idle';
  const errorRaw = asNonEmptyStringOrNull(rec.error);
  return {
    status,
    url: sanitizeQrUrl(rec.url),
    qrDataUrl: sanitizeQrDataUrl(rec.qrDataUrl),
    pin: rec.pin === undefined || rec.pin === null ? null : String(rec.pin),
    error: errorRaw ? sanitizeBridgeText(errorRaw, token) : null,
    user: normalizeUser(rec.user),
    deviceProfile: asNonEmptyStringOrNull(rec.deviceProfile),
  };
}

function normalizeBridgeGroups(raw: unknown): SecondaryBotGroup[] | null {
  if (!Array.isArray(raw)) return null;
  const groups: SecondaryBotGroup[] = [];
  for (const item of raw) {
    const rec = asRecord(item);
    if (!rec) continue;
    const id = asNonEmptyStringOrNull(rec.id);
    const name = asNonEmptyStringOrNull(rec.name);
    if (id && name) groups.push({ id, name });
  }
  return groups;
}

function normalizeBridgeLogout(raw: unknown): { success: boolean } | null {
  const rec = asRecord(raw);
  if (!rec) return null;
  return { success: rec.success !== false };
}

function normalizeBridgeTrigger(raw: unknown): BridgeTriggerResult | null {
  const rec = asRecord(raw);
  if (!rec) return null;
  if (rec.skipped === true) {
    return {
      skipped: true,
      reason: asNonEmptyStringOrNull(rec.reason),
      target: '',
      messageId: null,
      chatName: null,
      unsendAfterMs: null,
    };
  }
  const target = asNonEmptyStringOrNull(rec.target);
  if (!target) return null;
  const inner = asRecord(rec.result);
  const unsendRaw = rec.unsendAfterMs;
  return {
    skipped: false,
    reason: null,
    target,
    messageId: inner ? asNonEmptyStringOrNull(inner.messageId) : null,
    chatName: inner ? asNonEmptyStringOrNull(inner.chatName) : null,
    unsendAfterMs: typeof unsendRaw === 'number' && Number.isFinite(unsendRaw) ? unsendRaw : null,
  };
}

function normalizeBridgeSend(raw: unknown): BridgeSendResult | null {
  const rec = asRecord(raw);
  if (!rec) return null;
  return {
    messageId: asNonEmptyStringOrNull(rec.messageId),
    chatId: asNonEmptyStringOrNull(rec.chatId),
    chatName: asNonEmptyStringOrNull(rec.chatName),
    message: typeof rec.message === 'string' ? rec.message : null,
    deduplicated: rec.deduplicated === true,
  };
}

function normalizeBridgeUnsend(raw: unknown): { unsent: boolean } | null {
  const rec = asRecord(raw);
  if (!rec) return null;
  return { unsent: rec.unsent === true };
}

function bridgeError(
  error: string,
  reason: string,
  code: BridgeErrorCode = 'SECONDARY_BOT_BRIDGE_ERROR'
): BridgeFailure {
  return { ok: false, code, error, reason };
}

type BoundedReadResult =
  | { readonly ok: true; readonly text: string }
  | { readonly ok: false; readonly reason: 'too_large' | 'read' };

/**
 * Read a fetch Response body up to `limit` bytes. Checks Content-Length first and then
 * streams with a hard byte cap so a hostile/buggy bridge cannot exhaust Worker memory.
 */
async function readResponseTextLimited(
  resp: Response,
  limit = MAX_BRIDGE_RESPONSE_BYTES
): Promise<BoundedReadResult> {
  const declaredHeader = resp.headers.get('content-length');
  if (declaredHeader !== null) {
    const declared = Number(declaredHeader);
    if (Number.isFinite(declared) && declared > limit) {
      try {
        await resp.body?.cancel();
      } catch {
        /* ignore cancel failures */
      }
      return { ok: false, reason: 'too_large' };
    }
  }

  if (!resp.body) {
    try {
      const text = await resp.text();
      if (new TextEncoder().encode(text).byteLength > limit) {
        return { ok: false, reason: 'too_large' };
      }
      return { ok: true, text };
    } catch {
      return { ok: false, reason: 'read' };
    }
  }

  const reader = resp.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > limit) {
        try {
          await reader.cancel();
        } catch {
          /* ignore cancel failures */
        }
        return { ok: false, reason: 'too_large' };
      }
      chunks.push(value);
    }
  } catch {
    return { ok: false, reason: 'read' };
  }

  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { ok: true, text: new TextDecoder().decode(merged) };
}

async function callBridge<T>(
  config: SecondaryBotConfig,
  method: 'GET' | 'POST',
  endpoint: string,
  timeoutMs: number,
  parseData: (raw: unknown) => T | null,
  body?: unknown
): Promise<BridgeResult<T>> {
  if (!config.bridgeUrl || !config.token) {
    return bridgeError(
      '尚未設定副帳號橋接網址或橋接權杖（SECONDARY_BOT_TOKEN）',
      'config',
      'SECONDARY_BOT_NOT_CONFIGURED'
    );
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const headers: Record<string, string> = {
      Authorization: `Bearer ${config.token}`,
      Accept: 'application/json',
    };
    // Workers' RequestInit type omits `credentials`, but the runtime accepts it.
    const init: RequestInit & { credentials: 'omit' } = {
      method,
      headers,
      signal: controller.signal,
      // Workers rejects the `error` redirect mode unless the `fetch_redirect_error`
      // compatibility flag is enabled (it throws a TypeError before sending the
      // request). `manual` never follows redirects with the bearer token, and the
      // 3xx guard below rejects any redirect response explicitly; never attach
      // ambient cookies either.
      redirect: 'manual',
      credentials: 'omit',
    };
    if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(body);
    }

    let resp: Response;
    try {
      resp = await fetch(`${config.bridgeUrl}${endpoint}`, init);
    } catch (err) {
      const aborted =
        controller.signal.aborted || (err instanceof Error && err.name === 'AbortError');
      return bridgeError(
        aborted
          ? '副帳號橋接服務回應逾時，請稍後再試'
          : '無法連線到副帳號橋接服務，請確認橋接服務已啟動且網址正確；若服務處於休眠，免費方案喚醒約需 1 分鐘，請稍後重新整理再試',
        aborted ? 'timeout' : 'network'
      );
    }

    // Never follow or trust a redirect: with `redirect: 'manual'` the 3xx response
    // is surfaced to us, so abort here without reading or echoing `Location`.
    if (resp.status >= 300 && resp.status < 400) {
      try {
        await resp.body?.cancel();
      } catch {
        /* ignore cancel failures */
      }
      return bridgeError(
        '副帳號橋接服務回應了重新導向，已中止連線；請確認橋接網址為正確的 https:// 網址',
        'redirect'
      );
    }

    const read = await readResponseTextLimited(resp);
    if (!read.ok) {
      if (read.reason === 'too_large') {
        return bridgeError('副帳號橋接服務回應內容過大', 'too_large');
      }
      if (controller.signal.aborted) {
        return bridgeError('副帳號橋接服務回應逾時，請稍後再試', 'timeout');
      }
      return bridgeError('無法讀取副帳號橋接服務回應', 'read');
    }
    const text = read.text;
    let parsed: unknown = null;
    if (text.trim()) {
      try {
        parsed = JSON.parse(text);
      } catch {
        parsed = null;
      }
    }
    const parsedRecord = asRecord(parsed);
    const rawError = parsedRecord ? asNonEmptyStringOrNull(parsedRecord.error) : null;

    if (!resp.ok) {
      // The bridge answers 403 with `{ success:false, error, code:'SECONDARY_BOT_DISABLED' }`
      // when the feature is switched off or its enable flag cannot be verified
      // (fail-closed). Treat it as an explicit disabled state, not an auth mismatch
      // and never as a waking/hibernating bridge.
      if (
        (resp.status === 403 || resp.status === 401) &&
        parsedRecord?.code === 'SECONDARY_BOT_DISABLED'
      ) {
        const safe = rawError ? sanitizeBridgeText(rawError, config.token) : '';
        return bridgeError(safe || '副帳號功能已停用', 'disabled', 'SECONDARY_BOT_DISABLED');
      }
      if (resp.status === 401 || resp.status === 403) {
        return bridgeError(
          '副帳號橋接服務驗證失敗，請確認 Worker 的 SECONDARY_BOT_TOKEN 與橋接服務的 SECONDARY_BOT_BRIDGE_TOKEN 一致',
          'auth'
        );
      }
      // Our bridge always reports application errors (including its own rate
      // limiter's 429) as a JSON envelope `{success:false,error}`. Render's edge
      // answers a hibernating free-tier service with a plain-text 429
      // (`x-render-routing: hibernate-rate-limited`) and gateway 502/503/504
      // with a plain-text/HTML page. Only non-envelope responses mean waking.
      const isWakingStatus =
        resp.status === 429 ||
        resp.status === 502 ||
        resp.status === 503 ||
        resp.status === 504;
      if (isWakingStatus && !(parsedRecord && (parsedRecord.success === false || rawError))) {
        return bridgeError(
          resp.status === 429
            ? '副帳號橋接服務正在從休眠中喚醒，請稍候約 1 分鐘再試'
            : `副帳號橋接服務暫時無法使用（HTTP ${resp.status}），可能正在休眠喚醒中，請稍後再試`,
          'waking',
          'SECONDARY_BOT_WAKING'
        );
      }
      if (rawError) {
        const safe = sanitizeBridgeText(rawError, config.token);
        return bridgeError(
          safe ? `副帳號橋接服務回傳錯誤：${safe}` : '副帳號橋接服務發生錯誤',
          'http'
        );
      }
      return bridgeError(`副帳號橋接服務發生錯誤（HTTP ${resp.status}）`, 'http');
    }

    if (!parsedRecord) {
      return bridgeError('副帳號橋接服務回應格式錯誤', 'invalid_json');
    }
    if (parsedRecord.success === false) {
      const safe = rawError ? sanitizeBridgeText(rawError, config.token) : '';
      return bridgeError(
        safe ? `副帳號橋接服務回傳錯誤：${safe}` : '副帳號橋接服務回傳失敗',
        'bridge'
      );
    }
    if (parsedRecord.success !== true) {
      return bridgeError('副帳號橋接服務回應格式錯誤', 'invalid_json');
    }

    const data = parseData(parsedRecord.data);
    if (data === null) {
      return bridgeError('副帳號橋接服務回應缺少必要欄位', 'invalid_response');
    }
    return { ok: true, data };
  } finally {
    clearTimeout(timer);
  }
}

export async function bridgeGetStatus(
  config: SecondaryBotConfig
): Promise<BridgeResult<BridgeBotStatus>> {
  return callBridge(config, 'GET', '/status', BRIDGE_TIMEOUTS.status, (raw) =>
    normalizeBridgeStatus(raw, config.token)
  );
}

export async function bridgeStartQrLogin(
  config: SecondaryBotConfig,
  force: boolean
): Promise<BridgeResult<SecondaryBotQrState>> {
  return callBridge(
    config,
    'POST',
    '/login-qr',
    BRIDGE_TIMEOUTS.loginQr,
    (raw) => normalizeQrState(raw, config.token),
    { force: Boolean(force) }
  );
}

export async function bridgePollQrStatus(
  config: SecondaryBotConfig
): Promise<BridgeResult<SecondaryBotQrState>> {
  return callBridge(
    config,
    'GET',
    '/qr-status',
    BRIDGE_TIMEOUTS.default,
    (raw) => normalizeQrState(raw, config.token)
  );
}

export async function bridgeGetGroups(
  config: SecondaryBotConfig
): Promise<BridgeResult<SecondaryBotGroup[]>> {
  return callBridge(
    config,
    'GET',
    '/groups',
    BRIDGE_TIMEOUTS.default,
    (raw) => normalizeBridgeGroups(raw)
  );
}

export async function bridgeLogout(
  config: SecondaryBotConfig
): Promise<BridgeResult<{ success: boolean }>> {
  return callBridge(
    config,
    'POST',
    '/logout',
    BRIDGE_TIMEOUTS.default,
    (raw) => normalizeBridgeLogout(raw),
    {}
  );
}

export async function bridgeTrigger(
  config: SecondaryBotConfig,
  params: { readonly target?: string | undefined; readonly force?: boolean | undefined } = {}
): Promise<BridgeResult<BridgeTriggerResult>> {
  const body: Record<string, unknown> = {};
  if (params.target) body.target = params.target;
  if (params.force !== undefined) body.force = params.force;
  return callBridge(
    config,
    'POST',
    '/trigger',
    BRIDGE_TIMEOUTS.default,
    (raw) => normalizeBridgeTrigger(raw),
    body
  );
}

export async function bridgeSend(
  config: SecondaryBotConfig,
  payload: SecondaryBotSendRequest
): Promise<BridgeResult<BridgeSendResult>> {
  const body: Record<string, unknown> = {};
  if (payload.target !== undefined) body.target = payload.target;
  if (payload.message !== undefined) body.message = payload.message;
  if (payload.mentionType !== undefined) body.mentionType = payload.mentionType;
  if (payload.mention !== undefined) body.mention = payload.mention;
  if (payload.mentionMid !== undefined) body.mentionMid = payload.mentionMid;
  if (payload.mentionName !== undefined) body.mentionName = payload.mentionName;
  if (payload.unsendAfterMs !== undefined) body.unsendAfterMs = payload.unsendAfterMs;
  if (payload.mentions !== undefined) body.mentions = payload.mentions;
  return callBridge(
    config,
    'POST',
    '/send',
    BRIDGE_TIMEOUTS.default,
    (raw) => normalizeBridgeSend(raw),
    body
  );
}

export async function bridgeUnsend(
  config: SecondaryBotConfig,
  messageId: string
): Promise<BridgeResult<{ unsent: boolean }>> {
  return callBridge(
    config,
    'POST',
    '/unsend',
    BRIDGE_TIMEOUTS.default,
    (raw) => normalizeBridgeUnsend(raw),
    { messageId }
  );
}
