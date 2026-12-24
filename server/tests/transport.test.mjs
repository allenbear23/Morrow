import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const require = createRequire(import.meta.url);
const testDir = path.dirname(fileURLToPath(import.meta.url));

const ENV_KEYS = ['SECONDARY_BOT_SETTINGS_PATH', 'SECONDARY_BOT_DB_PATH'];
const originalEnv = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));

let tmpDir;
let bot;

function makeMemoryStorage() {
  const data = new Map();
  return {
    async get(key) { return data.get(key); },
    async set(key, value) { data.set(key, value); },
    async delete(key) { data.delete(key); },
    async clear() { data.clear(); },
    async getAll() { return Object.fromEntries(data); },
    async migrate() {},
  };
}

function makeFakeJwt() {
  const encode = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
  return `${encode({ alg: 'ES256', typ: 'JWT' })}.${encode({ ver: '3', exp: 4102444800 })}.sig`;
}

describe('secondaryBot LEGY transport hardening', () => {
  before(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'morrow-secondary-transport-'));
    process.env.SECONDARY_BOT_SETTINGS_PATH = path.join(tmpDir, 'settings.json');
    process.env.SECONDARY_BOT_DB_PATH = path.join(tmpDir, 'database.sqlite');
    bot = require('../secondaryBot.js');
  });

  after(() => {
    try {
      bot?.stopKeepAliveTimer?.();
    } catch {}
    for (const key of ENV_KEYS) {
      if (originalEnv[key] === undefined) delete process.env[key];
      else process.env[key] = originalEnv[key];
    }
    if (tmpDir) fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('disables LEGY encrypted transport (LINE /enc returns empty-body 404)', () => {
    assert.equal(bot.LEGY_TRANSPORT.encrypted, false);
    assert.ok(Object.isFrozen(bot.LEGY_TRANSPORT));
  });

  it('builds shared client options with legy.encrypted=false for every device profile', () => {
    const fetchStub = () => {};
    for (const device of ['DESKTOPMAC', 'IOSIPAD', 'ANDROIDSECONDARY']) {
      const opts = bot.buildLineClientOptions({ device }, fetchStub);
      assert.equal(opts.device, device);
      assert.equal(opts.fetch, fetchStub);
      assert.equal(opts.legy, bot.LEGY_TRANSPORT);
      assert.equal(opts.legy.encrypted, false);
      assert.equal(typeof opts.storage?.get, 'function');
    }
    const scopedStorage = { get: async () => {}, set: async () => {} };
    const scopedOpts = bot.buildLineClientOptions({ device: 'DESKTOPMAC' }, fetchStub, scopedStorage);
    assert.equal(scopedOpts.storage, scopedStorage, 'third argument must override storage for epoch scoping');
  });

  it('wires the hardened options into both QR and saved-token restore client creation', () => {
    const source = fs.readFileSync(
      path.join(testDir, '..', 'secondaryBot.js'),
      'utf8'
    );
    // QR 登入：共用 hardened options + epoch-scoped storage，先綁定 _authEpoch 再掛 token 同步 listener，
    // 兩者都必須在 withQrCode 之前。
    const qrStart = source.indexOf('async function createLineClientWithQr');
    assert.ok(qrStart !== -1, 'createLineClientWithQr not found');
    const qrEnd = source.indexOf('function attachClientPersistence', qrStart);
    assert.ok(qrEnd !== -1, 'attachClientPersistence not found after createLineClientWithQr');
    const qrBody = source.slice(qrStart, qrEnd);
    assert.match(qrBody, /const epochGetter = typeof getEpoch === 'function' \? getEpoch : \(\) => loginEpoch;/);
    assert.match(qrBody, /new BaseClient\(buildLineClientOptions\(\s*deviceProfile,\s*customFetch,\s*createEpochScopedStorage\(epochGetter,\s*isFlowCurrent\)\s*\)\)/);
    const qrEpochIdx = qrBody.indexOf('base._authEpoch = loginEpoch;');
    const qrFlowIdx = qrBody.indexOf('base._isAuthCurrent = isFlowCurrent;');
    const qrAttachIdx = qrBody.indexOf('attachClientPersistence(base)');
    const qrLoginIdx = qrBody.indexOf('base.loginProcess.withQrCode({})');
    assert.ok(qrEpochIdx !== -1 && qrFlowIdx !== -1 && qrAttachIdx !== -1 && qrLoginIdx !== -1,
      'QR epoch/flow/persistence/login wiring not found');
    assert.ok(qrEpochIdx < qrAttachIdx && qrFlowIdx < qrAttachIdx && qrAttachIdx < qrLoginIdx,
      '_authEpoch/_isAuthCurrent must be bound before attachClientPersistence, and both before withQrCode in QR login');

    // Token 還原：改用 BaseClient(buildLineClientOptions(activeDeviceProfile, ..., scoped storage))，
    // 先綁定 startEpoch 再掛 persistence，且在 refreshToken / accessToken 登入之前。
    const restoreStart = source.indexOf('async function initSecondaryBot');
    assert.ok(restoreStart !== -1, 'initSecondaryBot not found');
    const restoreBody = source.slice(restoreStart);
    assert.match(restoreBody, /new BaseClient\(buildLineClientOptions\(\s*activeDeviceProfile,\s*createCustomFetch\(activeDeviceProfile\),\s*createEpochScopedStorage\(startEpoch,\s*isRestoreCurrent\)\s*\)\)/);
    const restoreEpochIdx = restoreBody.indexOf('base._authEpoch = startEpoch;');
    const restoreFlowIdx = restoreBody.indexOf('base._isAuthCurrent = isRestoreCurrent;');
    const restoreAttachIdx = restoreBody.indexOf('attachClientPersistence(base)');
    const refreshIdx = restoreBody.indexOf('base.auth.tryRefreshToken()');
    const readyIdx = restoreBody.indexOf('base.loginProcess.ready()');
    assert.ok(restoreEpochIdx !== -1 && restoreFlowIdx !== -1 && restoreAttachIdx !== -1 && refreshIdx !== -1 && readyIdx !== -1,
      'restore wiring not found');
    assert.ok(restoreEpochIdx < restoreAttachIdx && restoreFlowIdx < restoreAttachIdx,
      '_authEpoch/_isAuthCurrent must be bound before attachClientPersistence in restore');
    assert.ok(restoreAttachIdx < refreshIdx && restoreAttachIdx < readyIdx,
      'attachClientPersistence must run before refresh/access-token login');
    assert.doesNotMatch(source, /loginWithAuthToken\(savedToken/);
  });

  it('linejs BaseClient stops encrypting talk requests once legy.encrypted=false', async () => {
    const rel = ['@evex-dev', 'linejs', 'dist', 'base', 'mod.mjs'];
    const baseEntry = [
      path.join(testDir, '..', '..', 'node_modules', ...rel),
      path.join(testDir, '..', 'node_modules', ...rel),
    ].find((candidate) => fs.existsSync(candidate));
    assert.ok(baseEntry, 'linejs base entry not found');
    const { BaseClient } = await import(pathToFileURL(baseEntry).href);
    const token = makeFakeJwt();
    const headers = { 'x-line-access': token };

    const defaultClient = new BaseClient({ device: 'DESKTOPMAC', storage: makeMemoryStorage() });
    assert.equal(defaultClient.request.shouldUseLegyEncryptedRequest('/S4', headers), true);

    const hardened = new BaseClient({
      ...bot.buildLineClientOptions({ device: 'DESKTOPMAC' }, () => {}),
      storage: makeMemoryStorage(),
    });
    assert.equal(hardened.legy.encrypted, false);
    for (const talkPath of ['/S4', '/SYNC4', '/P4', '/C5']) {
      assert.equal(hardened.request.shouldUseLegyEncryptedRequest(talkPath, headers), false);
    }
  });

  it('binds token persistence to the session epoch so logout blocks stale listener writes', async () => {
    const config = require('../config.js');
    const { EventEmitter } = await import('node:events');
    const base = new EventEmitter();
    base.authToken = 'initial-token';
    const handle = bot.attachClientPersistence(base);
    assert.equal(typeof handle.flush, 'function');

    base.emit('update:authtoken', 'live-token');
    await handle.flush();
    const live = JSON.parse(await config.getSetting('secondary_bot_token'));
    assert.equal(live.accessToken, 'live-token');

    await bot.clearSecondaryBotSession({ error: null });
    assert.equal(await config.getSetting('secondary_bot_token'), '');

    // 舊 session 的 listener 事件不得再寫回憑證。
    base.emit('update:authtoken', 'stale-token-after-logout');
    await handle.flush();
    assert.equal(await config.getSetting('secondary_bot_token'), '');

    // 直接呼叫 persist 也必須被 epoch 擋下。
    await bot.persistSecondaryBotCredentials({ base }, 'stale-token-direct');
    assert.equal(await config.getSetting('secondary_bot_token'), '');
  });

  it('refreshSecondaryBotTokenIfNeeded refuses to refresh after the session epoch changed', async () => {
    const config = require('../config.js');
    await bot.dbStorage.set('refreshToken', 'refresh-token-value');
    let refreshCalls = 0;
    const staleClient = {
      base: {
        _authEpoch: -1,
        authToken: 'stale-access',
        auth: { tryRefreshToken: async () => { refreshCalls += 1; } },
      },
    };
    const ok = await bot.refreshSecondaryBotTokenIfNeeded(staleClient, { force: true });
    assert.equal(ok, false);
    assert.equal(refreshCalls, 0);
    assert.equal(await config.getSetting('secondary_bot_token'), '');
  });

  it('refreshSecondaryBotTokenIfNeeded refreshes and persists for a client bound to the current epoch', async () => {
    const config = require('../config.js');
    const { EventEmitter } = await import('node:events');
    const base = new EventEmitter();
    base.authToken = 'old-access-token';
    base.auth = {
      tryRefreshToken: async () => { base.authToken = 'refreshed-access-token'; },
    };
    bot.attachClientPersistence(base);
    await bot.dbStorage.set('refreshToken', 'refresh-token-2');
    const client = { base, get authToken() { return base.authToken; } };

    const ok = await bot.refreshSecondaryBotTokenIfNeeded(client, { force: true });
    assert.equal(ok, true);
    const stored = JSON.parse(await config.getSetting('secondary_bot_token'));
    assert.equal(stored.accessToken, 'refreshed-access-token');
    assert.equal(stored.refreshToken, 'refresh-token-2');

    await bot.clearSecondaryBotSession({ error: null });
    assert.equal(await config.getSetting('secondary_bot_token'), '');
  });

  it('restore attempts are epoch-guarded and reuse the refreshed accessToken for attempt 2', () => {
    const source = fs.readFileSync(path.join(testDir, '..', 'secondaryBot.js'), 'utf8');
    const initStart = source.indexOf('async function initSecondaryBot');
    const initEnd = source.indexOf('async function checkSecondaryBotStatus', initStart);
    assert.ok(initStart !== -1 && initEnd !== -1);
    const initBody = source.slice(initStart, initEnd);

    assert.match(initBody, /if \(isLoggingIn \|\| qrStartPending \|\| sessionClearing\) return;/);
    assert.match(initBody, /const startEpoch = sessionEpoch;/);
    assert.match(initBody, /base\._authEpoch = startEpoch;/);
    assert.match(initBody, /createEpochScopedStorage\(startEpoch,\s*isRestoreCurrent\)/);
    // 建立 BaseClient 前必須再次確認 session 未被清除（sessionClearing / epoch）。
    const baseCreateIdx = initBody.indexOf('new BaseClient(');
    const clearingGuardBeforeBase = initBody.lastIndexOf('if (sessionClearing || startEpoch !== sessionEpoch) return;', baseCreateIdx);
    assert.ok(baseCreateIdx !== -1 && clearingGuardBeforeBase !== -1 && clearingGuardBeforeBase < baseCreateIdx,
      'restore must re-check session clearing/epoch before creating BaseClient');

    // 冷啟動 refresh 必須先帶上已保存的 accessToken（x-line-access），否則 LINE 邊緣直接 403。
    const setAuthIdx = initBody.indexOf('base.authToken = creds.accessToken;');
    const tryRefreshIdx = initBody.indexOf('await base.auth.tryRefreshToken();');
    assert.ok(setAuthIdx !== -1 && tryRefreshIdx !== -1 && setAuthIdx < tryRefreshIdx,
      'restore must set base.authToken from stored accessToken before tryRefreshToken');
    // P1：tryRefreshToken 成功後立刻記錄新 accessToken（即使後續 ready() 失敗）。
    const recordIdx = initBody.indexOf('refreshedAccessToken = base.authToken');
    const readyIdx = initBody.indexOf('await base.loginProcess.ready();');
    assert.ok(tryRefreshIdx !== -1 && recordIdx !== -1 && readyIdx !== -1);
    assert.ok(tryRefreshIdx < recordIdx && recordIdx < readyIdx,
      'refreshed accessToken must be recorded right after tryRefreshToken and before ready()');

    // 嘗試 2 重新讀取 storage 並以 refreshedAccessToken 優先合併。
    assert.match(initBody, /const latestSnapshot = await dbStorage\.getAll\(\);/);
    assert.match(initBody, /mergeCredentialPayload\(\s*\{ \.\.\.parsed, accessToken: refreshedAccessToken \|\| parsed\.accessToken \},\s*latestSnapshot\s*\)/);
    assert.match(initBody, /base\.authToken = attempt2Creds\.accessToken;/);

    // 最終錯誤：優先 revoked 錯誤，其次 attempt2、attempt1，最後 fallback。
    assert.match(initBody, /const attemptErrors = \[attempt1Error, attempt2Error\]\.filter\(Boolean\);/);
    assert.match(initBody, /attemptErrors\.find\(\(e\) => isCredentialRevokedError\(e\)\)/);
    assert.match(initBody, /副帳號憑證無法還原，請重新掃碼登入/);
  });

  it('guards QR concurrency, logged-in cooldown state and pending-setting flushes', () => {
    const source = fs.readFileSync(path.join(testDir, '..', 'secondaryBot.js'), 'utf8');

    // 同 tick QR 鎖：外層在任何 await 之前同步設定 qrStartPending；session clearing 期間直接拒絕。
    assert.match(source, /if \(sessionClearing\) \{\s*return \{ status: 'error', error: '副帳號正在登出中，請稍後再試。' \};\s*\}/);
    assert.match(source, /if \(qrStartPending\) \{/);
    assert.match(source, /qrStartPending = true;\s*try \{\s*return await startSecondaryBotQrLoginInner\(force\);\s*\} finally \{\s*qrStartPending = false;\s*\}/);
    assert.match(source, /let sessionClearing = false;/);
    assert.match(source, /let qrFlowSeq = 0;/);
    assert.match(source, /const loginFlow = \+\+qrFlowSeq;/);
    assert.match(source, /let loginEpoch = sessionEpoch;/);
    assert.match(source, /const isCurrentFlow = \(\) => loginEpoch === sessionEpoch && loginFlow === qrFlowSeq;/);
    assert.match(source, /getEpoch: \(\) => loginEpoch,/);
    assert.match(source, /isFlowCurrent: isCurrentFlow,/);

    // keepalive active flag：stop 後不再重新 scheduleNext。
    assert.match(source, /let keepAliveActive = false;/);
    assert.match(source, /function stopKeepAliveTimer\(\) \{\s*keepAliveActive = false;/);
    assert.match(source, /if \(!keepAliveActive\) return;/);

    // QR 冷卻：先查 in-memory 再 load；冷卻分支不可把已登入狀態翻成 error；
    // 已登入時 force QR 失敗維持 logged_in；QR 失敗先同步設定冷卻並回應，再背景持久化。
    const qrStart = source.indexOf('async function startSecondaryBotQrLoginInner');
    const qrEnd = source.indexOf('async function getSecondaryBotQrStatus', qrStart);
    assert.ok(qrStart !== -1 && qrEnd !== -1);
    const qrBody = source.slice(qrStart, qrEnd);
    const cachedCooldownIdx = qrBody.indexOf('const cachedCooldown = checkQrRestrictionCooldown();');
    const ensureLoadedIdx = qrBody.indexOf('await ensureQrRestrictionLoaded();');
    const loadedCooldownIdx = qrBody.indexOf('const loadedCooldown = checkQrRestrictionCooldown();');
    assert.ok(cachedCooldownIdx !== -1 && ensureLoadedIdx !== -1 && loadedCooldownIdx !== -1,
      'cooldown check ordering not found');
    assert.ok(cachedCooldownIdx < ensureLoadedIdx && ensureLoadedIdx < loadedCooldownIdx,
      'in-memory cooldown must be checked before loading persisted cooldown');
    assert.match(qrBody, /if \(qrStatus\.status !== 'logged_in'\) \{/);
    assert.match(qrBody, /const previousLoggedInQr = qrStatus\.status === 'logged_in' \? \{ \.\.\.qrStatus \} : null;/);
    assert.match(qrBody, /const restrictionError = isQrIdentityRestrictionError\(err\);/);
    assert.match(qrBody, /void setQrRestrictionUntil\(until\);/);
    assert.match(qrBody, /void setQrRestrictionUntil\(0\);/);
    assert.doesNotMatch(qrBody, /await setQrRestrictionUntil\(/);
    assert.match(qrBody, /if \(previousLoggedInQr && client\) \{/);
    assert.match(qrBody, /const previousClient = client;\s*if \(previousClient && previousClient !== loggedClient\) \{\s*sessionEpoch \+= 1;\s*loginEpoch = sessionEpoch;\s*if \(loggedClient\.base\) loggedClient\.base\._authEpoch = loginEpoch;/);
    assert.match(qrBody, /void discardAuthTokenSync\(previousBase\);/);
    assert.match(qrBody, /if \(!isCurrentFlow\(\)\) \{/);
    assert.match(qrBody, /await discardAuthTokenSync\(loggedClient\.base\);/);

    // clearSecondaryBotSession 在任何 await 前同步遞增 epoch / 清狀態，並以 epoch 檢查保護清除尾段。
    const clearStart = source.indexOf('async function clearSecondaryBotSession');
    const clearEnd = source.indexOf('async function logoutSecondaryBot', clearStart);
    assert.ok(clearStart !== -1 && clearEnd !== -1);
    const clearBody = source.slice(clearStart, clearEnd);
    const clearingIdx = clearBody.indexOf('sessionClearing = true;');
    const epochIdx = clearBody.indexOf('sessionEpoch += 1;');
    const clearEpochIdx = clearBody.indexOf('const clearEpoch = sessionEpoch;');
    const stopKeepAliveIdx = clearBody.indexOf('stopKeepAliveTimer();');
    const firstAwaitIdx = clearBody.indexOf('await discardAuthTokenSync(activeBase);');
    assert.ok(clearingIdx !== -1 && epochIdx !== -1 && clearEpochIdx !== -1 && stopKeepAliveIdx !== -1 && firstAwaitIdx !== -1,
      'clear preamble not found');
    assert.ok(clearingIdx < epochIdx && epochIdx < clearEpochIdx && clearEpochIdx < stopKeepAliveIdx && stopKeepAliveIdx < firstAwaitIdx,
      'clear must synchronously set sessionClearing/epoch/stop keepalive before any await');
    assert.ok(clearBody.indexOf('client = null;') < firstAwaitIdx && clearBody.indexOf('isLoggingIn = false;') < firstAwaitIdx,
      'clear must reset session state synchronously before awaiting');
    assert.ok((clearBody.split('if (sessionEpoch !== clearEpoch) return;').length - 1) >= 4,
      'clear tail must re-check epoch after awaits and before side effects');
    assert.match(clearBody, /if \(sessionEpoch === clearEpoch\) sessionClearing = false;/);
    assert.match(clearBody, /tryFlushPendingSetting\('secondary_bot_token', 1, \[\]\)/);
    assert.match(clearBody, /無法從遠端清除副帳號憑證/);
    assert.match(clearBody, /void tryFlushPendingSetting\('secondary_bot_storage', 1, \[\]\)/);

    // withSecondaryBotAuthRetry：過期請求（epoch/client 已變）不得 clear/init/重試新 session。
    const retryStart = source.indexOf('async function withSecondaryBotAuthRetry');
    const retryEnd = source.indexOf('async function sendViaSecondaryBot', retryStart);
    assert.ok(retryStart !== -1 && retryEnd !== -1);
    const retryBody = source.slice(retryStart, retryEnd);
    assert.match(retryBody, /const opEpoch = sessionEpoch;/);
    assert.match(retryBody, /const opClient = activeClient;/);
    assert.match(retryBody, /const isStale = \(\) => sessionEpoch !== opEpoch \|\| client !== opClient;/);
    assert.match(retryBody, /if \(isCredentialRevokedError\(retryErr\)\)/);
    assert.match(retryBody, /if \(isStale\(\)\) throw retryErr;/);
    assert.match(retryBody, /clearSecondaryBotSession\(\{ error: retryErr\?\.message \|\| String\(retryErr\) \}\);/);
    assert.match(retryBody, /if \(sessionEpoch !== opEpoch\) throw err;/);
  });
});
