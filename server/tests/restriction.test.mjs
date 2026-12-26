import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const testDir = path.dirname(fileURLToPath(import.meta.url));
const CONFIG_PATH = path.join(testDir, '..', 'config.js');
const BOT_PATH = path.join(testDir, '..', 'secondaryBot.js');

const ENV_KEYS = [
  'SECONDARY_BOT_SETTINGS_PATH',
  'SECONDARY_BOT_DB_PATH',
  'BRIDGE_REMOTE_SETTINGS_URL',
  'BRIDGE_REMOTE_SETTINGS_TOKEN',
];
const originalEnv = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));
const originalFetch = globalThis.fetch;

const TOKEN_PAYLOAD = JSON.stringify({
  accessToken: 'dummy',
  device: 'DESKTOPMAC',
  deviceProfileId: 'macbook_pro_m3',
  refreshToken: 'dummy-refresh',
});

let tmpDir;
let config;
let bot;
let fetchStubCalls = 0;

describe('secondaryBot LINE restriction and definitive logout handling', () => {
  before(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'morrow-secondary-restriction-'));
    process.env.SECONDARY_BOT_SETTINGS_PATH = path.join(tmpDir, 'settings.json');
    process.env.SECONDARY_BOT_DB_PATH = path.join(tmpDir, 'database.sqlite');
    // Keep this suite strictly local: never touch remote settings or LINE APIs.
    delete process.env.BRIDGE_REMOTE_SETTINGS_URL;
    delete process.env.BRIDGE_REMOTE_SETTINGS_TOKEN;
    globalThis.fetch = async () => {
      fetchStubCalls += 1;
      throw new Error('unexpected network call in secondary restriction test');
    };
    config = require(CONFIG_PATH);
    bot = require(BOT_PATH);
  });

  after(() => {
    try {
      bot?.stopKeepAliveTimer?.();
    } catch {}
    globalThis.fetch = originalFetch;
    for (const key of ENV_KEYS) {
      if (originalEnv[key] === undefined) delete process.env[key];
      else process.env[key] = originalEnv[key];
    }
    if (tmpDir) fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('exports the restriction classifiers and the 24h cooldown constant', () => {
    assert.equal(typeof bot.isLineRestrictionError, 'function');
    assert.equal(typeof bot.getLineRestrictionCode, 'function');
    assert.equal(typeof bot.isDefinitiveLoggedOutError, 'function');
    assert.equal(typeof bot.isCredentialRevokedError, 'function');
    assert.equal(bot.RESTRICTION_QR_COOLDOWN_MS, 24 * 60 * 60 * 1000);
  });

  it('classifies ABUSE_BLOCK / BANNED / EXCESSIVE_ACCESS separately from token logouts', () => {
    const realRestriction = new Error('Request internal failed, getAllChatMids(/S4) -> {"code":"EXCESSIVE_ACCESS"}');
    assert.equal(bot.isLineRestrictionError(realRestriction), true);
    assert.equal(bot.getLineRestrictionCode(realRestriction), 'EXCESSIVE_ACCESS');

    assert.equal(bot.isLineRestrictionError({ code: 'ABUSE_BLOCK' }), true);
    assert.equal(bot.getLineRestrictionCode({ code: 'ABUSE_BLOCK' }), 'ABUSE_BLOCK');
    assert.equal(bot.isLineRestrictionError({ message: 'x', data: { code: 'BANNED' } }), true);
    assert.equal(bot.getLineRestrictionCode({ message: 'x', data: { code: 'BANNED' } }), 'BANNED');

    // Restriction codes must not be treated as credential-revoked or definitive logout errors.
    assert.equal(bot.isCredentialRevokedError(realRestriction), false);
    assert.equal(bot.isDefinitiveLoggedOutError(realRestriction), false);

    for (const nonRestriction of [
      new Error('NOT_AUTHORIZED_DEVICE'),
      'V3_TOKEN_CLIENT_LOGGED_OUT',
      'MUST_REFRESH_V3_TOKEN',
      'E2EE_GROUP_TOO_MANY_MEMBERS',
      'network error ECONNRESET',
      'token expired',
      '401',
      { code: 'UNBANNED' },
      '',
      null,
      undefined,
    ]) {
      assert.equal(bot.isLineRestrictionError(nonRestriction), false);
      assert.equal(bot.getLineRestrictionCode(nonRestriction), '');
    }
  });

  it('detects explicit V3_TOKEN_CLIENT_LOGGED_OUT as definitive logout, but not bare NOT_AUTHORIZED_DEVICE', () => {
    const forcedLogout = 'Request internal failed, getAllChatMids(/S4) -> {"code":"NOT_AUTHORIZED_DEVICE","reason":"V3_TOKEN_CLIENT_LOGGED_OUT"}';
    assert.equal(bot.isDefinitiveLoggedOutError(forcedLogout), true);
    assert.equal(bot.isCredentialRevokedError(forcedLogout), true);

    assert.equal(bot.isDefinitiveLoggedOutError(new Error('NOT_AUTHORIZED_DEVICE')), false);
    assert.equal(bot.isCredentialRevokedError(new Error('NOT_AUTHORIZED_DEVICE')), true);
    assert.equal(bot.isDefinitiveLoggedOutError({ code: 'MUST_REFRESH_V3_TOKEN' }), false);
    assert.equal(bot.isDefinitiveLoggedOutError(null), false);
  });

  it('clearSecondaryBotSession clears stored credentials and surfaces the pinned restriction message without network', async () => {
    await config.setSetting('secondary_bot_token', TOKEN_PAYLOAD);
    await bot.clearSecondaryBotSession({ error: 'LINE 限制了此副帳號（BANNED），已停止自動操作並清除登入狀態，請稍後再重新掃碼。' });

    assert.equal(await config.getSetting('secondary_bot_token'), '');
    const status = await bot.getSecondaryBotQrStatus();
    assert.equal(status.status, 'idle');
    assert.match(status.error, /LINE 限制了此副帳號（BANNED）/);
    assert.equal(fetchStubCalls, 0);
  });

  it('QR restriction failure paths clear stored credentials and report the pinned error with cooldown (source-level)', () => {
    const source = fs.readFileSync(BOT_PATH, 'utf8');
    const qrStart = source.indexOf('async function startSecondaryBotQrLoginInner');
    const qrEnd = source.indexOf('async function getSecondaryBotQrStatus', qrStart);
    assert.ok(qrStart !== -1 && qrEnd !== -1);
    const qrBody = source.slice(qrStart, qrEnd);

    // Both async and sync QR failure paths start the 24h cooldown, unconditionally clear stored
    // credentials (even when there is no in-memory client to restore from), and report the pinned
    // status:'error' message (the admin QR sheet renders errors for status === 'error').
    const cooldownCalls = qrBody.match(/void setQrRestrictionUntil\(Date\.now\(\) \+ RESTRICTION_QR_COOLDOWN_MS\);/g) || [];
    assert.equal(cooldownCalls.length, 2);
    assert.match(qrBody, /LINE 限制了此副帳號（\$\{getLineRestrictionCode\(err\) \|\| 'RESTRICTED'\}），已暫停掃碼，請稍後再試。/);
    const clearCalls = qrBody.match(/await clearSecondaryBotSession\(\{ error: lineRestrictionMsg \}\);/g) || [];
    assert.equal(clearCalls.length, 2, 'both QR failure paths must clear stored credentials even without an in-memory client');
    assert.doesNotMatch(qrBody, /if \(qrClient\)/, 'restriction handling must not depend on an in-memory client');
    assert.equal((qrBody.match(/if \(qrFlowSeq === loginFlow && sessionEpoch === qrEpoch \+ 1\)/g) || []).length, 2);
    assert.equal((qrBody.match(/status: 'error'/g) || []).length >= 2, true);
    const firstCooldownIdx = qrBody.search(/void setQrRestrictionUntil\(Date\.now\(\) \+ RESTRICTION_QR_COOLDOWN_MS\);/);
    const firstClearIdx = qrBody.indexOf('await clearSecondaryBotSession({ error: lineRestrictionMsg });');
    assert.ok(firstCooldownIdx !== -1 && firstCooldownIdx < firstClearIdx, '24h cooldown must be applied before clearing');
  });

  // 注意：以下測試會把 in-memory 限制冷卻留在啟用狀態（模擬重啟後 D1 仍有冷卻），
  // 後續若新增需要動態呼叫 init/ensure 的測試，請放在此測試之前或先層層重設冷卻。
  it('persisted restriction cooldown gates automatic token restore and env/ensure fallback without calling LINE', async () => {
    await config.setSetting('secondary_bot_token', TOKEN_PAYLOAD);
    const until = Date.now() + 60 * 60 * 1000;
    await config.setSetting('secondary_bot_qr_restricted_until', String(until));

    await bot.initSecondaryBot();
    const status = await bot.getSecondaryBotQrStatus();
    assert.equal(status.status, 'error');
    assert.match(status.error, /LINE 暫時限制了副帳號登入（常見於短時間多次掃碼或多次嘗試），已暫停自動操作，請靜候 \d+ 分鐘後再重新掃碼。/);
    assert.equal(status.user, null);
    assert.equal(fetchStubCalls, 0, 'restore must not call LINE during persisted restriction cooldown');
    assert.equal(await config.getSetting('secondary_bot_token'), TOKEN_PAYLOAD, 'cooldown gate must not silently discard the stored token');

    await assert.rejects(
      () => bot.ensureSecondaryBotClient(),
      (err) => {
        assert.match(err.message, /LINE 暫時限制了副帳號登入/);
        return true;
      }
    );

    // 真正走 env token fallback：先清除已保存 token 並重設 initCooldownUntil（clear 會同步歸零），
    // 讓下一次 init 只因 process.env.SECONDARY_BOT_TOKEN 進入還原流程，再被持久化冷卻擋下。
    await bot.clearSecondaryBotSession({ error: null });
    assert.equal((await bot.getSecondaryBotQrStatus()).status, 'idle');
    const previousEnvToken = process.env.SECONDARY_BOT_TOKEN;
    process.env.SECONDARY_BOT_TOKEN = TOKEN_PAYLOAD;
    try {
      await bot.initSecondaryBot();
      const envStatus = await bot.getSecondaryBotQrStatus();
      assert.equal(envStatus.status, 'error');
      assert.match(envStatus.error, /LINE 暫時限制了副帳號登入（常見於短時間多次掃碼或多次嘗試），已暫停自動操作，請靜候 \d+ 分鐘後再重新掃碼。/);
      assert.equal(fetchStubCalls, 0, 'env token fallback must not call LINE during cooldown');
    } finally {
      if (previousEnvToken === undefined) delete process.env.SECONDARY_BOT_TOKEN;
      else process.env.SECONDARY_BOT_TOKEN = previousEnvToken;
    }
  });

  it('stops automatic traffic on LINE restriction codes across auth retry, keepalive, restore, send and unsend', () => {
    const source = fs.readFileSync(BOT_PATH, 'utf8');
    const slice = (startMarker, endMarker) => {
      const start = source.indexOf(startMarker);
      const end = source.indexOf(endMarker, start);
      assert.ok(start !== -1 && end !== -1, `could not slice ${startMarker}`);
      return source.slice(start, end);
    };

    // withSecondaryBotAuthRetry: restriction stops before any refresh; definitive logout skips forced refresh.
    const retryBody = slice('async function withSecondaryBotAuthRetry', 'async function sendViaSecondaryBot');
    assert.match(retryBody, /if \(isLineRestrictionError\(err\)\) \{[\s\S]*?handleSecondaryBotSessionFailure\(err, \{ opEpoch, opClient \}\)[\s\S]*?LINE 限制了此副帳號（\$\{getLineRestrictionCode\(err\) \|\| 'RESTRICTED'\}），已停止自動操作並清除登入狀態，請稍後再重新掃碼。/);
    assert.match(retryBody, /if \(isDefinitiveLoggedOutError\(err\)\) \{[\s\S]*?handleSecondaryBotSessionFailure\(err, \{ opEpoch, opClient \}\)[\s\S]*?throw new Error\('副帳號登入狀態已失效，請於管理後台重新掃碼登入。'\);/);
    const definitiveIdx = retryBody.indexOf('if (isDefinitiveLoggedOutError(err)) {');
    const forcedRefreshIdx = retryBody.indexOf('refreshSecondaryBotTokenIfNeeded(activeClient, { force: true })');
    assert.ok(definitiveIdx !== -1 && forcedRefreshIdx !== -1 && definitiveIdx < forcedRefreshIdx);

    // Keepalive: revoked / restriction never force-reconnect in a loop.
    const keepAliveBody = slice('function startKeepAliveTimer()', 'function stopKeepAliveTimer()');
    assert.match(keepAliveBody, /if \(isLineRestrictionError\(err\)\) \{[\s\S]*?handleSecondaryBotSessionFailure/);
    assert.match(keepAliveBody, /if \(isCredentialRevokedError\(err\)\) \{[\s\S]*?handleSecondaryBotSessionFailure/);
    const keepAliveRevokedIdx = keepAliveBody.indexOf('if (isCredentialRevokedError(err)) {');
    const keepAliveReconnectIdx = keepAliveBody.indexOf('initSecondaryBot({ forceReconnect: true })');
    assert.ok(keepAliveRevokedIdx !== -1 && keepAliveReconnectIdx !== -1 && keepAliveRevokedIdx < keepAliveReconnectIdx);

    // Restore: restriction clears token + starts 24h QR cooldown.
    const initBody = slice('async function initSecondaryBot', 'async function checkSecondaryBotStatus');
    assert.match(initBody, /if \(lineRestricted\) \{[\s\S]*?void setQrRestrictionUntil\(Date\.now\(\) \+ RESTRICTION_QR_COOLDOWN_MS\);[\s\S]*?await clearSecondaryBotSession\(\{ error: `LINE 限制了此副帳號（\$\{getLineRestrictionCode\(err\) \|\| 'RESTRICTED'\}），已停止自動操作並清除登入狀態，請稍後再重新掃碼。` \}\);/);

    // Send / unsend: direct-call auth failures clear the session instead of continuing.
    const sendBody = slice('async function sendViaSecondaryBot', 'async function resolveSecondaryBotTarget');
    assert.match(sendBody, /const opEpoch = sessionEpoch;\s*const opClient = client;/);
    assert.match(sendBody, /const throwIfAuthFailure = async \(error\) => \{[\s\S]*?handleSecondaryBotSessionFailure\(error, \{ opEpoch, opClient \}\)[\s\S]*?throw new Error\(`LINE 限制了此副帳號（\$\{getLineRestrictionCode\(error\) \|\| 'RESTRICTED'\}），已停止自動操作並清除登入狀態，請稍後再重新掃碼。`\);[\s\S]*?throw new Error\('副帳號登入狀態已失效，請於管理後台重新掃碼登入。'\);/);
    const sendCatch = sendBody.slice(sendBody.indexOf('sent = await client.base.talk.sendMessage'));
    assert.match(sendCatch, /riskLearner\.analyzeError\(err[\s\S]*?rateLimiter\.onFailure\(err\);[\s\S]*?await throwIfAuthFailure\(err\);/);

    const unsendBody = slice('async function unsendSecondaryBotMessage', 'async function ensureSecondaryBotClient');
    assert.match(unsendBody, /handleSecondaryBotSessionFailure\(err, \{ opEpoch, opClient \}\);\s*return false;/);
  });
});
