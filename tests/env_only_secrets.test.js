const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

// Isolate the test database: a temporary SQLite file, never the live Supabase data
const tmpDbPath = path.join(os.tmpdir(), `smartreminder_env_only_test_${Date.now()}.sqlite`);
process.env.DATABASE_URL = ' ';
process.env.DB_PATH = tmpDbPath;

const { getSetting, getSettings, setSetting, invalidateSettingsCache, ENV_ONLY_KEYS } = require('../server/config');

// The four credentials and their environment variable names, written out here
// so the test does not simply copy the mapping it checks
const ENV_ONLY = [
  ['line_channel_access_token', 'LINE_CHANNEL_ACCESS_TOKEN'],
  ['line_channel_secret', 'LINE_CHANNEL_SECRET'],
  ['line_liff_id', 'LINE_LIFF_ID'],
  ['gemini_api_key', 'GEMINI_API_KEY']
];

const savedEnv = {};
for (const envName of [...ENV_ONLY.map(([, name]) => name), 'LINE_GROUP_ID']) {
  savedEnv[envName] = process.env[envName];
}

function clearEnv() {
  for (const envName of Object.keys(savedEnv)) delete process.env[envName];
  invalidateSettingsCache();
}

test.after(() => {
  for (const [envName, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[envName];
    else process.env[envName] = value;
  }
  for (const suffix of ['', '-wal', '-shm']) {
    try { fs.unlinkSync(tmpDbPath + suffix); } catch (e) {}
  }
});

test('ENV_ONLY_KEYS is exactly the four credentials', () => {
  assert.deepEqual([...ENV_ONLY_KEYS].sort(), ENV_ONLY.map(([key]) => key).sort());
});

test('values stored in the database for credentials are ignored, and null is returned without an environment variable', async () => {
  clearEnv();
  for (const [key] of ENV_ONLY) {
    await setSetting(key, `DB_VALUE_${key}`);
  }
  invalidateSettingsCache();

  for (const [key] of ENV_ONLY) {
    assert.equal(await getSetting(key), null, `${key} must not fall back to the database`);
  }
  const all = await getSettings();
  for (const [key] of ENV_ONLY) {
    assert.equal(all[key], undefined, `getSettings must not include the stored ${key}`);
  }
});

test('the environment variable is used and wins over a stored value', async () => {
  clearEnv();
  for (const [key, envName] of ENV_ONLY) {
    await setSetting(key, `DB_VALUE_${key}`);
    process.env[envName] = `ENV_VALUE_${key}`;
  }
  invalidateSettingsCache();

  for (const [key] of ENV_ONLY) {
    assert.equal(await getSetting(key), `ENV_VALUE_${key}`);
  }
  const all = await getSettings();
  for (const [key] of ENV_ONLY) {
    assert.equal(all[key], `ENV_VALUE_${key}`);
    assert.equal(all[`${key}_from_env`], true);
  }
});

test('a normal setting still falls back to the database, and the environment still wins when set', async () => {
  clearEnv();
  await setSetting('line_group_id', 'C_DB_GROUP');
  invalidateSettingsCache();

  assert.equal(await getSetting('line_group_id'), 'C_DB_GROUP');
  assert.equal((await getSettings()).line_group_id, 'C_DB_GROUP');

  process.env.LINE_GROUP_ID = 'C_ENV_GROUP';
  invalidateSettingsCache();
  assert.equal(await getSetting('line_group_id'), 'C_ENV_GROUP');

  // The secondary bot credentials are state the app writes itself, so they are not env-only
  await setSetting('secondary_bot_token', 'STATE_WRITTEN_BY_APP');
  invalidateSettingsCache();
  assert.equal(await getSetting('secondary_bot_token'), 'STATE_WRITTEN_BY_APP');
});

test('the settings save route refuses credentials through the same list', () => {
  const indexSource = fs.readFileSync(path.join(__dirname, '../server/index.js'), 'utf8');
  assert.match(indexSource, /if \(ENV_ONLY_KEYS\.has\(key\)\) continue;/);
});
