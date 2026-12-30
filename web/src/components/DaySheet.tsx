'use client';

import { cleanText, type Item } from '../lib/items';
import { OTHER_PERIOD, subjectFor, type Day, type Period } from '../lib/school';
import type { Duty } from '../lib/useDuties';
import { Tag } from './Mark';
import { Sheet } from './Sheet';
import type { TodoCategory } from '@shared/school';

export type DayRow = { period: Period; category: TodoCategory; item: Item };

type Props = {
  title: string;
  week: number;
  day: Day;
  rows: DayRow[];
  duties: Duty[];
  onOpen: (period: Period) => void;
  onClose: () => void;
};

export function dutyNames(duty: Duty): string {
  const names = duty.assignedList.map((a) => a.label || (a.displayName ? `${a.seatNumber} 號 ${a.displayName}` : `${a.seatNumber} 號`));
  if (names.length > 0) return names.join('、');
  // The summary can repeat the title, which the row already shows.
  const text = duty.summaryText ?? '';
  return (text.startsWith(`${duty.title}：`) ? text.slice(duty.title.length + 1) : text) || '還沒排定';
}

/** Everything one school day asks for: its open items, then who is on duty. */
export function DaySheet({ title, week, day, rows, duties, onOpen, onClose }: Props) {
  const empty = rows.length === 0 && duties.length === 0;
  return (
    <Sheet title={title} onClose={onClose}>
      {empty ? (
        <p className="board-empty">{'目前沒有事項與值日'}</p>
      ) : (
        <ul className="list">
          {rows.map(({ period, category, item }, i) => (
            <li key={`${period}-${item.createdAt ?? i}`}>
              <button type="button" className="list-main" onClick={() => onOpen(period)}>
                {period !== OTHER_PERIOD && <b>{subjectFor(week, day, period).full}</b>}
                {cleanText(item.text) || item.text}
              </button>
              <Tag category={category} />
            </li>
          ))}
          {duties.map((duty) => (
            <li key={duty.reminderId}>
              <div className="list-main is-two">
                <span>{duty.title}</span>
                <span className="duty-assignees">{dutyNames(duty)}</span>
              </div>
            </li>
          ))}
        </ul>
      )}
    </Sheet>
  );
}
