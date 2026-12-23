'use client';

import type {
  ClassroomDeskAccessInfo,
  ClassroomDeskOverviewResponse,
  ClassroomDeskSubmissionsResponse,
  ClassroomDeskUnlockResponse,
  PresentationSession,
  PresentationSubmission,
  PresentationSubmissionSingleResponse,
  QuickSlide,
  QuickSlideSingleResponse,
} from '@shared/contracts';
import Link from 'next/link';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Note } from '../../../components/Confirm';
import { InlineError } from '../../../components/Controls';
import { Icon } from '../../../components/Icon';
import { PageHead } from '../../../components/PageHead';
import { api, ApiError } from '../../../lib/api';
import {
  deskQuickSlideFileUrl,
  deskSubmissionFileUrl,
  detectLinkProvider,
  formatBytes,
  formatDateKeyShort,
  formatDateTimeTaipei,
  formatRemainingTime,
  formatTimestampTaipei,
  quickSlideDisplayWho,
  submissionDisplayWho,
} from '../../../lib/slides';

type DeskSource = 'quick' | number;
type FilterTab = 'all' | 'pending' | 'presented';

export default function ClassroomDeskPage() {
  const [checking, setChecking] = useState(true);
  const [access, setAccess] = useState<ClassroomDeskAccessInfo | null>(null);
  const [codeInput, setCodeInput] = useState('');
  const [unlockBusy, setUnlockBusy] = useState(false);
  const [unlockError, setUnlockError] = useState('');

  const [quickSlides, setQuickSlides] = useState<QuickSlide[]>([]);
  const [presentations, setPresentations] = useState<PresentationSession[]>([]);
  const [source, setSource] = useState<DeskSource>('quick');
  const [sessionSubmissions, setSessionSubmissions] = useState<PresentationSubmission[]>([]);
  const [loadingOverview, setLoadingOverview] = useState(false);
  const [loadingSession, setLoadingSession] = useState(false);
  const [error, setError] = useState('');
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);

  const [filter, setFilter] = useState<FilterTab>('all');
  const [query, setQuery] = useState('');
  const [quickOrder, setQuickOrder] = useState<'asc' | 'desc'>('asc');
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [activeIdx, setActiveIdx] = useState(0);

  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 30_000);
    return () => window.clearInterval(id);
  }, []);

  const loadOverview = useCallback(async (isInitial = false) => {
    if (isInitial) setChecking(true);
    setLoadingOverview(true);
    setError('');
    try {
      const res = await api<ClassroomDeskOverviewResponse>('/api/classroom-desk/overview', {
        auth: false,
      });
      setAccess(res.data.access);
      setQuickSlides(res.data.quickSlides);
      setPresentations(res.data.presentations);
      setSource((prev) => {
        if (prev === 'quick') return 'quick';
        if (res.data.presentations.some((p) => p.id === prev)) return prev;
        return 'quick';
      });
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) {
        setAccess(null);
        setQuickSlides([]);
        setPresentations([]);
        setSessionSubmissions([]);
      } else {
        setError((e as Error).message);
      }
    } finally {
      setChecking(false);
      setLoadingOverview(false);
    }
  }, []);

  const loadSessionDetail = useCallback(async (presId: number) => {
    setLoadingSession(true);
    setError('');
    try {
      const res = await api<ClassroomDeskSubmissionsResponse>(
        `/api/classroom-desk/presentations/${presId}/submissions`,
        { auth: false }
      );
      setSessionSubmissions(res.data.submissions);
      setPresentations((prev) =>
        prev.map((item) => (item.id === presId ? res.data.presentation : item))
      );
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) {
        setAccess(null);
        setUnlockError('限時金鑰已失效或過期，請重新輸入。');
      } else {
        setError((e as Error).message);
      }
    } finally {
      setLoadingSession(false);
    }
  }, []);

  useEffect(() => {
    void loadOverview(true);
  }, [loadOverview]);

  useEffect(() => {
    if (!access || source === 'quick') {
      setSessionSubmissions([]);
      return;
    }
    void loadSessionDetail(source);
  }, [access, source, loadSessionDetail]);

  const handleUnlock = async () => {
    const trimmed = codeInput.trim();
    if (!trimmed || unlockBusy) return;
    setUnlockBusy(true);
    setUnlockError('');
    setNote(null);
    try {
      await api<ClassroomDeskUnlockResponse>('/api/classroom-desk/unlock', {
        method: 'POST',
        body: { code: trimmed },
        auth: false,
      });
      setCodeInput('');
      await loadOverview(false);
    } catch (e) {
      setUnlockError((e as Error).message);
    } finally {
      setUnlockBusy(false);
    }
  };

  const handleLock = async () => {
    setNote(null);
    try {
      await api('/api/classroom-desk/lock', { method: 'POST', auth: false });
    } catch {
      // Clear local state regardless of network response.
    }
    setAccess(null);
    setQuickSlides([]);
    setPresentations([]);
    setSessionSubmissions([]);
    setUnlockError('');
  };

  const selectedSession = useMemo(
    () => (typeof source === 'number' ? presentations.find((p) => p.id === source) ?? null : null),
    [presentations, source]
  );

  // Assign stable 1-based upload-order numbers from the canonical chronological list.
  const quickWithOrder = useMemo(
    () => quickSlides.map((slide, idx) => ({ slide, order: idx + 1 })),
    [quickSlides]
  );

  const visibleQuickSlides = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = quickWithOrder.filter(({ slide }) => {
      if (filter === 'pending' && slide.presented) return false;
      if (filter === 'presented' && !slide.presented) return false;
      if (!q) return true;
      const hay = [
        slide.seatNumber ? `${slide.seatNumber}號` : '',
        slide.displayName,
        slide.title,
        slide.fileName,
        slide.linkUrl,
        slide.note,
      ]
        .join(' ')
        .toLowerCase();
      return hay.includes(q);
    });
    return quickOrder === 'desc' ? [...list].reverse() : list;
  }, [quickWithOrder, filter, query, quickOrder]);

  const visibleSessionSubmissions = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = sessionSubmissions.filter((s) => {
      if (filter === 'pending' && s.presented) return false;
      if (filter === 'presented' && !s.presented) return false;
      if (!q) return true;
      const hay = [
        s.seatNumber ? `${s.seatNumber}號` : '',
        s.displayName,
        s.groupLabel,
        s.membersText,
        s.title,
        s.fileName,
        s.linkUrl,
        s.note,
      ]
        .join(' ')
        .toLowerCase();
      return hay.includes(q);
    });
    return list;
  }, [sessionSubmissions, filter, query]);

  const visibleCount = source === 'quick' ? visibleQuickSlides.length : visibleSessionSubmissions.length;

  useEffect(() => {
    setActiveIdx((prev) => {
      if (visibleCount === 0) return 0;
      return Math.min(prev, visibleCount - 1);
    });
  }, [visibleCount, source, filter, query]);

  const nextPendingQuick = useMemo(
    () => quickWithOrder.find(({ slide }) => !slide.presented) ?? null,
    [quickWithOrder]
  );
  const nextPendingSubmission = useMemo(
    () => sessionSubmissions.find((s) => !s.presented) ?? null,
    [sessionSubmissions]
  );

  const openQuickSlide = useCallback((slide: QuickSlide) => {
    if (slide.submissionType === 'link' && slide.linkUrl) {
      window.open(slide.linkUrl, '_blank', 'noopener,noreferrer');
    } else if (slide.hasFile) {
      const isPdf = slide.fileMime === 'application/pdf';
      const url = deskQuickSlideFileUrl(slide.id, isPdf ? { inline: true } : undefined);
      if (isPdf) window.open(url, '_blank', 'noopener,noreferrer');
      else window.location.href = url;
    }
  }, []);

  const openSessionSubmission = useCallback(
    (sub: PresentationSubmission) => {
      if (sub.submissionType === 'link' && sub.linkUrl) {
        window.open(sub.linkUrl, '_blank', 'noopener,noreferrer');
      } else if (sub.hasFile && selectedSession) {
        const isPdf = sub.fileMime === 'application/pdf';
        const url = deskSubmissionFileUrl(selectedSession.id, sub.id, isPdf ? { inline: true } : undefined);
        if (isPdf) window.open(url, '_blank', 'noopener,noreferrer');
        else window.location.href = url;
      }
    },
    [selectedSession]
  );

  // Keyboard navigation for lectern use: ArrowLeft / ArrowRight to focus, Enter to open
  useEffect(() => {
    if (!access || visibleCount === 0) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT')) {
        return;
      }
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
        e.preventDefault();
        setActiveIdx((i) => Math.min(visibleCount - 1, i + 1));
      } else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
        e.preventDefault();
        setActiveIdx((i) => Math.max(0, i - 1));
      } else if (e.key === 'Enter' && target?.tagName !== 'BUTTON' && target?.tagName !== 'A') {
        e.preventDefault();
        if (source === 'quick') {
          const entry = visibleQuickSlides[activeIdx];
          if (entry) openQuickSlide(entry.slide);
        } else {
          const sub = visibleSessionSubmissions[activeIdx];
          if (sub) openSessionSubmission(sub);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    access,
    visibleCount,
    activeIdx,
    source,
    visibleQuickSlides,
    visibleSessionSubmissions,
    openQuickSlide,
    openSessionSubmission,
  ]);

  const toggleQuickPresented = async (slide: QuickSlide) => {
    const key = `q:${slide.id}`;
    if (busyKey === key) return;
    setBusyKey(key);
    setNote(null);
    try {
      const res = await api<QuickSlideSingleResponse>(
        `/api/classroom-desk/quick-slides/${slide.id}`,
        {
          method: 'PATCH',
          body: { presented: !slide.presented },
          auth: false,
        }
      );
      setQuickSlides((prev) => prev.map((item) => (item.id === slide.id ? res.data : item)));
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) {
        setAccess(null);
        setUnlockError('限時金鑰已過期或停用，請重新輸入。');
      } else {
        setNote({ ok: false, text: (e as Error).message });
      }
    } finally {
      setBusyKey(null);
    }
  };

  const toggleSubmissionPresented = async (sub: PresentationSubmission) => {
    if (!selectedSession) return;
    const key = `s:${sub.id}`;
    if (busyKey === key) return;
    setBusyKey(key);
    setNote(null);
    try {
      const res = await api<PresentationSubmissionSingleResponse>(
        `/api/classroom-desk/presentations/${selectedSession.id}/submissions/${sub.id}`,
        {
          method: 'PATCH',
          body: { presented: !sub.presented },
          auth: false,
        }
      );
      setSessionSubmissions((prev) => prev.map((item) => (item.id === sub.id ? res.data : item)));
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) {
        setAccess(null);
        setUnlockError('限時金鑰已過期或停用，請重新輸入。');
      } else {
        setNote({ ok: false, text: (e as Error).message });
      }
    } finally {
      setBusyKey(null);
    }
  };

  const activePresentedCount =
    source === 'quick'
      ? quickSlides.filter((s) => s.presented).length
      : sessionSubmissions.filter((s) => s.presented).length;
  const activeTotalCount =
    source === 'quick' ? quickSlides.length : sessionSubmissions.length;

  return (
    <main>
      <PageHead
        title="班級電腦簡報台"
        sub={
          access
            ? '快速檢視並開啟同學上傳的簡報（免登入 LINE）'
            : '輸入管理員產生的限時金鑰，即可在教室電腦直接開啟全班簡報'
        }
        actions={
          <>
            <Link className="pill-link glass" href="/slides/">
              <Icon name="slides" />
              <span>{'簡報上傳'}</span>
            </Link>
            <Link className="pill-link glass" href="/slides/admin/">
              <Icon name="settings" />
              <span>{'簡報管理'}</span>
            </Link>
          </>
        }
      />

      <div className="page-body">
        {checking ? (
          <div className="panel glass" style={{ maxWidth: 480, margin: '0 auto' }}>
            <p className="hint">{'正在檢查班級電腦通行狀態…'}</p>
          </div>
        ) : !access ? (
          <section className="panel glass desk-unlock-card">
            <div className="panel-head">
              <h2>
                <Icon name="key" />
                <span>{' 輸入限時金鑰'}</span>
              </h2>
            </div>
            <p className="hint">
              {'請在管理員手機或電腦的「簡報管理」頁面產生一組 6 碼限時金鑰，輸入後即可直接打開班級簡報，無須在公用電腦登入個人帳號。'}
            </p>
            <form
              className="admin-form"
              onSubmit={(e) => {
                e.preventDefault();
                void handleUnlock();
              }}
            >
              <label className="field">
                <span className="field-label">{'限時金鑰（不分大小寫、可省略連字號）'}</span>
                <input
                  className="input desk-code-input"
                  value={codeInput}
                  onChange={(e) => setCodeInput(e.target.value.toUpperCase())}
                  placeholder="K7M-9P2"
                  maxLength={16}
                  autoComplete="off"
                  autoCapitalize="characters"
                  spellCheck={false}
                />
              </label>
              <button
                type="submit"
                className="button primary wide"
                disabled={!codeInput.trim() || unlockBusy}
              >
                <Icon name="key" />
                <span>{unlockBusy ? '驗證中…' : '開啟班級簡報台'}</span>
              </button>
              {unlockError && <InlineError message={unlockError} />}
            </form>
            <p className="hint" style={{ textAlign: 'center' }}>
              {'使用完畢可隨時點「鎖定離開」，或在管理員頁面遠端停用金鑰。'}
            </p>
          </section>
        ) : (
          <>
            <section className="desk-status-bar glass">
              <div className="desk-status-info">
                <span className="badge tone-ok">
                  {access.mode === 'admin' ? '管理員已授權' : `金鑰 ${access.keyHint}`}
                </span>
                {access.label && <strong>{access.label}</strong>}
                {access.expiresAt && (
                  <span className="hint">
                    {`有效至 ${formatTimestampTaipei(access.expiresAt)}（${formatRemainingTime(access.expiresAt, nowMs)}）`}
                  </span>
                )}
              </div>
              <div className="slides-console-actions">
                <button
                  type="button"
                  className="button small-button"
                  disabled={loadingOverview || loadingSession}
                  onClick={() => {
                    void loadOverview(false);
                    if (typeof source === 'number') void loadSessionDetail(source);
                  }}
                >
                  <Icon name="undo" />
                  <span>{loadingOverview || loadingSession ? '更新中…' : '重新整理'}</span>
                </button>
                {access.mode === 'key' && (
                  <button
                    type="button"
                    className="button danger small-button"
                    onClick={() => void handleLock()}
                  >
                    <Icon name="lock" />
                    <span>{'鎖定離開'}</span>
                  </button>
                )}
              </div>
            </section>

            {error && <InlineError message={error} onRetry={() => void loadOverview(false)} />}
            <Note note={note} />

            <div className="desk-source-strip" role="tablist" aria-label="簡報來源切換">
              <button
                type="button"
                role="tab"
                className="desk-source-pill"
                aria-selected={source === 'quick'}
                onClick={() => {
                  setSource('quick');
                  setFilter('all');
                  setQuery('');
                }}
              >
                <Icon name="upload" />
                <span>{`直接上傳（${quickSlides.length}）`}</span>
              </button>
              {presentations.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  role="tab"
                  className="desk-source-pill"
                  aria-selected={source === p.id}
                  onClick={() => {
                    setSource(p.id);
                    setFilter('all');
                    setQuery('');
                  }}
                >
                  <Icon name="slides" />
                  <span>
                    {p.title}
                    {p.presentationDate ? ` · ${formatDateKeyShort(p.presentationDate)}` : ''}
                    {`（${p.submissionCount}）`}
                  </span>
                </button>
              ))}
            </div>

            <section className="panel glass">
              <div className="panel-head">
                <h2>
                  {source === 'quick'
                    ? '直接上傳簡報（依上傳順序）'
                    : selectedSession?.title ?? '報告場次'}
                </h2>
                <span className="hint">
                  {`共 ${activeTotalCount} 份 · 已報告 ${activePresentedCount} 份`}
                </span>
              </div>

              <div className="slides-toolbar">
                <div className="segmented" role="tablist" aria-label="篩選報告狀態">
                  <button
                    type="button"
                    role="tab"
                    aria-selected={filter === 'all'}
                    onClick={() => setFilter('all')}
                  >
                    {`全部 (${activeTotalCount})`}
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={filter === 'pending'}
                    onClick={() => setFilter('pending')}
                  >
                    {`待報告 (${activeTotalCount - activePresentedCount})`}
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={filter === 'presented'}
                    onClick={() => setFilter('presented')}
                  >
                    {`已報告 (${activePresentedCount})`}
                  </button>
                </div>

                <div className="slides-toolbar-right">
                  <input
                    className="input slides-search"
                    type="search"
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    placeholder="搜尋座號、姓名、標題或檔名…"
                    aria-label="搜尋簡報"
                  />
                  {source === 'quick' && (
                    <select
                      className="input slides-sort"
                      value={quickOrder}
                      onChange={(e) => setQuickOrder(e.target.value as 'asc' | 'desc')}
                      aria-label="排序方式"
                    >
                      <option value="asc">{'依上傳順序（先傳在前）'}</option>
                      <option value="desc">{'最新上傳在前'}</option>
                    </select>
                  )}
                </div>
              </div>

              {((source === 'quick' && nextPendingQuick) ||
                (source !== 'quick' && nextPendingSubmission)) && (
                <div className="desk-next-bar glass-inset" aria-label="下一位未報告">
                  <div className="desk-next-info">
                    <span className="badge tone-ok">{'下一位未報告'}</span>
                    <strong>
                      {source === 'quick' && nextPendingQuick
                        ? `#${nextPendingQuick.order} ${quickSlideDisplayWho(nextPendingQuick.slide)}`
                        : nextPendingSubmission
                          ? submissionDisplayWho(
                              nextPendingSubmission,
                              selectedSession?.mode ?? 'individual'
                            )
                          : ''}
                    </strong>
                    <span className="hint desk-next-title">
                      {source === 'quick' && nextPendingQuick
                        ? nextPendingQuick.slide.title ||
                          nextPendingQuick.slide.fileName ||
                          detectLinkProvider(nextPendingQuick.slide.linkUrl)
                        : nextPendingSubmission
                          ? nextPendingSubmission.title ||
                            nextPendingSubmission.fileName ||
                            detectLinkProvider(nextPendingSubmission.linkUrl)
                          : ''}
                    </span>
                  </div>
                  <div className="desk-next-actions">
                    <button
                      type="button"
                      className="button primary small-button"
                      onClick={() => {
                        if (source === 'quick' && nextPendingQuick) {
                          openQuickSlide(nextPendingQuick.slide);
                        } else if (nextPendingSubmission) {
                          openSessionSubmission(nextPendingSubmission);
                        }
                      }}
                    >
                      <Icon name="play" />
                      <span>{'開啟這份簡報'}</span>
                    </button>
                    <button
                      type="button"
                      className="button small-button"
                      disabled={busyKey !== null}
                      onClick={() => {
                        if (source === 'quick' && nextPendingQuick) {
                          void toggleQuickPresented(nextPendingQuick.slide);
                        } else if (nextPendingSubmission) {
                          void toggleSubmissionPresented(nextPendingSubmission);
                        }
                      }}
                    >
                      <Icon name="check" />
                      <span>{'標記已報並跳下一位'}</span>
                    </button>
                  </div>
                </div>
              )}

              {source === 'quick' ? (
                loadingOverview && quickSlides.length === 0 ? (
                  <p className="hint">{'載入直接上傳清單中…'}</p>
                ) : visibleQuickSlides.length === 0 ? (
                  <p className="empty">
                    {quickSlides.length === 0
                      ? '目前還沒有同學直接上傳簡報。請同學到「簡報」頁面的「直接上傳」送出檔案或連結。'
                      : '沒有符合篩選條件的簡報。'}
                  </p>
                ) : (
                  <ul className="slides-sub-list">
                    {visibleQuickSlides.map(({ slide, order }, idx) => {
                      const isPdf = slide.fileMime === 'application/pdf';
                      const busy = busyKey === `q:${slide.id}`;
                      return (
                        <li
                          key={slide.id}
                          className={`slides-sub-row glass-inset${slide.presented ? ' is-presented' : ''}${idx === activeIdx ? ' is-focused' : ''}`}
                          onClick={() => setActiveIdx(idx)}
                        >
                          <div className="slides-sub-main">
                            <div className="slides-sub-who">
                              <span className="slide-order-badge">{`#${order}`}</span>
                              <strong>{quickSlideDisplayWho(slide)}</strong>
                              <span className={`badge ${slide.presented ? 'tone-ok' : 'tone-muted'}`}>
                                {slide.presented ? '已報告' : '待報告'}
                              </span>
                              <span className="hint">{formatDateTimeTaipei(slide.createdAt)}</span>
                            </div>

                            {slide.title && <p className="slides-sub-title">{slide.title}</p>}

                            <p className="hint slides-sub-file">
                              {slide.submissionType === 'link'
                                ? `${detectLinkProvider(slide.linkUrl)} · ${slide.linkUrl}`
                                : slide.fileCleared
                                  ? `${slide.fileName}（檔案已清理釋放空間）`
                                  : `${slide.fileName} · ${formatBytes(slide.fileSize)}`}
                            </p>

                            {slide.note && <p className="slides-sub-note">{`備註：${slide.note}`}</p>}
                          </div>

                          <div className="slides-sub-actions">
                            {slide.submissionType === 'link' ? (
                              <a
                                href={slide.linkUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="button primary small-button"
                              >
                                <Icon name="external" />
                                <span>{'開啟簡報'}</span>
                              </a>
                            ) : slide.hasFile ? (
                              <>
                                {isPdf && (
                                  <a
                                    href={deskQuickSlideFileUrl(slide.id, { inline: true })}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="button primary small-button"
                                  >
                                    <Icon name="play" />
                                    <span>{'預覽播放'}</span>
                                  </a>
                                )}
                                <a
                                  href={deskQuickSlideFileUrl(slide.id)}
                                  className={`button small-button${isPdf ? '' : ' primary'}`}
                                >
                                  <Icon name="download" />
                                  <span>{'下載簡報'}</span>
                                </a>
                              </>
                            ) : null}

                            <button
                              type="button"
                              className="button small-button"
                              disabled={busy}
                              onClick={() => void toggleQuickPresented(slide)}
                            >
                              <Icon name="check" />
                              <span>{slide.presented ? '取消已報' : '標記已報'}</span>
                            </button>
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                )
              ) : loadingSession ? (
                <p className="hint">{'載入此場報告簡報清單中…'}</p>
              ) : visibleSessionSubmissions.length === 0 ? (
                <p className="empty">
                  {sessionSubmissions.length === 0
                    ? '這場報告目前還沒有同學繳交簡報。'
                    : '沒有符合篩選條件的簡報。'}
                </p>
              ) : (
                <ul className="slides-sub-list">
                  {visibleSessionSubmissions.map((sub, idx) => {
                    const isPdf = sub.fileMime === 'application/pdf';
                    const busy = busyKey === `s:${sub.id}`;
                    return (
                      <li
                        key={sub.id}
                        className={`slides-sub-row glass-inset${sub.presented ? ' is-presented' : ''}${idx === activeIdx ? ' is-focused' : ''}`}
                        onClick={() => setActiveIdx(idx)}
                      >
                        <div className="slides-sub-main">
                          <div className="slides-sub-who">
                            <strong>
                              {submissionDisplayWho(sub, selectedSession?.mode ?? 'individual')}
                            </strong>
                            <span className={`badge ${sub.presented ? 'tone-ok' : 'tone-muted'}`}>
                              {sub.presented ? '已報告' : '待報告'}
                            </span>
                            <span className="hint">{formatDateTimeTaipei(sub.updatedAt)}</span>
                          </div>

                          {selectedSession?.mode === 'group' && sub.membersText && (
                            <p className="hint">{`組員：${sub.membersText}`}</p>
                          )}
                          {sub.title && <p className="slides-sub-title">{sub.title}</p>}

                          <p className="hint slides-sub-file">
                            {sub.submissionType === 'link'
                              ? `${detectLinkProvider(sub.linkUrl)} · ${sub.linkUrl}`
                              : sub.fileCleared
                                ? `${sub.fileName}（檔案已清理釋放空間）`
                                : `${sub.fileName} · ${formatBytes(sub.fileSize)}`}
                          </p>

                          {sub.note && <p className="slides-sub-note">{`備註：${sub.note}`}</p>}
                        </div>

                        <div className="slides-sub-actions">
                          {sub.submissionType === 'link' ? (
                            <a
                              href={sub.linkUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="button primary small-button"
                            >
                              <Icon name="external" />
                              <span>{'開啟簡報'}</span>
                            </a>
                          ) : sub.hasFile && selectedSession ? (
                            <>
                              {isPdf && (
                                <a
                                  href={deskSubmissionFileUrl(selectedSession.id, sub.id, { inline: true })}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="button primary small-button"
                                >
                                  <Icon name="play" />
                                  <span>{'預覽播放'}</span>
                                </a>
                              )}
                              <a
                                href={deskSubmissionFileUrl(selectedSession.id, sub.id)}
                                className={`button small-button${isPdf ? '' : ' primary'}`}
                              >
                                <Icon name="download" />
                                <span>{'下載簡報'}</span>
                              </a>
                            </>
                          ) : null}

                          <button
                            type="button"
                            className="button small-button"
                            disabled={busy}
                            onClick={() => void toggleSubmissionPresented(sub)}
                          >
                            <Icon name="check" />
                            <span>{sub.presented ? '取消已報' : '標記已報'}</span>
                          </button>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              )}

              {visibleCount > 0 && (
                <p className="hint desk-kbd-hint">
                  {'講台快捷鍵：方向鍵 ← / → 切換項目，按 Enter 開啟目前選取的簡報。'}
                </p>
              )}
            </section>
          </>
        )}
      </div>
    </main>
  );
}
