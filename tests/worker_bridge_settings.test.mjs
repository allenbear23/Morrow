import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { createApp } from '../worker/src/index.ts';
import { LEASE_CONDITIONAL_UPDATE } from '../worker/src/routes/bridgeSettings.ts';
import { createSession } from '../worker/src/security.ts';
import { clearIsolateCache } from '../worker/src/db/cache.ts';
import { invalidateSettingsCache } from '../worker/src/db/repositories.ts';
import { InMemoryD1Database } from './helpers/d1_mock.mjs';

const BRIDGE_TOKEN = 'unit-test-bridge-token-fixture-0123456789';
const BASE_PATH = 'https://morrow.test/api/internal/bridge-settings';

function makeEnv(db, overrides = {}) {
  const basePairs = [
    ['SESSION_' + 'SECRET', 'unit-test-session-fixture-0123456789'],
    ['ADMIN_' + 'KEY', 'unit-test-admin-fixture'],
    ['LINE_CHANNEL_' + 'SECRET', 'unit-test-line-channel-fixture'],
    ['LINE_CHANNEL_ACCESS_' + 'TOKEN', 'unit-test-line-access-fixture'],
    ['LINE_LIFF_' + 'ID', '2011704805-ONtwaq84'],
    ['CLOUDFLARE_TURNSTILE_SITE_' + 'KEY', '1x00000000000000000000AA'],
    ['GEMINI_API_' + 'KEY', 'unit-test-gemini-fixture'],
  ];
  return {
    DB: db,
    ...Object.fromEntries(basePairs),
    SECONDARY_BOT_TOKEN: BRIDGE_TOKEN,
    ...overrides,
  };
}

async function request(app, env, method, key, { token, body } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  const init = { method, headers };
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
    init.body = typeof body === 'string' ? body : JSON.stringify(body);
  }
  return app.fetch(new Request(`${BASE_PATH}/${key}`, init), env);
}

describe('internal bridge settings API', () => {
  let db;
  let env;
  let app;

  beforeEach(() => {
    clearIsolateCache();
    invalidateSettingsCache();
    db = new InMemoryD1Database();
    env = makeEnv(db);
    app = createApp();
  });

  it('rejects missing, wrong, unset-env and admin-session tokens with 401', async () => {
    const missing = await request(app, env, 'GET', 'secondary_bot_token');
    assert.equal(missing.status, 401);
    assert.match(missing.headers.get('cache-control') ?? '', /no-store/);
    const missingBody = await missing.json();
    assert.equal(missingBody.success, false);
    assert.equal(missingBody.code, 'UNAUTHORIZED');

    const wrong = await request(app, env, 'GET', 'secondary_bot_token', {
      token: 'wrong-bridge-token',
    });
    assert.equal(wrong.status, 401);
    assert.equal((await wrong.json()).code, 'UNAUTHORIZED');

    // Env has no SECONDARY_BOT_TOKEN configured at all: fail closed.
    const unsetEnv = makeEnv(db, { SECONDARY_BOT_TOKEN: undefined });
    const unset = await request(app, unsetEnv, 'GET', 'secondary_bot_token', {
      token: BRIDGE_TOKEN,
    });
    assert.equal(unset.status, 401);

    // A valid admin session token must not unlock the bridge API.
    const admin = await createSession(env, {
      userId: 'admin_bridge_settings_test',
      displayName: 'Admin',
      isAdmin: true,
    });
    const adminRes = await request(app, env, 'GET', 'secondary_bot_token', {
      token: admin.token,
    });
    assert.equal(adminRes.status, 401);
    const adminBody = await adminRes.json();
    assert.equal(adminBody.code, 'UNAUTHORIZED');
    assert.ok(!JSON.stringify(adminBody).includes(admin.token));
    assert.ok(!JSON.stringify(adminBody).includes(BRIDGE_TOKEN));

    // Unauthorized PUTs are rejected before any validation or D1 write.
    const writesBefore = db.writes;
    const putRes = await request(app, env, 'PUT', 'secondary_bot_token', {
      body: { value: 'should-not-be-written' },
    });
    assert.equal(putRes.status, 401);
    assert.equal(db.writes, writesBefore);
    assert.equal(db.tables.bridge_settings.has('secondary_bot_token'), false);
  });

  it('stores, reads and overwrites bridge_settings values', async () => {
    const put = await request(app, env, 'PUT', 'secondary_bot_token', {
      token: BRIDGE_TOKEN,
      body: { value: 'line-credential-1' },
    });
    assert.equal(put.status, 200);
    assert.match(put.headers.get('cache-control') ?? '', /no-store/);
    const putBody = await put.json();
    assert.deepEqual(putBody, {
      success: true,
      data: { key: 'secondary_bot_token' },
    });
    // The PUT response must never echo the stored value back.
    assert.equal(JSON.stringify(putBody).includes('line-credential-1'), false);
    const stored1 = db.tables.bridge_settings.get('secondary_bot_token');
    assert.match(stored1 ?? '', /^enc:v1:[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
    assert.equal(stored1?.includes('line-credential-1'), false);
    // Secrets must never be written into the legacy settings table.
    assert.equal(db.tables.settings.get('secondary_bot_token'), '');

    const get = await request(app, env, 'GET', 'secondary_bot_token', {
      token: BRIDGE_TOKEN,
    });
    assert.equal(get.status, 200);
    assert.match(get.headers.get('cache-control') ?? '', /no-store/);
    assert.deepEqual(await get.json(), {
      success: true,
      data: { key: 'secondary_bot_token', value: 'line-credential-1' },
    });

    const overwrite = await request(app, env, 'PUT', 'secondary_bot_token', {
      token: BRIDGE_TOKEN,
      body: { value: 'line-credential-2' },
    });
    assert.equal(overwrite.status, 200);
    const stored2 = db.tables.bridge_settings.get('secondary_bot_token');
    assert.match(stored2 ?? '', /^enc:v1:[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
    assert.notEqual(stored2, stored1);
    const after = await request(app, env, 'GET', 'secondary_bot_token', {
      token: BRIDGE_TOKEN,
    });
    assert.equal((await after.json()).data.value, 'line-credential-2');

    // Backwards compatibility: legacy plaintext rows in D1 still read back transparently.
    db.tables.bridge_settings.set('secondary_bot_token', 'legacy-plaintext-token');
    const legacyGet = await request(app, env, 'GET', 'secondary_bot_token', {
      token: BRIDGE_TOKEN,
    });
    assert.equal(legacyGet.status, 200);
    assert.equal((await legacyGet.json()).data.value, 'legacy-plaintext-token');

    // A known key with no stored row returns value: null.
    const missingRow = await request(app, env, 'GET', 'secondary_bot_risk_patterns', {
      token: BRIDGE_TOKEN,
    });
    assert.equal(missingRow.status, 200);
    assert.deepEqual(await missingRow.json(), {
      success: true,
      data: { key: 'secondary_bot_risk_patterns', value: null },
    });

    // QR restriction cooldown timestamp is persisted across Render restarts.
    const putRestriction = await request(app, env, 'PUT', 'secondary_bot_qr_restricted_until', {
      token: BRIDGE_TOKEN,
      body: { value: '1790000000000' },
    });
    assert.equal(putRestriction.status, 200);
    assert.equal(db.tables.bridge_settings.get('secondary_bot_qr_restricted_until'), '1790000000000');
    const getRestriction = await request(app, env, 'GET', 'secondary_bot_qr_restricted_until', {
      token: BRIDGE_TOKEN,
    });
    assert.equal(getRestriction.status, 200);
    assert.deepEqual(await getRestriction.json(), {
      success: true,
      data: { key: 'secondary_bot_qr_restricted_until', value: '1790000000000' },
    });

    // Clearing the cooldown stores an empty string and reads back as ''.
    const clearRestriction = await request(app, env, 'PUT', 'secondary_bot_qr_restricted_until', {
      token: BRIDGE_TOKEN,
      body: { value: '' },
    });
    assert.equal(clearRestriction.status, 200);
    assert.equal(db.tables.bridge_settings.get('secondary_bot_qr_restricted_until'), '');
    const getClearedRestriction = await request(app, env, 'GET', 'secondary_bot_qr_restricted_until', {
      token: BRIDGE_TOKEN,
    });
    assert.equal(getClearedRestriction.status, 200);
    assert.deepEqual(await getClearedRestriction.json(), {
      success: true,
      data: { key: 'secondary_bot_qr_restricted_until', value: '' },
    });
  });

  it('mirrors settings keys read-only and never writes them', async () => {
    db.tables.settings.set('secondary_bot_enabled', '1');
    db.tables.settings.set('line_group_id', 'C_MIRROR_GROUP');

    const enabled = await request(app, env, 'GET', 'secondary_bot_enabled', {
      token: BRIDGE_TOKEN,
    });
    assert.equal(enabled.status, 200);
    assert.deepEqual(await enabled.json(), {
      success: true,
      data: { key: 'secondary_bot_enabled', value: '1' },
    });

    const group = await request(app, env, 'GET', 'line_group_id', {
      token: BRIDGE_TOKEN,
    });
    assert.equal(group.status, 200);
    assert.equal((await group.json()).data.value, 'C_MIRROR_GROUP');

    const writesBefore = db.writes;
    const putEnabled = await request(app, env, 'PUT', 'secondary_bot_enabled', {
      token: BRIDGE_TOKEN,
      body: { value: '0' },
    });
    assert.equal(putEnabled.status, 400);
    assert.equal((await putEnabled.json()).code, 'READ_ONLY_KEY');

    const putGroup = await request(app, env, 'PUT', 'line_group_id', {
      token: BRIDGE_TOKEN,
      body: { value: 'C_OTHER_GROUP' },
    });
    assert.equal(putGroup.status, 400);
    assert.equal((await putGroup.json()).code, 'READ_ONLY_KEY');

    assert.equal(db.writes, writesBefore);
    assert.equal(db.tables.settings.get('secondary_bot_enabled'), '1');
    assert.equal(db.tables.settings.get('line_group_id'), 'C_MIRROR_GROUP');
    assert.equal(db.tables.bridge_settings.has('secondary_bot_enabled'), false);
    assert.equal(db.tables.bridge_settings.has('line_group_id'), false);
  });

  it('validates key allowlist and value shape without echoing the body', async () => {
    const unknownGet = await request(app, env, 'GET', 'some_other_key', {
      token: BRIDGE_TOKEN,
    });
    assert.equal(unknownGet.status, 400);
    assert.equal((await unknownGet.json()).code, 'VALIDATION_ERROR');

    const unknownPut = await request(app, env, 'PUT', 'some_other_key', {
      token: BRIDGE_TOKEN,
      body: { value: 'x' },
    });
    assert.equal(unknownPut.status, 400);
    assert.equal((await unknownPut.json()).code, 'VALIDATION_ERROR');

    // Unknown keys next to the QR cooldown key stay rejected by the allowlist.
    const unknownQrGet = await request(app, env, 'GET', 'secondary_bot_qr_restricted_until_extra', {
      token: BRIDGE_TOKEN,
    });
    assert.equal(unknownQrGet.status, 400);
    assert.equal((await unknownQrGet.json()).code, 'VALIDATION_ERROR');
    const unknownQrPut = await request(app, env, 'PUT', 'secondary_bot_qr_restricted_until_extra', {
      token: BRIDGE_TOKEN,
      body: { value: 'x' },
    });
    assert.equal(unknownQrPut.status, 400);
    assert.equal((await unknownQrPut.json()).code, 'VALIDATION_ERROR');

    const badBodies = [
      '{}',
      '{',
      'null',
      '[]',
      { value: 123 },
      { value: null },
      { value: ['x'] },
      { value: { nested: true } },
    ];
    for (const body of badBodies) {
      const res = await request(app, env, 'PUT', 'secondary_bot_storage', {
        token: BRIDGE_TOKEN,
        body,
      });
      assert.equal(res.status, 400, `body ${JSON.stringify(body)} should be rejected`);
      assert.equal((await res.json()).code, 'VALIDATION_ERROR');
    }

    const tooLong = 'x'.repeat(65537);
    const longRes = await request(app, env, 'PUT', 'secondary_bot_storage', {
      token: BRIDGE_TOKEN,
      body: { value: tooLong },
    });
    assert.equal(longRes.status, 400);
    const longText = await longRes.text();
    assert.equal(JSON.parse(longText).code, 'VALIDATION_ERROR');
    assert.ok(!longText.includes('xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx'));

    // The same 65536-character limit applies to the QR cooldown key.
    const tooLongRestriction = await request(app, env, 'PUT', 'secondary_bot_qr_restricted_until', {
      token: BRIDGE_TOKEN,
      body: { value: tooLong },
    });
    assert.equal(tooLongRestriction.status, 400);
    const tooLongRestrictionText = await tooLongRestriction.text();
    assert.equal(JSON.parse(tooLongRestrictionText).code, 'VALIDATION_ERROR');
    assert.ok(!tooLongRestrictionText.includes('xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx'));
    assert.equal(db.tables.bridge_settings.has('secondary_bot_qr_restricted_until'), false);

    // Boundary: exactly 65536 characters is accepted.
    const maxValue = 'y'.repeat(65536);
    const maxRes = await request(app, env, 'PUT', 'secondary_bot_risk_patterns', {
      token: BRIDGE_TOKEN,
      body: { value: maxValue },
    });
    assert.equal(maxRes.status, 200);
    assert.equal(db.tables.bridge_settings.get('secondary_bot_risk_patterns'), maxValue);

    // Nothing from the rejected payloads reached the database.
    assert.equal(db.tables.bridge_settings.has('secondary_bot_storage'), false);
  });

  it('enforces a dedicated 300-request limiter on the bridge settings API', async () => {
    // General API still requires a session.
    const statusRes = await app.fetch(
      new Request('https://morrow.test/api/secondary-bot/status'),
      env
    );
    assert.equal(statusRes.status, 401);
    assert.equal((await statusRes.json()).code, 'UNAUTHORIZED');

    // The bridge route has its own limiter: the first 300 requests in the
    // window succeed and carry RateLimit headers plus no-store.
    for (let i = 0; i < 300; i += 1) {
      const res = await request(app, env, 'GET', 'secondary_bot_token', {
        token: BRIDGE_TOKEN,
      });
      assert.equal(res.status, 200, `request ${i + 1} should be allowed`);
      assert.equal(res.headers.get('ratelimit-limit'), '300');
      assert.match(res.headers.get('cache-control') ?? '', /no-store/);
      await res.arrayBuffer();
    }

    const limited = await request(app, env, 'GET', 'secondary_bot_token', {
      token: BRIDGE_TOKEN,
    });
    assert.equal(limited.status, 429);
    assert.match(limited.headers.get('cache-control') ?? '', /no-store/);
    assert.equal(limited.headers.get('ratelimit-limit'), '300');
    assert.equal(limited.headers.get('ratelimit-remaining'), '0');
    assert.ok(Number(limited.headers.get('ratelimit-reset')) >= 1);
    assert.ok(Number(limited.headers.get('retry-after')) >= 1);
    const limitedBody = await limited.json();
    assert.equal(limitedBody.success, false);
    assert.equal(limitedBody.code, 'RATE_LIMITED');
    assert.match(limitedBody.error, /橋接設定請求過於頻繁/);

    // The general /api/* limiter keeps its own bucket, so the 301 bridge
    // requests above did not consume it: the status route is still a 401.
    const afterStatus = await app.fetch(
      new Request('https://morrow.test/api/secondary-bot/status'),
      env
    );
    assert.equal(afterStatus.status, 401);
    assert.equal((await afterStatus.json()).code, 'UNAUTHORIZED');
  });

  it('rate-limits unauthorized bridge requests before authentication', async () => {
    for (let i = 0; i < 300; i += 1) {
      const res = await request(app, env, 'GET', 'secondary_bot_token');
      assert.equal(res.status, 401, `unauthorized request ${i + 1} should be 401`);
      assert.match(res.headers.get('cache-control') ?? '', /no-store/);
      await res.arrayBuffer();
    }

    const limited = await request(app, env, 'GET', 'secondary_bot_token');
    assert.equal(limited.status, 429);
    assert.match(limited.headers.get('cache-control') ?? '', /no-store/);
    assert.ok(Number(limited.headers.get('retry-after')) >= 1);
    assert.equal((await limited.json()).code, 'RATE_LIMITED');

    // A wrong bearer token is throttled too, and nothing reaches D1.
    const wrong = await request(app, env, 'PUT', 'secondary_bot_token', {
      token: 'wrong-bridge-token',
      body: { value: 'should-not-be-written' },
    });
    assert.equal(wrong.status, 429);
    assert.equal((await wrong.json()).code, 'RATE_LIMITED');
    assert.equal(db.writes, 0);
    assert.equal(db.tables.bridge_settings.has('secondary_bot_token'), false);
  });

  it('ships a bridge_settings migration that works on real SQLite', () => {
    const migration = readFileSync(
      new URL('../migrations/0005_bridge_settings.sql', import.meta.url),
      'utf8'
    );
    const sqlite = new DatabaseSync(':memory:');
    try {
      sqlite.exec(migration);

      const tables = sqlite
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
        .all()
        .map((row) => row.name);
      assert.ok(tables.includes('bridge_settings'));
      // The bridge table is standalone: no settings table is created or needed.
      assert.equal(tables.includes('settings'), false);

      const upsert = sqlite.prepare(
        'INSERT INTO bridge_settings (key, value, updated_at) VALUES (?, ?, CURRENT_TIMESTAMP) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = CURRENT_TIMESTAMP'
      );
      const select = sqlite.prepare(
        'SELECT key, value, updated_at FROM bridge_settings WHERE key = ?'
      );

      upsert.run('secondary_bot_token', 'first-value');
      assert.equal(select.get('secondary_bot_token').value, 'first-value');

      // ON CONFLICT(key) DO UPDATE overwrites in place.
      upsert.run('secondary_bot_token', 'second-value');
      const updated = select.get('secondary_bot_token');
      assert.equal(updated.value, 'second-value');
      assert.equal(typeof updated.updated_at, 'string');
      assert.ok(updated.updated_at.length > 0);

      // The 65536-character API limit fits the TEXT column exactly.
      const maxValue = 'z'.repeat(65536);
      upsert.run('secondary_bot_storage', maxValue);
      const stored = select.get('secondary_bot_storage');
      assert.equal(stored.value.length, 65536);
      assert.equal(stored.value, maxValue);
    } finally {
      sqlite.close();
    }
  });

  it('stores the instance lease as plaintext JSON and keeps unknown keys rejected', async () => {
    const leaseExpiresAt = Date.now() + 60_000;
    const lease = JSON.stringify({ owner: 'instance-abc', expiresAt: leaseExpiresAt });

    const put = await request(app, env, 'PUT', 'secondary_bot_instance_lease', {
      token: BRIDGE_TOKEN,
      body: { value: lease },
    });
    assert.equal(put.status, 200);
    assert.match(put.headers.get('cache-control') ?? '', /no-store/);
    assert.deepEqual(await put.json(), {
      success: true,
      data: { key: 'secondary_bot_instance_lease' },
    });

    // The lease is non-secret coordination data: stored as plaintext JSON, not enc:v1.
    const stored = db.tables.bridge_settings.get('secondary_bot_instance_lease');
    assert.equal(stored, lease);
    assert.equal(stored?.startsWith('enc:v1:'), false);
    assert.deepEqual(JSON.parse(stored), { owner: 'instance-abc', expiresAt: leaseExpiresAt });
    assert.equal(db.tables.settings.has('secondary_bot_instance_lease'), false);

    const get = await request(app, env, 'GET', 'secondary_bot_instance_lease', {
      token: BRIDGE_TOKEN,
    });
    assert.equal(get.status, 200);
    assert.match(get.headers.get('cache-control') ?? '', /no-store/);
    assert.deepEqual(await get.json(), {
      success: true,
      data: { key: 'secondary_bot_instance_lease', value: lease },
    });

    // Releasing the lease stores an empty string and reads back as ''.
    const release = await request(app, env, 'PUT', 'secondary_bot_instance_lease', {
      token: BRIDGE_TOKEN,
      body: { value: '', owner: 'instance-abc' },
    });
    assert.equal(release.status, 200);
    assert.equal(db.tables.bridge_settings.get('secondary_bot_instance_lease'), '');
    const afterRelease = await request(app, env, 'GET', 'secondary_bot_instance_lease', {
      token: BRIDGE_TOKEN,
    });
    assert.deepEqual(await afterRelease.json(), {
      success: true,
      data: { key: 'secondary_bot_instance_lease', value: '' },
    });

    // Bearer auth and the allowlist still apply to the new key and its neighbours.
    const writesBefore = db.writes;
    const unauthorized = await request(app, env, 'PUT', 'secondary_bot_instance_lease', {
      body: { value: lease },
    });
    assert.equal(unauthorized.status, 401);
    assert.equal(db.writes, writesBefore);

    for (const method of ['GET', 'PUT']) {
      const unknown = await request(app, env, method, 'secondary_bot_instance_lease_extra', {
        token: BRIDGE_TOKEN,
        ...(method === 'PUT' ? { body: { value: lease } } : {}),
      });
      assert.equal(unknown.status, 400, `${method} on an unknown key stays rejected`);
      assert.equal((await unknown.json()).code, 'VALIDATION_ERROR');
    }

    const tooLong = await request(app, env, 'PUT', 'secondary_bot_instance_lease', {
      token: BRIDGE_TOKEN,
      body: { value: 'x'.repeat(65537) },
    });
    assert.equal(tooLong.status, 400);
    assert.equal((await tooLong.json()).code, 'VALIDATION_ERROR');
    assert.equal(db.tables.bridge_settings.get('secondary_bot_instance_lease'), '');
  });

  it('applies lease acquire, renew and release atomically', async () => {
    const KEY = 'secondary_bot_instance_lease';
    const now = Date.now();
    const putLease = (body) =>
      request(app, env, 'PUT', KEY, { token: BRIDGE_TOKEN, body });

    // First writer owns the key.
    const first = JSON.stringify({ owner: 'owner-a', expiresAt: now + 60_000 });
    const putA = await putLease({ value: first });
    assert.equal(putA.status, 200);
    assert.equal(db.tables.bridge_settings.get(KEY), first);

    // A different owner cannot overwrite an unexpired lease.
    const second = JSON.stringify({ owner: 'owner-b', expiresAt: now + 60_000 });
    const putB = await putLease({ value: second });
    assert.equal(putB.status, 409);
    assert.equal((await putB.json()).code, 'LEASE_CONFLICT');
    assert.equal(db.tables.bridge_settings.get(KEY), first);

    // The same owner may renew with a later expiry.
    const renewed = JSON.stringify({ owner: 'owner-a', expiresAt: now + 120_000 });
    const renew = await putLease({ value: renewed });
    assert.equal(renew.status, 200);
    assert.equal(db.tables.bridge_settings.get(KEY), renewed);

    // A stale release cannot clear the current owner's lease.
    const staleRelease = await putLease({ value: '', owner: 'owner-b' });
    assert.equal(staleRelease.status, 409);
    assert.equal((await staleRelease.json()).code, 'LEASE_CONFLICT');
    assert.equal(db.tables.bridge_settings.get(KEY), renewed);

    // The owner's release clears it.
    const release = await putLease({ value: '', owner: 'owner-a' });
    assert.equal(release.status, 200);
    assert.equal(db.tables.bridge_settings.get(KEY), '');

    // An expired lease can be taken over atomically.
    db.tables.bridge_settings.set(
      KEY,
      JSON.stringify({ owner: 'owner-old', expiresAt: now - 1 })
    );
    const takeover = JSON.stringify({ owner: 'owner-c', expiresAt: now + 60_000 });
    assert.equal((await putLease({ value: takeover })).status, 200);
    assert.equal(db.tables.bridge_settings.get(KEY), takeover);

    // Malformed values are treated as free.
    db.tables.bridge_settings.set(KEY, 'not-json');
    const afterMalformed = JSON.stringify({ owner: 'owner-d', expiresAt: now + 60_000 });
    assert.equal((await putLease({ value: afterMalformed })).status, 200);
    assert.equal(db.tables.bridge_settings.get(KEY), afterMalformed);
  });

  it('canonicalizes the stored lease owner so a padded owner can renew', async () => {
    const KEY = 'secondary_bot_instance_lease';
    const expiresAt = Date.now() + 60_000;
    const padded = JSON.stringify({ owner: '  owner-pad  ', expiresAt });
    const put = await request(app, env, 'PUT', KEY, {
      token: BRIDGE_TOKEN,
      body: { value: padded },
    });
    assert.equal(put.status, 200);
    assert.equal(
      db.tables.bridge_settings.get(KEY),
      JSON.stringify({ owner: 'owner-pad', expiresAt })
    );

    // The same owner may renew and release using the canonical owner.
    const renewValue = JSON.stringify({ owner: 'owner-pad', expiresAt: expiresAt + 60_000 });
    const renew = await request(app, env, 'PUT', KEY, {
      token: BRIDGE_TOKEN,
      body: { value: renewValue },
    });
    assert.equal(renew.status, 200);
    const release = await request(app, env, 'PUT', KEY, {
      token: BRIDGE_TOKEN,
      body: { value: '', owner: 'owner-pad' },
    });
    assert.equal(release.status, 200);
    assert.equal(db.tables.bridge_settings.get(KEY), '');
  });

  it('rejects malformed, overlong and unowned lease bodies before writing', async () => {
    const KEY = 'secondary_bot_instance_lease';
    const now = Date.now();
    const before = db.tables.bridge_settings.get(KEY);
    const rejects = [
      { value: 'not-json' },
      { value: JSON.stringify({ owner: '', expiresAt: now + 60_000 }) },
      { value: JSON.stringify({ owner: 'x'.repeat(201), expiresAt: now + 60_000 }) },
      { value: JSON.stringify({ owner: 'owner-x', expiresAt: 'soon' }) },
      { value: JSON.stringify({ owner: 'owner-x', expiresAt: now + 20 * 60_000 }) },
      { value: JSON.stringify({ owner: 'owner-x', expiresAt: now - 1_000 }) },
      { value: JSON.stringify({ owner: 'owner-x', expiresAt: now + 5_000 }) },
      { value: JSON.stringify({ owner: 'owner-x', expiresAt: now + 60_000.5 }) },
      { value: '' },
      { value: '', owner: '' },
      { value: '', owner: 'x'.repeat(201) },
    ];
    for (const body of rejects) {
      const res = await request(app, env, 'PUT', KEY, { token: BRIDGE_TOKEN, body });
      assert.equal(res.status, 400, `body ${JSON.stringify(body)} should be rejected`);
      assert.equal((await res.json()).code, 'VALIDATION_ERROR');
    }
    assert.equal(db.tables.bridge_settings.get(KEY), before);
  });

  it('runs the lease conditional SQL against real SQLite semantics', () => {
    // The D1 mock is hand-written JS; exercise the exact Worker SQL string on
    // node:sqlite so a typo or JSON1 misuse cannot slip past the mock.
    const sqlite = new DatabaseSync(':memory:');
    sqlite.exec('CREATE TABLE bridge_settings (key TEXT PRIMARY KEY, value TEXT, updated_at TEXT)');
    const KEY = 'secondary_bot_instance_lease';
    const now = 1_700_000_000_000;
    const insert = sqlite.prepare(
      'INSERT OR IGNORE INTO bridge_settings (key, value, updated_at) VALUES (?, ?, CURRENT_TIMESTAMP)'
    );
    const update = sqlite.prepare(LEASE_CONDITIONAL_UPDATE);
    const write = (value, owner) => {
      const ins = insert.run(KEY, value);
      if (ins.changes > 0) return true;
      return update.run(value, KEY, now, owner).changes > 0;
    };
    const lease = (owner, expiresAt) => JSON.stringify({ owner, expiresAt });
    const stored = () => sqlite.prepare('SELECT value FROM bridge_settings WHERE key = ?').get(KEY);

    // Free row (absent) -> first writer wins, second owner is refused.
    assert.equal(write(lease('a', now + 60_000), 'a'), true);
    assert.equal(write(lease('b', now + 60_000), 'b'), false);
    assert.equal(stored().value, lease('a', now + 60_000));

    // Same owner renews with a later expiry.
    assert.equal(write(lease('a', now + 120_000), 'a'), true);
    assert.equal(stored().value, lease('a', now + 120_000));

    // A stale owner cannot clear or overwrite the live lease.
    assert.equal(write('', 'b'), false);
    assert.equal(write(lease('b', now + 60_000), 'b'), false);
    assert.equal(stored().value, lease('a', now + 120_000));

    // A padded stored owner compares equal after trim; a non-text owner and a
    // missing/non-numeric expiry count as free (never lock the bridge forever).
    sqlite.prepare('UPDATE bridge_settings SET value = ? WHERE key = ?').run(lease(' a ', now + 120_000), KEY);
    assert.equal(write(lease('a', now + 120_000), 'a'), true);
    sqlite.prepare('UPDATE bridge_settings SET value = ? WHERE key = ?').run('{"owner":123,"expiresAt":1}', KEY);
    assert.equal(write(lease('b', now + 60_000), 'b'), true);
    sqlite.prepare('UPDATE bridge_settings SET value = ? WHERE key = ?').run('{"owner":"x","expiresAt":"soon"}', KEY);
    assert.equal(write(lease('c', now + 60_000), 'c'), true);
    // SQLite CAST floors fractional expiry just like the mock.
    sqlite.prepare('UPDATE bridge_settings SET value = ? WHERE key = ?').run(lease('x', now + 0.5), KEY);
    assert.equal(write(lease('d', now + 60_000), 'd'), true);
    assert.equal(stored().value, lease('d', now + 60_000));

    // Expired lease may be taken over by another owner.
    sqlite.prepare('UPDATE bridge_settings SET value = ? WHERE key = ?').run(lease('a', now - 1), KEY);
    assert.equal(write(lease('e', now + 60_000), 'e'), true);
    assert.equal(stored().value, lease('e', now + 60_000));

    // Owner release clears only the same owner; then a new owner can acquire.
    assert.equal(write('', 'a'), false);
    assert.equal(write('', 'e'), true);
    assert.equal(stored().value, '');
    assert.equal(write(lease('c', now + 60_000), 'c'), true);
    assert.equal(stored().value, lease('c', now + 60_000));

    // Malformed / incomplete stored values count as free.
    sqlite.prepare('UPDATE bridge_settings SET value = ? WHERE key = ?').run('not-json', KEY);
    assert.equal(write(lease('d', now + 60_000), 'd'), true);
    sqlite.prepare('UPDATE bridge_settings SET value = ? WHERE key = ?').run('{"expiresAt":null}', KEY);
    assert.equal(write(lease('e', now + 60_000), 'e'), true);
    sqlite.prepare('UPDATE bridge_settings SET value = ? WHERE key = ?').run('["x"]', KEY);
    assert.equal(write(lease('f', now + 60_000), 'f'), true);
    assert.equal(stored().value, lease('f', now + 60_000));
    sqlite.close();
  });

  it('respects ENV_SETTING_MAP overrides when reading mirror settings', async () => {
    const envWithGroup = makeEnv(db, { LINE_GROUP_ID: 'C_ENV_OVERRIDE_GROUP' });
    const res = await request(app, envWithGroup, 'GET', 'line_group_id', {
      token: BRIDGE_TOKEN,
    });
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), {
      success: true,
      data: { key: 'line_group_id', value: 'C_ENV_OVERRIDE_GROUP' },
    });
  });
});
