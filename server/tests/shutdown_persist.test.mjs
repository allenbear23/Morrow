import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const ENV_KEYS = ['SECONDARY_BOT_SETTINGS_PATH', 'SECONDARY_BOT_DB_PATH'];
const originalEnv = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));
const originalFetch = globalThis.fetch;

let tmpDir;
let bot;
let config;

describe('secondaryBot shutdown credential persistence', () => {
  before(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'morrow-shutdown-persist-'));
    process.env.SECONDARY_BOT_SETTINGS_PATH = path.join(tmpDir, 'settings.json');
    process.env.SECONDARY_BOT_DB_PATH = path.join(tmpDir, 'database.sqlite');
    // Fully offline: never touch the production bridge-settings API.
    delete process.env.BRIDGE_REMOTE_SETTINGS_URL;
    delete process.env.BRIDGE_REMOTE_SETTINGS_TOKEN;
    globalThis.fetch = async () => {
      throw new Error('unexpected network call in shutdown persist test');
    };
    bot = require('../secondaryBot.js');
    config = require('../config.js');
  });

  after(() => {
    try {
      bot?.stopKeepAliveTimer?.();
    } catch {
      /* ignore */
    }
    globalThis.fetch = originalFetch;
    for (const key of ENV_KEYS) {
      const value = originalEnv[key];
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    if (tmpDir) fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('persists a token rotated by an in-flight operation instead of dropping it on shutdown', async () => {
    const oldBlob = JSON.stringify({
      accessToken: 'old-access',
      refreshToken: 'old-refresh',
      device: 'ANDROIDSECONDARY',
      deviceProfileId: 'android_secondary',
    });
    await config.setSetting('secondary_bot_token', oldBlob);
    // Keep the same values in the client credential storage (the snapshot that
    // persistSecondaryBotCredentials merges over the access token).
    await bot.dbStorage.set('refreshToken', 'old-refresh');
    await bot.dbStorage.set('cert', 'old-cert');

    // Hold the credential persistence task mid-write (after the token event,
    // before the D1 write) to model a LINE token refresh that completes exactly
    // while SIGTERM starts shutdown.
    let releaseGetAll;
    let markEntered;
    const gate = new Promise((resolve) => {
      releaseGetAll = resolve;
    });
    const entered = new Promise((resolve) => {
      markEntered = resolve;
    });
    const originalGetAll = bot.dbStorage.getAll.bind(bot.dbStorage);
    bot.dbStorage.getAll = async () => {
      markEntered();
      await gate;
      return originalGetAll();
    };

    const base = new EventEmitter();
    base.authToken = 'old-access';
    const handle = bot.attachClientPersistence(base);
    try {
      base.emit('update:authtoken', 'new-access');
      await entered;

      const shutdownPromise = bot.shutdownSecondaryBot();
      // The shutdown drain must wait for this persistence rather than bump the
      // session epoch first and make isClientAuthCurrent() discard it.
      releaseGetAll();
      await shutdownPromise;
      await handle.flush().catch(() => {});

      const stored = JSON.parse(await config.getSetting('secondary_bot_token'));
      assert.equal(stored.accessToken, 'new-access');
      assert.equal(stored.refreshToken, 'old-refresh');
      assert.equal(stored.device, 'ANDROIDSECONDARY');
    } finally {
      bot.dbStorage.getAll = originalGetAll;
      handle.detach();
      releaseGetAll();
    }
  });
});
