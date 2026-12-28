import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const testDir = path.dirname(fileURLToPath(import.meta.url));
const BOT_PATH = path.join(testDir, '..', 'secondaryBot.js');

const ENV_KEYS = [
  'SECONDARY_BOT_SETTINGS_PATH',
  'SECONDARY_BOT_DB_PATH',
  'BRIDGE_REMOTE_SETTINGS_URL',
  'BRIDGE_REMOTE_SETTINGS_TOKEN',
];
const originalEnv = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));

let tmpDir;
let bot;
let config;
let source;

function snapshotDeviceProfile() {
  const profile = bot.getCurrentDeviceProfile();
  return {
    profile,
    banScore: profile.banScore,
    consecutiveFails: profile.consecutiveFails,
  };
}

function restoreDeviceProfile(snapshot) {
  snapshot.profile.banScore = snapshot.banScore;
  snapshot.profile.consecutiveFails = snapshot.consecutiveFails;
}

function withDeviceSnapshot(fn) {
  const snapshot = snapshotDeviceProfile();
  try {
    return fn();
  } finally {
    restoreDeviceProfile(snapshot);
  }
}

async function withCapturedTimeouts(fn) {
  const originalSetTimeout = globalThis.setTimeout;
  const delays = [];
  globalThis.setTimeout = (callback, delay, ...args) => {
    delays.push(Number(delay));
    // Resolve on a microtask so the test never depends on real timer scheduling.
    queueMicrotask(() => callback(...args));
    return 0;
  };
  try {
    const result = await fn();
    return { result, delays };
  } finally {
    globalThis.setTimeout = originalSetTimeout;
  }
}

describe('secondaryBot adaptive rate limiter and message variant gating', () => {
  before(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'morrow-secondary-rate-limit-'));
    process.env.SECONDARY_BOT_SETTINGS_PATH = path.join(tmpDir, 'settings.json');
    process.env.SECONDARY_BOT_DB_PATH = path.join(tmpDir, 'database.sqlite');
    // Keep this suite strictly local: never touch remote settings or LINE APIs.
    delete process.env.BRIDGE_REMOTE_SETTINGS_URL;
    delete process.env.BRIDGE_REMOTE_SETTINGS_TOKEN;
    config = require('../config.js');
    bot = require('../secondaryBot.js');
    source = fs.readFileSync(BOT_PATH, 'utf8');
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

  it('starts at 5000ms and keeps getStatus fields compatible', () => {
    assert.equal(bot.rateLimiter.currentIntervalMs, 5000);
    assert.deepEqual(bot.rateLimiter.getStatus(), {
      currentIntervalMs: 5000,
      minIntervalMs: 2000,
      maxIntervalMs: 120000,
      successStreak: 0,
      failureStreak: 0,
    });

    const fresh = new bot.AdaptiveRateLimiter();
    assert.equal(fresh.currentIntervalMs, 5000);
    assert.deepEqual(fresh.getStatus(), {
      currentIntervalMs: 5000,
      minIntervalMs: 2000,
      maxIntervalMs: 120000,
      successStreak: 0,
      failureStreak: 0,
    });
  });

  it('ignores persisted ratelimit state and never writes secondary_bot_ratelimit_state', async () => {
    assert.doesNotMatch(source, /secondary_bot_ratelimit_state/);

    const sentinel = JSON.stringify({ currentIntervalMs: 120000, successStreak: 4, failureStreak: 2 });
    await config.setSetting('secondary_bot_ratelimit_state', sentinel);

    const fresh = new bot.AdaptiveRateLimiter();
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(fresh.currentIntervalMs, 5000, 'persisted inflated interval must not be restored');
    assert.equal(fresh.successStreak, 0);
    assert.equal(fresh.failureStreak, 0);

    const snapshot = snapshotDeviceProfile();
    try {
      fresh.onFailure(new Error('HTTP 429 Too Many Requests'));
      await new Promise((resolve) => setTimeout(resolve, 20));
    } finally {
      restoreDeviceProfile(snapshot);
    }
    assert.equal(await config.getSetting('secondary_bot_ratelimit_state'), sentinel,
      'rate limiter must not persist its state');
  });

  it('does not change interval or punish the device for non rate-limit errors', () => {
    const snapshot = snapshotDeviceProfile();
    try {
      for (const message of [
        'Request internal failed, sendMessage(/S4) -> {"code":"ILLEGAL_ARGUMENT","reason":"invalid mention."}',
        'ILLEGAL_ARGUMENT',
        '副帳號尚未加入名稱為「Test1」的群組',
        'network timeout ECONNRESET',
      ]) {
        const limiter = new bot.AdaptiveRateLimiter();
        limiter.onFailure(new Error(message));
        assert.equal(limiter.currentIntervalMs, 5000, `interval must not change for: ${message}`);
        assert.equal(limiter.failureStreak, 0, `failureStreak must not change for: ${message}`);
        assert.equal(snapshot.profile.banScore, snapshot.banScore, `banScore must not change for: ${message}`);
        assert.equal(snapshot.profile.consecutiveFails, snapshot.consecutiveFails, `device must not be punished for: ${message}`);
      }
    } finally {
      restoreDeviceProfile(snapshot);
    }
  });

  it('does not treat 429 substrings in request ids or headers as rate limits', () => {
    withDeviceSnapshot(() => {
      const limiter = new bot.AdaptiveRateLimiter();
      const before = snapshotDeviceProfile();
      for (const message of [
        'Request internal failed: status=400 headers=[["x-line-request-id","01a429bd"],["content-length","429"]]',
        '{"code":"ILLEGAL_ARGUMENT","reason":"invalid mention.","requestId":"a429f"}',
      ]) {
        limiter.onFailure(new Error(message));
        assert.equal(limiter.currentIntervalMs, 5000, `429 in id/header must not back off: ${message}`);
        assert.equal(limiter.failureStreak, 0);
        assert.equal(before.profile.banScore, before.banScore);
      }
      limiter.onFailure(new Error('Request internal failed: status=429 headers=[] body='));
      assert.equal(limiter.currentIntervalMs, 10000, 'explicit status=429 must back off');

      const structured = new bot.AdaptiveRateLimiter();
      const err = new Error('Request failed');
      err.status = 429;
      structured.onFailure(err);
      assert.equal(structured.currentIntervalMs, 10000, 'structured err.status=429 must back off');
    });
  });

  it('records 403 / device-blocked failures for device rotation without changing interval', () => {
    withDeviceSnapshot(() => {
      const limiter = new bot.AdaptiveRateLimiter();
      const before = snapshotDeviceProfile();
      limiter.onFailure(new Error('HTTP 403 Forbidden'));
      assert.equal(limiter.currentIntervalMs, 5000, '403 must not change message pacing interval');
      assert.ok(before.profile.banScore > before.banScore, '403 should still count toward device rotation');
      assert.ok(before.profile.consecutiveFails > before.consecutiveFails);
    });
  });

  it('doubles the interval (capped at maxIntervalMs) only for rate-limit errors', () => {
    withDeviceSnapshot(() => {
      const limiter = new bot.AdaptiveRateLimiter();
      const before = snapshotDeviceProfile();
      limiter.onFailure(new Error('HTTP 429 Too Many Requests'));
      assert.equal(limiter.currentIntervalMs, 10000);
      assert.equal(limiter.failureStreak, 1);
      assert.ok(before.profile.consecutiveFails > before.consecutiveFails);
      assert.ok(before.profile.banScore > before.banScore);
    });

    withDeviceSnapshot(() => {
      const retryAfter = new bot.AdaptiveRateLimiter();
      retryAfter.onFailure(new Error('Retry-After: 30s'));
      assert.equal(retryAfter.currentIntervalMs, 10000);
    });

    withDeviceSnapshot(() => {
      const capped = new bot.AdaptiveRateLimiter();
      capped.currentIntervalMs = 80000;
      capped.onFailure(new Error('rate limit exceeded'));
      assert.equal(capped.currentIntervalMs, 120000);
    });

    withDeviceSnapshot(() => {
      const tooMany = new bot.AdaptiveRateLimiter();
      tooMany.onFailure(new Error('too many requests'));
      assert.equal(tooMany.currentIntervalMs, 10000);
    });
  });

  it('decays the interval toward minIntervalMs on every success and resets failureStreak', () => {
    const limiter = new bot.AdaptiveRateLimiter();
    limiter.failureStreak = 2;
    limiter.currentIntervalMs = 5000;

    limiter.onSuccess();
    assert.equal(limiter.currentIntervalMs, 3750);
    assert.equal(limiter.successStreak, 1);
    assert.equal(limiter.failureStreak, 0);

    limiter.onSuccess();
    assert.equal(limiter.currentIntervalMs, 2813);

    limiter.currentIntervalMs = 2200;
    limiter.onSuccess();
    assert.equal(limiter.currentIntervalMs, 2000);
    limiter.onSuccess();
    assert.equal(limiter.currentIntervalMs, 2000, 'never decays below minIntervalMs');
  });

  it('caps waitForSlot by maxWaitMs even when the interval is huge', async () => {
    assert.match(source, /async waitForSlot\(maxWaitMs = 5000\)/);

    const limiter = new bot.AdaptiveRateLimiter();
    limiter.currentIntervalMs = 25000;
    const beforeWait = Date.now();
    limiter.lastRequestTime = beforeWait;

    const { delays } = await withCapturedTimeouts(() => limiter.waitForSlot(40));
    assert.equal(delays.length, 1, `waitForSlot(40) should schedule exactly one wait, got: ${delays.join(', ')}`);
    assert.ok(
      delays[0] > 0 && delays[0] <= 40,
      `waitForSlot(40) must cap the requested wait at 40ms, requested ${delays[0]}ms`
    );
    assert.ok(limiter.lastRequestTime >= beforeWait, 'lastRequestTime must be updated after waiting');
  });

  it('does not wait when elapsed already covers the interval', async () => {
    const limiter = new bot.AdaptiveRateLimiter();
    limiter.currentIntervalMs = 25000;
    const oldLastRequest = Date.now() - 30000;
    limiter.lastRequestTime = oldLastRequest;

    const { delays } = await withCapturedTimeouts(() => limiter.waitForSlot(5000));
    assert.deepEqual(delays, [], 'expected no wait when elapsed is sufficient');
    assert.ok(limiter.lastRequestTime > oldLastRequest, 'lastRequestTime must be updated');
  });

  it('drives rateLimiter only from the sendMessage path, never from the fetch wrapper', () => {
    const fetchStart = source.indexOf('function createRealisticFetch');
    const fetchEnd = source.indexOf('const latencySamples', fetchStart);
    assert.ok(fetchStart !== -1 && fetchEnd !== -1, 'createRealisticFetch not found');
    const fetchBody = source.slice(fetchStart, fetchEnd);
    assert.doesNotMatch(fetchBody, /rateLimiter\./, 'fetch wrapper must not touch rateLimiter');
    assert.doesNotMatch(fetchBody, /retry-after/i, 'fetch wrapper must not handle Retry-After via rateLimiter');
    assert.match(fetchBody, /simulateNetworkLatency\(\)/, 'network latency simulation should be preserved');

    const sendStart = source.indexOf('async function sendViaSecondaryBot');
    const sendEnd = source.indexOf('async function resolveSecondaryBotTarget', sendStart);
    assert.ok(sendStart !== -1 && sendEnd !== -1, 'sendViaSecondaryBot not found');
    const sendBody = source.slice(sendStart, sendEnd);

    const dryRunIdx = sendBody.indexOf('if (options.dryRun)');
    const waitIdx = sendBody.indexOf('await rateLimiter.waitForSlot(3000);');
    const sendIdx = sendBody.indexOf('opClient.base.talk.sendMessage(');
    assert.ok(dryRunIdx !== -1 && waitIdx !== -1 && sendIdx !== -1,
      'dryRun / waitForSlot / sendMessage markers not found');
    assert.ok(dryRunIdx < waitIdx && waitIdx < sendIdx,
      'waitForSlot must run after dryRun return and before sendMessage');
  });

  it('only uses message variants when useVariant === true and there are no mentions', () => {
    const sendStart = source.indexOf('async function sendViaSecondaryBot');
    const sendEnd = source.indexOf('async function resolveSecondaryBotTarget', sendStart);
    assert.ok(sendStart !== -1 && sendEnd !== -1, 'sendViaSecondaryBot not found');
    const sendBody = source.slice(sendStart, sendEnd);

    assert.doesNotMatch(sendBody, /useVariant !== false/);
    assert.match(
      sendBody,
      /const variantMsg = \(options\.useVariant === true && !\(Array\.isArray\(options\.mentions\) && options\.mentions\.length > 0\)\) \? pickMessageVariant\(\) : cleanMsg;/
    );
    assert.match(sendBody, /找到群組: "\$\{targetChat\.name \|\| targetChat\.mid\}"，發送訊息: "\$\{variantMsg\}" \(裝置: \$\{currentDeviceProfile\.id\}\)/);
    assert.match(sendBody, /text: variantMsg,/);
    assert.match(sendBody, /message: variantMsg,/);
  });

  it('only uses deterministic schedule command variants that the Worker webhook replies to', () => {
    const declaration = source.match(/const MESSAGE_VARIANTS = \[([^\]]*)\];/);
    assert.ok(declaration, 'MESSAGE_VARIANTS declaration not found');
    const variants = [...declaration[1].matchAll(/'([^']*)'/g)].map((m) => m[1]);

    assert.ok(variants.length >= 2, `expected at least 2 variants, got ${variants.length}`);
    assert.equal(variants.length, new Set(variants).size, 'variants must be unique');

    for (const variant of variants) {
      const trimmed = variant.trim();
      assert.ok(
        trimmed.startsWith('/') || trimmed.startsWith('／'),
        `variant must start with / or ／ after trim: ${JSON.stringify(variant)}`
      );
      // Mirror worker/src/routes/webhook.ts slash branch: trim -> strip leading / or ／ -> trim.
      const command = trimmed.replace(/^[/／]/, '').trim();
      assert.equal(
        command,
        '課表',
        `variant must map to the deterministic 課表 schedule command: ${JSON.stringify(variant)}`
      );
    }

    assert.equal(variants.includes('查課表'), false, '查課表 is not a schedule command and gets no reply');
    assert.equal(variants.includes('課表'), false, 'bare 課表 falls into non-deterministic AI Q&A');
  });

  it('triggerScheduleViaSecondaryBot keeps useVariant: true for schedule variants', () => {
    const triggerStart = source.indexOf('async function triggerScheduleViaSecondaryBot');
    const triggerEnd = source.indexOf('async function getSecondaryBotJoinedGroups', triggerStart);
    assert.ok(triggerStart !== -1 && triggerEnd !== -1, 'triggerScheduleViaSecondaryBot not found');
    const triggerBody = source.slice(triggerStart, triggerEnd);
    const call = triggerBody.match(/await sendViaSecondaryBot\(([\s\S]*?)\);/);
    assert.ok(call, 'sendViaSecondaryBot call not found in triggerScheduleViaSecondaryBot');
    assert.match(call[1], /useVariant\s*:\s*true/, 'trigger must pass useVariant: true');
    assert.match(call[1], /['"]\/課表['"]/, 'trigger must still request the schedule command');
  });

  it('guards @All mention ranges consistently with user mention ranges', () => {
    const sendStart = source.indexOf('async function sendViaSecondaryBot');
    const sendEnd = source.indexOf('async function resolveSecondaryBotTarget', sendStart);
    assert.ok(sendStart !== -1 && sendEnd !== -1, 'sendViaSecondaryBot not found');
    const sendBody = source.slice(sendStart, sendEnd);

    const allStart = sendBody.indexOf('if (m.all)');
    const userStart = sendBody.indexOf('const targetMid', allStart);
    assert.ok(allStart !== -1 && userStart !== -1 && userStart > allStart, '@All mention branch not found');
    const allBranch = sendBody.slice(allStart, userStart);
    const userBranch = sendBody.slice(userStart, sendBody.indexOf('if (mentionees.length > 0)'));

    // Invalid range (out of bounds or not a complete '@All' token) is relocated via findAllMentionIndex;
    // nothing is pushed unless the final slice is exactly '@All' at a token boundary.
    assert.match(allBranch, /const idx = findAllMentionIndex\(cleanMsg\);/);
    assert.match(allBranch, /e = idx \+ '@All'\.length;/);
    assert.match(allBranch, /cleanMsg\.slice\(start, end\) === '@All'/);
    assert.match(allBranch, /isAllMentionBoundary\(cleanMsg, start\)/);
    assert.doesNotMatch(allBranch, /m\.start \|\| 0/);
    assert.doesNotMatch(sendBody, /m\.start \|\| 0/);

    // User mention ranges must match one of the allowed '@name' tags exactly.
    assert.match(userBranch, /const allowedTags = \[`@\$\{targetName\}`, `@\$\{cleanName\}`, `@\$\{displayName\}`\]/);
    assert.match(userBranch, /allowedTags\.includes\(cleanMsg\.slice\(start, end\)\)/);
    assert.match(userBranch, /if \(tagAt\(s, e\)\) \{/);

    // Empty mentionees leave contentMetadata undefined (existing guard preserved).
    assert.match(sendBody, /if \(mentionees\.length > 0\) \{\s*contentMetadata = \{ MENTION: JSON\.stringify\(\{ MENTIONEES: mentionees \}\) \};\s*\}/);

    // Behavioral checks for the @All token finder (rejects prefixes like "@Allison").
    assert.equal(bot.findAllMentionIndex('@All 哈囉'), 0);
    assert.equal(bot.findAllMentionIndex('哈囉 @All'), 3);
    assert.equal(bot.findAllMentionIndex('哈囉@All大家好'), 2);
    assert.equal(bot.findAllMentionIndex('@All'), 0);
    assert.equal(bot.findAllMentionIndex('@Allison 大家好'), -1);
    assert.equal(bot.findAllMentionIndex('x@All'), -1);
    assert.equal(bot.findAllMentionIndex('沒有標註'), -1);
    assert.equal(bot.isAllMentionBoundary('@All 哈囉', 0), true);
    assert.equal(bot.isAllMentionBoundary('@Allison', 0), false);
  });

  it('caps typing simulation so long admin messages stay inside the bridge timeout', async () => {
    const text = '長'.repeat(400);
    const { result: delay, delays } = await withCapturedTimeouts(() => bot.behaviorSim.typingTime(text));
    assert.equal(typeof bot.behaviorSim.maxThinkMs, 'number');
    assert.ok(bot.behaviorSim.maxThinkMs <= 2000, 'think cap must leave room under the 15s bridge timeout');
    assert.equal(typeof bot.behaviorSim.maxTypingMs, 'number');
    assert.ok(bot.behaviorSim.maxTypingMs <= 2000, 'typing cap must leave room under the 15s bridge timeout');
    assert.ok(delay <= bot.behaviorSim.maxTypingMs, `typing delay ${delay}ms must not exceed the cap`);
    assert.equal(delays.length, 1, `typingTime should schedule exactly one wait, got: ${delays.join(', ')}`);
    assert.equal(delays[0], delay, 'typingTime must wait for the capped delay it returns');
  });
});
