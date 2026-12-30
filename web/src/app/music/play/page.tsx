'use client';

import Link from 'next/link';
import {
  memo,
  useCallback,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type DragEvent,
  type FormEvent,
  type RefObject,
} from 'react';
import { InlineError } from '../../../components/Controls';
import { Icon } from '../../../components/Icon';
import { QrCode } from '../../../components/QrCode';
import { Mo } from '../../../components/Scene';
import { Sheet } from '../../../components/Sheet';
import { BlankSay, flow, ListSkeleton } from '../../../components/Skeleton';
import { api, ApiError } from '../../../lib/api';
import { useApp } from '../../../lib/store';
import type { MusicHistoryItem, MusicQueueItem, MusicSettings } from '../../../../../shared/contracts';

interface YTPlayer {
  loadVideoById: (
    videoId: string | { videoId: string; startSeconds?: number; suggestedQuality?: string }
  ) => void;
  playVideo: () => void;
  pauseVideo: () => void;
  seekTo?: (seconds: number, allowSeekAhead?: boolean) => void;
  mute: () => void;
  unMute: () => void;
  setVolume: (vol: number) => void;
  getCurrentTime?: () => number;
  getDuration?: () => number;
  getPlaybackRate?: () => number;
  setPlaybackRate?: (rate: number) => void;
  getPlayerState?: () => number;
  unloadModule?: (moduleName: string) => void;
  destroy: () => void;
}

function disableYouTubeCaptions(player: YTPlayer | null): void {
  if (!player?.unloadModule) return;
  try {
    player.unloadModule('captions');
    player.unloadModule('cc');
  } catch {
    // ignore if caption module is not active
  }
}

declare global {
  interface Window {
    YT?: {
      Player: new (
        el: HTMLElement | string,
        opts: {
          width?: number | string;
          height?: number | string;
          videoId?: string;
          playerVars?: Record<string, number | string>;
          events?: {
            onReady?: (e: { target: YTPlayer }) => void;
            onStateChange?: (e: { data: number }) => void;
            onError?: (e?: { data?: number }) => void;
          };
        }
      ) => YTPlayer;
    };
    onYouTubeIframeAPIReady?: () => void;
  }
}

interface StateResp {
  success: true;
  unchanged?: boolean;
  data: {
    version: number;
    settings: MusicSettings;
    queue?: MusicQueueItem[];
    canControl?: boolean;
    isAdmin?: boolean;
  };
}

const STAGE_NAME = '大螢幕';
const QR_BACKOFF_BASE_MS = 2_000;
const QR_BACKOFF_MAX_MS = 60_000;
const AMBIENT_STORAGE_KEY = 'morrow.music.ambient';
const AMBIENT_CONFIG_KEY = 'morrow.music.ambient.config';
const AMBIENT_FRAMES = ['mqdefault.jpg', 'mq1.jpg', 'mq2.jpg', 'mq3.jpg'] as const;

interface AmbientConfig {
  enabled: boolean;
  lite: boolean;
  brightness: number; // 0.5 - 1.8
  saturation: number; // 0.8 - 3.0
  blur: number; // 8 - 48 (base px on 320x180)
  spread: number; // 1.2 - 2.4 (multiplier)
  opacity: number; // 0.25 - 1.0
}

function isLowEndDevice(): boolean {
  if (typeof navigator === 'undefined') return false;
  const cores = navigator.hardwareConcurrency;
  const mem = (navigator as Navigator & { deviceMemory?: number }).deviceMemory;
  return (typeof cores === 'number' && cores <= 2) || (typeof mem === 'number' && mem <= 2);
}

const DEFAULT_AMBIENT_CONFIG: AmbientConfig = {
  enabled: true,
  lite: false,
  brightness: 1.12,
  saturation: 2.15,
  blur: 24,
  spread: 1.65,
  opacity: 0.92,
};

const AMBIENT_PRESETS: ReadonlyArray<{ id: string; label: string; values: Omit<AmbientConfig, 'enabled' | 'lite'> }> = [
  { id: 'soft', label: '柔和', values: { brightness: 0.9, saturation: 1.5, blur: 32, spread: 1.45, opacity: 0.68 } },
  { id: 'balanced', label: '標準', values: { brightness: 1.12, saturation: 2.15, blur: 24, spread: 1.65, opacity: 0.92 } },
  { id: 'cinema', label: '劇院', values: { brightness: 1.32, saturation: 2.65, blur: 20, spread: 2.0, opacity: 1 } },
];

type VideoCropMode = 'auto' | '16:9' | '4:3' | '3:4' | '21:9';

interface CropSpec {
  ratio: number;
  frameW: string;
  frameH: string;
  note?: string;
}

const DEFAULT_CROP_SPEC: CropSpec = {
  ratio: 16 / 9,
  frameW: '100%',
  frameH: '100%',
  note: '16:9',
};

const VIDEO_CROP_MODES: ReadonlyArray<{
  id: VideoCropMode;
  label: string;
  spec?: CropSpec;
}> = [
  { id: 'auto', label: '自動' },
  { id: '16:9', label: '16:9', spec: DEFAULT_CROP_SPEC },
  { id: '4:3', label: '4:3', spec: { ratio: 4 / 3, frameW: '133.333%', frameH: '100%' } },
  { id: '3:4', label: '3:4', spec: { ratio: 3 / 4, frameW: '237.037%', frameH: '100%' } },
  { id: '21:9', label: '21:9', spec: { ratio: 21 / 9, frameW: '100%', frameH: '131.25%' } },
];

const cropDetectCache = new Map<string, CropSpec>();

function loadCorsImage(url: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.decoding = 'async';
    img.onload = () => resolve(img.naturalWidth > 0 ? img : null);
    img.onerror = () => resolve(null);
    img.src = url;
  });
}

/**
 * Samples YouTube's 3 auto-captured stream frames (mq1..mq3 with CORS) at 160x90
 * with step=2 scanning and caches results in memory so repeated songs resolve in 0ms.
 */
async function detectVideoCrop(videoId: string): Promise<CropSpec> {
  const cached = cropDetectCache.get(videoId);
  if (cached) return cached;
  if (typeof document === 'undefined') return DEFAULT_CROP_SPEC;
  const urls = ['mq1.jpg', 'mq2.jpg', 'mq3.jpg'].map(
    (f) => `https://i.ytimg.com/vi/${videoId}/${f}`
  );
  const imgs = (await Promise.all(urls.map(loadCorsImage))).filter(
    (img): img is HTMLImageElement => img !== null
  );
  if (imgs.length < 2) return DEFAULT_CROP_SPEC;

  const w = 160;
  const h = 90;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return DEFAULT_CROP_SPEC;

  let minL = Infinity;
  let minR = Infinity;
  let minT = Infinity;
  let minB = Infinity;

  for (const img of imgs) {
    ctx.drawImage(img, 0, 0, w, h);
    let data: Uint8ClampedArray;
    try {
      data = ctx.getImageData(0, 0, w, h).data;
    } catch {
      return DEFAULT_CROP_SPEC;
    }

    const isColBlack = (x: number) => {
      let dark = 0;
      let total = 0;
      for (let y = 0; y < h; y += 2) {
        const i = (y * w + x) * 4;
        if (0.299 * data[i]! + 0.587 * data[i + 1]! + 0.114 * data[i + 2]! < 22) dark++;
        total++;
      }
      return dark / total >= 0.94;
    };
    const isRowBlack = (y: number) => {
      let dark = 0;
      let total = 0;
      const rowOff = y * w;
      for (let x = 0; x < w; x += 2) {
        const i = (rowOff + x) * 4;
        if (0.299 * data[i]! + 0.587 * data[i + 1]! + 0.114 * data[i + 2]! < 22) dark++;
        total++;
      }
      return dark / total >= 0.94;
    };

    let l = 0;
    while (l < w >> 1 && isColBlack(l)) l++;
    let r = 0;
    while (r < w >> 1 && isColBlack(w - 1 - r)) r++;
    let t = 0;
    while (t < h >> 1 && isRowBlack(t)) t++;
    let b = 0;
    while (b < h >> 1 && isRowBlack(h - 1 - b)) b++;

    minL = Math.min(minL, l);
    minR = Math.min(minR, r);
    minT = Math.min(minT, t);
    minB = Math.min(minB, b);
  }

  let result: CropSpec = DEFAULT_CROP_SPEC;

  // Symmetric left/right pillarbox (e.g. 4:3, 1:1, 3:4, 9:16)
  if (Math.abs(minL - minR) <= w * 0.04) {
    const barX = Math.min(minL, minR);
    if (barX / w >= 0.04 && barX / w <= 0.36) {
      const trimFrac = Math.min(0.38, (barX + 0.5) / w);
      const visibleFrac = 1 - 2 * trimFrac;
      result = {
        ratio: (16 / 9) * visibleFrac,
        frameW: `${(100 / visibleFrac).toFixed(3)}%`,
        frameH: '100%',
        note: '已去左右黑邊',
      };
    }
  } else if (Math.abs(minT - minB) <= h * 0.04) {
    // Symmetric top/bottom letterbox (e.g. 21:9 cinema MV)
    const barY = Math.min(minT, minB);
    if (barY / h >= 0.05 && barY / h <= 0.22) {
      const trimFrac = Math.min(0.24, (barY + 0.5) / h);
      const visibleFrac = 1 - 2 * trimFrac;
      result = {
        ratio: (16 / 9) / visibleFrac,
        frameW: '100%',
        frameH: `${(100 / visibleFrac).toFixed(3)}%`,
        note: '已去上下黑邊',
      };
    }
  }

  if (cropDetectCache.size >= 60) {
    const firstKey = cropDetectCache.keys().next().value;
    if (firstKey !== undefined) cropDetectCache.delete(firstKey);
  }
  cropDetectCache.set(videoId, result);
  return result;
}

function clampNum(v: unknown, min: number, max: number, fallback: number): number {
  const n = typeof v === 'number' ? v : Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function loadAmbientConfig(): AmbientConfig {
  const defaultLite = isLowEndDevice();
  try {
    const raw = window.localStorage.getItem(AMBIENT_CONFIG_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<AmbientConfig>;
      return {
        enabled: typeof parsed.enabled === 'boolean' ? parsed.enabled : DEFAULT_AMBIENT_CONFIG.enabled,
        lite: typeof parsed.lite === 'boolean' ? parsed.lite : defaultLite,
        brightness: clampNum(parsed.brightness, 0.5, 1.8, DEFAULT_AMBIENT_CONFIG.brightness),
        saturation: clampNum(parsed.saturation, 0.8, 3.0, DEFAULT_AMBIENT_CONFIG.saturation),
        blur: clampNum(parsed.blur, 8, 48, DEFAULT_AMBIENT_CONFIG.blur),
        spread: clampNum(parsed.spread, 1.2, 2.4, DEFAULT_AMBIENT_CONFIG.spread),
        opacity: clampNum(parsed.opacity, 0.25, 1.0, DEFAULT_AMBIENT_CONFIG.opacity),
      };
    }
    if (window.localStorage.getItem(AMBIENT_STORAGE_KEY) === '0') {
      return { ...DEFAULT_AMBIENT_CONFIG, enabled: false, lite: defaultLite };
    }
  } catch {
    // ignore storage restrictions
  }
  return { ...DEFAULT_AMBIENT_CONFIG, lite: defaultLite };
}

function saveAmbientConfig(cfg: AmbientConfig): void {
  try {
    window.localStorage.setItem(AMBIENT_CONFIG_KEY, JSON.stringify(cfg));
    window.localStorage.setItem(AMBIENT_STORAGE_KEY, cfg.enabled ? '1' : '0');
  } catch {
    // ignore storage restrictions
  }
}

function buildAmbientFrameUrl(videoId: string, frameIndex: number): string {
  const file = AMBIENT_FRAMES[frameIndex] ?? AMBIENT_FRAMES[0];
  return `https://i.ytimg.com/vi/${videoId}/${file}`;
}

/** Strips verbose YouTube suffixes like "(Official Music Video)" or "| ..." so queue cards stay readable. */
function cleanSongTitle(raw: string): string {
  const trimmed = raw.trim();
  const cleaned = trimmed
    .replace(/\s*[([【「](?:official\s*)?(?:music\s*video|mv|m\/v|lyric\s*video|official\s*video|official\s*audio|audio|live[^)\]】」]*|hd|4k|高畫質|官方[^)\]】」]*)[)\]】」]/gi, '')
    .replace(/\s*[|｜].*$/, '')
    .trim();
  return cleaned || trimmed;
}

let sharedAudioCtx: AudioContext | null = null;

function getAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  if (sharedAudioCtx) return sharedAudioCtx;
  const Ctor =
    window.AudioContext ||
    (window as Window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctor) return null;
  try {
    sharedAudioCtx = new Ctor();
    return sharedAudioCtx;
  } catch {
    return null;
  }
}

/** Plays a crisp two-note chime (E5 -> A5) via Web Audio API when someone votes to skip. */
function playSkipChime(volumePercent: number): void {
  const ctx = getAudioContext();
  if (!ctx || volumePercent <= 0) return;
  try {
    if (ctx.state === 'suspended') {
      void ctx.resume().catch(() => {});
    }
    const now = ctx.currentTime;
    const peak = Math.min(0.28, Math.max(0.05, (volumePercent / 100) * 0.24));
    const notes: ReadonlyArray<readonly [number, number, number]> = [
      [659.25, 0, 0.22], // E5
      [880.0, 0.11, 0.3], // A5
    ];
    for (const [freq, offset, dur] of notes) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, now + offset);
      gain.gain.setValueAtTime(0.0001, now + offset);
      gain.gain.linearRampToValueAtTime(peak, now + offset + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + offset + dur);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + offset);
      osc.stop(now + offset + dur + 0.02);
    }
  } catch {
    // ignore audio restrictions
  }
}

/**
 * Dual-buffer GPU-composited image crossfade for infinite ambient glow.
 * Preloads the next frame offscreen before fading opacity so transitions
 * between songs and MV scenes never flash blank or show broken images.
 */
const AmbientCrossfade = memo(function AmbientCrossfade({
  src,
  className,
}: {
  src: string | null;
  className: string;
}) {
  const [slots, setSlots] = useState<[string | null, string | null]>(() => [src, null]);
  const [active, setActive] = useState<0 | 1>(0);
  const activeRef = useRef<0 | 1>(0);
  const loadedSrcRef = useRef<string | null>(src);

  useEffect(() => {
    if (!src) {
      loadedSrcRef.current = null;
      return;
    }
    if (src === loadedSrcRef.current) return;

    let cancelled = false;
    const img = new Image();
    img.decoding = 'async';
    img.onload = () => {
      if (cancelled || img.naturalWidth <= 0) return;
      loadedSrcRef.current = src;
      const nextSlot: 0 | 1 = activeRef.current === 0 ? 1 : 0;
      activeRef.current = nextSlot;
      setSlots((prev) => (nextSlot === 0 ? [src, prev[1]] : [prev[0], src]));
      setActive(nextSlot);
    };
    img.src = src;
    return () => {
      cancelled = true;
    };
  }, [src]);

  return (
    <div className={className} aria-hidden="true">
      {slots[0] && (
        <img
          src={slots[0]}
          alt=""
          decoding="async"
          className={`stage-ambient-img${active === 0 ? ' is-live' : ''}`}
        />
      )}
      {slots[1] && (
        <img
          src={slots[1]}
          alt=""
          decoding="async"
          className={`stage-ambient-img${active === 1 ? ' is-live' : ''}`}
        />
      )}
    </div>
  );
});

function formatClockTaipei(date: Date): string {
  return new Intl.DateTimeFormat('zh-TW', {
    timeZone: 'Asia/Taipei',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(date);
}

/**
 * Isolated 1-second QR countdown display so MusicPlayPage does not re-render every second.
 */
const QrScanCard = memo(function QrScanCard({
  value,
  expiresAt,
  rotateSec,
}: {
  value: string;
  expiresAt: number;
  rotateSec: number;
}) {
  const [remainingMs, setRemainingMs] = useState(() =>
    expiresAt > 0 ? Math.max(0, expiresAt - Date.now()) : 0
  );

  useEffect(() => {
    if (!expiresAt) {
      setRemainingMs(0);
      return;
    }
    const update = () => {
      setRemainingMs(Math.max(0, expiresAt - Date.now()));
    };
    let id: number | null = null;
    const start = () => {
      if (id !== null) return;
      update();
      id = window.setInterval(update, 1000);
    };
    const stop = () => {
      if (id !== null) {
        window.clearInterval(id);
        id = null;
      }
    };
    const onVis = () => {
      if (document.hidden) stop();
      else start();
    };
    if (!document.hidden) start();
    document.addEventListener('visibilitychange', onVis);
    return () => {
      stop();
      document.removeEventListener('visibilitychange', onVis);
    };
  }, [expiresAt]);

  const totalMs = Math.max(1_000, rotateSec * 1000);
  const progress = expiresAt > 0 ? Math.max(0, Math.min(1, remainingMs / totalMs)) : 1;
  const remainingSec = Math.ceil(remainingMs / 1000);
  const minutes = Math.floor(remainingSec / 60);
  const seconds = String(remainingSec % 60).padStart(2, '0');
  const isExpiring = expiresAt > 0 && progress > 0 && progress <= 0.18;

  return (
    <div
      className={`stage-scan is-qr${isExpiring ? ' is-expiring' : ''}`}
      style={{ '--qr-progress': progress.toFixed(4) } as CSSProperties}
    >
      <div className="stage-code">
        <QrCode value={value} size={156} label="掃碼點歌" bg="none" />
      </div>
      <div className="stage-scan-meta">
        <span className="stage-scan-label">{'掃碼點歌'}</span>
        {remainingSec > 0 && (
          <span className="stage-scan-time" aria-label={`剩餘 ${minutes} 分 ${seconds} 秒更新`}>
            {`${minutes}:${seconds}`}
          </span>
        )}
      </div>
    </div>
  );
});

/** Hides broken or blocked YouTube thumbnails cleanly so no native broken-image glyph leaks behind rank badges. */
const StageThumb = memo(function StageThumb({ src }: { src: string }) {
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  if (!src || failedSrc === src) return null;
  return (
    <img
      src={src}
      alt=""
      className="stage-card-img"
      loading="lazy"
      decoding="async"
      draggable={false}
      onError={() => setFailedSrc(src)}
    />
  );
});

const LYRICS_STORAGE_KEY = 'morrow:music:lyrics:v1';

interface LyricLine {
  time: number;
  text: string;
}

const lyricsClientCache = new Map<string, LyricLine[]>();

function findActiveLyricIndex(lines: LyricLine[], timeSec: number): number {
  let lo = 0;
  let hi = lines.length - 1;
  let ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (lines[mid]!.time <= timeSec) {
      ans = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return ans;
}

/**
 * Isolated 2-line cinema synced lyrics overlay with a continuous GPU-composited sliding reel.
 * Samples playerRef.current.getCurrentTime() at 100ms while playing, but only triggers a React
 * render when the active lyric index or idle state actually changes.
 */
const CinemaLyrics = memo(function CinemaLyrics({
  videoId,
  title,
  enabled,
  isPlaying,
  readyForVideo,
  durationSec,
  playerRef,
}: {
  videoId: string | null;
  title: string;
  enabled: boolean;
  isPlaying: boolean;
  readyForVideo: boolean;
  durationSec?: number | undefined;
  playerRef: RefObject<YTPlayer | null>;
}) {
  const [lines, setLines] = useState<LyricLine[]>([]);
  const [cursor, setCursor] = useState<{ idx: number; idle: boolean }>({ idx: -1, idle: true });

  useEffect(() => {
    setCursor({ idx: -1, idle: true });
    if (!enabled || !videoId) {
      setLines([]);
      return;
    }
    if (!readyForVideo) {
      setLines([]);
      return;
    }
    const durBucket =
      typeof durationSec === 'number' && Number.isFinite(durationSec) && durationSec > 10
        ? Math.round(durationSec / 5) * 5
        : 0;
    const cacheKey = `${videoId}:${title}:${durBucket}`;
    const cached = lyricsClientCache.get(cacheKey);
    if (cached) {
      setLines(cached);
      return;
    }
    let alive = true;
    setLines([]);
    const params = new URLSearchParams({ videoId, title });
    if (typeof durationSec === 'number' && Number.isFinite(durationSec) && durationSec > 10) {
      params.set('duration', String(Math.round(durationSec)));
    }
    api<{ success: true; data: { lines: LyricLine[]; source: 'lrclib' | 'youtube' | null } }>(
      `/api/music/lyrics?${params.toString()}`,
      { auth: false }
    )
      .then((res) => {
        if (!alive) return;
        const fetched = Array.isArray(res.data?.lines) ? res.data.lines : [];
        if (lyricsClientCache.size > 60) {
          const oldest = lyricsClientCache.keys().next().value;
          if (oldest !== undefined) lyricsClientCache.delete(oldest);
        }
        lyricsClientCache.set(cacheKey, fetched);
        setLines(fetched);
      })
      .catch(() => {
        if (alive) setLines([]);
      });
    return () => {
      alive = false;
    };
  }, [enabled, videoId, title, readyForVideo, durationSec]);

  useEffect(() => {
    if (!enabled || lines.length === 0) return;
    const sample = () => {
      const t = playerRef.current?.getCurrentTime?.();
      if (typeof t !== 'number' || !Number.isFinite(t)) return;
      const syncedTime = t + 0.18;
      const idx = findActiveLyricIndex(lines, syncedTime);
      let idle = false;
      if (idx === -1) {
        const first = lines[0];
        idle = !first || first.time - syncedTime > 3.5;
      } else {
        const cur = lines[idx]!;
        const nxt = lines[idx + 1] ?? null;
        const sinceCur = syncedTime - cur.time;
        const untilNext = nxt ? nxt.time - syncedTime : Infinity;
        idle = (nxt === null && sinceCur > 10) || (nxt !== null && sinceCur > 11 && untilNext > 3.5);
      }
      setCursor((prev) => (prev.idx === idx && prev.idle === idle ? prev : { idx, idle }));
    };
    sample();
    if (!isPlaying) return;
    let id: number | null = null;
    const start = () => {
      if (id !== null) return;
      sample();
      id = window.setInterval(sample, 100);
    };
    const stop = () => {
      if (id !== null) {
        window.clearInterval(id);
        id = null;
      }
    };
    const onVis = () => {
      if (document.hidden) stop();
      else start();
    };
    if (!document.hidden) start();
    document.addEventListener('visibilitychange', onVis);
    return () => {
      stop();
      document.removeEventListener('visibilitychange', onVis);
    };
  }, [enabled, isPlaying, lines, playerRef]);

  if (!enabled || lines.length === 0) return null;

  const { idx, idle } = cursor;
  const startIdx = Math.max(0, idx - 1);
  const endIdx = Math.min(lines.length - 1, idx + 2);
  const windowIndices: number[] = [];
  for (let i = startIdx; i <= endIdx; i++) {
    windowIndices.push(i);
  }

  return (
    <div className={`stage-lyrics${idle ? ' is-idle' : ''}`} aria-live="off">
      <div className="stage-lyrics-stage">
        {windowIndices.map((i) => {
          const line = lines[i]!;
          const rel = i - idx;
          const slot =
            rel < 0 ? 'is-prev' : rel === 0 ? 'is-now' : rel === 1 ? 'is-next' : 'is-after';
          return (
            <p key={i} className={`stage-lyric-line ${slot}`}>
              {line.text}
            </p>
          );
        })}
      </div>
    </div>
  );
});

export default function MusicPlayPage() {
  const app = useApp();
  const [initialLoading, setInitialLoading] = useState(true);
  const [queue, setQueue] = useState<MusicQueueItem[]>([]);
  const [settings, setSettings] = useState<MusicSettings>({
    skipThreshold: 3,
    voteTimeoutSec: 60,
    volume: 100,
    version: 0,
  });
  const [localVolume, setLocalVolume] = useState<number>(100);
  const [canControl, setCanControl] = useState(false);
  const [isAdmin, setIsAdmin] = useState(false);

  const [tab, setTab] = useState<'next' | 'played'>('next');
  const [played, setPlayed] = useState<MusicHistoryItem[] | null>(null);
  const [playedError, setPlayedError] = useState('');
  const [pickedId, setPickedId] = useState<number | null>(null);
  const [dragId, setDragId] = useState<number | null>(null);
  const [dropTarget, setDropTarget] = useState<{ id: number; place: 'before' | 'after' } | null>(null);
  const [unlockOpen, setUnlockOpen] = useState(false);
  const [passkey, setPasskey] = useState('');
  const [unlocking, setUnlocking] = useState(false);
  const [unlockError, setUnlockError] = useState('');

  const [ytReady, setYtReady] = useState(false);
  const [isPlaying, setIsPlaying] = useState(false);
  const [trackMeta, setTrackMeta] = useState<{ videoId: string; durationSec?: number } | null>(null);
  const [autoplayBlocked, setAutoplayBlocked] = useState(false);
  const [muted, setMuted] = useState(false);
  const [theater, setTheater] = useState(false);
  const [lyricsEnabled, setLyricsEnabled] = useState(true);
  const [ambientConfig, setAmbientConfig] = useState<AmbientConfig>(DEFAULT_AMBIENT_CONFIG);
  const [ambientSheetOpen, setAmbientSheetOpen] = useState(false);
  const [cropMode, setCropMode] = useState<VideoCropMode>('auto');
  const [autoCropSpec, setAutoCropSpec] = useState<CropSpec>(DEFAULT_CROP_SPEC);
  const [ambientFrame, setAmbientFrame] = useState(0);
  const [ambientLive, setAmbientLive] = useState(false);
  const ambient = ambientConfig.enabled;
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [clockText, setClockText] = useState('');
  const [busy, setBusy] = useState(false);
  const [offline, setOffline] = useState(false);
  const [siteOrigin, setSiteOrigin] = useState('https://morrow.allenwesu.workers.dev');
  const [qrToken, setQrToken] = useState<string>('');
  const [qrExpiresAt, setQrExpiresAt] = useState<number>(0);
  const [qrRotateSec, setQrRotateSec] = useState<number>(180);
  const [qrAuthRequired, setQrAuthRequired] = useState(false);

  const [notice, setNotice] = useState<{ text: string; kind: 'default' | 'skip' } | null>(null);
  const noticeTimerRef = useRef<number | null>(null);
  const showNotice = useCallback((msg: string, kind: 'default' | 'skip' = 'default', durationMs = 3200) => {
    setNotice({ text: msg, kind });
    if (noticeTimerRef.current !== null) window.clearTimeout(noticeTimerRef.current);
    noticeTimerRef.current = window.setTimeout(() => setNotice(null), durationMs);
  }, []);

  const mountedRef = useRef(true);
  const playerRef = useRef<YTPlayer | null>(null);
  const stageElRef = useRef<HTMLDivElement | null>(null);
  const filmElRef = useRef<HTMLElement | null>(null);
  const screenElRef = useRef<HTMLDivElement | null>(null);
  const ambientElRef = useRef<HTMLDivElement | null>(null);
  const ambientPlayerRef = useRef<YTPlayer | null>(null);
  const ambientVideoRef = useRef<string | null>(null);
  const currentVideoRef = useRef<string | null>(null);
  const currentItemIdRef = useRef<number | null>(null);
  const currentQueueItemRef = useRef<{ id: number; videoId: string } | null>(null);
  const lastVoteRef = useRef<{ id: number; votes: number } | null>(null);
  const mutedRef = useRef(false);
  const versionRef = useRef(0);
  const finishingRef = useRef(false);
  const pendingFinishRef = useRef<{
    videoId: string;
    reason: 'ended' | 'error';
    lastAttemptAt: number;
  } | null>(null);
  const localAdvanceIdRef = useRef<number | null>(null);
  const advanceSongRef = useRef<
    (reason?: 'ended' | 'error', endedVideoId?: string | null) => Promise<void>
  >(async () => {});
  const canControlRef = useRef(false);
  const busyRef = useRef(false);
  const volumeRef = useRef(100);
  const lastServerVolRef = useRef<number | null>(null);
  const volSaveTimerRef = useRef<number | null>(null);
  const autoplayTimerRef = useRef<number | null>(null);
  const errorSkipTimerRef = useRef<number | null>(null);
  const durationProbeTimerRef = useRef<number | null>(null);
  const siteOriginRef = useRef('https://morrow.allenwesu.workers.dev');
  const qrInFlightRef = useRef(false);
  const qrFailCountRef = useRef(0);
  const qrRefreshTimerRef = useRef<number | null>(null);
  const qrExpiresAtRef = useRef(0);
  const qrAuthRequiredRef = useRef(false);
  const qrTokenRef = useRef('');
  const stageGuestRef = useRef<{ guestToken: string; expiresAt: number } | null>(null);
  const stateInFlightRef = useRef(false);
  const pendingStateForceRef = useRef(false);
  const dragIdRef = useRef<number | null>(null);

  useEffect(() => {
    dragIdRef.current = dragId;
  }, [dragId]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    canControlRef.current = canControl;
  }, [canControl]);

  useEffect(() => {
    busyRef.current = busy;
  }, [busy]);

  useEffect(() => {
    mutedRef.current = muted;
  }, [muted]);

  useEffect(() => {
    volumeRef.current = localVolume;
  }, [localVolume]);

  useEffect(() => {
    qrExpiresAtRef.current = qrExpiresAt;
  }, [qrExpiresAt]);

  useEffect(() => {
    qrAuthRequiredRef.current = qrAuthRequired;
  }, [qrAuthRequired]);

  useEffect(() => {
    qrTokenRef.current = qrToken;
  }, [qrToken]);

  useEffect(() => {
    if (typeof window !== 'undefined' && window.location.origin) {
      setSiteOrigin(window.location.origin);
      siteOriginRef.current = window.location.origin;
    }
  }, []);

  // Live classroom clock
  useEffect(() => {
    const tick = () => setClockText(formatClockTaipei(new Date()));
    tick();
    const id = window.setInterval(tick, 15_000);
    return () => {
      window.clearInterval(id);
    };
  }, []);

  // Track Fullscreen API state
  useEffect(() => {
    const syncFs = () => setIsFullscreen(Boolean(document.fullscreenElement));
    syncFs();
    document.addEventListener('fullscreenchange', syncFs);
    return () => document.removeEventListener('fullscreenchange', syncFs);
  }, []);

  const clearQrTimer = useCallback(() => {
    if (qrRefreshTimerRef.current !== null) {
      window.clearTimeout(qrRefreshTimerRef.current);
      qrRefreshTimerRef.current = null;
    }
  }, []);

  const fetchQrToken = useCallback(async () => {
    if (!mountedRef.current || !canControlRef.current) return;
    if (qrInFlightRef.current) return;
    if (typeof document !== 'undefined' && document.hidden) return;
    clearQrTimer();
    qrInFlightRef.current = true;
    try {
      const res = await api<{
        success: true;
        data: { token: string; expiresAt: number; expiresInMs?: number; rotateSec: number };
      }>('/api/music/qr', { auth: false });
      if (!mountedRef.current || !canControlRef.current) return;
      qrFailCountRef.current = 0;
      qrAuthRequiredRef.current = false;
      setQrAuthRequired(false);
      setQrToken(res.data.token);
      // F50: Anchor QR rotation and countdown to relative server expiresInMs so
      // classroom PC clock skew cannot trigger 1-second 429 loops or stale QR codes.
      const ttlMs =
        typeof res.data.expiresInMs === 'number' && Number.isFinite(res.data.expiresInMs)
          ? Math.max(1_000, res.data.expiresInMs)
          : Math.max(1_000, res.data.expiresAt - Date.now());
      const localExpiresAt = Date.now() + ttlMs;
      setQrExpiresAt(localExpiresAt);
      if (res.data.rotateSec > 0) setQrRotateSec(res.data.rotateSec);
      qrExpiresAtRef.current = localExpiresAt;
      if (typeof document === 'undefined' || !document.hidden) {
        const delayMs = ttlMs + 250;
        qrRefreshTimerRef.current = window.setTimeout(() => {
          void fetchQrToken();
        }, delayMs);
      }
    } catch (err) {
      if (!mountedRef.current) return;
      if (err instanceof ApiError && (err.status === 401 || err.status === 403)) {
        // Unauthenticated display: stop retrying until user unlocks with Desk Key or logs in.
        qrFailCountRef.current = 0;
        qrAuthRequiredRef.current = true;
        setQrAuthRequired(true);
        setQrToken('');
        setQrExpiresAt(0);
        qrExpiresAtRef.current = 0;
        return;
      }
      // Transient error: exponential backoff instead of 1/sec retry storm.
      qrFailCountRef.current += 1;
      const delayMs = Math.min(
        QR_BACKOFF_MAX_MS,
        QR_BACKOFF_BASE_MS * 2 ** (qrFailCountRef.current - 1)
      );
      if (mountedRef.current && canControlRef.current && (typeof document === 'undefined' || !document.hidden)) {
        qrRefreshTimerRef.current = window.setTimeout(() => {
          void fetchQrToken();
        }, delayMs);
      }
    } finally {
      qrInFlightRef.current = false;
    }
  }, [clearQrTimer]);

  // Fetch rotating QR code only when display has control; pause while hidden & resume on visible / online.
  useEffect(() => {
    if (canControl) {
      qrAuthRequiredRef.current = false;
      qrFailCountRef.current = 0;
      setQrAuthRequired(false);
      void fetchQrToken();
    } else if (!initialLoading) {
      clearQrTimer();
      qrAuthRequiredRef.current = true;
      setQrAuthRequired(true);
      setQrToken('');
      setQrExpiresAt(0);
      qrExpiresAtRef.current = 0;
    }

    const onOnline = () => {
      if (!canControlRef.current || qrAuthRequiredRef.current) return;
      qrFailCountRef.current = 0;
      void fetchQrToken();
    };
    const onVis = () => {
      if (document.hidden) {
        clearQrTimer();
        return;
      }
      if (!canControlRef.current || qrAuthRequiredRef.current) return;
      const remMs = qrExpiresAtRef.current - Date.now();
      if (remMs <= 1_000) {
        void fetchQrToken();
      } else {
        clearQrTimer();
        qrRefreshTimerRef.current = window.setTimeout(() => {
          void fetchQrToken();
        }, remMs + 250);
      }
    };
    window.addEventListener('online', onOnline);
    document.addEventListener('visibilitychange', onVis);
    return () => {
      clearQrTimer();
      window.removeEventListener('online', onOnline);
      document.removeEventListener('visibilitychange', onVis);
    };
  }, [canControl, initialLoading, fetchQrToken, clearQrTimer]);

  const fetchState = useCallback(async (force = false) => {
    if (stateInFlightRef.current) {
      if (force) pendingStateForceRef.current = true;
      return;
    }
    stateInFlightRef.current = true;
    try {
      const qs = !force && versionRef.current > 0 ? `?since=${versionRef.current}` : '';
      const res = await api<StateResp>(`/api/music/state${qs}`, { auth: false });
      if (!mountedRef.current) return;
      setOffline(false);
      versionRef.current = res.data.version;
      setSettings(res.data.settings);
      const nextCanControl = Boolean(res.data.canControl);
      canControlRef.current = nextCanControl;
      setCanControl(nextCanControl);
      setIsAdmin(Boolean(res.data.isAdmin));
      if (!res.unchanged && res.data.queue && (force || dragIdRef.current === null)) {
        setQueue(res.data.queue);
      }
      // Only overwrite local volume when the server's volume setting actually changed
      if (lastServerVolRef.current !== res.data.settings.volume) {
        lastServerVolRef.current = res.data.settings.volume;
        setLocalVolume(res.data.settings.volume);
        if (playerRef.current) {
          try {
            playerRef.current.setVolume(res.data.settings.volume);
          } catch {
            // ignore until ready
          }
        }
      }

      // F13: Replay any /api/music/finish that failed during a transient network drop
      // as soon as state polling or reconnect succeeds and the same song is still stuck at head.
      const pending = pendingFinishRef.current;
      if (pending) {
        const headVideoId =
          !res.unchanged && res.data.queue
            ? (res.data.queue[0]?.videoId ?? null)
            : (currentQueueItemRef.current?.videoId ?? null);
        if (!res.unchanged && res.data.queue && headVideoId !== pending.videoId) {
          pendingFinishRef.current = null;
        } else if (
          nextCanControl &&
          !finishingRef.current &&
          Date.now() - pending.lastAttemptAt >= 3_500
        ) {
          void advanceSongRef.current(pending.reason, pending.videoId);
        }
      }
    } catch {
      if (mountedRef.current && typeof navigator !== 'undefined' && !navigator.onLine) {
        setOffline(true);
      }
    } finally {
      stateInFlightRef.current = false;
      if (mountedRef.current) setInitialLoading(false);
      if (mountedRef.current && pendingStateForceRef.current) {
        pendingStateForceRef.current = false;
        void fetchState(true);
      }
    }
  }, []);

  // Re-fetch control state if session finishes signing in after mount.
  useEffect(() => {
    if (app.sessionReady && app.user) {
      void fetchState(true);
    }
  }, [app.sessionReady, app.user, fetchState]);

  const advanceSong = useCallback(
    async (reason: 'ended' | 'error' = 'ended', endedVideoId?: string | null) => {
      if (finishingRef.current) return;
      const targetVideoId = endedVideoId ?? currentQueueItemRef.current?.videoId ?? null;
      if (!targetVideoId || !canControlRef.current) return;

      finishingRef.current = true;
      pendingFinishRef.current = { videoId: targetVideoId, reason, lastAttemptAt: Date.now() };
      const activeId = currentQueueItemRef.current?.id ?? null;
      if (activeId !== null) localAdvanceIdRef.current = activeId;
      try {
        await api('/api/music/finish', {
          method: 'POST',
          auth: false,
          body: { videoId: targetVideoId, reason },
        });
        pendingFinishRef.current = null;
        await fetchState(true);
      } catch (err) {
        if (localAdvanceIdRef.current === activeId) {
          localAdvanceIdRef.current = null;
        }
        if (!mountedRef.current) return;
        if (err instanceof ApiError && (err.status === 401 || err.status === 403)) {
          pendingFinishRef.current = null;
          canControlRef.current = false;
          setCanControl(false);
          qrAuthRequiredRef.current = true;
          setQrAuthRequired(true);
          showNotice('請輸入班級金鑰或管理員登入，才能自動播下一首');
        } else if (err instanceof ApiError && err.status === 400) {
          pendingFinishRef.current = null;
          showNotice(err.message || '無法自動切換至下一首');
        } else if (err instanceof ApiError) {
          showNotice(err.message || '無法自動切換至下一首');
        }
        // Always refresh queue state in case another display already advanced it
        await fetchState(true);
      } finally {
        finishingRef.current = false;
      }
    },
    [fetchState, showNotice]
  );

  useEffect(() => {
    advanceSongRef.current = advanceSong;
  }, [advanceSong]);

  // Lazy-load YouTube IFrame API only on /music/play/ and clean up handler on unmount
  useEffect(() => {
    if (window.YT?.Player) {
      setYtReady(true);
      return;
    }
    let active = true;
    const prev = window.onYouTubeIframeAPIReady;
    const onReady = () => {
      if (prev) prev();
      if (active) setYtReady(true);
    };
    window.onYouTubeIframeAPIReady = onReady;
    const existing = document.querySelector('script[src="https://www.youtube.com/iframe_api"]');
    if (!existing) {
      const script = document.createElement('script');
      script.src = 'https://www.youtube.com/iframe_api';
      script.async = true;
      document.head.appendChild(script);
    }
    return () => {
      active = false;
      if (window.onYouTubeIframeAPIReady === onReady) {
        window.onYouTubeIframeAPIReady = prev;
      }
    };
  }, []);

  // Visibility-aware 4s state polling + instant recovery on visibilitychange / reconnect
  useEffect(() => {
    void fetchState(true);
    const id = window.setInterval(() => {
      if (!document.hidden) {
        void fetchState(false);
      }
    }, 4000);
    const onVis = () => {
      if (!document.hidden) {
        void fetchState(false);
      }
    };
    const onOnline = () => {
      setOffline(false);
      if (pendingFinishRef.current) {
        pendingFinishRef.current.lastAttemptAt = 0;
      }
      void fetchState(true);
    };
    const onOffline = () => setOffline(true);
    document.addEventListener('visibilitychange', onVis);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    if (typeof navigator !== 'undefined' && !navigator.onLine) setOffline(true);
    return () => {
      window.clearInterval(id);
      document.removeEventListener('visibilitychange', onVis);
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, [fetchState]);

  const current = queue[0] ?? null;
  const waiting = queue.slice(1);
  const currentVideoId = current?.videoId ?? null;
  const currentItemId = current?.id ?? null;
  const currentVotes = current?.votes ?? 0;

  // Unlock Web Audio context on first user gesture so skip-vote chimes can play cleanly
  useEffect(() => {
    const unlock = () => {
      const ctx = getAudioContext();
      if (ctx && ctx.state === 'suspended') {
        void ctx.resume().catch(() => {});
      }
    };
    window.addEventListener('pointerdown', unlock, { once: true, passive: true });
    window.addEventListener('keydown', unlock, { once: true, passive: true });
    return () => {
      window.removeEventListener('pointerdown', unlock);
      window.removeEventListener('keydown', unlock);
    };
  }, []);

  // Pop a visible alert + play a chime whenever someone votes to skip the current song (F41)
  useEffect(() => {
    const prev = lastVoteRef.current;
    if (currentItemId === null) {
      if (prev) {
        if (localAdvanceIdRef.current === prev.id) {
          localAdvanceIdRef.current = null;
        } else if (prev.votes > 0) {
          showNotice('已達切歌門檻，已跳過這首歌', 'skip', 3_600);
          if (!mutedRef.current) {
            playSkipChime(volumeRef.current);
          }
        }
      }
      lastVoteRef.current = null;
      return;
    }
    if (prev && prev.id === currentItemId && currentVotes > prev.votes) {
      const remaining = Math.max(0, settings.skipThreshold - currentVotes);
      const msg =
        remaining > 0
          ? `有人提出切歌！目前 ${currentVotes}/${settings.skipThreshold} 票（再 ${remaining} 票就切歌）`
          : `有人提出切歌！已達 ${currentVotes}/${settings.skipThreshold} 票`;
      showNotice(msg, 'skip', 4_500);
      if (!mutedRef.current) {
        playSkipChime(volumeRef.current);
      }
    } else if (prev && prev.id !== currentItemId) {
      if (localAdvanceIdRef.current === prev.id) {
        localAdvanceIdRef.current = null;
      } else if (prev.votes > 0) {
        showNotice('已達切歌門檻，切換下一首', 'skip', 3_600);
        if (!mutedRef.current) {
          playSkipChime(volumeRef.current);
        }
      }
    }
    lastVoteRef.current = { id: currentItemId, votes: currentVotes };
  }, [currentItemId, currentVotes, settings.skipThreshold, showNotice]);

  useEffect(() => {
    currentQueueItemRef.current =
      currentItemId !== null && currentVideoId
        ? { id: currentItemId, videoId: currentVideoId }
        : null;
  }, [currentItemId, currentVideoId]);

  const syncAmbientToMain = useCallback((forceSeek = false) => {
    const main = playerRef.current;
    const amb = ambientPlayerRef.current;
    if (!main || !amb) return;
    try {
      amb.mute();
      const mainState = main.getPlayerState?.();
      const ambState = amb.getPlayerState?.();
      const mainTime = main.getCurrentTime?.();
      const ambTime = amb.getCurrentTime?.();
      const mainRate = main.getPlaybackRate?.();
      if (mainRate && amb.getPlaybackRate?.() !== mainRate) {
        amb.setPlaybackRate?.(mainRate);
      }
      const hasTimes =
        typeof mainTime === 'number' &&
        Number.isFinite(mainTime) &&
        typeof ambTime === 'number' &&
        Number.isFinite(ambTime);
      const drift = hasTimes ? Math.abs(mainTime - ambTime) : 0;

      if (mainState === 1) {
        if (hasTimes && (forceSeek || drift > 0.35)) {
          amb.seekTo?.(mainTime, true);
        }
        if (ambState !== 1) amb.playVideo();
      } else if (mainState === 2) {
        if (hasTimes && (forceSeek || drift > 0.25)) {
          amb.seekTo?.(mainTime, true);
        }
        if (ambState === 1) amb.pauseVideo();
      } else if (mainState === 3 || mainState === 0) {
        if (ambState === 1) amb.pauseVideo();
      }
    } catch {
      // ignore transient YouTube IFrame API errors
    }
  }, []);

  useEffect(() => {
    if (autoplayTimerRef.current !== null) {
      window.clearTimeout(autoplayTimerRef.current);
      autoplayTimerRef.current = null;
    }
    if (errorSkipTimerRef.current !== null) {
      window.clearTimeout(errorSkipTimerRef.current);
      errorSkipTimerRef.current = null;
    }
    if (durationProbeTimerRef.current !== null) {
      window.clearTimeout(durationProbeTimerRef.current);
      durationProbeTimerRef.current = null;
    }
    if (pendingFinishRef.current && pendingFinishRef.current.videoId !== currentVideoId) {
      pendingFinishRef.current = null;
    }
    setAutoplayBlocked(false);

    if (!currentVideoId || currentItemId === null) {
      if (playerRef.current) {
        try {
          playerRef.current.destroy();
        } catch {
          // ignore
        }
        playerRef.current = null;
      }
      if (stageElRef.current) {
        stageElRef.current.replaceChildren();
      }
      currentVideoRef.current = null;
      currentItemIdRef.current = null;
      setIsPlaying(false);
      setTrackMeta(null);
      return;
    }

    if (!ytReady || !stageElRef.current) return;
    if (
      currentItemIdRef.current === currentItemId &&
      currentVideoRef.current === currentVideoId &&
      playerRef.current
    ) {
      return;
    }

    currentItemIdRef.current = currentItemId;
    currentVideoRef.current = currentVideoId;
    setTrackMeta(null);
    const armAutoplayCheck = () => {
      if (autoplayTimerRef.current !== null) window.clearTimeout(autoplayTimerRef.current);
      autoplayTimerRef.current = window.setTimeout(() => {
        setAutoplayBlocked(true);
      }, 2200);
    };

    if (playerRef.current) {
      try {
        playerRef.current.loadVideoById(currentVideoId);
        disableYouTubeCaptions(playerRef.current);
        armAutoplayCheck();
        return;
      } catch {
        try {
          playerRef.current.destroy();
        } catch {
          // ignore
        }
        playerRef.current = null;
      }
    }

    if (!window.YT?.Player) return;
    armAutoplayCheck();
    const mount = document.createElement('div');
    stageElRef.current.replaceChildren(mount);
    playerRef.current = new window.YT.Player(mount, {
      videoId: currentVideoId,
      playerVars: {
        autoplay: 1,
        enablejsapi: 1,
        origin: siteOriginRef.current,
        rel: 0,
        modestbranding: 1,
        playsinline: 1,
        cc_load_policy: 0,
        iv_load_policy: 3,
      },
      events: {
        onReady: (e) => {
          e.target.setVolume(volumeRef.current);
          if (mutedRef.current) e.target.mute();
          disableYouTubeCaptions(e.target);
        },
        onStateChange: (e) => {
          if (e.data === 1 || e.data === 3) {
            if (autoplayTimerRef.current !== null) {
              window.clearTimeout(autoplayTimerRef.current);
              autoplayTimerRef.current = null;
            }
            if (errorSkipTimerRef.current !== null) {
              window.clearTimeout(errorSkipTimerRef.current);
              errorSkipTimerRef.current = null;
            }
            setAutoplayBlocked(false);
            if (e.data === 1) {
              setIsPlaying(true);
              disableYouTubeCaptions(playerRef.current);
              // F40: Read duration only once the new video enters PLAYING so LRCLIB
              // never receives the previous track's duration.
              const playingVid = currentVideoRef.current;
              if (playingVid) {
                const dur = playerRef.current?.getDuration?.();
                if (typeof dur === 'number' && Number.isFinite(dur) && dur > 10) {
                  const rounded = Math.round(dur);
                  setTrackMeta((prev) =>
                    prev && prev.videoId === playingVid && prev.durationSec === rounded
                      ? prev
                      : { videoId: playingVid, durationSec: rounded }
                  );
                } else {
                  if (durationProbeTimerRef.current !== null) {
                    window.clearTimeout(durationProbeTimerRef.current);
                  }
                  durationProbeTimerRef.current = window.setTimeout(() => {
                    durationProbeTimerRef.current = null;
                    if (!mountedRef.current || currentVideoRef.current !== playingVid) return;
                    const probed = playerRef.current?.getDuration?.();
                    const durationSec =
                      typeof probed === 'number' && Number.isFinite(probed) && probed > 10
                        ? Math.round(probed)
                        : undefined;
                    setTrackMeta((prev) =>
                      prev && prev.videoId === playingVid && prev.durationSec === durationSec
                        ? prev
                        : { videoId: playingVid, ...(durationSec !== undefined ? { durationSec } : {}) }
                    );
                  }, 350);
                }
              }
            }
          } else if (e.data === 2 || e.data === -1) {
            setIsPlaying(false);
          } else if (e.data === 0) {
            if (autoplayTimerRef.current !== null) {
              window.clearTimeout(autoplayTimerRef.current);
              autoplayTimerRef.current = null;
            }
            setAutoplayBlocked(false);
            setIsPlaying(false);
            const active = currentQueueItemRef.current;
            void advanceSong('ended', active?.videoId ?? null);
          }
          syncAmbientToMain(e.data === 1 || e.data === 2);
        },
        onError: (e?: { data?: number }) => {
          if (autoplayTimerRef.current !== null) {
            window.clearTimeout(autoplayTimerRef.current);
            autoplayTimerRef.current = null;
          }
          setAutoplayBlocked(false);
          setIsPlaying(false);
          const active = currentQueueItemRef.current;
          const code = e?.data;
          const controllable = canControlRef.current;
          const reason = controllable
            ? code === 101 || code === 150
              ? '此影片禁止嵌入，自動換下一首'
              : code === 100
                ? '影片已移除或設為私人，自動換下一首'
                : '這首無法播放，自動換下一首'
            : code === 101 || code === 150
              ? '此影片禁止嵌入，請解鎖控制或投票切歌'
              : code === 100
                ? '影片已移除或設為私人，請解鎖控制或投票切歌'
                : '這首無法播放，請解鎖控制或投票切歌';
          showNotice(reason);
          if (errorSkipTimerRef.current !== null) {
            window.clearTimeout(errorSkipTimerRef.current);
            errorSkipTimerRef.current = null;
          }
          if (controllable) {
            errorSkipTimerRef.current = window.setTimeout(() => {
              errorSkipTimerRef.current = null;
              void advanceSong('error', active?.videoId ?? null);
            }, 1500);
          }
        },
      },
    });
  }, [ytReady, currentVideoId, currentItemId, advanceSong, showNotice, syncAmbientToMain]);

  useEffect(() => {
    return () => {
      if (volSaveTimerRef.current !== null) window.clearTimeout(volSaveTimerRef.current);
      if (noticeTimerRef.current !== null) window.clearTimeout(noticeTimerRef.current);
      if (autoplayTimerRef.current !== null) window.clearTimeout(autoplayTimerRef.current);
      if (errorSkipTimerRef.current !== null) window.clearTimeout(errorSkipTimerRef.current);
      if (durationProbeTimerRef.current !== null) window.clearTimeout(durationProbeTimerRef.current);
      if (ambientPlayerRef.current) {
        try {
          ambientPlayerRef.current.destroy();
        } catch {
          // ignore
        }
        ambientPlayerRef.current = null;
        ambientVideoRef.current = null;
      }
      if (playerRef.current) {
        try {
          playerRef.current.destroy();
        } catch {
          // ignore
        }
        playerRef.current = null;
      }
    };
  }, []);

  const togglePlayPause = useCallback(() => {
    const p = playerRef.current;
    if (!p || !currentVideoId) return;
    try {
      if (isPlaying) p.pauseVideo();
      else p.playVideo();
    } catch {
      // ignore
    }
  }, [isPlaying, currentVideoId]);

  const toggleMute = useCallback(() => {
    const p = playerRef.current;
    setMuted((prev) => {
      const next = !prev;
      if (p) {
        try {
          if (next) p.mute();
          else p.unMute();
        } catch {
          // ignore
        }
      }
      return next;
    });
  }, []);

  const updateAmbient = useCallback((patch: Partial<AmbientConfig>) => {
    setAmbientConfig((prev) => {
      const next = { ...prev, ...patch };
      saveAmbientConfig(next);
      return next;
    });
  }, []);

  const toggleAmbient = useCallback(() => {
    setAmbientConfig((prev) => {
      const next = { ...prev, enabled: !prev.enabled };
      saveAmbientConfig(next);
      return next;
    });
  }, []);

  useEffect(() => {
    setAmbientConfig(loadAmbientConfig());
  }, []);

  useEffect(() => {
    setAmbientFrame(0);
    // Skip thumbnail scene cycling while live ambient video is actively painting
    if (!ambient || !currentVideoId || !isPlaying || ambientLive) return;
    let fallbackStep = 0;
    const syncScene = () => {
      if (document.hidden) return;
      const player = playerRef.current;
      try {
        const dur = player?.getDuration?.() ?? 0;
        const pos = player?.getCurrentTime?.() ?? 0;
        if (dur > 10 && Number.isFinite(pos) && pos >= 0) {
          const ratio = pos / dur;
          const next = ratio < 0.22 ? 0 : ratio < 0.48 ? 1 : ratio < 0.74 ? 2 : 3;
          setAmbientFrame((prev) => (prev === next ? prev : next));
          return;
        }
      } catch {
        // ignore transient player read errors
      }
      fallbackStep += 1;
      if (fallbackStep % 6 === 0) {
        setAmbientFrame((prev) => (prev + 1) % AMBIENT_FRAMES.length);
      }
    };
    const id = window.setInterval(syncScene, 4_000);
    return () => window.clearInterval(id);
  }, [ambient, currentVideoId, isPlaying, ambientLive]);

  // Auto-detect baked-in black bars (4:3, 3:4, 1:1, 21:9) from YouTube stream frames on each song
  useEffect(() => {
    setCropMode('auto');
    setAutoCropSpec(DEFAULT_CROP_SPEC);
    if (!currentVideoId) return;
    let cancelled = false;
    void detectVideoCrop(currentVideoId).then((spec) => {
      if (!cancelled) setAutoCropSpec(spec);
    });
    return () => {
      cancelled = true;
    };
  }, [currentVideoId]);

  const activeCropSpec: CropSpec =
    cropMode === 'auto'
      ? autoCropSpec
      : (VIDEO_CROP_MODES.find((m) => m.id === cropMode)?.spec ?? DEFAULT_CROP_SPEC);

  // Keep the 320x180 ambient video scaled cleanly beyond all four edges (and filling pillarbox/letterbox areas)
  useEffect(() => {
    const el = screenElRef.current;
    if (!el || !currentVideoId) return;
    const spec = activeCropSpec;
    el.style.setProperty('--stage-ratio', String(spec.ratio));
    el.style.setProperty('--frame-w', spec.frameW);
    el.style.setProperty('--frame-h', spec.frameH);

    if (!ambient) return;
    let rafId = 0;
    const updateScale = () => {
      rafId = 0;
      const rect = el.getBoundingClientRect();
      const filmRect = filmElRef.current?.getBoundingClientRect();
      if (rect.width <= 0) return;
      const baseScale = Math.max(1.2, (rect.width / 320) * ambientConfig.spread);
      let fillScale = baseScale;
      if (filmRect && spec.ratio < 16 / 9 - 0.01) {
        // Expand the colored center of the 320x180 ambient iframe so its own black bars push completely off-screen
        const visibleW = 320 * (spec.ratio / (16 / 9));
        fillScale = (filmRect.width / visibleW) * 1.18;
      } else if (filmRect && spec.ratio > 16 / 9 + 0.01) {
        const visibleH = 180 * ((16 / 9) / spec.ratio);
        fillScale = (filmRect.height / visibleH) * 1.18;
      }
      el.style.setProperty('--amb-scale', Math.max(baseScale, fillScale).toFixed(3));
    };
    const scheduleScale = () => {
      if (!rafId) rafId = window.requestAnimationFrame(updateScale);
    };
    el.style.setProperty('--amb-blur', `${ambientConfig.blur}px`);
    el.style.setProperty('--amb-sat', String(ambientConfig.saturation));
    el.style.setProperty('--amb-bright', String(ambientConfig.brightness));
    el.style.setProperty('--amb-opacity', String(ambientConfig.opacity));
    updateScale();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(scheduleScale);
    ro.observe(el);
    if (filmElRef.current) ro.observe(filmElRef.current);
    return () => {
      ro.disconnect();
      if (rafId) window.cancelAnimationFrame(rafId);
    };
  }, [
    ambient,
    currentVideoId,
    theater,
    activeCropSpec,
    ambientConfig.spread,
    ambientConfig.blur,
    ambientConfig.saturation,
    ambientConfig.brightness,
    ambientConfig.opacity,
  ]);

  // Mount & tightly synchronize a muted low-res YouTube player behind the video for true real-time moving ambient light
  useEffect(() => {
    const prefersReduced =
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

    const teardown = () => {
      if (ambientPlayerRef.current) {
        try {
          ambientPlayerRef.current.destroy();
        } catch {
          // ignore
        }
        ambientPlayerRef.current = null;
      }
      if (ambientElRef.current) {
        ambientElRef.current.replaceChildren();
      }
      ambientVideoRef.current = null;
      setAmbientLive(false);
    };

    if (!ambient || ambientConfig.lite || !currentVideoId || !ytReady || prefersReduced) {
      teardown();
      return;
    }

    if (ambientPlayerRef.current) {
      if (ambientVideoRef.current !== currentVideoId) {
        setAmbientLive(false);
        ambientVideoRef.current = currentVideoId;
        try {
          ambientPlayerRef.current.mute();
          ambientPlayerRef.current.loadVideoById({
            videoId: currentVideoId,
            startSeconds: 0,
            suggestedQuality: 'small',
          });
        } catch {
          teardown();
        }
      }
      return;
    }

    if (!ambientElRef.current || !window.YT?.Player) return;
    setAmbientLive(false);
    ambientVideoRef.current = currentVideoId;
    const mount = document.createElement('div');
    ambientElRef.current.replaceChildren(mount);
    ambientPlayerRef.current = new window.YT.Player(mount, {
      width: 320,
      height: 180,
      videoId: currentVideoId,
      playerVars: {
        autoplay: 1,
        mute: 1,
        controls: 0,
        disablekb: 1,
        fs: 0,
        cc_load_policy: 0,
        iv_load_policy: 3,
        modestbranding: 1,
        rel: 0,
        playsinline: 1,
        enablejsapi: 1,
        origin: siteOriginRef.current,
      },
      events: {
        onReady: (e) => {
          try {
            e.target.mute();
          } catch {
            // ignore
          }
          if (!document.hidden) syncAmbientToMain(true);
        },
        onStateChange: (e) => {
          if (e.data === 1) {
            try {
              ambientPlayerRef.current?.mute();
            } catch {
              // ignore
            }
            setAmbientLive(true);
          } else if (e.data === 0) {
            setAmbientLive(false);
          }
        },
        onError: () => {
          setAmbientLive(false);
        },
      },
    });
  }, [ambient, ambientConfig.lite, currentVideoId, ytReady, syncAmbientToMain]);

  // Pause background ambient video when tab is hidden to save CPU/GPU; re-sync when visible
  useEffect(() => {
    if (!ambient || ambientConfig.lite || !currentVideoId) return;
    const onVis = () => {
      const amb = ambientPlayerRef.current;
      if (!amb) return;
      try {
        if (document.hidden) amb.pauseVideo();
        else syncAmbientToMain(true);
      } catch {
        // ignore
      }
    };
    document.addEventListener('visibilitychange', onVis);
    return () => document.removeEventListener('visibilitychange', onVis);
  }, [ambient, ambientConfig.lite, currentVideoId, syncAmbientToMain]);

  // Periodic drift correction only while actively playing (catches scrubbing / speed changes)
  useEffect(() => {
    if (!ambient || ambientConfig.lite || !currentVideoId || !isPlaying) return;
    const id = window.setInterval(() => {
      if (!document.hidden) syncAmbientToMain(false);
    }, 1_500);
    return () => window.clearInterval(id);
  }, [ambient, ambientConfig.lite, currentVideoId, isPlaying, syncAmbientToMain]);

  const toggleFullscreen = useCallback(async () => {
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else await document.documentElement.requestFullscreen();
    } catch {
      showNotice('這個瀏覽器要按 F11');
    }
  }, [showNotice]);

  const handleSkip = useCallback(async () => {
    if (!canControlRef.current) return;
    setBusy(true);
    const activeId = currentQueueItemRef.current?.id ?? null;
    if (activeId !== null) localAdvanceIdRef.current = activeId;
    try {
      await api('/api/music/skip', { method: 'POST', auth: false });
      pendingFinishRef.current = null;
      showNotice('換下一首');
      await fetchState(true);
    } catch (err) {
      if (localAdvanceIdRef.current === activeId) {
        localAdvanceIdRef.current = null;
      }
      showNotice(err instanceof ApiError ? err.message : '無法切歌');
    } finally {
      setBusy(false);
    }
  }, [fetchState, showNotice]);

  useEffect(() => {
    try {
      const saved = window.localStorage.getItem(LYRICS_STORAGE_KEY);
      if (saved === '0') setLyricsEnabled(false);
    } catch {
      // ignore storage errors
    }
  }, []);

  const toggleLyrics = useCallback(() => {
    setLyricsEnabled((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem(LYRICS_STORAGE_KEY, next ? '1' : '0');
      } catch {
        // ignore storage errors
      }
      showNotice(next ? '已開啟同步歌詞' : '已關閉同步歌詞', 'default', 1800);
      return next;
    });
  }, [showNotice]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (document.querySelector('dialog[open]')) return;
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) {
        return;
      }
      if (e.metaKey || e.ctrlKey || e.altKey) return;

      if (e.code === 'Space') {
        if (target && (target.tagName === 'BUTTON' || target.tagName === 'A' || target.tagName === 'SELECT')) {
          return;
        }
        e.preventDefault();
        togglePlayPause();
      } else if (e.key === 'f' || e.key === 'F') {
        e.preventDefault();
        void toggleFullscreen();
      } else if (e.key === 't' || e.key === 'T') {
        e.preventDefault();
        setTheater((v) => !v);
      } else if (e.key === 'a' || e.key === 'A') {
        e.preventDefault();
        toggleAmbient();
      } else if (e.key === 'l' || e.key === 'L') {
        e.preventDefault();
        toggleLyrics();
      } else if (e.key === 'm' || e.key === 'M') {
        e.preventDefault();
        toggleMute();
      } else if ((e.key === 'n' || e.key === 'N') && canControlRef.current && currentVideoId && !busyRef.current) {
        e.preventDefault();
        void handleSkip();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [togglePlayPause, toggleFullscreen, toggleAmbient, toggleLyrics, toggleMute, handleSkip, currentVideoId]);

  const handleUnlock = async (e: FormEvent) => {
    e.preventDefault();
    if (!passkey.trim()) return;
    setUnlocking(true);
    setUnlockError('');
    try {
      await api('/api/classroom-desk/unlock', {
        method: 'POST',
        body: { code: passkey.trim() },
        auth: false,
      });
      setPasskey('');
      setUnlockOpen(false);
      canControlRef.current = true;
      setCanControl(true);
      qrAuthRequiredRef.current = false;
      qrFailCountRef.current = 0;
      setQrAuthRequired(false);
      showNotice('可以控制了');
      await Promise.all([fetchState(true), fetchQrToken()]);
    } catch (err) {
      setUnlockError(err instanceof ApiError ? err.message : '金鑰無效或已過期');
    } finally {
      setUnlocking(false);
    }
  };

  const handleLock = async () => {
    try {
      await api('/api/classroom-desk/lock', { method: 'POST', auth: false });
      showNotice('鎖起來了');
      await fetchState(true);
    } catch (err) {
      showNotice(`沒有鎖起來：${err instanceof ApiError ? err.message : '請再試一次'}`);
    }
  };

  const handleJump = async (id: number) => {
    setBusy(true);
    const activeId = currentQueueItemRef.current?.id ?? null;
    if (activeId !== null) localAdvanceIdRef.current = activeId;
    try {
      await api(`/api/music/jump/${id}`, { method: 'POST', auth: false });
      pendingFinishRef.current = null;
      showNotice('換這首');
      await fetchState(true);
    } catch (err) {
      if (localAdvanceIdRef.current === activeId) {
        localAdvanceIdRef.current = null;
      }
      showNotice(err instanceof ApiError ? err.message : '插播失敗');
    } finally {
      setBusy(false);
    }
  };

  const handleDelete = async (id: number) => {
    setBusy(true);
    const activeId = currentQueueItemRef.current?.id ?? null;
    if (activeId !== null && activeId === id) localAdvanceIdRef.current = activeId;
    try {
      await api(`/api/music/admin/queue/${id}`, { method: 'DELETE', auth: false });
      if (activeId !== null && activeId === id) pendingFinishRef.current = null;
      await fetchState(true);
    } catch (err) {
      if (localAdvanceIdRef.current === activeId) {
        localAdvanceIdRef.current = null;
      }
      showNotice(err instanceof ApiError ? err.message : '刪除失敗');
    } finally {
      setBusy(false);
    }
  };

  const reorderWaiting = async (fromIdx: number, toIdx: number) => {
    if (
      !canControlRef.current ||
      busyRef.current ||
      !current ||
      fromIdx === toIdx ||
      fromIdx < 0 ||
      toIdx < 0 ||
      fromIdx >= waiting.length ||
      toIdx >= waiting.length
    ) {
      return;
    }
    const prevQueue = queue;
    const nextWaiting = [...waiting];
    const [moved] = nextWaiting.splice(fromIdx, 1);
    if (!moved) return;
    nextWaiting.splice(toIdx, 0, moved);
    const orderedIds = [current.id, ...nextWaiting.map((x) => x.id)];
    setQueue([current, ...nextWaiting]);
    setBusy(true);
    try {
      await api('/api/music/reorder', {
        method: 'POST',
        body: { orderedIds },
        auth: false,
      });
      await fetchState(true);
    } catch (err) {
      if (mountedRef.current) {
        setQueue(prevQueue);
        showNotice(err instanceof ApiError ? err.message : '排序失敗');
      }
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  };

  const handleMove = async (waitingIdx: number, dir: -1 | 1) => {
    await reorderWaiting(waitingIdx, waitingIdx + dir);
  };

  const clearDragState = () => {
    setDragId(null);
    setDropTarget(null);
  };

  const handleCardDragStart = (e: DragEvent<HTMLLIElement>, songId: number) => {
    if (!canControl || busy || waiting.length < 2) {
      e.preventDefault();
      return;
    }
    setDragId(songId);
    setDropTarget(null);
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', String(songId));
  };

  const handleCardDragOver = (e: DragEvent<HTMLLIElement>, targetId: number) => {
    if (!canControl || dragId === null || dragId === targetId) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    const rect = e.currentTarget.getBoundingClientRect();
    const place: 'before' | 'after' = e.clientY < rect.top + rect.height / 2 ? 'before' : 'after';
    setDropTarget((prev) => (prev && prev.id === targetId && prev.place === place ? prev : { id: targetId, place }));
  };

  const handleCardDrop = (e: DragEvent<HTMLLIElement>, targetId: number) => {
    e.preventDefault();
    const rawId = dragId ?? Number(e.dataTransfer.getData('text/plain'));
    const rect = e.currentTarget.getBoundingClientRect();
    const place: 'before' | 'after' =
      dropTarget?.id === targetId
        ? dropTarget.place
        : e.clientY < rect.top + rect.height / 2
          ? 'before'
          : 'after';
    clearDragState();
    if (!canControlRef.current || !Number.isFinite(rawId) || rawId === targetId) return;
    const fromIdx = waiting.findIndex((s) => s.id === rawId);
    const targetIdx = waiting.findIndex((s) => s.id === targetId);
    if (fromIdx === -1 || targetIdx === -1) return;
    const rawInsertIdx = place === 'before' ? targetIdx : targetIdx + 1;
    const insertIdx = fromIdx < rawInsertIdx ? rawInsertIdx - 1 : rawInsertIdx;
    void reorderWaiting(fromIdx, insertIdx);
  };

  const handleVolumeChange = (vol: number) => {
    setLocalVolume(vol);
    if (muted && vol > 0) setMuted(false);
    if (playerRef.current) {
      try {
        playerRef.current.unMute();
        playerRef.current.setVolume(vol);
      } catch {
        // ignore
      }
    }
    if (!canControl) return;
    lastServerVolRef.current = vol;
    setSettings((s) => ({ ...s, volume: vol }));
    if (volSaveTimerRef.current !== null) window.clearTimeout(volSaveTimerRef.current);
    volSaveTimerRef.current = window.setTimeout(() => {
      void api('/api/music/settings', {
        method: 'PATCH',
        body: { volume: vol },
        auth: false,
      }).catch(() => {});
    }, 250);
  };

  const loadPlayed = useCallback(async () => {
    setPlayedError('');
    try {
      const res = await api<{ success: true; data: MusicHistoryItem[] }>('/api/music/history', { auth: false });
      if (mountedRef.current) setPlayed(res.data);
    } catch (err) {
      if (mountedRef.current) {
        setPlayedError(err instanceof ApiError ? err.message : '讀不到播過的歌，請再試一次。');
      }
    }
  }, []);

  useEffect(() => {
    if (tab !== 'played') return;
    void loadPlayed();
  }, [tab, currentItemId, loadPlayed]);

  // Exchange the display's current QR token for a server-signed guest badge (cached
  // in memory until shortly before it expires).
  const mintStageGuestBadge = useCallback(
    async (qr: string): Promise<string> => {
      try {
        const res = await api<{
          success: true;
          data: { guestId: string; guestToken: string; expiresAt: number };
        }>('/api/music/guest', {
          method: 'POST',
          auth: false,
          headers: { 'X-Music-Qr-Token': qr },
        });
        if (!res.data.guestToken || !(res.data.expiresAt > Date.now())) return '';
        stageGuestRef.current = { guestToken: res.data.guestToken, expiresAt: res.data.expiresAt };
        return res.data.guestToken;
      } catch (err) {
        if (err instanceof ApiError && err.code === 'QR_TOKEN_REQUIRED_OR_EXPIRED') {
          showNotice('QR Code 已過期，請重新整理大螢幕');
          return '';
        }
        throw err;
      }
    },
    [showNotice]
  );

  const playAgain = async (song: MusicHistoryItem) => {
    setBusy(true);
    try {
      const send = (headers: Record<string, string> = {}) =>
        api('/api/music/request', {
          method: 'POST',
          auth: false,
          headers,
          body: { url: song.videoId, requesterName: STAGE_NAME },
        });

      // Operators (LINE session or classroom desk cookie) submit as themselves — the
      // stable `desk:stage` / LINE identity — never as a throwaway guest badge.
      if (canControlRef.current || app.user) {
        try {
          await send();
          showNotice('排進去了');
          await fetchState(true);
          return;
        } catch (err) {
          // The session may have expired between polls. With no credentials left the
          // server asks for a QR token, so accept both auth refusals and try the guest path.
          if (
            !(err instanceof ApiError) ||
            (err.code !== 'GUEST_TOKEN_REQUIRED' && err.code !== 'QR_TOKEN_REQUIRED_OR_EXPIRED')
          ) {
            throw err;
          }
        }
      }

      const cached = stageGuestRef.current;
      let guestToken = cached && cached.expiresAt > Date.now() + 60_000 ? cached.guestToken : '';
      if (!guestToken && qrTokenRef.current) {
        guestToken = await mintStageGuestBadge(qrTokenRef.current);
      }
      if (!guestToken) {
        showNotice('請先掃描 QR Code 解鎖點歌');
        return;
      }
      try {
        await send({ 'X-Music-Guest-Token': guestToken });
      } catch (err) {
        if (!(err instanceof ApiError) || err.code !== 'GUEST_TOKEN_REQUIRED') throw err;
        // Cached badge expired or was rejected: drop it and mint a fresh one from the current QR token.
        stageGuestRef.current = null;
        const fresh = qrTokenRef.current ? await mintStageGuestBadge(qrTokenRef.current) : '';
        if (!fresh) throw err;
        await send({ 'X-Music-Guest-Token': fresh });
      }
      showNotice('排進去了');
      await fetchState(true);
    } catch (err) {
      showNotice(err instanceof ApiError ? err.message : '沒有排進去');
    } finally {
      setBusy(false);
    }
  };

  const openUnlockSheet = () => {
    setUnlockError('');
    setUnlockOpen(true);
  };

  const pickedAt = waiting.findIndex((song) => song.id === pickedId);
  const picked = waiting[pickedAt];

  const requestUrl = qrToken
    ? `${siteOrigin}/music/?k=${encodeURIComponent(qrToken)}`
    : `${siteOrigin}/music/`;
  const displayHostUrl = `${siteOrigin.replace(/^https?:\/\//, '')}/music`;
  const about = current
    ? [current.requesterName, current.votes > 0 && `切歌 ${current.votes}/${settings.skipThreshold}`].filter(Boolean).join('，')
    : '';
  const canPlayAgain = Boolean(qrToken || canControl || app.user);
  const ambientOn = Boolean(currentVideoId && ambient);
  const ambientSrc = ambientOn && currentVideoId ? buildAmbientFrameUrl(currentVideoId, ambientFrame) : null;
  const stageClass = [
    'stage',
    theater && 'is-theater',
    ambientOn && 'is-ambient',
    ambientOn && ambientConfig.lite && 'is-lite',
    ambientOn && ambientLive && 'is-ambient-live',
    ambientOn && isPlaying && 'is-playing',
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <main className={stageClass} aria-label="大螢幕點歌">
      {ambientOn && (
        <div className="stage-ambient" aria-hidden="true">
          <AmbientCrossfade src={ambientSrc} className="stage-ambient-field" />
          <div className="stage-ambient-scrim" />
        </div>
      )}
      <section ref={filmElRef} className="stage-film" aria-label="影片">
        {current ? (
          <div ref={screenElRef} className="stage-screen">
            {ambientOn && <AmbientCrossfade src={ambientSrc} className="stage-glow" />}
            {ambientOn && !ambientConfig.lite && (
              <div
                className={`stage-ambient-video${ambientLive ? ' is-live' : ''}`}
                aria-hidden="true"
              >
                <div ref={ambientElRef} className="stage-ambient-video-inner" />
              </div>
            )}
            <div key="yt-stage-frame" ref={stageElRef} className="stage-frame" />
            <CinemaLyrics
              videoId={currentVideoId}
              title={current.title}
              enabled={lyricsEnabled}
              isPlaying={isPlaying}
              readyForVideo={Boolean(currentVideoId && trackMeta?.videoId === currentVideoId)}
              durationSec={trackMeta?.videoId === currentVideoId ? trackMeta.durationSec : undefined}
              playerRef={playerRef}
            />
          </div>
        ) : (
          <div className="stage-idle">
            {!initialLoading && !qrAuthRequired && (
              qrToken ? (
                <div className="stage-code">
                  <QrCode value={requestUrl} label="掃碼點歌" />
                </div>
              ) : (
                <div className="stage-code" aria-hidden="true">
                  <span
                    ref={flow}
                    className="skeleton-line"
                    style={{ display: 'block', width: 'min(34cqw, 48cqh)', aspectRatio: '1', height: 'auto', borderRadius: 12 }}
                  />
                </div>
              )
            )}
            <div className="stage-ask">
              {initialLoading ? (
                <h1><BlankSay /></h1>
              ) : qrAuthRequired && !qrToken ? (
                <>
                  <h1>{'輸入金鑰'}</h1>
                  <div className="key-pair">
                    <button type="button" className="key is-main" onClick={openUnlockSheet}>
                      {'輸入金鑰'}
                    </button>
                    {!app.user && (
                      <button type="button" className="key is-line" onClick={app.login}>
                        {'LINE 登入'}
                      </button>
                    )}
                  </div>
                </>
              ) : (
                <>
                  <h1>{'掃一下，點首歌'}</h1>
                  <p>{displayHostUrl}</p>
                </>
              )}
            </div>
            <div className="stage-mo" aria-hidden="true">
              <Mo rising mood="cozy" />
            </div>
          </div>
        )}
      </section>

      {!theater && (
        <aside className="stage-side" aria-label="歌單">
          <div className="segmented" role="tablist" aria-label="歌單">
            <button type="button" role="tab" aria-selected={tab === 'next'} onClick={() => setTab('next')}>
              {`接下來 ${waiting.length}`}
            </button>
            <button type="button" role="tab" aria-selected={tab === 'played'} onClick={() => setTab('played')}>
              {'播過'}
            </button>
          </div>
          <div className="stage-songs">
            {tab === 'next' ? (
              initialLoading ? (
                <ListSkeleton rows={4} />
              ) : (
                <ol className="stage-cards">
                  {waiting.length === 0 && <li className="board-empty">{'沒有人在排隊'}</li>}
                  {waiting.map((song, i) => {
                    const thumb = song.thumbnail || buildAmbientFrameUrl(song.videoId, 0);
                    const label = cleanSongTitle(song.title);
                    const canDrag = canControl && !busy && waiting.length > 1;
                    const isDragging = dragId === song.id;
                    const dropPlace = dropTarget?.id === song.id ? dropTarget.place : null;
                    const cardClass = [
                      'stage-card',
                      canDrag && 'is-draggable',
                      isDragging && 'is-dragging',
                      dropPlace === 'before' && 'is-drop-before',
                      dropPlace === 'after' && 'is-drop-after',
                    ]
                      .filter(Boolean)
                      .join(' ');
                    const cardBody = (
                      <>
                        <StageThumb src={thumb} />
                        <div className="stage-card-overlay">
                          <div className="stage-card-top">
                            <span className={`stage-card-rank${i === 0 ? ' is-next' : ''}`}>
                              {i === 0 ? '下一首' : i + 1}
                            </span>
                            {canDrag && (
                              <span className="stage-card-grip" aria-hidden="true">
                                <span />
                                <span />
                              </span>
                            )}
                          </div>
                          <p className="stage-card-title" title={song.title}>{label}</p>
                        </div>
                      </>
                    );
                    return (
                      <li
                        key={song.id}
                        className={cardClass}
                        draggable={canDrag}
                        onDragStart={(e) => handleCardDragStart(e, song.id)}
                        onDragOver={(e) => handleCardDragOver(e, song.id)}
                        onDrop={(e) => handleCardDrop(e, song.id)}
                        onDragEnd={clearDragState}
                      >
                        {canControl ? (
                          <button
                            type="button"
                            className="stage-card-btn"
                            onClick={() => setPickedId(song.id)}
                            aria-label={`調整第 ${i + 1} 首：${song.title}`}
                          >
                            {cardBody}
                          </button>
                        ) : (
                          cardBody
                        )}
                      </li>
                    );
                  })}
                </ol>
              )
            ) : playedError ? (
              <InlineError message={playedError} onRetry={() => void loadPlayed()} />
            ) : !played ? (
              <ListSkeleton rows={4} />
            ) : (
              <ul className="stage-cards">
                {played.length === 0 && <li className="board-empty">{'還沒播過歌'}</li>}
                {played.map((song) => {
                  const thumb = buildAmbientFrameUrl(song.videoId, 0);
                  const label = cleanSongTitle(song.title);
                  return (
                    <li key={song.id} className="stage-card">
                      <StageThumb src={thumb} />
                      <div className="stage-card-overlay">
                        <div className="stage-card-top">
                          <span className="stage-card-rank">{'播過'}</span>
                          <button
                            type="button"
                            className="stage-card-add"
                            disabled={busy || !canPlayAgain}
                            aria-label={`再播一次${song.title}`}
                            onClick={() => void playAgain(song)}
                          >
                            <Icon name="plus" />
                          </button>
                        </div>
                        <p className="stage-card-title" title={song.title}>{label}</p>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
          {current &&
            (qrToken ? (
              <QrScanCard value={requestUrl} expiresAt={qrExpiresAt} rotateSec={qrRotateSec} />
            ) : (
              <div className="stage-scan">
                {qrAuthRequired ? (
                  <>
                    <p>
                      <strong>{'掃碼點歌'}</strong>
                      <span>{'需解鎖顯示'}</span>
                    </p>
                    <button type="button" className="key is-small" onClick={openUnlockSheet}>
                      {'輸入金鑰'}
                    </button>
                  </>
                ) : (
                  <p>
                    <strong>{'掃碼點歌'}</strong>
                  </p>
                )}
              </div>
            ))}
        </aside>
      )}

      <footer className="stage-bar">
        <Link href="/music/" className="key is-square" aria-label="回到點歌">
          <Icon name="chevronLeft" />
        </Link>
        <div className="stage-now">
          <p>{current ? current.title : 'Morrow 點歌'}</p>
          {offline ? <span role="status">{'沒有網路，連上就會繼續'}</span> : about && <span>{about}</span>}
        </div>
        {current && (
          <div className="stage-keys">
            {autoplayBlocked && !isPlaying ? (
              <button type="button" className="key is-main" onClick={togglePlayPause}>
                <Icon name="play" />
                {'開始播'}
              </button>
            ) : (
              <button type="button" className="key is-square" onClick={togglePlayPause} aria-label={isPlaying ? '暫停' : '播放'}>
                <Icon name={isPlaying ? 'pause' : 'play'} />
              </button>
            )}
            {canControl && (
              <button type="button" className="key is-square" disabled={busy} onClick={() => void handleSkip()} aria-label="下一首">
                <Icon name="skip" />
              </button>
            )}
          </div>
        )}
        <div className="stage-sound">
          <button type="button" className="key is-square" onClick={toggleMute} aria-label={muted ? '打開聲音' : '靜音'}>
            <Icon name={muted || localVolume === 0 ? 'volumeMute' : 'volume'} />
          </button>
          <input
            type="range"
            aria-label="音量"
            min={0}
            max={100}
            value={muted ? 0 : localVolume}
            onChange={(e) => handleVolumeChange(Number(e.target.value))}
          />
        </div>
        <div className="stage-keys">
          <button
            type="button"
            className={`key is-square${lyricsEnabled ? ' is-glow-on' : ''}`}
            aria-pressed={lyricsEnabled}
            onClick={toggleLyrics}
            aria-label={lyricsEnabled ? '關閉同步歌詞' : '開啟同步歌詞'}
          >
            <Icon name="lyrics" />
          </button>
          <button
            type="button"
            className={`key is-square${ambient ? ' is-glow-on' : ''}`}
            aria-pressed={ambient}
            onClick={() => setAmbientSheetOpen(true)}
            aria-label="調整環境光"
          >
            <Icon name="glow" />
          </button>
          <button type="button" className="key is-square" aria-pressed={theater} onClick={() => setTheater((v) => !v)} aria-label={theater ? '打開歌單' : '收起歌單'}>
            <Icon name="panelRight" />
          </button>
          <button type="button" className="key is-square" onClick={() => void toggleFullscreen()} aria-label={isFullscreen ? '離開全螢幕' : '全螢幕'}>
            <Icon name={isFullscreen ? 'fullscreenExit' : 'fullscreen'} />
          </button>
          {!canControl && (
            <button
              type="button"
              className="key is-square"
              onClick={() => {
                setUnlockError('');
                setUnlockOpen(true);
              }}
              aria-label="輸入金鑰來控制"
            >
              <Icon name="key" />
            </button>
          )}
          {canControl && !isAdmin && (
            <button type="button" className="key is-square" onClick={() => void handleLock()} aria-label="鎖起來">
              <Icon name="lock" />
            </button>
          )}
        </div>
        {clockText && <time className="stage-clock">{clockText}</time>}
      </footer>

      {notice && (
        <p className={`stage-notice${notice.kind === 'skip' ? ' is-skip' : ''}`} role="status">
          {notice.text}
        </p>
      )}

      {picked && (
        <Sheet title={`第 ${pickedAt + 1} 首`} onClose={() => setPickedId(null)}>
          <div className="edit">
            <p className="answer">{picked.title}</p>
            <div className="keys-by-two">
              <button
                type="button"
                className="key is-main"
                disabled={busy}
                onClick={() => {
                  setPickedId(null);
                  void handleJump(picked.id);
                }}
              >
                {'現在播'}
              </button>
              <button
                type="button"
                className="key cat-exam"
                disabled={busy}
                onClick={() => {
                  setPickedId(null);
                  void handleDelete(picked.id);
                }}
              >
                {'拿掉'}
              </button>
              <button type="button" className="key" disabled={busy || pickedAt === 0} onClick={() => void handleMove(pickedAt, -1)}>
                {'往前'}
              </button>
              <button type="button" className="key" disabled={busy || pickedAt === waiting.length - 1} onClick={() => void handleMove(pickedAt, 1)}>
                {'往後'}
              </button>
            </div>
          </div>
        </Sheet>
      )}

      {unlockOpen && (
        <Sheet title="輸入金鑰" onClose={() => setUnlockOpen(false)}>
          <form className="edit" onSubmit={handleUnlock}>
            <input
              type="text"
              className="input seat-input"
              aria-label="電腦金鑰"
              value={passkey}
              onChange={(e) => setPasskey(e.target.value.toUpperCase())}
              placeholder="K7M-9P2"
              maxLength={16}
              autoComplete="off"
              autoCapitalize="characters"
              spellCheck={false}
              autoFocus
            />
            {unlockError && <InlineError message={unlockError} />}
            <button type="submit" className="key is-main is-big" disabled={unlocking || !passkey.trim()}>
              {unlocking ? '打開中…' : '打開'}
            </button>
          </form>
        </Sheet>
      )}

      {ambientSheetOpen && (
        <Sheet title="環境光" onClose={() => setAmbientSheetOpen(false)}>
          <div className="ambient-sheet">
            <label className="set-row">
              <span>{'開啟環境光'}</span>
              <input
                type="checkbox"
                className="switch"
                checked={ambientConfig.enabled}
                onChange={(e) => updateAmbient({ enabled: e.target.checked })}
              />
            </label>

            {ambientConfig.enabled && (
              <label className="set-row">
                <span>{'省電模式（低階電腦推薦）'}</span>
                <input
                  type="checkbox"
                  className="switch"
                  checked={ambientConfig.lite}
                  onChange={(e) => updateAmbient({ lite: e.target.checked })}
                />
              </label>
            )}

            <div className="ambient-slider">
              <span className="ambient-slider-head">
                <span>{'畫面比例（去除黑邊補光）'}</span>
                <span>{cropMode === 'auto' ? `自動（${autoCropSpec.note || '16:9'}）` : cropMode}</span>
              </span>
              <div className="ambient-ratios" role="group" aria-label="畫面比例">
                {VIDEO_CROP_MODES.map((mode) => (
                  <button
                    key={mode.id}
                    type="button"
                    className={`key${cropMode === mode.id ? ' is-main' : ''}`}
                    onClick={() => setCropMode(mode.id)}
                  >
                    {mode.label}
                  </button>
                ))}
              </div>
            </div>

            {ambientConfig.enabled && (
              <>
                <div className="ambient-presets" role="group" aria-label="預設風格">
                  {AMBIENT_PRESETS.map((preset) => {
                    const active =
                      Math.abs(ambientConfig.brightness - preset.values.brightness) < 0.01 &&
                      Math.abs(ambientConfig.saturation - preset.values.saturation) < 0.01 &&
                      ambientConfig.blur === preset.values.blur &&
                      Math.abs(ambientConfig.spread - preset.values.spread) < 0.01 &&
                      Math.abs(ambientConfig.opacity - preset.values.opacity) < 0.01;
                    return (
                      <button
                        key={preset.id}
                        type="button"
                        className={`key${active ? ' is-main' : ''}`}
                        onClick={() => updateAmbient(preset.values)}
                      >
                        {preset.label}
                      </button>
                    );
                  })}
                </div>

                <div className="ambient-sliders">
                  <label className="ambient-slider">
                    <span className="ambient-slider-head">
                      <span>{'亮度'}</span>
                      <span>{`${Math.round(ambientConfig.brightness * 100)}%`}</span>
                    </span>
                    <input
                      type="range"
                      min={0.5}
                      max={1.8}
                      step={0.02}
                      value={ambientConfig.brightness}
                      onChange={(e) => updateAmbient({ brightness: Number(e.target.value) })}
                    />
                  </label>

                  <label className="ambient-slider">
                    <span className="ambient-slider-head">
                      <span>{'飽和度'}</span>
                      <span>{`${Math.round(ambientConfig.saturation * 100)}%`}</span>
                    </span>
                    <input
                      type="range"
                      min={0.8}
                      max={3.0}
                      step={0.05}
                      value={ambientConfig.saturation}
                      onChange={(e) => updateAmbient({ saturation: Number(e.target.value) })}
                    />
                  </label>

                  <label className="ambient-slider">
                    <span className="ambient-slider-head">
                      <span>{'模糊程度'}</span>
                      <span>{`${ambientConfig.blur} px`}</span>
                    </span>
                    <input
                      type="range"
                      min={8}
                      max={48}
                      step={1}
                      value={ambientConfig.blur}
                      onChange={(e) => updateAmbient({ blur: Number(e.target.value) })}
                    />
                  </label>

                  <label className="ambient-slider">
                    <span className="ambient-slider-head">
                      <span>{'擴散範圍'}</span>
                      <span>{`${Math.round(ambientConfig.spread * 100)}%`}</span>
                    </span>
                    <input
                      type="range"
                      min={1.2}
                      max={2.4}
                      step={0.05}
                      value={ambientConfig.spread}
                      onChange={(e) => updateAmbient({ spread: Number(e.target.value) })}
                    />
                  </label>

                  <label className="ambient-slider">
                    <span className="ambient-slider-head">
                      <span>{'透明度'}</span>
                      <span>{`${Math.round(ambientConfig.opacity * 100)}%`}</span>
                    </span>
                    <input
                      type="range"
                      min={0.25}
                      max={1.0}
                      step={0.02}
                      value={ambientConfig.opacity}
                      onChange={(e) => updateAmbient({ opacity: Number(e.target.value) })}
                    />
                  </label>
                </div>

                <button
                  type="button"
                  className="key"
                  onClick={() => updateAmbient(DEFAULT_AMBIENT_CONFIG)}
                >
                  {'恢復預設值'}
                </button>
              </>
            )}
          </div>
        </Sheet>
      )}
    </main>
  );
}
