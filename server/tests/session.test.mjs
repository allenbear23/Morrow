import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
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

describe('secondaryBot QR restriction cooldown and session reset', () => {
  before(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'morrow-secondary-session-'));
    process.env.SECONDARY_BOT_SETTINGS_PATH = path.join(tmpDir, 'settings.json');
    process.env.SECONDARY_BOT_DB_PATH = path.join(tmpDir, 'database.sqlite');
    // Keep this suite strictly local: never touch remote settings or LINE APIs.
    delete process.env.BRIDGE_REMOTE_SETTINGS_URL;
    delete process.env.BRIDGE_REMOTE_SETTINGS_TOKEN;
    globalThis.fetch = async () => {
      fetchStubCalls += 1;
      throw new Error('unexpected network call in secondary session test');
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

  it('blocks both forced and non-forced QR login during the persisted cooldown without calling LINE', async () => {
    await config.setSetting('secondary_bot_token', TOKEN_PAYLOAD);
    const until = Date.now() + 15 * 60 * 1000;
    await config.setSetting('secondary_bot_qr_restricted_until', String(until));

    const normal = await bot.startSecondaryBotQrLogin(false);
    const forced = await bot.startSecondaryBotQrLogin(true);

    assert.equal(normal.status, 'error');
    assert.match(normal.error, /請靜候 \d+ 分鐘/);
    assert.equal(forced.status, 'error');
    assert.equal(forced.error, normal.error);

    const status = await bot.getSecondaryBotQrStatus();
    assert.equal(status.status, 'error');
    assert.equal(status.error, normal.error);
    assert.equal(status.user, null);
    assert.equal(fetchStubCalls, 0, 'cooldown branch must not call LINE or any network');
  });

  it('clears the stored token and reports the supplied error from clearSecondaryBotSession', async () => {
    await config.setSetting('secondary_bot_token', TOKEN_PAYLOAD);

    await bot.clearSecondaryBotSession({ error: 'x' });

    assert.equal(await config.getSetting('secondary_bot_token'), '');
    const status = await bot.getSecondaryBotQrStatus();
    assert.equal(status.status, 'idle');
    assert.equal(status.error, 'x');

    await assert.doesNotReject(() => bot.clearSecondaryBotSession());
    const cleared = await bot.getSecondaryBotQrStatus();
    assert.equal(cleared.status, 'idle');
    assert.equal(cleared.error, null);
    assert.equal(await config.getSetting('secondary_bot_token'), '');
    assert.equal(fetchStubCalls, 0);
  });

  it('reports a pinned friendly restriction message from getSecondaryBotQrStatus after clear', async () => {
    await config.setSetting('secondary_bot_token', TOKEN_PAYLOAD);
    const restrictionMessage = `LINE 限制了此副帳號（${bot.getLineRestrictionCode({ code: 'ABUSE_BLOCK' })}），已停止自動操作並清除登入狀態，請稍後再重新掃碼。`;

    await bot.clearSecondaryBotSession({ error: restrictionMessage });

    assert.equal(await config.getSetting('secondary_bot_token'), '');
    const status = await bot.getSecondaryBotQrStatus();
    assert.equal(status.status, 'idle');
    assert.equal(status.error, restrictionMessage);
    assert.match(status.error, /LINE 限制了此副帳號（ABUSE_BLOCK）/);
    assert.equal(fetchStubCalls, 0, 'clearing the session must not make network calls');
  });

  it('logoutSecondaryBot succeeds and resets the token and QR status', async () => {
    await bot.clearSecondaryBotSession({ error: 'staged-error' });
    await config.setSetting('secondary_bot_token', TOKEN_PAYLOAD);
    assert.equal(await config.getSetting('secondary_bot_token'), TOKEN_PAYLOAD);
    assert.equal((await bot.getSecondaryBotQrStatus()).error, 'staged-error');

    const result = await bot.logoutSecondaryBot();
    assert.deepEqual(result, { success: true });

    assert.equal(await config.getSetting('secondary_bot_token'), '');
    const status = await bot.getSecondaryBotQrStatus();
    assert.equal(status.status, 'idle');
    assert.equal(status.error, null);
    assert.equal(fetchStubCalls, 0);
  });
});

function runQrCooldownChild(value) {
  const childDir = fs.mkdtempSync(path.join(os.tmpdir(), 'morrow-secondary-cooldown-'));
  try {
    const env = { ...process.env };
    env.SECONDARY_BOT_SETTINGS_PATH = path.join(childDir, 'settings.json');
    env.SECONDARY_BOT_DB_PATH = path.join(childDir, 'database.sqlite');
    delete env.BRIDGE_REMOTE_SETTINGS_URL;
    delete env.BRIDGE_REMOTE_SETTINGS_TOKEN;

    const script = `
const fs = require('node:fs');
const config = require(${JSON.stringify(CONFIG_PATH)});
let fetchCalls = 0;
globalThis.fetch = async () => {
  fetchCalls += 1;
  throw new Error('blocked network in test');
};
console.warn = () => {};
console.error = () => {};
console.log = () => {};
const bot = require(${JSON.stringify(BOT_PATH)});
(async () => {
  let outcome = null;
  let thrown = null;
  try {
    await config.setSetting('secondary_bot_qr_restricted_until', ${JSON.stringify(String(value))});
    const result = await bot.startSecondaryBotQrLogin(false);
    outcome = { status: result && result.status, error: result && result.error };
  } catch (err) {
    thrown = err && err.message ? err.message : String(err);
  }
  const serialized = JSON.stringify({ outcome, thrown });
  fs.writeSync(
    1,
    'RESULT:' + JSON.stringify({
      status: outcome ? outcome.status : null,
      error: outcome ? outcome.error : null,
      thrown,
      fetchCalls,
      hasCooldownMessage: serialized.includes('請靜候'),
    }) + '\\n'
  );
  process.exit(0);
})();
`;
    const output = execFileSync(process.execPath, ['-e', script], {
      cwd: path.join(testDir, '..', '..'),
      env,
      encoding: 'utf8',
      // Loading LINE.js in a fresh child can take several seconds on a busy CI runner.
      timeout: 60000,
    });
    const match = /^RESULT:(.+)$/m.exec(output);
    assert.ok(match, `expected a RESULT line from the child process, got: ${output}`);
    return JSON.parse(match[1]);
  } finally {
    fs.rmSync(childDir, { recursive: true, force: true });
  }
}

describe('secondaryBot QR restriction invalid or expired cooldown values', () => {
  for (const value of ['', 'abc', '-5']) {
    it(`does not enter the cooldown branch for invalid timestamp ${JSON.stringify(value)}`, () => {
      const result = runQrCooldownChild(value);
      assert.equal(
        result.hasCooldownMessage,
        false,
        `unexpected cooldown message for ${JSON.stringify(value)}: ${JSON.stringify(result)}`
      );
      assert.equal(String(result.error ?? '').includes('請靜候'), false);
      assert.equal(String(result.thrown ?? '').includes('請靜候'), false);
    });
  }

  it('does not enter the cooldown branch for an expired timestamp', () => {
    const result = runQrCooldownChild(String(Date.now() - 1000));
    assert.equal(result.hasCooldownMessage, false, `unexpected cooldown message: ${JSON.stringify(result)}`);
    assert.equal(String(result.error ?? '').includes('請靜候'), false);
    assert.equal(String(result.thrown ?? '').includes('請靜候'), false);
  });
});
