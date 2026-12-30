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
  MusicRecommendRequestSchema,
  MusicReorderRequestSchema,
  MusicRequestCreateSchema,
  MusicSettingsUpdateSchema,
  type MusicHistoryItem,
  type MusicRecommendation,
  type MusicRecommendPreset,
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
  listLocalMusicCatalog,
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
import { GEMINI_MODELS } from '../services/geminiModels.ts';
import { getSyncedLyrics } from '../services/lyrics.ts';
import { readEnvString, type WorkerEnv } from '../env.ts';
import {
  buildClassroomDeskCookieHeader,
  createRateLimiter,
  extractClassroomDeskCookie,
  getClientIp,
  hashClassroomKeyCode,
  isCrossSiteCookieMutation,
  normalizeClassroomKeyCode,
  requireAdmin,
  timingSafeEqualStrings,
  verifyClassroomDeskToken,
  verifyTurnstileToken,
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

const RECOMMEND_CACHE_TTL_MS = 5 * 60 * 1000;
const recommendCache = new Map<string, { at: number; results: MusicRecommendation[] }>();

export function clearMusicCaches(): void {
  searchCache.clear();
  recommendCache.clear();
}

export function decodeHtmlEntities(input: string): string {
  if (!input || !input.includes('&')) return input;
  return input.replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g, (match, entity: string) => {
    if (entity === 'amp') return '&';
    if (entity === 'lt') return '<';
    if (entity === 'gt') return '>';
    if (entity === 'quot') return '"';
    if (entity === 'apos') return "'";
    if (entity.startsWith('#x') || entity.startsWith('#X')) {
      const cp = parseInt(entity.slice(2), 16);
      return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : match;
    }
    if (entity.startsWith('#')) {
      const cp = parseInt(entity.slice(1), 10);
      return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : match;
    }
    return match;
  });
}

const RECOMMEND_PRESET_PROMPTS: Record<MusicRecommendPreset, string> = {
  similar: '跟目前播放或最近聽過的歌曲風格、情緒相近的延伸推薦',
  discover: '跳脫平常聽的曲風，探索不同類型的冷門寶藏歌（如獨立樂團、City Pop、R&B、爵士、另類搖滾、民謠、電子等，避開過度主流的口水歌）',
  energetic: '適合下課提神、輕快有節奏感、氣氛熱鬧的歌曲',
  chill: '放鬆抒情、舒服耐聽、不會太吵的歌曲',
  mandopop: '台灣與華語圈的優質歌曲（流行、獨立樂團、R&B、創作歌手皆可，不要只挑最老套的幾首）',
  jpop_kpop: '日語流行、City Pop、動漫主題曲或韓語流行／獨立音樂',
  western: '歐美英語歌曲（流行、Indie Pop、R&B、搖滾、電子皆可）',
};

const RECOMMEND_DIVERSITY_LENSES = [
  '請刻意混搭不同曲風（例如流行、獨立樂團、R&B、輕搖滾、City Pop），讓這批歌聽起來有新鮮感。',
  '請橫跨不同年代（2000年代經典、2010年代人氣曲、近年新作），不要全部擠在同一時期。',
  '除了大家熟悉的歌手外，請至少穿插 2 首口碑很好但較少被點到的寶藏歌曲或獨立樂團作品。',
  '請避免重複點歌榜上最常出現的幾首固定金曲，改挑旋律抓耳、氣氛不同、有驚喜感的曲目。',
  '請混合不同語言或不同節奏層次（中板律動、輕快、微醺抒情），讓整批歌單有起承轉合。',
] as const;

type GeminiSongPick = {
  videoId?: string;
  title: string;
  artist: string;
  reason: string;
};

function parseGeminiSongPicks(rawText: string): GeminiSongPick[] {
  const cleaned = rawText
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  const tryParse = (text: string): unknown => {
    try {
      return JSON.parse(text);
    } catch {
      return null;
    }
  };
  let parsed = tryParse(cleaned);
  if (!parsed) {
    const arrStart = cleaned.indexOf('[');
    const arrEnd = cleaned.lastIndexOf(']');
    if (arrStart >= 0 && arrEnd > arrStart) {
      parsed = tryParse(cleaned.slice(arrStart, arrEnd + 1));
    }
  }
  if (!parsed) {
    const objStart = cleaned.indexOf('{');
    const objEnd = cleaned.lastIndexOf('}');
    if (objStart >= 0 && objEnd > objStart) {
      parsed = tryParse(cleaned.slice(objStart, objEnd + 1));
    }
  }
  let items: unknown[] = [];
  if (Array.isArray(parsed)) {
    items = parsed;
  } else if (parsed && typeof parsed === 'object') {
    const obj = parsed as Record<string, unknown>;
    const arr = obj.songs ?? obj.recommendations ?? obj.items ?? obj.list;
    if (Array.isArray(arr)) items = arr;
  }
  const out: GeminiSongPick[] = [];
  for (const item of items) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const rawVideoId = rec.videoId ?? rec.video_id ?? rec.id;
    const rawTitle = rec.title ?? rec.name ?? rec.song;
    const rawArtist = rec.artist ?? rec.singer ?? rec.channel;
    const rawReason = rec.reason ?? rec.note ?? rec.desc;
    const videoId =
      typeof rawVideoId === 'string' && VIDEO_ID_RE.test(rawVideoId.trim())
        ? rawVideoId.trim()
        : undefined;
    const title = typeof rawTitle === 'string' ? rawTitle.trim().slice(0, 80) : '';
    const artist =
      typeof rawArtist === 'string' ? rawArtist.trim().slice(0, 60) : '';
    const reason = typeof rawReason === 'string' ? rawReason.trim().slice(0, 28) : '';
    if (!title && !videoId) continue;
    out.push({ ...(videoId ? { videoId } : {}), title, artist, reason });
  }
  return out;
}

type GeminiRecommendResult = {
  picks: GeminiSongPick[];
  errorReason?: string;
};

async function callGeminiRecommendSongs(
  apiKey: string,
  options: {
    preset: MusicRecommendPreset | undefined;
    prompt: string;
    targetCount: number;
    currentTitle: string;
    recentTitles: string[];
    avoidTitles: string[];
    bannedWords: string[];
    localCatalog?: MusicSearchResult[];
  }
): Promise<GeminiRecommendResult> {
  const catalogMode = Array.isArray(options.localCatalog) && options.localCatalog.length > 0;
  const systemPrompt = catalogMode
    ? [
        '你是台灣高中班級點歌系統的音樂推薦助理。',
        '目前僅能從班級既有曲庫中挑選歌曲，你必須嚴格只從下方提供的「可選曲庫清單」挑選，絕不可自行發明清單以外的歌名或 videoId。',
        '請一律只回傳合法 JSON 物件，不要加任何 markdown 或說明文字，格式為：',
        '{"songs":[{"videoId":"清單內的11碼ID","title":"清單內的歌名","artist":"歌手","reason":"簡短推薦理由（12字以內繁體中文）"}]}',
        '不可重複挑選同一首歌。',
      ].join('\n')
    : [
        '你是台灣高中班級點歌系統的音樂推薦助理。',
        '請一律只回傳合法 JSON 物件，不要加任何 markdown 或說明文字，格式為：',
        '{"songs":[{"title":"歌名","artist":"歌手","reason":"簡短推薦理由（12字以內繁體中文）"}]}',
        '每首都必須是在 YouTube 容易找到官方音源或 MV 的真實歌曲，不可重複，每位歌手限 1 首。',
      ].join('\n');

  const lens =
    RECOMMEND_DIVERSITY_LENSES[Math.floor(Math.random() * RECOMMEND_DIVERSITY_LENSES.length)] ??
    RECOMMEND_DIVERSITY_LENSES[0];

  const lines: string[] = [
    catalogMode
      ? `請從下方可選曲庫中挑選最多 ${Math.min(options.targetCount, options.localCatalog!.length)} 首最適合的歌曲。`
      : `請推薦 ${options.targetCount} 首適合班級播放的歌曲。`,
  ];
  if (!catalogMode) {
    lines.push(`多樣性要求：${lens}`);
  }
  if (options.preset) {
    lines.push(`指定方向：${RECOMMEND_PRESET_PROMPTS[options.preset]}`);
  }
  if (options.prompt) {
    lines.push(`點歌者的額外條件：${options.prompt}`);
  }
  if (!options.preset && !options.prompt) {
    lines.push('方向：跨曲風、大眾接受度高又有新鮮感的好聽歌曲（華語、獨立樂團、日韓、歐美皆可）。');
  }
  // Only anchor taste on currently playing / recent songs when user asked for "similar".
  if (options.preset === 'similar') {
    if (options.currentTitle) {
      lines.push(`目前正在播放（參考風格）：${options.currentTitle}`);
    }
    if (options.recentTitles.length > 0) {
      lines.push(`最近播過（參考口味，不要重複推薦）：${options.recentTitles.slice(0, 8).join('、')}`);
    }
  } else if (!catalogMode && options.recentTitles.length > 0) {
    lines.push(`最近剛播過（請避開這些歌，換點不一樣的）：${options.recentTitles.slice(0, 8).join('、')}`);
  }
  if (options.avoidTitles.length > 0) {
    lines.push(`已在排隊中或剛剛推薦過（絕對不可重複）：${options.avoidTitles.slice(0, 30).join('、')}`);
  }
  if (options.bannedWords.length > 0) {
    lines.push(`禁用關鍵字（歌名與歌手不可包含）：${options.bannedWords.slice(0, 20).join('、')}`);
  }
  if (catalogMode) {
    const catalogLines = options.localCatalog!
      .slice(0, 50)
      .map((s) => `- [${s.videoId}] ${s.title}${s.channel ? ` (${s.channel})` : ''}`);
    lines.push('可選曲庫清單：', ...catalogLines);
  }
  const userPrompt = lines.join('\n');

  let lastErrorReason = 'empty';
  for (const model of GEMINI_MODELS) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 20_000);
    try {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(apiKey)}`;
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          system_instruction: { parts: [{ text: systemPrompt }] },
          contents: [{ role: 'user', parts: [{ text: userPrompt }] }],
          generationConfig: {
            temperature: catalogMode ? 0.6 : 1.0,
            responseMimeType: 'application/json',
            thinkingConfig: {
              thinkingLevel: model.includes('lite') ? 'minimal' : 'low',
            },
          },
        }),
        signal: controller.signal,
      });
      clearTimeout(timer);
      if (!res.ok) {
        const errSnippet = (await res.text().catch(() => '')).slice(0, 180);
        console.error(`[music/recommend] Gemini ${model} HTTP ${res.status}: ${errSnippet}`);
        lastErrorReason = `http_${res.status}`;
        continue;
      }
      const data = (await res.json()) as {
        candidates?: Array<{
          content?: { parts?: Array<{ text?: string; thought?: boolean }> };
        }>;
      };
      const parts = data.candidates?.[0]?.content?.parts ?? [];
      const text = parts
        .filter((p) => !p.thought && typeof p.text === 'string')
        .map((p) => p.text ?? '')
        .join('')
        .trim();
      if (!text) {
        console.error(`[music/recommend] Gemini ${model} returned empty text`);
        lastErrorReason = 'empty';
        continue;
      }
      const picks = parseGeminiSongPicks(text);
      if (picks.length > 0) return { picks };
      console.error(`[music/recommend] Gemini ${model} unparseable JSON: ${text.slice(0, 180)}`);
      lastErrorReason = 'parse';
    } catch (err) {
      clearTimeout(timer);
      const isAbort = err instanceof Error && err.name === 'AbortError';
      console.error(`[music/recommend] Gemini ${model} failed: ${isAbort ? 'timeout' : String(err)}`);
      lastErrorReason = isAbort ? 'timeout' : 'network';
    }
  }
  return { picks: [], errorReason: lastErrorReason };
}

async function resolveRecommendedSong(
  env: WorkerEnv,
  pick: GeminiSongPick,
  ytKey: string | null,
  localCatalogById?: Map<string, MusicSearchResult>
): Promise<MusicRecommendation | null> {
  // 0. Direct ID match when picking from the local catalog without YT_API_KEY.
  if (pick.videoId && localCatalogById) {
    const direct = localCatalogById.get(pick.videoId);
    if (direct) {
      return {
        videoId: direct.videoId,
        title: direct.title,
        channel: direct.channel,
        thumbnail: direct.thumbnail,
        reason: pick.reason || (pick.artist ? `${pick.artist}` : 'AI 推薦'),
        source: 'history',
      };
    }
  }

  // 1. Check local played history first to save YouTube Data API quota.
  if (pick.title) {
    const localMatches = await searchLocalMusicSongs(env, pick.title, 4);
    const artistLower = pick.artist.toLowerCase();
    const titleLower = pick.title.toLowerCase();
    const localHit = localMatches.find((m) => {
      const hay = `${m.title} ${m.channel}`.toLowerCase();
      if (!hay.includes(titleLower)) return false;
      return !artistLower || hay.includes(artistLower);
    });
    if (localHit) {
      return {
        videoId: localHit.videoId,
        title: localHit.title,
        channel: localHit.channel,
        thumbnail: localHit.thumbnail,
        reason: pick.reason || (pick.artist ? `${pick.artist}` : 'AI 推薦'),
        source: 'history',
      };
    }
  }

  // 2. Resolve via YouTube Data API v3 when configured.
  if (ytKey && pick.title) {
    const query = pick.artist ? `${pick.artist} ${pick.title}` : pick.title;
    try {
      const searchUrl =
        `https://www.googleapis.com/youtube/v3/search?part=snippet&type=video&videoEmbeddable=true&maxResults=1` +
        `&q=${encodeURIComponent(query)}&key=${encodeURIComponent(ytKey)}`;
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
        const it = json.items?.[0];
        const videoId = it?.id?.videoId ?? '';
        if (VIDEO_ID_RE.test(videoId)) {
          const decodedTitle = decodeHtmlEntities(it?.snippet?.title?.trim() ?? '');
          const decodedChannel = decodeHtmlEntities(it?.snippet?.channelTitle?.trim() ?? '');
          return {
            videoId,
            title: decodedTitle || `${pick.title}${pick.artist ? ` - ${pick.artist}` : ''}`,
            channel: decodedChannel || pick.artist,
            thumbnail:
              it?.snippet?.thumbnails?.medium?.url ||
              it?.snippet?.thumbnails?.default?.url ||
              `https://i.ytimg.com/vi/${videoId}/mqdefault.jpg`,
            reason: pick.reason || (pick.artist ? `${pick.artist}` : 'AI 推薦'),
            source: 'youtube',
          };
        }
      }
    } catch {
      // fall through
    }
  }

  return null;
}

export function parseIsoDurationSec(iso: string): number | undefined {
  const m = /^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/i.exec(iso.trim());
  if (!m) return undefined;
  const h = Number(m[1] ?? 0);
  const min = Number(m[2] ?? 0);
  const s = Number(m[3] ?? 0);
  const total = h * 3600 + min * 60 + s;
  return Number.isFinite(total) && total > 0 ? total : undefined;
}

interface YouTubeVideoDetail {
  durationSec?: number;
  embeddable: boolean;
  ageRestricted: boolean;
}

async function fetchYouTubeVideoDetails(
  ytKey: string | null,
  videoIds: readonly string[]
): Promise<Map<string, YouTubeVideoDetail>> {
  const map = new Map<string, YouTubeVideoDetail>();
  if (!ytKey) return map;
  const unique = Array.from(new Set(videoIds.filter((id) => VIDEO_ID_RE.test(id)))).slice(0, 50);
  if (unique.length === 0) return map;
  try {
    const url =
      `https://www.googleapis.com/youtube/v3/videos?part=contentDetails,status` +
      `&id=${encodeURIComponent(unique.join(','))}&key=${encodeURIComponent(ytKey)}`;
    const res = await fetch(url);
    if (!res.ok) return map;
    const json = (await res.json()) as {
      items?: Array<{
        id?: string;
        contentDetails?: { duration?: string; contentRating?: { ytRating?: string } };
        status?: { embeddable?: boolean; privacyStatus?: string };
      }>;
    };
    for (const item of json.items ?? []) {
      const id = item.id ?? '';
      if (!id) continue;
      const durationSec = item.contentDetails?.duration
        ? parseIsoDurationSec(item.contentDetails.duration)
        : undefined;
      const embeddable =
        item.status?.embeddable !== false && item.status?.privacyStatus !== 'private';
      const ageRestricted = item.contentDetails?.contentRating?.ytRating === 'ytAgeRestricted';
      map.set(id, {
        ...(durationSec !== undefined ? { durationSec } : {}),
        embeddable,
        ageRestricted,
      });
    }
  } catch {
    // Metadata enrichment is best-effort
  }
  return map;
}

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
        `https://www.googleapis.com/youtube/v3/videos?part=snippet,contentDetails,status&id=${encodeURIComponent(videoId)}&key=${encodeURIComponent(ytKey)}`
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
            status?: { embeddable?: boolean; privacyStatus?: string };
          }>;
        };
        const item = data.items?.[0];
        if (!item) return { error: '找不到這支 YouTube 影片，請確認連結是否正確' };
        if (item.status?.privacyStatus === 'private') {
          return { error: '此影片為私人影片，無法在班級播放器內播放' };
        }
        if (item.status?.embeddable === false) {
          return { error: '此影片禁止嵌入播放，無法在班級播放器內播放' };
        }
        if (item.contentDetails?.contentRating?.ytRating === 'ytAgeRestricted') {
          return { error: '此影片設有年齡限制，無法在班級播放器內播放' };
        }
        return {
          title: decodeHtmlEntities(item.snippet?.title?.trim() ?? '') || `YouTube (${videoId})`,
          channel: decodeHtmlEntities(item.snippet?.channelTitle?.trim() ?? ''),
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

const DESK_KEY_FAIL_WINDOW_MS = 5 * 60_000;
const DESK_KEY_MAX_FAILS = 10;
const deskKeyFailHits = new Map<string, { count: number; startTime: number }>();

function checkDeskKeyRateLimit(ip: string): boolean {
  const now = Date.now();
  const rec = deskKeyFailHits.get(ip);
  if (!rec) return false;
  if (now - rec.startTime > DESK_KEY_FAIL_WINDOW_MS) {
    deskKeyFailHits.delete(ip);
    return false;
  }
  return rec.count >= DESK_KEY_MAX_FAILS;
}

function recordDeskKeyFailure(ip: string): void {
  const now = Date.now();
  if (deskKeyFailHits.size > 500) {
    for (const [k, rec] of deskKeyFailHits.entries()) {
      if (now - rec.startTime > DESK_KEY_FAIL_WINDOW_MS) deskKeyFailHits.delete(k);
    }
  }
  const existing = deskKeyFailHits.get(ip);
  if (!existing || now - existing.startTime > DESK_KEY_FAIL_WINDOW_MS) {
    deskKeyFailHits.set(ip, { count: 1, startTime: now });
  } else {
    existing.count += 1;
  }
}

async function hasValidClassroomDeskAccess(
  c: Context<AppEnv>
): Promise<{ ok: boolean; csrfFailed?: boolean; rateLimited?: boolean }> {
  // Support explicit X-Desk-Key header (classroom projector/API callers), rate-limited against brute-force
  const rawDeskKey = (c.req.header('X-Desk-Key') ?? '').trim();
  if (rawDeskKey) {
    const ip = getClientIp(c);
    if (checkDeskKeyRateLimit(ip)) {
      return { ok: false, rateLimited: true };
    }
    const normalized = normalizeClassroomKeyCode(rawDeskKey);
    if (normalized.length >= 4) {
      const keyHash = await hashClassroomKeyCode(c.env, normalized);
      const activeKey = await findActiveClassroomAccessKeyByHash(c.env, keyHash, Date.now());
      if (activeKey && activeKey.isActive) {
        return { ok: true };
      }
    }
    recordDeskKeyFailure(ip);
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
): Promise<{ ok: boolean; isAdmin: boolean; csrfFailed?: boolean; rateLimited?: boolean }> {
  const user = c.get('user');
  if (user?.isAdmin) return { ok: true, isAdmin: true };

  const desk = await hasValidClassroomDeskAccess(c);
  if (desk.rateLimited) return { ok: false, isAdmin: false, rateLimited: true };
  if (desk.csrfFailed) return { ok: false, isAdmin: false, csrfFailed: true };
  return { ok: desk.ok, isAdmin: false };
}

async function hasMusicDisplayAccess(
  c: Context<AppEnv>
): Promise<{ ok: boolean; isAdmin: boolean; csrfFailed?: boolean; rateLimited?: boolean }> {
  const user = c.get('user');
  if (user) return { ok: true, isAdmin: Boolean(user.isAdmin) };

  const desk = await hasValidClassroomDeskAccess(c);
  if (desk.rateLimited) return { ok: false, isAdmin: false, rateLimited: true };
  if (desk.csrfFailed) return { ok: false, isAdmin: false, csrfFailed: true };
  return { ok: desk.ok, isAdmin: false };
}

const MUSIC_QR_ROTATE_SEC = 180; // Rotate every 3 minutes
const MUSIC_GUEST_TTL_MS = 12 * 60 * 60 * 1000; // Server-issued guest badge lifetime (12 hours)
const MUSIC_GUEST_COOKIE = 'morrow_music_guest';
const MUSIC_GUEST_ID_RE = /^[a-f0-9]{24,48}$/;
const MUSIC_GUEST_TOKEN_PREFIX = 'g1';
// Full HMAC-SHA256 is 32 bytes (43 base64url chars); guest signatures are never truncated.
const MUSIC_GUEST_SIG_RE = /^[A-Za-z0-9_-]{43}$/;
// Small allowance for clock skew between isolates when sanity-checking `exp`.
const MUSIC_GUEST_CLOCK_SKEW_MS = 60_000;

function extractMusicGuestCookie(c: Context<AppEnv>): string | null {
  const rawCookie = c.req.header('cookie') ?? '';
  if (!rawCookie) return null;
  const match = rawCookie.match(new RegExp(`(?:^|;\\s*)${MUSIC_GUEST_COOKIE}=([^;]+)`));
  if (!match?.[1]) return null;
  try {
    return decodeURIComponent(match[1].trim());
  } catch {
    return match[1].trim();
  }
}

function buildMusicGuestCookieHeader(token: string | null, expiresAtMs?: number): string {
  if (!token) {
    return `${MUSIC_GUEST_COOKIE}=; Path=/; Expires=Thu, 01 Jan 1970 00:00:00 GMT; HttpOnly; Secure; SameSite=Lax`;
  }
  const maxAge = Math.max(
    1,
    Math.floor(((expiresAtMs ?? Date.now() + MUSIC_GUEST_TTL_MS) - Date.now()) / 1000)
  );
  return `${MUSIC_GUEST_COOKIE}=${encodeURIComponent(token)}; Path=/; Max-Age=${maxAge}; HttpOnly; Secure; SameSite=Lax`;
}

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

function bytesToHex(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 1) {
    out += bytes[i]!.toString(16).padStart(2, '0');
  }
  return out;
}

function base64UrlToBytes(part: string): Uint8Array | null {
  if (!/^[A-Za-z0-9_-]+$/.test(part)) return null;
  try {
    const padded = part.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (part.length % 4)) % 4);
    const bin = atob(padded);
    return Uint8Array.from(bin, (ch) => ch.charCodeAt(0));
  } catch {
    return null;
  }
}

// Domain-separated from the QR key (`music-qr:v1:`), so the two token types can never be swapped.
async function signMusicGuestInput(env: WorkerEnv, signingInput: string): Promise<Uint8Array> {
  const keyMat = new TextEncoder().encode(`music-guest:v1:${getMusicQrSecret(env)}`);
  const cryptoKey = await crypto.subtle.importKey(
    'raw',
    keyMat,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sig = await crypto.subtle.sign('HMAC', cryptoKey, new TextEncoder().encode(signingInput));
  return new Uint8Array(sig);
}

interface MusicGuestBadge {
  guestId: string;
  guestToken: string;
  expiresAt: number;
}

async function mintMusicGuestBadge(env: WorkerEnv, nowMs = Date.now()): Promise<MusicGuestBadge> {
  const idBytes = new Uint8Array(16);
  crypto.getRandomValues(idBytes);
  const id = bytesToHex(idBytes); // 32 lowercase hex chars, generated by the server
  const expiresAt = nowMs + MUSIC_GUEST_TTL_MS;
  const payloadPart = bytesToBase64Url(
    new TextEncoder().encode(JSON.stringify({ id, exp: expiresAt }))
  );
  const signingInput = `${MUSIC_GUEST_TOKEN_PREFIX}.${payloadPart}`;
  const sigPart = bytesToBase64Url(await signMusicGuestInput(env, signingInput));
  return {
    guestId: `qr:${id}`,
    guestToken: `${signingInput}.${sigPart}`,
    expiresAt,
  };
}

async function verifyMusicGuestToken(
  env: WorkerEnv,
  token: string,
  nowMs = Date.now()
): Promise<{ guestId: string; expiresAt: number } | null> {
  const clean = token.trim();
  if (!clean || clean.length > 1024) return null;
  const parts = clean.split('.');
  if (parts.length !== 3) return null;
  const [prefix, payloadPart, sigPart] = parts as [string, string, string];
  if (prefix !== MUSIC_GUEST_TOKEN_PREFIX) return null;
  if (!payloadPart || !MUSIC_GUEST_SIG_RE.test(sigPart)) return null;

  const payloadBytes = base64UrlToBytes(payloadPart);
  if (!payloadBytes) return null;
  const expectedSig = bytesToBase64Url(
    await signMusicGuestInput(env, `${prefix}.${payloadPart}`)
  );
  if (!timingSafeEqualStrings(expectedSig, sigPart)) return null;

  let payload: unknown;
  try {
    payload = JSON.parse(new TextDecoder().decode(payloadBytes));
  } catch {
    return null;
  }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
  const { id, exp } = payload as { id?: unknown; exp?: unknown };
  if (typeof id !== 'string' || !MUSIC_GUEST_ID_RE.test(id)) return null;
  if (typeof exp !== 'number' || !Number.isInteger(exp)) return null;
  if (exp <= nowMs) return null;
  if (exp > nowMs + MUSIC_GUEST_TTL_MS + MUSIC_GUEST_CLOCK_SKEW_MS) return null;
  return { guestId: `qr:${id}`, expiresAt: exp };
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

const GUEST_TOKEN_REQUIRED_MESSAGE =
  '訪客身分已失效，請重新掃描大螢幕上的 QR Code 或重新整理頁面';
const QR_TOKEN_EXPIRED_MESSAGE = 'QR Code 已過期，請重新掃描大螢幕上的最新 QR Code';

function guestBadgeRequired(c: Context<AppEnv>): Response {
  return c.json(
    { success: false, error: GUEST_TOKEN_REQUIRED_MESSAGE, code: 'GUEST_TOKEN_REQUIRED' },
    401
  );
}

async function resolveMusicActor(
  c: Context<AppEnv>,
  opts?: { nickname?: unknown; bodyQrToken?: unknown; bodyGuestToken?: unknown }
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

  const rejectCrossSite = (): { ok: false; resp: Response } => ({
    ok: false,
    resp: c.json({ success: false, error: '跨站請求已被拒絕', code: 'CSRF_ORIGIN_MISMATCH' }, 403),
  });

  // QR guests are identified ONLY by a server-signed guest badge (HttpOnly cookie or
  // explicit X-Music-Guest-Token header/body). Self-reported IDs never establish identity.
  const headerGuestToken = (c.req.header('X-Music-Guest-Token') ?? '').trim();
  const bodyGuestToken = typeof opts?.bodyGuestToken === 'string' ? opts.bodyGuestToken.trim() : '';
  const cookieGuestToken = (extractMusicGuestCookie(c) ?? '').trim();
  const guestToken = headerGuestToken || bodyGuestToken || cookieGuestToken;
  if (guestToken) {
    if (isCrossSiteCookieMutation(c)) return rejectCrossSite();
    const guest = await verifyMusicGuestToken(c.env, guestToken);
    if (!guest) {
      if (cookieGuestToken) {
        const cookieValid =
          cookieGuestToken === guestToken
            ? false
            : Boolean(await verifyMusicGuestToken(c.env, cookieGuestToken));
        if (!cookieValid) {
          c.header('Set-Cookie', buildMusicGuestCookieHeader(null));
        }
      }
      return { ok: false, resp: guestBadgeRequired(c) };
    }
    return {
      ok: true,
      actor: {
        userId: guest.guestId,
        displayName: sanitizeNickname(opts?.nickname),
        pictureUrl: '',
        isAdmin: false,
        isQr: true,
      },
    };
  }

  // A bare QR token is only useful for exchanging at POST /api/music/guest; mutations
  // require the resulting badge, so old clients that sent only the QR token must refresh.
  const headerQrToken = c.req.header('X-Music-Qr-Token') ?? '';
  const bodyQrToken = typeof opts?.bodyQrToken === 'string' ? opts.bodyQrToken : '';
  const qrToken = (headerQrToken || bodyQrToken).trim();
  if (qrToken) {
    if (isCrossSiteCookieMutation(c)) return rejectCrossSite();
    if (await verifyMusicQrToken(c.env, qrToken)) {
      return { ok: false, resp: guestBadgeRequired(c) };
    }
    return {
      ok: false,
      resp: c.json(
        { success: false, error: QR_TOKEN_EXPIRED_MESSAGE, code: 'QR_TOKEN_REQUIRED_OR_EXPIRED' },
        401
      ),
    };
  }

  // Allow an unlocked classroom desk (e.g. big-screen "play again") even without LINE login.
  const desk = await hasValidClassroomDeskAccess(c);
  if (desk.csrfFailed) return rejectCrossSite();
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

  // Match /api/classroom-desk/unlock's strict brute-force ceiling whenever raw
  // X-Desk-Key header auth is attempted on any music route (prevents 1200 req/min
  // passkey probing and D1 read-quota exhaustion via /api/music/state).
  const deskKeyHeaderLimiter = createRateLimiter({
    windowMs: 5 * 60_000,
    maxRequests: 10,
    message: '金鑰嘗試次數過多，請 5 分鐘後再試',
  });
  router.use('/api/music/*', async (c, next) => {
    if ((c.req.header('X-Desk-Key') ?? '').trim()) {
      return deskKeyHeaderLimiter(c, next);
    }
    return next();
  });

  // F14: Identify verified QR guests before rate limiters run so students behind
  // a shared school NAT IP receive individual rate-limit buckets (`g:<guestId>`).
  router.use('/api/music/*', async (c, next) => {
    if (!c.get('user')) {
      const guestToken = (
        c.req.header('X-Music-Guest-Token') ??
        extractMusicGuestCookie(c) ??
        ''
      ).trim();
      if (guestToken) {
        const guest = await verifyMusicGuestToken(c.env, guestToken);
        if (guest) {
          c.set('musicGuestId', guest.guestId);
        }
      }
    }
    return next();
  });

  const requestLimiter = createRateLimiter({
    windowMs: 60_000,
    maxRequests: 15,
    message: '點歌操作過於頻繁，請稍候再試',
    keyStrategy: 'user-or-ip',
  });
  const searchLimiter = createRateLimiter({
    windowMs: 60_000,
    maxRequests: 25,
    message: '搜尋過於頻繁，請稍候再試',
    keyStrategy: 'user-or-ip',
  });
  const recommendLimiter = createRateLimiter({
    windowMs: 60_000,
    maxRequests: 8,
    message: 'AI 推薦過於頻繁，請稍候再試',
    keyStrategy: 'user-or-ip',
  });
  const lyricsLimiter = createRateLimiter({
    windowMs: 60_000,
    maxRequests: 30,
    message: '歌詞載入過於頻繁，請稍候再試',
    keyStrategy: 'user-or-ip',
  });
  const controlLimiter = createRateLimiter({
    windowMs: 60_000,
    maxRequests: 40,
    message: '播放控制操作過於頻繁，請稍候再試',
    keyStrategy: 'user-or-ip',
  });

  const qrLimiter = createRateLimiter({
    windowMs: 60_000,
    maxRequests: 30,
    message: 'QR Code 更新過於頻繁，請稍候再試',
  });

  // Minting a guest badge does no D1 I/O, but every badge is a fresh identity, so cap
  // issuance per IP. 60 per 10 minutes fits a full class sharing one school NAT address
  // (one badge per student per 12h plus re-scans/retries) while still limiting churn.
  const guestBadgeLimiter = createRateLimiter({
    windowMs: 10 * 60_000,
    maxRequests: 60,
    message: '取得訪客身分過於頻繁，請稍候再試',
  });

  // Rotating QR Code token endpoint for classroom big-screen display
  // Restricted to admin sessions OR an active Classroom Desk key/cookie (not arbitrary students).
  router.get('/api/music/qr', qrLimiter, async (c) => {
    c.header('Cache-Control', 'no-store');
    const access = await hasMusicControlAccess(c);
    if (access.rateLimited) {
      return c.json(
        { success: false, error: '金鑰嘗試次數過多，請 5 分鐘後再試', code: 'RATE_LIMITED' },
        429
      );
    }
    if (!access.ok) {
      const loggedIn = Boolean(c.get('user'));
      return c.json(
        {
          success: false,
          error: '需要管理員登入或有效的班級講台限時金鑰',
          code: loggedIn ? 'FORBIDDEN' : 'UNAUTHORIZED',
        },
        loggedIn ? 403 : 401
      );
    }
    const nowMs = Date.now();
    const nowBucket = Math.floor(nowMs / (MUSIC_QR_ROTATE_SEC * 1000));
    const token = await signMusicQrBucket(c.env, nowBucket);
    const expiresAt = (nowBucket + 1) * MUSIC_QR_ROTATE_SEC * 1000;
    const expiresInMs = Math.max(0, expiresAt - nowMs);
    return c.json({
      success: true,
      data: {
        token,
        expiresAt,
        expiresInMs,
        rotateSec: MUSIC_QR_ROTATE_SEC,
      },
    });
  });

  // Exchange a valid rotating QR token for a short-lived server-signed guest badge.
  // Reuses an existing valid HttpOnly guest cookie instead of minting a fresh identity
  // (preventing Sybil vote-skip & ban evasion) while returning the same JSON payload.
  router.post('/api/music/guest', guestBadgeLimiter, async (c) => {
    c.header('Cache-Control', 'no-store');
    if (isCrossSiteCookieMutation(c)) {
      return c.json(
        { success: false, error: '跨站請求已被拒絕', code: 'CSRF_ORIGIN_MISMATCH' },
        403
      );
    }

    let body: Record<string, unknown> | null = null;
    try {
      const raw = (await c.req.json()) as unknown;
      if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
        body = raw as Record<string, unknown>;
      }
    } catch {
      // The QR token may be sent via header with an empty body.
    }
    const headerToken = c.req.header('X-Music-Qr-Token') ?? '';
    const bodyToken = typeof body?.qrToken === 'string' ? body.qrToken : '';
    const qrToken = (headerToken || bodyToken).trim();
    if (!qrToken || !(await verifyMusicQrToken(c.env, qrToken))) {
      return c.json(
        {
          success: false,
          error: '請先掃描大螢幕上的最新 QR Code，才能取得訪客身分',
          code: 'QR_TOKEN_REQUIRED_OR_EXPIRED',
        },
        401
      );
    }

    // A banned signed-in user must not evade bans by minting a fresh guest badge.
    const signedInUser = c.get('user');
    if (signedInUser) {
      const userBannedUntil = await getMusicUserBanUntil(c.env, signedInUser.userId);
      if (userBannedUntil) {
        const mins = Math.max(1, Math.ceil((userBannedUntil - Date.now()) / 60_000));
        return c.json(
          { success: false, error: `你目前已被暫停點歌，請於約 ${mins} 分鐘後再試`, code: 'USER_BANNED' },
          403
        );
      }
    }

    // Reuse an existing valid HttpOnly guest cookie so re-scanning never rotates guestId.
    const existingCookie = extractMusicGuestCookie(c);
    if (existingCookie) {
      const existing = await verifyMusicGuestToken(c.env, existingCookie);
      if (existing) {
        const guestBannedUntil = await getMusicUserBanUntil(c.env, existing.guestId);
        if (guestBannedUntil) {
          const mins = Math.max(1, Math.ceil((guestBannedUntil - Date.now()) / 60_000));
          return c.json(
            { success: false, error: `你目前已被暫停點歌，請於約 ${mins} 分鐘後再試`, code: 'USER_BANNED' },
            403
          );
        }
        const reused: MusicGuestBadge = {
          guestId: existing.guestId,
          guestToken: existingCookie,
          expiresAt: existing.expiresAt,
        };
        c.header('Set-Cookie', buildMusicGuestCookieHeader(reused.guestToken, reused.expiresAt));
        return c.json({ success: true, data: reused });
      }
    }

    const badge = await mintMusicGuestBadge(c.env);
    c.header('Set-Cookie', buildMusicGuestCookieHeader(badge.guestToken, badge.expiresAt));
    return c.json({ success: true, data: badge });
  });

  // Ultra-lightweight state polling endpoint
  router.get('/api/music/state', async (c) => {
    c.header('Cache-Control', 'no-store');
    const sinceParam = Number(c.req.query('since') ?? '');
    const sinceVersion = Number.isInteger(sinceParam) && sinceParam > 0 ? sinceParam : undefined;
    const user = c.get('user');
    const isAdminViewer = Boolean(user?.isAdmin);
    let viewerUserId: string | null = user?.userId ?? null;
    if (!viewerUserId) {
      const guestToken = (
        c.req.header('X-Music-Guest-Token') ??
        extractMusicGuestCookie(c) ??
        ''
      ).trim();
      if (guestToken) {
        // Invalid/expired badges simply fall back to an anonymous viewer here.
        const guest = await verifyMusicGuestToken(c.env, guestToken);
        if (guest) viewerUserId = guest.guestId;
      }
    }
    const [state, control] = await Promise.all([
      readMusicState(c.env, viewerUserId, Date.now(), sinceVersion),
      hasMusicControlAccess(c),
    ]);
    const { settings, queue, unchanged } = state;

    if (unchanged) {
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

    // Non-admin viewers only see their own requester identifier (so they can withdraw
    // their own songs); everyone else's is redacted to an empty string.
    const visibleQueue = isAdminViewer
      ? queue
      : queue.map((item) => ({
          ...item,
          requesterId: item.isMine ? item.requesterId : '',
          requesterPicture: '',
        }));

    return c.json({
      success: true,
      unchanged: false,
      data: {
        version: settings.version,
        settings,
        queue: visibleQueue,
        canControl: control.ok,
        isAdmin: control.isAdmin,
        searchConfigured: Boolean(getYouTubeApiKey(c.env)),
      },
    });
  });

  router.get('/api/music/history', async (c) => {
    c.header('Cache-Control', 'no-store');
    const isAdminViewer = Boolean(c.get('user')?.isAdmin);
    const data = await listMusicHistory(c.env, 30);
    return c.json({
      success: true,
      data: isAdminViewer ? data : data.map((item) => ({ ...item, requesterId: '' })),
    });
  });

  router.get('/api/music/leaderboards', async (c) => {
    // Viewer-dependent (admins see identifiers), so shared browser caches must not keep it.
    c.header('Cache-Control', 'no-store');
    const isAdminViewer = Boolean(c.get('user')?.isAdmin);
    const data = await getMusicLeaderboards(c.env, 15);
    return c.json({
      success: true,
      data: isAdminViewer
        ? data
        : {
            users: data.users.map((u) => ({ ...u, userId: '', pictureUrl: '' })),
            songs: data.songs,
          },
    });
  });

  router.get('/api/music/lyrics', lyricsLimiter, async (c) => {
    const videoId = (c.req.query('videoId') ?? '').trim();
    const title = (c.req.query('title') ?? '').trim().slice(0, 200);
    const durRaw = Number(c.req.query('duration') ?? '');
    const durationSec = Number.isFinite(durRaw) && durRaw > 0 && durRaw < 7200 ? durRaw : undefined;
    if (!VIDEO_ID_RE.test(videoId)) {
      return c.json({ success: false, error: '缺少有效的 videoId', code: 'VALIDATION_ERROR' }, 400);
    }
    const queued = await isVideoQueued(c.env, videoId);
    if (!queued) {
      const displayAccess = await hasMusicDisplayAccess(c);
      if (!displayAccess.ok) {
        return c.json(
          { success: false, error: '僅能查詢目前播放佇列中的歌曲歌詞', code: 'FORBIDDEN' },
          403
        );
      }
    }
    const result = await getSyncedLyrics({
      videoId,
      title,
      durationSec,
    });
    c.header(
      'Cache-Control',
      result.lines.length > 0 ? 'public, max-age=1800' : 'public, max-age=120'
    );
    return c.json({ success: true, data: result });
  });

  const ensureMusicSearchOrRecommendAccess = async (
    c: Context<AppEnv>,
    unauthMessage: string
  ): Promise<{ ok: true } | { ok: false; resp: Response }> => {
    const signedInUser = c.get('user');
    if (signedInUser) {
      const bannedUntil = await getMusicUserBanUntil(c.env, signedInUser.userId);
      if (bannedUntil) {
        const mins = Math.max(1, Math.ceil((bannedUntil - Date.now()) / 60_000));
        return {
          ok: false,
          resp: c.json(
            {
              success: false,
              error: `你目前已被暫停點歌，請於約 ${mins} 分鐘後再試`,
              code: 'USER_BANNED',
            },
            403
          ),
        };
      }
      return { ok: true };
    }

    const desk = await hasValidClassroomDeskAccess(c);
    if (desk.rateLimited) {
      return {
        ok: false,
        resp: c.json(
          { success: false, error: '金鑰嘗試次數過多，請 5 分鐘後再試', code: 'RATE_LIMITED' },
          429
        ),
      };
    }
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
      return { ok: true };
    }

    const headerGuestToken = (c.req.header('X-Music-Guest-Token') ?? '').trim();
    const cookieGuestToken = (extractMusicGuestCookie(c) ?? '').trim();
    const verifiedHeaderGuest = headerGuestToken
      ? await verifyMusicGuestToken(c.env, headerGuestToken)
      : null;
    const verifiedCookieGuest =
      cookieGuestToken && cookieGuestToken === headerGuestToken
        ? verifiedHeaderGuest
        : cookieGuestToken
          ? await verifyMusicGuestToken(c.env, cookieGuestToken)
          : null;
    if (cookieGuestToken && !verifiedCookieGuest) {
      c.header('Set-Cookie', buildMusicGuestCookieHeader(null));
    }
    const verifiedGuest = verifiedHeaderGuest ?? verifiedCookieGuest;
    if (verifiedGuest) {
      const bannedUntil = await getMusicUserBanUntil(c.env, verifiedGuest.guestId);
      if (bannedUntil) {
        const mins = Math.max(1, Math.ceil((bannedUntil - Date.now()) / 60_000));
        return {
          ok: false,
          resp: c.json(
            {
              success: false,
              error: `你目前已被暫停點歌，請於約 ${mins} 分鐘後再試`,
              code: 'USER_BANNED',
            },
            403
          ),
        };
      }
      return { ok: true };
    }

    const qrToken = (c.req.header('X-Music-Qr-Token') ?? c.req.query('k') ?? '').trim();
    if (qrToken && (await verifyMusicQrToken(c.env, qrToken))) {
      return { ok: true };
    }

    return {
      ok: false,
      resp: c.json(
        {
          success: false,
          error: unauthMessage,
          code: 'QR_TOKEN_REQUIRED_OR_EXPIRED',
        },
        401
      ),
    };
  };

  router.get('/api/music/search', searchLimiter, async (c) => {
    c.header('Cache-Control', 'no-store');
    const access = await ensureMusicSearchOrRecommendAccess(
      c,
      '請先登入或掃描大螢幕上的最新 QR Code 再搜尋歌曲'
    );
    if (!access.ok) return access.resp;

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
    let ytFailed = false;
    if (ytKey) {
      try {
        const searchUrl =
          `https://www.googleapis.com/youtube/v3/search?part=snippet&type=video&videoEmbeddable=true&maxResults=8` +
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
                title: decodeHtmlEntities(it.snippet?.title?.trim() ?? '') || videoId,
                channel: decodeHtmlEntities(it.snippet?.channelTitle?.trim() ?? ''),
                thumbnail:
                  it.snippet?.thumbnails?.medium?.url ||
                  it.snippet?.thumbnails?.default?.url ||
                  `https://i.ytimg.com/vi/${videoId}/mqdefault.jpg`,
                source: 'youtube' as const,
              };
            })
            .filter((x): x is NonNullable<typeof x> => x !== null);
        } else {
          ytFailed = true;
        }
      } catch {
        ytFailed = true;
        // fall back to local history search
      }
    }

    if (results.length === 0) {
      results = await searchLocalMusicSongs(c.env, q, 8);
    }

    if (results.length > 0 && ytKey && !ytFailed) {
      const details = await fetchYouTubeVideoDetails(
        ytKey,
        results.map((r) => r.videoId)
      );
      results = results
        .filter((r) => {
          const info = details.get(r.videoId);
          return !info || (info.embeddable && !info.ageRestricted);
        })
        .map((r) => {
          const d = details.get(r.videoId)?.durationSec;
          return d !== undefined ? { ...r, durationSec: d } : r;
        });
    }

    // Never cache transient YouTube API failures (which would pin empty/fallback results for 5 minutes).
    if (!ytFailed) {
      if (searchCache.size > 120) {
        const oldest = searchCache.keys().next().value;
        if (oldest) searchCache.delete(oldest);
      }
      searchCache.set(cacheKey, { at: Date.now(), results });
    }

    return c.json({ success: true, searchConfigured: Boolean(ytKey), data: results });
  });

  // AI song recommendations (signed-in LINE user OR valid rotating classroom QR / guest badge)
  router.post('/api/music/recommend', recommendLimiter, async (c) => {
    c.header('Cache-Control', 'no-store');
    if (isCrossSiteCookieMutation(c)) {
      return c.json(
        { success: false, error: '跨站請求已被拒絕', code: 'CSRF_ORIGIN_MISMATCH' },
        403
      );
    }

    const access = await ensureMusicSearchOrRecommendAccess(
      c,
      '請先登入或掃描大螢幕上的最新 QR Code 再使用 AI 推薦'
    );
    if (!access.ok) return access.resp;

    const parsed = await parseJsonBody(c, MusicRecommendRequestSchema);
    if (!parsed.ok) return parsed.response;

    const turnstileRes = await verifyTurnstileToken(
      c.env,
      parsed.data.turnstileToken,
      getClientIp(c)
    );
    if (!turnstileRes.success) {
      return c.json(
        {
          success: false,
          error: turnstileRes.error ?? '人機驗證未通過，請重新驗證',
          code: 'TURNSTILE_FAILED',
        },
        403
      );
    }

    const apiKey = readEnvString(c.env, 'GEMINI_API_KEY');
    if (!apiKey) {
      return c.json(
        { success: false, error: '目前尚未設定 Gemini API，暫時無法使用 AI 推薦', code: 'AI_UNAVAILABLE' },
        503
      );
    }

    const preset = parsed.data.preset;
    const prompt = (parsed.data.prompt ?? '').trim();
    const count = parsed.data.count ?? 5;
    const excludeTitles = (parsed.data.excludeTitles ?? []).filter(Boolean);
    const refresh = Boolean(parsed.data.refresh) || excludeTitles.length > 0;
    const ytKey = getYouTubeApiKey(c.env);

    const [queue, history, bannedWords, rawLocalCatalog] = await Promise.all([
      getRawMusicQueue(c.env),
      listMusicHistory(c.env, 12),
      listMusicBannedWords(c.env),
      ytKey ? Promise.resolve<MusicSearchResult[]>([]) : listLocalMusicCatalog(c.env, 60),
    ]);

    const currentItem = queue[0] ?? null;
    const cacheKey = `${ytKey ? 'yt' : 'local'}|${preset ?? 'any'}|${prompt.toLowerCase()}|${count}|${currentItem?.video_id ?? ''}`;
    if (!refresh) {
      const cached = recommendCache.get(cacheKey);
      if (cached && Date.now() - cached.at < RECOMMEND_CACHE_TTL_MS) {
        const queuedNow = new Set(queue.map((q) => q.video_id));
        const filtered = cached.results.filter((r) => !queuedNow.has(r.videoId));
        if (filtered.length > 0) {
          return c.json({ success: true, data: filtered.slice(0, count) });
        }
      }
    }

    const queuedIds = new Set(queue.map((q) => q.video_id));
    const lowerBanned = bannedWords.map((w) => w.toLowerCase()).filter(Boolean);
    const lowerExcludes = excludeTitles.map((t) => t.toLowerCase()).filter(Boolean);

    let eligibleLocalCatalog: MusicSearchResult[] | undefined;
    let localCatalogById: Map<string, MusicSearchResult> | undefined;
    if (!ytKey) {
      eligibleLocalCatalog = rawLocalCatalog.filter((song) => {
        if (queuedIds.has(song.videoId)) return false;
        const hay = `${song.title} ${song.channel}`.toLowerCase();
        if (lowerBanned.some((w) => hay.includes(w))) return false;
        if (lowerExcludes.some((ex) => hay.includes(ex))) return false;
        return true;
      });
      if (eligibleLocalCatalog.length === 0) {
        return c.json({ success: true, data: [] });
      }
      localCatalogById = new Map(eligibleLocalCatalog.map((song) => [song.videoId, song]));
    }

    const targetCount = Math.min(10, count + 2);
    const { picks, errorReason } = await callGeminiRecommendSongs(apiKey, {
      preset,
      prompt,
      targetCount,
      currentTitle: currentItem?.title ?? '',
      recentTitles: history.map((h) => h.title),
      avoidTitles: [...queue.map((q) => q.title), ...excludeTitles],
      bannedWords,
      ...(eligibleLocalCatalog ? { localCatalog: eligibleLocalCatalog } : {}),
    });

    if (picks.length === 0) {
      const msg =
        errorReason === 'http_429'
          ? 'Gemini 目前額度繁忙，請稍後再試'
          : errorReason === 'timeout'
            ? 'Gemini 回應逾時，請再試一次'
            : `Gemini 暫時沒有回應，請稍後再試${errorReason ? `（${errorReason}）` : ''}`;
      return c.json({ success: false, error: msg, code: 'AI_FAILED' }, 502);
    }

    const resolvedList = await Promise.all(
      picks.map((pick) => resolveRecommendedSong(c.env, pick, ytKey, localCatalogById))
    );

    const seenIds = new Set<string>();
    let candidates: MusicRecommendation[] = [];

    for (const item of resolvedList) {
      if (!item) continue;
      if (queuedIds.has(item.videoId) || seenIds.has(item.videoId)) continue;
      const hay = `${item.title} ${item.channel}`.toLowerCase();
      if (lowerBanned.some((w) => hay.includes(w))) continue;
      seenIds.add(item.videoId);
      candidates.push(item);
    }

    if (candidates.length > 0 && ytKey) {
      const details = await fetchYouTubeVideoDetails(
        ytKey,
        candidates.map((r) => r.videoId)
      );
      candidates = candidates
        .filter((r) => {
          const info = details.get(r.videoId);
          return !info || (info.embeddable && !info.ageRestricted);
        })
        .map((r) => {
          const d = details.get(r.videoId)?.durationSec;
          return d !== undefined ? { ...r, durationSec: d } : r;
        });
    }

    const results = candidates.slice(0, count);

    if (results.length > 0) {
      if (recommendCache.size > 40) {
        const oldest = recommendCache.keys().next().value;
        if (oldest) recommendCache.delete(oldest);
      }
      recommendCache.set(cacheKey, { at: Date.now(), results });
    }

    return c.json({ success: true, data: results });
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
      bodyGuestToken: rawBody?.guestToken,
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
    if (!item) {
      return c.json(
        { success: false, error: '這首歌已經在排隊清單中囉', code: 'DUPLICATE_SONG' },
        409
      );
    }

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
    const deleted = user.isAdmin
      ? await deleteQueueItemById(c.env, id)
      : await deleteQueueItemById(c.env, id, { excludeHead: true, ownerUserId: user.userId });
    if (!deleted) {
      // Re-check whether the song raced into position 0 (now playing) or was already removed.
      const latest = await getRawMusicQueue(c.env);
      if (latest[0] && Number(latest[0].id) === id) {
        return c.json(
          { success: false, error: '正在播放中的歌曲無法撤回，可改用投票切歌', code: 'CANNOT_WITHDRAW_PLAYING' },
          400
        );
      }
      return c.json({ success: false, error: '找不到這首歌曲', code: 'NOT_FOUND' }, 404);
    }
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
    if (outcome.status === 'conflict') {
      return c.json(
        { success: false, error: '目前有多人同時投票，請再試一次', code: 'VOTE_CONFLICT' },
        409
      );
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
    if (access.rateLimited) {
      return {
        ok: false as const,
        resp: c.json(
          { success: false, error: '金鑰嘗試次數過多，請 5 分鐘後再試', code: 'RATE_LIMITED' },
          429
        ),
      };
    }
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
      const loggedIn = Boolean(c.get('user'));
      return {
        ok: false as const,
        resp: c.json(
          {
            success: false,
            error: '需要管理員登入或有效的班級講台限時金鑰',
            code: loggedIn ? 'FORBIDDEN' : 'UNAUTHORIZED',
          },
          loggedIn ? 403 : 401
        ),
      };
    }
    return { ok: true as const, isAdmin: access.isAdmin };
  };

  // Non-admin callers never receive another user's requester identifier.
  const presentHistoryItem = (
    item: MusicHistoryItem | null,
    isAdmin: boolean
  ): MusicHistoryItem | null => (item && !isAdmin ? { ...item, requesterId: '' } : item);

  const autoAdvanceLimiter = createRateLimiter({
    windowMs: 60_000,
    maxRequests: 15,
    message: '自動切歌請求過於頻繁，請稍後再試',
    keyStrategy: 'user-or-ip',
  });

  router.post('/api/music/finish', autoAdvanceLimiter, async (c) => {
    const auth = await ensureControl(c);
    if (!auth.ok) return auth.resp;

    let rawVideoId: unknown = undefined;
    try {
      const body = (await c.req.json()) as { videoId?: unknown } | null;
      if (body && typeof body === 'object' && 'videoId' in body) {
        rawVideoId = body.videoId;
      }
    } catch {
      // Missing or malformed JSON falls through to videoId validation below.
    }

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
    return c.json({ success: true, data: presentHistoryItem(result.item, auth.isAdmin) });
  });

  router.post('/api/music/skip', controlLimiter, async (c) => {
    const auth = await ensureControl(c);
    if (!auth.ok) return auth.resp;
    const popped = await popFirstQueueItemToHistory(c.env);
    return c.json({ success: true, data: presentHistoryItem(popped, auth.isAdmin) });
  });

  router.post('/api/music/jump/:id', controlLimiter, async (c) => {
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

  router.post('/api/music/reorder', controlLimiter, async (c) => {
    const auth = await ensureControl(c);
    if (!auth.ok) return auth.resp;
    const parsed = await parseJsonBody(c, MusicReorderRequestSchema);
    if (!parsed.ok) return parsed.response;
    await reorderMusicQueue(c.env, parsed.data.orderedIds);
    return c.json({ success: true });
  });

  router.delete('/api/music/admin/queue/:id', controlLimiter, async (c) => {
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

  router.patch('/api/music/settings', controlLimiter, async (c) => {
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

  router.post('/api/music/admin/banned-words', controlLimiter, requireAdmin, async (c) => {
    const parsed = await parseJsonBody(c, MusicBannedWordRequestSchema);
    if (!parsed.ok) return parsed.response;
    await addMusicBannedWord(c.env, parsed.data.word);
    return c.json({ success: true, data: await listMusicBannedWords(c.env) });
  });

  router.delete('/api/music/admin/banned-words', controlLimiter, requireAdmin, async (c) => {
    const parsed = await parseJsonBody(c, MusicBannedWordRequestSchema);
    if (!parsed.ok) return parsed.response;
    await removeMusicBannedWord(c.env, parsed.data.word);
    return c.json({ success: true, data: await listMusicBannedWords(c.env) });
  });

  router.get('/api/music/admin/banned-users', requireAdmin, async (c) => {
    c.header('Cache-Control', 'no-store');
    return c.json({ success: true, data: await listMusicBannedUsers(c.env) });
  });

  router.post('/api/music/admin/ban', controlLimiter, requireAdmin, async (c) => {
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

  router.post('/api/music/admin/unban', controlLimiter, requireAdmin, async (c) => {
    const parsed = await parseJsonBody(c, MusicBanUserRequestSchema.pick({ userId: true }));
    if (!parsed.ok) return parsed.response;
    await setMusicUserBan(c.env, parsed.data.userId, '', null);
    return c.json({ success: true, data: await listMusicBannedUsers(c.env) });
  });

  return router;
}
