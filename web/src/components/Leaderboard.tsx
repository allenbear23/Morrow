'use client';

import type { LeaderboardEntry, LeaderboardResponse } from '@shared/contracts';
import { useCallback, useEffect, useState } from 'react';
import { api } from '../lib/api';
import { InlineError } from './Controls';
import { Icon } from './Icon';
import { ListSkeleton } from './Skeleton';

const COLLAPSED_SHOWN = 3;

export function Leaderboard({ me }: { me?: string }) {
  const [range, setRange] = useState<'week' | 'all'>('week');
  const [boards, setBoards] = useState<Partial<Record<'week' | 'all', LeaderboardResponse>>>({});
  const [error, setError] = useState('');
  const [expanded, setExpanded] = useState(false);

  const load = useCallback((period: 'week' | 'all') => {
    setError('');
    api<LeaderboardResponse>(`/api/leaderboard?period=${period}`, { auth: false })
      .then((r) => setBoards((prev) => ({ ...prev, [period]: r })))
      .catch((e: Error) => setError(e.message));
  }, []);

  useEffect(() => {
    if (!boards[range]) load(range);
  }, [range, boards, load]);

  const current = boards[range];
  const list = current?.data ?? [];
  const rules = current?.rules ?? { exam: 3, homework: 2, bring: 2, other: 1 };
  const mine = me ? list.find((r) => r.userId === me) : undefined;
  const hasMore = list.length > COLLAPSED_SHOWN;
  const shown = expanded ? list : list.slice(0, COLLAPSED_SHOWN);
  const hintText = `計分方式：考試 +${rules.exam} 分、作業 +${rules.homework} 分、帶東西 +${rules.bring} 分、其他 +${rules.other} 分；刪除事項會扣回。`;

  return (
    <section className="section" aria-labelledby="board-title">
      <h2 id="board-title" className="section-title">
        {'班級貢獻排行榜'}
      </h2>

      <div className="segmented" role="tablist" aria-label="排行榜範圍">
        <button type="button" role="tab" aria-selected={range === 'week'} onClick={() => setRange('week')}>
          {'本週'}
        </button>
        <button type="button" role="tab" aria-selected={range === 'all'} onClick={() => setRange('all')}>
          {'整學期'}
        </button>
      </div>

      {error && !current ? (
        <InlineError message={error} onRetry={() => load(range)} />
      ) : !current ? (
        <ListSkeleton rows={3} />
      ) : (
        <ol className="rows glass board">
          {shown.length === 0 && (
            <li className="row-empty">{range === 'week' ? '這週還沒有人登記事項。' : '還沒有人登記事項。'}</li>
          )}
          {shown.map((r) => (
            <BoardRow key={r.userId} row={r} mine={r.userId === me} />
          ))}
          {!expanded && mine && !shown.some((r) => r.userId === mine.userId) && <BoardRow row={mine} mine />}
          {hasMore && (
            <li className="expand-row">
              <button
                type="button"
                className="link-button"
                aria-expanded={expanded}
                onClick={() => setExpanded((v) => !v)}
              >
                <Icon name={expanded ? 'chevronUp' : 'chevronDown'} />
                <span>{expanded ? '收合排行榜' : `展開完整排行榜（共 ${list.length} 人）`}</span>
              </button>
            </li>
          )}
        </ol>
      )}

      <p className="hint">{hintText}</p>
    </section>
  );
}

function BoardRow({ row, mine }: { row: LeaderboardEntry; mine: boolean }) {
  const titleText = `${row.displayName}${mine ? '（你）' : ''}`;
  return (
    <li className={`row board-row${mine ? ' is-me' : ''}`}>
      <span className={`board-rank${row.rank <= 3 ? ' top' : ''}`}>{row.rank}</span>
      <span className="row-main">
        <span className="row-title">{titleText}</span>
        {row.seatNumber != null && <span className="row-sub">{`${row.seatNumber} 號・共 ${row.count} 件`}</span>}
      </span>
      <span className="row-end">
        <strong>{row.points}</strong>
        <span>{'分'}</span>
      </span>
    </li>
  );
}
