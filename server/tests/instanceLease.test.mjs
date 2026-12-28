import { after, afterEach, before, beforeEach, describe, it } from 'node:test';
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

const ENV_KEYS = [
  'SECONDARY_BOT_SETTINGS_PATH',
  'SECONDARY_BOT_DB_PATH',
  'BRIDGE_REMOTE_SETTINGS_URL',
  'BRIDGE_REMOTE_SETTINGS_TOKEN',
];
const originalEnv = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));

let tmpDir;
let config;
let lease;

describe('server/instanceLease.js cross-instance lease', () => {
  before(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'morrow-instance-lease-'));
    process.env.SECONDARY_BOT_SETTINGS_PATH = path.join(tmpDir, 'settings.json');
    process.env.SECONDARY_BOT_DB_PATH = path.join(tmpDir, 'database.sqlite');
    // Keep this suite strictly local: never touch remote settings or LINE APIs.
    delete process.env.BRIDGE_REMOTE_SETTINGS_URL;
    delete process.env.BRIDGE_REMOTE_SETTINGS_TOKEN;
    for (const modPath of [CONFIG_PATH, LEASE_PATH]) {
      delete require.cache[require.resolve(modPath)];
    }
    config = require(CONFIG_PATH);
    lease = require(LEASE_PATH);
  });

  beforeEach(async () => {
    lease.setInstanceLeaseLostHandler(null);
    lease.stopInstanceLeaseRenewal();
    await lease.releaseInstanceLease();
    await config.setSetting(lease.LEASE_KEY, '');
  });

  afterEach(async () => {
    lease.setInstanceLeaseLostHandler(null);
    await lease.releaseInstanceLease();
    lease.stopInstanceLeaseRenewal();
  });

  after(() => {
    try {
      lease?.stopInstanceLeaseRenewal?.();
      lease?.setInstanceLeaseLostHandler?.(null);
      config?.closeSqliteDb?.();
    } catch {
      /* ignore cleanup errors */
    }
    for (const key of ENV_KEYS) {
      if (originalEnv[key] === undefined) delete process.env[key];
      else process.env[key] = originalEnv[key];
    }
    if (tmpDir) fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('exports the lease constants, acquires, and reports ownership', async () => {
    assert.equal(lease.LEASE_KEY, 'secondary_bot_instance_lease');
    assert.equal(lease.LEASE_TTL_MS, 60_000);
    assert.equal(lease.LEASE_RENEW_MS, 20_000);

    const id = lease.getInstanceId();
    assert.equal(typeof id, 'string');
    assert.ok(id.length > 0);
    assert.equal(lease.getInstanceId(), id, 'instance id is stable per process');

    const now = Date.now();
    assert.equal(await lease.acquireInstanceLease({ now, verifyDelayMs: 0 }), true);

    const state = lease.getInstanceLeaseState();
    assert.equal(state.owner, id);
    assert.equal(state.acquired, true);
    assert.equal(state.lost, false);
    assert.equal(state.expiresAt, now + lease.LEASE_TTL_MS);
    assert.equal(lease.isInstanceLeaseOwner(now + 1), true);
    assert.equal(lease.isInstanceLeaseOwner(now + lease.LEASE_TTL_MS), false);

    const raw = await config.getSetting(lease.LEASE_KEY);
    assert.deepEqual(JSON.parse(raw), {
      owner: id,
      expiresAt: now + lease.LEASE_TTL_MS,
    });
  });

  it('shares one in-flight acquisition between concurrent callers', async () => {
    const originalSetSetting = config.setSetting;
    let writes = 0;
    config.setSetting = async (...args) => {
      writes += 1;
      return originalSetSetting.apply(config, args);
    };
    try {
      const results = await Promise.all([
        lease.acquireInstanceLease({ verifyDelayMs: 0 }),
        lease.acquireInstanceLease({ verifyDelayMs: 0 }),
        lease.acquireInstanceLease({ verifyDelayMs: 0 }),
      ]);
      assert.deepEqual(results, [true, true, true]);
      assert.equal(writes, 1, 'concurrent acquire callers must share one write');
    } finally {
      config.setSetting = originalSetSetting;
      await lease.releaseInstanceLease();
    }
  });

  it('refuses to acquire while another instance holds an unexpired lease, without writing', async () => {
    const now = Date.now();
    const otherLease = JSON.stringify({ owner: 'other-instance', expiresAt: now + 30_000 });
    await config.setSetting(lease.LEASE_KEY, otherLease);

    const originalSetSetting = config.setSetting;
    let writes = 0;
    config.setSetting = async (...args) => {
      writes += 1;
      return originalSetSetting.apply(config, args);
    };
    try {
      assert.equal(await lease.acquireInstanceLease({ now, verifyDelayMs: 0 }), false);
      assert.equal(writes, 0, 'a denied acquire must not write the lease');
    } finally {
      config.setSetting = originalSetSetting;
    }
    assert.equal(await config.getSetting(lease.LEASE_KEY), otherLease);
    assert.equal(lease.isInstanceLeaseOwner(now), false);
    assert.equal(lease.getInstanceLeaseState().acquired, false);
  });

  it('renews the lease with a fresh expiry', async () => {
    const now = Date.now();
    assert.equal(await lease.acquireInstanceLease({ now, verifyDelayMs: 0 }), true);

    const renewNow = now + 20_000;
    assert.equal(await lease.renewInstanceLease({ now: renewNow }), true);
    const state = lease.getInstanceLeaseState();
    assert.equal(state.expiresAt, renewNow + lease.LEASE_TTL_MS);
    assert.equal(lease.isInstanceLeaseOwner(renewNow + 1), true);
    assert.deepEqual(JSON.parse(await config.getSetting(lease.LEASE_KEY)), {
      owner: lease.getInstanceId(),
      expiresAt: renewNow + lease.LEASE_TTL_MS,
    });
  });

  it('stops renewal and notifies loss instead of silently re-acquiring after local expiry', async () => {
    const now = Date.now();
    assert.equal(await lease.acquireInstanceLease({ now, verifyDelayMs: 0 }), true);
    const storedLease = await config.getSetting(lease.LEASE_KEY);

    let lostCalls = 0;
    lease.setInstanceLeaseLostHandler(() => {
      lostCalls += 1;
    });
    try {
      assert.equal(await lease.renewInstanceLease({ now: now + lease.LEASE_TTL_MS + 1 }), false);
    } finally {
      lease.setInstanceLeaseLostHandler(null);
    }
    assert.equal(lostCalls, 1, 'local expiry must notify the lost handler once');
    const state = lease.getInstanceLeaseState();
    assert.equal(state.lost, true);
    assert.equal(state.acquired, false);
    assert.equal(
      await config.getSetting(lease.LEASE_KEY),
      storedLease,
      'an expired renewal must not write a new lease without acquisition verification'
    );
    assert.equal(lease.isInstanceLeaseOwner(now + lease.LEASE_TTL_MS + 1), false);
  });

  it('release waits for an in-flight renewal so it cannot resurrect the lease', async () => {
    const now = Date.now();
    assert.equal(await lease.acquireInstanceLease({ now, verifyDelayMs: 0 }), true);
    const originalSetSetting = config.setSetting;
    let markRenewPutStarted;
    const renewPutStarted = new Promise((resolve) => {
      markRenewPutStarted = resolve;
    });
    config.setSetting = async (key, value, options) => {
      // Delay only the renewal's lease write, not the release clear (which has options.owner).
      if (key === lease.LEASE_KEY && String(value) !== '' && !options) {
        markRenewPutStarted();
        await new Promise((resolve) => setTimeout(resolve, 60));
      }
      return originalSetSetting.call(config, key, value, options);
    };
    try {
      const renewPromise = lease.renewInstanceLease({ now: now + 1_000 });
      await renewPutStarted;
      const releasePromise = lease.releaseInstanceLease();
      const [releaseOk, renewOk] = await Promise.all([releasePromise, renewPromise]);
      assert.equal(releaseOk, true);
      assert.equal(renewOk, false, 'a renewal must not report success after release started');
    } finally {
      config.setSetting = originalSetSetting;
    }
    assert.equal(
      await config.getSetting(lease.LEASE_KEY),
      '',
      'the delayed renewal write must land before the release clear, not after'
    );
    assert.equal(lease.isInstanceLeaseOwner(now + 2_000), false);
  });

  it('treats a 409 lease conflict as a lost race instead of an error', async () => {
    const now = Date.now();
    const originalSetSetting = config.setSetting;
    const conflict = () =>
      Object.assign(new Error('HTTP 409'), { status: 409, code: 'LEASE_CONFLICT' });

    // Acquire: the conditional write lost to another instance.
    config.setSetting = async (key, value, options) => {
      if (key === lease.LEASE_KEY && String(value) !== '') throw conflict();
      return originalSetSetting.call(config, key, value, options);
    };
    try {
      assert.equal(await lease.acquireInstanceLease({ now, verifyDelayMs: 0 }), false);
    } finally {
      config.setSetting = originalSetSetting;
    }
    assert.equal(lease.getInstanceLeaseState().acquired, false);

    // Acquire for real, then renewal loses the lease to another instance.
    assert.equal(await lease.acquireInstanceLease({ now, verifyDelayMs: 0 }), true);
    let lostCalls = 0;
    lease.setInstanceLeaseLostHandler(() => {
      lostCalls += 1;
    });
    config.setSetting = async (key, value, options) => {
      if (key === lease.LEASE_KEY && String(value) !== '') throw conflict();
      return originalSetSetting.call(config, key, value, options);
    };
    try {
      assert.equal(await lease.renewInstanceLease({ now: now + 1_000 }), false);
    } finally {
      config.setSetting = originalSetSetting;
      lease.setInstanceLeaseLostHandler(null);
    }
    assert.equal(lostCalls, 1);
    assert.equal(lease.getInstanceLeaseState().lost, true);

    // Release losing the conditional clear does not report failure or throw.
    await config.setSetting(lease.LEASE_KEY, '');
    assert.equal(await lease.acquireInstanceLease({ now, verifyDelayMs: 0 }), true);
    config.setSetting = async (key, value, options) => {
      if (key === lease.LEASE_KEY && String(value) === '' && options) throw conflict();
      return originalSetSetting.call(config, key, value, options);
    };
    try {
      assert.equal(await lease.releaseInstanceLease(), true);
    } finally {
      config.setSetting = originalSetSetting;
    }
    assert.equal(lease.getInstanceLeaseState().acquired, false);
  });

  it('detects takeover on renew, calls the lost handler once, and release leaves the new owner intact', async () => {
    const now = Date.now();
    assert.equal(await lease.acquireInstanceLease({ now, verifyDelayMs: 0 }), true);

    let lostCalls = 0;
    lease.setInstanceLeaseLostHandler(() => {
      lostCalls += 1;
    });

    const takeoverLease = JSON.stringify({
      owner: 'other-instance',
      expiresAt: now + 90_000,
    });
    await config.setSetting(lease.LEASE_KEY, takeoverLease);

    assert.equal(await lease.renewInstanceLease({ now: now + 1 }), false);
    assert.equal(lostCalls, 1);
    const state = lease.getInstanceLeaseState();
    assert.equal(state.owner, 'other-instance');
    assert.equal(state.acquired, false);
    assert.equal(state.lost, true);
    assert.equal(lease.isInstanceLeaseOwner(now + 1), false);

    // Renewing again after loss stays false and does not re-notify.
    assert.equal(await lease.renewInstanceLease({ now: now + 2 }), false);
    assert.equal(lostCalls, 1);

    // Release after a loss must not overwrite the new owner's lease or call the handler.
    await lease.releaseInstanceLease();
    assert.equal(await config.getSetting(lease.LEASE_KEY), takeoverLease);
    assert.equal(lostCalls, 1);
    assert.deepEqual(lease.getInstanceLeaseState(), {
      owner: null,
      expiresAt: 0,
      acquired: false,
      lost: false,
    });

    // Once the key is cleared, acquisition succeeds again.
    await config.setSetting(lease.LEASE_KEY, '');
    assert.equal(await lease.acquireInstanceLease({ now: now + 3, verifyDelayMs: 0 }), true);
  });

  it('release never clears a lease another instance acquired after an unverified write', async () => {
    const now = Date.now();
    // Simulate our lease write landing but the verification read failing.
    const originalGetSetting = config.getSetting;
    let reads = 0;
    config.getSetting = async (...args) => {
      reads += 1;
      if (reads === 2) throw new Error('verify read failed');
      return originalGetSetting.apply(config, args);
    };
    try {
      assert.equal(await lease.acquireInstanceLease({ now, verifyDelayMs: 0 }), false);
    } finally {
      config.getSetting = originalGetSetting;
    }
    assert.equal(lease.isInstanceLeaseOwner(now + 1), false);

    // Another instance wins the race and writes its own lease.
    const winnerLease = JSON.stringify({
      owner: 'winner-instance',
      expiresAt: now + 30_000,
    });
    await config.setSetting(lease.LEASE_KEY, winnerLease);

    // Our shutdown release must re-read and leave the winner's lease intact.
    await lease.releaseInstanceLease();
    assert.equal(await config.getSetting(lease.LEASE_KEY), winnerLease);
  });

  it('release skips clearing while its lease write is still pending remotely', async () => {
    const now = Date.now();
    assert.equal(await lease.acquireInstanceLease({ now, verifyDelayMs: 0 }), true);
    const selfLease = await config.getSetting(lease.LEASE_KEY);

    const originalHasPending = config.hasPendingSettingWrite;
    const originalFlush = config.flushPendingSetting;
    config.hasPendingSettingWrite = (key) => key === lease.LEASE_KEY;
    config.flushPendingSetting = async () => false;
    try {
      assert.equal(await lease.releaseInstanceLease(), false);
      assert.equal(
        await config.getSetting(lease.LEASE_KEY),
        selfLease,
        'an unconfirmed local lease write must not be used to clear the remote key'
      );
    } finally {
      config.hasPendingSettingWrite = originalHasPending;
      config.flushPendingSetting = originalFlush;
    }
  });

  it('release does not write across an already-expired own lease boundary', async () => {
    const now = Date.now();
    assert.equal(await lease.acquireInstanceLease({ now, verifyDelayMs: 0 }), true);
    // Simulate the lease reaching its TTL before shutdown release runs.
    const expiredSelfLease = JSON.stringify({
      owner: lease.getInstanceId(),
      expiresAt: now - 1,
    });
    await config.setSetting(lease.LEASE_KEY, expiredSelfLease);

    assert.equal(await lease.releaseInstanceLease(), true);
    assert.equal(
      await config.getSetting(lease.LEASE_KEY),
      expiredSelfLease,
      'an expired lease is already free; release must not race a new owner at the TTL boundary'
    );
  });

  it('release reports failure when clearing the key cannot be persisted', async () => {
    const now = Date.now();
    assert.equal(await lease.acquireInstanceLease({ now, verifyDelayMs: 0 }), true);
    const selfLease = await config.getSetting(lease.LEASE_KEY);

    const originalSetSetting = config.setSetting;
    const originalHasPending = config.hasPendingSettingWrite;
    let pendingClear = false;
    config.setSetting = async (key, value, ...rest) => {
      if (key === lease.LEASE_KEY && String(value) === '') {
        pendingClear = true;
        return undefined;
      }
      return originalSetSetting.call(config, key, value, ...rest);
    };
    config.hasPendingSettingWrite = (key) => pendingClear && key === lease.LEASE_KEY;
    try {
      assert.equal(await lease.releaseInstanceLease(), false);
      assert.equal(await config.getSetting(lease.LEASE_KEY), selfLease);
    } finally {
      config.setSetting = originalSetSetting;
      config.hasPendingSettingWrite = originalHasPending;
      await config.setSetting(lease.LEASE_KEY, '');
    }
  });

  it('releases ownership by clearing the key and can acquire again immediately', async () => {
    const now = Date.now();
    let lostCalls = 0;
    lease.setInstanceLeaseLostHandler(() => {
      lostCalls += 1;
    });

    assert.equal(await lease.acquireInstanceLease({ now, verifyDelayMs: 0 }), true);
    assert.equal(await lease.releaseInstanceLease(), true);
    assert.equal(await config.getSetting(lease.LEASE_KEY), '');
    assert.equal(lostCalls, 0, 'release must not invoke the lost handler');
    assert.equal(lease.isInstanceLeaseOwner(now + 1), false);
    assert.deepEqual(lease.getInstanceLeaseState(), {
      owner: null,
      expiresAt: 0,
      acquired: false,
      lost: false,
    });

    assert.equal(await lease.acquireInstanceLease({ now: now + 10, verifyDelayMs: 0 }), true);
  });

  it('treats an expired lease from another owner as free', async () => {
    const now = Date.now();
    await config.setSetting(
      lease.LEASE_KEY,
      JSON.stringify({ owner: 'old-instance', expiresAt: now - 1 })
    );

    assert.equal(await lease.acquireInstanceLease({ now, verifyDelayMs: 0 }), true);
    assert.deepEqual(JSON.parse(await config.getSetting(lease.LEASE_KEY)), {
      owner: lease.getInstanceId(),
      expiresAt: now + lease.LEASE_TTL_MS,
    });
  });

  it('treats empty and malformed lease values as free', async () => {
    const malformedValues = [
      '',
      'not-json',
      '{}',
      '[]',
      'null',
      '{"owner":"","expiresAt":123}',
      '{"owner":"x","expiresAt":"soon"}',
    ];
    for (const raw of malformedValues) {
      await lease.releaseInstanceLease();
      await config.setSetting(lease.LEASE_KEY, raw);
      const now = Date.now();
      assert.equal(
        await lease.acquireInstanceLease({ now, verifyDelayMs: 0 }),
        true,
        `malformed lease ${JSON.stringify(raw)} must be treated as free`
      );
      assert.equal(JSON.parse(await config.getSetting(lease.LEASE_KEY)).owner, lease.getInstanceId());
    }
  });

  it('returns false from renew when not owner and keeps local state through settings failures', async () => {
    assert.equal(await lease.renewInstanceLease(), false);

    const now = Date.now();
    assert.equal(await lease.acquireInstanceLease({ now, verifyDelayMs: 0 }), true);

    let lostCalls = 0;
    lease.setInstanceLeaseLostHandler(() => {
      lostCalls += 1;
    });

    // Read failure: keep local state until expiresAt, no crash, no lost handler.
    const originalGetSetting = config.getSetting;
    config.getSetting = async () => {
      throw new Error('settings store unavailable');
    };
    try {
      assert.equal(await lease.renewInstanceLease({ now: now + 1_000 }), false);
    } finally {
      config.getSetting = originalGetSetting;
    }
    assert.equal(lease.isInstanceLeaseOwner(now + 1_001), true);
    assert.equal(lease.isInstanceLeaseOwner(now + lease.LEASE_TTL_MS + 1), false);
    assert.equal(lostCalls, 0);
    assert.equal(lease.getInstanceLeaseState().acquired, true);
    assert.equal(lease.getInstanceLeaseState().lost, false);

    // Write failure: same, local state is not extended or marked lost.
    const originalSetSetting = config.setSetting;
    config.setSetting = async () => {
      throw new Error('settings store unavailable');
    };
    try {
      assert.equal(await lease.renewInstanceLease({ now: now + 2_000 }), false);
    } finally {
      config.setSetting = originalSetSetting;
    }
    assert.equal(lease.isInstanceLeaseOwner(now + 2_001), true);
    assert.equal(lease.getInstanceLeaseState().lost, false);
    assert.equal(lostCalls, 0);
  });
});
