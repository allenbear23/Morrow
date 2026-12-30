import { Hono, type Context } from 'hono';
import {
  LineQuotaResponseSchema,
  ListGroupsResponseSchema,
  ListUsersResponseSchema,
  ReminderPreviewResponseSchema,
  SelectGroupRequestSchema,
  SendReminderRequestSchema,
  SendReminderResponseSchema,
  SettingsPayloadSchema,
  ToggleUserAdminRequestSchema,
  UpdateSettingsRequestSchema,
  UpdateUserRequestSchema,
} from '../../../shared/contracts.ts';
import { ENV_ONLY_REQUEST_KEYS, readEnvString } from '../env.ts';
import { getCached, setCached } from '../db/cache.ts';
import {
  deleteUserByAdmin,
  getMonthlyPushCount,
  getSettings,
  listLineGroups,
  listUsers,
  setSetting,
  setSettingsBatch,
  setUserAdmin,
  updateUserProfileByAdmin,
  upsertLineGroup,
} from '../db/repositories.ts';
import { createRateLimiter, requireAdmin, type AppEnv } from '../security.ts';
import {
  invalidateDutiesTodayCache,
  invalidateLeaderboardCache,
  invalidatePublicConfigCache,
} from '../services/edgeCache.ts';
import { recordAuditLog } from '../services/auditLog.ts';
import { isValidDateKey } from '../../../shared/dates.ts';
import { getGroupSummary, getLineQuotaInfo } from '../services/line.ts';
import { buildTomorrowPreview, sendDailyReminder } from '../services/reminder.ts';
import { parseJsonBody } from './validate.ts';

export function createAdminRoutes(): Hono<AppEnv> {
  const router = new Hono<AppEnv>();

  const writeLimiter = createRateLimiter({
    windowMs: 60_000,
    maxRequests: 60,
    message: '資料變更操作過於頻繁，請稍後再試',
  });

  const pushLimiter = createRateLimiter({
    windowMs: 60_000,
    maxRequests: 6,
    message: '推播發送過於頻繁，為保護群組並節省推播額度，請稍後再試',
  });

  // -------------------------------------------------------------------------
  // Users management
  // -------------------------------------------------------------------------

  router.get('/api/users', requireAdmin, async (c) => {
    c.header('Cache-Control', 'no-store');
    const data = await listUsers(c.env);
    return c.json(ListUsersResponseSchema.parse({ success: true, data }));
  });

  router.post('/api/users/:userId/admin', writeLimiter, requireAdmin, async (c) => {
    const parsed = await parseJsonBody(c, ToggleUserAdminRequestSchema);
    if (!parsed.ok) return parsed.response;

    const userId = c.req.param('userId');
    const result = await setUserAdmin(c.env, userId, parsed.data.isAdmin);
    if (!result.success) {
      return c.json(
        {
          success: false,
          error: result.error ?? '變更管理員權限失敗',
          code: result.envLocked ? 'ENV_ADMIN_LOCKED' : 'UPDATE_FAILED',
        },
        400
      );
    }
    await recordAuditLog(c.env, {
      actorUserId: c.get('user')!.userId,
      action: 'set_user_admin',
      target: userId,
      detail: { isAdmin: parsed.data.isAdmin },
    });
    const data = await listUsers(c.env);
    return c.json(ListUsersResponseSchema.parse({ success: true, data }));
  });

  router.put('/api/users/:userId', writeLimiter, requireAdmin, async (c) => {
    const parsed = await parseJsonBody(c, UpdateUserRequestSchema);
    if (!parsed.ok) return parsed.response;

    const userId = c.req.param('userId');
    const result = await updateUserProfileByAdmin(c.env, userId, parsed.data);
    if (!result.success) {
      const isSeatTaken = result.code === 'SEAT_TAKEN';
      return c.json(
        {
          success: false,
          error: result.error ?? '更新使用者資料失敗',
          code: isSeatTaken ? 'SEAT_TAKEN' : 'VALIDATION_ERROR',
        },
        isSeatTaken ? 409 : 400
      );
    }
    await recordAuditLog(c.env, {
      actorUserId: c.get('user')!.userId,
      action: 'update_user',
      target: userId,
      detail: { fields: Object.keys(parsed.data) },
    });
    // Display name / seat number changes are reflected in scheduled duty labels and leaderboard.
    await Promise.all([invalidateDutiesTodayCache(), invalidateLeaderboardCache()]);
    const data = await listUsers(c.env);
    return c.json(ListUsersResponseSchema.parse({ success: true, data }));
  });

  router.delete('/api/users/:userId', writeLimiter, requireAdmin, async (c) => {
    const userId = c.req.param('userId');
    const result = await deleteUserByAdmin(c.env, userId);
    if (!result.success) {
      return c.json(
        { success: false, error: result.error ?? '刪除使用者失敗', code: 'DELETE_FORBIDDEN' },
        400
      );
    }
    await Promise.all([invalidateDutiesTodayCache(), invalidateLeaderboardCache()]);
    await recordAuditLog(c.env, {
      actorUserId: c.get('user')!.userId,
      action: 'delete_user',
      target: userId,
    });
    const data = await listUsers(c.env);
    return c.json(ListUsersResponseSchema.parse({ success: true, data }));
  });

  // -------------------------------------------------------------------------
  // LINE Groups
  // -------------------------------------------------------------------------

  router.get('/api/groups', requireAdmin, async (c) => {
    c.header('Cache-Control', 'no-store');
    const [settings, initialGroups] = await Promise.all([
      getSettings(c.env),
      listLineGroups(c.env),
    ]);
    const lineCred = readEnvString(c.env, 'LINE_CHANNEL_ACCESS_TOKEN');
    const selectedGroupId = (settings.line_group_id ?? '').trim();
    const forceRefresh = c.req.query('refresh') === '1';

    let groups = initialGroups;
    if (selectedGroupId) {
      const existingIdx = initialGroups.findIndex((g) => g.group_id === selectedGroupId);
      const existing = existingIdx >= 0 ? initialGroups[existingIdx]! : undefined;
      const cacheKey = `admin_group_summary:${selectedGroupId}`;
      const recentlySynced = Boolean(getCached<boolean>(cacheKey));
      if (forceRefresh || !existing || !existing.group_name || !recentlySynced) {
        const summary = lineCred ? await getGroupSummary(lineCred, selectedGroupId) : null;
        if (!existing || summary?.groupName || summary?.pictureUrl) {
          const nextName = summary?.groupName ?? existing?.group_name ?? null;
          const nextPic = summary?.pictureUrl ?? existing?.picture_url ?? null;
          await upsertLineGroup(
            c.env,
            selectedGroupId,
            summary?.groupName ?? null,
            summary?.pictureUrl ?? null
          );
          const nowSql = new Date().toISOString().slice(0, 19).replace('T', ' ');
          const updatedGroup = {
            group_id: selectedGroupId,
            group_name: nextName,
            picture_url: nextPic,
            created_at: existing?.created_at ?? nowSql,
            updated_at: nowSql,
          };
          groups = [
            updatedGroup,
            ...initialGroups.filter((g) => g.group_id !== selectedGroupId),
          ];
        }
        setCached(cacheKey, true, 10 * 60_000);
      }
    }

    return c.json(
      ListGroupsResponseSchema.parse({
        success: true,
        selectedGroupId,
        data: groups,
      })
    );
  });

  router.post('/api/groups/select', writeLimiter, requireAdmin, async (c) => {
    const parsed = await parseJsonBody(c, SelectGroupRequestSchema);
    if (!parsed.ok) return parsed.response;

    await setSetting(c.env, 'line_group_id', parsed.data.groupId);
    await recordAuditLog(c.env, {
      actorUserId: c.get('user')!.userId,
      action: 'select_group',
      target: parsed.data.groupId,
      detail: { groupId: parsed.data.groupId },
    });
    return c.json({ success: true, line_group_id: parsed.data.groupId });
  });

  // -------------------------------------------------------------------------
  // Runtime Settings (non-secret; env-only keys strictly rejected)
  // -------------------------------------------------------------------------

  router.get('/api/settings', requireAdmin, async (c) => {
    c.header('Cache-Control', 'no-store');
    const raw = await getSettings(c.env);
    const payload = SettingsPayloadSchema.parse({
      remind_time: /^\d{2}:\d{2}$/.test(raw.remind_time ?? '') ? raw.remind_time : '18:00',
      is_active: (raw.is_active ?? '1') === '1',
      line_group_id: raw.line_group_id ?? '',
      weather_enabled: (raw.weather_enabled ?? '1') !== '0',
      weather_location: raw.weather_location || '臺北市',
      site_url: raw.site_url ?? readEnvString(c.env, 'SITE_URL'),
      secondary_bot_enabled: (raw.secondary_bot_enabled ?? '0') === '1',
      secondary_bot_target: raw.secondary_bot_target ?? '',
      secondary_bot_url: raw.secondary_bot_url || readEnvString(c.env, 'SECONDARY_BOT_URL'),
      has_line_token: Boolean(readEnvString(c.env, 'LINE_CHANNEL_ACCESS_TOKEN')),
      has_gemini_key: Boolean(readEnvString(c.env, 'GEMINI_API_KEY')),
      has_secondary_bot_token: Boolean(readEnvString(c.env, 'SECONDARY_BOT_TOKEN')),
    });

    return c.json({ success: true, data: payload });
  });

  router.post('/api/settings', writeLimiter, requireAdmin, async (c) => {
    let rawBody: unknown;
    try {
      rawBody = await c.req.json();
    } catch {
      return c.json(
        { success: false, error: '請求內容必須為有效的 JSON 格式', code: 'INVALID_JSON' },
        400
      );
    }

    if (!rawBody || typeof rawBody !== 'object' || Array.isArray(rawBody)) {
      return c.json(
        { success: false, error: '設定資料格式錯誤', code: 'VALIDATION_ERROR' },
        400
      );
    }

    // Explicitly reject any attempt to write env-only secret keys to D1
    for (const key of Object.keys(rawBody as Record<string, unknown>)) {
      if (ENV_ONLY_REQUEST_KEYS.has(key) || ENV_ONLY_REQUEST_KEYS.has(key.toLowerCase())) {
        return c.json(
          {
            success: false,
            error: `機敏設定「${key}」僅限透過環境變數設定，禁止寫入資料庫`,
            code: 'SECRET_KEY_FORBIDDEN',
          },
          400
        );
      }
    }

    const parsed = UpdateSettingsRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      const first = parsed.error.issues[0];
      return c.json(
        {
          success: false,
          error: first?.message ?? '設定欄位格式錯誤',
          code: 'VALIDATION_ERROR',
        },
        400
      );
    }

    const d = parsed.data;

    // The bridge URL is locked when configured via the environment variable.
    if (
      readEnvString(c.env, 'SECONDARY_BOT_URL') !== '' &&
      d.secondary_bot_url !== undefined
    ) {
      return c.json(
        {
          success: false,
          error: '橋接網址由環境變數 SECONDARY_BOT_URL 鎖定，無法由後台修改',
          code: 'BRIDGE_URL_ENV_LOCKED',
        },
        400
      );
    }

    const batch: Array<readonly [string, string]> = [];
    if (d.remind_time !== undefined) batch.push(['remind_time', d.remind_time]);
    if (d.is_active !== undefined) {
      batch.push(['is_active', d.is_active === true || d.is_active === '1' ? '1' : '0']);
    }
    if (d.line_group_id !== undefined) batch.push(['line_group_id', d.line_group_id]);
    if (d.weather_enabled !== undefined) {
      batch.push([
        'weather_enabled',
        d.weather_enabled === true || d.weather_enabled === '1' ? '1' : '0',
      ]);
    }
    if (d.weather_location !== undefined) batch.push(['weather_location', d.weather_location]);
    if (d.site_url !== undefined) batch.push(['site_url', d.site_url]);
    if (d.secondary_bot_enabled !== undefined) {
      batch.push([
        'secondary_bot_enabled',
        d.secondary_bot_enabled === true || d.secondary_bot_enabled === '1' ? '1' : '0',
      ]);
    }
    if (d.secondary_bot_target !== undefined) {
      batch.push(['secondary_bot_target', d.secondary_bot_target]);
    }
    if (d.secondary_bot_url !== undefined) {
      batch.push(['secondary_bot_url', d.secondary_bot_url]);
    }

    await setSettingsBatch(c.env, batch);
    await invalidatePublicConfigCache();
    if (batch.length > 0) {
      await recordAuditLog(c.env, {
        actorUserId: c.get('user')!.userId,
        action: 'settings_update',
        target: 'settings',
        detail: { keys: batch.map(([k]) => k) },
      });
    }
    return c.json({ success: true });
  });

  // -------------------------------------------------------------------------
  // LINE Quota & Reminder Preview / Send
  // -------------------------------------------------------------------------

  async function handleLineQuota(c: Context<AppEnv>): Promise<Response> {
    c.header('Cache-Control', 'no-store');
    const lineCred = readEnvString(c.env, 'LINE_CHANNEL_ACCESS_TOKEN');
    const [official, localMonthlyPushes] = await Promise.all([
      getLineQuotaInfo(lineCred),
      getMonthlyPushCount(c.env),
    ]);

    return c.json(
      LineQuotaResponseSchema.parse({
        success: true,
        data: {
          type: official.type,
          value: official.value,
          totalUsage: official.totalUsage,
          remaining: official.remaining,
          localMonthlyPushes,
        },
      })
    );
  }

  router.get('/api/line-quota', requireAdmin, handleLineQuota);
  router.get('/api/line/quota', requireAdmin, handleLineQuota);

  async function handleReminderPreview(c: Context<AppEnv>): Promise<Response> {
    c.header('Cache-Control', 'no-store');
    const refDateStr = c.req.query('referenceDate');
    if (refDateStr !== undefined && refDateStr !== '' && !isValidDateKey(refDateStr)) {
      return c.json(
        { success: false, error: '無效的參考日期格式 (預期有效的 YYYY-MM-DD)', code: 'VALIDATION_ERROR' },
        400
      );
    }
    const data = await buildTomorrowPreview(
      c.env,
      refDateStr && isValidDateKey(refDateStr) ? refDateStr : new Date()
    );
    return c.json(ReminderPreviewResponseSchema.parse({ success: true, data }));
  }

  router.get('/api/reminder/preview', requireAdmin, handleReminderPreview);
  router.get('/api/preview-tomorrow', requireAdmin, handleReminderPreview);

  async function handleReminderSend(c: Context<AppEnv>): Promise<Response> {
    let targetDate: string | undefined;
    let targetGroupId: string | undefined;

    const rawText = await c.req.text().catch(() => '');
    if (rawText.trim()) {
      let rawJson: unknown;
      try {
        rawJson = JSON.parse(rawText);
      } catch {
        return c.json(
          { success: false, error: '請求內容必須為有效的 JSON 格式', code: 'INVALID_JSON' },
          400
        );
      }
      const parsed = SendReminderRequestSchema.safeParse(rawJson);
      if (!parsed.success) {
        return c.json(
          {
            success: false,
            error: parsed.error.issues[0]?.message ?? '參數格式錯誤',
            code: 'VALIDATION_ERROR',
          },
          400
        );
      }
      targetDate = parsed.data.date;
      targetGroupId = parsed.data.targetGroupId;
    }

    try {
      const res = await sendDailyReminder(c.env, {
        forceSend: true,
        targetDate,
        targetGroupId,
      });
      if (res.skipped) {
        return c.json({ success: false, error: '推播略過', code: 'SKIPPED' }, 400);
      }
      await recordAuditLog(c.env, {
        actorUserId: c.get('user')!.userId,
        action: 'reminder_send',
        target: targetDate ?? 'auto',
        detail: { targetGroupId: targetGroupId ?? null, via: res.via },
      });
      return c.json(
        SendReminderResponseSchema.parse({
          success: true,
          targetDate: res.targetDate,
          targetGroupId: res.targetGroupId,
          message: res.message,
        })
      );
    } catch (err) {
      // Expected when an admin explicitly targets a bridge-only group mid: the
      // official API cannot reach it, so surface a clear, non-logged error.
      const isSecondaryOnlyTarget =
        typeof err === 'object' &&
        err !== null &&
        (err as { code?: unknown }).code === 'SECONDARY_ONLY_TARGET';
      if (isSecondaryOnlyTarget) {
        const message =
          typeof (err as { message?: unknown }).message === 'string'
            ? (err as { message: string }).message
            : '這個群組只能由副帳號推播，副帳號目前未就緒或發送失敗，請稍後再試';
        return c.json(
          { success: false, error: message, code: 'SECONDARY_ONLY_TARGET' },
          400
        );
      }
      console.error('[admin-reminder-send]', err);
      return c.json(
        {
          success: false,
          error: '發送推播失敗，請稍後再試',
          code: 'SEND_FAILED',
        },
        400
      );
    }
  }

  router.post('/api/reminder/send', pushLimiter, requireAdmin, handleReminderSend);
  router.post('/api/send-test', pushLimiter, requireAdmin, handleReminderSend);

  return router;
}
