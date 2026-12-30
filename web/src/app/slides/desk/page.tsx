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
import { QrCode } from '../../../components/QrCode';
import { Scene } from '../../../components/Scene';
import { Sheet } from '../../../components/Sheet';
import { BlankSay, ListSkeleton } from '../../../components/Skeleton';
import { nameOf } from '../../../components/slides/HandedIn';
import { findEntries, quickEntry, reportEntry, type Entry, type Filter } from '../../../components/slides/entries';
import { api, ApiError } from '../../../lib/api';
import { detectLinkProvider, downloadSlideFile, formatDateKeyShort, formatRemainingTime } from '../../../lib/slides';
import { useApp } from '../../../lib/store';

const CLOCK_MS = 30_000;

const DeskKeyCountdown = memo(function DeskKeyCountdown({
  expiresAt,
  onExpired,
}: {
  expiresAt: number;
  onExpired: () => void;
}) {
  const [now, setNow] = useState(() => Date.now());
  const expiredFiredRef = useRef(false);
  const onExpiredRef = useRef(onExpired);
  onExpiredRef.current = onExpired;

  useEffect(() => {
    expiredFiredRef.current = false;
    let intervalId: number | null = null;
    let expireTimerId: number | null = null;

    const triggerIfExpired = (ts: number): boolean => {
      if (ts >= expiresAt) {
        if (!expiredFiredRef.current) {
          expiredFiredRef.current = true;
          onExpiredRef.current();
        }
        return true;
      }
      return false;
    };

    const tick = () => {
      const ts = Date.now();
      setNow(ts);
      if (triggerIfExpired(ts)) stop();
    };

    const scheduleExactExpiry = () => {
      if (expireTimerId !== null) {
        window.clearTimeout(expireTimerId);
        expireTimerId = null;
      }
      const remaining = expiresAt - Date.now();
      if (remaining <= 0) {
        triggerIfExpired(Date.now());
        return;
      }
      // Cap setTimeout delay below 32-bit signed max (~24.8 days).
      expireTimerId = window.setTimeout(tick, Math.min(remaining + 50, 2_147_483_000));
    };

    const start = () => {
      if (intervalId !== null) return;
      tick();
      if (expiredFiredRef.current) return;
      scheduleExactExpiry();
      intervalId = window.setInterval(tick, CLOCK_MS);
    };

    const stop = () => {
      if (intervalId !== null) {
        window.clearInterval(intervalId);
        intervalId = null;
      }
      if (expireTimerId !== null) {
        window.clearTimeout(expireTimerId);
        expireTimerId = null;
      }
    };

    const onVis = () => {
      if (document.hidden) stop();
      else start();
    };

    if (!document.hidden) start();
    else scheduleExactExpiry();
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
  const app = useApp();
  const [checking, setChecking] = useState(true);
  const [access, setAccess] = useState<ClassroomDeskAccessInfo | null>(null);
  const [needsUnlock, setNeedsUnlock] = useState(false);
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
  const [downloadingId, setDownloadingId] = useState<number | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [creatingZone, setCreatingZone] = useState(false);
  const [newZoneTitle, setNewZoneTitle] = useState('');
  const [newZoneBusy, setNewZoneBusy] = useState(false);
  const [newZoneError, setNewZoneError] = useState('');
  const [copiedLink, setCopiedLink] = useState(false);
  const [showQr, setShowQr] = useState(false);
  const list = useRef<HTMLUListElement>(null);
  const reportSeqRef = useRef(0);
  const initialParamRef = useRef<'quick' | number | null>(null);
  const initializedSourceRef = useRef(false);

  useEffect(() => {
    try {
      const raw = new URLSearchParams(window.location.search).get('p');
      if (raw === 'quick') {
        initialParamRef.current = 'quick';
      } else if (raw && /^\d+$/.test(raw)) {
        const id = Number(raw);
        if (Number.isSafeInteger(id) && id > 0) initialParamRef.current = id;
      }
    } catch {
      // ignore
    }
  }, []);

  const syncSourceUrl = useCallback((nextSource: 'quick' | number) => {
    try {
      const u = new URL(window.location.href);
      if (nextSource === 'quick') u.searchParams.set('p', 'quick');
      else u.searchParams.set('p', String(nextSource));
      window.history.replaceState(null, '', `${u.pathname}${u.search}`);
    } catch {
      // ignore
    }
  }, []);

  const selectSource = useCallback(
    (nextSource: 'quick' | number) => {
      setSource(nextSource);
      setFilter('all');
      setQuery('');
      setCopiedLink(false);
      syncSourceUrl(nextSource);
    },
    [syncSourceUrl]
  );

  const forget = useCallback(() => {
    reportSeqRef.current += 1;
    initializedSourceRef.current = false;
    setAccess(null);
    setNeedsUnlock(true);
    setQuick([]);
    setReports([]);
    setSubmissions(null);
    setSource('quick');
    setShowQr(false);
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

  const handleKeyExpired = useCallback(() => {
    forget();
    setUnlockError('金鑰過期了，再輸入一組。');
    void api('/api/classroom-desk/lock', { method: 'POST', auth: false }).catch(() => undefined);
  }, [forget]);

  const loadOverview = useCallback(async () => {
    setError('');
    try {
      const res = await api<ClassroomDeskOverviewResponse>('/api/classroom-desk/overview', { auth: false });
      setAccess(res.data.access);
      setNeedsUnlock(false);
      setQuick(res.data.quickSlides);
      setReports(res.data.presentations);

      if (!initializedSourceRef.current) {
        initializedSourceRef.current = true;
        const param = initialParamRef.current;
        initialParamRef.current = null;
        if (param === 'quick') {
          setSource('quick');
        } else if (typeof param === 'number' && res.data.presentations.some((p) => p.id === param)) {
          setSource(param);
        } else {
          const latestOpen = res.data.presentations
            .filter((p) => p.status === 'open')
            .sort((a, b) => b.id - a.id)[0];
          if (latestOpen) {
            setSource(latestOpen.id);
            syncSourceUrl(latestOpen.id);
          } else {
            setSource('quick');
          }
        }
      } else {
        setSource((now) => (now === 'quick' || res.data.presentations.some((p) => p.id === now) ? now : 'quick'));
      }
    } catch (e) {
      // Not unlocked yet is the ordinary start, not a mistake to report.
      if (e instanceof ApiError && e.status === 401) forget();
      else setError((e as Error).message || '讀不到班級電腦資料，請再試一次。');
    } finally {
      setChecking(false);
    }
  }, [forget, syncSourceUrl]);

  const createZoneNow = async () => {
    if (newZoneBusy) return;
    setNewZoneBusy(true);
    setNewZoneError('');
    try {
      const res = await api<{ success: true; data: PresentationSession }>('/api/classroom-desk/presentations', {
        method: 'POST',
        body: newZoneTitle.trim() ? { title: newZoneTitle.trim() } : {},
        auth: false,
      });
      setCreatingZone(false);
      setNewZoneTitle('');
      setReports((prev) => [res.data, ...prev.filter((p) => p.id !== res.data.id)]);
      selectSource(res.data.id);
      setShowQr(true);
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) {
        setCreatingZone(false);
        fail(e);
      } else {
        setNewZoneError((e as Error).message);
      }
    } finally {
      setNewZoneBusy(false);
    }
  };

  const getUploadUrl = () => {
    const origin = typeof window !== 'undefined' ? window.location.origin : '';
    return source === 'quick' ? `${origin}/slides/?p=quick` : `${origin}/slides/?p=${source}`;
  };

  const copyUploadLink = async () => {
    try {
      await navigator.clipboard.writeText(getUploadUrl());
      setCopiedLink(true);
      window.setTimeout(() => setCopiedLink(false), 2000);
    } catch {
      // ignore
    }
  };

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
    if (refreshing) return;
    setRefreshing(true);
    try {
      await Promise.all([loadOverview(), isOpen && source !== 'quick' ? loadReport(source) : null]);
    } finally {
      setRefreshing(false);
    }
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

  const downloadEntry = useCallback(
    async (entry: Entry) => {
      if (downloadingId !== null) return;
      setDownloadingId(entry.id);
      setError('');
      try {
        await downloadSlideFile(entry.download, entry.item.fileName || 'slides', { auth: false });
      } catch (e) {
        fail(e);
      } finally {
        setDownloadingId(null);
      }
    },
    [downloadingId, fail]
  );

  const report = reports.find((p) => p.id === source);
  const entries = useMemo((): Entry[] | null => {
    if (source === 'quick') return quick.map((slide, i) => quickEntry(slide, i, 'desk'));
    return report && submissions ? submissions.map((sub) => reportEntry(report, sub, 'desk')) : null;
  }, [source, quick, report, submissions]);
  const shown = entries ? findEntries(entries, filter, query) : [];
  const next = entries?.find((e) => !e.item.presented);
  const canOpenNext = Boolean(next && (next.item.submissionType === 'link' || next.item.hasFile));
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

  const retryKey = (
    <button type="button" className="key is-small is-sky" disabled={refreshing} onClick={() => void refresh()}>
      <Icon name="refresh" />
      {'再試一次'}
    </button>
  );

  const initError = !checking && !access && !needsUnlock;

  const say = checking
    ? <BlankSay />
    : !app.online
      ? '沒有網路'
      : initError
        ? '讀不到班級電腦'
        : !access
          ? '輸入金鑰'
          : entries
            ? next
              ? `換 ${next.who}`
              : entries.length === 0
                ? '還沒有人交'
                : '都報告完了'
            : <BlankSay />;

  const below = checking
    ? null
    : !app.online || initError
      ? retryKey
      : access
        ? (
          <>
            {next && (
              <>
                {canOpenNext && (
                  <OpenLink
                    entry={next}
                    className="key is-small is-sky"
                    downloading={downloadingId === next.id}
                    onDownload={downloadEntry}
                  >
                    {downloadingId === next.id ? '下載中…' : '打開'}
                  </OpenLink>
                )}
                <button type="button" className="key is-small is-sky" disabled={busyId !== null} onClick={() => void mark(next)}>
                  {'報完了'}
                </button>
              </>
            )}
            <button
              type="button"
              className="key is-small is-sky"
              onClick={() => setShowQr(true)}
            >
              <Icon name="qr" />
              {'QR Code'}
            </button>
            <button
              type="button"
              className="key is-small is-sky"
              onClick={() => {
                setNewZoneError('');
                setCreatingZone(true);
              }}
            >
              <Icon name="plus" />
              {'開上傳區'}
            </button>
            <button type="button" className="key is-small is-sky" onClick={() => void copyUploadLink()}>
              <Icon name="link" />
              {copiedLink ? '已複製' : '複製連結'}
            </button>
          </>
        )
        : null;

  const currentZoneTitle = report ? report.title : '臨時自由上傳';
  const openReports = reports.filter((p) => p.status === 'open');
  const closedReports = reports.filter((p) => p.status !== 'open');

  return (
    <main className="page">
      <Scene
        title={access ? `班級電腦 · ${currentZoneTitle}` : '班級電腦'}
        say={say}
        left={
          <Link href={report ? `/slides/?p=${report.id}` : '/slides/'} className="key is-square is-sky" aria-label="回到簡報">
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
        below={below}
      />
      <div className={`ground is-stack${access ? '' : ' is-narrow'}${app.online ? '' : ' is-stale'}`}>
        {error && <InlineError message={error} onRetry={() => void refresh()} />}
        {checking ? (
          <ListSkeleton rows={3} />
        ) : initError ? (
          !error && <InlineError message="讀不到班級電腦資料，請再試一次。" onRetry={() => void refresh()} />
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
            <button type="submit" className="key is-main is-big" disabled={!code.trim() || unlocking || !app.online}>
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
                aria-label="選擇上傳區"
                value={String(source)}
                onChange={(e) => {
                  selectSource(e.target.value === 'quick' ? 'quick' : Number(e.target.value));
                }}
              >
                {openReports.map((p) => (
                  <option key={p.id} value={p.id}>
                    {`${p.presentationDate ? `${formatDateKeyShort(p.presentationDate).replace('/', '.')} ` : ''}${p.title}（${p.submissionCount} 份）`}
                  </option>
                ))}
                {closedReports.map((p) => (
                  <option key={p.id} value={p.id}>
                    {`[已結束] ${p.presentationDate ? `${formatDateKeyShort(p.presentationDate).replace('/', '.')} ` : ''}${p.title}（${p.submissionCount} 份）`}
                  </option>
                ))}
                <option value="quick">{`臨時自由上傳（${quick.length} 份）`}</option>
              </select>
              <input className="input" type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="找人或檔名" aria-label="找簡報" />
              <button type="button" className="key add-key" aria-label="重新整理" disabled={refreshing} onClick={() => void refresh()}>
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
                      <OpenLink
                        entry={entry}
                        className="list-main is-two"
                        downloading={downloadingId === entry.id}
                        onDownload={downloadEntry}
                      >
                        <span className="board-name">{entry.members ? `${entry.who}，${entry.members}` : entry.who}</span>
                        <span className="board-name">{entry.item.note ? `${nameOf(entry.item)}，${entry.item.note}` : nameOf(entry.item)}</span>
                      </OpenLink>
                      <span className="tag">{kindOf(entry)}</span>
                      {entry.item.hasFile && (
                        <button
                          type="button"
                          className="list-tool"
                          disabled={downloadingId !== null}
                          aria-label={`下載${entry.who}的簡報`}
                          onClick={() => void downloadEntry(entry)}
                        >
                          <Icon name="download" />
                        </button>
                      )}
                    </li>
                  ))}
                </ul>
              </>
            )}
            {access.expiresAt && <DeskKeyCountdown expiresAt={access.expiresAt} onExpired={handleKeyExpired} />}
          </>
        )}
      </div>
      {creatingZone && (
        <Sheet
          title="開新上傳區"
          onClose={() => {
            if (!newZoneBusy) setCreatingZone(false);
          }}
          actions={
            <button
              type="button"
              className="key is-main"
              disabled={newZoneBusy}
              onClick={() => void createZoneNow()}
            >
              {newZoneBusy ? '建立中…' : '開啟並顯示 QR'}
            </button>
          }
        >
          <div className="edit">
            <input
              type="text"
              className="input"
              value={newZoneTitle}
              maxLength={80}
              disabled={newZoneBusy}
              placeholder="上傳區名稱（可留空，預設今天日期）"
              aria-label="上傳區名稱"
              onChange={(e) => setNewZoneTitle(e.target.value)}
            />
            {newZoneError && <InlineError message={newZoneError} />}
            <p className="is-centred-text">{'開啟後會立即顯示 QR Code 供全班掃碼上傳；在 LINE 群組傳「/簡報」也會回覆這個上傳區。'}</p>
          </div>
        </Sheet>
      )}
      {showQr && access && (
        <Sheet
          title="掃碼上傳簡報"
          onClose={() => setShowQr(false)}
          actions={
            <button type="button" className="key is-main" onClick={() => void copyUploadLink()}>
              <Icon name="link" />
              {copiedLink ? '已複製連結' : '複製連結'}
            </button>
          }
        >
          <div className="desk-qr-box">
            <div className="desk-qr-meta">
              <strong>{currentZoneTitle}</strong>
              <span>{`掃碼直接進入此上傳區（支援檔案與連結）· 目前 ${entries?.length ?? 0} 份`}</span>
            </div>
            <div className="desk-qr-frame">
              <QrCode value={getUploadUrl()} size={260} label={`掃碼上傳到 ${currentZoneTitle}`} />
            </div>
            <div className="desk-qr-url">{getUploadUrl()}</div>
            <button type="button" className="key is-small" disabled={refreshing} onClick={() => void refresh()}>
              <Icon name="refresh" />
              {refreshing ? '更新中…' : '重新整理份數'}
            </button>
          </div>
        </Sheet>
      )}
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

/** Opens a link or a PDF in a new tab. Any other file is downloaded via verified fetch+Blob. */
function OpenLink({
  entry,
  className,
  downloading = false,
  onDownload,
  children,
}: {
  entry: Entry;
  className: string;
  downloading?: boolean;
  onDownload: (entry: Entry) => Promise<void>;
  children: React.ReactNode;
}) {
  const { item } = entry;
  if (item.submissionType === 'file' && !item.hasFile) return <span className={className}>{children}</span>;
  if (item.submissionType === 'file' && item.fileMime !== 'application/pdf') {
    return (
      <button type="button" className={className} disabled={downloading} onClick={() => void onDownload(entry)}>
        {children}
      </button>
    );
  }
  return (
    <a className={className} href={item.submissionType === 'link' ? item.linkUrl : entry.preview} target="_blank" rel="noopener noreferrer">
      {children}
    </a>
  );
}
