/**
 * Cross-instance lease for the external LINE bridge.
 *
 * Render zero-downtime deploys keep the old instance alive for up to ~60s after
 * the new instance starts, and both may auto-restore/rotate the same LINE
 * credentials. Only one bridge instance may perform LINE session work at a
 * time, so ownership is coordinated through a short leased key in D1 (via the
 * existing internal bridge-settings API, i.e. ./config):
 *
 *   secondary_bot_instance_lease = {"owner":"<instance id>","expiresAt":<epoch ms>}
 *
 * The value is not a secret. Empty string or malformed JSON means "free".
 *
 * - acquire: single-flight; atomic conditional write (Worker only overwrites a
 *   free/expired/same-owner lease) then a verification read.
 * - renewal: unref()ed timer every LEASE_RENEW_MS; detects takeover/conflicts
 *   and calls the lost handler once. Settings failures keep local state until
 *   expiresAt; local expiry also notifies the lost handler.
 * - release: fences new acquire/renew, waits for in-flight ones, then clears
 *   the shared key with a same-owner conditional write (never wipes a lease a
 *   replacement instance acquired), so a replacement can take over immediately.
 *
 * Never require this module from ./config (no circular dependency).
 */
'use strict';

const os = require('node:os');
const crypto = require('node:crypto');

const LEASE_KEY = 'secondary_bot_instance_lease';
const LEASE_TTL_MS = 60_000;
const LEASE_RENEW_MS = 20_000;
const LEASE_VERIFY_DELAY_MS = 500;
const LEASE_VERIFY_DELAY_MAX_MS = 2_000;
const LEASE_LOG_INTERVAL_MS = 60_000;

let instanceId = null;
let leaseState = { owner: null, expiresAt: 0, acquired: false, lost: false };
let lostHandler = null;
let lostNotified = false;
// True while we are (or may be, e.g. after an unverified/failed write) the
// owner stored remotely. Governs whether release clears the shared key.
let maybeOwner = false;
let acquireInFlight = null;
let renewInFlight = null;
let renewTimer = null;
// Set as soon as release starts: no new acquire/renew may write after this,
// and release waits for operations that already started before clearing.
let releasing = false;
let lastFailureLogAt = 0;

function getConfig() {
  // Lazy require: keeps config free of any dependency on this module and lets
  // callers/tests load config with their environment first.
  return require('./config');
}

function getInstanceId() {
  if (instanceId) return instanceId;
  let id = '';
  try {
    if (typeof crypto.randomUUID === 'function') id = crypto.randomUUID();
  } catch {
    id = '';
  }
  if (!id) {
    let random = '';
    try {
      random = crypto.randomBytes(8).toString('hex');
    } catch {
      random = Math.random().toString(36).slice(2);
    }
    id = `${os.hostname()}-${process.pid}-${random}`;
  }
  instanceId = String(id);
  return instanceId;
}

function normalizeNow(value) {
  const num = Number(value);
  return Number.isFinite(num) ? num : Date.now();
}

/** Parse the stored lease. Returns null for empty/malformed values (= free). */
function parseLease(raw) {
  if (raw === null || raw === undefined) return null;
  const text = String(raw).trim();
  if (!text) return null;
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  const owner = typeof parsed.owner === 'string' ? parsed.owner.trim() : '';
  const expiresAt = Number(parsed.expiresAt);
  if (!owner || !Number.isFinite(expiresAt)) return null;
  return { owner, expiresAt };
}

function serializeLease(owner, expiresAt) {
  return JSON.stringify({ owner, expiresAt });
}

function logFailure(message, err) {
  const now = Date.now();
  if (now - lastFailureLogAt < LEASE_LOG_INTERVAL_MS) return;
  lastFailureLogAt = now;
  const detail =
    err && typeof err.message === 'string' && err.message ? err.message : String(err || '');
  try {
    console.warn(
      `[SecondaryBot][instance-lease] ${message}${detail ? ` (${detail})` : ''}`
    );
  } catch {
    /* ignore logging failures */
  }
}

/**
 * config.setSetting() resolves even when the remote PUT fails (it keeps the
 * value as a local pending write). That is not a persisted lease write, so
 * treat it as a failure instead of silently claiming ownership.
 */
function assertLeaseWritePersisted(config) {
  if (typeof config.hasPendingSettingWrite !== 'function') return;
  if (config.hasPendingSettingWrite(LEASE_KEY)) {
    throw new Error('遠端租約寫入未確認');
  }
}

/** A 409 from the Worker's conditional lease write means another owner won. */
function isLeaseConflict(err) {
  return Boolean(err && (err.status === 409 || err.code === 'LEASE_CONFLICT'));
}

function stopInstanceLeaseRenewal() {
  if (renewTimer) {
    clearInterval(renewTimer);
    renewTimer = null;
  }
}

function startInstanceLeaseRenewal() {
  if (renewTimer) return;
  renewTimer = setInterval(() => {
    // Never let anything escape the timer callback.
    void renewInstanceLease().catch(() => {});
  }, LEASE_RENEW_MS);
  if (typeof renewTimer.unref === 'function') renewTimer.unref();
}

function markLost(observed) {
  const alreadyLost = leaseState.lost;
  leaseState = {
    owner: observed.owner,
    expiresAt: observed.expiresAt,
    acquired: false,
    lost: true,
  };
  maybeOwner = false;
  stopInstanceLeaseRenewal();
  if (alreadyLost || lostNotified) return;
  lostNotified = true;
  const handler = lostHandler;
  if (typeof handler !== 'function') return;
  try {
    const result = handler();
    if (result && typeof result.catch === 'function') {
      result.catch((err) => logFailure('租約遺失處理器執行失敗', err));
    }
  } catch (err) {
    logFailure('租約遺失處理器執行失敗', err);
  }
}

function isInstanceLeaseOwner(now = Date.now()) {
  const currentNow = normalizeNow(now);
  return leaseState.acquired && !leaseState.lost && currentNow < leaseState.expiresAt;
}

function setInstanceLeaseLostHandler(handler) {
  lostHandler = typeof handler === 'function' ? handler : null;
}

async function performRenew(options = {}) {
  const currentNow = normalizeNow(options.now);
  if (releasing || !leaseState.acquired || leaseState.lost) return false;
  if (currentNow >= leaseState.expiresAt) {
    // The lease has already expired locally. Do not silently re-acquire from the
    // renewal timer: only a fresh acquire (write + verify) may claim ownership.
    // Notify the lost handler so local session work/keepalive stops promptly.
    markLost(leaseState);
    return false;
  }
  const owner = getInstanceId();
  const config = getConfig();

  let observed;
  try {
    observed = parseLease(await config.getSetting(LEASE_KEY));
  } catch (err) {
    logFailure('讀取租約失敗，暫維持本地狀態直到到期', err);
    return false;
  }
  if (releasing) return false;

  if (observed && observed.owner !== owner && currentNow < observed.expiresAt) {
    markLost(observed);
    return false;
  }

  const expiresAt = currentNow + LEASE_TTL_MS;
  try {
    await config.setSetting(LEASE_KEY, serializeLease(owner, expiresAt));
    assertLeaseWritePersisted(config);
  } catch (err) {
    if (isLeaseConflict(err)) {
      // Our lease expired between the read and the conditional write and another
      // instance took over; the Worker refused the overwrite. Treat as lost.
      let current = null;
      try {
        current = parseLease(await config.getSetting(LEASE_KEY));
      } catch {
        /* keep the synthetic expiry below */
      }
      markLost(current && current.owner !== owner ? current : { owner, expiresAt: 0 });
      return false;
    }
    logFailure('更新租約失敗，暫維持本地狀態直到到期', err);
    return false;
  }
  if (releasing || leaseState.lost || !leaseState.acquired) {
    // Ownership was released/lost while the write was in flight. The release
    // path waits for this renewal and then performs a conditional clear.
    return false;
  }
  leaseState = { owner, expiresAt, acquired: true, lost: false };
  maybeOwner = true;
  return true;
}

function renewInstanceLease(options = {}) {
  if (renewInFlight) return renewInFlight;
  renewInFlight = performRenew(options).finally(() => {
    renewInFlight = null;
  });
  return renewInFlight;
}

async function performAcquire(options = {}) {
  const currentNow = normalizeNow(options.now);
  const rawDelay = Number(options.verifyDelayMs);
  const verifyDelayMs = Number.isFinite(rawDelay)
    ? Math.min(LEASE_VERIFY_DELAY_MAX_MS, Math.max(0, rawDelay))
    : LEASE_VERIFY_DELAY_MS;
  const owner = getInstanceId();

  if (releasing) return false;
  if (isInstanceLeaseOwner(currentNow)) {
    startInstanceLeaseRenewal();
    return true;
  }
  // Not the current owner: make sure a stale renewal timer cannot race the
  // fresh acquisition (e.g. when our previous lease already expired).
  stopInstanceLeaseRenewal();

  const config = getConfig();
  let existing;
  try {
    existing = parseLease(await config.getSetting(LEASE_KEY));
  } catch (err) {
    logFailure('讀取租約失敗，無法取得租約', err);
    throw err;
  }
  if (releasing) return false;
  if (existing && existing.owner !== owner && currentNow < existing.expiresAt) {
    // Unexpired lease held by another instance: do not touch it.
    maybeOwner = false;
    return false;
  }

  const expiresAt = currentNow + LEASE_TTL_MS;
  maybeOwner = true;
  try {
    await config.setSetting(LEASE_KEY, serializeLease(owner, expiresAt));
    assertLeaseWritePersisted(config);
  } catch (err) {
    if (isLeaseConflict(err)) {
      // Another instance won the atomic write between our read and write.
      maybeOwner = false;
      return false;
    }
    logFailure('寫入租約失敗，無法取得租約', err);
    throw err;
  }

  if (releasing) return false;

  if (verifyDelayMs > 0) {
    await new Promise((resolve) => setTimeout(resolve, verifyDelayMs));
  }

  let confirmed;
  try {
    confirmed = parseLease(await config.getSetting(LEASE_KEY));
  } catch (err) {
    // Our earlier write may have landed, so keep maybeOwner for release().
    logFailure('驗證租約失敗', err);
    return false;
  }
  if (releasing) return false;

  if (confirmed && confirmed.owner === owner && currentNow < confirmed.expiresAt) {
    leaseState = {
      owner,
      expiresAt: confirmed.expiresAt,
      acquired: true,
      lost: false,
    };
    maybeOwner = true;
    lostNotified = false;
    startInstanceLeaseRenewal();
    return true;
  }
  if (confirmed && confirmed.owner !== owner && currentNow < confirmed.expiresAt) {
    // Another instance definitely owns the lease now.
    maybeOwner = false;
  }
  return false;
}

function acquireInstanceLease(options = {}) {
  if (acquireInFlight) return acquireInFlight;
  acquireInFlight = performAcquire(options).finally(() => {
    acquireInFlight = null;
  });
  return acquireInFlight;
}

async function releaseInstanceLease() {
  releasing = true;
  stopInstanceLeaseRenewal();
  let ok = true;
  try {
    // Drain any renew/acquire that already started. Otherwise a renewal's PUT
    // could land after our clear and resurrect the old owner's lease for 60s.
    const pending = [];
    if (renewInFlight) pending.push(renewInFlight);
    if (acquireInFlight) pending.push(acquireInFlight);
    if (pending.length > 0) await Promise.allSettled(pending);

    const owner = getInstanceId();
    // Clear the shared key only when we are (or may be) the owner AND a fresh
    // read confirms the key still belongs to us. The clear below is also a
    // conditional (same-owner / expired) write in remote mode, so a replacement
    // that wins between this read and the write is never wiped.
    const shouldTryClear = !leaseState.lost && (leaseState.acquired || maybeOwner);
    if (shouldTryClear) {
      let canReadRemote = true;
      try {
        const config = getConfig();
        // A pending local write means getSetting() would return our own unconfirmed
        // value, not the authoritative remote lease. Try to flush it; if it still
        // cannot be persisted, skip clearing rather than risk wiping a lease that
        // another instance acquired remotely.
        if (
          typeof config.hasPendingSettingWrite === 'function' &&
          config.hasPendingSettingWrite(LEASE_KEY)
        ) {
          let flushed = false;
          if (typeof config.flushPendingSetting === 'function') {
            try {
              flushed = await config.flushPendingSetting(LEASE_KEY);
            } catch {
              flushed = false;
            }
          }
          const stillPending =
            typeof config.hasPendingSettingWrite === 'function' &&
            config.hasPendingSettingWrite(LEASE_KEY);
          if (!flushed || stillPending) {
            ok = false;
            canReadRemote = false;
            logFailure('租約尚未持久化，跳過釋放以免覆蓋其他 instance 的租約');
          }
        }

        if (canReadRemote) {
          const observed = parseLease(await config.getSetting(LEASE_KEY));
          if (observed && observed.owner !== owner) {
            maybeOwner = false;
          } else if (observed && observed.owner === owner && observed.expiresAt <= Date.now()) {
            // Already expired: a replacement may freely acquire it. Writing across
            // this TTL boundary could wipe a lease it has just taken over.
            maybeOwner = false;
          } else {
            await config.setSetting(LEASE_KEY, '', { owner });
            if (
              typeof config.hasPendingSettingWrite === 'function' &&
              config.hasPendingSettingWrite(LEASE_KEY)
            ) {
              ok = false;
              logFailure('租約清除未能持久化，將由 TTL 到期後由新 instance 接手');
            }
          }
        }
      } catch (err) {
        if (isLeaseConflict(err)) {
          // Another instance took over before our conditional clear: leave it.
          maybeOwner = false;
        } else {
          ok = false;
          logFailure('釋放租約失敗', err);
        }
      }
    }
    leaseState = { owner: null, expiresAt: 0, acquired: false, lost: false };
    maybeOwner = false;
    lostNotified = false;
    return ok;
  } finally {
    releasing = false;
  }
}

function getInstanceLeaseState() {
  return {
    owner: leaseState.owner,
    expiresAt: leaseState.expiresAt,
    acquired: leaseState.acquired,
    lost: leaseState.lost,
  };
}

module.exports = {
  LEASE_KEY,
  LEASE_TTL_MS,
  LEASE_RENEW_MS,
  getInstanceId,
  acquireInstanceLease,
  renewInstanceLease,
  releaseInstanceLease,
  isInstanceLeaseOwner,
  setInstanceLeaseLostHandler,
  stopInstanceLeaseRenewal,
  getInstanceLeaseState,
};
