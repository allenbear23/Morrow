import { Hono } from 'hono';
import { HealthResponseSchema } from '../../shared/contracts.ts';
import { getTaipeiNowParts } from '../../shared/dates.ts';

export interface WorkerEnv {
  readonly DB: D1Database;
  readonly ASSETS?: Fetcher;
  readonly LINE_CHANNEL_ACCESS_TOKEN?: string;
  readonly LINE_CHANNEL_SECRET?: string;
  readonly LINE_CHANNEL_ID?: string;
  readonly LINE_LIFF_ID?: string;
  readonly LINE_GROUP_ID?: string;
  readonly GEMINI_API_KEY?: string;
  readonly ADMIN_KEY?: string;
  readonly ADMIN_USER_IDS?: string;
  readonly SESSION_SECRET?: string;
  readonly CLOUDFLARE_TURNSTILE_SITE_KEY?: string;
  readonly CLOUDFLARE_TURNSTILE_SECRET_KEY?: string;
  readonly SITE_URL?: string;
  readonly WEATHER_ENABLED?: string;
  readonly WEATHER_LOCATION?: string;
  readonly SECONDARY_BOT_ENABLED?: string;
  readonly SECONDARY_BOT_URL?: string;
}

const app = new Hono<{ Bindings: WorkerEnv }>();

app.get('/health', async (c) => {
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

app.get('/tutorial', (c) => c.redirect('/guide/', 301));
app.get('/tutorial/*', (c) => c.redirect('/guide/', 301));

app.all('/api/*', (c) =>
  c.json(
    {
      success: false,
      error: 'Endpoint not found',
      code: 'NOT_FOUND',
    },
    404
  )
);

app.all('*', async (c) => {
  if (c.env.ASSETS) {
    return c.env.ASSETS.fetch(c.req.raw);
  }
  return c.json({ success: false, error: 'Not found', code: 'NOT_FOUND' }, 404);
});

export default {
  fetch: app.fetch,
  async scheduled(
    controller: ScheduledController,
    _env: WorkerEnv,
    _ctx: ExecutionContext
  ): Promise<void> {
    const taipei = getTaipeiNowParts(new Date(controller.scheduledTime));
    // Phase 2 backend worker replaces this stub with daily reminder, seat duty,
    // and retention cleanup dispatch guarded by Asia/Taipei windows.
    console.log(`[Morrow Cron] tick ${taipei.dateKey} ${taipei.timeHHMM} Asia/Taipei`);
  },
};
