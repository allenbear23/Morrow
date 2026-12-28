'use client';

import type { AiAttachment, AiParseResponse } from '@shared/contracts';
import { ALLOWED_ATTACHMENT_MIMES } from '@shared/school';
import Link from 'next/link';
import { useEffect, useMemo, useRef, useState } from 'react';
import { api, ApiError } from '../lib/api';
import { publicConfig } from '../lib/auth';
import { celebrateContribution } from '../lib/celebration';
import { loadTurnstileSdk, turnstileSdkFailureMessage } from '../lib/turnstile';
import { fullKey, homeWeek, nextSchoolDay, schoolDayOf } from '../lib/dates';
import { CATEGORY_LABEL, storedText, type Item } from '../lib/items';
import { OTHER_PERIOD, pointsForCategory } from '../lib/school';
import { useApp, type Slot } from '../lib/store';
import { useNow } from '../lib/useNow';
import { InlineError } from './Controls';
import { Icon } from './Icon';
import { MoThinking } from './MoThinking';
import { RichText } from './RichText';
import { TaskReview, toReviewRows, type ReviewRow } from './TaskReview';

const MAX_CHARS = 500;
const MAX_FILES = 3;
const MAX_FILE_BYTES = 5 * 1024 * 1024;
const MAX_TOTAL_BYTES = 10 * 1024 * 1024;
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

function normalizeMime(raw: string): string {
  return raw.split(';')[0]!.trim().toLowerCase();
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

function readFileAsAttachment(file: File): Promise<AttachmentItem> {
  return readBlobAsAttachment(file, file.name || '貼上的檔案', 'image/png');
}

function explain(e: unknown): string {
  const err = e as ApiError;
  if (err.status === 0) return '連不上伺服器，Mo 現在沒辦法整理。';
  if (err.status === 429) return 'Mo 這一分鐘整理太多次了，等一下再試，或改成自己輸入。';
  if (err.code === 'TURNSTILE_FAILED') return '人機驗證沒通過，請在上面重新完成驗證再試一次。';
  if (err.code === 'MISSING_API_KEY') return 'Mo 的 AI 金鑰還沒設定好，請管理員檢查。';
  if (/quota|額度|429|RESOURCE_EXHAUSTED/i.test(err.message)) return 'Mo 今天的 AI 額度用完了，改成自己輸入就可以加入。';
  return `Mo 整理不了：${err.message}`;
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
    const next = nextSchoolDay(now);
    return {
      week: homeWeek(now),
      day: schoolDayOf(next) ?? 1,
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
  const [voiceError, setVoiceError] = useState('');
  const [transcript, setTranscript] = useState('');
  const widget = useRef<HTMLDivElement>(null);
  const widgetId = useRef<string | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const waveRafRef = useRef<number>(0);
  const waveBarsRef = useRef<Array<HTMLSpanElement | null>>([]);
  const chunksRef = useRef<Blob[]>([]);
  const recordTimerRef = useRef<number | null>(null);
  const recordStartRef = useRef<number>(0);
  const cancelRecordRef = useRef<boolean>(false);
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
      analyser.fftSize = 64;
      analyser.smoothingTimeConstant = 0.72;
      source.connect(analyser);

      const bins = new Uint8Array(analyser.frequencyBinCount);
      const barCount = 24;
      const half = barCount / 2;
      let lastPaint = 0;

      const tick = (now: number) => {
        waveRafRef.current = window.requestAnimationFrame(tick);
        if (now - lastPaint < 32) return; // ~30fps cap for smooth low-CPU rendering
        lastPaint = now;
        analyser.getByteFrequencyData(bins);
        for (let i = 0; i < barCount; i++) {
          const el = waveBarsRef.current[i];
          if (!el) continue;
          // Mirror around center with natural speech frequency bins (1..14)
          const dist = Math.abs(i - (half - 0.5)) / half;
          const binIdx = Math.min(bins.length - 1, 1 + Math.floor(dist * 13));
          const raw = (bins[binIdx] ?? 0) / 255;
          const envelope = 1 - dist * 0.42;
          const level = Math.max(0.14, Math.min(1, 0.14 + Math.pow(raw, 0.82) * 0.96 * envelope));
          el.style.transform = `scaleY(${level.toFixed(3)})`;
        }
      };
      waveRafRef.current = window.requestAnimationFrame(tick);
    } catch {
      // Fallback: static CSS bars stay visible if AudioContext is blocked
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
    if (app.needLogin('使用 Mo 語音輸入要先用 LINE 登入。', propSlot)) return;
    setVoiceError('');
    setFailure('');
    setTranscript('');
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
            const nextFiles = [...withoutOldVoice.slice(0, MAX_FILES - 1), att];
            updateFiles(nextFiles);
            const latestSiteKey = siteKeyRef.current;
            const latestToken = tokenRef.current;
            const latestConfigPending = Boolean(userId && configStatusRef.current !== 'ready');
            // Auto-submit immediately if Turnstile is already ready so voice feels 1-tap.
            if (onlineRef.current && !latestConfigPending && !(latestSiteKey && !latestToken)) {
              void parse(nextFiles, latestToken, textRef.current);
            }
          })
          .catch(() => setVoiceError('語音處理失敗，請再試一次。'));
      };

      recordStartRef.current = Date.now();
      setRecordSec(0);
      setRecording(true);
      recorder.start(250);
      startWaveform(stream);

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
    const picked = Array.from(list).filter((f) => ALLOWED_SET.has(normalizeMime(f.type)));
    if (picked.length === 0) {
      setFileError('僅支援圖片（JPG、PNG、WEBP、HEIC、GIF）、PDF 或語音檔案。');
      return;
    }
    const loaded: AttachmentItem[] = [];
    let problem = '';
    for (const f of picked) {
      if (f.size > MAX_FILE_BYTES) {
        problem = `「${f.name}」超過 5 MB 上限。`;
        continue;
      }
      try {
        loaded.push(await readFileAsAttachment(f));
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

  async function parse(overrideFiles?: AttachmentItem[], overrideToken?: string, overrideText?: string) {
    if (app.needLogin('使用 Mo 助理整理公告要先用 LINE 登入。', propSlot)) return;
    const token = overrideToken ?? tokenRef.current;
    const activeText = (overrideText ?? textRef.current).trim();
    const activeConfigPending = Boolean(userId && configStatusRef.current !== 'ready');
    if (activeConfigPending) {
      setFailure('人機驗證還在載入，請稍等一下再試。');
      return;
    }
    if (siteKeyRef.current && !token) {
      setFailure('請先完成上方的人機驗證。');
      return;
    }
    const sendFiles = overrideFiles ?? filesRef.current;
    const hadAudio = sendFiles.some((f) => f.mimeType.startsWith('audio/'));
    setBusy(true);
    setFailure('');
    setVoiceError('');
    setAnswer(null);
    if (!hadAudio) setTranscript('');
    try {
      const reply = await api<AiParseResponse>('/api/ai/parse', {
        method: 'POST',
        body: {
          text: activeText,
          turnstileToken: token || undefined,
          attachments: sendFiles.map((f) => ({ mimeType: f.mimeType, data: f.data })),
        },
      });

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
        setAnswer({
          title: '刪除查詢結果',
          body: reply.summary || '如果需要刪除特定事項，請直接在課表該節取消或刪除。',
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
      setFailure(explain(e));
    } finally {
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
        const item: Item = {
          text: storedText(r.words, r.category),
          category: r.category,
          done: false,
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
        <button type="button" className="key is-big" onClick={() => setAdded(0)}>
          {'再貼一則'}
        </button>
      </div>
    );
  }

  if (rows) {
    return (
      <TaskReview
        initialRows={rows}
        fallbackSlot={fallbackSlot}
        transcript={transcript}
        backLabel="重新貼"
        onBack={() => setRows(null)}
        onSubmit={addSelected}
        busy={saving}
        disabled={!app.online}
        error={saveError}
      />
    );
  }

  const tooLong = text.length > MAX_CHARS;
  let blockedLabel = '先完成驗證';
  if (configFailed) blockedLabel = '驗證載入失敗';
  else if (configPending) blockedLabel = '載入驗證…';
  else if (widgetFailed) blockedLabel = '驗證沒過';
  else if (turnstileLoading) blockedLabel = '載入驗證…';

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
          <div className="mo-waveform" aria-hidden="true">
            {Array.from({ length: 24 }, (_, idx) => (
              <span
                key={idx}
                ref={(el) => {
                  waveBarsRef.current[idx] = el;
                }}
              />
            ))}
          </div>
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

      <div className="add-line is-three">
        <button
          type="submit"
          className="key is-main is-big"
          disabled={recording || busy || tooLong || (!text.trim() && files.length === 0) || !app.online || verificationBlocked}
        >
          {busy ? (
            <>
              <span className="mo-spinner" aria-hidden="true" />
              {'Mo 思考中…'}
            </>
          ) : verificationBlocked ? (
            blockedLabel
          ) : (
            '交給 Mo'
          )}
        </button>
        <button
          type="button"
          className={`key add-key${recording ? ' is-recording' : ''}`}
          disabled={busy || !app.online}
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
            disabled={recording || busy || files.length >= MAX_FILES}
            onChange={(e) => {
              void addFiles(e.target.files);
              e.target.value = '';
            }}
          />
        </label>
      </div>

      {busy && (
        <MoThinking
          steps={
            files.some((f) => f.mimeType.startsWith('audio/'))
              ? MO_VOICE_STEPS
              : files.length > 0
                ? MO_FILE_STEPS
                : MO_TEXT_STEPS
          }
        />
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
