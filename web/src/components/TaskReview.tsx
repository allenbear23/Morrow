'use client';

import type { AiParsedTask } from '@shared/contracts';
import { useEffect, useRef, useState } from 'react';
import { clampWeek, dateKeyOf, fullKey } from '../lib/dates';
import { categoryOf, cleanText, isDuplicate, storedText, type Category, type ItemStore } from '../lib/items';
import {
  ALL_PERIODS,
  CATEGORY_LABELS,
  DAY_NAMES,
  DAY_SHORT,
  DAYS,
  OTHER_PERIOD,
  PERIOD_NAME,
  TOTAL_WEEKS,
  subjectFor,
  type Day,
  type Period,
} from '../lib/school';
import type { Slot } from '../lib/store';
import { CategoryPicker, InlineError } from './Controls';
import { Icon } from './Icon';
import { Sheet } from './Sheet';

export interface ReviewRow {
  id: number;
  selected: boolean;
  words: string;
  detail: string;
  category: Category;
  week: number;
  day: Day;
  period: Period;
  duplicate: boolean;
}

export type RawParsedTask = Partial<AiParsedTask> & {
  week_num?: number | null;
  task_text?: string;
};

export function toReviewRows(tasks: readonly RawParsedTask[], fallbackSlot: Slot, items: ItemStore): ReviewRow[] {
  return tasks.map((t, i) => {
    const parts = (t.slot_key ?? '').split('-').map(Number);
    const pCandidate = t.period ?? parts[0] ?? fallbackSlot.period;
    const period: Period = (ALL_PERIODS as readonly number[]).includes(pCandidate)
      ? (pCandidate as Period)
      : fallbackSlot.period;
    const dCandidate = t.day_of_week ?? parts[1] ?? fallbackSlot.day;
    const day: Day = (DAYS as readonly number[]).includes(dCandidate) ? (dCandidate as Day) : fallbackSlot.day;
    const week = clampWeek(Number(t.week_num ?? t.week) || fallbackSlot.week);
    const words = cleanText(t.task_text || t.content || t.text || '');
    const detail = typeof t.detail === 'string' ? t.detail.trim() : '';
    const category = categoryOf({ category: t.category, text: words });
    const duplicate = isDuplicate(words, items[fullKey(week, period, day)] ?? []);
    return { id: i + 1, selected: !duplicate, words, detail, category, week, day, period, duplicate };
  });
}

export const MAX_REVIEW_WORDS_CHARS = 190;

export function reviewRowToAiTask(row: ReviewRow): AiParsedTask {
  const date = dateKeyOf(row.week, row.day);
  const subject = row.period === OTHER_PERIOD ? '其他事項' : subjectFor(row.week, row.day, row.period).full;
  const content = row.words.trim().slice(0, MAX_REVIEW_WORDS_CHARS);
  const detail = row.detail.trim().slice(0, 4000);
  return {
    date,
    week: row.week,
    day_of_week: row.day,
    day_name: DAY_NAMES[row.day] ?? '週一',
    period: row.period,
    period_name: PERIOD_NAME[row.period],
    subject,
    slot_key: `${row.period}-${row.day}`,
    category: row.category,
    category_tag: `[${CATEGORY_LABELS[row.category]}]`,
    content,
    text: storedText(content, row.category).slice(0, 200),
    ...(detail ? { detail } : {}),
  };
}

const WEEK_NUMBERS = Array.from({ length: TOTAL_WEEKS }, (_, i) => i + 1);

export function TaskReview({
  initialRows,
  fallbackSlot,
  transcript,
  backLabel,
  onBack,
  backDisabled = false,
  onSubmit,
  busy = false,
  disabled = false,
  error = '',
  onRetry,
}: {
  initialRows: ReviewRow[];
  fallbackSlot: Slot;
  transcript?: string;
  backLabel?: string;
  onBack?: () => void;
  backDisabled?: boolean;
  onSubmit: (chosen: ReviewRow[]) => Promise<void>;
  busy?: boolean;
  disabled?: boolean;
  error?: string;
  onRetry?: () => void;
}) {
  const [rows, setRows] = useState<ReviewRow[]>(initialRows);
  const [editing, setEditing] = useState<ReviewRow | null>(null);
  const touchedIds = useRef<Set<number>>(new Set());

  useEffect(() => {
    const incoming = new Map(initialRows.map((row) => [row.id, row]));
    setRows((prev) =>
      prev.map((row) => {
        const next = incoming.get(row.id);
        if (!next || touchedIds.current.has(row.id)) return row;
        if (row.duplicate === next.duplicate) return row;
        return { ...row, duplicate: next.duplicate, selected: !next.duplicate };
      })
    );
  }, [initialRows]);

  const chosen = rows.filter((r) => r.selected && r.words.trim().length > 0);
  const keep = (row: ReviewRow) => {
    touchedIds.current.add(row.id);
    setRows((prev) => (prev.some((r) => r.id === row.id) ? prev.map((r) => (r.id === row.id ? row : r)) : [...prev, row]));
  };

  return (
    <div className="review">
      {transcript && (
        <div className="mo-transcript" role="status">
          <Icon name="mic" />
          <div className="mo-transcript-body">
            <span>{'語音辨識內容'}</span>
            <p>{transcript}</p>
          </div>
        </div>
      )}
      <ul className="list">
        {rows.map((r) => {
          const notePreview = r.detail.split('\n').find((l) => l.trim().length > 0)?.trim() ?? '';
          return (
            <li key={r.id}>
              <label className="check">
                <input type="checkbox" checked={r.selected} onChange={() => keep({ ...r, selected: !r.selected })} />
                <span className="visually-hidden">{`加入${r.words}`}</span>
              </label>
              <button
                type="button"
                className={`list-main${notePreview ? ' is-two' : ''}`}
                onClick={() => setEditing(r)}
              >
                <span>
                  {r.words}
                  {r.duplicate && <span className="tag">{'已經有了'}</span>}
                </span>
                {notePreview && <span className="detail-sub">{notePreview}</span>}
              </button>
              <span className={`tag cat-${r.category}`}>{placeOf(r)}</span>
            </li>
          );
        })}
      </ul>
      {error && <InlineError message={error} onRetry={onRetry} />}
      <button
        type="button"
        className="key is-main is-big"
        disabled={chosen.length === 0 || busy || disabled}
        onClick={() => void onSubmit(chosen)}
      >
        {busy ? '儲存中…' : `加入 ${chosen.length} 件`}
      </button>
      <div className="button-row">
        {onBack && backLabel && (
          <button type="button" className="key" onClick={onBack} disabled={busy || backDisabled}>
            {backLabel}
          </button>
        )}
        <button
          type="button"
          className="key"
          disabled={busy}
          onClick={() =>
            setEditing({ id: Date.now(), selected: true, words: '', detail: '', category: 'other', ...fallbackSlot, duplicate: false })
          }
        >
          {'再加一筆'}
        </button>
      </div>
      {editing && (
        <RowSheet
          row={editing}
          onClose={() => setEditing(null)}
          onSave={keep}
          onRemove={rows.some((r) => r.id === editing.id) ? () => setRows((prev) => prev.filter((r) => r.id !== editing.id)) : undefined}
        />
      )}
    </div>
  );
}

/** The day and the lesson, as short as they can be: the date and the subject. */
function placeOf(row: ReviewRow): string {
  const [, month, day] = dateKeyOf(row.week, row.day).split('-').map(Number);
  return `${month}.${day} ${row.period === OTHER_PERIOD ? '其他' : subjectFor(row.week, row.day, row.period).short}`;
}

function RowSheet({ row, onClose, onSave, onRemove }: {
  row: ReviewRow;
  onClose: () => void;
  onSave: (row: ReviewRow) => void;
  onRemove?: () => void;
}) {
  const [draft, setDraft] = useState(row);
  const change = (patch: Partial<ReviewRow>) => setDraft((d) => ({ ...d, ...patch }));

  return (
    <Sheet title={onRemove ? '改一下' : '再加一筆'} onClose={onClose}>
      <div className="edit">
        <CategoryPicker value={draft.category} onChange={(category) => change({ category })} />
        <input
          className="input"
          value={draft.words}
          onChange={(e) => change({ words: e.target.value })}
          aria-label="事項內容"
          placeholder="寫下內容"
          maxLength={MAX_REVIEW_WORDS_CHARS}
        />
        <textarea
          className="input"
          rows={3}
          value={draft.detail}
          onChange={(e) => change({ detail: e.target.value })}
          aria-label="備註"
          placeholder="備註（範圍、頁數、繳交方式等，選填）"
          maxLength={3500}
        />
        <div className="review-slot">
          <select className="input" value={draft.week} onChange={(e) => change({ week: clampWeek(Number(e.target.value)) })} aria-label="週次">
            {WEEK_NUMBERS.map((w) => <option key={w} value={w}>{`第 ${w} 週`}</option>)}
          </select>
          <select className="input" value={draft.day} onChange={(e) => change({ day: Number(e.target.value) as Day })} aria-label="星期">
            {DAYS.map((d) => <option key={d} value={d}>{`星期${DAY_SHORT[d]}`}</option>)}
          </select>
          <select className="input" value={draft.period} onChange={(e) => change({ period: Number(e.target.value) as Period })} aria-label="節次">
            {ALL_PERIODS.map((p) => (
              <option key={p} value={p}>
                {p === OTHER_PERIOD ? '其他事項' : `第 ${p} 節 ${subjectFor(draft.week, draft.day, p).short}`}
              </option>
            ))}
          </select>
        </div>
        <div className="button-row">
          {onRemove && (
            <button type="button" className="key" onClick={() => { onRemove(); onClose(); }}>
              {'拿掉'}
            </button>
          )}
          <button
            type="button"
            className="key is-main"
            disabled={!draft.words.trim()}
            onClick={() => { onSave({ ...draft, duplicate: false }); onClose(); }}
          >
            {'存好'}
          </button>
        </div>
      </div>
    </Sheet>
  );
}
