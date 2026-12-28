'use client';

import type {
  ClassroomDeskAccessInfo,
  ClassroomDeskOverviewResponse,
  ClassroomDeskSubmissionsResponse,
  ClassroomDeskUnlockResponse,
  PresentationSession,
  PresentationSubmission,
  QuickSlide,
} from '@shared/contracts';
import Link from 'next/link';
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { InlineError } from '../../../components/Controls';
import { Icon } from '../../../components/Icon';
import { Scene } from '../../../components/Scene';
import { BlankSay, ListSkeleton } from '../../../components/Skeleton';
import { nameOf } from '../../../components/slides/HandedIn';
import { findEntries, quickEntry, reportEntry, type Entry, type Filter } from '../../../components/slides/entries';
import { api, ApiError } from '../../../lib/api';
import { detectLinkProvider, formatDateKeyShort, formatRemainingTime } from '../../../lib/slides';

const CLOCK_MS = 30_000;

const DeskKeyCountdown = memo(function DeskKeyCountdown({ expiresAt }: { expiresAt: number }) {
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    let timer: number | null = null;
    const tick = () => setNow(Date.now());
    const start = () => {
      if (timer !== null) return;
      tick();
      timer = window.setInterval(tick, CLOCK_MS);
    };
    const stop = () => {
      if (timer !== null) {
        window.clearInterval(timer);
        timer = null;
      }
    };
    const onVis = () => {
      if (document.hidden) stop();
      else start();
    };
    if (!document.hidden) start();
    document.addEventListener('visibilitychange', onVis);
    return () => {
      stop();
      document.removeEventListener('visibilitychange', onVis);
    };
  }, [expiresAt]);

  return (
    <p className="fact">
      {'金鑰還能用'}
      <strong>{formatRemainingTime(expiresAt, now)}</strong>
    </p>
  );
});

export default function ClassroomDeskPage() {
  const [checking, setChecking] = useState(true);
  const [access, setAccess] = useState<ClassroomDeskAccessInfo | null>(null);
  const [code, setCode] = useState('');
  const [unlocking, setUnlocking] = useState(false);
  const [unlockError, setUnlockError] = useState('');

  const [quick, setQuick] = useState<QuickSlide[]>([]);
  const [reports, setReports] = useState<PresentationSession[]>([]);
  const [source, setSource] = useState<'quick' | number>('quick');
  const [submissions, setSubmissions] = useState<PresentationSubmission[] | null>(null);
  const [error, setError] = useState('');
  const [filter, setFilter] = useState<Filter>('all');
  const [query, setQuery] = useState('');
  const [busyId, setBusyId] = useState<number | null>(null);
  const list = useRef<HTMLUListElement>(null);
  const reportSeqRef = useRef(0);

  const forget = useCallback(() => {
    reportSeqRef.current += 1;
    setAccess(null);
    setQuick([]);
    setReports([]);
    setSubmissions(null);
    setSource('quick');
  }, []);

  /** A key that ran out or was stopped sends the computer back to the lock. */
  const fail = useCallback(
    (e: unknown) => {
      if (e instanceof ApiError && e.status === 401) {
        forget();
        setUnlockError('金鑰過期了，再輸入一組。');
      } else {
        setError((e as Error).message);
      }
    },
    [forget]
  );

  const loadOverview = useCallback(async () => {
    setError('');
    try {
      const res = await api<ClassroomDeskOverviewResponse>('/api/classroom-desk/overview', { auth: false });
      setAccess(res.data.access);
      setQuick(res.data.quickSlides);
      setReports(res.data.presentations);
      setSource((now) => (now === 'quick' || res.data.presentations.some((p) => p.id === now) ? now : 'quick'));
    } catch (e) {
      // Not unlocked yet is the ordinary start, not a mistake to report.
      if (e instanceof ApiError && e.status === 401) forget();
      else setError((e as Error).message);
    } finally {
      setChecking(false);
    }
  }, [forget]);

  const loadReport = useCallback(
    async (id: number) => {
      const seq = ++reportSeqRef.current;
      setError('');
      try {
        const res = await api<ClassroomDeskSubmissionsResponse>(`/api/classroom-desk/presentations/${id}/submissions`, { auth: false });
        if (seq !== reportSeqRef.current) return;
        setSubmissions(res.data.submissions);
      } catch (e) {
        if (seq !== reportSeqRef.current) return;
        fail(e);
      }
    },
    [fail]
  );

  useEffect(() => {
    void loadOverview();
  }, [loadOverview]);

  const isOpen = access !== null;
  useEffect(() => {
    reportSeqRef.current += 1;
    setSubmissions(null);
    if (isOpen && source !== 'quick') void loadReport(source);
  }, [isOpen, source, loadReport]);

  const refresh = async () => {
    await Promise.all([loadOverview(), source === 'quick' ? null : loadReport(source)]);
  };

  const unlock = async () => {
    if (!code.trim() || unlocking) return;
    setUnlocking(true);
    setUnlockError('');
    try {
      await api<ClassroomDeskUnlockResponse>('/api/classroom-desk/unlock', { method: 'POST', body: { code: code.trim() }, auth: false });
      setCode('');
      await loadOverview();
    } catch (e) {
      setUnlockError((e as Error).message);
    } finally {
      setUnlocking(false);
    }
  };

  const lock = async () => {
    try {
      await api('/api/classroom-desk/lock', { method: 'POST', auth: false });
      setUnlockError('');
      forget();
    } catch (e) {
      // Saying it is locked when the server still lets this computer in would be wrong.
      setError(`沒有鎖起來：${(e as Error).message}`);
    }
  };

  const report = reports.find((p) => p.id === source);
  const entries = useMemo((): Entry[] | null => {
    if (source === 'quick') return quick.map((slide, i) => quickEntry(slide, i, 'desk'));
    return report && submissions ? submissions.map((sub) => reportEntry(report, sub, 'desk')) : null;
  }, [source, quick, report, submissions]);
  const shown = entries ? findEntries(entries, filter, query) : [];
  const next = entries?.find((e) => !e.item.presented);
  const done = entries?.filter((e) => e.item.presented).length ?? 0;

  const mark = async (entry: Entry) => {
    if (busyId !== null) return;
    setBusyId(entry.id);
    setError('');
    const presented = !entry.item.presented;
    try {
      await api(entry.path, { method: 'PATCH', body: { presented }, auth: false });
      if (source === 'quick') setQuick((all) => all.map((s) => (s.id === entry.id ? { ...s, presented } : s)));
      else setSubmissions((all) => all?.map((s) => (s.id === entry.id ? { ...s, presented } : s)) ?? null);
    } catch (e) {
      fail(e);
    } finally {
      setBusyId(null);
    }
  };

  // The arrows walk through the list, so a teacher can stay on the keyboard. Enter opens the one in focus.
  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const vertical = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0;
      const horizontal = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
      const step = vertical || horizontal;
      const target = e.target as HTMLElement | null;
      if (!step || e.metaKey || e.ctrlKey || e.altKey || target?.matches('input, select, textarea, [role="tab"]')) return;
      const inList = Boolean(target && list.current?.contains(target));
      if (horizontal && !inList) return;
      const rows = [...(list.current?.querySelectorAll<HTMLElement>('a.list-main, button.list-main') ?? [])];
      if (rows.length === 0) return;
      e.preventDefault();
      const at = rows.indexOf(document.activeElement as HTMLElement);
      const nextIdx = at < 0 ? (step > 0 ? 0 : rows.length - 1) : Math.max(0, Math.min(rows.length - 1, at + step));
      rows[nextIdx]?.focus();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen]);

  const say = checking
    ? <BlankSay />
    : !access
      ? '輸入金鑰'
      : entries
        ? next
          ? `換 ${next.who}`
          : entries.length === 0
            ? '還沒有人交'
            : '都報告完了'
        : <BlankSay />;

  return (
    <main className="page">
      <Scene
        title="班級電腦"
        say={say}
        left={
          <Link href="/slides/" className="key is-square is-sky" aria-label="回到簡報">
            <Icon name="chevronLeft" />
          </Link>
        }
        right={
          access?.mode === 'key' && (
            <button type="button" className="key is-square is-sky" aria-label="鎖起來" onClick={() => void lock()}>
              <Icon name="lock" />
            </button>
          )
        }
        below={
          next && (
            <>
              <OpenLink entry={next} className="key is-small is-sky">
                {'打開'}
              </OpenLink>
              <button type="button" className="key is-small is-sky" disabled={busyId !== null} onClick={() => void mark(next)}>
                {'報完了'}
              </button>
            </>
          )
        }
      />
      <div className={`ground is-stack${access ? '' : ' is-narrow'}`}>
        {error && <InlineError message={error} onRetry={() => void refresh()} />}
        {checking ? (
          <ListSkeleton rows={3} />
        ) : !access ? (
          <form
            className="edit"
            onSubmit={(e) => {
              e.preventDefault();
              void unlock();
            }}
          >
            <input
              className="input seat-input"
              aria-label="電腦金鑰"
              value={code}
              onChange={(e) => setCode(e.target.value.toUpperCase())}
              placeholder="K7M-9P2"
              maxLength={16}
              autoComplete="off"
              autoCapitalize="characters"
              spellCheck={false}
              autoFocus
            />
            <button type="submit" className="key is-main is-big" disabled={!code.trim() || unlocking}>
              {unlocking ? '打開中…' : '打開'}
            </button>
            {unlockError && <InlineError message={unlockError} />}
            <p className="is-centred-text">{'金鑰在管理員的「簡報管理」裡。'}</p>
          </form>
        ) : (
          <>
            <div className="desk-tools">
              <select
                className="input"
                aria-label="哪一份報告"
                value={String(source)}
                onChange={(e) => {
                  setSource(e.target.value === 'quick' ? 'quick' : Number(e.target.value));
                  setFilter('all');
                  setQuery('');
                }}
              >
                <option value="quick">{`直接交的，${quick.length} 份`}</option>
                {reports.map((p) => (
                  <option key={p.id} value={p.id}>
                    {`${p.presentationDate ? `${formatDateKeyShort(p.presentationDate).replace('/', '.')} ` : ''}${p.title}，${p.submissionCount} 份`}
                  </option>
                ))}
              </select>
              <input className="input" type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="找人或檔名" aria-label="找簡報" />
              <button type="button" className="key add-key" aria-label="重新整理" onClick={() => void refresh()}>
                <Icon name="refresh" />
              </button>
            </div>
            {!entries ? (
              !error && <ListSkeleton rows={5} />
            ) : (
              <>
                <div className="segmented" role="tablist" aria-label="看哪些">
                  <button type="button" role="tab" aria-selected={filter === 'all'} onClick={() => setFilter('all')}>
                    {`全部 ${entries.length}`}
                  </button>
                  <button type="button" role="tab" aria-selected={filter === 'pending'} onClick={() => setFilter('pending')}>
                    {`未報 ${entries.length - done}`}
                  </button>
                  <button type="button" role="tab" aria-selected={filter === 'presented'} onClick={() => setFilter('presented')}>
                    {`已報 ${done}`}
                  </button>
                </div>
                <ul className="list" ref={list}>
                  {shown.length === 0 && <li className="board-empty">{entries.length === 0 ? '還沒有人交' : '沒有'}</li>}
                  {shown.map((entry) => (
                    <li key={entry.id} className={entry.item.presented ? 'is-done' : undefined}>
                      <label className="check">
                        <input
                          type="checkbox"
                          checked={entry.item.presented}
                          disabled={busyId === entry.id}
                          onChange={() => void mark(entry)}
                          aria-label={`${entry.who}報告過了`}
                        />
                      </label>
                      <OpenLink entry={entry} className="list-main is-two">
                        <span className="board-name">{entry.members ? `${entry.who}，${entry.members}` : entry.who}</span>
                        <span className="board-name">{entry.item.note ? `${nameOf(entry.item)}，${entry.item.note}` : nameOf(entry.item)}</span>
                      </OpenLink>
                      <span className="tag">{kindOf(entry)}</span>
                      {entry.item.hasFile && (
                        <a className="list-tool" href={entry.download} aria-label={`下載${entry.who}的簡報`}>
                          <Icon name="download" />
                        </a>
                      )}
                    </li>
                  ))}
                </ul>
              </>
            )}
            {access.expiresAt && <DeskKeyCountdown expiresAt={access.expiresAt} />}
          </>
        )}
      </div>
    </main>
  );
}

function kindOf({ item }: Entry): string {
  if (item.submissionType === 'link') {
    const provider = detectLinkProvider(item.linkUrl);
    if (provider === 'PowerPoint / OneDrive') return 'OneDrive';
    if (provider === 'Google 簡報') return 'Google';
    if (provider === 'Figma Slides') return 'Figma';
    if (provider.length > 10) return '連結';
    return provider;
  }
  if (!item.hasFile) return '已清除';
  return (item.fileName.split('.').pop()?.toUpperCase() ?? '檔案').slice(0, 6);
}

/** Opens a link or a PDF in a new tab. Any other file cannot be shown by the browser, so it is downloaded. */
function OpenLink({ entry, className, children }: { entry: Entry; className: string; children: React.ReactNode }) {
  const { item } = entry;
  if (item.submissionType === 'file' && !item.hasFile) return <span className={className}>{children}</span>;
  if (item.submissionType === 'file' && item.fileMime !== 'application/pdf') {
    return (
      <a className={className} href={entry.download}>
        {children}
      </a>
    );
  }
  return (
    <a className={className} href={item.submissionType === 'link' ? item.linkUrl : entry.preview} target="_blank" rel="noopener noreferrer">
      {children}
    </a>
  );
}
