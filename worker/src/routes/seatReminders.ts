import { Hono } from 'hono';
import { z } from 'zod';
import {
  CreateSeatReminderRequestSchema,
  SeatReminderAiApplyRequestSchema,
  SeatReminderAiPlanRequestSchema,
  SeatReminderAiPlanResponseSchema,
  UpdateSeatReminderRequestSchema,
} from '../../../shared/contracts.ts';
import { createRateLimiter, requireAdmin, type AppEnv } from '../security.ts';
import { invalidateDutiesTodayCache } from '../services/edgeCache.ts';
import {
  SeatReminderValidationError,
  createSeatReminder,
  deleteSeatReminder,
  executeSeatReminder,
  getAllSeatReminders,
  planSeatReminderWithAi,
  resetSeatReminderState,
  setSeatReminderNextSeat,
  updateSeatReminder,
} from '../services/seatReminders.ts';
import { parseJsonBody } from './validate.ts';

const NextSeatBodySchema = z.object({
  nextSeat: z.union([z.number().int().min(1).max(99), z.string().regex(/^\d{1,2}$/)]),
});

const TriggerBodySchema = z.object({
  sendLine: z.union([z.boolean(), z.literal('true'), z.literal('false')]).optional(),
  manualSeats: z.union([z.array(z.number().int().min(1).max(99)), z.string()]).optional(),
});

export function createSeatReminderRoutes(): Hono<AppEnv> {
  const router = new Hono<AppEnv>();

  const writeLimiter = createRateLimiter({
    windowMs: 60_000,
    maxRequests: 60,
    message: '資料變更操作過於頻繁，請稍後再試',
  });

  const pushLimiter = createRateLimiter({
    windowMs: 60_000,
    maxRequests: 6,
    message: '推播發送過於頻繁，請稍後再試',
  });

  router.get('/api/seat-reminders', requireAdmin, async (c) => {
    c.header('Cache-Control', 'no-store');
    const items = await getAllSeatReminders(c.env);
    return c.json({ success: true, data: items });
  });

  router.post('/api/seat-reminders', writeLimiter, requireAdmin, async (c) => {
    const parsed = await parseJsonBody(c, CreateSeatReminderRequestSchema);
    if (!parsed.ok) return parsed.response;

    const raw = parsed.raw as Record<string, unknown>;
    try {
      const created = await createSeatReminder(c.env, {
        ...parsed.data,
        next_seat:
          typeof raw.next_seat === 'number' || typeof raw.next_seat === 'string'
            ? Number(raw.next_seat)
            : undefined,
        fixed_groups: raw.fixed_groups,
        anchor_week_start:
          typeof raw.anchor_week_start === 'string' ? raw.anchor_week_start : undefined,
      });
      await invalidateDutiesTodayCache();
      return c.json({ success: true, data: created, message: '客製化座號提醒已成功建立！' });
    } catch (err) {
      if (err instanceof SeatReminderValidationError) {
        return c.json({ success: false, error: err.message, code: 'VALIDATION_ERROR' }, 400);
      }
      console.error('[seat-reminders]', err);
      return c.json(
        {
          success: false,
          error: '建立座號提醒失敗，請確認輸入內容是否正確',
          code: 'VALIDATION_ERROR',
        },
        400
      );
    }
  });

  router.post('/api/seat-reminders/ai-plan', writeLimiter, requireAdmin, async (c) => {
    const parsed = await parseJsonBody(c, SeatReminderAiPlanRequestSchema);
    if (!parsed.ok) return parsed.response;

    const planned = await planSeatReminderWithAi(c.env, parsed.data.instruction);
    return c.json(
      SeatReminderAiPlanResponseSchema.parse({
        success: true,
        data: planned,
        message: '已成功分析排人邏輯！',
      })
    );
  });

  router.post('/api/seat-reminders/ai-apply', writeLimiter, requireAdmin, async (c) => {
    let raw: unknown;
    try {
      raw = await c.req.json();
    } catch {
      return c.json(
        { success: false, error: '請求內容必須為有效的 JSON 格式', code: 'INVALID_JSON' },
        400
      );
    }

    const applyParsed = SeatReminderAiApplyRequestSchema.safeParse(raw);
    if (applyParsed.success) {
      const created = [];
      for (const r of applyParsed.data.reminders) {
        created.push(await createSeatReminder(c.env, r));
      }
      if (created.length > 0) {
        await invalidateDutiesTodayCache();
      }
      const reminders = await getAllSeatReminders(c.env);
      return c.json({
        success: true,
        message: `已成功套用 ${created.length} 筆座號提醒排程`,
        data: created,
        reminders,
      });
    }

    const instParsed = SeatReminderAiPlanRequestSchema.safeParse(raw);
    if (instParsed.success) {
      const planned = await planSeatReminderWithAi(c.env, instParsed.data.instruction);
      const created = [];
      for (const r of planned) {
        created.push(await createSeatReminder(c.env, r));
      }
      if (created.length > 0) {
        await invalidateDutiesTodayCache();
      }
      const reminders = await getAllSeatReminders(c.env);
      return c.json({
        success: true,
        message: `已成功建立 ${created.length} 筆座號提醒排程`,
        data: created,
        reminders,
      });
    }

    return c.json(
      { success: false, error: '請提供 reminders 陣列或 instruction 指令', code: 'VALIDATION_ERROR' },
      400
    );
  });

  router.put('/api/seat-reminders/:id', writeLimiter, requireAdmin, async (c) => {
    const id = Number(c.req.param('id'));
    if (!Number.isInteger(id) || id <= 0) {
      return c.json({ success: false, error: '無效的提醒 ID', code: 'VALIDATION_ERROR' }, 400);
    }
    const parsed = await parseJsonBody(c, UpdateSeatReminderRequestSchema);
    if (!parsed.ok) return parsed.response;

    const raw = parsed.raw as Record<string, unknown>;
    try {
      const updated = await updateSeatReminder(c.env, id, {
        ...parsed.data,
        next_seat:
          raw.next_seat !== undefined && raw.next_seat !== null && String(raw.next_seat).trim() !== ''
            ? Number(raw.next_seat)
            : undefined,
        fixed_groups: raw.fixed_groups,
        anchor_week_start:
          typeof raw.anchor_week_start === 'string' ? raw.anchor_week_start : undefined,
      });
      if (!updated) {
        return c.json({ success: false, error: '找不到指定的座號提醒項目', code: 'NOT_FOUND' }, 404);
      }
      await invalidateDutiesTodayCache();
      return c.json({ success: true, data: updated, message: '客製化座號提醒已更新！' });
    } catch (err) {
      if (err instanceof SeatReminderValidationError) {
        return c.json({ success: false, error: err.message, code: 'VALIDATION_ERROR' }, 400);
      }
      console.error('[seat-reminders]', err);
      return c.json(
        {
          success: false,
          error: '更新座號提醒失敗，請確認輸入內容是否正確',
          code: 'VALIDATION_ERROR',
        },
        400
      );
    }
  });

  router.delete('/api/seat-reminders/:id', writeLimiter, requireAdmin, async (c) => {
    const id = Number(c.req.param('id'));
    if (!Number.isInteger(id) || id <= 0) {
      return c.json({ success: false, error: '無效的提醒 ID', code: 'VALIDATION_ERROR' }, 400);
    }
    const deleted = await deleteSeatReminder(c.env, id);
    if (!deleted) {
      return c.json({ success: false, error: '找不到指定的座號提醒項目', code: 'NOT_FOUND' }, 404);
    }
    await invalidateDutiesTodayCache();
    return c.json({ success: true, message: '座號提醒已刪除' });
  });

  router.post('/api/seat-reminders/:id/reset', writeLimiter, requireAdmin, async (c) => {
    const id = Number(c.req.param('id'));
    if (!Number.isInteger(id) || id <= 0) {
      return c.json({ success: false, error: '無效的提醒 ID', code: 'VALIDATION_ERROR' }, 400);
    }
    const updated = await resetSeatReminderState(c.env, id);
    if (!updated) {
      return c.json({ success: false, error: '找不到指定的座號提醒項目', code: 'NOT_FOUND' }, 404);
    }
    await invalidateDutiesTodayCache();
    return c.json({ success: true, data: updated, message: '已重設該提醒之進度紀錄' });
  });

  router.post('/api/seat-reminders/:id/next-seat', writeLimiter, requireAdmin, async (c) => {
    const id = Number(c.req.param('id'));
    if (!Number.isInteger(id) || id <= 0) {
      return c.json({ success: false, error: '無效的提醒 ID', code: 'VALIDATION_ERROR' }, 400);
    }
    const parsed = await parseJsonBody(c, NextSeatBodySchema);
    if (!parsed.ok) return parsed.response;

    try {
      const seat = Number(parsed.data.nextSeat);
      const updated = await setSeatReminderNextSeat(c.env, id, seat);
      if (!updated) {
        return c.json(
          { success: false, error: '找不到指定的座號提醒項目', code: 'NOT_FOUND' },
          404
        );
      }
      await invalidateDutiesTodayCache();
      return c.json({
        success: true,
        data: updated,
        message: `已將「${updated.title}」下次起始座號設定為 ${seat} 號！`,
      });
    } catch (err) {
      if (err instanceof SeatReminderValidationError) {
        return c.json({ success: false, error: err.message, code: 'VALIDATION_ERROR' }, 400);
      }
      console.error('[seat-reminders]', err);
      return c.json(
        {
          success: false,
          error: '設定起始座號失敗，請確認座號是否正確',
          code: 'VALIDATION_ERROR',
        },
        400
      );
    }
  });

  router.post('/api/seat-reminders/:id/trigger', pushLimiter, requireAdmin, async (c) => {
    const id = Number(c.req.param('id'));
    if (!Number.isInteger(id) || id <= 0) {
      return c.json({ success: false, error: '無效的提醒 ID', code: 'VALIDATION_ERROR' }, 400);
    }

    let sendLine = false;
    let manualSeats: number[] | string | null = null;
    const rawText = await c.req.text().catch(() => '');
    if (rawText.trim()) {
      let raw: unknown;
      try {
        raw = JSON.parse(rawText);
      } catch {
        return c.json(
          { success: false, error: '請求內容必須為有效的 JSON 格式', code: 'INVALID_JSON' },
          400
        );
      }
      const parsed = TriggerBodySchema.safeParse(raw);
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
      sendLine = parsed.data.sendLine === true || parsed.data.sendLine === 'true';
      manualSeats = parsed.data.manualSeats ?? null;
    }

    try {
      const result = await executeSeatReminder(c.env, id, {
        sendLine,
        dryRun: false,
        manualSeats,
      });
      await invalidateDutiesTodayCache();
      const assignedText = result.assignedList.map((a) => a.label).join('、');
      if (sendLine && !result.pushSent) {
        // Keep upstream LINE/fetch details out of the client response; log them instead.
        console.error('[seat-reminders] push failed', result.pushError);
        return c.json({
          success: true,
          // Never return raw upstream LINE/fetch error text to the browser.
          data: { ...result, pushError: null },
          message: `已排定號碼（${assignedText}），但 LINE 推播失敗，請稍後再試（輪值進度已更新）`,
        });
      }
      return c.json({
        success: true,
        data: result,
        message: sendLine
          ? `已排定號碼（${assignedText}）並成功推播至 LINE 群組！`
          : `已排定號碼：${assignedText}`,
      });
    } catch (err) {
      console.error('[seat-reminders]', err);
      return c.json(
        {
          success: false,
          error: '觸發座號提醒失敗，請稍後再試',
          code: 'TRIGGER_FAILED',
        },
        400
      );
    }
  });

  return router;
}
