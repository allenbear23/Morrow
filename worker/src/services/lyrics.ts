// Synced lyrics service for /music/play/.
// Strategy:
// 1. Primary: LRCLIB (free, open, millisecond-accurate LRC synced lyrics, Worker-friendly).
// 2. Fallback: YouTube watch-page captionTracks (json3), preferring manual zh-TW/zh/ja/ko/en tracks.
// Results (including negative hits) are cached in-isolate to keep latency near-zero and avoid redundant fetches.

export interface LyricLine {
  time: number; // start time in seconds
  text: string;
}

export interface LyricsResult {
  lines: LyricLine[];
  source: 'lrclib' | 'youtube' | null;
}

const LYRICS_CACHE_TTL_MS = 30 * 60 * 1000;
const NEGATIVE_CACHE_TTL_MS = 5 * 60 * 1000;
const MAX_CACHE_ENTRIES = 160;
const FETCH_TIMEOUT_MS = 4_000;
const MAX_LRC_CHARS = 100_000;
const MAX_LYRIC_LINES = 2_000;
const MAX_CAPTION_SLICE_CHARS = 128_000;
const VIDEO_ID_RE = /^[A-Za-z0-9_-]{11}$/;

const lyricsCache = new Map<string, { at: number; ttl: number; result: LyricsResult }>();

const LRC_TIME_RE = /\[(\d{1,2}):(\d{2})(?:\.(\d{1,3}))?\]/g;

/**
 * Validates that a YouTube caption track baseUrl points strictly to YouTube's
 * HTTPS timedtext endpoint so watch-page HTML cannot redirect fetches elsewhere.
 */
export function isSafeYouTubeCaptionUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    const isYouTubeHost =
      host === 'youtube.com' || host === 'www.youtube.com' || host.endsWith('.youtube.com');
    if (!isYouTubeHost) return false;
    return parsed.pathname === '/api/timedtext' || parsed.pathname.startsWith('/api/timedtext/');
  } catch {
    return false;
  }
}

/**
 * Parses standard LRC synced lyrics into a time-sorted array of non-empty lines.
 * Supports multiple timestamps per line (e.g. `[00:12.30][01:02.40]Chorus`).
 */
export function parseLrc(lrc: string): LyricLine[] {
  const bounded = lrc.length > MAX_LRC_CHARS ? lrc.slice(0, MAX_LRC_CHARS) : lrc;
  const lines: LyricLine[] = [];
  for (const rawLine of bounded.split(/\r?\n/)) {
    if (lines.length >= MAX_LYRIC_LINES) break;
    LRC_TIME_RE.lastIndex = 0;
    const times: number[] = [];
    let match: RegExpExecArray | null;
    while ((match = LRC_TIME_RE.exec(rawLine)) !== null) {
      const min = Number(match[1]);
      const sec = Number(match[2]);
      const fracRaw = match[3] ?? '0';
      const frac = Number(fracRaw.padEnd(3, '0')) / 1000;
      if (Number.isFinite(min) && Number.isFinite(sec) && Number.isFinite(frac)) {
        times.push(Math.round((min * 60 + sec + frac) * 100) / 100);
      }
    }
    if (times.length === 0) continue;
    const text = rawLine
      .replace(LRC_TIME_RE, '')
      .replace(/\s+/g, ' ')
      .trim();
    if (!text) continue;
    // Skip pure metadata credits sometimes embedded at 00:00
    if (/^(作[詞词曲]|編曲|编曲|詞|曲|演唱|歌手|製作|制作)\s*[:：]/.test(text)) continue;
    for (const time of times) {
      if (lines.length >= MAX_LYRIC_LINES) break;
      lines.push({ time, text });
    }
  }
  lines.sort((a, b) => a.time - b.time);
  // Deduplicate identical adjacent timestamps
  const deduped: LyricLine[] = [];
  for (const line of lines) {
    const prev = deduped[deduped.length - 1];
    if (prev && Math.abs(prev.time - line.time) < 0.05 && prev.text === line.text) continue;
    deduped.push(line);
  }
  return deduped;
}

/**
 * Cleans a YouTube MV title and extracts likely artist/track candidates for LRCLIB lookup.
 */
export function parseSongQuery(rawTitle: string): {
  artist: string;
  track: string;
  queries: string[];
} {
  let cleaned = rawTitle
    // Strip common official/video/quality/lyrics tags inside brackets
    .replace(
      /\s*[\[(（【]\s*(official\s*(music\s*)?video|official\s*m\/?v|official\s*audio|official\s*lyric\s*video|music\s*video|m\/?v|lyrics?|lyric\s*video|hd|4k|uhd|hq|audio|live|完整版|高音質|動態歌詞|純享版|官方\s*mv|官方完整版)[^\]）】)]*[\])）】]/gi,
      ''
    )
    .replace(/\s*\|\s*[^|]+$/g, '')
    .replace(/\s+(official\s*(music\s*)?video|official\s*m\/?v|official\s*audio|music\s*video|m\/?v)\b/gi, '')
    .replace(/\s+/g, ' ')
    .trim();

  if (!cleaned) cleaned = rawTitle.trim();

  let artist = '';
  let track = '';

  // Pattern 1: Artist【Track】 / Artist「Track」 / Artist [Track] / Artist『Track』
  const bracketMatch = cleaned.match(/^(.+?)\s*[【「『\[]\s*([^】」』\]]+)\s*[】」』\]]/);
  if (bracketMatch && bracketMatch[1] && bracketMatch[2]) {
    artist = bracketMatch[1].trim();
    track = bracketMatch[2].trim();
  } else {
    // Pattern 2: Artist - Track
    const dashParts = cleaned.split(/\s+[-–—]\s+/);
    if (dashParts.length >= 2 && dashParts[0] && dashParts[1]) {
      artist = dashParts[0].trim();
      track = dashParts.slice(1).join(' ').trim();
    } else {
      track = cleaned;
    }
  }

  // Strip trailing feat./ft. from track for cleaner search
  const stripFeat = (s: string) =>
    s
      .replace(/\s*[\[(（]?\s*(?:feat\.?|ft\.?)\s+[^\]）)]+[\])）]?/gi, '')
      .replace(/\s+/g, ' ')
      .trim();

  // For bilingual CJK + English titles like "周杰倫 Jay Chou" or "晴天 Sunny Day",
  // also produce a CJK-only variant because LRCLIB frequently indexes the native title.
  const cjkOnly = (s: string) => {
    const m = s.match(/[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af][\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af\s·・'’]*/g);
    return m ? m.join(' ').replace(/\s+/g, ' ').trim() : '';
  };

  const trackClean = stripFeat(track);
  const artistClean = stripFeat(artist);
  const cjkArtist = cjkOnly(artistClean);
  const cjkTrack = cjkOnly(trackClean);

  const queries: string[] = [];
  const pushUnique = (q: string) => {
    const trimmed = q.replace(/\s+/g, ' ').trim();
    if (trimmed.length >= 2 && !queries.includes(trimmed)) {
      queries.push(trimmed);
    }
  };

  if (artistClean && trackClean) {
    pushUnique(`${artistClean} ${trackClean}`);
  }
  if (cjkArtist && cjkTrack) {
    pushUnique(`${cjkArtist} ${cjkTrack}`);
  }
  if (cjkTrack && cjkTrack !== trackClean) {
    pushUnique(cjkTrack);
  }
  pushUnique(trackClean);
  pushUnique(cleaned);

  return { artist: artistClean, track: trackClean, queries: queries.slice(0, 3) };
}

interface LrcLibItem {
  trackName?: string;
  artistName?: string;
  duration?: number;
  syncedLyrics?: string | null;
}

async function fetchWithTimeout(url: string, init?: RequestInit): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function fetchFromLrcLib(rawTitle: string, durationSec?: number): Promise<LyricLine[]> {
  const { queries } = parseSongQuery(rawTitle);
  for (const q of queries) {
    try {
      const res = await fetchWithTimeout(
        `https://lrclib.net/api/search?q=${encodeURIComponent(q)}`,
        {
          headers: {
            Accept: 'application/json',
            'User-Agent': 'Morrow/1.0 (https://morrow.allenwesu.workers.dev)',
          },
        }
      );
      if (!res.ok) {
        await res.body?.cancel().catch(() => {});
        continue;
      }
      const items = (await res.json()) as LrcLibItem[];
      if (!Array.isArray(items) || items.length === 0) continue;

      const withSynced = items.filter(
        (item) => typeof item.syncedLyrics === 'string' && item.syncedLyrics.trim().length > 0
      );
      if (withSynced.length === 0) continue;

      // Prefer duration match when known (avoids remixes/live cuts)
      withSynced.sort((a, b) => {
        if (durationSec && durationSec > 0) {
          const da = typeof a.duration === 'number' ? Math.abs(a.duration - durationSec) : 999;
          const db = typeof b.duration === 'number' ? Math.abs(b.duration - durationSec) : 999;
          return da - db;
        }
        return 0;
      });

      const best = withSynced[0];
      if (best?.syncedLyrics) {
        const parsed = parseLrc(best.syncedLyrics);
        if (parsed.length >= 3) return parsed;
      }
    } catch {
      // Try next query or fall back to YouTube captions
    }
  }
  return [];
}

interface YtCaptionTrack {
  baseUrl?: string;
  languageCode?: string;
  kind?: string;
}

interface YtJson3Event {
  tStartMs?: number;
  segs?: Array<{ utf8?: string }>;
}

const YT_LANG_PRIORITY = ['zh-TW', 'zh-Hant', 'zh-HK', 'zh', 'zh-CN', 'zh-Hans', 'ja', 'ko', 'en'];

function scoreCaptionTrack(track: YtCaptionTrack): number {
  const lang = track.languageCode ?? '';
  const idx = YT_LANG_PRIORITY.findIndex((code) => lang === code || lang.startsWith(`${code}-`));
  const langScore = idx === -1 ? 0 : (YT_LANG_PRIORITY.length - idx) * 10;
  // Prefer human-authored captions over auto-generated (asr)
  const manualBonus = track.kind === 'asr' ? 0 : 100;
  return manualBonus + langScore;
}

async function fetchFromYouTubeCaptions(videoId: string): Promise<LyricLine[]> {
  if (!VIDEO_ID_RE.test(videoId)) return [];
  try {
    const watchRes = await fetchWithTimeout(
      `https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}&hl=zh-TW`,
      {
        headers: {
          'Accept-Language': 'zh-TW,zh;q=0.9,en;q=0.8',
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
        },
      }
    );
    if (!watchRes.ok) {
      await watchRes.body?.cancel().catch(() => {});
      return [];
    }
    const html = await watchRes.text();
    const captionIdx = html.indexOf('"captionTracks"');
    if (captionIdx === -1) return [];
    const windowSlice = html.slice(captionIdx, captionIdx + MAX_CAPTION_SLICE_CHARS);
    const match = windowSlice.match(/"captionTracks"\s*:\s*(\[[\s\S]*?\])\s*,\s*"audioTracks"/);
    if (!match?.[1]) return [];
    const tracks = JSON.parse(match[1]) as YtCaptionTrack[];
    if (!Array.isArray(tracks) || tracks.length === 0) return [];

    const valid = tracks.filter(
      (t) => typeof t.baseUrl === 'string' && isSafeYouTubeCaptionUrl(t.baseUrl)
    );
    if (valid.length === 0) return [];
    valid.sort((a, b) => scoreCaptionTrack(b) - scoreCaptionTrack(a));

    const bestUrl = valid[0]!.baseUrl!;
    const sep = bestUrl.includes('?') ? '&' : '?';
    const jsonUrl = bestUrl.includes('fmt=') ? bestUrl : `${bestUrl}${sep}fmt=json3`;
    const capRes = await fetchWithTimeout(jsonUrl, {
      headers: { Accept: 'application/json' },
    });
    if (!capRes.ok) {
      await capRes.body?.cancel().catch(() => {});
      return [];
    }
    const payload = (await capRes.json()) as { events?: YtJson3Event[] };
    if (!Array.isArray(payload.events)) return [];

    const lines: LyricLine[] = [];
    for (const ev of payload.events) {
      if (lines.length >= MAX_LYRIC_LINES) break;
      if (typeof ev.tStartMs !== 'number' || !Array.isArray(ev.segs)) continue;
      const text = ev.segs
        .map((s) => s.utf8 ?? '')
        .join('')
        .replace(/\s+/g, ' ')
        .trim();
      if (!text || text === '♪' || text === '[音樂]' || text === '[Music]') continue;
      const time = Math.round((ev.tStartMs / 1000) * 100) / 100;
      const prev = lines[lines.length - 1];
      if (prev && Math.abs(prev.time - time) < 0.05 && prev.text === text) continue;
      lines.push({ time, text });
    }
    return lines.length >= 3 ? lines : [];
  } catch {
    return [];
  }
}

function setCachedLyrics(key: string, result: LyricsResult): void {
  const now = Date.now();
  lyricsCache.delete(key);
  if (lyricsCache.size >= MAX_CACHE_ENTRIES) {
    for (const [k, entry] of lyricsCache) {
      if (now - entry.at >= entry.ttl) {
        lyricsCache.delete(k);
      }
    }
  }
  while (lyricsCache.size >= MAX_CACHE_ENTRIES) {
    const oldest = lyricsCache.keys().next().value;
    if (oldest === undefined) break;
    lyricsCache.delete(oldest);
  }
  lyricsCache.set(key, {
    at: now,
    ttl: result.lines.length > 0 ? LYRICS_CACHE_TTL_MS : NEGATIVE_CACHE_TTL_MS,
    result,
  });
}

export function clearLyricsCache(): void {
  lyricsCache.clear();
}

export async function getSyncedLyrics(params: {
  videoId: string;
  title: string;
  durationSec?: number | undefined;
}): Promise<LyricsResult> {
  const safeVideoId = VIDEO_ID_RE.test(params.videoId) ? params.videoId : '';
  const durBucket =
    typeof params.durationSec === 'number' &&
    Number.isFinite(params.durationSec) &&
    params.durationSec > 10
      ? Math.round(params.durationSec / 5) * 5
      : 0;
  const key = `${safeVideoId}:${params.title.trim().toLowerCase()}:${durBucket}`;
  const cached = lyricsCache.get(key);
  if (cached && Date.now() - cached.at < cached.ttl) {
    return cached.result;
  }

  if (params.title.trim()) {
    const lrcLines = await fetchFromLrcLib(params.title, params.durationSec);
    if (lrcLines.length > 0) {
      const result: LyricsResult = { lines: lrcLines, source: 'lrclib' };
      setCachedLyrics(key, result);
      return result;
    }
  }

  if (safeVideoId) {
    const ytLines = await fetchFromYouTubeCaptions(safeVideoId);
    if (ytLines.length > 0) {
      const result: LyricsResult = { lines: ytLines, source: 'youtube' };
      setCachedLyrics(key, result);
      return result;
    }
  }

  const empty: LyricsResult = { lines: [], source: null };
  setCachedLyrics(key, empty);
  return empty;
}
