// Admin routes for Google Classroom OAuth connection, course selection, and manual sync.

import { Hono } from 'hono';
import { getSettings, setSetting } from '../db/repositories.ts';
import {
  countGoogleClassroomItems,
  getGoogleClassroomAuth,
  listGoogleClassroomCourses,
  listRecentGoogleClassroomItems,
  setGoogleClassroomCourseEnabled,
} from '../db/googleClassroom.ts';
import { createRateLimiter, requireAdmin, type AppEnv } from '../security.ts';
import { recordAuditLog } from '../services/auditLog.ts';
import {
  buildGoogleClassroomAuthUrl,
  disconnectGoogleClassroom,
  exchangeGoogleClassroomCode,
  getGoogleClassroomAddedRecords,
  getGoogleClassroomRedirectUri,
  isGoogleClassroomOAuthConfigured,
  syncGoogleClassroom,
  verifyGoogleOAuthState,
} from '../services/googleClassroom.ts';

export function createGoogleClassroomRoutes(): Hono<AppEnv> {
  const router = new Hono<AppEnv>();

  const syncLimiter = createRateLimiter({
    windowMs: 60_000,
    maxRequests: 6,
    message: 'Google Classroom 同步過於頻繁，請稍後再試',
    keyStrategy: 'user-or-ip',
  });

  const writeLimiter = createRateLimiter({
    windowMs: 60_000,
    maxRequests: 20,
    message: 'Google Classroom 設定更新過於頻繁，請稍後再試',
    keyStrategy: 'user-or-ip',
  });

  const oauthCallbackLimiter = createRateLimiter({
    windowMs: 5 * 60_000,
    maxRequests: 15,
    message: 'OAuth 授權回呼次數過多，請稍後再試',
  });

  router.get('/api/admin/google-classroom/status', requireAdmin, async (c) => {
    c.header('Cache-Control', 'no-store');
    const [auth, settings, courses, recentItems, itemCount] = await Promise.all([
      getGoogleClassroomAuth(c.env),
      getSettings(c.env),
      listGoogleClassroomCourses(c.env),
      listRecentGoogleClassroomItems(c.env, 50),
      countGoogleClassroomItems(c.env),
    ]);
    const addedRecords = await getGoogleClassroomAddedRecords(c.env, recentItems);

    return c.json({
      success: true,
      data: {
        configured: isGoogleClassroomOAuthConfigured(c.env),
        connected: Boolean(auth && auth.encrypted_refresh_token),
        email: auth?.account_email ?? '',
        autoSyncEnabled: (settings.google_classroom_auto_sync ?? '1') !== '0',
        connectedAt: auth?.connected_at ?? 0,
        lastSyncedAt: auth?.last_synced_at ?? 0,
        lastError: auth?.last_error ?? '',
        courseCount: courses.length,
        itemCount,
        redirectUri: getGoogleClassroomRedirectUri(c.env, c.req.url),
        courses,
        recentItems,
        addedRecords,
      },
    });
  });

  router.get('/api/admin/google-classroom/connect', requireAdmin, writeLimiter, async (c) => {
    c.header('Cache-Control', 'no-store');
    if (!isGoogleClassroomOAuthConfigured(c.env)) {
      return c.json(
        {
          success: false,
          error: '尚未設定 GOOGLE_OAUTH_CLIENT_ID 與 GOOGLE_OAUTH_CLIENT_SECRET 環境變數',
          code: 'OAUTH_NOT_CONFIGURED',
        },
        503
      );
    }
    const adminUser = c.get('user')!;
    const authUrl = await buildGoogleClassroomAuthUrl(c.env, adminUser.userId, c.req.url);
    return c.json({ success: true, data: { authUrl } });
  });

  // Google OAuth redirect callback (verified via HMAC-signed state, no bearer header on browser redirect)
  router.get('/api/admin/google-classroom/callback', oauthCallbackLimiter, async (c) => {
    c.header('Cache-Control', 'no-store');
    const errorParam = c.req.query('error');
    if (errorParam) {
      return c.redirect(
        `/admin/?tab=classroom&gc_error=${encodeURIComponent(errorParam)}`,
        302
      );
    }

    const code = (c.req.query('code') ?? '').trim();
    const state = (c.req.query('state') ?? '').trim();
    if (!code || !state) {
      return c.redirect('/admin/?tab=classroom&gc_error=missing_params', 302);
    }

    const verified = await verifyGoogleOAuthState(c.env, state);
    if (!verified) {
      return c.redirect('/admin/?tab=classroom&gc_error=invalid_state', 302);
    }

    try {
      const redirectUri = getGoogleClassroomRedirectUri(c.env, c.req.url);
      const { accountEmail } = await exchangeGoogleClassroomCode(c.env, code, redirectUri);
      await recordAuditLog(c.env, {
        actorUserId: verified.userId,
        action: 'google_classroom_connect',
        target: accountEmail,
      });
      // Kick off an initial read-only sync of courses & items (without flooding todos until ready, or with todos)
      await syncGoogleClassroom(c.env, { addTodos: true }).catch(() => undefined);
      return c.redirect('/admin/?tab=classroom&gc_connected=1', 302);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'oauth_failed';
      return c.redirect(
        `/admin/?tab=classroom&gc_error=${encodeURIComponent(msg.slice(0, 120))}`,
        302
      );
    }
  });

  router.post('/api/admin/google-classroom/disconnect', requireAdmin, writeLimiter, async (c) => {
    c.header('Cache-Control', 'no-store');
    await disconnectGoogleClassroom(c.env);
    await recordAuditLog(c.env, {
      actorUserId: c.get('user')?.userId ?? null,
      action: 'google_classroom_disconnect',
      target: 'google_classroom',
    });
    return c.json({ success: true });
  });

  router.patch('/api/admin/google-classroom/settings', requireAdmin, writeLimiter, async (c) => {
    c.header('Cache-Control', 'no-store');
    let body: { autoSyncEnabled?: unknown } = {};
    try {
      body = (await c.req.json()) as { autoSyncEnabled?: unknown };
    } catch {
      return c.json({ success: false, error: '無效的 JSON 格式', code: 'INVALID_JSON' }, 400);
    }
    if (typeof body.autoSyncEnabled !== 'boolean') {
      return c.json({ success: false, error: 'autoSyncEnabled 必須為布林值', code: 'VALIDATION_ERROR' }, 400);
    }
    await setSetting(c.env, 'google_classroom_auto_sync', body.autoSyncEnabled ? '1' : '0');
    return c.json({ success: true, data: { autoSyncEnabled: body.autoSyncEnabled } });
  });

  router.patch('/api/admin/google-classroom/courses/:courseId', requireAdmin, writeLimiter, async (c) => {
    c.header('Cache-Control', 'no-store');
    const courseId = c.req.param('courseId').trim();
    if (!courseId) {
      return c.json({ success: false, error: '缺少 courseId', code: 'VALIDATION_ERROR' }, 400);
    }
    let body: { enabled?: unknown } = {};
    try {
      body = (await c.req.json()) as { enabled?: unknown };
    } catch {
      return c.json({ success: false, error: '無效的 JSON 格式', code: 'INVALID_JSON' }, 400);
    }
    if (typeof body.enabled !== 'boolean') {
      return c.json({ success: false, error: 'enabled 必須為布林值', code: 'VALIDATION_ERROR' }, 400);
    }
    const ok = await setGoogleClassroomCourseEnabled(c.env, courseId, body.enabled);
    if (!ok) {
      return c.json({ success: false, error: '找不到這門課程', code: 'NOT_FOUND' }, 404);
    }
    return c.json({ success: true });
  });

  router.post('/api/admin/google-classroom/sync', requireAdmin, syncLimiter, async (c) => {
    c.header('Cache-Control', 'no-store');
    const summary = await syncGoogleClassroom(c.env, { addTodos: true });
    if (summary.error) {
      return c.json(
        { success: false, error: summary.error, code: 'CLASSROOM_SYNC_FAILED' },
        502
      );
    }
    return c.json({ success: true, data: summary });
  });

  return router;
}
