'use client';

import type { AiAttachment, AiParseResponse } from '@shared/contracts';
import { ALLOWED_ATTACHMENT_MIMES } from '@shared/school';
import Link from 'next/link';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { API_BASE, ApiError } from '../lib/api';
import { publicConfig } from '../lib/auth';
import { celebrateContribution } from '../lib/celebration';
import { loadTurnstileSdk, turnstileSdkFailureMessage } from '../lib/turnstile';
import { clampWeek, fullKey, nextBusinessDay, schoolDayOfKey, weekOf } from '../lib/dates';
import { CATEGORY_LABEL, storedText, type Item } from '../lib/items';
import { prefersReducedMotion } from '../lib/motion';
import { OTHER_PERIOD, pointsForCategory } from '../lib/school';
import { useApp, type Slot } from '../lib/store';
import { useNow } from '../lib/useNow';
import { Icon } from './Icon';
import { MoThinking } from './MoThinking';
import { RichText } from './RichText';
import { TaskReview, toReviewRows, type ReviewRow } from './TaskReview';

const INLINE_BOLD_RE = /(\*\*[^*\n]+\*\*)/g;

/** Pure-React inline bold renderer for Gemini thought summaries (zero dangerouslySetInnerHTML). */
function renderThoughtsText(text: string): ReactNode {
  if (!text.includes('**')) return text;
  const parts = text.split(INLINE_BOLD_RE);
  return parts.map((part, idx) => {
    if (part.length > 4 && part.startsWith('**') && part.endsWith('**')) {
      return <strong key={idx}>{part.slice(2, -2)}</strong>;
    }
    return part;
  });
}

const MAX_CHARS = 500;
const MAX_FILES = 3;
const MAX_FILE_BYTES = 5 * 1024 * 1024;
const MAX_TOTAL_BYTES = 10 * 1024 * 1024;
const STREAM_TIMEOUT_MS = 45_000;
const MO_TEXT_STEPS = [
  '正在閱讀你的內容…',
  '正在比對課表與 Google Classroom 資料…',
  '正在整理回覆與待辦事項…',
  '快好了，正在確認日期與節次…',
] as const;
const MO_FILE_STEPS = [
  '正在辨識圖片／PDF 內容…',
  '正在比對課表與 Google Classroom 資料…',
  '正在整理回覆與待辦事項…',
  '快好了，正在確認日期與節次…',
] as const;
const MO_VOICE_STEPS = [
  '正在聆聽並辨識你的語音…',
  '正在比對課表與 Google Classroom 資料…',
  '正在整理回覆與待辦事項…',
  '快好了，正在確認日期與節次…',
] as const;
const MAX_RECORD_SEC = 60;

type AttachmentItem = AiAttachment & { name: string; size: number };

const ALLOWED_SET = new Set<string>(ALLOWED_ATTACHMENT_MIMES);

const EXT_TO_MIME: Readonly<Record<string, AiAttachment['mimeType']>> = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.heic': 'image/heic',
  '.heif': 'image/heif',
  '.pdf': 'application/pdf',
  '.webm': 'audio/webm',
  '.mp4': 'audio/mp4',
  '.m4a': 'audio/x-m4a',
  '.mp3': 'audio/mpeg',
  '.ogg': 'audio/ogg',
  '.oga': 'audio/ogg',
  '.wav': 'audio/wav',
  '.aac': 'audio/aac',
};

function normalizeMime(raw: string): string {
  return raw.split(';')[0]!.trim().toLowerCase();
}

function resolveAttachmentMime(file: File): AiAttachment['mimeType'] | null {
  const declared = normalizeMime(file.type || '');
  if (declared && ALLOWED_SET.has(declared)) {
    return declared as AiAttachment['mimeType'];
  }
  const name = (file.name || '').trim().toLowerCase();
  const dot = name.lastIndexOf('.');
  if (dot >= 0) {
    const mapped = EXT_TO_MIME[name.slice(dot)];
    if (mapped && ALLOWED_SET.has(mapped)) return mapped;
  }
  return null;
}

function pickRecorderMimeType(): string {
  if (typeof MediaRecorder === 'undefined' || typeof MediaRecorder.isTypeSupported !== 'function') {
    return '';
  }
  const candidates = [
    'audio/webm;codecs=opus',
    'audio/webm',
    'audio/mp4',
    'audio/ogg;codecs=opus',
  ];
  return candidates.find((m) => MediaRecorder.isTypeSupported(m)) ?? '';
}

function formatRecordTime(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = String(sec % 60).padStart(2, '0');
  return `${m}:${s}`;
}

function readBlobAsAttachment(blob: Blob, name: string, fallbackMime = 'audio/webm'): Promise<AttachmentItem> {
  return new Promise<AttachmentItem>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const url = String(reader.result);
      const cleanMime = normalizeMime(blob.type || fallbackMime) || fallbackMime;
      resolve({
        name,
        mimeType: (ALLOWED_SET.has(cleanMime) ? cleanMime : fallbackMime) as AiAttachment['mimeType'],
        data: url.slice(url.indexOf(',') + 1),
        size: blob.size,
      });
    };
    reader.onerror = () => reject(reader.error ?? new Error('檔案讀取失敗'));
    reader.readAsDataURL(blob);
  });
}

function readFileAsAttachment(file: File, resolvedMime: AiAttachment['mimeType']): Promise<AttachmentItem> {
  return readBlobAsAttachment(file, file.name || '貼上的檔案', resolvedMime);
}

function explain(e: unknown): string {
  const err = e as ApiError;
  if (err.code === 'ABORTED') return '已取消整理。';
  if (err.code === 'TIMEOUT') return 'Mo 想太久沒有回應，請再試一次，或改成自己輸入。';
  if (err.status === 401) return '登入已失效，請重新登入。';
  if (err.code === 'AI_QUOTA_EXHAUSTED') return 'Mo 今天的 AI 額度用完了，改成自己輸入就可以加入。';
  if (err.status === 429) return 'Mo 這一分鐘整理太多次了，等一下再試，或改成自己輸入。';
  if (err.code === 'TURNSTILE_FAILED') return '人機驗證沒通過，請在上面重新完成驗證再試一次。';
  if (err.code === 'MISSING_GEMINI_CONFIG' || err.code === 'MISSING_API_KEY') {
    return 'Mo 的 AI 金鑰還沒設定好，請管理員檢查。';
  }
  if (err.status === 0) return '連不上伺服器，Mo 現在沒辦法整理。';
  if (/quota|額度|RESOURCE_EXHAUSTED/i.test(err.message)) {
    return 'Mo 今天的 AI 額度用完了，改成自己輸入就可以加入。';
  }
  return `Mo 整理不了：${err.message}`;
}

async function parseAiStream(
  body: Record<string, unknown>,
  {
    onThought,
    onThoughtReset,
    signal,
    timeoutMs = STREAM_TIMEOUT_MS,
  }: {
    onThought: (delta: string) => void;
    onThoughtReset?: () => void;
    signal?: AbortSignal;
    timeoutMs?: number;
  }
): Promise<AiParseResponse> {
  if (signal?.aborted) {
    throw new ApiError('已取消', 0, 'ABORTED');
  }

  const controller = new AbortController();
  let timedOut = false;
  const onExternalAbort = () => controller.abort();
  signal?.addEventListener('abort', onExternalAbort, { once: true });
  const timer = window.setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  let reader: ReadableStreamDefaultReader<Uint8Array> | null = null;

  try {
    let res: Response;
    try {
      res = await fetch(`${API_BASE}/api/ai/parse/stream`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
        credentials: API_BASE ? 'include' : 'same-origin',
        signal: controller.signal,
        body: JSON.stringify(body),
      });
    } catch {
      if (timedOut) throw new ApiError('請求逾時', 408, 'TIMEOUT');
      if (signal?.aborted) throw new ApiError('已取消', 0, 'ABORTED');
      throw new ApiError('連不上伺服器', 0, 'OFFLINE');
    }

    if (res.status === 401 && typeof window !== 'undefined') {
      window.dispatchEvent(new Event('morrow:unauthorized'));
    }

    const contentType = res.headers.get('content-type') ?? '';
    if (!res.ok) {
      let errMsg = res.status === 401 ? '登入已失效，請重新登入。' : 'AI 解析服務暫時無法使用';
      let errCode: string | undefined;
      try {
        const errJson = (await res.json()) as { error?: string; code?: string };
        if (typeof errJson.error === 'string' && errJson.error) errMsg = errJson.error;
        if (typeof errJson.code === 'string' && errJson.code) errCode = errJson.code;
      } catch {
        // ignore non-JSON error body
      }
      throw new ApiError(errMsg, res.status, errCode);
    }

    if (!contentType.includes('text/event-stream') || !res.body) {
      try {
        return (await res.json()) as AiParseResponse;
      } catch {
        if (timedOut) throw new ApiError('請求逾時', 408, 'TIMEOUT');
        if (signal?.aborted) throw new ApiError('已取消', 0, 'ABORTED');
        throw new ApiError('AI 回應格式錯誤，請再試一次', 502);
      }
    }

    reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let currentEvent = 'message';
    let finalResult: AiParseResponse | null = null;
    let streamError: ApiError | null = null;

    const handleLine = (rawLine: string) => {
      const line = rawLine.replace(/\r$/, '');
      if (!line) {
        currentEvent = 'message';
        return;
      }
      if (line.startsWith('event:')) {
        currentEvent = line.slice(6).trim();
        return;
      }
      if (!line.startsWith('data:')) return;
      const rawData = line.slice(5).trim();
      if (!rawData) return;
      try {
        const parsed = JSON.parse(rawData) as Record<string, unknown>;
        if (currentEvent === 'thought' && typeof parsed.text === 'string') {
          onThought(parsed.text);
        } else if (currentEvent === 'thought_reset') {
          onThoughtReset?.();
        } else if (currentEvent === 'result') {
          finalResult = parsed as unknown as AiParseResponse;
        } else if (currentEvent === 'error') {
          const msg = typeof parsed.error === 'string' ? parsed.error : 'AI 解析服務暫時無法使用';
          const code = typeof parsed.code === 'string' ? parsed.code : undefined;
          const status =
            typeof parsed.status === 'number'
              ? parsed.status
              : code === 'AI_QUOTA_EXHAUSTED'
                ? 429
                : 400;
          streamError = new ApiError(msg, status, code);
        }
      } catch {
        // ignore malformed SSE chunk
      }
    };

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let nlIdx = buffer.indexOf('\n');
        while (nlIdx !== -1) {
          handleLine(buffer.slice(0, nlIdx));
          buffer = buffer.slice(nlIdx + 1);
          nlIdx = buffer.indexOf('\n');
        }
      }
    } catch {
      if (timedOut) throw new ApiError('請求逾時', 408, 'TIMEOUT');
      if (signal?.aborted) throw new ApiError('已取消', 0, 'ABORTED');
      throw new ApiError('連線中斷，請檢查網路後再試。', 0, 'OFFLINE');
    }
    if (buffer.trim()) handleLine(buffer);

    if (streamError) throw streamError;
    if (!finalResult) throw new ApiError('AI 回應不完整，請再試一次', 502);
    return finalResult;
  } finally {
    window.clearTimeout(timer);
    signal?.removeEventListener('abort', onExternalAbort);
    if (reader) {
      if (controller.signal.aborted) {
        void reader.cancel().catch(() => {});
      }
      try {
        reader.releaseLock();
      } catch {
        // ignore
      }
    }
  }
}

export function MoPaste({
  slot: propSlot,
  onFallback,
  onSay,
  onThinking,
}: {
  slot?: Slot;
  onFallback?: (text: string) => void;
  /** Tells the page what to say in the sky; inside a card there is none. */
  onSay?: (words: string) => void;
  /** Tells the page whether Mo is actively thinking. */
  onThinking?: (thinking: boolean) => void;
}) {
  const app = useApp();
  const now = useNow();
  const fallbackSlot = useMemo<Slot>(() => {
    if (propSlot) return propSlot;
    if (!now) return { week: 1, day: 1, period: OTHER_PERIOD };
    const nextKey = nextBusinessDay(now);
    return {
      week: clampWeek(weekOf(nextKey)),
      day: schoolDayOfKey(nextKey) ?? 1,
      period: OTHER_PERIOD,
    };
  }, [propSlot, now]);

  const [text, setText] = useState('');
  const [files, setFiles] = useState<AttachmentItem[]>([]);
  const filesRef = useRef<AttachmentItem[]>(files);
  useEffect(() => {
    filesRef.current = files;
  }, [files]);
  const [fileError, setFileError] = useState('');
  const [dragging, setDragging] = useState(false);
  const [siteKey, setSiteKey] = useState('');
  const [configStatus, setConfigStatus] = useState<'idle' | 'loading' | 'ready' | 'error'>('idle');
  const [configError, setConfigError] = useState('');
  const [configAttempt, setConfigAttempt] = useState(0);
  const [widgetStatus, setWidgetStatus] = useState<'idle' | 'loading' | 'ready' | 'error'>('idle');
  const [widgetError, setWidgetError] = useState('');
  const [widgetAttempt, setWidgetAttempt] = useState(0);
  const [token, setToken] = useState('');
  const [busy, setBusy] = useState(false);
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState('');
  const [answer, setAnswer] = useState<{ title: string; body: string } | null>(null);
  const [rows, setRows] = useState<ReviewRow[] | null>(null);
  const [saveError, setSaveError] = useState('');
  const [added, setAdded] = useState(0);
  const [recording, setRecording] = useState(false);
  const [recordSec, setRecordSec] = useState(0);
  const [reducedMotion, setReducedMotion] = useState(false);
  const [voiceError, setVoiceError] = useState('');
  const [transcript, setTranscript] = useState('');
  const [liveThoughts, setLiveThoughts] = useState('');
  const [thoughts, setThoughts] = useState('');
  const widget = useRef<HTMLDivElement>(null);
  const widgetId = useRef<string | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const waveRafRef = useRef<number>(0);
  const waveCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const recordTimerRef = useRef<number | null>(null);
  const recordStartRef = useRef<number>(0);
  const cancelRecordRef = useRef<boolean>(false);
  const busyRef = useRef<boolean>(false);
  const parseAbortRef = useRef<AbortController | null>(null);
  const autoFilledTextRef = useRef<string>('');
  const textRef = useRef(text);
  const tokenRef = useRef(token);
  const siteKeyRef = useRef(siteKey);
  const configStatusRef = useRef(configStatus);
  const onlineRef = useRef(app.online);

  useEffect(() => { textRef.current = text; }, [text]);
  useEffect(() => { tokenRef.current = token; }, [token]);
  useEffect(() => { siteKeyRef.current = siteKey; }, [siteKey]);
  useEffect(() => { configStatusRef.current = configStatus; }, [configStatus]);
  useEffect(() => { onlineRef.current = app.online; }, [app.online]);

  const words = recording
    ? '我在聽…'
    : busy
      ? '我想一下…'
      : rows
        ? `找到 ${rows.length} 件`
        : added > 0
          ? `加好 ${added} 件了`
          : '老師說了什麼？';
  useEffect(() => onSay?.(words), [onSay, words]);
  useEffect(() => onThinking?.(busy || recording), [onThinking, busy, recording]);

  useEffect(() => {
    return () => {
      parseAbortRef.current?.abort();
      parseAbortRef.current = null;
      if (recordTimerRef.current !== null) window.clearInterval(recordTimerRef.current);
      if (waveRafRef.current) window.cancelAnimationFrame(waveRafRef.current);
      cancelRecordRef.current = true;
      try {
        if (recorderRef.current && recorderRef.current.state !== 'inactive') {
          recorderRef.current.stop();
        }
      } catch {
        // ignore
      }
      if (audioCtxRef.current) {
        void audioCtxRef.current.close().catch(() => {});
        audioCtxRef.current = null;
      }
      streamRef.current?.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    };
  }, []);

  const userId = app.user?.userId ?? '';
  const widgetVisible = Boolean(userId && siteKey && !rows && added === 0);

  useEffect(() => {
    if (!userId) {
      setSiteKey('');
      setConfigStatus('idle');
      setConfigError('');
      return;
    }
    let cancelled = false;
    setConfigStatus('loading');
    setConfigError('');
    void publicConfig()
      .then((config) => {
        if (cancelled) return;
        setSiteKey(config.turnstileSiteKey.trim());
        setConfigStatus('ready');
      })
      .catch(() => {
        if (cancelled) return;
        setConfigStatus('error');
        setConfigError('人機驗證設定載入失敗，請再試一次。');
      });
    return () => {
      cancelled = true;
    };
  }, [userId, configAttempt]);

  useEffect(() => {
    if (!widgetVisible || !siteKey) return;
    const container = widget.current;
    if (!container) return;
    let cancelled = false;
    let renderFailed = false;
    setWidgetStatus('loading');
    setWidgetError('');

    void (async () => {
      try {
        const sdk = await loadTurnstileSdk();
        if (cancelled || !widget.current) return;
        const id = sdk.render(widget.current, {
          sitekey: siteKey,
          language: 'zh-tw',
          size: 'flexible',
          callback: (t) => {
            if (cancelled) return;
            setToken(t);
            setWidgetStatus('ready');
            setWidgetError('');
          },
          'expired-callback': () => {
            if (cancelled) return;
            setToken('');
            setWidgetStatus('ready');
          },
          'error-callback': (code) => {
            if (cancelled) return;
            renderFailed = true;
            setToken('');
            setWidgetStatus('error');
            const suffix = code ? `（代碼 ${String(code).slice(0, 32)}）` : '';
            setWidgetError(`人機驗證發生錯誤${suffix}，請重新驗證。`);
          },
          'timeout-callback': () => {
            if (cancelled) return;
            renderFailed = true;
            setToken('');
            setWidgetStatus('error');
            setWidgetError('人機驗證逾時，請重新驗證。');
          },
          'unsupported-callback': () => {
            if (cancelled) return;
            renderFailed = true;
            setToken('');
            setWidgetStatus('error');
            setWidgetError('此瀏覽器不支援人機驗證，請更換瀏覽器後重試。');
          },
        });
        if (cancelled) {
          try {
            sdk.remove(id);
          } catch {
            // Widget was already detached or failed to initialize.
          }
          return;
        }
        widgetId.current = id;
        if (!renderFailed) setWidgetStatus('ready');
      } catch (error) {
        if (cancelled) return;
        setWidgetStatus('error');
        setWidgetError(turnstileSdkFailureMessage(error));
      }
    })();

    return () => {
      cancelled = true;
      const id = widgetId.current;
      widgetId.current = null;
      setToken('');
      setWidgetStatus('idle');
      setWidgetError('');
      if (id && window.turnstile) {
        try {
          window.turnstile.remove(id);
        } catch {
          // Ignore cleanup errors for an already-removed widget.
        }
      }
      container.textContent = '';
    };
  }, [widgetVisible, siteKey, userId, widgetAttempt]);

  const configPending = Boolean(userId && configStatus !== 'ready');
  const configFailed = Boolean(userId && configStatus === 'error');
  const widgetFailed = Boolean(userId && siteKey && widgetStatus === 'error');
  const turnstileLoading = Boolean(
    userId && (configStatus === 'loading' || (widgetVisible && (widgetStatus === 'idle' || widgetStatus === 'loading')))
  );
  const needTurnstile = Boolean(userId && siteKey && !token);
  const verificationBlocked = configPending || widgetFailed || needTurnstile;

  function updateFiles(next: AttachmentItem[]) {
    filesRef.current = next;
    setFiles(next);
  }

  function removeFile(index: number) {
    updateFiles(filesRef.current.filter((_, j) => j !== index));
  }

  function stopWaveform() {
    if (waveRafRef.current) {
      window.cancelAnimationFrame(waveRafRef.current);
      waveRafRef.current = 0;
    }
    if (audioCtxRef.current) {
      void audioCtxRef.current.close().catch(() => {});
      audioCtxRef.current = null;
    }
  }

  function startWaveform(stream: MediaStream) {
    stopWaveform();
    if (prefersReducedMotion()) return;
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    try {
      const ctx = new AudioCtx();
      audioCtxRef.current = ctx;
      if (ctx.state === 'suspended') {
        void ctx.resume().catch(() => {});
      }
      const source = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 512;
      analyser.smoothingTimeConstant = 0.65;
      source.connect(analyser);

      const timeData = new Uint8Array(analyser.fftSize);
      const BAR_W = 2;
      const BAR_GAP = 2;
      const STEP = BAR_W + BAR_GAP;
      const SAMPLE_MS = 40; // ~25 new fine bars per second, rendered at 60fps with sub-pixel scroll
      let history: number[] = [];
      let peakHold = 0;
      let lastSampleAt = 0;
      let smoothed = 0.04;

      const tick = (now: number) => {
        waveRafRef.current = window.requestAnimationFrame(tick);
        const canvas = waveCanvasRef.current;
        if (!canvas) return;
        const rect = canvas.getBoundingClientRect();
        const cssW = Math.max(120, Math.round(rect.width));
        const cssH = Math.max(36, Math.round(rect.height));
        const dpr = Math.min(window.devicePixelRatio || 1, 3);
        const targetW = Math.round(cssW * dpr);
        const targetH = Math.round(cssH * dpr);
        if (canvas.width !== targetW || canvas.height !== targetH) {
          canvas.width = targetW;
          canvas.height = targetH;
        }
        const g = canvas.getContext('2d');
        if (!g) return;

        // Compute true instantaneous RMS + peak from time-domain PCM samples
        analyser.getByteTimeDomainData(timeData);
        let sumSq = 0;
        let maxAbs = 0;
        for (let i = 0; i < timeData.length; i++) {
          const v = ((timeData[i] ?? 128) - 128) / 128;
          const a = Math.abs(v);
          sumSq += v * v;
          if (a > maxAbs) maxAbs = a;
        }
        const rms = Math.sqrt(sumSq / timeData.length);
        const energy = rms * 0.72 + maxAbs * 0.28;
        const perceptual = Math.min(1, Math.pow(energy * 3.4, 0.72));
        if (perceptual > peakHold) peakHold = perceptual;

        const maxBars = Math.ceil(cssW / STEP) + 2;
        if (history.length !== maxBars) {
          const next = new Array<number>(maxBars).fill(0.03);
          const copyLen = Math.min(history.length, maxBars);
          for (let i = 0; i < copyLen; i++) {
            next[maxBars - 1 - i] = history[history.length - 1 - i] ?? 0.03;
          }
          history = next;
        }

        if (lastSampleAt === 0) lastSampleAt = now;
        if (now - lastSampleAt >= SAMPLE_MS) {
          smoothed = smoothed * 0.35 + peakHold * 0.65;
          history.shift();
          history.push(Math.max(0.03, smoothed));
          peakHold = 0;
          lastSampleAt = now;
        }

        const phase = Math.min(1, (now - lastSampleAt) / SAMPLE_MS);
        const midY = cssH / 2;
        const maxHalfH = Math.max(6, midY - 3);

        g.save();
        g.scale(dpr, dpr);
        g.clearRect(0, 0, cssW, cssH);

        // Subtle studio hairline baseline
        g.fillStyle = 'rgba(229, 72, 77, 0.16)';
        g.fillRect(0, midY - 0.5, cssW, 1);

        // Fine scrolling pill bars (Apple Voice Memos style)
        for (let i = 0; i < history.length; i++) {
          const amp = history[i] ?? 0.03;
          const x = cssW - (history.length - 1 - i) * STEP - phase * STEP - BAR_W;
          if (x + BAR_W < 0 || x > cssW) continue;
          // Soft fade on the far left edge as older samples exit
          const edgeAlpha = x < 24 ? Math.max(0.15, x / 24) : 1;
          const barHalfH = Math.max(1.5, amp * maxHalfH);
          const barH = barHalfH * 2;
          const y = midY - barHalfH;
          const intensity = 0.45 + Math.min(0.55, amp * 0.75);
          g.fillStyle = `rgba(229, 72, 77, ${(edgeAlpha * intensity).toFixed(3)})`;
          g.beginPath();
          g.roundRect(x, y, BAR_W, barH, BAR_W / 2);
          g.fill();
        }
        g.restore();
      };
      waveRafRef.current = window.requestAnimationFrame(tick);
    } catch {
      // Fallback: recording indicator stays visible if AudioContext is blocked
    }
  }

  function releaseRecorderResources() {
    if (recordTimerRef.current !== null) {
      window.clearInterval(recordTimerRef.current);
      recordTimerRef.current = null;
    }
    stopWaveform();
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
    recorderRef.current = null;
    setRecording(false);
    setRecordSec(0);
  }

  function finishRecording(cancel = false) {
    cancelRecordRef.current = cancel;
    const rec = recorderRef.current;
    if (rec && rec.state !== 'inactive') {
      try {
        rec.stop();
        return;
      } catch {
        // fall through to cleanup
      }
    }
    releaseRecorderResources();
  }

  async function startRecording() {
    if (busyRef.current) return;
    if (app.needLogin('使用 Mo 語音輸入要先用 LINE 登入。', propSlot)) return;
    setVoiceError('');
    setFailure('');
    setSaveError('');
    setAnswer(null);
    setLiveThoughts('');
    setThoughts('');
    setTranscript('');
    const nonAudioCount = filesRef.current.filter((f) => !f.mimeType.startsWith('audio/')).length;
    if (nonAudioCount >= MAX_FILES) {
      setVoiceError(`最多附加 ${MAX_FILES} 個檔案，請先拿掉一個再錄音。`);
      return;
    }
    // If the box still only holds the previous auto-filled voice transcript, clear it so old voice doesn't leak into the new clip.
    if (autoFilledTextRef.current && textRef.current.trim() === autoFilledTextRef.current) {
      setText('');
      textRef.current = '';
      autoFilledTextRef.current = '';
    }
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      setVoiceError('這個瀏覽器不支援錄音，請直接打字或貼上公告。');
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      streamRef.current = stream;
      chunksRef.current = [];
      cancelRecordRef.current = false;

      const preferredMime = pickRecorderMimeType();
      const recorder = preferredMime
        ? new MediaRecorder(stream, { mimeType: preferredMime })
        : new MediaRecorder(stream);
      recorderRef.current = recorder;

      recorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) chunksRef.current.push(ev.data);
      };

      recorder.onstop = () => {
        const wasCancelled = cancelRecordRef.current;
        const elapsedSec = Math.max(1, Math.round((Date.now() - recordStartRef.current) / 1000));
        const recMime = recorder.mimeType || preferredMime || 'audio/webm';
        const blobs = chunksRef.current;
        chunksRef.current = [];
        releaseRecorderResources();

        if (wasCancelled || blobs.length === 0) return;
        const blob = new Blob(blobs, { type: recMime });
        if (blob.size < 400) {
          setVoiceError('錄音太短了，請點麥克風再講一次。');
          return;
        }
        if (blob.size > MAX_FILE_BYTES) {
          setVoiceError('錄音檔案超過 5 MB 上限，請縮短錄音時間。');
          return;
        }
        const fallbackMime = /mp4|aac|m4a/i.test(recMime) ? 'audio/mp4' : 'audio/webm';
        void readBlobAsAttachment(blob, `語音輸入 (${formatRecordTime(elapsedSec)})`, fallbackMime)
          .then((att) => {
            const withoutOldVoice = filesRef.current.filter((f) => !f.mimeType.startsWith('audio/'));
            if (withoutOldVoice.length >= MAX_FILES) {
              setVoiceError(`最多附加 ${MAX_FILES} 個檔案，請先拿掉一個再錄音。`);
              return;
            }
            const existingBytes = withoutOldVoice.reduce((n, a) => n + a.size, 0);
            if (existingBytes + att.size > MAX_TOTAL_BYTES) {
              setVoiceError('所有附件合計不能超過 10 MB，請先拿掉部分檔案再錄音。');
              return;
            }
            const nextFiles = [...withoutOldVoice, att];
            updateFiles(nextFiles);
            const latestSiteKey = siteKeyRef.current;
            const latestToken = tokenRef.current;
            const latestConfigPending = Boolean(userId && configStatusRef.current !== 'ready');
            const latestText = textRef.current;
            // Auto-submit immediately if Turnstile is already ready and text fits the limit so voice feels 1-tap.
            if (
              onlineRef.current &&
              !busyRef.current &&
              latestText.length <= MAX_CHARS &&
              !latestConfigPending &&
              !(latestSiteKey && !latestToken)
            ) {
              void parse(nextFiles, latestToken, latestText);
            }
          })
          .catch(() => setVoiceError('語音處理失敗，請再試一次。'));
      };

      const isReducedMotion = prefersReducedMotion();
      setReducedMotion(isReducedMotion);
      recordStartRef.current = Date.now();
      setRecordSec(0);
      setRecording(true);
      recorder.start(250);
      if (!isReducedMotion) {
        startWaveform(stream);
      }

      recordTimerRef.current = window.setInterval(() => {
        const sec = Math.floor((Date.now() - recordStartRef.current) / 1000);
        setRecordSec(sec);
        if (sec >= MAX_RECORD_SEC) {
          finishRecording(false);
        }
      }, 500);
    } catch (err) {
      releaseRecorderResources();
      const name = err instanceof Error ? err.name : '';
      if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
        setVoiceError('沒有麥克風權限，請在瀏覽器設定中允許使用麥克風。');
      } else if (name === 'NotFoundError') {
        setVoiceError('找不到麥克風裝置。');
      } else {
        setVoiceError('無法啟動錄音，請稍後再試。');
      }
    }
  }

  async function addFiles(list: Iterable<File> | null) {
    setFileError('');
    if (!list) return;
    const allFiles = Array.from(list);
    if (allFiles.length === 0) return;
    const picked: Array<{ file: File; mime: AiAttachment['mimeType'] }> = [];
    let skippedUnsupported = 0;
    for (const f of allFiles) {
      const mime = resolveAttachmentMime(f);
      if (mime) {
        picked.push({ file: f, mime });
      } else {
        skippedUnsupported += 1;
      }
    }
    if (picked.length === 0) {
      setFileError('僅支援圖片（JPG、PNG、WEBP、HEIC、GIF）、PDF 或語音檔案。');
      return;
    }
    const loaded: AttachmentItem[] = [];
    let problem =
      skippedUnsupported > 0
        ? '部分檔案格式不支援，僅支援圖片（JPG、PNG、WEBP、HEIC、GIF）、PDF 或語音檔案。'
        : '';
    for (const { file: f, mime } of picked) {
      if (f.size > MAX_FILE_BYTES) {
        problem = `「${f.name}」超過 5 MB 上限。`;
        continue;
      }
      try {
        loaded.push(await readFileAsAttachment(f, mime));
      } catch {
        problem = `讀不到「${f.name || '檔案'}」，請換一個檔案試試。`;
      }
    }
    if (loaded.length > 0) {
      const next = [...filesRef.current];
      for (const item of loaded) {
        if (next.length >= MAX_FILES) {
          problem = `最多附加 ${MAX_FILES} 個檔案。`;
          break;
        }
        if (next.reduce((n, a) => n + a.size, 0) + item.size > MAX_TOTAL_BYTES) {
          problem = '所有附件合計不能超過 10 MB。';
          break;
        }
        next.push(item);
      }
      updateFiles(next);
    }
    if (problem) setFileError(problem);
  }

  function cancelParse() {
    parseAbortRef.current?.abort();
  }

  async function parse(overrideFiles?: AttachmentItem[], overrideToken?: string, overrideText?: string) {
    if (busyRef.current) return;
    if (app.needLogin('使用 Mo 助理整理公告要先用 LINE 登入。', propSlot)) return;
    const token = overrideToken ?? tokenRef.current;
    const rawText = overrideText ?? textRef.current;
    if (rawText.length > MAX_CHARS) {
      setFailure(`太長了，請刪掉 ${rawText.length - MAX_CHARS} 個字。`);
      return;
    }
    const activeText = rawText.trim();
    const sendFiles = overrideFiles ?? filesRef.current;
    if (!activeText && sendFiles.length === 0) return;
    const activeConfigPending = Boolean(userId && configStatusRef.current !== 'ready');
    if (activeConfigPending) {
      setFailure('人機驗證還在載入，請稍等一下再試。');
      return;
    }
    if (siteKeyRef.current && !token) {
      setFailure('請先完成上方的人機驗證。');
      return;
    }
    const hadAudio = sendFiles.some((f) => f.mimeType.startsWith('audio/'));
    const abortController = new AbortController();
    parseAbortRef.current = abortController;
    busyRef.current = true;
    setBusy(true);
    setFailure('');
    setSaveError('');
    setVoiceError('');
    setAnswer(null);
    setLiveThoughts('');
    setThoughts('');
    if (!hadAudio) setTranscript('');
    let streamedThoughts = '';
    try {
      const reply = await parseAiStream(
        {
          text: activeText,
          turnstileToken: token || undefined,
          attachments: sendFiles.map((f) => ({ mimeType: f.mimeType, data: f.data })),
        },
        {
          signal: abortController.signal,
          onThought: (delta) => {
            streamedThoughts += delta;
            setLiveThoughts(streamedThoughts);
          },
          onThoughtReset: () => {
            streamedThoughts = '';
            setLiveThoughts('');
          },
        }
      );

      const finalThoughts = (reply.thoughts || streamedThoughts).trim();
      setThoughts(finalThoughts);

      const heard = reply.transcript?.trim() || '';
      if (heard) {
        setTranscript(heard);
        if (!activeText) {
          setText(heard);
          autoFilledTextRef.current = heard;
        }
      } else if (hadAudio) {
        setTranscript('');
      }
      if (hadAudio) {
        updateFiles(filesRef.current.filter((f) => !f.mimeType.startsWith('audio/')));
      }

      if (reply.action === 'injection_blocked') {
        setFailure('Mo 沒辦法處理這段文字，請確認內容只有課堂公告或問題。');
      } else if (reply.action === 'answer') {
        setAnswer({
          title: reply.detected_subject ? `關於 ${reply.detected_subject}` : 'Mo 的回答',
          body: reply.answer || reply.summary || '沒有找到相關資訊。',
        });
      } else if (reply.action === 'delete') {
        const ref = reply.summary?.trim();
        setAnswer({
          title: '網頁版不會自動刪除',
          body: ref
            ? `網頁版 Mo 目前不會直接刪除課表事項，請回到課表點該節手動刪除。\n（辨識對象：${ref}）`
            : '網頁版 Mo 目前不會直接刪除課表事項，請回到課表點該節手動刪除。',
        });
      } else {
        const tasks = reply.tasks ?? [];
        if (tasks.length === 0) {
          setFailure(reply.summary || 'Mo 在這段內容裡沒找到要登記的事項。');
        } else {
          setRows(toReviewRows(tasks, fallbackSlot, app.items));
        }
      }
    } catch (e) {
      const apiErr = e as ApiError;
      if (apiErr.code !== 'ABORTED') {
        setFailure(explain(e));
      }
    } finally {
      if (parseAbortRef.current === abortController) {
        parseAbortRef.current = null;
      }
      busyRef.current = false;
      setBusy(false);
      setToken('');
      const id = widgetId.current;
      if (id && window.turnstile) {
        try {
          window.turnstile.reset(id);
        } catch {
          // Reset failure is harmless; the widget lifecycle effect will recover it.
        }
      }
    }
  }

  async function addSelected(chosen: ReviewRow[]) {
    if (chosen.length === 0) return;
    setSaving(true);
    setSaveError('');
    app.setUndo(null);
    const now = Date.now();
    const author = app.user
      ? {
          userId: app.user.userId,
          name: app.user.displayName,
          displayName: app.user.displayName,
          pictureUrl: app.user.pictureUrl,
          seatNumber: app.user.seatNumber,
        }
      : undefined;
    const { ok, error: saveErr } = await app.changeItems((store) => {
      chosen.forEach((r, i) => {
        const key = fullKey(r.week, r.period, r.day);
        const trimmedDetail = r.detail.trim().slice(0, 4000);
        const item: Item = {
          text: storedText(r.words, r.category),
          category: r.category,
          done: false,
          ...(trimmedDetail ? { detail: trimmedDetail } : {}),
          createdAt: new Date(now + i).toISOString(),
          ...(author ? { author } : {}),
        };
        store[key] = [...(store[key] ?? []), item];
      });
      return store;
    });
    setSaving(false);
    if (ok) {
      const points = chosen.reduce((sum, row) => sum + pointsForCategory(row.category), 0);
      const sameCategory = chosen.every((row) => row.category === chosen[0].category);
      celebrateContribution({
        kind: 'add',
        points,
        count: chosen.length,
        ...(sameCategory ? { label: CATEGORY_LABEL[chosen[0].category] } : {}),
      });
      setAdded(chosen.length);
      setRows(null);
      setText('');
      setTranscript('');
      setThoughts('');
      setLiveThoughts('');
      setSaveError('');
      setAnswer(null);
      setFailure('');
      autoFilledTextRef.current = '';
      updateFiles([]);
    } else {
      setSaveError(`沒有加入：${saveErr || '請再試一次。'}`);
    }
  }

  if (added > 0 && !rows) {
    return (
      <div className="key-list">
        {onSay ? (
          <Link href="/" className="key is-main is-big">
            {'看課表'}
          </Link>
        ) : (
          <p className="fact">{words}</p>
        )}
        <button
          type="button"
          className="key is-big"
          onClick={() => {
            setAdded(0);
            setThoughts('');
            setLiveThoughts('');
            setSaveError('');
            setAnswer(null);
            setFailure('');
          }}
        >
          {'再貼一則'}
        </button>
      </div>
    );
  }

  if (rows) {
    return (
      <div className="mo-form">
        {thoughts && (
          <details className="mo-thoughts">
            <summary>
              <Icon name="glow" />
              <span>{'查看思考過程'}</span>
              <span className="mo-thoughts-chevron" aria-hidden="true">
                <Icon name="chevronRight" />
              </span>
            </summary>
            <div className="mo-thoughts-body">{renderThoughtsText(thoughts)}</div>
          </details>
        )}
        <TaskReview
          initialRows={rows}
          fallbackSlot={fallbackSlot}
          transcript={transcript}
          backLabel="重新貼"
          onBack={() => {
            setRows(null);
            setSaveError('');
            setThoughts('');
            setLiveThoughts('');
          }}
          onSubmit={addSelected}
          busy={saving}
          disabled={!app.online}
          error={saveError}
        />
      </div>
    );
  }

  const tooLong = text.length > MAX_CHARS;
  let blockedLabel = '先驗證';
  if (configFailed) blockedLabel = '驗證失敗';
  else if (configPending) blockedLabel = '驗證中…';
  else if (widgetFailed) blockedLabel = '驗證沒過';
  else if (turnstileLoading) blockedLabel = '驗證中…';

  return (
    <form
      className={`mo-form${dragging ? ' is-drag' : ''}`}
      onSubmit={(e) => {
        e.preventDefault();
        void parse();
      }}
      onDragOver={(e) => {
        e.preventDefault();
        setDragging(true);
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={(e) => {
        e.preventDefault();
        setDragging(false);
        void addFiles(e.dataTransfer.files);
      }}
    >
      <textarea
        className="input"
        rows={5}
        aria-label="老師的公告或問題"
        value={text}
        onChange={(e) => setText(e.target.value)}
        onPaste={(e) => {
          const pastedFiles = Array.from(e.clipboardData?.files ?? []);
          if (pastedFiles.length > 0) {
            e.preventDefault();
            void addFiles(pastedFiles);
          }
        }}
        placeholder="貼上公告、問課表，或點右邊麥克風直接說"
      />
      {tooLong && <p className="inline-error">{`太長了，請刪掉 ${text.length - MAX_CHARS} 個字。`}</p>}
      {recording && (
        <div className="mo-recording" role="status" aria-live="polite">
          <div className="mo-rec-head">
            <span className="mo-rec-dot" aria-hidden="true" />
            <span className="mo-rec-time">{`正在錄音 ${formatRecordTime(recordSec)}`}</span>
            <button type="button" className="link-button" onClick={() => finishRecording(true)}>
              {'取消'}
            </button>
            <button type="button" className="link-button" onClick={() => finishRecording(false)}>
              {'完成'}
            </button>
          </div>
          {!reducedMotion && <canvas ref={waveCanvasRef} className="mo-waveform-canvas" aria-hidden="true" />}
        </div>
      )}
      {voiceError && <p className="inline-error" role="alert">{voiceError}</p>}
      {files.length > 0 && (
        <ul className="list">
          {files.map((f, i) => (
            <li key={i}>
              <Icon name={f.mimeType.startsWith('audio/') ? 'mic' : f.mimeType === 'application/pdf' ? 'file' : 'image'} />
              <span className="board-name">{f.name}</span>
              <button
                type="button"
                className="list-tool"
                onClick={() => removeFile(i)}
                aria-label={`拿掉 ${f.name}`}
              >
                <Icon name="close" />
              </button>
            </li>
          ))}
        </ul>
      )}
      {fileError && <p className="inline-error">{fileError}</p>}
      {userId && siteKey && (
        <div ref={widget} className="turnstile" />
      )}
      {configFailed && (
        <div className="inline-error" role="alert">
          <Icon name="warning" />
          <span>{configError || '人機驗證設定載入失敗，請再試一次。'}</span>
          <button type="button" className="link-button" onClick={() => setConfigAttempt((n) => n + 1)}>
            {'重新載入'}
          </button>
        </div>
      )}
      {userId && siteKey && widgetFailed && (
        <div className="inline-error" role="alert">
          <Icon name="warning" />
          <span>{widgetError || '人機驗證暫時無法使用，請重試。'}</span>
          <button type="button" className="link-button" onClick={() => setWidgetAttempt((n) => n + 1)}>
            {'重新驗證'}
          </button>
        </div>
      )}

      {busy ? (
        <MoThinking
          thoughts={liveThoughts}
          onCancel={cancelParse}
          steps={
            files.some((f) => f.mimeType.startsWith('audio/'))
              ? MO_VOICE_STEPS
              : files.length > 0
                ? MO_FILE_STEPS
                : MO_TEXT_STEPS
          }
        />
      ) : (
        <div className="add-line is-three">
          <button
            type="submit"
            className="key is-main is-big"
            disabled={recording || tooLong || (!text.trim() && files.length === 0) || !app.online || verificationBlocked}
          >
            {verificationBlocked ? blockedLabel : '交給 Mo'}
          </button>
          <button
            type="button"
            className={`key add-key${recording ? ' is-recording' : ''}`}
            disabled={!app.online}
            aria-pressed={recording}
            aria-label={recording ? '停止錄音' : '語音輸入'}
            onClick={() => {
              if (recording) finishRecording(false);
              else void startRecording();
            }}
          >
            <Icon name={recording ? 'stop' : 'mic'} />
          </button>
          <label className={`key add-key${files.length >= MAX_FILES ? ' is-over' : ''}`}>
            <Icon name="image" />
            <span className="visually-hidden">{'加照片或 PDF'}</span>
            <input
              type="file"
              accept="image/*,application/pdf"
              multiple
              className="visually-hidden"
              disabled={recording || files.length >= MAX_FILES}
              onChange={(e) => {
                void addFiles(e.target.files);
                e.target.value = '';
              }}
            />
          </label>
        </div>
      )}

      {transcript && !busy && !recording && (
        <div className="mo-transcript" role="status">
          <Icon name="mic" />
          <div className="mo-transcript-body">
            <span>{'語音辨識內容'}</span>
            <p>{transcript}</p>
          </div>
        </div>
      )}

      {thoughts && !busy && (
        <details className="mo-thoughts">
          <summary>
            <Icon name="glow" />
            <span>{'查看思考過程'}</span>
            <span className="mo-thoughts-chevron" aria-hidden="true">
              <Icon name="chevronRight" />
            </span>
          </summary>
          <div className="mo-thoughts-body">{renderThoughtsText(thoughts)}</div>
        </details>
      )}

      {answer && !busy && (
        <div className="answer" role="status">
          <strong>{answer.title}</strong>
          <p>
            <RichText text={answer.body} />
          </p>
        </div>
      )}

      {failure && (
        <div className="inline-error" role="alert">
          <Icon name="warning" />
          <span>{failure}</span>
          {onFallback && (
            <button type="button" className="link-button" onClick={() => onFallback(text)}>
              {'改成自己輸入'}
            </button>
          )}
        </div>
      )}
    </form>
  );
}
