'use client';

import type { AiAttachment, AiParseResponse } from '@shared/contracts';
import { ALLOWED_ATTACHMENT_MIMES } from '@shared/school';
import Link from 'next/link';
import { useEffect, useMemo, useRef, useState } from 'react';
import { api, ApiError } from '../lib/api';
import { publicConfig } from '../lib/auth';
import { fullKey, homeWeek, nextSchoolDay, schoolDayOf } from '../lib/dates';
import { storedText, type Item } from '../lib/items';
import { OTHER_PERIOD } from '../lib/school';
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
const TURNSTILE_SDK = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';

type Turnstile = {
  render(
    el: HTMLElement,
    o: { sitekey: string; callback: (t: string) => void; 'expired-callback': () => void; language?: string }
  ): string;
  reset(id: string): void;
};
declare global {
  interface Window {
    turnstile?: Turnstile;
  }
}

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

  useEffect(() => {
    if (!app.user || rows) return;
    let cancelled = false;
    void (async () => {
      const config = await publicConfig().catch(() => null);
      if (!config || cancelled) return;
      const key = config.turnstileSiteKey.trim();
      setSiteKey(key);
      if (!key) return;
      if (!document.querySelector(`script[src="${TURNSTILE_SDK}"]`)) {
        const s = document.createElement('script');
        s.src = TURNSTILE_SDK;
        s.async = true;
        document.head.appendChild(s);
      }
      const start = Date.now();
      while (!window.turnstile && Date.now() - start < 8000) {
        await new Promise((r) => setTimeout(r, 150));
      }
      if (cancelled || !window.turnstile || !widget.current || widgetId.current) return;
      widgetId.current = window.turnstile.render(widget.current, {
        sitekey: key,
        language: 'zh-tw',
        callback: (t) => setToken(t),
        'expired-callback': () => setToken(''),
      });
    })();
    return () => {
      cancelled = true;
    };
  }, [app.user, rows]);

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
      if (widgetId.current && window.turnstile) window.turnstile.reset(widgetId.current);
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
            <Link href="/timetable/" className="button primary">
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
  const needTurnstile = Boolean(app.user && siteKey && !token);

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
      {app.user && siteKey && <div ref={widget} className="turnstile" />}

      <button
        type="button"
        className="button primary wide"
        disabled={busy || tooLong || (!text.trim() && files.length === 0) || !app.online || needTurnstile}
        onClick={() => void parse()}
      >
        {busy ? 'Mo 整理中…' : needTurnstile ? '請先完成上面的驗證' : '請 Mo 整理'}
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
