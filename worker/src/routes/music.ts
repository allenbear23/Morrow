// Integrated song request routes (streamlined from allenbear23/song-request).
// Designed for low latency & minimal D1 reads:
// - GET /api/music/state?since=<version> returns early when unchanged.
// - Direct YouTube URL/ID requests work without YT_API_KEY via YouTube oEmbed.
// - Keyword search uses YT_API_KEY (if set) with 5-minute in-isolate caching and
//   gracefully falls back to local music_songs history.
// - Player & queue controls allow either an admin session or a valid active
//   classroom desk time-limited passkey cookie.

import { Hono, type Context } from 'hono';
import {
  MusicBannedWordRequestSchema,
  MusicBanUserRequestSchema,
  MusicReorderRequestSchema,
  MusicRequestCreateSchema,
  MusicSettingsUpdateSchema,
  type MusicSearchResult,
} from '../../../shared/contracts.ts';
import {
  addMusicBannedWord,
  castVoteSkip,
  deleteQueueItemById,
  enqueueMusicSong,
  getMusicLeaderboards,
  getMusicSettings,
  getMusicUserBanUntil,
  getRawMusicQueue,
  isVideoQueued,
  jumpQueueItemToFront,
  listMusicBannedUsers,
  listMusicBannedWords,
  listMusicHistory,
  popFirstQueueItemToHistory,
  popQueueItemIfVideoMatches,
  readMusicState,
  removeMusicBannedWord,
  reorderMusicQueue,
  searchLocalMusicSongs,
  setMusicUserBan,
  updateMusicSettings,
} from '../db/music.ts';
import {
  findActiveClassroomAccessKeyByHash,
  getClassroomAccessKeyById,
} from '../db/presentations.ts';
import { recordAuditLog } from '../services/auditLog.ts';
import { readEnvString, type WorkerEnv } from '../env.ts';
import {
  buildClassroomDeskCookieHeader,
  createRateLimiter,
  extractClassroomDeskCookie,
  hashClassroomKeyCode,
  isCrossSiteCookieMutation,
  normalizeClassroomKeyCode,
  requireAdmin,
  timingSafeEqualStrings,
  verifyClassroomDeskToken,
  type AppEnv,
} from '../security.ts';
import { parseJsonBody } from './validate.ts';

function parsePositiveIntParam(raw: string): number | null {
  if (!/^\d+$/.test(raw)) return null;
  const n = Number(raw);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

const VIDEO_ID_RE = /^[A-Za-z0-9_-]{11}$/;
const SEARCH_CACHE_TTL_MS = 5 * 60 * 1000;
const searchCache = new Map<string, { at: number; results: MusicSearchResult[] }>();

export function extractYouTubeVideoId(input: string): string | null {
  const trimmed = input.trim();
  if (!trimmed) return null;
  if (VIDEO_ID_RE.test(trimmed)) return trimmed;
  try {
    const u = new URL(trimmed.startsWith('http') ? trimmed : `https://${trimmed}`);
    const host = u.hostname.toLowerCase().replace(/^www\./, '');
    if (host === 'youtu.be') {
      const seg = u.pathname.replace(/^\/+/, '').split('/')[0] ?? '';
      return VIDEO_ID_RE.test(seg) ? seg : null;
    }
    if (host === 'youtube.com' || host === 'm.youtube.com' || host === 'music.youtube.com') {
      const v = u.searchParams.get('v') ?? '';
      if (VIDEO_ID_RE.test(v)) return v;
      const parts = u.pathname.split('/').filter(Boolean);
      if (
        (parts[0] === 'shorts' || parts[0] === 'embed' || parts[0] === 'live') &&
        parts[1] &&
        VIDEO_ID_RE.test(parts[1])
      ) {
        return parts[1];
      }
    }
  } catch {
    // fall through
  }
  return null;
}

function getYouTubeApiKey(env: WorkerEnv): string | null {
  const raw = readEnvString(env, 'YT_API_KEY');
  if (!raw) return null;
  const first = raw
    .split(',')
    .map((s) => s.trim())
    .find(Boolean);
  return first || null;
}

async function fetchVideoMetadata(
  env: WorkerEnv,
  videoId: string
): Promise<{ title: string; channel: string; thumbnail: string } | { error: string }> {
  const ytKey = getYouTubeApiKey(env);
  if (ytKey) {
    try {
      const res = await fetch(
        `https://www.googleapis.com/youtube/v3/videos?part=snippet,contentDetails&id=${encodeURIComponent(videoId)}&key=${encodeURIComponent(ytKey)}`
      );
      if (res.ok) {
        const data = (await res.json()) as {
          items?: Array<{
            snippet?: {
              title?: string;
              channelTitle?: string;
              thumbnails?: { medium?: { url?: string }; default?: { url?: string } };
            };
            contentDetails?: { contentRating?: { ytRating?: string } };
          }>;
        };
        const item = data.items?.[0];
        if (!item) return { error: '找不到這支 YouTube 影片，請確認連結是否正確' };
        if (item.contentDetails?.contentRating?.ytRating === 'ytAgeRestricted') {
          return { error: '此影片設有年齡限制，無法在班級播放器內播放' };
        }
        return {
          title: item.snippet?.title?.trim() || `YouTube (${videoId})`,
          channel: item.snippet?.channelTitle?.trim() || '',
          thumbnail:
            item.snippet?.thumbnails?.medium?.url ||
            item.snippet?.thumbnails?.default?.url ||
            `https://i.ytimg.com/vi/${videoId}/mqdefault.jpg`,
        };
      }
    } catch {
      // fall through to oEmbed
    }
  }

  // Free fallback without API key: YouTube oEmbed
  try {
    const oembedUrl = `https://www.youtube.com/oembed?url=${encodeURIComponent(`https://www.youtube.com/watch?v=${videoId}`)}&format=json`;
    const res = await fetch(oembedUrl);
    if (res.status === 404 || res.status === 401 || res.status === 403) {
      return { error: '這支影片不存在或無法嵌入播放（可能為私人或受限制影片）' };
    }
    if (res.ok) {
      const data = (await res.json()) as {
        title?: string;
        author_name?: string;
        thumbnail_url?: string;
      };
      return {
        title: data.title?.trim() || `YouTube (${videoId})`,
        channel: data.author_name?.trim() || '',
        thumbnail: data.thumbnail_url || `https://i.ytimg.com/vi/${videoId}/mqdefault.jpg`,
      };
    }
  } catch {
    // ignore network failure
  }

  return { error: '暫時無法讀取 YouTube 影片資訊，請稍後再試' };
}

async function hasValidClassroomDeskAccess(
  c: Context<AppEnv>
): Promise<{ ok: boolean; csrfFailed?: boolean }> {
  // Support explicit X-Desk-Key header (classroom projector/API callers)
  const rawDeskKey = (c.req.header('X-Desk-Key') ?? '').trim();
  if (rawDeskKey) {
    const normalized = normalizeClassroomKeyCode(rawDeskKey);
    if (normalized.length >= 4) {
      const keyHash = await hashClassroomKeyCode(c.env, normalized);
      const activeKey = await findActiveClassroomAccessKeyByHash(c.env, keyHash, Date.now());
      if (activeKey && activeKey.isActive) {
        return { ok: true };
      }
    }
  }

  // Support HttpOnly classroom desk cookie unlocked via /api/classroom-desk/unlock
  const cookieToken = extractClassroomDeskCookie(c);
  if (!cookieToken) return { ok: false };

  if (isCrossSiteCookieMutation(c)) {
    return { ok: false, csrfFailed: true };
  }
  const verified = await verifyClassroomDeskToken(c.env, cookieToken);
  if (verified) {
    const key = await getClassroomAccessKeyById(c.env, verified.keyId);
    if (key && key.isActive) return { ok: true };
  }
  c.header('Set-Cookie', buildClassroomDeskCookieHeader(null));
  return { ok: false };
}

async function hasMusicControlAccess(
  c: Context<AppEnv>
): Promise<{ ok: boolean; isAdmin: boolean; csrfFailed?: boolean }> {
  const user = c.get('user');
  if (user?.isAdmin) return { ok: true, isAdmin: true };

  const desk = await hasValidClassroomDeskAccess(c);
  if (desk.csrfFailed) return { ok: false, isAdmin: false, csrfFailed: true };
  return { ok: desk.ok, isAdmin: false };
}

async function hasMusicDisplayAccess(
  c: Context<AppEnv>
): Promise<{ ok: boolean; isAdmin: boolean; csrfFailed?: boolean }> {
  const user = c.get('user');
  if (user) return { ok: true, isAdmin: Boolean(user.isAdmin) };

  const desk = await hasValidClassroomDeskAccess(c);
  if (desk.csrfFailed) return { ok: false, isAdmin: false, csrfFailed: true };
  return { ok: desk.ok, isAdmin: false };
}

const MUSIC_QR_ROTATE_SEC = 180; // Rotate every 3 minutes
const QR_CLIENT_ID_RE = /^[A-Za-z0-9_-]{8,48}$/;

// Per-isolate fallback secret when env secrets are unset (never a hardcoded constant).
let ephemeralMusicQrSecret: string | null = null;

function bytesToBase64Url(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 1) {
    bin += String.fromCharCode(bytes[i]!);
  }
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function getMusicQrSecret(env: WorkerEnv): string {
  const configured =
    readEnvString(env, 'SESSION_SECRET') ||
    readEnvString(env, 'LINE_CHANNEL_SECRET') ||
    readEnvString(env, 'ADMIN_KEY');
  if (configured) return configured;
  if (!ephemeralMusicQrSecret) {
    const bytes = new Uint8Array(32);
    crypto.getRandomValues(bytes);
    ephemeralMusicQrSecret = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  }
  return ephemeralMusicQrSecret;
}

async function signMusicQrBucket(env: WorkerEnv, bucket: number): Promise<string> {
  const keyMat = new TextEncoder().encode(`music-qr:v1:${getMusicQrSecret(env)}`);
  const cryptoKey = await crypto.subtle.importKey(
    'raw',
    keyMat,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sig = new Uint8Array(
    await crypto.subtle.sign('HMAC', cryptoKey, new TextEncoder().encode(String(bucket)))
  );
  return `${bucket.toString(36)}.${bytesToBase64Url(sig.slice(0, 12))}`;
}

async function verifyMusicQrToken(env: WorkerEnv, token: string): Promise<boolean> {
  const clean = token.trim();
  const dot = clean.indexOf('.');
  if (dot <= 0) return false;
  const bucketPart = clean.slice(0, dot);
  const bucket = parseInt(bucketPart, 36);
  if (!Number.isSafeInteger(bucket) || bucket <= 0) return false;
  const nowBucket = Math.floor(Date.now() / (MUSIC_QR_ROTATE_SEC * 1000));
  // Accept current bucket and immediately previous bucket (3–6 min effective validity).
  if (bucket !== nowBucket && bucket !== nowBucket - 1) return false;
  const expected = await signMusicQrBucket(env, bucket);
  return timingSafeEqualStrings(clean, expected);
}

function sanitizeQrClientId(raw: string | undefined): string {
  const trimmed = (raw ?? '').trim();
  return QR_CLIENT_ID_RE.test(trimmed) ? trimmed : '';
}

function sanitizeNickname(raw: unknown): string {
  if (typeof raw !== 'string') return '班級同學';
  const cleaned = raw.replace(/[\u0000-\u001F\u007F]/g, '').trim().slice(0, 20);
  return cleaned || '班級同學';
}

interface MusicActor {
  userId: string;
  displayName: string;
  pictureUrl: string;
  isAdmin: boolean;
  isQr: boolean;
}

async function resolveMusicActor(
  c: Context<AppEnv>,
  opts?: { nickname?: unknown; bodyQrToken?: unknown }
): Promise<{ ok: true; actor: MusicActor } | { ok: false; resp: Response }> {
  const user = c.get('user');
  if (user) {
    return {
      ok: true,
      actor: {
        userId: user.userId,
        displayName: user.displayName || '班級同學',
        pictureUrl: user.pictureUrl ?? '',
        isAdmin: Boolean(user.isAdmin),
        isQr: false,
      },
    };
  }

  const headerToken = c.req.header('X-Music-Qr-Token') ?? '';
  const bodyToken = typeof opts?.bodyQrToken === 'string' ? opts.bodyQrToken : '';
  const qrToken = (headerToken || bodyToken).trim();

  if (qrToken) {
    if (isCrossSiteCookieMutation(c)) {
      return {
        ok: false,
        resp: c.json(
          { success: false, error: '跨站請求已被拒絕', code: 'CSRF_ORIGIN_MISMATCH' },
          403
        ),
      };
    }

    const valid = await verifyMusicQrToken(c.env, qrToken);
    if (!valid) {
      return {
        ok: false,
        resp: c.json(
          {
            success: false,
            error: 'QR Code 已過期，請重新掃描大螢幕上的最新 QR Code',
            code: 'QR_TOKEN_REQUIRED_OR_EXPIRED',
          },
          401
        ),
      };
    }

    const clientId = sanitizeQrClientId(c.req.header('X-Music-Client-Id'));
    if (!clientId) {
      return {
        ok: false,
        resp: c.json(
          {
            success: false,
            error: '缺少有效的裝置識別碼，請重新整理頁面後再試',
            code: 'CLIENT_ID_REQUIRED',
          },
          400
        ),
      };
    }

    return {
      ok: true,
      actor: {
        userId: `qr:${clientId}`,
        displayName: sanitizeNickname(opts?.nickname),
        pictureUrl: '',
        isAdmin: false,
        isQr: true,
      },
    };
  }

  // Allow an unlocked classroom desk (e.g. big-screen "play again") even without LINE login.
  const desk = await hasValidClassroomDeskAccess(c);
  if (desk.csrfFailed) {
    return {
      ok: false,
      resp: c.json(
        { success: false, error: '跨站請求已被拒絕', code: 'CSRF_ORIGIN_MISMATCH' },
        403
      ),
    };
  }
  if (desk.ok) {
    return {
      ok: true,
      actor: {
        userId: 'desk:stage',
        displayName: sanitizeNickname(opts?.nickname ?? '大螢幕'),
        pictureUrl: '',
        isAdmin: false,
        isQr: false,
      },
    };
  }

  return {
    ok: false,
    resp: c.json(
      {
        success: false,
        error: '請先掃描大螢幕上的最新 QR Code，即可免登入點歌或投票切歌',
        code: 'QR_TOKEN_REQUIRED_OR_EXPIRED',
      },
      401
    ),
  };
}

export function createMusicRoutes(): Hono<AppEnv> {
  const router = new Hono<AppEnv>();

  const requestLimiter = createRateLimiter({
    windowMs: 60_000,
    maxRequests: 15,
    message: '點歌操作過於頻繁，請稍候再試',
  });
  const searchLimiter = createRateLimiter({
    windowMs: 60_000,
    maxRequests: 25,
    message: '搜尋過於頻繁，請稍候再試',
  });

  const qrLimiter = createRateLimiter({
    windowMs: 60_000,
    maxRequests: 30,
    message: 'QR Code 更新過於頻繁，請稍候再試',
  });

  // Rotating QR Code token endpoint for classroom big-screen display
  // Requires an authenticated class member/admin session OR a valid Classroom Desk key/cookie.
  router.get('/api/music/qr', qrLimiter, async (c) => {
    c.header('Cache-Control', 'no-store');
    const access = await hasMusicDisplayAccess(c);
    if (!access.ok) {
      return c.json(
        {
          success: false,
          error: '需要班級成員登入或有效的班級電腦限時金鑰',
          code: 'UNAUTHORIZED',
        },
        401
      );
    }
    const nowBucket = Math.floor(Date.now() / (MUSIC_QR_ROTATE_SEC * 1000));
    const token = await signMusicQrBucket(c.env, nowBucket);
    const expiresAt = (nowBucket + 1) * MUSIC_QR_ROTATE_SEC * 1000;
    return c.json({
      success: true,
      data: {
        token,
        expiresAt,
        rotateSec: MUSIC_QR_ROTATE_SEC,
      },
    });
  });

  // Ultra-lightweight state polling endpoint
  router.get('/api/music/state', async (c) => {
    c.header('Cache-Control', 'no-store');
    const sinceParam = Number(c.req.query('since') ?? '');
    const user = c.get('user');
    const qrClientId = sanitizeQrClientId(c.req.header('X-Music-Client-Id'));
    const viewerUserId = user?.userId ?? (qrClientId ? `qr:${qrClientId}` : null);
    const [{ settings, queue }, control] = await Promise.all([
      readMusicState(c.env, viewerUserId),
      hasMusicControlAccess(c),
    ]);

    if (
      Number.isInteger(sinceParam) &&
      sinceParam > 0 &&
      sinceParam === settings.version
    ) {
      return c.json({
        success: true,
        unchanged: true,
        data: {
          version: settings.version,
          settings,
          canControl: control.ok,
          isAdmin: control.isAdmin,
        },
      });
    }

    return c.json({
      success: true,
      unchanged: false,
      data: {
        version: settings.version,
        settings,
        queue,
        canControl: control.ok,
        isAdmin: control.isAdmin,
        searchConfigured: Boolean(getYouTubeApiKey(c.env)),
      },
    });
  });

  router.get('/api/music/history', async (c) => {
    c.header('Cache-Control', 'no-store');
    const data = await listMusicHistory(c.env, 30);
    return c.json({ success: true, data });
  });

  router.get('/api/music/leaderboards', async (c) => {
    c.header('Cache-Control', 'private, max-age=15');
    const data = await getMusicLeaderboards(c.env, 15);
    return c.json({ success: true, data });
  });

  router.get('/api/music/search', searchLimiter, async (c) => {
    c.header('Cache-Control', 'no-store');
    const displayAccess = await hasMusicDisplayAccess(c);
    if (!displayAccess.ok) {
      const qrToken = (c.req.header('X-Music-Qr-Token') ?? c.req.query('k') ?? '').trim();
      const validQr = qrToken ? await verifyMusicQrToken(c.env, qrToken) : false;
      if (!validQr) {
        return c.json(
          {
            success: false,
            error: '請先登入或掃描大螢幕上的最新 QR Code 再搜尋歌曲',
            code: 'QR_TOKEN_REQUIRED_OR_EXPIRED',
          },
          401
        );
      }
    }

    const q = (c.req.query('q') ?? '').trim().slice(0, 80);
    const ytKey = getYouTubeApiKey(c.env);
    if (!q) {
      return c.json({ success: true, searchConfigured: Boolean(ytKey), data: [] });
    }

    const cacheKey = `${ytKey ? 'yt' : 'local'}:${q.toLowerCase()}`;
    const cached = searchCache.get(cacheKey);
    if (cached && Date.now() - cached.at < SEARCH_CACHE_TTL_MS) {
      return c.json({ success: true, searchConfigured: Boolean(ytKey), data: cached.results });
    }

    let results: MusicSearchResult[] = [];
    if (ytKey) {
      try {
        const searchUrl =
          `https://www.googleapis.com/youtube/v3/search?part=snippet&type=video&maxResults=8` +
          `&q=${encodeURIComponent(q)}&key=${encodeURIComponent(ytKey)}`;
        const res = await fetch(searchUrl);
        if (res.ok) {
          const json = (await res.json()) as {
            items?: Array<{
              id?: { videoId?: string };
              snippet?: {
                title?: string;
                channelTitle?: string;
                thumbnails?: { medium?: { url?: string }; default?: { url?: string } };
              };
            }>;
          };
          results = (json.items ?? [])
            .map((it) => {
              const videoId = it.id?.videoId ?? '';
              if (!VIDEO_ID_RE.test(videoId)) return null;
              return {
                videoId,
                title: it.snippet?.title?.trim() || videoId,
                channel: it.snippet?.channelTitle?.trim() || '',
                thumbnail:
                  it.snippet?.thumbnails?.medium?.url ||
                  it.snippet?.thumbnails?.default?.url ||
                  `https://i.ytimg.com/vi/${videoId}/mqdefault.jpg`,
                source: 'youtube' as const,
              };
            })
            .filter((x): x is NonNullable<typeof x> => x !== null);
        }
      } catch {
        // fall back to local history search
      }
    }

    if (results.length === 0) {
      results = await searchLocalMusicSongs(c.env, q, 8);
    }

    if (searchCache.size > 120) {
      const oldest = searchCache.keys().next().value;
      if (oldest) searchCache.delete(oldest);
    }
    searchCache.set(cacheKey, { at: Date.now(), results });

    return c.json({ success: true, searchConfigured: Boolean(ytKey), data: results });
  });

  // Student song request (signed-in LINE user OR valid rotating classroom QR token)
  router.post('/api/music/request', requestLimiter, async (c) => {
    let rawBody: Record<string, unknown> | null = null;
    try {
      rawBody = (await c.req.json()) as Record<string, unknown>;
    } catch {
      return c.json(
        { success: false, error: '請求內容必須為有效的 JSON 格式', code: 'INVALID_JSON' },
        400
      );
    }
    const auth = await resolveMusicActor(c, {
      nickname: rawBody?.requesterName,
      bodyQrToken: rawBody?.qrToken,
    });
    if (!auth.ok) return auth.resp;
    const user = auth.actor;

    const parsed = MusicRequestCreateSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json(
        {
          success: false,
          error: parsed.error.issues[0]?.message ?? '請提供有效的 YouTube 網址或 ID',
          code: 'VALIDATION_ERROR',
        },
        400
      );
    }

    const bannedUntil = await getMusicUserBanUntil(c.env, user.userId);
    if (bannedUntil) {
      const mins = Math.max(1, Math.ceil((bannedUntil - Date.now()) / 60_000));
      return c.json(
        { success: false, error: `你目前已被暫停點歌，請於約 ${mins} 分鐘後再試`, code: 'USER_BANNED' },
        403
      );
    }

    const videoId = extractYouTubeVideoId(parsed.data.url);
    if (!videoId) {
      return c.json(
        { success: false, error: '無法辨識 YouTube 網址或影片 ID，請確認格式', code: 'INVALID_YOUTUBE_URL' },
        400
      );
    }

    if (await isVideoQueued(c.env, videoId)) {
      return c.json(
        { success: false, error: '這首歌已經在排隊清單中囉', code: 'DUPLICATE_SONG' },
        409
      );
    }

    const meta = await fetchVideoMetadata(c.env, videoId);
    if ('error' in meta) {
      return c.json({ success: false, error: meta.error, code: 'VIDEO_UNAVAILABLE' }, 400);
    }

    const bannedWords = await listMusicBannedWords(c.env);
    const lowerTitle = meta.title.toLowerCase();
    for (const word of bannedWords) {
      if (word && lowerTitle.includes(word.toLowerCase())) {
        return c.json(
          { success: false, error: `歌名包含違禁詞「${word}」，無法點播`, code: 'BANNED_WORD' },
          400
        );
      }
    }

    const item = await enqueueMusicSong(c.env, {
      videoId,
      title: meta.title,
      channel: meta.channel,
      thumbnail: meta.thumbnail,
      requesterId: user.userId,
      requesterName: user.displayName,
      requesterPicture: user.pictureUrl ?? '',
    });

    return c.json({ success: true, data: item }, 201);
  });

  // Withdraw own queued song (cannot withdraw currently playing song)
  router.delete('/api/music/queue/:id', requestLimiter, async (c) => {
    const id = parsePositiveIntParam(c.req.param('id'));
    if (!id) {
      return c.json({ success: false, error: '無效的歌曲 ID', code: 'VALIDATION_ERROR' }, 400);
    }
    const auth = await resolveMusicActor(c);
    if (!auth.ok) return auth.resp;
    const user = auth.actor;

    const rows = await getRawMusicQueue(c.env);
    const idx = rows.findIndex((r) => Number(r.id) === id);
    if (idx < 0) {
      return c.json({ success: false, error: '找不到這首歌曲', code: 'NOT_FOUND' }, 404);
    }
    if (idx === 0 && !user.isAdmin) {
      return c.json(
        { success: false, error: '正在播放中的歌曲無法撤回，可改用投票切歌', code: 'CANNOT_WITHDRAW_PLAYING' },
        400
      );
    }
    const row = rows[idx]!;
    if (!user.isAdmin && row.requester_id !== user.userId) {
      return c.json({ success: false, error: '只能撤回自己點播的歌曲', code: 'FORBIDDEN' }, 403);
    }
    await deleteQueueItemById(c.env, id);
    return c.json({ success: true, deleted: true });
  });

  // Vote to skip currently playing song (signed-in LINE user OR valid rotating QR token)
  router.post('/api/music/vote-skip', requestLimiter, async (c) => {
    const auth = await resolveMusicActor(c);
    if (!auth.ok) return auth.resp;
    const user = auth.actor;

    const bannedUntil = await getMusicUserBanUntil(c.env, user.userId);
    if (bannedUntil) {
      const mins = Math.max(1, Math.ceil((bannedUntil - Date.now()) / 60_000));
      return c.json(
        { success: false, error: `你目前已被停權，暫時無法投票（約 ${mins} 分鐘後解除）`, code: 'USER_BANNED' },
        403
      );
    }

    const settings = await getMusicSettings(c.env);
    const outcome = await castVoteSkip(c.env, user.userId, settings);
    if (outcome.status === 'empty') {
      return c.json({ success: false, error: '目前沒有正在播放的歌曲', code: 'QUEUE_EMPTY' }, 400);
    }
    if (outcome.status === 'already_voted') {
      return c.json({ success: false, error: '你已經投過這首歌的切歌票了', code: 'ALREADY_VOTED' }, 409);
    }
    if (outcome.status === 'skipped') {
      return c.json({
        success: true,
        skipped: true,
        message: `票數已達標，已跳過「${outcome.title}」`,
      });
    }
    return c.json({
      success: true,
      skipped: false,
      votes: outcome.votes,
      threshold: outcome.threshold,
      message: `已投票切歌（${outcome.votes}/${outcome.threshold}）`,
    });
  });

  // Player / Queue controls (Admin OR Classroom Desk Passkey)
  const ensureControl = async (c: Context<AppEnv>) => {
    const access = await hasMusicControlAccess(c);
    if (access.csrfFailed) {
      return {
        ok: false as const,
        resp: c.json(
          { success: false, error: '跨站請求已被拒絕', code: 'CSRF_ORIGIN_MISMATCH' },
          403
        ),
      };
    }
    if (!access.ok) {
      return {
        ok: false as const,
        resp: c.json(
          { success: false, error: '需要管理員登入或有效的班級講台限時金鑰', code: 'UNAUTHORIZED' },
          401
        ),
      };
    }
    return { ok: true as const, isAdmin: access.isAdmin };
  };

  const autoAdvanceLimiter = createRateLimiter({
    windowMs: 60_000,
    maxRequests: 15,
    message: '自動切歌請求過於頻繁，請稍後再試',
  });

  router.post('/api/music/finish', autoAdvanceLimiter, async (c) => {
    const access = await hasMusicDisplayAccess(c);
    if (access.csrfFailed) {
      return c.json(
        { success: false, error: '跨站請求已被拒絕', code: 'CSRF_ORIGIN_MISMATCH' },
        403
      );
    }
    if (!access.ok) {
      return c.json(
        {
          success: false,
          error: '需要班級成員登入或有效的班級電腦限時金鑰',
          code: 'UNAUTHORIZED',
        },
        401
      );
    }

    let rawVideoId: unknown = undefined;
    try {
      const body = (await c.req.json()) as { videoId?: unknown } | null;
      if (body && typeof body === 'object' && 'videoId' in body) {
        rawVideoId = body.videoId;
      }
    } catch {
      // Empty or non-JSON body is allowed for authorized callers.
    }

    if (rawVideoId !== undefined && rawVideoId !== null && rawVideoId !== '') {
      const videoId = typeof rawVideoId === 'string' ? rawVideoId.trim() : '';
      if (!VIDEO_ID_RE.test(videoId)) {
        return c.json(
          { success: false, error: '缺少有效的 videoId', code: 'VALIDATION_ERROR' },
          400
        );
      }
      // Idempotent advance: only pops if the ended video is still at the head of the queue.
      const result = await popQueueItemIfVideoMatches(c.env, videoId);
      if (result.status !== 'popped') {
        return c.json({ success: true, data: null, alreadyAdvanced: true });
      }
      return c.json({ success: true, data: result.item });
    }

    const popped = await popFirstQueueItemToHistory(c.env);
    return c.json({ success: true, data: popped });
  });

  router.post('/api/music/skip', async (c) => {
    const auth = await ensureControl(c);
    if (!auth.ok) return auth.resp;
    const popped = await popFirstQueueItemToHistory(c.env);
    return c.json({ success: true, data: popped });
  });

  router.post('/api/music/jump/:id', async (c) => {
    const auth = await ensureControl(c);
    if (!auth.ok) return auth.resp;
    const id = parsePositiveIntParam(c.req.param('id'));
    if (!id) {
      return c.json({ success: false, error: '無效的歌曲 ID', code: 'VALIDATION_ERROR' }, 400);
    }
    const ok = await jumpQueueItemToFront(c.env, id);
    if (!ok) {
      return c.json({ success: false, error: '找不到這首歌曲', code: 'NOT_FOUND' }, 404);
    }
    return c.json({ success: true });
  });

  router.post('/api/music/reorder', async (c) => {
    const auth = await ensureControl(c);
    if (!auth.ok) return auth.resp;
    const parsed = await parseJsonBody(c, MusicReorderRequestSchema);
    if (!parsed.ok) return parsed.response;
    await reorderMusicQueue(c.env, parsed.data.orderedIds);
    return c.json({ success: true });
  });

  router.delete('/api/music/admin/queue/:id', async (c) => {
    const auth = await ensureControl(c);
    if (!auth.ok) return auth.resp;
    const id = parsePositiveIntParam(c.req.param('id'));
    if (!id) {
      return c.json({ success: false, error: '無效的歌曲 ID', code: 'VALIDATION_ERROR' }, 400);
    }
    const deleted = await deleteQueueItemById(c.env, id);
    if (!deleted) {
      return c.json({ success: false, error: '找不到這首歌曲', code: 'NOT_FOUND' }, 404);
    }
    return c.json({ success: true, deleted: true });
  });

  router.patch('/api/music/settings', async (c) => {
    const auth = await ensureControl(c);
    if (!auth.ok) return auth.resp;
    const parsed = await parseJsonBody(c, MusicSettingsUpdateSchema);
    if (!parsed.ok) return parsed.response;
    const updated = await updateMusicSettings(c.env, parsed.data);
    return c.json({ success: true, data: updated });
  });

  // Admin-only moderation: banned words & user bans
  router.get('/api/music/admin/banned-words', requireAdmin, async (c) => {
    c.header('Cache-Control', 'no-store');
    return c.json({ success: true, data: await listMusicBannedWords(c.env) });
  });

  router.post('/api/music/admin/banned-words', requireAdmin, async (c) => {
    const parsed = await parseJsonBody(c, MusicBannedWordRequestSchema);
    if (!parsed.ok) return parsed.response;
    await addMusicBannedWord(c.env, parsed.data.word);
    return c.json({ success: true, data: await listMusicBannedWords(c.env) });
  });

  router.delete('/api/music/admin/banned-words', requireAdmin, async (c) => {
    const parsed = await parseJsonBody(c, MusicBannedWordRequestSchema);
    if (!parsed.ok) return parsed.response;
    await removeMusicBannedWord(c.env, parsed.data.word);
    return c.json({ success: true, data: await listMusicBannedWords(c.env) });
  });

  router.get('/api/music/admin/banned-users', requireAdmin, async (c) => {
    c.header('Cache-Control', 'no-store');
    return c.json({ success: true, data: await listMusicBannedUsers(c.env) });
  });

  router.post('/api/music/admin/ban', requireAdmin, async (c) => {
    const parsed = await parseJsonBody(c, MusicBanUserRequestSchema);
    if (!parsed.ok) return parsed.response;
    const bannedUntil = Date.now() + parsed.data.minutes * 60_000;
    await setMusicUserBan(c.env, parsed.data.userId, parsed.data.displayName, bannedUntil);
    await recordAuditLog(c.env, {
      actorUserId: c.get('user')!.userId,
      action: 'music_ban_user',
      target: parsed.data.userId,
      detail: { minutes: parsed.data.minutes, displayName: parsed.data.displayName },
    });
    return c.json({ success: true, data: await listMusicBannedUsers(c.env) });
  });

  router.post('/api/music/admin/unban', requireAdmin, async (c) => {
    const parsed = await parseJsonBody(c, MusicBanUserRequestSchema.pick({ userId: true }));
    if (!parsed.ok) return parsed.response;
    await setMusicUserBan(c.env, parsed.data.userId, '', null);
    return c.json({ success: true, data: await listMusicBannedUsers(c.env) });
  });

  return router;
}
