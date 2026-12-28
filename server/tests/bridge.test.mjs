import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import bridgeServerModule from '../bridge-server.js';

const { createBridgeServer } = bridgeServerModule;
// Made anew for every run, so no value that looks like a real one is kept here.
const token = randomUUID();

describe('server/bridge-server.js', () => {
  it('passes node --check syntax validation', () => {
    const here = path.dirname(fileURLToPath(import.meta.url));
    const target = path.join(here, '..', 'bridge-server.js');
    execFileSync(process.execPath, ['--check', target], { stdio: 'pipe' });
  });

  it('strips non-undici dispatchers so secondaryBot fetches stop failing with fetch failed', async () => {
    const { installFetchDispatcherCompat } = bridgeServerModule;
    assert.equal(typeof installFetchDispatcherCompat, 'function');
    const seen = [];
    const fakeTarget = {
      fetch(input, init) {
        seen.push({ input, init });
        return Promise.resolve({ ok: true, status: 200 });
      },
    };
    assert.equal(installFetchDispatcherCompat(fakeTarget), true);
    assert.equal(installFetchDispatcherCompat(fakeTarget), false, 'idempotent');

    // Node http(s).Agent passed as `dispatcher` (no .dispatch method) is dropped.
    const headers = { 'x-line-application': 'DESKTOPMAC' };
    await fakeTarget.fetch('https://line.me/R/', {
      method: 'GET',
      headers,
      dispatcher: { keepAlive: true },
    });
    assert.equal(seen.length, 1);
    assert.equal('dispatcher' in seen[0].init, false);
    assert.equal(seen[0].init.headers, headers);
    assert.equal(seen[0].init.method, 'GET');

    // Real undici dispatchers (with .dispatch) are preserved.
    const dispatcher = { dispatch() {} };
    await fakeTarget.fetch('https://line.me/R/', { dispatcher });
    assert.equal(seen[1].init.dispatcher, dispatcher);
  });

  it('derives the client IP from Cloudflare headers before the Render XFF chain', () => {
    const { getClientIp } = bridgeServerModule;
    const makeReq = (remoteAddress, headers) => ({ socket: { remoteAddress }, headers });

    // Loopback peer = local tunnel: cf-connecting-ip is trusted.
    assert.equal(
      getClientIp(makeReq('127.0.0.1', { 'cf-connecting-ip': '203.0.113.5' })),
      '203.0.113.5'
    );
    // Without TRUST_PROXY no header is trusted, cf-connecting-ip included.
    assert.equal(
      getClientIp(makeReq('10.0.0.2', { 'cf-connecting-ip': '203.0.113.5' }), false),
      '10.0.0.2'
    );
    assert.equal(
      getClientIp(
        makeReq('10.0.0.2', {
          'true-client-ip': '203.0.113.6',
          'x-real-ip': '203.0.113.7',
          'x-forwarded-for': '198.51.100.9, 203.0.113.8',
        }),
        false
      ),
      '10.0.0.2'
    );
    // Render sits behind Cloudflare: the last XFF entry is the Render proxy
    // (10.x), not the client. The unforgeable client IP is cf-connecting-ip.
    assert.equal(
      getClientIp(
        makeReq('10.0.0.2', {
          'cf-connecting-ip': '203.0.113.5',
          'x-forwarded-for': '198.51.100.9, 203.0.113.7, 104.23.160.178, 10.21.157.68',
        }),
        true
      ),
      '203.0.113.5'
    );
    // Priority without cf-connecting-ip: true-client-ip, x-real-ip, last XFF.
    assert.equal(
      getClientIp(
        makeReq('10.0.0.2', {
          'true-client-ip': '203.0.113.10',
          'x-real-ip': '203.0.113.11',
          'x-forwarded-for': '198.51.100.9, 203.0.113.7',
        }),
        true
      ),
      '203.0.113.10'
    );
    assert.equal(
      getClientIp(
        makeReq('10.0.0.2', {
          'x-real-ip': '203.0.113.11',
          'x-forwarded-for': '198.51.100.9, 203.0.113.7',
        }),
        true
      ),
      '203.0.113.11'
    );
    assert.equal(
      getClientIp(
        makeReq('10.0.0.2', { 'x-forwarded-for': '198.51.100.9, 203.0.113.7' }),
        true
      ),
      '203.0.113.7'
    );
    assert.equal(getClientIp(makeReq('10.0.0.2', {}), true), '10.0.0.2');
  });

  it('requires a bridge token, enforces bearer auth, and shapes mention payloads', async () => {
    assert.throws(() => createBridgeServer({ token: '' }));

    const calls = [];
    const bot = {
      async checkSecondaryBotStatus() {
        return {
          online: true,
          status: 'online',
          login_status: 'logged_in',
          user: { displayName: '副帳號', mid: 'U_bot_1' },
          error: null,
          deviceProfile: 'chrome',
        };
      },
      async startSecondaryBotQrLogin(force) {
        calls.push(['login-qr', force]);
        return {
          status: 'waiting_scan',
          url: 'https://qr.example.test/abc',
          qrDataUrl: 'data:image/png;base64,AAAA',
          pin: '1234',
          user: null,
          deviceProfile: 'chrome',
        };
      },
      async getSecondaryBotQrStatus() {
        return { status: 'waiting_pin', pin: '1234', user: null, deviceProfile: 'chrome' };
      },
      async getSecondaryBotJoinedGroups() {
        return [{ id: 'C1', name: '班級群組' }];
      },
      async logoutSecondaryBot() {
        return { success: true };
      },
      async triggerScheduleViaSecondaryBot(options) {
        calls.push(['trigger', options]);
        return {
          success: true,
          target: options.target || 'C1',
          unsendAfterMs: 2500,
          result: { messageId: 'm1', chatName: '班級群組' },
        };
      },
      async sendViaSecondaryBot(target, message, options) {
        calls.push(['send', { target, message, options }]);
        return {
          success: true,
          messageId: 'm2',
          chatId: target,
          chatName: '班級群組',
          message,
          deviceProfile: 'chrome',
        };
      },
      async unsendSecondaryBotMessage(messageId) {
        calls.push(['unsend', messageId]);
        return true;
      },
      async resolveSecondaryBotTarget() {
        return 'C1';
      },
    };

    const server = createBridgeServer({
      token,
      bot,
      logger: { log() {}, error() {} },
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    const base = `http://127.0.0.1:${address.port}`;
    try {
      const anon = await fetch(`${base}/status`);
      assert.equal(anon.status, 401);
      assert.equal((await anon.json()).success, false);

      // Health probes stay public (Render health checks carry no bridge token).
      const anonHealth = await fetch(`${base}/health`);
      assert.equal(anonHealth.status, 200);
      assert.equal((await anonHealth.json()).data.ok, true);

      const wrong = await fetch(`${base}/status`, {
        headers: { Authorization: 'Bearer wrong-token' },
      });
      assert.equal(wrong.status, 401);

      const health = await fetch(`${base}/health`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      assert.equal(health.status, 200);
      assert.equal((await health.json()).data.ok, true);

      const status = await fetch(`${base}/status`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      assert.equal(status.status, 200);
      const statusJson = await status.json();
      assert.equal(statusJson.data.online, true);
      assert.equal(statusJson.data.user.displayName, '副帳號');

      const qr = await fetch(`${base}/login-qr`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ force: true }),
      });
      assert.equal(qr.status, 200);
      assert.equal((await qr.json()).data.status, 'waiting_scan');
      assert.equal(calls.find((c) => c[0] === 'login-qr')[1], true);

      const trigger = await fetch(`${base}/trigger`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ target: 'C1' }),
      });
      const triggerJson = await trigger.json();
      assert.equal(triggerJson.data.target, 'C1');
      assert.equal(triggerJson.data.unsendAfterMs, 2500);

      const sendAll = await fetch(`${base}/send`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ target: 'C1', message: '哈囉', mentionType: 'all' }),
      });
      assert.equal(sendAll.status, 200);
      const allCall = calls.filter((c) => c[0] === 'send').at(-1)[1];
      assert.equal(allCall.message, '@All 哈囉');
      assert.deepEqual(allCall.options.mentions, [{ start: 0, end: 4, all: true }]);
      assert.equal(allCall.options.useVariant, false);

      const sendUser = await fetch(`${base}/send`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          target: 'C1',
          message: '點名',
          mentionType: 'user',
          mentionMid: 'uABCDEF',
          mentionName: '小明',
          unsendAfterMs: 1000,
        }),
      });
      assert.equal(sendUser.status, 200);
      const userCall = calls.filter((c) => c[0] === 'send').at(-1)[1];
      assert.equal(userCall.message, '@小明 點名');
      assert.deepEqual(userCall.options.mentions, [
        { start: 0, end: 3, name: '小明', mid: 'uabcdef' },
      ]);
      assert.equal(userCall.options.mentionName, '小明');
      assert.equal(userCall.options.unsendAfterMs, 1000);
      assert.equal(userCall.options.useVariant, false);

      const unsend = await fetch(`${base}/unsend`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ messageId: 'm2' }),
      });
      assert.equal(unsend.status, 200);
      assert.equal((await unsend.json()).data.unsent, true);

      const missing = await fetch(`${base}/missing`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      assert.equal(missing.status, 404);

      const wrongMethod = await fetch(`${base}/status`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
      });
      assert.equal(wrongMethod.status, 405);

      const badJson = await fetch(`${base}/send`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
        body: '{not-json',
      });
      assert.equal(badJson.status, 400);

      const oversized = await fetch(`${base}/send`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
        body: JSON.stringify({ message: 'x'.repeat(70 * 1024) }),
      });
      assert.equal(oversized.status, 413);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  it('trims /send messages before computing mention offsets and disables variants', async () => {
    const calls = [];
    const bot = {
      async sendViaSecondaryBot(target, message, options) {
        calls.push({ target, message, options });
        return {
          success: true,
          messageId: 'm3',
          chatId: target,
          chatName: '班級群組',
          message,
          deviceProfile: 'chrome',
        };
      },
      async resolveSecondaryBotTarget() {
        return 'C1';
      },
    };
    const server = createBridgeServer({
      token,
      bot,
      logger: { log() {}, error() {} },
      getSetting: async () => null,
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    const base = `http://127.0.0.1:${address.port}`;
    const postSend = (payload) =>
      fetch(`${base}/send`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(payload),
      });
    try {
      // Leading/trailing whitespace with mentionType 'all': offsets are based
      // on the trimmed message that secondaryBot actually sends.
      const sendAll = await postSend({
        target: 'C1',
        message: '   @All 哈囉  ',
        mentionType: 'all',
      });
      assert.equal(sendAll.status, 200);
      await sendAll.arrayBuffer();
      assert.deepEqual(calls.at(-1), {
        target: 'C1',
        message: '@All 哈囉',
        options: { mentions: [{ start: 0, end: 4, all: true }], useVariant: false },
      });

      // Leading/trailing whitespace with mentionType 'user'.
      const sendUser = await postSend({
        target: 'C1',
        message: '   @小明 點名  ',
        mentionType: 'user',
        mentionMid: 'uABCDEF',
        mentionName: '小明',
      });
      assert.equal(sendUser.status, 200);
      await sendUser.arrayBuffer();
      assert.deepEqual(calls.at(-1), {
        target: 'C1',
        message: '@小明 點名',
        options: {
          mentions: [{ start: 0, end: 3, name: '小明', mid: 'uabcdef' }],
          mentionName: '小明',
          useVariant: false,
        },
      });

      // Plain text without mentionType: still trimmed and still variant-free.
      const sendPlain = await postSend({ target: 'C1', message: '  純文字訊息  ' });
      assert.equal(sendPlain.status, 200);
      await sendPlain.arrayBuffer();
      assert.deepEqual(calls.at(-1), {
        target: 'C1',
        message: '純文字訊息',
        options: { useVariant: false },
      });
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  it('treats @All as a token and validates the 2000-char limit after trim and prefixing', async () => {
    const calls = [];
    const bot = {
      async sendViaSecondaryBot(target, message, options) {
        calls.push({ target, message, options });
        return {
          success: true,
          messageId: 'm4',
          chatId: target,
          chatName: '班級群組',
          message,
          deviceProfile: 'chrome',
        };
      },
      async resolveSecondaryBotTarget() {
        return 'C1';
      },
    };
    const server = createBridgeServer({
      token,
      bot,
      logger: { log() {}, error() {} },
      getSetting: async () => null,
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    const base = `http://127.0.0.1:${address.port}`;
    const postSend = (payload) =>
      fetch(`${base}/send`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(payload),
      });
    try {
      // "@Allison" is not an @All token: prepend a real @All mention at offset 0.
      const prefixCase = await postSend({
        target: 'C1',
        message: '@Allison 大家好',
        mentionType: 'all',
      });
      assert.equal(prefixCase.status, 200);
      await prefixCase.arrayBuffer();
      assert.deepEqual(calls.at(-1), {
        target: 'C1',
        message: '@All @Allison 大家好',
        options: { mentions: [{ start: 0, end: 4, all: true }], useVariant: false },
      });

      // Whitespace padding is trimmed before the 2000-char limit is checked.
      const paddedMax = await postSend({
        target: 'C1',
        message: `${'a'.repeat(2000)}   `,
      });
      assert.equal(paddedMax.status, 200);
      await paddedMax.arrayBuffer();
      assert.equal(calls.at(-1).message.length, 2000);

      // Prefixing "@All " must not push the final message over 2000 chars.
      const tooLongAfterPrefix = await postSend({
        target: 'C1',
        message: 'a'.repeat(2000),
        mentionType: 'all',
      });
      assert.equal(tooLongAfterPrefix.status, 400);
      const tooLongJson = await tooLongAfterPrefix.json();
      assert.equal(tooLongJson.success, false);
      assert.match(tooLongJson.error, /2000/);
      assert.equal(calls.at(-1).message.length, 2000, 'invalid message must not be sent');
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  it('returns 429 after too many unauthorized attempts from the same client', async () => {
    const server = createBridgeServer({
      token,
      bot: {},
      logger: { log() {}, error() {} },
      getSetting: async () => null,
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    const base = `http://127.0.0.1:${address.port}`;
    try {
      for (let i = 0; i < 20; i += 1) {
        const res = await fetch(`${base}/status`, {
          headers: { Authorization: 'Bearer wrong-token' },
        });
        assert.equal(res.status, 401, `attempt ${i + 1} should be 401`);
        await res.arrayBuffer();
      }
      const limited = await fetch(`${base}/status`, {
        headers: { Authorization: 'Bearer wrong-token' },
      });
      assert.equal(limited.status, 429);
      const retryAfter = limited.headers.get('retry-after');
      assert.ok(retryAfter && Number(retryAfter) >= 1);
      const body = await limited.json();
      assert.equal(body.success, false);
      assert.equal(body.code, 'RATE_LIMITED');
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  it('rate-limits each Cloudflare client IP separately despite the Render XFF chain', async () => {
    const bot = {
      async checkSecondaryBotStatus() {
        return { online: false, status: 'offline', login_status: 'idle', user: null, error: null };
      },
    };
    const server = createBridgeServer({
      token,
      bot,
      logger: { log() {}, error() {} },
      getSetting: async () => null,
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    const base = `http://127.0.0.1:${address.port}`;
    const renderHeaders = (clientIp) => ({
      'cf-connecting-ip': clientIp,
      'x-forwarded-for': `198.51.100.9, ${clientIp}, 104.23.160.178, 10.21.157.68`,
    });
    try {
      // One noisy client exhausts its own 120/min bucket via the public health probe.
      for (let i = 0; i < 125; i += 1) {
        const res = await fetch(`${base}/health`, { headers: renderHeaders('203.0.113.50') });
        assert.equal(res.status, i < 120 ? 200 : 429, `health ${i + 1}`);
        await res.arrayBuffer();
      }
      // A different cf-connecting-ip still has a fresh bucket, so the Worker's
      // /status request is not punished by the noisy client.
      const otherClient = await fetch(`${base}/status`, {
        headers: { Authorization: `Bearer ${token}`, ...renderHeaders('203.0.113.51') },
      });
      assert.equal(otherClient.status, 200);
      await otherClient.arrayBuffer();
      // The noisy client itself stays limited.
      const sameClient = await fetch(`${base}/health`, {
        headers: renderHeaders('203.0.113.50'),
      });
      assert.equal(sameClient.status, 429);
      await sameClient.arrayBuffer();
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  it('blocks state-changing routes with 403 when secondary_bot_enabled is explicitly 0', async () => {
    const bot = {
      async sendViaSecondaryBot() {
        throw new Error('should not be called when disabled');
      },
    };
    const server = createBridgeServer({
      token,
      bot,
      logger: { log() {}, error() {} },
      getSetting: async (key) => (key === 'secondary_bot_enabled' ? '0' : null),
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    const base = `http://127.0.0.1:${address.port}`;
    try {
      const health = await fetch(`${base}/health`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      assert.equal(health.status, 200);
      await health.arrayBuffer();

      const send = await fetch(`${base}/send`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ message: 'hi' }),
      });
      assert.equal(send.status, 403);
      const body = await send.json();
      assert.equal(body.success, false);
      assert.equal(body.code, 'SECONDARY_BOT_DISABLED');
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  it('fails closed (403) and logs when reading the local setting throws', async () => {
    const bot = {
      async sendViaSecondaryBot() {
        throw new Error('should not be called when the setting read fails');
      },
    };
    const logs = [];
    const server = createBridgeServer({
      token,
      bot,
      logger: {
        log(line) {
          logs.push(String(line));
        },
        error(line) {
          logs.push(String(line));
        },
      },
      getSetting: async () => {
        throw new Error('sqlite unavailable');
      },
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    const base = `http://127.0.0.1:${address.port}`;
    try {
      const health = await fetch(`${base}/health`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      assert.equal(health.status, 200);
      await health.arrayBuffer();

      const send = await fetch(`${base}/send`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ message: 'hi' }),
      });
      assert.equal(send.status, 403);
      const body = await send.json();
      assert.equal(body.success, false);
      assert.equal(body.code, 'SECONDARY_BOT_DISABLED');
      assert.ok(
        logs.some((line) => line.includes('sqlite unavailable')),
        'setting read error should be logged'
      );
      assert.equal(logs.some((line) => line.includes(token)), false);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  it('trusts cf-connecting-ip only from loopback peers or with TRUST_PROXY=1 and keeps the 128-char cap', () => {
    const { getClientIp } = bridgeServerModule;
    // Default (no TRUST_PROXY): non-loopback peers cannot spoof the header.
    assert.equal(
      getClientIp({
        headers: { 'cf-connecting-ip': '198.51.100.7' },
        socket: { remoteAddress: '203.0.113.9' },
      }),
      '203.0.113.9'
    );
    assert.equal(
      getClientIp({
        headers: { 'cf-connecting-ip': '198.51.100.7' },
        socket: { remoteAddress: '10.0.0.5' },
      }),
      '10.0.0.5'
    );
    // Render/Cloudflare opt-in (TRUST_PROXY=1): the Cloudflare header is the
    // client even when the socket peer is a proxy address.
    assert.equal(
      getClientIp(
        {
          headers: { 'cf-connecting-ip': '198.51.100.7' },
          socket: { remoteAddress: '10.0.0.5' },
        },
        true
      ),
      '198.51.100.7'
    );
    // Loopback peers (local tunnel) may supply the header.
    for (const remoteAddress of ['127.0.0.1', '::1', '::ffff:127.0.0.1']) {
      assert.equal(
        getClientIp({
          headers: { 'cf-connecting-ip': '198.51.100.7' },
          socket: { remoteAddress },
        }),
        '198.51.100.7',
        `loopback peer ${remoteAddress} should trust cf-connecting-ip`
      );
    }
    assert.equal(
      getClientIp({
        headers: { 'cf-connecting-ip': 'x'.repeat(300) },
        socket: { remoteAddress: '127.0.0.1' },
      }).length,
      128
    );
    assert.equal(
      getClientIp({
        headers: { 'cf-connecting-ip': '198.51.100.7' },
        socket: { remoteAddress: '' },
      }),
      'unknown'
    );
  });

  it('warms up the LINE connection on startup only when the bot is enabled', async () => {
    const { warmSecondaryBotOnStartup } = bridgeServerModule;
    assert.equal(typeof warmSecondaryBotOnStartup, 'function');
    const logger = { log() {}, warn() {}, error() {} };
    const calls = [];
    const bot = {
      async checkSecondaryBotStatus() {
        calls.push('status');
        return { online: true, status: 'online' };
      },
    };

    // Enabled: warm once.
    assert.equal(
      await warmSecondaryBotOnStartup(bot, token, logger, {
        getSetting: async (key) => (key === 'secondary_bot_enabled' ? '1' : null),
      }),
      true
    );
    assert.equal(calls.length, 1);

    // Explicitly disabled: skip.
    calls.length = 0;
    assert.equal(
      await warmSecondaryBotOnStartup(bot, token, logger, {
        getSetting: async () => '0',
      }),
      false
    );
    assert.equal(calls.length, 0);

    // Setting read failure (e.g. remote D1 unavailable): skip without throwing.
    await assert.doesNotReject(
      warmSecondaryBotOnStartup(bot, token, logger, {
        getSetting: async () => {
          throw new Error('remote settings unavailable');
        },
      })
    );
    assert.equal(calls.length, 0);

    // A stub bot without checkSecondaryBotStatus is tolerated.
    assert.equal(
      await warmSecondaryBotOnStartup({}, token, logger, {
        getSetting: async () => '1',
      }),
      false
    );
  });

  it('gates startup warmup on the cross-instance lease and fails open on lease errors', async () => {
    const { warmSecondaryBotOnStartup } = bridgeServerModule;
    assert.equal(typeof warmSecondaryBotOnStartup, 'function');
    const warnings = [];
    const logger = {
      log() {},
      warn(line) {
        warnings.push(String(line));
      },
      error() {},
    };
    const enabled = async (key) => (key === 'secondary_bot_enabled' ? '1' : null);

    // Lease denied (old deploy still holds it): skip checkSecondaryBotStatus.
    const deniedCalls = [];
    const deniedBot = {
      async acquireInstanceLease() {
        return false;
      },
      async checkSecondaryBotStatus() {
        deniedCalls.push('status');
        return { online: true };
      },
    };
    assert.equal(
      await warmSecondaryBotOnStartup(deniedBot, token, logger, { getSetting: enabled }),
      false
    );
    assert.equal(deniedCalls.length, 0, 'status must not be called without the lease');
    assert.ok(
      warnings.some((line) => line.includes('instance lease')),
      'lease denial should be logged'
    );
    assert.equal(warnings.some((line) => line.includes(token)), false);

    // Lease acquired: warm up normally.
    const acquiredCalls = [];
    const acquiredBot = {
      async acquireInstanceLease() {
        return true;
      },
      async checkSecondaryBotStatus() {
        acquiredCalls.push('status');
        return { online: true };
      },
    };
    assert.equal(
      await warmSecondaryBotOnStartup(acquiredBot, token, logger, { getSetting: enabled }),
      true
    );
    assert.equal(acquiredCalls.length, 1);

    // Lease acquisition throws: do NOT warm up without the lease; report false so
    // the caller keeps retrying (bounded by the retry window) instead of stopping.
    const thrownCalls = [];
    const throwingBot = {
      async acquireInstanceLease() {
        throw new Error('lease store unavailable');
      },
      async checkSecondaryBotStatus() {
        thrownCalls.push('status');
        return { online: true };
      },
    };
    warnings.length = 0;
    assert.equal(
      await warmSecondaryBotOnStartup(throwingBot, token, logger, { getSetting: enabled }),
      false
    );
    assert.equal(thrownCalls.length, 0, 'status must not be called without a lease');
    assert.ok(warnings.some((line) => line.includes('lease store unavailable')));
    assert.equal(warnings.some((line) => line.includes(token)), false);

    // Disabled still short-circuits before touching the lease.
    let disabledLeaseCalls = 0;
    const disabledBot = {
      async acquireInstanceLease() {
        disabledLeaseCalls += 1;
        return true;
      },
      async checkSecondaryBotStatus() {
        throw new Error('should not warm when disabled');
      },
    };
    assert.equal(
      await warmSecondaryBotOnStartup(disabledBot, token, logger, {
        getSetting: async () => '0',
      }),
      false
    );
    assert.equal(disabledLeaseCalls, 0);
  });

  it('releases the instance lease only after draining session work on shutdown', async () => {
    const { createBridgeServer, shutdownBridgeServer } = bridgeServerModule;
    const order = [];
    const bot = {
      stopKeepAliveTimer() {
        order.push('stopKeepAliveTimer');
      },
      stopInstanceLeaseRenewal() {
        order.push('stopInstanceLeaseRenewal');
      },
      async releaseInstanceLease() {
        order.push('releaseInstanceLease');
        return true;
      },
      async shutdownSecondaryBot() {
        order.push('shutdownSecondaryBot');
      },
    };
    const server = createBridgeServer({
      token,
      bot,
      logger: { log() {}, error() {} },
      getSetting: async () => '1',
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));

    let flushCalled = false;
    let closeCalled = false;
    await shutdownBridgeServer(server, bot, {
      graceMs: 1000,
      configMod: {
        async flushAllPendingSettings() {
          flushCalled = true;
          order.push('flushAllPendingSettings');
        },
        closeSqliteDb() {
          closeCalled = true;
          order.push('closeSqliteDb');
        },
      },
    });

    assert.equal(order.includes('releaseInstanceLease'), true);
    assert.ok(
      order.indexOf('stopInstanceLeaseRenewal') < order.indexOf('releaseInstanceLease'),
      'lease renewal must stop before releasing'
    );
    assert.ok(
      order.indexOf('releaseInstanceLease') > order.indexOf('shutdownSecondaryBot'),
      'lease must stay owned until the bot session work is drained'
    );
    assert.ok(
      order.indexOf('releaseInstanceLease') > order.indexOf('flushAllPendingSettings'),
      'pending credential writes must flush before the lease is released'
    );
    assert.ok(
      order.indexOf('releaseInstanceLease') < order.indexOf('closeSqliteDb'),
      'lease must be released before closing SQLite'
    );
    assert.equal(flushCalled, true);
    assert.equal(closeCalled, true);
  });

  it('keeps the lease and SQLite open when requests do not drain within the shutdown grace', async () => {
    const { createBridgeServer, shutdownBridgeServer } = bridgeServerModule;
    let releaseStatus;
    let markStarted;
    const statusStarted = new Promise((resolve) => {
      markStarted = resolve;
    });
    let releaseCalls = 0;
    let closeCalls = 0;
    const bot = {
      async checkSecondaryBotStatus() {
        markStarted();
        await new Promise((resolve) => {
          releaseStatus = resolve;
        });
        return { online: true };
      },
      stopKeepAliveTimer() {},
      stopInstanceLeaseRenewal() {},
      async releaseInstanceLease() {
        releaseCalls += 1;
        return true;
      },
      async shutdownSecondaryBot() {},
    };
    const server = createBridgeServer({
      token,
      bot,
      logger: { log() {}, error() {} },
      getSetting: async () => '1',
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address();
    const pending = fetch(`http://127.0.0.1:${port}/status`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    await statusStarted;

    await shutdownBridgeServer(server, bot, {
      graceMs: 80,
      configMod: {
        async flushAllPendingSettings() {},
        closeSqliteDb() {
          closeCalls += 1;
        },
      },
    });

    assert.equal(releaseCalls, 0, 'lease must stay owned while a request is still running');
    assert.equal(closeCalls, 0, 'SQLite must not close while a request is still running');

    releaseStatus();
    const res = await pending;
    assert.equal(res.status, 200);
    await res.arrayBuffer();
    // Let the background drain finish so no server handle stays open.
    await new Promise((resolve) => setTimeout(resolve, 60));
  });

  it('rejects new requests on kept-alive sockets once shutdown drain begins', async () => {
    const { createBridgeServer } = bridgeServerModule;
    const bot = {
      async checkSecondaryBotStatus() {
        return { online: true };
      },
    };
    const server = createBridgeServer({
      token,
      bot,
      logger: { log() {}, error() {} },
      getSetting: async () => '1',
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address();
    const base = `http://127.0.0.1:${port}`;
    const first = await fetch(`${base}/health`);
    assert.equal(first.status, 200);
    await first.arrayBuffer();

    server.markClosing();
    const blocked = await fetch(`${base}/status`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(blocked.status, 503);
    assert.equal((await blocked.json()).code, 'SHUTTING_DOWN');
    const health = await fetch(`${base}/health`);
    assert.equal(health.status, 200);
    await health.arrayBuffer();

    await new Promise((resolve) => server.close(resolve));
    if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
  });

  it('continues shutdown when releasing the instance lease throws', async () => {
    const { createBridgeServer, shutdownBridgeServer } = bridgeServerModule;
    let shutdownCalled = false;
    let flushCalled = false;
    let closeCalled = false;
    const bot = {
      async releaseInstanceLease() {
        throw new Error('lease store unavailable');
      },
      async shutdownSecondaryBot() {
        shutdownCalled = true;
      },
    };
    const server = createBridgeServer({
      token,
      bot,
      logger: { log() {}, error() {} },
      getSetting: async () => '1',
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));

    await assert.doesNotReject(
      shutdownBridgeServer(server, bot, {
        graceMs: 1000,
        configMod: {
          async flushAllPendingSettings() {
            flushCalled = true;
          },
          closeSqliteDb() {
            closeCalled = true;
          },
        },
      })
    );
    assert.equal(shutdownCalled, true);
    assert.equal(flushCalled, true);
    assert.equal(closeCalled, true);
  });
});
