import { Hono } from 'hono';
import {
  CreateScheduleRequestSchema,
  ScheduleListResponseSchema,
  UpdateScheduleRequestSchema,
} from '../../../shared/contracts.ts';
import {
  createSchedule,
  deleteSchedule,
  listSchedules,
  updateSchedule,
} from '../db/repositories.ts';
import { createRateLimiter, requireAdmin, requireAuth, type AppEnv } from '../security.ts';
import { parseJsonBody } from './validate.ts';

export function createScheduleRoutes(): Hono<AppEnv> {
  const router = new Hono<AppEnv>();

  const writeLimiter = createRateLimiter({
    windowMs: 60_000,
    maxRequests: 60,
    message: '資料變更操作過於頻繁，請稍後再試',
  });

  router.get('/api/schedules', requireAuth, async (c) => {
    c.header('Cache-Control', 'no-store');
    const rawDow = c.req.query('day_of_week');
    let dayOfWeek: number | null = null;
    if (rawDow !== undefined && rawDow !== '') {
      const parsed = Number(rawDow);
      if (Number.isInteger(parsed) && parsed >= 0 && parsed <= 7) {
        dayOfWeek = parsed;
      }
    }
    const data = await listSchedules(c.env, dayOfWeek);
    return c.json(ScheduleListResponseSchema.parse({ success: true, data }));
  });

  router.post('/api/schedules', writeLimiter, requireAdmin, async (c) => {
    const parsed = await parseJsonBody(c, CreateScheduleRequestSchema);
    if (!parsed.ok) return parsed.response;

    const created = await createSchedule(c.env, parsed.data);
    return c.json({ success: true, id: created.id, data: created });
  });

  router.put('/api/schedules/:id', writeLimiter, requireAdmin, async (c) => {
    const id = Number(c.req.param('id'));
    if (!Number.isInteger(id) || id <= 0) {
      return c.json({ success: false, error: '無效的行程 ID', code: 'VALIDATION_ERROR' }, 400);
    }

    const parsed = await parseJsonBody(c, UpdateScheduleRequestSchema);
    if (!parsed.ok) return parsed.response;

    const updated = await updateSchedule(c.env, id, parsed.data);
    if (!updated) {
      return c.json({ success: false, error: '找不到指定的行程', code: 'NOT_FOUND' }, 404);
    }
    return c.json({ success: true, data: updated });
  });

  router.delete('/api/schedules/:id', writeLimiter, requireAdmin, async (c) => {
    const id = Number(c.req.param('id'));
    if (!Number.isInteger(id) || id <= 0) {
      return c.json({ success: false, error: '無效的行程 ID', code: 'VALIDATION_ERROR' }, 400);
    }
    const deleted = await deleteSchedule(c.env, id);
    if (!deleted) {
      return c.json({ success: false, error: '找不到指定的行程', code: 'NOT_FOUND' }, 404);
    }
    return c.json({ success: true });
  });

  return router;
}
