import { Hono } from 'hono';
import { HealthResponseSchema } from '../../../shared/contracts.ts';
import type { AppEnv } from '../security.ts';

export function createHealthRoutes(): Hono<AppEnv> {
  const router = new Hono<AppEnv>();

  router.get('/health', async (c) => {
    c.header('Cache-Control', 'no-store, no-cache, must-revalidate');
    let dbOk = false;
    try {
      const row = await c.env.DB.prepare('SELECT 1 AS ok').first<{ ok: number }>();
      dbOk = row?.ok === 1;
    } catch {
      dbOk = false;
    }

    const payload = HealthResponseSchema.parse({
      success: true,
      status: dbOk ? 'ok' : 'degraded',
      service: 'morrow-worker',
      timestamp: new Date().toISOString(),
      dbOk,
    });

    return c.json(payload, dbOk ? 200 : 503);
  });

  return router;
}
