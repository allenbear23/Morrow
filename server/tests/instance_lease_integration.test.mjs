import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const testDir = path.dirname(fileURLToPath(import.meta.url));
const CONFIG_PATH = path.join(testDir, '..', 'config.js');
const LEASE_PATH = path.join(testDir, '..', 'instanceLease.js');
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
let lease;
let bot;
let fetchCalls = 0;
let originalLog;

const VALID_TOKEN = JSON.stringify({
  accessToken: 'access-token',
  refreshToken: 'refresh-token',
  cert: 'cert',
  device: 'ANDROIDSECONDARY',
  deviceProfileId: 'android_secondary',
  expire: Date.now() + 60 * 60 * 1000,
});

async function plantOtherOwner() {
  await config.setSetting(
    lease.LEASE_KEY,
    JSON.stringify({ owner: 'other-instance', expiresAt: Date.now() + 60_000 })
  );
}

async function resetLease() {
  bot.stopInstanceLeaseRenewal();
  await bot.releaseInstanceLease().catch(() => {});
  await config.setSetting(lease.LEASE_KEY, '');
}

describe('secondaryBot cross-instance lease integration', () => {
  before(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'morrow-instance-lease-integration-'));
    process.env.SECONDARY_BOT_SETTINGS_PATH = path.join(tmpDir, 'settings.json');
    process.env.SECONDARY_BOT_DB_PATH = path.join(tmpDir, 'database.sqlite');
    delete process.env.BRIDGE_REMOTE_SETTINGS_URL;
    delete process.env.BRIDGE_REMOTE_SETTINGS_TOKEN;
    delete process.env.SECONDARY_BOT_TOKEN;
    globalThis.fetch = async () => {
      fetchCalls += 1;
      throw new Error('unexpected network call in instance lease integration test');
    };
    originalLog = console.log;
    console.log = () => {};
    config = require(CONFIG_PATH);
    lease = require(LEASE_PATH);
    bot = require(BOT_PATH);
  });

  beforeEach(async () => {
    fetchCalls = 0;
    await resetLease();
    await config.setSetting('secondary_bot_qr_restricted_until', '0');
  });

  after(async () => {
    try {
      bot?.stopKeepAliveTimer?.();
    } catch {}
    try {
      bot?.stopInstanceLeaseRenewal?.();
    } catch {}
    try {
      await bot?.releaseInstanceLease?.();
    } catch {}
    console.log = originalLog;
    globalThis.fetch = originalFetch;
    for (const key of ENV_KEYS) {
      if (originalEnv[key] === undefined) delete process.env[key];
      else process.env[key] = originalEnv[key];
    }
    if (tmpDir) fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('exposes the lease lifecycle on the bot module', () => {
    assert.equal(typeof bot.acquireInstanceLease, 'function');
    assert.equal(typeof bot.releaseInstanceLease, 'function');
    assert.equal(typeof bot.stopInstanceLeaseRenewal, 'function');
    assert.equal(typeof bot.isInstanceLeaseOwner, 'function');
  });

  it('acquires a free lease during init even when no token is stored', async () => {
    await config.setSetting('secondary_bot_token', '');
    await bot.initSecondaryBot();
    assert.equal(bot.isInstanceLeaseOwner(), true);
    assert.equal(fetchCalls, 0);
    const raw = await config.getSetting(lease.LEASE_KEY);
    const parsed = JSON.parse(raw);
    assert.equal(parsed.owner, lease.getInstanceId());
  });

  it('skips token restore when another instance owns the lease (zero LINE calls)', async () => {
    await config.setSetting('secondary_bot_token', VALID_TOKEN);
    await plantOtherOwner();

    await bot.initSecondaryBot();

    assert.equal(fetchCalls, 0);
    assert.equal(bot.isInstanceLeaseOwner(), false);
    assert.equal(await config.getSetting('secondary_bot_token'), VALID_TOKEN);
    assert.notEqual((await bot.getSecondaryBotQrStatus()).status, 'logged_in');
  });

  it('refuses to start QR login while another instance owns the lease', async () => {
    await config.setSetting('secondary_bot_token', '');
    await plantOtherOwner();

    const result = await bot.startSecondaryBotQrLogin(false);

    assert.equal(fetchCalls, 0);
    assert.equal(result.status, 'error');
    assert.match(result.error, /切換/);
    assert.equal(bot.isInstanceLeaseOwner(), false);
  });

  it('lease loss stops local automation without clearing D1 credentials', async () => {
    await config.setSetting('secondary_bot_token', VALID_TOKEN);

    await bot.handleInstanceLeaseLost();

    assert.equal(await config.getSetting('secondary_bot_token'), VALID_TOKEN);
    const status = await bot.getSecondaryBotQrStatus();
    assert.equal(status.status, 'idle');
    assert.match(status.error, /另一個橋接實例接手/);
  });
});
