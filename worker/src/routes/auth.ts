import { Hono } from 'hono';
import type { MiddlewareHandler } from 'hono';
import { z } from 'zod';
import {
  AdminLoginRequestSchema,
  AdminLoginResponseSchema,
  AuthSessionRequestSchema,
  AuthSessionResponseSchema,
  ClaimAdminRequestSchema,
  LogoutResponseSchema,
  PublicConfigResponseSchema,
  UserProfileUpdateRequestSchema,
  UserProfileUpdateResponseSchema,
} from '../../../shared/contracts.ts';
import { SEMESTER_START_KEY, TOTAL_WEEKS } from '../../../shared/school.ts';
import { getEnvAdminUserIds, readEnvString } from '../env.ts';
import {
  claimAdminUser,
  getSettings,
  getUser,
  isUserAdmin,
  claimSeat,
  recordUser,
} from '../db/repositories.ts';
import { createClassroomAccessKey } from '../db/presentations.ts';
import {
  approveQrLoginChallenge,
  consumeApprovedQrLoginChallenge,
  createQrLoginChallenge,
  getQrLoginChallenge,
  rejectQrLoginChallenge,
} from '../db/qrLogin.ts';
import {
  buildAdminCookieHeader,
  buildClassroomDeskCookieHeader,
  renewSession,
  createRateLimiter,
  createSession,
  generateClassroomKeyCode,
  getClientIp,
  hashClassroomKeyCode,
  isCrossSiteCookieMutation,
  requireAdmin,
  requireAuth,
  revokeSession,
  signClassroomDeskToken,
  timingSafeEqualStrings,
  verifyTurnstileToken,
  type AppEnv,
} from '../security.ts';
import { recordAuditLog } from '../services/auditLog.ts';
import {
  exchangeLineAuthCode,
  verifyLineAccessToken,
  verifyLineIdToken,
  type VerifiedLineProfile,
} from '../services/line.ts';
import {
  PUBLIC_CONFIG_EDGE_CACHE_POLICY,
  edgeJsonResponse,
  invalidateDutiesTodayCache,
  invalidateLeaderboardCache,
  publicConfigCacheKey,
  serveWithEdgeCache,
} from '../services/edgeCache.ts';
import { verifyClassAccess } from '../services/classAccess.ts';
import { parseJsonBody } from './validate.ts';

const QR_LOGIN_TTL_MS = 3 * 60_000;
const QR_LOGIN_ID_RE = /^[a-f0-9]{32}$/;

const QrLoginInitRequestSchema = z.object({
  target: z.enum(['admin', 'desk']).optional().default('admin'),
});

const QrLoginPollRequestSchema = z.object({
  challengeId: z.string().regex(QR_LOGIN_ID_RE, '無效的登入挑戰 ID'),
  claimSecret: z.string().min(32).max(128),
});

const QrLoginApproveRequestSchema = z.object({
  grantMode: z.enum(['admin', 'desk']).optional(),
  ttlMinutes: z.number().int().min(15).max(1440).optional().default(120),
});

function randomHexBytes(byteLength: number): string {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

export function createAuthRoutes(): Hono<AppEnv> {
  const router = new Hono<AppEnv>();

  const authLimiter = createRateLimiter({
    windowMs: 60_000,
    maxRequests: 30,
    message: '認證請求次數過多，請稍後再試',
  });

  const adminLoginLimiter = createRateLimiter({
    windowMs: 15 * 60_000,
    maxRequests: 10,
    message: '管理員登入嘗試次數過多，為保障安全請 15 分鐘後再試',
  });

  const writeLimiter = createRateLimiter({
    windowMs: 60_000,
    maxRequests: 60,
    message: '資料變更操作過於頻繁，請稍後再試',
  });

  const noStore: MiddlewareHandler<AppEnv> = async (c, next) => {
    await next();
    c.header('Cache-Control', 'no-store');
  };
  router.use('/api/auth/*', noStore);
  router.use('/api/user/*', noStore);

  router.get('/api/public-config', async (c) => {
    return serveWithEdgeCache(c, {
      key: publicConfigCacheKey(),
      policy: PUBLIC_CONFIG_EDGE_CACHE_POLICY,
      origin: async () => {
        const settings = await getSettings(c.env);
        const payload = PublicConfigResponseSchema.parse({
          success: true,
          data: {
            liffId: readEnvString(c.env, 'LINE_LIFF_ID'),
            turnstileSiteKey: readEnvString(c.env, 'CLOUDFLARE_TURNSTILE_SITE_KEY'),
            weatherEnabled: (settings.weather_enabled ?? '1') !== '0',
            weatherLocation: settings.weather_location || '臺北市',
            semesterStart: SEMESTER_START_KEY,
            totalWeeks: TOTAL_WEEKS,
            secondaryBotReserved: true,
          },
        });
        return edgeJsonResponse(payload);
      },
    });
  });

  // Not under the sign-in limit: a whole class opens Morrow from one school address, and this only reads who is signed in.
  router.get('/api/auth/session', async (c) => {
    // The middleware has just verified this session.
    const sessionBearer = c.get('sessionToken');
    const user = c.get('user');
    if (!sessionBearer || !user) {
      return c.json(
        { success: false, error: '登入狀態已失效，請重新登入', code: 'UNAUTHORIZED' },
        401
      );
    }
    const verified = { user, expiresAt: c.get('sessionExpiresAt') };
    // The person is signed in either way, so a failure here is not theirs to see.
    const renewed = await renewSession(c.env, sessionBearer, verified).catch(() => null);
    c.header('Cache-Control', 'no-store');
    if (renewed) c.header('Set-Cookie', buildAdminCookieHeader(sessionBearer, renewed));
    const payload = AuthSessionResponseSchema.parse({
      success: true,
      expiresAt: renewed ?? verified.expiresAt,
      user: verified.user,
    });
    return c.json(payload);
  });

  router.post('/api/auth/session', authLimiter, async (c) => {
    let rawBody: unknown;
    try {
      rawBody = await c.req.json();
    } catch {
      return c.json(
        { success: false, error: '請求內容必須為有效的 JSON 格式', code: 'INVALID_JSON' },
        400
      );
    }

    // Compatibility refreshOnly path for reloads (reuses authenticateMiddleware result)
    if (
      rawBody &&
      typeof rawBody === 'object' &&
      (rawBody as Record<string, unknown>).refreshOnly === true
    ) {
      const sessionBearer = c.get('sessionToken');
      const user = c.get('user');
      if (!sessionBearer || !user) {
        return c.json(
          { success: false, error: '登入狀態已失效，請重新登入', code: 'UNAUTHORIZED' },
          401
        );
      }
      return c.json(
        AuthSessionResponseSchema.parse({
          success: true,
          expiresAt: c.get('sessionExpiresAt'),
          user,
        })
      );
    }

    const parsed = AuthSessionRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      const first = parsed.error.issues[0];
      return c.json(
        {
          success: false,
          error: first?.message ?? '缺少 LINE 驗證憑證',
          code: 'VALIDATION_ERROR',
        },
        400
      );
    }

    let profile: VerifiedLineProfile | null = null;
    if (parsed.data.idToken) {
      profile = await verifyLineIdToken(c.env, parsed.data.idToken).catch(() => null);
    }
    if (!profile && parsed.data.accessToken) {
      profile = await verifyLineAccessToken(parsed.data.accessToken, c.env).catch(() => null);
    }
    if (!profile && parsed.data.code && parsed.data.redirectUri) {
      profile = await exchangeLineAuthCode(
        c.env,
        parsed.data.code,
        parsed.data.redirectUri
      ).catch(() => null);
    }

    if (!profile?.userId) {
      return c.json(
        {
          success: false,
          error: 'LINE 身分驗證失敗：請使用 LINE 帳號重新登入',
          code: 'LINE_VERIFY_REQUIRED',
        },
        401
      );
    }

    const isEnvAdmin = getEnvAdminUserIds(c.env).includes(profile.userId);
    const [existingUser, isAdmin] = await Promise.all([
      getUser(c.env, profile.userId),
      isUserAdmin(c.env, profile.userId, true),
    ]);
    if (!isEnvAdmin) {
      const access = await verifyClassAccess(c.env, profile);
      if (!access.allowed) {
        c.header('Cache-Control', 'no-store');
        return c.json(
          { success: false, error: access.error, code: access.code },
          access.status
        );
      }
    }
    const session = await createSession(c.env, {
      userId: profile.userId,
      displayName: profile.displayName || existingUser?.displayName || 'LINE 使用者',
      pictureUrl: profile.pictureUrl || existingUser?.pictureUrl || '',
      seatNumber: existingUser?.seatNumber ?? null,
      isAdmin,
    });

    c.header('Set-Cookie', buildAdminCookieHeader(session.token, session.expiresAt));
    return c.json(
      AuthSessionResponseSchema.parse({
        success: true,
        expiresAt: session.expiresAt,
        user: session.user,
      })
    );
  });

  router.post('/api/auth/login-admin', authLimiter, adminLoginLimiter, async (c) => {
    const parsed = await parseJsonBody(c, AdminLoginRequestSchema);
    if (!parsed.ok) return parsed.response;

    const clientIp = getClientIp(c);
    const turnstile = await verifyTurnstileToken(
      c.env,
      parsed.data.turnstileToken,
      clientIp
    );
    if (!turnstile.success) {
      c.header('Cache-Control', 'no-store');
      return c.json(
        {
          success: false,
          error: turnstile.error || '人機驗證失敗',
          code: 'TURNSTILE_FAILED',
        },
        403
      );
    }

    const configuredAdminKey = readEnvString(c.env, 'ADMIN_KEY');
    if (!configuredAdminKey) {
      c.header('Cache-Control', 'no-store');
      return c.json(
        {
          success: false,
          error: '伺服器尚未設定 ADMIN_KEY 環境變數，管理員密鑰登入已停用',
          code: 'ADMIN_KEY_UNCONFIGURED',
        },
        503
      );
    }

    if (!timingSafeEqualStrings(parsed.data.adminKey, configuredAdminKey)) {
      c.header('Cache-Control', 'no-store');
      return c.json(
        { success: false, error: '管理員驗證金鑰錯誤', code: 'INVALID_ADMIN_KEY' },
        401
      );
    }

    const adminUserId = `admin_${Date.now().toString(36)}`;
    const session = await createSession(c.env, {
      userId: adminUserId,
      displayName: '系統管理員',
      isAdmin: true,
    });

    await recordAuditLog(c.env, {
      actorUserId: adminUserId,
      action: 'admin_login',
      target: adminUserId,
      detail: { ip: clientIp },
    });

    c.header('Set-Cookie', buildAdminCookieHeader(session.token, session.expiresAt));
    return c.json(
      AdminLoginResponseSchema.parse({
        success: true,
        expiresAt: session.expiresAt,
        isAdmin: true,
        user: {
          userId: session.user.userId,
          displayName: session.user.displayName,
          isAdmin: true,
          pictureUrl: null,
          seatNumber: null,
        },
      })
    );
  });

  router.post('/api/auth/claim-admin', authLimiter, requireAdmin, async (c) => {
    const parsed = await parseJsonBody(c, ClaimAdminRequestSchema);
    if (!parsed.ok) return parsed.response;

    const currentUid = c.get('user')?.userId ?? '';
    const targetUid =
      parsed.data.userId ?? (/^U[0-9a-fA-F-]{4,}$/.test(currentUid) ? currentUid : '');
    if (!targetUid) {
      return c.json(
        {
          success: false,
          error: '請提供有效的 LINE userId (U 開頭)',
          code: 'VALIDATION_ERROR',
        },
        400
      );
    }

    const res = await claimAdminUser(c.env, targetUid);
    await recordAuditLog(c.env, {
      actorUserId: currentUid || null,
      action: 'claim_admin',
      target: targetUid,
      detail: { alreadyAdmin: res.alreadyAdmin },
    });
    return c.json({ success: true, alreadyAdmin: res.alreadyAdmin });
  });

  router.get('/api/auth/check-admin', (c) => {
    return c.json({ success: true, isAdmin: Boolean(c.get('user')?.isAdmin) });
  });

  // Not under the sign-in limit either: signing out must work while the whole class signs in.
  router.post('/api/auth/logout', async (c) => {
    const sessionBearer = c.get('sessionToken');
    const currentUser = c.get('user');
    if (sessionBearer) {
      await revokeSession(c.env, sessionBearer);
    }
    if (currentUser) {
      await recordAuditLog(c.env, {
        actorUserId: currentUser.userId,
        action: 'logout',
        target: currentUser.userId,
      });
    }
    c.header('Set-Cookie', buildAdminCookieHeader(null));
    return c.json(LogoutResponseSchema.parse({ success: true }));
  });

  router.post('/api/user/profile', writeLimiter, requireAuth, async (c) => {
    const parsed = await parseJsonBody(c, UserProfileUpdateRequestSchema);
    if (!parsed.ok) return parsed.response;

    const sessionUser = c.get('user')!;
    if (sessionUser.userId.startsWith('admin_')) {
      return c.json(
        {
          success: false,
          error: '管理員密鑰帳號無法設定座號，請使用 LINE 班級帳號登入後設定',
          code: 'ADMIN_KEY_NO_SEAT',
        },
        400
      );
    }

    const cleanName = sessionUser.displayName || '班級成員';

    const { seatNumber } = parsed.data;
    const claims = seatNumber !== null;
    const ok = await recordUser(c.env, {
      userId: sessionUser.userId,
      displayName: cleanName,
      pictureUrl: sessionUser.pictureUrl,
      ...(claims ? {} : { seatNumber, explicitSeatUpdate: true }),
    });
    if (!ok) {
      return c.json(
        { success: false, error: '座號寫入資料庫失敗，請稍後再試', code: 'DB_WRITE_FAILED' },
        500
      );
    }

    if (claims && !(await claimSeat(c.env, sessionUser.userId, seatNumber))) {
      return c.json(
        { success: false, error: `${seatNumber} 號已經有人用了，請管理員幫你改。`, code: 'SEAT_TAKEN' },
        409
      );
    }

    // Seat number changes can alter who is assigned to scheduled duties and leaderboard labels.
    await Promise.all([invalidateDutiesTodayCache(), invalidateLeaderboardCache()]);

    const updatedUser = await getUser(c.env, sessionUser.userId);
    const payload = UserProfileUpdateResponseSchema.parse({
      success: true,
      user: {
        userId: sessionUser.userId,
        displayName: updatedUser?.displayName || cleanName,
        pictureUrl: updatedUser?.pictureUrl || sessionUser.pictureUrl,
        seatNumber: updatedUser ? updatedUser.seatNumber : parsed.data.seatNumber,
        isAdmin: sessionUser.isAdmin,
        isEnvAdmin: sessionUser.isEnvAdmin ?? false,
      },
    });
    return c.json(payload);
  });

  // -------------------------------------------------------------------------
  // Computer QR Code Login (approved by an already-signed-in admin on mobile)
  // -------------------------------------------------------------------------

  const qrInitLimiter = createRateLimiter({
    windowMs: 60_000,
    maxRequests: 20,
    message: '產生登入 QR Code 過於頻繁，請稍後再試',
  });

  const qrPollLimiter = createRateLimiter({
    windowMs: 60_000,
    maxRequests: 90,
    message: '輪詢次數過多，請稍後再試',
  });

  router.post('/api/auth/qr-login/init', qrInitLimiter, async (c) => {
    if (isCrossSiteCookieMutation(c)) {
      return c.json(
        { success: false, error: '跨站請求已被拒絕', code: 'CSRF_ORIGIN_MISMATCH' },
        403
      );
    }
    let rawBody: unknown = {};
    try {
      const text = await c.req.text();
      if (text.trim()) rawBody = JSON.parse(text);
    } catch {
      return c.json({ success: false, error: '請求格式錯誤', code: 'INVALID_JSON' }, 400);
    }
    const parsed = QrLoginInitRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json({ success: false, error: '無效的登入目標', code: 'VALIDATION_ERROR' }, 400);
    }

    const now = Date.now();
    const challengeId = randomHexBytes(16); // 32 hex chars
    const claimSecret = randomHexBytes(24); // 48 hex chars (kept only in computer browser memory)
    const claimSecretHash = await sha256Hex(claimSecret);
    const expiresAt = now + QR_LOGIN_TTL_MS;

    await createQrLoginChallenge(c.env, {
      id: challengeId,
      claimSecretHash,
      target: parsed.data.target,
      createdAt: now,
      expiresAt,
    });

    return c.json(
      {
        success: true,
        data: {
          challengeId,
          claimSecret,
          target: parsed.data.target,
          expiresAt,
        },
      },
      201
    );
  });

  router.post('/api/auth/qr-login/poll', qrPollLimiter, async (c) => {
    if (isCrossSiteCookieMutation(c)) {
      return c.json(
        { success: false, error: '跨站請求已被拒絕', code: 'CSRF_ORIGIN_MISMATCH' },
        403
      );
    }
    const parsed = await parseJsonBody(c, QrLoginPollRequestSchema);
    if (!parsed.ok) return parsed.response;

    const challenge = await getQrLoginChallenge(c.env, parsed.data.challengeId);
    if (!challenge) {
      return c.json({ success: true, status: 'expired' as const });
    }

    const expectedHash = await sha256Hex(parsed.data.claimSecret);
    if (!timingSafeEqualStrings(expectedHash, challenge.claim_secret_hash)) {
      return c.json({ success: false, error: '登入驗證權杖無效', code: 'INVALID_CLAIM_SECRET' }, 403);
    }

    const now = Date.now();
    if (challenge.expires_at <= now || challenge.status === 'consumed') {
      return c.json({ success: true, status: 'expired' as const });
    }
    if (challenge.status === 'rejected') {
      return c.json({ success: true, status: 'rejected' as const });
    }
    if (challenge.status === 'pending') {
      return c.json({ success: true, status: 'pending' as const, expiresAt: challenge.expires_at });
    }

    // status === 'approved' -> atomically consume once so it can never be replayed
    const consumed = await consumeApprovedQrLoginChallenge(c.env, challenge.id, now);
    if (!consumed) {
      return c.json({ success: true, status: 'expired' as const });
    }

    const grantMode = challenge.grant_mode === 'desk' ? 'desk' : 'admin';
    if (grantMode === 'desk') {
      const ttlMinutes = Math.min(1440, Math.max(15, challenge.grant_ttl_minutes || 120));
      const { raw, hint } = generateClassroomKeyCode();
      const keyHash = await hashClassroomKeyCode(c.env, raw);
      const keyExpiresAt = now + ttlMinutes * 60_000;
      const key = await createClassroomAccessKey(c.env, {
        keyHash,
        keyHint: hint,
        label: `QR 掃碼解鎖（${challenge.approved_by_name || '管理員'}）`,
        createdByUserId: challenge.approved_by_user_id || 'admin',
        expiresAt: keyExpiresAt,
      });
      const deskToken = await signClassroomDeskToken(c.env, key.id, key.expiresAt);
      await recordAuditLog(c.env, {
        actorUserId: challenge.approved_by_user_id || 'admin',
        action: 'qr_login_desk_issued',
        target: String(key.id),
        detail: {
          challengeId: challenge.id,
          keyHint: key.keyHint,
          ttlMinutes,
          expiresAt: key.expiresAt,
        },
      });
      c.header('Set-Cookie', buildClassroomDeskCookieHeader(deskToken, key.expiresAt));
      return c.json({
        success: true,
        status: 'approved' as const,
        grantMode: 'desk' as const,
        expiresAt: key.expiresAt,
      });
    }

    // Full admin login: verify the approving user is still an admin right now.
    const approverUid = challenge.approved_by_user_id;
    const stillAdmin = approverUid
      ? approverUid.startsWith('admin_')
        ? Boolean(readEnvString(c.env, 'ADMIN_KEY'))
        : await isUserAdmin(c.env, approverUid, true)
      : false;
    if (!stillAdmin) {
      return c.json({ success: false, error: '核准者的管理員權限已失效', code: 'ADMIN_REQUIRED' }, 403);
    }

    const existingUser = approverUid ? await getUser(c.env, approverUid) : null;
    const session = await createSession(c.env, {
      userId: approverUid || `admin_${now.toString(36)}`,
      displayName: existingUser?.displayName || challenge.approved_by_name || '系統管理員',
      pictureUrl: existingUser?.pictureUrl || '',
      seatNumber: existingUser?.seatNumber ?? null,
      isAdmin: true,
    });
    c.header('Set-Cookie', buildAdminCookieHeader(session.token, session.expiresAt));
    return c.json({
      success: true,
      status: 'approved' as const,
      grantMode: 'admin' as const,
      expiresAt: session.expiresAt,
      user: session.user,
    });
  });

  router.get('/api/auth/qr-login/:id', requireAdmin, async (c) => {
    const id = c.req.param('id');
    if (!QR_LOGIN_ID_RE.test(id)) {
      return c.json({ success: false, error: '無效的 QR Code 登入連結', code: 'VALIDATION_ERROR' }, 400);
    }
    const challenge = await getQrLoginChallenge(c.env, id);
    if (!challenge) {
      return c.json({ success: false, error: '找不到此登入請求，可能已過期', code: 'NOT_FOUND' }, 404);
    }
    const now = Date.now();
    const effectiveStatus =
      challenge.status === 'pending' && challenge.expires_at <= now ? 'expired' : challenge.status;
    return c.json({
      success: true,
      data: {
        id: challenge.id,
        target: challenge.target,
        status: effectiveStatus,
        expiresAt: challenge.expires_at,
      },
    });
  });

  router.post('/api/auth/qr-login/:id/approve', writeLimiter, requireAdmin, async (c) => {
    const id = c.req.param('id');
    if (!QR_LOGIN_ID_RE.test(id)) {
      return c.json({ success: false, error: '無效的 QR Code 登入連結', code: 'VALIDATION_ERROR' }, 400);
    }
    let rawBody: unknown = {};
    try {
      const text = await c.req.text();
      if (text.trim()) rawBody = JSON.parse(text);
    } catch {
      return c.json({ success: false, error: '請求格式錯誤', code: 'INVALID_JSON' }, 400);
    }
    const parsed = QrLoginApproveRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json({ success: false, error: '授權參數格式錯誤', code: 'VALIDATION_ERROR' }, 400);
    }

    const challenge = await getQrLoginChallenge(c.env, id);
    if (!challenge) {
      return c.json({ success: false, error: '找不到此登入請求，可能已過期', code: 'NOT_FOUND' }, 404);
    }
    const now = Date.now();
    if (challenge.expires_at <= now) {
      return c.json({ success: false, error: '此 QR Code 已過期，請在電腦端重新產生', code: 'EXPIRED' }, 410);
    }
    if (challenge.status !== 'pending') {
      return c.json({ success: false, error: '此 QR Code 已使用或已取消', code: 'ALREADY_HANDLED' }, 409);
    }

    const actor = c.get('user')!;
    const grantMode = parsed.data.grantMode ?? challenge.target;
    const ttlMinutes = parsed.data.ttlMinutes;
    const ok = await approveQrLoginChallenge(c.env, {
      id: challenge.id,
      approvedByUserId: actor.userId,
      approvedByName: actor.displayName || '管理員',
      grantMode,
      grantTtlMinutes: ttlMinutes,
      now,
    });
    if (!ok) {
      return c.json({ success: false, error: '此 QR Code 已過期或已處理', code: 'ALREADY_HANDLED' }, 409);
    }

    await recordAuditLog(c.env, {
      actorUserId: actor.userId,
      action: 'qr_login_approve',
      target: challenge.id,
      detail: {
        requestedTarget: challenge.target,
        grantMode,
        ttlMinutes: grantMode === 'desk' ? ttlMinutes : undefined,
      },
    });

    return c.json({
      success: true,
      data: { id: challenge.id, status: 'approved' as const, grantMode },
    });
  });

  router.post('/api/auth/qr-login/:id/reject', writeLimiter, requireAdmin, async (c) => {
    const id = c.req.param('id');
    if (!QR_LOGIN_ID_RE.test(id)) {
      return c.json({ success: false, error: '無效的 QR Code 登入連結', code: 'VALIDATION_ERROR' }, 400);
    }
    const ok = await rejectQrLoginChallenge(c.env, id, Date.now());
    if (!ok) {
      return c.json({ success: false, error: '此 QR Code 已過期或已處理', code: 'ALREADY_HANDLED' }, 409);
    }
    const actor = c.get('user')!;
    await recordAuditLog(c.env, {
      actorUserId: actor.userId,
      action: 'qr_login_reject',
      target: id,
    });
    return c.json({ success: true, data: { id, status: 'rejected' as const } });
  });

  return router;
}
