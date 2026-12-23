import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  AiParseRequestSchema,
  CreateSeatReminderRequestSchema,
  HealthResponseSchema,
  isPublicHttpsUrl,
  SecondaryBotSettingsPatchSchema,
  SecondaryBotStatusResponseSchema,
  SecondaryBotStatusValueSchema,
  UpdateSettingsRequestSchema,
} from '../shared/contracts.ts';

describe('shared/contracts Zod schemas', () => {
  it('validates health and secondary bot payloads', () => {
    const health = HealthResponseSchema.parse({
      success: true,
      status: 'ok',
      service: 'morrow-worker',
      timestamp: '2026-09-01T00:00:00.000Z',
      dbOk: true,
    });
    assert.equal(health.dbOk, true);

    const secondary = SecondaryBotStatusResponseSchema.parse({
      success: true,
      data: {
        enabled: false,
        status: 'disabled',
        connected: false,
        targetGroupId: null,
        bridgeUrlConfigured: false,
        bridgeUrlEnvLocked: false,
        tokenConfigured: false,
        user: null,
        loginStatus: null,
        deviceProfile: null,
        lastError: null,
        message: '副帳號功能尚未啟用',
      },
    });
    assert.equal(secondary.data.status, 'disabled');
    assert.equal(secondary.data.connected, false);
    assert.equal(SecondaryBotStatusValueSchema.parse('waking'), 'waking');
    const waking = SecondaryBotStatusResponseSchema.parse({
      success: true,
      data: {
        enabled: true,
        status: 'waking',
        connected: false,
        targetGroupId: null,
        bridgeUrlConfigured: true,
        bridgeUrlEnvLocked: false,
        tokenConfigured: true,
        user: null,
        loginStatus: null,
        deviceProfile: null,
        lastError: '副帳號橋接服務正在從休眠中喚醒，請稍候約 1 分鐘再試',
        message: '副帳號橋接服務正在喚醒或連線中：副帳號橋接服務正在從休眠中喚醒，請稍候約 1 分鐘再試',
      },
    });
    assert.equal(waking.data.status, 'waking');
    assert.equal(waking.data.connected, false);
    assert.throws(() =>
      SecondaryBotStatusValueSchema.parse('hibernating')
    );
    assert.throws(() =>
      SecondaryBotStatusResponseSchema.parse({
        success: true,
        data: { enabled: false, status: 'reserved' },
      })
    );
  });

  it('rejects invalid seat reminder bounds and empty AI parse requests', () => {
    assert.throws(() =>
      CreateSeatReminderRequestSchema.parse({
        title: '每日值日生',
        seat_min: 30,
        seat_max: 10,
      })
    );

    assert.throws(() =>
      AiParseRequestSchema.parse({
        text: '   ',
        attachments: [],
      })
    );

    const parsedSettings = UpdateSettingsRequestSchema.parse({
      remind_time: '18:00',
      secondary_bot_enabled: '0',
    });
    assert.equal(parsedSettings.remind_time, '18:00');
  });

  it('rejects localhost, internal suffixes and every IP-literal host in isPublicHttpsUrl', () => {
    const rejected = [
      'https://localhost./',
      'https://foo.localhost./',
      'https://foo.internal./',
      'https://foo.local./',
      'https://foo.home.arpa./',
      'https://foo.lan./',
      'https://[::1]/',
      'https://[::]/',
      'https://[::ffff:127.0.0.1]/',
      'https://[::ffff:169.254.169.254]/',
      'https://[fec0::1]/',
      'https://[2001:db8::1]/',
      'https://[64:ff9b::7f00:1]/',
      'https://100.64.0.1/',
      'https://2130706433/',
      'https://0x7f000001/',
      'https://0177.0.0.1/',
      'https://127.1/',
      'https://0.0.0.0/',
      'https://169.254.169.254/',
      'https://instance-data/',
      'https://local/',
      'https://internal/',
      'https://metadata/',
      'https://kubernetes.default.svc/',
      'https://host.localdomain/',
      'https://localhost.localdomain/',
      'http://example.com/',
      'https://user:pass@example.com/',
    ];
    for (const url of rejected) {
      assert.equal(isPublicHttpsUrl(url), false, `isPublicHttpsUrl must reject ${url}`);
    }

    const accepted = [
      'https://bridge.example.test',
      'https://morrow.allenwesu.workers.dev',
      'https://example.com/path',
    ];
    for (const url of accepted) {
      assert.equal(isPublicHttpsUrl(url), true, `isPublicHttpsUrl must accept ${url}`);
    }
  });

  it('enforces public https URL rules in settings and secondary bot schemas', () => {
    assert.equal(
      UpdateSettingsRequestSchema.safeParse({ site_url: 'https://[::ffff:127.0.0.1]/' }).success,
      false
    );
    assert.equal(
      UpdateSettingsRequestSchema.safeParse({ site_url: 'https://localhost./' }).success,
      false
    );
    assert.equal(
      SecondaryBotSettingsPatchSchema.safeParse({ bridgeUrl: 'https://localhost./' }).success,
      false
    );
    assert.equal(
      SecondaryBotSettingsPatchSchema.safeParse({ bridgeUrl: 'https://[::ffff:127.0.0.1]/' })
        .success,
      false
    );
    assert.equal(
      SecondaryBotSettingsPatchSchema.safeParse({ bridgeUrl: 'https://kubernetes.default.svc/' })
        .success,
      false
    );
    assert.equal(
      UpdateSettingsRequestSchema.safeParse({ site_url: 'https://metadata/' }).success,
      false
    );

    // Empty values remain allowed where the optional schemas permit them.
    assert.equal(UpdateSettingsRequestSchema.safeParse({ site_url: '' }).success, true);
    assert.equal(SecondaryBotSettingsPatchSchema.safeParse({ bridgeUrl: '' }).success, true);
    assert.equal(
      UpdateSettingsRequestSchema.safeParse({ site_url: 'https://morrow.allenwesu.workers.dev' })
        .success,
      true
    );
    assert.equal(
      SecondaryBotSettingsPatchSchema.safeParse({ bridgeUrl: 'https://bridge.example.test' })
        .success,
      true
    );
  });
});
