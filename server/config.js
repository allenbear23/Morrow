/**
 * 副機器人獨立運行版設定存取層 (相容舊 Express 後端的 getSetting / setSetting 介面)。
 *
 * 預設使用 Node.js 內建 node:sqlite 直接操作 server/database.sqlite 的 settings 表，
 * 若執行環境不支援 node:sqlite，則自動退回 JSON 檔案儲存 (server/.secondary-bot-settings.json)。
 *
 * 若同時設定 BRIDGE_REMOTE_SETTINGS_URL 與 BRIDGE_REMOTE_SETTINGS_TOKEN，設定會優先
 * 讀寫 Cloudflare Worker 的 D1 內部 API（Render 免費方案重啟後仍能保留登入憑證）；
 * 遠端失敗時會節流警告並退回本地 SQLite/JSON 快取，寫入失敗不會中斷發送流程。
 * 例外：secondary_bot_enabled、secondary_bot_qr_restricted_until 與
 * secondary_bot_instance_lease 的遠端讀取失敗會 fail-closed（丟錯），避免在無法確認
 * 開關、QR 限制冷卻狀態或跨實例租約時誤動作；遠端寫入失敗的 key 會在同一 process
 * 內以 pending 本地值優先，直到之後的遠端寫入成功為止。
 */
const fs = require('fs');
const path = require('path');

const DB_PATH = process.env.SECONDARY_BOT_DB_PATH || path.join(__dirname, 'database.sqlite');
const FALLBACK_PATH = process.env.SECONDARY_BOT_SETTINGS_PATH || path.join(__dirname, '.secondary-bot-settings.json');

const REMOTE_TIMEOUT_MS = 4000;
const REMOTE_WARN_INTERVAL_MS = 60 * 1000;
const REMOTE_SETTINGS_PATH = '/api/internal/bridge-settings/';
const REMOTE_READ_CACHE_TTL_MS = 5_000;
const LOOPBACK_HOSTNAMES = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);
// Security-, restriction-, credential-, and cross-instance lease keys (the new bridge
// instance must always see the current lease holder) must always be read fresh from remote.
const UNCACHEABLE_REMOTE_KEYS = new Set([
  'secondary_bot_enabled',
  'secondary_bot_qr_restricted_until',
  'secondary_bot_token',
  'secondary_bot_storage',
  'secondary_bot_instance_lease',
]);
// Keys whose failed remote writes must surface as errors instead of being kept
// as pending local values. A pending lease value could mask the authoritative
// remote owner and let two bridge instances believe they hold the lease.
const STRICT_REMOTE_WRITE_KEYS = new Set([
  'secondary_bot_instance_lease',
]);

let sqliteDb = null;
let sqliteUnavailable = false;
let remoteDisabledWarned = false;
let remoteIncompleteWarned = false;
let remoteEnabledLogged = false;
const lastRemoteWarnAt = { read: 0, write: 0, local: 0 };
// Short-TTL cache for non-security-critical remote GET reads (invalidated on write/flush).
const remoteReadCache = new Map();
// Keys whose remote PUT failed: the local value is the only fresh copy until a
// later remote write succeeds, so reads must not be overwritten by a stale
// remote GET in the same process.
const pendingLocalWrites = new Map();
// Monotonic per-key sequence: a slow in-flight PUT/flush for a key must not
// clear or overwrite a newer pending/local value started while it was awaiting.
const settingWriteSeq = new Map();
// 同 key 的遠端 PUT 必須依序執行：避免較舊的 flush/set 晚到而覆蓋較新寫入的遠端值
// （即使本地 pending/seq 最後判定正確，遠端仍可能停在舊值）。
const settingWriteQueues = new Map();

function nextSettingWriteSeq(key) {
  const next = (settingWriteSeq.get(String(key)) || 0) + 1;
  settingWriteSeq.set(String(key), next);
  return next;
}

function enqueueSettingWrite(key, task) {
  const normalizedKey = String(key);
  const previous = settingWriteQueues.get(normalizedKey) || Promise.resolve();
  const run = previous.catch(() => {}).then(task);
  const tail = run.catch(() => {});
  settingWriteQueues.set(normalizedKey, tail);
  const cleanup = () => {
    if (settingWriteQueues.get(normalizedKey) === tail) settingWriteQueues.delete(normalizedKey);
  };
  tail.then(cleanup, cleanup);
  return run;
}

function warnRemoteDisabled() {
  if (remoteDisabledWarned) return;
  remoteDisabledWarned = true;
  console.warn(
    '[SecondaryBot][config] BRIDGE_REMOTE_SETTINGS_URL 無效（僅允許不含帳密的 https:，或 localhost/127.0.0.1/::1 的 http:），已停用遠端設定'
  );
}

function warnRemoteIncomplete() {
  if (remoteIncompleteWarned) return;
  remoteIncompleteWarned = true;
  console.warn(
    '[SecondaryBot][config] 遠端設定不完整（BRIDGE_REMOTE_SETTINGS_URL 與 BRIDGE_REMOTE_SETTINGS_TOKEN 必須同時設定），已停用遠端設定並改用本地儲存'
  );
}

function resolveRemoteSettings() {
  const rawUrl = String(process.env.BRIDGE_REMOTE_SETTINGS_URL || '').trim();
  const token = String(process.env.BRIDGE_REMOTE_SETTINGS_TOKEN || '').trim();
  if (!rawUrl && !token) return null;
  if (!rawUrl || !token) {
    warnRemoteIncomplete();
    return null;
  }

  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    warnRemoteDisabled();
    return null;
  }

  const isHttps = parsed.protocol === 'https:';
  const isLoopbackHttp = parsed.protocol === 'http:' && LOOPBACK_HOSTNAMES.has(parsed.hostname);
  // Embedded credentials (https://user:pass@host) are rejected: otherwise the
  // base URL could leak them into the enable log or a fetch TypeError message.
  if (!isHttps && !isLoopbackHttp) {
    warnRemoteDisabled();
    return null;
  }
  if (parsed.username || parsed.password) {
    warnRemoteDisabled();
    return null;
  }

  const baseUrl = rawUrl.replace(/\/+$/, '');
  if (!remoteEnabledLogged) {
    remoteEnabledLogged = true;
    // Never log the token; the base URL is not a secret.
    console.log(`[SecondaryBot][config] 已啟用遠端設定模式: ${baseUrl}`);
  }
  return { baseUrl, token };
}

const remoteSettings = resolveRemoteSettings();

function getSqliteDb() {
  if (sqliteDb) return sqliteDb;
  if (sqliteUnavailable) return null;
  try {
    const { DatabaseSync } = require('node:sqlite');
    const db = new DatabaseSync(DB_PATH);
    db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;
      PRAGMA busy_timeout = 5000;
      CREATE TABLE IF NOT EXISTS settings (
        key TEXT PRIMARY KEY,
        value TEXT
      );
      CREATE TABLE IF NOT EXISTS line_groups (
        group_id TEXT PRIMARY KEY,
        group_name TEXT,
        picture_url TEXT,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX IF NOT EXISTS idx_line_groups_updated_at ON line_groups (updated_at DESC);
    `);
    sqliteDb = db;
    try {
      // WAL/SHM sidecar files may exist from earlier runs; keep them private too.
      for (const file of [DB_PATH, `${DB_PATH}-wal`, `${DB_PATH}-shm`]) {
        if (fs.existsSync(file)) fs.chmodSync(file, 0o600);
      }
    } catch {
      /* best-effort: keep going if chmod is unsupported (e.g. Windows/FS restrictions) */
    }
    return db;
  } catch (err) {
    sqliteUnavailable = true;
    console.warn('[SecondaryBot][config] node:sqlite 不可用，改用 JSON 檔案儲存設定:', err.message);
    return null;
  }
}

function closeSqliteDb() {
  if (!sqliteDb) return;
  const db = sqliteDb;
  sqliteDb = null;
  try {
    if (typeof db.close === 'function') db.close();
  } catch {
    /* ignore close errors on shutdown */
  }
}

function readFallback() {
  try {
    const parsed = JSON.parse(fs.readFileSync(FALLBACK_PATH, 'utf8'));
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function writeFallback(data) {
  const payload = JSON.stringify(data, null, 2);
  const tmpPath = `${FALLBACK_PATH}.tmp.${process.pid}.${Date.now()}`;
  try {
    fs.writeFileSync(tmpPath, payload, { mode: 0o600 });
    try {
      fs.chmodSync(tmpPath, 0o600);
    } catch {
      /* best-effort: keep going if chmod is unsupported */
    }
    fs.renameSync(tmpPath, FALLBACK_PATH);
  } catch (err) {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {
      /* ignore cleanup errors */
    }
    throw err;
  }
  try {
    // Tighten permissions on the destination path as well.
    fs.chmodSync(FALLBACK_PATH, 0o600);
  } catch {
    /* best-effort: keep going if chmod is unsupported */
  }
}

function getLocalSetting(key) {
  const db = getSqliteDb();
  if (db) {
    const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(String(key));
    return row ? row.value : null;
  }
  const data = readFallback();
  return Object.prototype.hasOwnProperty.call(data, key) ? data[key] : null;
}

function setLocalSetting(key, value) {
  const db = getSqliteDb();
  if (db) {
    db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
      .run(String(key), value == null ? '' : String(value));
    return;
  }
  const data = readFallback();
  data[key] = value == null ? '' : String(value);
  writeFallback(data);
}

function warnRemoteFailure(kind, message) {
  const now = Date.now();
  if (now - lastRemoteWarnAt[kind] < REMOTE_WARN_INTERVAL_MS) return;
  lastRemoteWarnAt[kind] = now;
  console.warn(message);
}

function buildRemoteSettingsUrl(key) {
  return `${remoteSettings.baseUrl}${REMOTE_SETTINGS_PATH}${encodeURIComponent(String(key))}`;
}

function remoteErrorMessage(err) {
  const raw =
    err && typeof err.message === 'string' && err.message
      ? err.message
      : String(err || 'unknown error');
  // Defensive: never let the bearer token leak through an error message.
  if (!remoteSettings || !remoteSettings.token) return raw;
  return raw.split(remoteSettings.token).join('[redacted]');
}

/**
 * Fetch and fully consume a remote settings response inside the timeout window.
 * The abort timer must stay armed while res.json() reads the body: an error
 * response with headers but a stalled body would otherwise hang a lease write
 * (shutdown release included) far past REMOTE_TIMEOUT_MS.
 */
async function fetchRemoteSettings(key, options, consume) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REMOTE_TIMEOUT_MS);
  try {
    const res = await fetch(buildRemoteSettingsUrl(key), {
      ...options,
      headers: {
        Accept: 'application/json',
        Authorization: `Bearer ${remoteSettings.token}`,
        ...(options && options.headers ? options.headers : {}),
      },
      redirect: 'error',
      credentials: 'omit',
      signal: controller.signal,
    });
    return consume ? await consume(res) : res;
  } finally {
    clearTimeout(timer);
  }
}

async function getRemoteSetting(key) {
  return fetchRemoteSettings(key, { method: 'GET' }, async (res) => {
    if (!res.ok) throw new Error(`HTTP ${res.status}`);

    let payload;
    try {
      payload = await res.json();
    } catch {
      throw new Error('遠端回應不是有效的 JSON');
    }
    if (
      !payload ||
      payload.success !== true ||
      !payload.data ||
      typeof payload.data !== 'object' ||
      Array.isArray(payload.data)
    ) {
      throw new Error('遠端回應格式不正確');
    }

    const value = payload.data.value;
    return value === undefined ? null : value;
  });
}

async function putRemoteSetting(key, value, options = {}) {
  const body = { value: value == null ? '' : String(value) };
  if (options && typeof options.owner === 'string' && options.owner) {
    // Lease release only: lets the Worker refuse to clear another owner's lease.
    body.owner = options.owner;
  }
  return fetchRemoteSettings(
    key,
    {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    },
    async (res) => {
      if (!res.ok) {
        let code = '';
        try {
          const payload = await res.json();
          if (payload && typeof payload.code === 'string') code = payload.code;
        } catch {
          /* non-JSON error body */
        }
        const err = new Error(`HTTP ${res.status}`);
        // Lease conflicts (409 LEASE_CONFLICT) are expected coordination
        // outcomes, not transport failures; instanceLease uses these to back off.
        err.status = res.status;
        if (code) err.code = code;
        throw err;
      }

      // The Worker now answers `{ success: true, data: { key } }` (no value
      // echo), so only the success flag matters; a 200 with an invalid/negative
      // body is a failed write and must fall back to the local cache + pending.
      let payload;
      try {
        payload = await res.json();
      } catch {
        throw new Error('遠端回應不是有效的 JSON');
      }
      if (!payload || payload.success !== true) {
        throw new Error('遠端回應格式不正確');
      }
      return true;
    }
  );
}

async function getSetting(key) {
  const normalizedKey = String(key);
  if (remoteSettings) {
    if (pendingLocalWrites.has(normalizedKey)) {
      // A failed remote write left the local value as the freshest copy; do not
      // let a stale remote GET overwrite it in this process.
      return pendingLocalWrites.get(normalizedKey);
    }
    const cacheable = !UNCACHEABLE_REMOTE_KEYS.has(normalizedKey);
    if (cacheable) {
      const cached = remoteReadCache.get(normalizedKey);
      if (cached && Date.now() < cached.expiresAt) {
        return cached.value;
      }
    }
    try {
      const value = await getRemoteSetting(key);
      if (cacheable) {
        remoteReadCache.set(normalizedKey, {
          value,
          expiresAt: Date.now() + REMOTE_READ_CACHE_TTL_MS,
        });
      }
      return value;
    } catch (err) {
      const detail = remoteErrorMessage(err);
      if (normalizedKey === 'secondary_bot_enabled') {
        // Fail closed: without a trustworthy enable flag the bridge must not
        // act. bridge-server.js turns this throw into a 403; secondaryBot.js
        // aborts the trigger instead of falling back to a stale local value.
        warnRemoteFailure(
          'read',
          `[SecondaryBot][config] 遠端設定讀取失敗，無法確認 secondary_bot_enabled 狀態，已停用副帳號: ${detail}`
        );
        throw new Error(`無法從遠端讀取 secondary_bot_enabled: ${detail}`);
      }
      if (normalizedKey === 'secondary_bot_qr_restricted_until') {
        // Fail closed: without the persisted cooldown timestamp a restart could
        // bypass the QR identity-restriction backoff and hit LINE too early.
        warnRemoteFailure(
          'read',
          `[SecondaryBot][config] 遠端設定讀取失敗，無法確認 QR 限制冷卻狀態 (secondary_bot_qr_restricted_until): ${detail}`
        );
        throw new Error(`無法從遠端讀取 secondary_bot_qr_restricted_until: ${detail}`);
      }
      if (normalizedKey === 'secondary_bot_instance_lease') {
        // Fail closed: a stale local lease value could make this process believe
        // it still owns the bridge (or clear a lease another instance acquired).
        warnRemoteFailure(
          'read',
          `[SecondaryBot][config] 遠端設定讀取失敗，無法確認跨實例租約 (secondary_bot_instance_lease): ${detail}`
        );
        throw new Error(`無法從遠端讀取 secondary_bot_instance_lease: ${detail}`);
      }
      warnRemoteFailure(
        'read',
        `[SecondaryBot][config] 遠端設定讀取失敗，改用本地快取: ${detail}`
      );
    }
  }
  return getLocalSetting(key);
}

async function setSetting(key, value, options = {}) {
  const normalizedKey = String(key);
  const normalizedValue = value == null ? '' : String(value);
  remoteReadCache.delete(normalizedKey);
  if (!remoteSettings) {
    setLocalSetting(key, value);
    return;
  }

  const seq = nextSettingWriteSeq(normalizedKey);
  return enqueueSettingWrite(normalizedKey, async () => {
    try {
      await putRemoteSetting(key, value, options);
      // Only the newest write may clear pending/update local: if a newer write for
      // the same key was queued while this PUT was waiting, it runs after this one
      // and owns the fresher value.
      if (seq !== settingWriteSeq.get(normalizedKey)) return;
      pendingLocalWrites.delete(normalizedKey);
      if (!UNCACHEABLE_REMOTE_KEYS.has(normalizedKey)) {
        remoteReadCache.set(normalizedKey, {
          value: normalizedValue,
          expiresAt: Date.now() + REMOTE_READ_CACHE_TTL_MS,
        });
      }
    } catch (err) {
      if (STRICT_REMOTE_WRITE_KEYS.has(normalizedKey)) {
        // Surface the failure and leave no pending local value: callers must
        // re-read the authoritative remote lease before claiming ownership.
        warnRemoteFailure(
          'write',
          `[SecondaryBot][config] 遠端設定寫入失敗（嚴格模式，不保留 pending）: ${remoteErrorMessage(err)}`
        );
        throw err;
      }
      if (seq !== settingWriteSeq.get(normalizedKey)) {
        // Keep the newer pending/local value and just log the older failure.
        warnRemoteFailure(
          'write',
          `[SecondaryBot][config] 遠端設定寫入失敗（已有較新寫入，保留較新值）: ${remoteErrorMessage(err)}`
        );
        return;
      }
      pendingLocalWrites.set(normalizedKey, normalizedValue);
      warnRemoteFailure(
        'write',
        `[SecondaryBot][config] 遠端設定寫入失敗，已暫存本地: ${remoteErrorMessage(err)}`
      );
    }

    try {
      setLocalSetting(key, value);
    } catch (err) {
      // Local cache is best-effort in remote mode; never break the sender flow.
      warnRemoteFailure(
        'local',
        `[SecondaryBot][config] 本地設定快取寫入失敗: ${remoteErrorMessage(err)}`
      );
    }
  });
}

function hasPendingSettingWrite(key) {
  if (!remoteSettings) return false;
  return pendingLocalWrites.has(String(key));
}

async function flushPendingSetting(key) {
  const normalizedKey = String(key);
  if (!remoteSettings || !pendingLocalWrites.has(normalizedKey)) return true;
  return enqueueSettingWrite(normalizedKey, async () => {
    // 依序執行後重新讀取最新 pending：期間若有較新 set 成功清除，這裡就不必再送舊值。
    if (!pendingLocalWrites.has(normalizedKey)) return true;
    const pendingValue = pendingLocalWrites.get(normalizedKey);
    const seq = nextSettingWriteSeq(normalizedKey);
    try {
      await putRemoteSetting(normalizedKey, pendingValue);
      // A newer write/flush for the same key started (or replaced/cleared the
      // pending value) while this PUT was in flight: keep that newer state and
      // report false so callers can flush the latest pending value again.
      if (
        seq !== settingWriteSeq.get(normalizedKey) ||
        pendingLocalWrites.get(normalizedKey) !== pendingValue
      ) {
        return false;
      }
      pendingLocalWrites.delete(normalizedKey);
      remoteReadCache.delete(normalizedKey);
      try {
        // The pending value is now persisted remotely too; sync the local cache
        // so a later local-only/fallback read cannot see a stale copy.
        setLocalSetting(normalizedKey, pendingValue);
      } catch (err) {
        warnRemoteFailure(
          'local',
          `[SecondaryBot][config] 本地設定快取寫入失敗: ${remoteErrorMessage(err)}`
        );
      }
      return true;
    } catch (err) {
      // Never log the pending value: it can be a LINE credential or session blob.
      warnRemoteFailure(
        'write',
        `[SecondaryBot][config] 重送遠端設定失敗: ${remoteErrorMessage(err)}`
      );
      return false;
    }
  });
}

async function flushAllPendingSettings() {
  // Drain any in-flight per-key write queues first, then retry pending remote writes.
  const activeQueues = Array.from(settingWriteQueues.values());
  if (activeQueues.length > 0) {
    await Promise.allSettled(activeQueues);
  }
  const pendingKeys = Array.from(pendingLocalWrites.keys());
  if (pendingKeys.length > 0) {
    await Promise.allSettled(pendingKeys.map((k) => flushPendingSetting(k)));
  }
}

module.exports = {
  getSetting,
  setSetting,
  getSqliteDb,
  closeSqliteDb,
  flushPendingSetting,
  flushAllPendingSettings,
  hasPendingSettingWrite,
};
