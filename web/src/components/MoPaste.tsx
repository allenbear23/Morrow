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
import { MoFace } from './MoFace';
import { TaskReview, toReviewRows, type ReviewRow } from './TaskReview';

const MO_FACE_SIZE = 44;

const MAX_CHARS = 500;
const MAX_FILES = 3;
const MAX_FILE_BYTES = 5 * 1024 * 1024;
const MAX_TOTAL_BYTES = 10 * 1024 * 1024;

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
  standalone = false,
}: {
  slot?: Slot;
  onFallback?: (text: string) => void;
  standalone?: boolean;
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
    const ok = await app.changeItems((store) => {
      chosen.forEach((r, i) => {
        const key = fullKey(r.week, r.period, r.day);
        const item: Item = {
          text: storedText(r.words, r.category),
          category: r.category,
          done: false,
          createdAt: new Date(now + i).toISOString(),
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
      setSaveError(`沒有加入：${app.itemsError || '請再試一次。'}`);
    }
  }

  if (added > 0 && !rows) {
    return (
      <div className={standalone ? 'mo-workspace glass' : 'mo'}>
        <div className="done-note">
          <Icon name="checkCircle" filled />
          <p>{`已將 ${added} 件事項加入課表。`}</p>
        </div>
        <div className="button-row">
          <button type="button" className="button" onClick={() => setAdded(0)}>
            {'再整理一則'}
          </button>
          {standalone && (
            <Link href="/" className="button primary">
              {'去課表看看'}
            </Link>
          )}
        </div>
      </div>
    );
  }

  if (rows) {
    return (
      <div className={standalone ? 'mo-workspace glass' : undefined}>
        <TaskReview
          initialRows={rows}
          fallbackSlot={fallbackSlot}
          backLabel="回到貼上的內容"
          onBack={() => setRows(null)}
          onSubmit={addSelected}
          busy={saving}
          disabled={!app.online}
          error={saveError}
        />
      </div>
    );
  }

  const tooLong = text.length > MAX_CHARS;
  let blockedLabel = '請先完成上面的驗證';
  if (configFailed) blockedLabel = '人機驗證設定載入失敗';
  else if (configPending) blockedLabel = '正在載入人機驗證…';
  else if (widgetFailed) blockedLabel = '人機驗證發生錯誤';
  else if (turnstileLoading) blockedLabel = '人機驗證載入中…';

  return (
    <div className={standalone ? 'mo-workspace glass' : 'mo'}>
      <p className="mo-intro">
        <MoFace size={MO_FACE_SIZE} />
        <span>{'貼上老師公告、截圖或 PDF 聯絡簿，也能直接向 Mo 問課表問題。'}</span>
      </p>

      <div
        className={`mo-dropzone${dragging ? ' is-drag' : ''}`}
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
        <label className="field">
          <span className="field-label">
            <span>{'文字公告或問題'}</span>
            <span className={`field-count${tooLong ? ' is-over' : ''}`}>
              {`${text.length} / ${MAX_CHARS}`}
            </span>
          </span>
          <textarea
            className="input"
            rows={standalone ? 6 : 5}
            value={text}
            onChange={(e) => setText(e.target.value)}
            onPaste={(e) => {
              const pastedFiles = Array.from(e.clipboardData?.files ?? []);
              if (pastedFiles.length > 0) {
                e.preventDefault();
                void addFiles(pastedFiles);
              }
            }}
            placeholder="貼上公告文字（或直接按 Cmd/Ctrl + V 貼上截圖），也可以問「下週二有什麼課？」"
          />
        </label>

        <div className="attachments">
          {files.map((f, i) => (
            <span key={i} className="attachment">
              <Icon name={f.mimeType === 'application/pdf' ? 'file' : 'image'} />
              <span>{f.name}</span>
              <button
                type="button"
                className="icon-button small"
                onClick={() => setFiles(files.filter((_, j) => j !== i))}
                aria-label={`拿掉 ${f.name}`}
              >
                <Icon name="close" />
              </button>
            </span>
          ))}
          {files.length < MAX_FILES && (
            <label className="button">
              <Icon name="image" />
              <span>{'加照片或 PDF'}</span>
              <input
                type="file"
                accept="image/*,application/pdf"
                multiple
                className="visually-hidden"
                onChange={(e) => {
                  void addFiles(e.target.files);
                  e.target.value = '';
                }}
              />
            </label>
          )}
        </div>
        <p className="hint">{'支援拖曳或剪貼簿貼上圖片、PDF（最多 3 個檔案，單檔 5 MB 以內）。'}</p>
      </div>

      {fileError && <p className="inline-error">{fileError}</p>}
      {userId && turnstileLoading && (
        <p className="hint" role="status">
          {'正在載入人機驗證…'}
        </p>
      )}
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

      <button
        type="button"
        className="button primary wide"
        disabled={busy || tooLong || (!text.trim() && files.length === 0) || !app.online || verificationBlocked}
        onClick={() => void parse()}
      >
        {busy ? 'Mo 整理中…' : verificationBlocked ? blockedLabel : '請 Mo 整理'}
      </button>

      {answer && (
        <div className="mo-answer-card" role="status">
          <strong>{answer.title}</strong>
          <p>{answer.body}</p>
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
    </div>
  );
}
