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
    bot = require('../server/secondaryBot.js');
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
  });

  it('wires the hardened options into both QR and saved-token client creation', () => {
    const source = fs.readFileSync(
      path.join(testDir, '..', 'server', 'secondaryBot.js'),
      'utf8'
    );
    assert.match(source, /new BaseClient\(buildLineClientOptions\(deviceProfile, customFetch\)\)/);
    assert.match(
      source,
      /loginWithAuthToken\(savedToken\.trim\(\), buildLineClientOptions\(deviceProfile, customFetch\)\)/
    );
  });

  it('linejs BaseClient stops encrypting talk requests once legy.encrypted=false', async () => {
    const rel = ['@evex-dev', 'linejs', 'dist', 'base', 'mod.mjs'];
    const baseEntry = [
      path.join(testDir, '..', 'server', 'node_modules', ...rel),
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
});
