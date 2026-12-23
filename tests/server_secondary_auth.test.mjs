import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

const ENV_KEYS = ['SECONDARY_BOT_SETTINGS_PATH', 'SECONDARY_BOT_DB_PATH'];
const originalEnv = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));

let tmpDir;
let bot;

function makeEventBase(initialToken) {
  const base = new EventEmitter();
  base.authToken = initialToken;
  return base;
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const nextTick = () => new Promise((resolve) => setImmediate(resolve));

async function waitUntil(predicate, message = 'condition was not met in time') {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (predicate()) return;
    await nextTick();
  }
  assert.fail(message);
}

function withTimeout(promise, ms, label) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`Timed out after ${ms}ms: ${label}`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

function describeInput(value) {
  if (typeof value === 'string') return JSON.stringify(value);
  if (value instanceof Error) return `Error(${JSON.stringify(value.message)})`;
  try {
    return JSON.stringify(value, (_, item) => (item instanceof Error ? `Error(${item.message})` : item));
  } catch {
    return String(value);
  }
}

describe('secondaryBot auth token sync and credential helpers', () => {
  before(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'morrow-secondary-auth-'));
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

  describe('attachAuthTokenSync', () => {
    it('ignores non-string and blank tokens without touching authToken or persisting', async () => {
      const base = makeEventBase('initial-token');
      const persisted = [];
      const sync = bot.attachAuthTokenSync(base, (token) => {
        persisted.push(token);
      });

      for (const ignored of [undefined, null, 123, {}, [], true, '', '   ', '\n\t ']) {
        base.emit('update:authtoken', ignored);
      }

      await withTimeout(sync.flush(), 2000, 'flush after ignored tokens');
      assert.equal(base.authToken, 'initial-token');
      assert.deepEqual(persisted, []);
      sync.detach();
    });

    it('trims the token, updates base.authToken synchronously, and persists the trimmed value', async () => {
      const base = makeEventBase('old-token');
      const gate = deferred();
      const persisted = [];
      const sync = bot.attachAuthTokenSync(base, (token) => {
        persisted.push(token);
        return gate.promise;
      });

      base.emit('update:authtoken', '  new-token  ');
      assert.equal(base.authToken, 'new-token', 'authToken should update as soon as the event fires');

      await waitUntil(() => persisted.length === 1, 'persistToken should be invoked for the event');
      assert.deepEqual(persisted, ['new-token']);

      let flushDone = false;
      const flushPromise = withTimeout(sync.flush(), 2000, 'flush waiting for deferred persist').then(() => {
        flushDone = true;
      });
      await nextTick();
      await nextTick();
      assert.equal(flushDone, false, 'flush must wait until persistToken settles');

      gate.resolve();
      await flushPromise;
      assert.equal(flushDone, true);
      sync.detach();
    });

    it('serializes deferred persistToken calls in event order while authToken tracks the latest event', async () => {
      const base = makeEventBase(null);
      const gates = [deferred(), deferred(), deferred()];
      const calls = [];
      let active = 0;
      let maxActive = 0;

      const sync = bot.attachAuthTokenSync(base, (token) => {
        calls.push(token);
        active += 1;
        maxActive = Math.max(maxActive, active);
        const gate = gates[Math.min(calls.length - 1, gates.length - 1)];
        return gate.promise.finally(() => {
          active -= 1;
        });
      });

      base.emit('update:authtoken', 'tok-1');
      await waitUntil(() => calls.length === 1, 'first persist should start');
      assert.equal(base.authToken, 'tok-1');

      base.emit('update:authtoken', 'tok-2');
      base.emit('update:authtoken', 'tok-3');
      assert.equal(base.authToken, 'tok-3', 'authToken must reflect the latest event immediately');

      await nextTick();
      await nextTick();
      assert.deepEqual(calls, ['tok-1'], 'later persist calls must wait for the first to settle');
      assert.equal(maxActive, 1);

      let flushDone = false;
      const flushPromise = withTimeout(sync.flush(), 3000, 'flush waiting for all queued persists').then(() => {
        flushDone = true;
      });

      gates[0].resolve();
      await waitUntil(() => calls.length === 2, 'second persist should start after first resolves');
      assert.deepEqual(calls, ['tok-1', 'tok-2']);
      assert.equal(maxActive, 1);
      await nextTick();
      await nextTick();
      assert.equal(flushDone, false);

      gates[1].resolve();
      await waitUntil(() => calls.length === 3, 'third persist should start after second resolves');
      assert.deepEqual(calls, ['tok-1', 'tok-2', 'tok-3']);
      assert.equal(maxActive, 1);
      await nextTick();
      await nextTick();
      assert.equal(flushDone, false);

      gates[2].resolve();
      await flushPromise;
      assert.equal(flushDone, true);
      assert.equal(maxActive, 1);
      assert.equal(base.authToken, 'tok-3');
      sync.detach();
    });

    it('does not throw on persistToken throw/reject, warns, and keeps processing later events', async () => {
      const base = makeEventBase(null);
      const calls = [];
      const warnings = [];
      const originalWarn = console.warn;
      console.warn = (...args) => {
        warnings.push(args);
      };
      try {
        const sync = bot.attachAuthTokenSync(base, (token) => {
          calls.push(token);
          if (token === 'sync-throw') throw new Error('sync persist failure');
          if (token === 'async-reject') return Promise.reject(new Error('async persist failure'));
          return Promise.resolve();
        });

        assert.doesNotThrow(() => base.emit('update:authtoken', 'sync-throw'));
        assert.equal(base.authToken, 'sync-throw');
        assert.doesNotThrow(() => base.emit('update:authtoken', 'async-reject'));
        base.emit('update:authtoken', 'after-failures');

        await assert.doesNotReject(withTimeout(sync.flush(), 2000, 'flush after failed persists'));
        assert.deepEqual(calls, ['sync-throw', 'async-reject', 'after-failures']);
        assert.equal(base.authToken, 'after-failures');
        assert.ok(
          warnings.length >= 2,
          `expected console.warn for both persist failures, received ${warnings.length}`
        );
        sync.detach();
      } finally {
        console.warn = originalWarn;
      }
    });

    it('flush resolves only after all queued work (including failed entries) settles and never rejects', async () => {
      const base = makeEventBase(null);
      const gate = deferred();
      const calls = [];
      const originalWarn = console.warn;
      console.warn = () => {};
      try {
        const sync = bot.attachAuthTokenSync(base, (token) => {
          calls.push(token);
          if (token === 'fail') return Promise.reject(new Error('boom'));
          return gate.promise;
        });

        // Idle flush must resolve immediately.
        await assert.doesNotReject(withTimeout(sync.flush(), 1000, 'idle flush'));

        base.emit('update:authtoken', 'fail');
        base.emit('update:authtoken', 'slow');
        await waitUntil(() => calls.length === 2, 'the queued non-failing persist should start after the failure');

        let firstFlushDone = false;
        let secondFlushDone = false;
        const firstFlush = withTimeout(sync.flush(), 3000, 'first flush').then(() => {
          firstFlushDone = true;
        });
        const secondFlush = withTimeout(sync.flush(), 3000, 'second flush').then(() => {
          secondFlushDone = true;
        });

        await nextTick();
        await nextTick();
        assert.equal(firstFlushDone, false, 'flush must still wait for the slow queued persist');
        assert.equal(secondFlushDone, false);

        gate.resolve();
        await assert.doesNotReject(Promise.all([firstFlush, secondFlush]));
        assert.equal(firstFlushDone, true);
        assert.equal(secondFlushDone, true);
        assert.deepEqual(calls, ['fail', 'slow']);
        sync.detach();
      } finally {
        console.warn = originalWarn;
      }
    });

    it('detach stops future events without auto-flushing, and queued work still completes for flush', async () => {
      const base = makeEventBase('initial');
      const gate = deferred();
      const calls = [];
      const sync = bot.attachAuthTokenSync(base, (token) => {
        calls.push(token);
        return gate.promise;
      });

      base.emit('update:authtoken', 'queued-before-detach');
      await waitUntil(() => calls.length === 1, 'persist for the first token should start');

      sync.detach();
      assert.equal(base.listenerCount('update:authtoken'), 0, 'detach should remove the listener');

      base.emit('update:authtoken', 'after-detach');
      await nextTick();
      assert.equal(base.authToken, 'queued-before-detach', 'events after detach must be ignored');

      let flushDone = false;
      const flushPromise = withTimeout(sync.flush(), 3000, 'flush after detach').then(() => {
        flushDone = true;
      });
      await nextTick();
      await nextTick();
      assert.equal(flushDone, false, 'flush must still await work queued before detach');

      gate.resolve();
      await flushPromise;
      assert.equal(flushDone, true);
      assert.deepEqual(calls, ['queued-before-detach']);
      assert.equal(base.authToken, 'queued-before-detach');
    });

    it('detach ignores later events even when the base has no .off method', async () => {
      let handler = null;
      const base = {
        authToken: 'init',
        on(event, fn) {
          if (event === 'update:authtoken') handler = fn;
        },
      };
      const calls = [];
      const sync = bot.attachAuthTokenSync(base, (token) => {
        calls.push(token);
        return Promise.resolve();
      });

      assert.equal(typeof handler, 'function', 'attachAuthTokenSync should subscribe to update:authtoken');
      handler('  tok-a  ');
      await withTimeout(sync.flush(), 2000, 'flush for tok-a');
      assert.equal(base.authToken, 'tok-a');
      assert.deepEqual(calls, ['tok-a']);

      sync.detach();
      handler('tok-b');
      await withTimeout(sync.flush(), 2000, 'flush after detach');
      assert.equal(base.authToken, 'tok-a');
      assert.deepEqual(calls, ['tok-a']);
    });

    it('returns a safe no-op { flush, detach } handle when base has no usable .on', async () => {
      for (const base of [{}, { on: null }, { on: 'not-a-function' }]) {
        let persisted = false;
        const sync = bot.attachAuthTokenSync(base, () => {
          persisted = true;
        });

        assert.equal(typeof sync.flush, 'function');
        assert.equal(typeof sync.detach, 'function');
        const flushResult = sync.flush();
        assert.ok(flushResult instanceof Promise, 'no-op flush should be a Promise');
        await withTimeout(flushResult, 1000, 'no-op flush');
        assert.doesNotThrow(() => sync.detach());
        assert.equal(persisted, false);
      }
    });
  });

  describe('mergeCredentialPayload', () => {
    it('prefers stored refreshToken/expire/cert/qrCert while accessToken/device/deviceProfileId come from parsed', () => {
      const parsed = {
        accessToken: '  blob-access  ',
        refreshToken: 'blob-refresh',
        expire: 111,
        cert: 'blob-cert',
        qrCert: 'blob-qr',
        device: '  DESKTOPMAC  ',
        deviceProfileId: '  profile-1  ',
      };
      const stored = {
        accessToken: 'stored-access',
        refreshToken: '  stored-refresh  ',
        expire: 222,
        cert: '  stored-cert  ',
        qrCert: '  stored-qr  ',
        device: 'STORED-DEVICE',
        deviceProfileId: 'stored-profile',
      };

      const merged = bot.mergeCredentialPayload(parsed, stored);
      assert.equal(merged.accessToken, 'blob-access');
      assert.equal(merged.refreshToken, 'stored-refresh');
      assert.equal(merged.expire, 222);
      assert.equal(merged.cert, 'stored-cert');
      assert.equal(merged.qrCert, 'stored-qr');
      assert.equal(merged.device, 'DESKTOPMAC');
      assert.equal(merged.deviceProfileId, 'profile-1');
    });

    it('falls back to parsed values when stored values are missing, blank, or non-strings', () => {
      const parsed = {
        accessToken: '  blob-access  ',
        refreshToken: '  blob-refresh  ',
        cert: '  blob-cert  ',
        qrCert: '  blob-qr  ',
        device: '  IOSIPAD  ',
        deviceProfileId: '  ipad-profile  ',
      };

      const merged = bot.mergeCredentialPayload(parsed, {
        refreshToken: '   ',
        cert: '',
        qrCert: 42,
      });
      assert.equal(merged.accessToken, 'blob-access');
      assert.equal(merged.refreshToken, 'blob-refresh');
      assert.equal(merged.cert, 'blob-cert');
      assert.equal(merged.qrCert, 'blob-qr');
      assert.equal(merged.device, 'IOSIPAD');
      assert.equal(merged.deviceProfileId, 'ipad-profile');

      const blank = bot.mergeCredentialPayload(
        { accessToken: '   ', refreshToken: 7, cert: '  ', qrCert: '', device: '   ', deviceProfileId: null },
        { refreshToken: ' ', cert: '\n\t', qrCert: '' }
      );
      assert.equal(blank.accessToken, '');
      assert.equal(blank.refreshToken, '');
      assert.equal(blank.cert, '');
      assert.equal(blank.qrCert, '');
      assert.equal(blank.device, undefined);
      assert.equal(blank.deviceProfileId, undefined);

      const storedOnly = bot.mergeCredentialPayload(
        {},
        { refreshToken: '  stored-refresh  ', cert: ' stored-cert ', qrCert: ' stored-qr ', expire: 99 }
      );
      assert.equal(storedOnly.accessToken, '');
      assert.equal(storedOnly.refreshToken, 'stored-refresh');
      assert.equal(storedOnly.cert, 'stored-cert');
      assert.equal(storedOnly.qrCert, 'stored-qr');
      assert.equal(storedOnly.expire, 99);
    });

    it('uses the first finite numeric expire (stored before parsed) and undefined otherwise', () => {
      assert.equal(bot.mergeCredentialPayload({ expire: 111 }, { expire: 222 }).expire, 222);
      assert.equal(bot.mergeCredentialPayload({ expire: 111 }, { expire: 0 }).expire, 0);
      assert.equal(bot.mergeCredentialPayload({ expire: 111 }, { expire: 222.5 }).expire, 222.5);
      assert.equal(bot.mergeCredentialPayload({ expire: 111 }, {}).expire, 111);
      assert.equal(bot.mergeCredentialPayload({ expire: 111 }, { expire: null }).expire, 111);
      assert.equal(bot.mergeCredentialPayload({ expire: 111 }, { expire: NaN }).expire, 111);
      assert.equal(bot.mergeCredentialPayload({ expire: 111 }, { expire: Infinity }).expire, 111);
      assert.equal(bot.mergeCredentialPayload({ expire: 111 }, { expire: -Infinity }).expire, 111);
      assert.equal(bot.mergeCredentialPayload({ expire: 111 }, { expire: '222' }).expire, 111);
      assert.equal(bot.mergeCredentialPayload({ expire: '111' }, {}).expire, undefined);
      assert.equal(bot.mergeCredentialPayload({ expire: Infinity }, { expire: NaN }).expire, undefined);
      assert.equal(bot.mergeCredentialPayload({}, { expire: 42 }).expire, 42);
      assert.equal(bot.mergeCredentialPayload({}, {}).expire, undefined);
    });

    it('does not mutate inputs and tolerates null, undefined, or empty objects', () => {
      const parsed = Object.freeze({
        accessToken: '  access  ',
        refreshToken: ' blob-refresh ',
        expire: 111,
        cert: ' blob-cert ',
        qrCert: ' blob-qr ',
        device: ' DESKTOPMAC ',
        deviceProfileId: ' mac-profile ',
      });
      const stored = Object.freeze({
        refreshToken: ' stored-refresh ',
        expire: 222,
        cert: ' stored-cert ',
        qrCert: ' stored-qr ',
      });
      const parsedSnapshot = { ...parsed };
      const storedSnapshot = { ...stored };

      const merged = bot.mergeCredentialPayload(parsed, stored);
      assert.deepEqual(parsed, parsedSnapshot);
      assert.deepEqual(stored, storedSnapshot);
      assert.equal(merged.accessToken, 'access');
      assert.equal(merged.refreshToken, 'stored-refresh');
      assert.equal(merged.expire, 222);
      assert.equal(merged.cert, 'stored-cert');
      assert.equal(merged.qrCert, 'stored-qr');

      const emptyResults = [
        bot.mergeCredentialPayload(null, null),
        bot.mergeCredentialPayload(undefined, undefined),
        bot.mergeCredentialPayload(null, undefined),
        bot.mergeCredentialPayload({}, {}),
      ];
      for (const result of emptyResults) {
        assert.equal(result.accessToken, '');
        assert.equal(result.refreshToken, '');
        assert.equal(result.cert, '');
        assert.equal(result.qrCert, '');
        assert.equal(result.expire, undefined);
        assert.equal(result.device, undefined);
        assert.equal(result.deviceProfileId, undefined);
      }

      const storedOnly = bot.mergeCredentialPayload(null, { refreshToken: ' stored-refresh ', expire: 77 });
      assert.equal(storedOnly.accessToken, '');
      assert.equal(storedOnly.refreshToken, 'stored-refresh');
      assert.equal(storedOnly.expire, 77);

      const parsedOnly = bot.mergeCredentialPayload({ accessToken: ' only-access ', device: ' IOSIPAD ' }, null);
      assert.equal(parsedOnly.accessToken, 'only-access');
      assert.equal(parsedOnly.device, 'IOSIPAD');
      assert.equal(parsedOnly.refreshToken, '');
    });
  });

  describe('error classifiers and QR restriction backoff', () => {
    it('isCredentialRevokedError matches only revoked-device / logged-out markers', () => {
      const truthy = [
        new Error('NOT_AUTHORIZED_DEVICE'),
        new Error('Request failed: {"code":"V3_TOKEN_CLIENT_LOGGED_OUT"}'),
        'NOT_AUTHORIZED_DEVICE',
        'V3_TOKEN_CLIENT_LOGGED_OUT',
        { message: 'prefix NOT_AUTHORIZED_DEVICE suffix' },
        { code: 'NOT_AUTHORIZED_DEVICE' },
        { code: 'V3_TOKEN_CLIENT_LOGGED_OUT', message: '' },
      ];
      for (const error of truthy) {
        assert.equal(
          bot.isCredentialRevokedError(error),
          true,
          `expected revoked=true for ${describeInput(error)}`
        );
      }

      const falsy = [
        new Error('token expired'),
        'token expired',
        '401',
        new Error('request failed with status 401'),
        new Error('request timeout'),
        'network error ECONNRESET',
        new Error('MUST_REFRESH_V3_TOKEN'),
        'MUST_REFRESH_V3_TOKEN',
        { code: 'MUST_REFRESH_V3_TOKEN' },
        new Error('qrCodeLoginV2ForSecure failed'),
        new Error('E2EE_GROUP_TOO_MANY_MEMBERS'),
      ];
      for (const error of falsy) {
        assert.equal(
          bot.isCredentialRevokedError(error),
          false,
          `expected revoked=false for ${describeInput(error)}`
        );
      }
    });

    it('isQrIdentityRestrictionError matches restriction markers and not every qrCodeLoginV2ForSecure failure', () => {
      const realSample = 'Request internal failed, qrCodeLoginV2ForSecure(/acct/lgn/sq/v1) -> {"code":"E2EE_GROUP_TOO_MANY_MEMBERS","reason":"本人確認が一時的にできません。\\nしばらくしてからもう一度お試しください。"}';

      const truthy = [
        new Error(realSample),
        realSample,
        new Error('E2EE_GROUP_TOO_MANY_MEMBERS'),
        '本人確認が一時的にできません',
        { message: realSample },
      ];
      for (const error of truthy) {
        assert.equal(
          bot.isQrIdentityRestrictionError(error),
          true,
          `expected qr restriction=true for ${describeInput(error)}`
        );
      }

      const falsy = [
        'Request internal failed, qrCodeLoginV2ForSecure(/acct/lgn/sq/v1) -> {"code":"NOT_AUTHORIZED_DEVICE"}',
        new Error('Request internal failed, qrCodeLoginV2ForSecure(/acct/lgn/sq/v1) -> {"code":"NOT_AUTHORIZED_DEVICE","message":"blocked"}'),
        new Error('Request internal failed, qrCodeLoginV2ForSecure(/acct/lgn/sq/v1) -> status 410'),
        new Error('qrCodeLoginV2ForSecure(/acct/lgn/sq/v1) failed with HTTP 404'),
        { status: 410, message: 'Request internal failed, qrCodeLoginV2ForSecure(/acct/lgn/sq/v1)' },
        { status: 404, message: 'Not Found' },
        new Error('network error ETIMEDOUT while calling qrCodeLoginV2ForSecure'),
        new Error('MUST_REFRESH_V3_TOKEN'),
        'qrCodeLoginV2ForSecure',
      ];
      for (const error of falsy) {
        assert.equal(
          bot.isQrIdentityRestrictionError(error),
          false,
          `expected qr restriction=false for ${describeInput(error)}`
        );
      }
    });

    it('getQrRestrictionBackoffMinutes follows 15/30/60/120 with a 120 cap and treats invalid failures as 1', () => {
      for (const failures of [1, 0, -1, -10, NaN, 1.5, 2.5, undefined, null]) {
        assert.equal(
          bot.getQrRestrictionBackoffMinutes(failures),
          15,
          `failures=${String(failures)} should behave like 1 failure`
        );
      }
      assert.equal(bot.getQrRestrictionBackoffMinutes(2), 30);
      assert.equal(bot.getQrRestrictionBackoffMinutes(3), 60);
      assert.equal(bot.getQrRestrictionBackoffMinutes(4), 120);
      assert.equal(bot.getQrRestrictionBackoffMinutes(5), 120);
      assert.equal(bot.getQrRestrictionBackoffMinutes(6), 120);
      assert.equal(bot.getQrRestrictionBackoffMinutes(10), 120);
      assert.equal(bot.getQrRestrictionBackoffMinutes(1000), 120);
    });
  });
});
