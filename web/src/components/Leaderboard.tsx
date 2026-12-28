'use client';

import type { LeaderboardEntry, LeaderboardResponse } from '@shared/contracts';
import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../lib/api';
import { InlineError } from './Controls';
import { ListSkeleton, useRowMemory } from './Skeleton';

const COLLAPSED_SHOWN = 3;

export function Leaderboard({ me }: { me?: string }) {
  const [range, setRange] = useState<'week' | 'all'>('week');
  const [boards, setBoards] = useState<Partial<Record<'week' | 'all', LeaderboardResponse>>>({});
  const [error, setError] = useState('');
  const [expanded, setExpanded] = useState(false);
  const seqRef = useRef(0);
  const boardsRef = useRef<Partial<Record<'week' | 'all', LeaderboardResponse>>>({});
  const inFlightRef = useRef<Set<'week' | 'all'>>(new Set());

  const load = useCallback((period: 'week' | 'all') => {
    if (inFlightRef.current.has(period)) return;
    inFlightRef.current.add(period);
    const seq = ++seqRef.current;
    setError('');
    api<LeaderboardResponse>(`/api/leaderboard?period=${period}`)
      .then((r) => {
        boardsRef.current = { ...boardsRef.current, [period]: r };
        setBoards(boardsRef.current);
      })
      .catch((e: Error) => {
        if (seq === seqRef.current) setError(e.message);
      })
      .finally(() => {
        inFlightRef.current.delete(period);
      });
  }, []);

  useEffect(() => {
    seqRef.current += 1;
    setError('');
    if (!boardsRef.current[range]) load(range);
  }, [range, load]);

  const current = boards[range];
  const list = current?.data ?? [];
  const most = Math.max(1, ...list.map((r) => r.points));
  const mine = me ? list.find((r) => r.userId === me) : undefined;
  const hasMore = list.length > COLLAPSED_SHOWN;
  const shown = expanded ? list : list.slice(0, COLLAPSED_SHOWN);

  const rows = shown.length + (!expanded && mine && !shown.includes(mine) ? 1 : 0) + (hasMore ? 1 : 0);
  useRowMemory('leaderboard', current && !expanded && range === 'week' ? rows : null);

  return (
    <section className="board" aria-label="班級貢獻排行榜">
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
        <ListSkeleton name="leaderboard" low />
      ) : (
        <ol className="list">
          {shown.length === 0 && (
            <li className="board-empty">{'還沒有人上榜'}</li>
          )}
          {shown.map((r) => (
            <BoardRow key={r.userId} row={r} mine={r.userId === me} most={most} />
          ))}
          {!expanded && mine && !shown.some((r) => r.userId === mine.userId) && <BoardRow row={mine} mine most={most} />}
          {hasMore && (
            <li>
              <button type="button" className="board-more" aria-expanded={expanded} onClick={() => setExpanded((v) => !v)}>
                {expanded ? '收起來' : `看全部 ${list.length} 人`}
              </button>
            </li>
          )}
        </ol>
      )}
    </section>
  );
}

function BoardRow({ row, mine, most }: { row: LeaderboardEntry; mine: boolean; most: number }) {
  return (
    <li className={`board-row${mine ? ' is-me' : ''}`} aria-current={mine || undefined}>
      <span className="board-rank">{row.rank}</span>
      <span className="board-name">{row.displayName}</span>
      <span className="board-meter" aria-hidden="true">
        <i style={{ transform: `scaleX(${Math.max(0, row.points) / most})` }} />
      </span>
      <strong>{row.points}</strong>
    </li>
  );
}

/** The same card before anyone is known to be signed in. */
export function LeaderboardSkeleton() {
  return (
    <section className="board" aria-hidden="true" inert>
      <div className="segmented">
        <button type="button" aria-selected="true" role="tab">{'本週'}</button>
        <button type="button" aria-selected="false" role="tab">{'整學期'}</button>
      </div>
      <ListSkeleton name="leaderboard" low />
    </section>
  );
}
