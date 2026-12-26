import { Hono } from 'hono';
import type { WorkerEnv } from './env.ts';
import {
  authenticateMiddleware,
  createRateLimiter,
  securityHeadersMiddleware,
  type AppEnv,
} from './security.ts';
import { createHealthRoutes } from './routes/health.ts';
import { createAuthRoutes } from './routes/auth.ts';
import { createScheduleRoutes } from './routes/schedules.ts';
import { createTodoRoutes } from './routes/todos.ts';
import { createContributionRoutes } from './routes/contributions.ts';
import { createAiRoutes } from './routes/ai.ts';
import { createSeatReminderRoutes } from './routes/seatReminders.ts';
import { createAdminRoutes } from './routes/admin.ts';
import { createSecondaryBotRoutes } from './routes/secondaryBot.ts';
import { createBridgeSettingsRoutes } from './routes/bridgeSettings.ts';
import { createPresentationRoutes } from './routes/presentations.ts';
import { createMusicRoutes } from './routes/music.ts';
import { createGoogleClassroomRoutes } from './routes/googleClassroom.ts';
import { createWebhookRoutes } from './routes/webhook.ts';
import { runScheduledCron } from './services/cron.ts';
import { BRIDGE_KEEPALIVE_CRON, pingBridgeHealth } from './services/bridgeKeepAlive.ts';

export type { WorkerEnv } from './env.ts';

export function createApp(): Hono<AppEnv> {
  const app = new Hono<AppEnv>();

  app.use('*', securityHeadersMiddleware);

  // Bridge-internal settings API is registered before the general rate limiter
  // and session authentication so the external bridge authenticates with its
  // own SECONDARY_BOT_TOKEN bearer secret instead of an admin session.
  app.route('/', createBridgeSettingsRoutes());

  const generalApiLimiter = createRateLimiter({
    windowMs: 60_000,
    // A whole class shares one school address, and an open song page alone asks 10 times a minute.
    maxRequests: 1200,
    message: '請求過於頻繁，請稍後再試',
  });
  app.use('/api/*', generalApiLimiter);
  app.use('/api/*', async (c, next) => {
    const path = c.req.path;
    if (
      path === '/api/public-config' ||
      path === '/api/webhook' ||
      path === '/api/admin/google-classroom/callback'
    ) {
      c.set('user', null);
      c.set('sessionToken', null);
      return next();
    }
    return authenticateMiddleware(c, next);
  });

  app.route('/', createHealthRoutes());
  app.route('/', createAuthRoutes());
  app.route('/', createScheduleRoutes());
  app.route('/', createTodoRoutes());
  app.route('/', createContributionRoutes());
  app.route('/', createAiRoutes());
  app.route('/', createSeatReminderRoutes());
  app.route('/', createAdminRoutes());
  app.route('/', createSecondaryBotRoutes());
  app.route('/', createPresentationRoutes());
  app.route('/', createMusicRoutes());
  app.route('/', createGoogleClassroomRoutes());
  app.route('/', createWebhookRoutes());

  app.get('/tutorial', (c) => c.redirect('/guide/', 301));
  app.get('/tutorial/*', (c) => c.redirect('/guide/', 301));
  app.get('/d', (c) => c.redirect('/slides/desk/', 302));
  app.get('/desk', (c) => c.redirect('/slides/desk/', 302));
  app.get('/m', (c) => c.redirect('/music/play/', 302));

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
    if (!c.env.ASSETS) {
      return c.json({ success: false, error: 'Not found', code: 'NOT_FOUND' }, 404);
    }

    const assetResp = await c.env.ASSETS.fetch(c.req.raw);
    const pathname = new URL(c.req.url).pathname;

    if (pathname.startsWith('/fonts/') && pathname.endsWith('.woff2') && assetResp.ok) {
      const headers = new Headers(assetResp.headers);
      headers.set('Content-Type', 'font/woff2');
      headers.set('Cache-Control', 'public, max-age=31536000, immutable');
      return new Response(assetResp.body, {
        status: assetResp.status,
        statusText: assetResp.statusText,
        headers,
      });
    }

    return assetResp;
  });

  app.onError((err, c) => {
    console.error('[worker]', err);
    c.header('Cache-Control', 'no-store');
    c.header('X-Content-Type-Options', 'nosniff');
    const pathname = new URL(c.req.url).pathname;
    if (pathname.startsWith('/api/')) {
      return c.json(
        {
          success: false,
          error: '伺服器內部錯誤，請稍後再試',
          code: 'INTERNAL_SERVER_ERROR',
        },
        500
      );
    }
    return c.text('Internal Server Error', 500);
  });

  return app;
}

const app = createApp();

export default {
  fetch: app.fetch,
  async scheduled(
    controller: ScheduledController,
    env: WorkerEnv,
    ctx: ExecutionContext
  ): Promise<void> {
    if (controller.cron === BRIDGE_KEEPALIVE_CRON) {
      ctx.waitUntil(pingBridgeHealth(env).then(() => undefined));
      return;
    }
    ctx.waitUntil(runScheduledCron(env, controller.scheduledTime));
  },
};
