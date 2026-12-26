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

type AttachmentItem = AiAttachment & { name: string; size: number };

const ALLOWED_SET = new Set<string>(ALLOWED_ATTACHMENT_MIMES);

function readFileAsAttachment(file: File): Promise<AttachmentItem> {
  return new Promise<AttachmentItem>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const url = String(reader.result);
      resolve({
        name: file.name || '貼上的檔案',
        mimeType: (file.type || 'image/png') as AiAttachment['mimeType'],
        data: url.slice(url.indexOf(',') + 1),
        size: file.size,
      });
    };
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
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
  const fallbackSlot = useMemo<Slot>(() => {
    if (propSlot) return propSlot;
    const now = new Date();
    const next = nextSchoolDay(now);
    return {
      week: homeWeek(now),
      day: schoolDayOf(next) ?? 1,
      period: OTHER_PERIOD,
    };
  }, [propSlot]);

  const [text, setText] = useState('');
  const [files, setFiles] = useState<AttachmentItem[]>([]);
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
  const widget = useRef<HTMLDivElement>(null);
  const widgetId = useRef<string | null>(null);

  const words = busy ? '我想一下…' : rows ? `找到 ${rows.length} 件` : added > 0 ? `加好 ${added} 件了` : '老師說了什麼？';
  useEffect(() => onSay?.(words), [onSay, words]);
  useEffect(() => onThinking?.(busy), [onThinking, busy]);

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

  async function addFiles(list: Iterable<File> | null) {
    setFileError('');
    if (!list) return;
    const picked = Array.from(list).filter((f) => ALLOWED_SET.has(f.type));
    if (picked.length === 0) {
      setFileError('僅支援圖片（JPG、PNG、WEBP、HEIC、GIF）或 PDF 檔案。');
      return;
    }
    const next = [...files];
    for (const f of picked) {
      if (next.length >= MAX_FILES) {
        setFileError(`最多附加 ${MAX_FILES} 個檔案。`);
        break;
      }
      if (f.size > MAX_FILE_BYTES) {
        setFileError(`「${f.name}」超過 5 MB 上限。`);
        continue;
      }
      if (next.reduce((n, a) => n + a.size, 0) + f.size > MAX_TOTAL_BYTES) {
        setFileError('所有附件合計不能超過 10 MB。');
        break;
      }
      next.push(await readFileAsAttachment(f));
    }
    setFiles(next);
  }

  async function parse() {
    if (app.needLogin('使用 Mo 助理整理公告要先用 LINE 登入。', propSlot)) return;
    if (configPending) {
      setFailure('人機驗證還在載入，請稍等一下再試。');
      return;
    }
    if (siteKey && !token) {
      setFailure('請先完成上方的人機驗證。');
      return;
    }
    setBusy(true);
    setFailure('');
    setAnswer(null);
    try {
      const reply = await api<AiParseResponse>('/api/ai/parse', {
        method: 'POST',
        body: {
          text: text.trim(),
          turnstileToken: token || undefined,
          attachments: files.map((f) => ({ mimeType: f.mimeType, data: f.data })),
        },
      });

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
      setFiles([]);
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
        placeholder="貼上公告，或問我課表"
      />
      {tooLong && <p className="inline-error">{`太長了，請刪掉 ${text.length - MAX_CHARS} 個字。`}</p>}
      {files.length > 0 && (
        <ul className="list">
          {files.map((f, i) => (
            <li key={i}>
              <Icon name={f.mimeType === 'application/pdf' ? 'file' : 'image'} />
              <span className="board-name">{f.name}</span>
              <button
                type="button"
                className="list-tool"
                onClick={() => setFiles(files.filter((_, j) => j !== i))}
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

      <div className="add-line">
        <button
          type="submit"
          className="key is-main is-big"
          disabled={busy || tooLong || (!text.trim() && files.length === 0) || !app.online || verificationBlocked}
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
        <label className={`key add-key${files.length >= MAX_FILES ? ' is-over' : ''}`}>
          <Icon name="image" />
          <span className="visually-hidden">{'加照片或 PDF'}</span>
          <input
            type="file"
            accept="image/*,application/pdf"
            multiple
            className="visually-hidden"
            disabled={busy || files.length >= MAX_FILES}
            onChange={(e) => {
              void addFiles(e.target.files);
              e.target.value = '';
            }}
          />
        </label>
      </div>

      {busy && <MoThinking steps={files.length > 0 ? MO_FILE_STEPS : MO_TEXT_STEPS} />}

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
