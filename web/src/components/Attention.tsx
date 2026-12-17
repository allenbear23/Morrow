'use client';

import { useState } from 'react';
import { clampWeek, dateKey, fullKey, nextSchoolDay, schoolDayOf, weekOf } from '../lib/dates';
import { categoryOf, cleanText, type ItemStore } from '../lib/items';
import { ALL_PERIODS, CATEGORY_RANK, DAY_SHORT, OTHER_PERIOD, subjectFor, type Day, type Period } from '../lib/school';
import { Icon } from './Icon';
import { Chip } from './Mark';

const COLLAPSED_LIMIT = 4;

type Props = {
  now: Date;
  items: ItemStore;
  onOpen: (week: number, day: Day, period: Period) => void;
};

export function Attention({ now, items, onOpen }: Props) {
  const [expanded, setExpanded] = useState(false);

  const next = nextSchoolDay(now);
  const day = (schoolDayOf(next) ?? 1) as Day;
  const week = clampWeek(weekOf(next));
  const rows = ALL_PERIODS.flatMap((period) =>
    (items[fullKey(week, period, day)] ?? [])
      .filter((it) => !it.done)
      .map((it) => ({ period, item: it, category: categoryOf(it) }))
  ).sort((a, b) => CATEGORY_RANK[a.category] - CATEGORY_RANK[b.category] || a.period - b.period);

  const isTomorrow = dateKey(next) === dateKey(new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1));
  const when = isTomorrow ? '明天' : `星期${DAY_SHORT[day]}`;
  const hasMore = rows.length > COLLAPSED_LIMIT;
  const shown = expanded ? rows : rows.slice(0, COLLAPSED_LIMIT);
  const dateNote = `${when}（${next.getMonth() + 1}/${next.getDate()}）`;
  const countNote = rows.length > 0 ? `・共 ${rows.length} 件` : '';

  return (
    <section className="section" aria-labelledby="attention-title">
      <div className="section-head">
        <h2 id="attention-title" className="section-title">
          {'明天要注意'}
          <span className="section-note">{`${dateNote}${countNote}`}</span>
        </h2>
      </div>

      <ul className="rows glass">
        {shown.length === 0 && (
          <li className="row-empty">{`${when}還沒有登記的考試、作業或要帶的東西。`}</li>
        )}
        {shown.map(({ period, item, category }, i) => (
          <li key={`${period}-${item.createdAt ?? i}`}>
            <button type="button" className="row" onClick={() => onOpen(week, day, period)}>
              <Chip category={category} />
              <span className="row-main">
                <span className="row-title">{cleanText(item.text)}</span>
                <span className="row-sub">
                  {period === OTHER_PERIOD ? '其他事項' : `第 ${period} 節・${subjectFor(week, day, period).full}`}
                </span>
              </span>
              <Icon name="chevronRight" />
            </button>
          </li>
        ))}
        {hasMore && (
          <li className="expand-row">
            <button
              type="button"
              className="link-button"
              aria-expanded={expanded}
              onClick={() => setExpanded((v) => !v)}
            >
              <Icon name={expanded ? 'chevronUp' : 'chevronDown'} />
              <span>{expanded ? '收合清單' : `展開全部（還有 ${rows.length - COLLAPSED_LIMIT} 件）`}</span>
            </button>
          </li>
        )}
      </ul>
    </section>
  );
}
