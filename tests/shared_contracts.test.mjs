import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  AiParseRequestSchema,
  CreateSeatReminderRequestSchema,
  HealthResponseSchema,
  SecondaryBotStatusResponseSchema,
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
});
