'use client';

import { useEffect, useState } from 'react';
import { api } from '../lib/api';
import { InlineError } from './Controls';
import { ListSkeleton } from './Skeleton';

type Row = { userId: string; name: string; seatNumber?: number | null; points: number; taskCount: number; rank: number };
type Board = { week: { rangeLabel?: string; list: Row[] }; all: { list: Row[] } };

const SHOWN = 10;

/** Who added the most this week and over the semester; the signed-in person is marked. */
export function Leaderboard({ me }: { me?: string }) {
  const [board, setBoard] = useState<Board | null>(null);
  const [error, setError] = useState('');
  const [range, setRange] = useState<'week' | 'all'>('week');

  const load = () => {
    setError('');
    api<{ data: Board }>('/api/leaderboard', { auth: false })
      .then((r) => setBoard(r.data))
      .catch((e: Error) => setError(e.message));
  };
  useEffect(load, []);

  const list = board ? (range === 'week' ? board.week.list : board.all.list) : [];
  const mine = list.find((r) => r.userId === me);
  const shown = list.slice(0, SHOWN);

  return (
    <section className="section" aria-labelledby="board-title">
      <h2 id="board-title" className="section-title">
        排行榜{range === 'week' && board?.week.rangeLabel && <span className="section-note">{board.week.rangeLabel}</span>}
      </h2>
      <div className="segmented" role="tablist" aria-label="排行榜範圍">
        <button type="button" role="tab" aria-selected={range === 'week'} onClick={() => setRange('week')}>本週</button>
        <button type="button" role="tab" aria-selected={range === 'all'} onClick={() => setRange('all')}>整學期</button>
      </div>
      {error ? <InlineError message={error} onRetry={load} /> : !board ? <ListSkeleton rows={4} /> : (
        <ol className="rows glass board">
          {shown.length === 0 && <li className="row-empty">{range === 'week' ? '這週還沒有人登記事項。' : '還沒有人登記事項。'}</li>}
          {shown.map((r) => <BoardRow key={r.userId} row={r} mine={r.userId === me} />)}
          {mine && !shown.includes(mine) && <BoardRow row={mine} mine />}
        </ol>
      )}
      <p className="hint">登記考試得 3 分，作業和帶東西 2 分，其他 1 分；刪掉的事項會扣回。</p>
    </section>
  );
}

function BoardRow({ row, mine }: { row: Row; mine: boolean }) {
  return (
    <li className={`row board-row${mine ? ' is-me' : ''}`}>
      <span className={`board-rank${row.rank <= 3 ? ' top' : ''}`}>{row.rank}</span>
      <span className="row-main">
        <span className="row-title">{row.name}{mine && '（你）'}</span>
        {row.seatNumber ? <span className="row-sub">{row.seatNumber} 號</span> : null}
      </span>
      <span className="row-end"><strong>{row.points}</strong> 分</span>
    </li>
  );
}
