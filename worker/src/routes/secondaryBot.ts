// Admin-only API for the external secondary LINE bot bridge.
// Worker stays lightweight: all LINE login/polling logic lives in server/bridge-server.js.

import { Hono, type Context } from 'hono';
import {
  SecondaryBotGroupsResponseSchema,
  SecondaryBotLogoutResponseSchema,
  SecondaryBotQrResponseSchema,
  SecondaryBotSendRequestSchema,
  SecondaryBotSendResponseSchema,
  SecondaryBotSettingsPatchResponseSchema,
  SecondaryBotSettingsPatchSchema,
  SecondaryBotStatusResponseSchema,
  SecondaryBotTriggerRequestSchema,
  SecondaryBotTriggerResponseSchema,
  SecondaryBotUnsendRequestSchema,
  SecondaryBotUnsendResponseSchema,
  type SecondaryBotSendRequest,
  type SecondaryBotStatusResponse,
} from '../../../shared/contracts.ts';
import { recordLinePushLog, setSettingsBatch } from '../db/repositories.ts';
import { createRateLimiter, requireAdmin, type AppEnv } from '../security.ts';
import {
  bridgeGetGroups,
  bridgeGetStatus,
  bridgeLogout,
  bridgePollQrStatus,
  bridgeSend,
  bridgeStartQrLogin,
  bridgeTrigger,
  bridgeUnsend,
  resolveSecondaryBotConfig,
  sanitizeBridgeText,
  type BridgeFailure,
  type SecondaryBotConfig,
} from '../services/secondaryBotBridge.ts';
import { parseJsonBody, parseOptionalJsonBody } from './validate.ts';

function readyFailure(config: SecondaryBotConfig): BridgeFailure | null {
  if (!config.enabled) {
    return {
      ok: false,
      code: 'SECONDARY_BOT_DISABLED',
      error: '副帳號功能尚未啟用，請先在「副帳號」分區開啟並儲存設定。',
      reason: 'disabled',
    };
  }
  if (config.bridgeUrlInvalid) {
    return {
      ok: false,
      code: 'SECONDARY_BOT_NOT_CONFIGURED',
      error: '副帳號橋接網址格式不正確，請設定以 http:// 或 https:// 開頭的網址。',
      reason: 'config',
    };
  }
  const missing: string[] = [];
  if (!config.bridgeUrl) missing.push('橋接服務網址');
  if (!config.tokenConfigured) missing.push('橋接權杖（SECONDARY_BOT_TOKEN 環境變數）');
  if (missing.length > 0) {
    return {
      ok: false,
      code: 'SECONDARY_BOT_NOT_CONFIGURED',
      error: `副帳號橋接尚未設定完成：缺少${missing.join('、')}。`,
      reason: 'config',
    };
  }
  return null;
}

function failureResponse(c: Context<AppEnv>, failure: BridgeFailure): Response {
  const status =
    failure.code === 'SECONDARY_BOT_DISABLED'
      ? 400
      : failure.code === 'SECONDARY_BOT_NOT_CONFIGURED'
        ? 503
        : 502;
  return c.json({ success: false, error: failure.error, code: failure.code }, status);
}

async function logSecondaryPush(
  c: Context<AppEnv>,
  params: {
    targetId: string | null;
    messageType: string;
    status: 'success' | 'failed';
    errorMessage?: string;
  }
): Promise<void> {
  await recordLinePushLog(c.env, {
    targetId: params.targetId,
    messageType: params.messageType,
    status: params.status,
    errorMessage: params.errorMessage ?? null,
  }).catch(() => undefined);
}

export function createSecondaryBotRoutes(): Hono<AppEnv> {
  const router = new Hono<AppEnv>();

  router.use('/api/secondary-bot/*', async (c, next) => {
    c.header('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    await next();
  });

  const writeLimiter = createRateLimiter({
    windowMs: 60_000,
    maxRequests: 30,
    message: '資料變更操作過於頻繁，請稍後再試',
  });

  const qrLimiter = createRateLimiter({
    windowMs: 60_000,
    maxRequests: 10,
    message: '副帳號登入請求過於頻繁，請稍後再試',
  });

  const pollLimiter = createRateLimiter({
    windowMs: 60_000,
    maxRequests: 180,
    message: '副帳號狀態查詢過於頻繁，請稍後再試',
  });

  const readLimiter = createRateLimiter({
    windowMs: 60_000,
    maxRequests: 30,
    message: '副帳號查詢過於頻繁，請稍後再試',
  });

  const triggerLimiter = createRateLimiter({
    windowMs: 60_000,
    maxRequests: 10,
    message: '副帳號測試發送過於頻繁，請稍後再試',
  });

  const sendLimiter = createRateLimiter({
    windowMs: 60_000,
    maxRequests: 10,
    message: '副帳號測試發送過於頻繁，請稍後再試',
  });

  const logoutLimiter = createRateLimiter({
    windowMs: 60_000,
    maxRequests: 10,
    message: '副帳號登出操作過於頻繁，請稍後再試',
  });

  const unsendLimiter = createRateLimiter({
    windowMs: 60_000,
    maxRequests: 10,
    message: '副帳號收回操作過於頻繁，請稍後再試',
  });

  router.get('/api/secondary-bot/status', requireAdmin, async (c) => {
    const config = await resolveSecondaryBotConfig(c.env);
    const base = {
      enabled: config.enabled,
      targetGroupId: config.targetGroupId,
      bridgeUrlConfigured: Boolean(config.bridgeUrl),
      tokenConfigured: config.tokenConfigured,
    };

    let data: SecondaryBotStatusResponse['data'];

    if (!config.enabled) {
      data = {
        ...base,
        status: 'disabled',
        connected: false,
        user: null,
        loginStatus: null,
        deviceProfile: null,
        lastError: null,
        message: '副帳號功能尚未啟用，請先在「副帳號」分區開啟並儲存設定。',
      };
    } else if (config.bridgeUrlInvalid) {
      data = {
        ...base,
        status: 'not_configured',
        connected: false,
        user: null,
        loginStatus: null,
        deviceProfile: null,
        lastError: '副帳號橋接網址格式不正確',
        message: '副帳號橋接網址格式不正確，請設定以 http:// 或 https:// 開頭的網址。',
      };
    } else if (!config.bridgeUrl || !config.tokenConfigured) {
      const missing: string[] = [];
      if (!config.bridgeUrl) missing.push('橋接服務網址');
      if (!config.tokenConfigured) missing.push('橋接權杖（SECONDARY_BOT_TOKEN 環境變數）');
      data = {
        ...base,
        status: 'not_configured',
        connected: false,
        user: null,
        loginStatus: null,
        deviceProfile: null,
        lastError: null,
        message: `副帳號橋接尚未設定完成：缺少${missing.join('、')}。`,
      };
    } else {
      const result = await bridgeGetStatus(config);
      if (!result.ok) {
        const safeError = sanitizeBridgeText(result.error, config.token);
        data = {
          ...base,
          status: 'disconnected',
          connected: false,
          user: null,
          loginStatus: null,
          deviceProfile: null,
          lastError: safeError,
          message: `無法取得副帳號狀態：${safeError}`,
        };
      } else {
        const bridge = result.data;
        const connected = bridge.online || bridge.loginStatus === 'logged_in';
        const user = bridge.user
          ? { displayName: bridge.user.displayName, mid: bridge.user.mid ?? null }
          : null;
        const lastError = bridge.error ? sanitizeBridgeText(bridge.error, config.token) : null;

        let message: string;
        if (connected) {
          message = `副帳號已連線${user?.displayName ? `（${user.displayName}）` : ''}，可透過橋接服務發送訊息。`;
        } else if (
          bridge.loginStatus === 'waiting_scan' ||
          bridge.loginStatus === 'waiting_pin' ||
          bridge.loginStatus === 'initializing'
        ) {
          message = '副帳號正在等待掃碼登入，請開啟掃碼登入完成驗證。';
        } else if (lastError) {
          message = `副帳號尚未連線：${lastError}`;
        } else {
          message = '副帳號尚未登入，請開啟掃碼登入完成登入。';
        }

        data = {
          ...base,
          status: connected ? 'connected' : 'disconnected',
          connected,
          user,
          loginStatus: bridge.loginStatus,
          deviceProfile: bridge.deviceProfile,
          lastError,
          message,
        };
      }
    }

    return c.json(SecondaryBotStatusResponseSchema.parse({ success: true, data }));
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

    return c.json(SecondaryBotSettingsPatchResponseSchema.parse({ success: true }));
  });

  router.get('/api/secondary-bot/login-qr', qrLimiter, requireAdmin, async (c) => {
    const config = await resolveSecondaryBotConfig(c.env);
    const failure = readyFailure(config);
    if (failure) return failureResponse(c, failure);

    const force = c.req.query('force') === '1' || c.req.query('force') === 'true';
    const result = await bridgeStartQrLogin(config, force);
    if (!result.ok) return failureResponse(c, result);
    return c.json(SecondaryBotQrResponseSchema.parse({ success: true, data: result.data }));
  });

  router.get('/api/secondary-bot/poll-status', pollLimiter, requireAdmin, async (c) => {
    const config = await resolveSecondaryBotConfig(c.env);
    const failure = readyFailure(config);
    if (failure) return failureResponse(c, failure);

    const result = await bridgePollQrStatus(config);
    if (!result.ok) return failureResponse(c, result);
    return c.json(SecondaryBotQrResponseSchema.parse({ success: true, data: result.data }));
  });

  router.get('/api/secondary-bot/groups', readLimiter, requireAdmin, async (c) => {
    const config = await resolveSecondaryBotConfig(c.env);
    const failure = readyFailure(config);
    if (failure) return failureResponse(c, failure);

    const result = await bridgeGetGroups(config);
    if (!result.ok) return failureResponse(c, result);
    return c.json(SecondaryBotGroupsResponseSchema.parse({ success: true, data: result.data }));
  });

  router.post('/api/secondary-bot/logout', logoutLimiter, requireAdmin, async (c) => {
    const config = await resolveSecondaryBotConfig(c.env);
    const failure = readyFailure(config);
    if (failure) return failureResponse(c, failure);

    const result = await bridgeLogout(config);
    if (!result.ok) return failureResponse(c, result);
    return c.json(
      SecondaryBotLogoutResponseSchema.parse({
        success: true,
        data: { success: result.data.success },
        message: '副帳號已成功登出並清除登入資料',
      })
    );
  });

  router.post('/api/secondary-bot/trigger', triggerLimiter, requireAdmin, async (c) => {
    const config = await resolveSecondaryBotConfig(c.env);
    const failure = readyFailure(config);
    if (failure) return failureResponse(c, failure);

    const parsed = await parseOptionalJsonBody(c, SecondaryBotTriggerRequestSchema);
    if (!parsed.ok) return parsed.response;

    const target = parsed.data.target ?? config.targetGroupId ?? undefined;
    const result = await bridgeTrigger(config, {
      target,
      force: parsed.data.force ?? true,
    });

    if (!result.ok) {
      await logSecondaryPush(c, {
        targetId: target ?? null,
        messageType: 'secondary_trigger',
        status: 'failed',
        errorMessage: sanitizeBridgeText(result.error, config.token),
      });
      return failureResponse(c, result);
    }

    if (result.data.skipped) {
      return c.json(
        {
          success: false,
          error: `發送略過：副帳號自動推播未啟用${
            result.data.reason ? `（原因：${result.data.reason}）` : ''
          }`,
          code: 'SECONDARY_BOT_SKIPPED',
        },
        400
      );
    }

    await logSecondaryPush(c, {
      targetId: result.data.target,
      messageType: 'secondary_trigger',
      status: 'success',
    });

    return c.json(
      SecondaryBotTriggerResponseSchema.parse({
        success: true,
        data: {
          target: result.data.target,
          messageId: result.data.messageId,
          chatName: result.data.chatName,
          unsendAfterMs: result.data.unsendAfterMs,
        },
        message: `已由副帳號向「${result.data.target}」發送查詢指令，主機器人將回傳課表。`,
      })
    );
  });

  router.post('/api/secondary-bot/send', sendLimiter, requireAdmin, async (c) => {
    const config = await resolveSecondaryBotConfig(c.env);
    const failure = readyFailure(config);
    if (failure) return failureResponse(c, failure);

    const parsed = await parseJsonBody(c, SecondaryBotSendRequestSchema);
    if (!parsed.ok) return parsed.response;

    const body = parsed.data;
    const target = body.target ?? config.targetGroupId ?? undefined;
    if (!target) {
      return c.json(
        {
          success: false,
          error: '請先於設定中選擇「推播目標群組」',
          code: 'SECONDARY_BOT_NO_TARGET',
        },
        400
      );
    }

    const payload: SecondaryBotSendRequest = { ...body, target };
    const result = await bridgeSend(config, payload);

    if (!result.ok) {
      await logSecondaryPush(c, {
        targetId: target,
        messageType: 'secondary_send',
        status: 'failed',
        errorMessage: sanitizeBridgeText(result.error, config.token),
      });
      return failureResponse(c, result);
    }

    await logSecondaryPush(c, {
      targetId: result.data.chatId ?? target,
      messageType: 'secondary_send',
      status: 'success',
    });

    const unsendNote =
      body.unsendAfterMs && body.unsendAfterMs > 0
        ? ` (${body.unsendAfterMs / 1000} 秒後自動收回)`
        : '';

    return c.json(
      SecondaryBotSendResponseSchema.parse({
        success: true,
        data: {
          messageId: result.data.messageId,
          chatId: result.data.chatId,
          chatName: result.data.chatName,
          message: result.data.message,
          deduplicated: result.data.deduplicated,
        },
        message: `副機器人已成功發送訊息至「${target}」！${unsendNote}`,
      })
    );
  });

  router.post('/api/secondary-bot/unsend', unsendLimiter, requireAdmin, async (c) => {
    const config = await resolveSecondaryBotConfig(c.env);
    const failure = readyFailure(config);
    if (failure) return failureResponse(c, failure);

    const parsed = await parseJsonBody(c, SecondaryBotUnsendRequestSchema);
    if (!parsed.ok) return parsed.response;

    const result = await bridgeUnsend(config, parsed.data.messageId);
    if (!result.ok) return failureResponse(c, result);
    if (!result.data.unsent) {
      return c.json(
        {
          success: false,
          error: '訊息收回失敗，請確認副帳號仍在線且訊息 ID 正確',
          code: 'SECONDARY_BOT_BRIDGE_ERROR',
        },
        502
      );
    }

    return c.json(
      SecondaryBotUnsendResponseSchema.parse({
        success: true,
        data: { unsent: true },
        message: '訊息已收回',
      })
    );
  });

  const notFound = (c: Context<AppEnv>) =>
    c.json({ success: false, error: '找不到副帳號 API 端點', code: 'NOT_FOUND' }, 404);

  router.all('/api/secondary-bot', requireAdmin, notFound);
  router.all('/api/secondary-bot/*', requireAdmin, notFound);

  return router;
}
