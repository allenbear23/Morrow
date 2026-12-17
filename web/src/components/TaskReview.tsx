'use client';

import type { AiParsedTask } from '@shared/contracts';
import { useState } from 'react';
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

export interface ReviewRow {
  id: number;
  selected: boolean;
  words: string;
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
    const category = categoryOf({ category: t.category, text: words });
    const duplicate = isDuplicate(words, items[fullKey(week, period, day)] ?? []);
    return { id: i + 1, selected: !duplicate, words, category, week, day, period, duplicate };
  });
}

export function reviewRowToAiTask(row: ReviewRow): AiParsedTask {
  const date = dateKeyOf(row.week, row.day);
  const subject = row.period === OTHER_PERIOD ? '其他事項' : subjectFor(row.week, row.day, row.period).full;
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
    content: row.words.trim(),
    text: storedText(row.words, row.category),
  };
}

const WEEK_NUMBERS = Array.from({ length: TOTAL_WEEKS }, (_, i) => i + 1);

export function TaskReview({
  initialRows,
  fallbackSlot,
  summaryText,
  submitPrefix = '加入',
  backLabel,
  onBack,
  onSubmit,
  busy = false,
  disabled = false,
  error = '',
  onRetry,
}: {
  initialRows: ReviewRow[];
  fallbackSlot: Slot;
  summaryText?: string;
  submitPrefix?: string;
  backLabel?: string;
  onBack?: () => void;
  onSubmit: (chosen: ReviewRow[]) => Promise<void>;
  busy?: boolean;
  disabled?: boolean;
  error?: string;
  onRetry?: () => void;
}) {
  const [rows, setRows] = useState<ReviewRow[]>(initialRows);

  const chosen = rows.filter((r) => r.selected && r.words.trim().length > 0);
  const update = (id: number, patch: Partial<ReviewRow>) =>
    setRows((prev) => prev.map((r) => (r.id === id ? { ...r, ...patch } : r)));

  return (
    <div className="mo-review">
      <p className="sheet-sub">
        {summaryText || `Mo 整理出 ${rows.length} 件，勾選要加入的，內容、週次和節次都可以調整。`}
      </p>
      <ul className="review">
        {rows.map((r) => (
          <li key={r.id} className={`review-row glass-inset${r.selected ? '' : ' is-off'}`}>
            <label className="check">
              <input
                type="checkbox"
                checked={r.selected}
                onChange={() => update(r.id, { selected: !r.selected })}
              />
              <span className="visually-hidden">{'加入這一件'}</span>
            </label>
            <div className="review-main">
              <input
                className="input"
                value={r.words}
                onChange={(e) => update(r.id, { words: e.target.value })}
                aria-label="事項內容"
                maxLength={200}
              />
              <CategoryPicker value={r.category} onChange={(c) => update(r.id, { category: c })} />
              <div className="review-slot">
                <select
                  className="input"
                  value={r.week}
                  onChange={(e) => update(r.id, { week: clampWeek(Number(e.target.value)) })}
                  aria-label="週次"
                >
                  {WEEK_NUMBERS.map((w) => (
                    <option key={w} value={w}>
                      {`第 ${w} 週`}
                    </option>
                  ))}
                </select>
                <select
                  className="input"
                  value={r.day}
                  onChange={(e) => update(r.id, { day: Number(e.target.value) as Day })}
                  aria-label="星期"
                >
                  {DAYS.map((d) => (
                    <option key={d} value={d}>
                      {`星期${DAY_SHORT[d]}`}
                    </option>
                  ))}
                </select>
                <select
                  className="input"
                  value={r.period}
                  onChange={(e) => update(r.id, { period: Number(e.target.value) as Period })}
                  aria-label="節次"
                >
                  {ALL_PERIODS.map((p) => (
                    <option key={p} value={p}>
                      {p === OTHER_PERIOD ? '其他事項' : `第 ${p} 節・${subjectFor(r.week, r.day, p).short}`}
                    </option>
                  ))}
                </select>
              </div>
              {r.duplicate && <p className="hint">{'這一節已經有人登記了相似事項，因此先不勾選。'}</p>}
            </div>
            <button
              type="button"
              className="icon-button"
              onClick={() => setRows((prev) => prev.filter((x) => x.id !== r.id))}
              aria-label="拿掉這一件"
            >
              <Icon name="close" />
            </button>
          </li>
        ))}
      </ul>
      <button
        type="button"
        className="link-button"
        onClick={() =>
          setRows((prev) => [
            ...prev,
            {
              id: Date.now() + Math.floor(Math.random() * 1000),
              selected: true,
              words: '',
              category: 'other',
              week: fallbackSlot.week,
              day: fallbackSlot.day,
              period: fallbackSlot.period,
              duplicate: false,
            },
          ])
        }
      >
        <Icon name="plus" />
        <span>{'再加一筆'}</span>
      </button>
      <div className="button-row">
        {onBack && backLabel && (
          <button type="button" className="button" onClick={onBack} disabled={busy}>
            {backLabel}
          </button>
        )}
        <button
          type="button"
          className="button primary"
          disabled={chosen.length === 0 || busy || disabled}
          onClick={() => void onSubmit(chosen)}
        >
          {busy ? '儲存中…' : `${submitPrefix} ${chosen.length} 件`}
        </button>
      </div>
      {error && <InlineError message={error} onRetry={onRetry} />}
    </div>
  );
}
