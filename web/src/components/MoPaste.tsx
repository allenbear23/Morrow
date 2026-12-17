'use client';

import { useEffect, useRef, useState } from 'react';
import { api, ApiError } from '../lib/api';
import { publicConfig } from '../lib/auth';
import { clampWeek, fullKey } from '../lib/dates';
import { categoryOf, cleanText, isDuplicate, storedText, type Category, type Item } from '../lib/items';
import { ALL_PERIODS, DAY_SHORT, DAYS, OTHER_PERIOD, subjectFor, type Day } from '../lib/school';
import { useApp, type Slot } from '../lib/store';
import { Icon } from './Icon';
import { CategoryPicker, InlineError } from './Controls';
import { MoFace } from './MoFace';

const MO_FACE_SIZE = 40;

// Limits the server checks for the paste (server/index.js and server/aiParser.js).
const MAX_CHARS = 500;
const MAX_FILES = 3;
const MAX_FILE_BYTES = 5 * 1024 * 1024;
const MAX_TOTAL_BYTES = 10 * 1024 * 1024;
const TURNSTILE_SDK = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';

type Turnstile = {
  render(el: HTMLElement, o: { sitekey: string; callback: (t: string) => void; 'expired-callback': () => void; language?: string }): string;
  reset(id: string): void;
};
declare global { interface Window { turnstile?: Turnstile } }

type Attachment = { name: string; mimeType: string; data: string; size: number };

type ParsedTask = {
  week_num?: number | null; week?: number | null; slot_key?: string; day_of_week?: number; period?: number;
  category?: string; task_text?: string; content?: string; text?: string;
};

type Row = { id: number; selected: boolean; words: string; category: Category; week: number; day: Day; period: number; duplicate: boolean };

type Failure = { message: string };

function readFile(file: File) {
  return new Promise<Attachment>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const url = String(reader.result);
      resolve({ name: file.name, mimeType: file.type, data: url.slice(url.indexOf(',') + 1), size: file.size });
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

export function MoPaste({ slot, onFallback }: { slot: Slot; onFallback: (text: string) => void }) {
  const app = useApp();
  const [text, setText] = useState('');
  const [files, setFiles] = useState<Attachment[]>([]);
  const [fileError, setFileError] = useState('');
  const [token, setToken] = useState('');
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<Failure | null>(null);
  const [rows, setRows] = useState<Row[] | null>(null);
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
      if (!document.querySelector(`script[src="${TURNSTILE_SDK}"]`)) {
        const s = document.createElement('script');
        s.src = TURNSTILE_SDK; s.async = true;
        document.head.appendChild(s);
      }
      const start = Date.now();
      while (!window.turnstile && Date.now() - start < 8000) await new Promise((r) => setTimeout(r, 150));
      if (cancelled || !window.turnstile || !widget.current || widgetId.current) return;
      widgetId.current = window.turnstile.render(widget.current, {
        sitekey: config.turnstile_site_key, language: 'zh-tw',
        callback: (t) => setToken(t), 'expired-callback': () => setToken(''),
      });
    })();
    return () => { cancelled = true; };
  }, [app.user, rows]);

  async function addFiles(list: FileList | null) {
    setFileError('');
    if (!list) return;
    const picked = Array.from(list).filter((f) => f.type.startsWith('image/'));
    const next = [...files];
    for (const f of picked) {
      if (next.length >= MAX_FILES) { setFileError(`最多 ${MAX_FILES} 張照片。`); break; }
      if (f.size > MAX_FILE_BYTES) { setFileError(`「${f.name}」超過 5 MB。`); continue; }
      if (next.reduce((n, a) => n + a.size, 0) + f.size > MAX_TOTAL_BYTES) { setFileError('照片合計不能超過 10 MB。'); break; }
      next.push(await readFile(f));
    }
    setFiles(next);
  }

  async function parse() {
    if (app.needLogin('貼公告給 Mo 要先用 LINE 登入。', slot)) return;
    setBusy(true);
    setFailure(null);
    try {
      const reply = await api<{ tasks?: ParsedTask[]; action?: string }>('/api/ai/parse-tasks', {
        method: 'POST',
        body: { message: text, text, turnstileToken: token, attachments: files.map((f) => ({ mimeType: f.mimeType, data: f.data })) },
      });
      const tasks = reply.tasks ?? [];
      if (tasks.length === 0) {
        setFailure({ message: reply.action === 'injection_blocked' ? 'Mo 沒辦法處理這段文字。' : 'Mo 在這段公告裡沒找到要登記的事項。' });
      } else {
        setRows(tasks.map((t, i) => toRow(t, i, slot, app.items)));
      }
    } catch (e) {
      setFailure({ message: explain(e) });
    } finally {
      setBusy(false);
      setToken('');
      if (widgetId.current && window.turnstile) window.turnstile.reset(widgetId.current);
    }
  }

  async function addSelected() {
    if (!rows) return;
    const chosen = rows.filter((r) => r.selected && r.words.trim());
    if (chosen.length === 0) return;
    setSaveError('');
    app.setUndo(null);
    const now = Date.now();
    const ok = await app.changeItems((store) => {
      chosen.forEach((r, i) => {
        const key = fullKey(r.week, r.period, r.day);
        const item: Item = { text: storedText(r.words, r.category), category: r.category, done: false, createdAt: new Date(now + i).toISOString() };
        store[key] = [...(store[key] ?? []), item];
      });
      return store;
    });
    if (ok) { setAdded(chosen.length); setRows(null); setText(''); setFiles([]); }
    else setSaveError(`沒有加入：${app.itemsError || '請再試一次。'}`);
  }

  if (added > 0 && !rows) {
    return (
      <div className="done-note">
        <Icon name="checkCircle" filled />
        <p>已加入 {added} 件。</p>
        <button type="button" className="button" onClick={() => setAdded(0)}>再貼一則</button>
      </div>
    );
  }

  if (rows) {
    const count = rows.filter((r) => r.selected && r.words.trim()).length;
    const update = (id: number, patch: Partial<Row>) => setRows(rows.map((r) => (r.id === id ? { ...r, ...patch } : r)));
    return (
      <div className="mo-review">
        <p className="sheet-sub">Mo 整理出 {rows.length} 件，勾選要加入的，內容和節次都可以改。</p>
        <ul className="review">
          {rows.map((r) => (
            <li key={r.id} className={`review-row glass-inset${r.selected ? '' : ' is-off'}`}>
              <label className="check">
                <input type="checkbox" checked={r.selected} onChange={() => update(r.id, { selected: !r.selected })} />
                <span className="visually-hidden">加入這一件</span>
              </label>
              <div className="review-main">
                <input className="input" value={r.words} onChange={(e) => update(r.id, { words: e.target.value })} aria-label="事項內容" maxLength={200} />
                <CategoryPicker value={r.category} onChange={(c) => update(r.id, { category: c })} />
                <div className="review-slot">
                  <select value={r.day} onChange={(e) => update(r.id, { day: Number(e.target.value) as Day })} aria-label="星期">
                    {DAYS.map((d) => <option key={d} value={d}>星期{DAY_SHORT[d]}</option>)}
                  </select>
                  <select value={r.period} onChange={(e) => update(r.id, { period: Number(e.target.value) })} aria-label="節次">
                    {ALL_PERIODS.map((p) => (
                      <option key={p} value={p}>{p === OTHER_PERIOD ? '其他事項' : `第 ${p} 節・${subjectFor(r.week, r.day, p).short}`}</option>
                    ))}
                  </select>
                  <span className="review-week">第 {r.week} 週</span>
                </div>
                {r.duplicate && <p className="hint">這一節已經有人登記了一樣的事，所以先不勾。</p>}
              </div>
              <button type="button" className="icon-button" onClick={() => setRows(rows.filter((x) => x.id !== r.id))} aria-label="拿掉這一件">
                <Icon name="close" />
              </button>
            </li>
          ))}
        </ul>
        <button
          type="button"
          className="link-button"
          onClick={() => setRows([...rows, { id: Date.now(), selected: true, words: '', category: 'other', week: slot.week, day: slot.day, period: slot.period, duplicate: false }])}
        >
          <Icon name="plus" />再加一筆
        </button>
        <div className="button-row">
          <button type="button" className="button" onClick={() => setRows(null)}>回到貼上的文字</button>
          <button type="button" className="button primary" disabled={count === 0 || !app.online} onClick={() => void addSelected()}>加入 {count} 件</button>
        </div>
        {saveError && <InlineError message={saveError} onRetry={() => void addSelected()} />}
      </div>
    );
  }

  const tooLong = text.length > MAX_CHARS;
  return (
    <div className="mo">
      <p className="mo-intro"><MoFace size={MO_FACE_SIZE} />貼上老師的公告或聯絡簿照片，Mo 會幫你拆成一件一件。</p>
      <label className="field">
        <span className="field-label">老師的公告</span>
        <textarea
          className="input"
          rows={5}
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder="把 LINE 或聯絡簿上的公告貼在這裡，Mo 會整理成一件一件的事項。"
        />
        <span className={`field-count${tooLong ? ' is-over' : ''}`}>{text.length} / {MAX_CHARS}</span>
      </label>
      <div className="attachments">
        {files.map((f, i) => (
          <span key={i} className="attachment">
            <Icon name="image" />{f.name}
            <button type="button" className="icon-button small" onClick={() => setFiles(files.filter((_, j) => j !== i))} aria-label={`拿掉 ${f.name}`}>
              <Icon name="close" />
            </button>
          </span>
        ))}
        {files.length < MAX_FILES && (
          <label className="button">
            <Icon name="image" />加照片
            <input type="file" accept="image/*" multiple className="visually-hidden" onChange={(e) => void addFiles(e.target.files)} />
          </label>
        )}
      </div>
      {fileError && <p className="hint">{fileError}</p>}
      {app.user && <div ref={widget} className="turnstile" />}
      <button
        type="button"
        className="button primary wide"
        disabled={busy || tooLong || (!text.trim() && files.length === 0) || !app.online || (!!app.user && !token)}
        onClick={() => void parse()}
      >
        {busy ? 'Mo 整理中…' : app.user && !token ? '先完成上面的驗證' : '請 Mo 整理'}
      </button>
      {failure && (
        <div className="inline-error" role="alert">
          <Icon name="warning" />
          <span>{failure.message}</span>
          <button type="button" className="link-button" onClick={() => onFallback(text)}>改成自己輸入</button>
        </div>
      )}
    </div>
  );
}

function toRow(t: ParsedTask, i: number, slot: Slot, items: Record<string, Item[]>): Row {
  const [p, d] = (t.slot_key ?? '').split('-').map(Number);
  const period = (ALL_PERIODS as readonly number[]).includes(t.period ?? p) ? (t.period ?? p) : slot.period;
  const dayRaw = t.day_of_week ?? d;
  const day = (DAYS as readonly number[]).includes(dayRaw) ? (dayRaw as Day) : slot.day;
  const week = clampWeek(Number(t.week_num ?? t.week) || slot.week);
  const words = cleanText(t.task_text || t.content || t.text || '');
  const category = categoryOf({ category: t.category, text: words });
  const duplicate = isDuplicate(words, items[fullKey(week, period, day)] ?? []);
  return { id: i, selected: !duplicate, words, category, week, day, period, duplicate };
}
