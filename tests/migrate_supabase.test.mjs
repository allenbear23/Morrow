import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  convertSupabaseJsonToD1Sql,
  convertSupabaseSqlToD1Sql,
} from '../scripts/migrate-from-supabase.mjs';

describe('scripts/migrate-from-supabase D1 conversion', () => {
  it('converts JSON exports into D1 SQL while stripping secrets and legacy name-only admins', () => {
    const sql = convertSupabaseJsonToD1Sql({
      settings: [
        { key: 'remind_time', value: '18:30' },
        { key: 'gemini_api_key', value: 'secret-should-not-appear' },
        { key: 'secondary_bot_enabled', value: '1' },
      ],
      admin_users: [
        { user_id: 'legacy-name', user_name: 'Legacy' },
        { user_id: 'U1234567890abcdef', user_name: 'Admin' },
      ],
      todos: [
        { key: 'all', data: { 'w1_1-1': [{ text: '[考試] 化學小考' }] } },
      ],
    });

    assert.match(sql, /INSERT OR REPLACE INTO settings \(key, value\) VALUES \('remind_time', '18:30'\);/);
    assert.match(sql, /'secondary_bot_enabled', '1'/);
    assert.doesNotMatch(sql, /secret-should-not-appear/);
    assert.doesNotMatch(sql, /legacy-name/);
    assert.match(sql, /U1234567890abcdef/);
    assert.match(sql, /INSERT OR REPLACE INTO todos/);
  });

  it('converts Supabase pg_dump INSERT statements to SQLite/D1 syntax', () => {
    const dump = `
INSERT INTO public.line_groups (group_id, group_name, created_at) VALUES ('C0001'::text, '高二10班'::text, NOW()) ON CONFLICT (group_id) DO NOTHING;
INSERT INTO public.settings (key, value) VALUES ('line_channel_access_token', 'secret-token');
INSERT INTO public.settings (key, value) VALUES ('weather_location', '臺北市');
`;
    const sql = convertSupabaseSqlToD1Sql(dump);
    assert.match(sql, /INSERT OR REPLACE INTO line_groups \(group_id, group_name, created_at\) VALUES \('C0001', '高二10班', CURRENT_TIMESTAMP\);/);
    assert.match(sql, /'weather_location', '臺北市'/);
    assert.doesNotMatch(sql, /secret-token/);
    assert.doesNotMatch(sql, /::text/);
  });
});
