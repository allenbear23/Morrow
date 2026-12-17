// Reserved Secondary Bot boundary for repository owner (Allen).
// Strictly reads non-secret D1 settings; never imports @evex-dev/linejs or runs LINE client code.

import { Hono } from 'hono';
import {
  SecondaryBotSettingsPatchSchema,
  SecondaryBotStatusResponseSchema,
} from '../../../shared/contracts.ts';
import { getSettings, setSettingsBatch } from '../db/repositories.ts';
import { readEnvString } from '../env.ts';
import { createRateLimiter, requireAdmin, type AppEnv } from '../security.ts';
import { parseJsonBody } from './validate.ts';

export function createSecondaryBotRoutes(): Hono<AppEnv> {
  const router = new Hono<AppEnv>();

  const writeLimiter = createRateLimiter({
    windowMs: 60_000,
    maxRequests: 30,
    message: '資料變更操作過於頻繁，請稍後再試',
  });

  router.get('/api/secondary-bot/status', requireAdmin, async (c) => {
    c.header('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    const settings = await getSettings(c.env);
    const enabled = (settings.secondary_bot_enabled ?? '0') === '1';
    const targetGroupId = (settings.secondary_bot_target ?? '').trim() || null;
    const bridgeUrl = (settings.secondary_bot_url || readEnvString(c.env, 'SECONDARY_BOT_URL')).trim();
    const tokenConfigured = Boolean((settings.secondary_bot_token ?? '').trim());

    const contractData = {
      reserved: true as const,
      managedBy: 'external' as const,
      status: 'reserved' as const,
      enabled,
      targetGroupId,
      bridgeUrlConfigured: Boolean(bridgeUrl),
      tokenConfigured,
      message: '此區保留給倉庫擁有者（Allen）對接外部副帳號機器人，Worker 不包含副帳號登入或輪詢實作。',
    };

    // Validate strict compliance with shared/contracts.ts
    SecondaryBotStatusResponseSchema.parse({
      success: true,
      data: contractData,
    });

    return c.json({
      success: true,
      data: {
        ...contractData,
        online: false,
        reservedForOwner: true,
      },
    });
  });

  router.patch('/api/secondary-bot/settings', writeLimiter, requireAdmin, async (c) => {
    const parsed = await parseJsonBody(c, SecondaryBotSettingsPatchSchema);
    if (!parsed.ok) return parsed.response;

    const updates: Array<readonly [string, string]> = [];
    if (parsed.data.enabled !== undefined) {
      updates.push(['secondary_bot_enabled', parsed.data.enabled ? '1' : '0']);
    }
    if (parsed.data.targetGroupId !== undefined) {
      updates.push(['secondary_bot_target', parsed.data.targetGroupId ?? '']);
    }
    if (parsed.data.bridgeUrl !== undefined) {
      updates.push(['secondary_bot_url', parsed.data.bridgeUrl ?? '']);
    }
    await setSettingsBatch(c.env, updates);

    return c.json({ success: true });
  });

  router.all('/api/secondary-bot/*', requireAdmin, (c) => {
    return c.json(
      {
        success: false,
        error: '副帳號機器人僅保留外接介面給倉庫擁有者處理',
        code: 'SECONDARY_BOT_RESERVED',
      },
      501
    );
  });

  return router;
}
