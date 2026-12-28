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
  'SECONDARY_BOT_TOKEN',
];
const originalEnv = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));
const originalFetch = globalThis.fetch;

let tmpDir;
let config;
let bot;
let fetchStubCalls = 0;

describe('secondaryBot fixed device slot (ANDROIDSECONDARY)', () => {
  before(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'morrow-secondary-device-slot-'));
    process.env.SECONDARY_BOT_SETTINGS_PATH = path.join(tmpDir, 'settings.json');
    process.env.SECONDARY_BOT_DB_PATH = path.join(tmpDir, 'database.sqlite');
    // Keep this suite strictly local: never touch remote settings or LINE APIs.
    delete process.env.BRIDGE_REMOTE_SETTINGS_URL;
    delete process.env.BRIDGE_REMOTE_SETTINGS_TOKEN;
    delete process.env.SECONDARY_BOT_TOKEN;
    globalThis.fetch = async () => {
      fetchStubCalls += 1;
      throw new Error('unexpected network call in secondary device slot test');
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

  it('pins getCurrentDeviceProfile to ANDROIDSECONDARY / android_secondary', () => {
    const profile = bot.getCurrentDeviceProfile();
    assert.equal(profile.id, 'android_secondary');
    assert.equal(profile.device, 'ANDROIDSECONDARY');
    assert.equal(profile.modelName, 'SM-X906B');
    assert.equal(profile.systemName, 'Android OS');
    assert.equal(profile.systemVersion, '16');
    assert.equal(profile.appVersion, '26.6.2');
    assert.equal(profile.userAgent, 'Line/26.6.2');
    assert.equal(profile.lineApplication, 'ANDROIDSECONDARY\t26.6.2\tAndroid OS\t16');
    assert.equal(bot.selectNextDeviceProfile, undefined);
    assert.equal(bot.DEVICE_POOL, undefined);
  });

  it('never changes the pinned profile after repeated device failures (revoked / restriction / 403 / 429)', () => {
    const profile = bot.getCurrentDeviceProfile();
    const beforeFails = profile.consecutiveFails;
    const beforeBan = profile.banScore;
    const originalWarn = console.warn;
    console.warn = () => {};
    try {
      const failures = [
        new Error('NOT_AUTHORIZED_DEVICE'),
        new Error('Request failed: {"code":"NOT_AUTHORIZED_DEVICE","reason":"V3_TOKEN_CLIENT_LOGGED_OUT"}'),
        new Error('Request internal failed: {"code":"ABUSE_BLOCK"}'),
        new Error('Request internal failed: {"code":"BANNED"}'),
        new Error('Request internal failed: {"code":"EXCESSIVE_ACCESS"}'),
        new Error('HTTP 403 Forbidden'),
        new Error('HTTP 429 Too Many Requests'),
      ];
      for (let round = 0; round < 6; round += 1) {
        for (const err of failures) bot.rateLimiter.onFailure(err);
        assert.equal(bot.getCurrentDeviceProfile(), profile);
        assert.equal(bot.getCurrentDeviceProfile().id, 'android_secondary');
        assert.equal(bot.getCurrentDeviceProfile().device, 'ANDROIDSECONDARY');
      }
      assert.ok(profile.consecutiveFails > beforeFails, 'failures should still be counted');
      assert.ok(profile.banScore > beforeBan, 'banScore should still be updated');
    } finally {
      console.warn = originalWarn;
      profile.consecutiveFails = beforeFails;
      profile.banScore = beforeBan;
    }
  });

  it('clears a legacy DESKTOPMAC token without network and asks the admin to re-scan', async () => {
    await config.setSetting('secondary_bot_token', JSON.stringify({
      accessToken: 'x',
      device: 'DESKTOPMAC',
      deviceProfileId: 'macbook_pro_m3',
      refreshToken: 'legacy-refresh',
    }));
    const callsBefore = fetchStubCalls;

    await bot.initSecondaryBot();

    assert.equal(fetchStubCalls, callsBefore, 'legacy token restore must make zero LINE/network calls');
    assert.equal(await config.getSetting('secondary_bot_token'), '');
    const status = await bot.getSecondaryBotQrStatus();
    assert.equal(status.status, 'idle');
    assert.match(status.error, /ANDROIDSECONDARY/);
    assert.match(status.error, /重新掃碼/);
  });

  it('treats plain-string and device-less tokens as legacy and clears them without network', async () => {
    for (const legacyToken of [
      'legacy-plain-token',
      JSON.stringify({ accessToken: 'legacy-json-token', refreshToken: 'legacy-refresh' }),
    ]) {
      await config.setSetting('secondary_bot_token', legacyToken);
      const callsBefore = fetchStubCalls;

      await bot.initSecondaryBot();

      assert.equal(fetchStubCalls, callsBefore, 'legacy token without device must not call LINE');
      assert.equal(await config.getSetting('secondary_bot_token'), '');
      const status = await bot.getSecondaryBotQrStatus();
      assert.equal(status.status, 'idle');
      assert.match(status.error, /ANDROIDSECONDARY/);
    }
  });

  it('persistSecondaryBotCredentials always writes ANDROIDSECONDARY / android_secondary', async () => {
    const fakeClient = {
      base: { authToken: 'a', device: 'ANDROIDSECONDARY' },
      authToken: 'a',
    };
    await bot.persistSecondaryBotCredentials(fakeClient);
    const stored = JSON.parse(await config.getSetting('secondary_bot_token'));
    assert.equal(stored.accessToken, 'a');
    assert.equal(stored.device, 'ANDROIDSECONDARY');
    assert.equal(stored.deviceProfileId, 'android_secondary');

    // Even if a client claims another device, persistence must stay pinned to ANDROIDSECONDARY.
    const claimingClient = {
      base: { authToken: 'b', device: 'DESKTOPMAC' },
      authToken: 'b',
    };
    await bot.persistSecondaryBotCredentials(claimingClient);
    const storedAfterClaim = JSON.parse(await config.getSetting('secondary_bot_token'));
    assert.equal(storedAfterClaim.accessToken, 'b');
    assert.equal(storedAfterClaim.device, 'ANDROIDSECONDARY');
    assert.equal(storedAfterClaim.deviceProfileId, 'android_secondary');
  });
});
