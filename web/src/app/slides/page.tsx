'use client';

import type {
  PresentationListResponse,
  PresentationSession,
  PresentationSubmissionSingleResponse,
  QuickSlide,
  QuickSlideListResponse,
  QuickSlideSingleResponse,
} from '@shared/contracts';
import { SLIDE_MAX_FILE_BYTES } from '@shared/slideFiles';
import Link from 'next/link';
import { useCallback, useEffect, useRef, useState, type DragEvent, type ReactNode } from 'react';
import { useConfirm } from '../../components/Confirm';
import { InlineError } from '../../components/Controls';
import { Facts, Group } from '../../components/Group';
import { Icon } from '../../components/Icon';
import { QrLoginCard } from '../../components/QrLoginCard';
import { Scene } from '../../components/Scene';
import { Sheet } from '../../components/Sheet';
import { BlankSay, GroupSkeleton, useRowMemory } from '../../components/Skeleton';
import { HandedIn, nameOf, type HandedInItem } from '../../components/slides/HandedIn';
import { api, apiUpload, preload } from '../../lib/api';
import { isInLine } from '../../lib/auth';
import {
  canStudentSubmit,
  detectLinkProvider,
  formatBytes,
  formatDateKeyShort,
  formatDateTimeTaipei,
  isPastDue,
  quickSlideFileUrl,
  SLIDE_ACCEPT_ATTR,
  slideFileUrl,
  validateSlideFile,
} from '../../lib/slides';
import { useApp } from '../../lib/store';

type Kind = 'file' | 'link';
type SlideView = { mode: 'lobby' } | { mode: 'zone'; id: number } | { mode: 'quick' };

function readViewFromLocation(): SlideView {
  try {
    const raw = new URLSearchParams(window.location.search).get('p');
    if (raw === 'quick') return { mode: 'quick' };
    if (raw && /^\d+$/.test(raw)) {
      const id = Number(raw);
      if (Number.isSafeInteger(id) && id > 0) return { mode: 'zone', id };
    }
  } catch {
    // ignore
  }
  return { mode: 'lobby' };
}

export default function SlidesPage() {
  const app = useApp();
  const [reports, setReports] = useState<PresentationSession[] | null>(null);
  const [slides, setSlides] = useState<QuickSlide[]>([]);
  const [error, setError] = useState('');
  const [view, setView] = useState<SlideView>({ mode: 'lobby' });
  const [closedOpen, setClosedOpen] = useState(false);
  const [inspectedQuick, setInspectedQuick] = useState<QuickSlide | null>(null);
  const [copiedUrl, setCopiedUrl] = useState(false);

  const [creatingZone, setCreatingZone] = useState(false);
  const [newZoneTitle, setNewZoneTitle] = useState('');
  const [newZoneBusy, setNewZoneBusy] = useState(false);
  const [newZoneError, setNewZoneError] = useState('');

  useEffect(() => {
    setView(readViewFromLocation());
    const onPopState = () => {
      setView(readViewFromLocation());
      setCopiedUrl(false);
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  const navigateView = useCallback((next: SlideView, replace = false) => {
    setView(next);
    setCopiedUrl(false);
    try {
      const u = new URL(window.location.href);
      if (next.mode === 'lobby') u.searchParams.delete('p');
      else if (next.mode === 'quick') u.searchParams.set('p', 'quick');
      else u.searchParams.set('p', String(next.id));
      const nextUrl = `${u.pathname}${u.search}`;
      if (replace) window.history.replaceState(null, '', nextUrl);
      else window.history.pushState(null, '', nextUrl);
    } catch {
      // ignore
    }
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }, []);

  const load = useCallback(async () => {
    setError('');
    const [reportRes, slideRes] = await Promise.allSettled([
      api<PresentationListResponse>('/api/presentations'),
      api<QuickSlideListResponse>('/api/quick-slides'),
    ]);
    const errors: string[] = [];
    if (reportRes.status === 'fulfilled') {
      setReports(reportRes.value.data);
    } else {
      errors.push((reportRes.reason as Error).message || '讀不到上傳區清單。');
    }
    if (slideRes.status === 'fulfilled') {
      setSlides(slideRes.value.data);
    } else {
      errors.push((slideRes.reason as Error).message || '讀不到臨時上傳紀錄。');
    }
    if (errors.length > 0) setError(errors[0]!);
  }, []);

  useEffect(() => {
    if (!app.sessionReady) preload('/api/presentations', '/api/quick-slides');
  }, [app.sessionReady]);

  useEffect(() => {
    if (!app.sessionReady) return;
    if (app.user) {
      void load();
    } else {
      setReports(null);
      setSlides([]);
      setInspectedQuick(null);
    }
  }, [app.sessionReady, app.user, load]);

  const open = (reports ?? []).filter((p) => p.status === 'open');
  useRowMemory('reports', reports && open.length);
  const closed = (reports ?? []).filter((p) => p.status === 'closed');
  const missing = open.filter((p) => !p.mySubmission && canStudentSubmit(p).ok).length;
  const activeZone = view.mode === 'zone' ? (reports ?? []).find((p) => p.id === view.id) ?? null : null;

  const createZoneNow = async () => {
    if (newZoneBusy) return;
    setNewZoneBusy(true);
    setNewZoneError('');
    try {
      const res = await api<{ success: true; data: PresentationSession }>('/api/classroom-desk/presentations', {
        method: 'POST',
        body: newZoneTitle.trim() ? { title: newZoneTitle.trim() } : {},
      });
      setCreatingZone(false);
      setNewZoneTitle('');
      navigateView({ mode: 'zone', id: res.data.id });
      await load();
    } catch (e) {
      setNewZoneError((e as Error).message);
    } finally {
      setNewZoneBusy(false);
    }
  };

  const copyZoneLink = async (zoneId: number) => {
    try {
      await navigator.clipboard.writeText(`${window.location.origin}/slides/?p=${zoneId}`);
      setCopiedUrl(true);
      window.setTimeout(() => setCopiedUrl(false), 2000);
    } catch {
      // ignore
    }
  };

  const retryKey = (
    <button type="button" className="key is-small is-sky" onClick={() => void load()}>
      <Icon name="refresh" />
      {'再試一次'}
    </button>
  );

  const sceneTitle =
    view.mode === 'zone'
      ? activeZone?.subject || '簡報上傳區'
      : view.mode === 'quick'
        ? '次要上傳'
        : '簡報上傳區';

  const say = !app.sessionReady
    ? <BlankSay />
    : !app.online
      ? '沒有網路'
      : !app.user
        ? '你是誰？'
        : error && !reports
          ? '讀不到簡報'
          : view.mode === 'zone'
            ? activeZone
              ? activeZone.title
              : reports
                ? '找不到上傳區'
                : <BlankSay />
            : view.mode === 'quick'
              ? '臨時自由上傳'
              : missing > 0
                ? `還有 ${missing} 份未交`
                : open.length > 0
                  ? `${open.length} 個開放中`
                  : '目前沒有開放的上傳區';

  const below = !app.sessionReady
    ? null
    : !app.online || (Boolean(app.user) && Boolean(error) && !reports)
      ? retryKey
      : !app.user
        ? null
        : view.mode === 'zone' && activeZone
          ? (
            <>
              <button type="button" className="key is-small is-sky" onClick={() => void copyZoneLink(activeZone.id)}>
                <Icon name="link" />
                {copiedUrl ? '已複製連結' : '複製連結'}
              </button>
              {app.isAdmin && (
                <Link href={`/slides/admin/?p=${activeZone.id}`} className="key is-small is-sky">
                  {'管理此區'}
                  <Icon name="chevronRight" />
                </Link>
              )}
            </>
          )
          : view.mode === 'lobby' && app.isAdmin
            ? (
              <>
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
                <Link href="/slides/admin/" className="key is-small is-sky">
                  {'管理'}
                  <Icon name="chevronRight" />
                </Link>
              </>
            )
            : null;

  const deskHref = view.mode === 'zone' && activeZone ? `/slides/desk/?p=${activeZone.id}` : '/slides/desk/';

  return (
    <main className="page">
      <Scene
        title={sceneTitle}
        say={say}
        left={
          view.mode !== 'lobby' ? (
            <button
              type="button"
              className="key is-square is-sky"
              aria-label="回到所有上傳區"
              onClick={() => navigateView({ mode: 'lobby' })}
            >
              <Icon name="chevronLeft" />
            </button>
          ) : undefined
        }
        right={
          <Link href={deskHref} className="key is-square is-sky" aria-label="班級電腦">
            <Icon name="monitor" />
          </Link>
        }
        below={below}
      />

      <div className={`ground is-narrow is-stack${app.online ? '' : ' is-stale'}`}>
        {!app.sessionReady ? (
          <GroupSkeleton name="reports" />
        ) : !app.user ? (
          <>
            <button type="button" className="key is-line is-big" onClick={app.login}>
              {'用 LINE 登入'}
            </button>
            {!isInLine() && (
              <QrLoginCard
                target="admin"
                compact
                onApproved={({ user }) => {
                  if (user) app.setUser(user, true);
                  else window.location.reload();
                }}
              />
            )}
          </>
        ) : (
          <>
            {error && <InlineError message={error} onRetry={() => void load()} />}
            {!reports && !error && <GroupSkeleton name="reports" />}

            {/* Level A: Lobby — choose which upload zone to enter */}
            {view.mode === 'lobby' && reports && (
              <>
                {open.length > 0 ? (
                  <Group title="開放中的上傳區">
                    <ul className="zone-list">
                      {open.map((p) => (
                        <ZoneLobbyCard key={p.id} zone={p} onOpen={() => navigateView({ mode: 'zone', id: p.id })} />
                      ))}
                    </ul>
                  </Group>
                ) : (
                  <div className="zone-empty">
                    <p>{'目前還沒有開放中的簡報上傳區。'}</p>
                    {app.isAdmin && (
                      <button
                        type="button"
                        className="key is-main"
                        onClick={() => {
                          setNewZoneError('');
                          setCreatingZone(true);
                        }}
                      >
                        <Icon name="plus" />
                        {'立即開新上傳區'}
                      </button>
                    )}
                  </div>
                )}

                {/* Secondary entry: ad-hoc quick upload */}
                <button
                  type="button"
                  className="zone-secondary"
                  onClick={() => navigateView({ mode: 'quick' })}
                >
                  <span className="zone-secondary-main">
                    <strong>{'臨時自由上傳'}</strong>
                    <span>
                      {slides.length > 0
                        ? `不指定場次 · 你已交 ${slides.length} 份`
                        : '不指定場次的臨時檔案或連結'}
                    </span>
                  </span>
                  <Icon name="chevronRight" />
                </button>

                {/* Collapsed closed zones */}
                {closed.length > 0 && (
                  <div className="zone-fold">
                    <button
                      type="button"
                      className="zone-fold-btn"
                      aria-expanded={closedOpen}
                      onClick={() => setClosedOpen((v) => !v)}
                    >
                      <span>{`已結束的上傳區（${closed.length}）`}</span>
                      <Icon name="chevronDown" />
                    </button>
                    {closedOpen && (
                      <ul className="zone-list">
                        {closed.map((p) => (
                          <ZoneLobbyCard key={p.id} zone={p} onOpen={() => navigateView({ mode: 'zone', id: p.id })} />
                        ))}
                      </ul>
                    )}
                  </div>
                )}
              </>
            )}

            {/* Level B: Dedicated single upload zone page */}
            {view.mode === 'zone' && reports && (
              activeZone ? (
                <ZoneUploadPanel
                  key={activeZone.id}
                  zone={activeZone}
                  isAdmin={app.isAdmin}
                  online={app.online}
                  onChanged={() => void load()}
                />
              ) : (
                <div className="zone-empty">
                  <p>{'找不到這個上傳區，可能已經被刪除或連結有誤。'}</p>
                  <button type="button" className="key is-main" onClick={() => navigateView({ mode: 'lobby' }, true)}>
                    {'回到所有上傳區'}
                  </button>
                </div>
              )
            )}

            {/* Secondary Level B: Quick ad-hoc upload page */}
            {view.mode === 'quick' && reports && (
              <>
                <p className="zone-quiet-note">
                  {'這裡是不指定場次的臨時上傳區；如果是課堂指定報告，請點左上角返回選擇對應的上傳區。'}
                </p>
                <section className="zone-panel">
                  <div className="zone-panel-head">
                    <div className="zone-panel-dest">
                      <span className="zone-panel-dest-left">
                        <Icon name="upload" />
                        <span className="zone-panel-dest-name">{'臨時自由上傳'}</span>
                      </span>
                    </div>
                  </div>
                  <div className="zone-panel-body">
                    <InlineUploadForm
                      report={null}
                      online={app.online}
                      submitLabel="交到臨時自由上傳"
                      onSent={() => void load()}
                    />
                  </div>
                </section>
                {slides.length > 0 && (
                  <Group title={`我在此區交過的（${slides.length}）`}>
                    <ul className="list">
                      {slides.map((slide) => (
                        <li key={slide.id}>
                          <button type="button" className="list-main" onClick={() => setInspectedQuick(slide)}>
                            <span className="song-name">{nameOf(slide)}</span>
                          </button>
                          {slide.presented && <span className="tag cat-bring">{'報告過了'}</span>}
                          <Icon name="chevronRight" />
                        </li>
                      ))}
                    </ul>
                  </Group>
                )}
              </>
            )}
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
              {newZoneBusy ? '建立中…' : '立即開啟'}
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
            <p className="is-centred-text">{'開啟後，在 LINE 群組傳「/簡報」或「上傳簡報」就會回覆這個上傳區的卡片。'}</p>
          </div>
        </Sheet>
      )}

      {inspectedQuick && (
        <Sheet title={nameOf(inspectedQuick)} onClose={() => setInspectedQuick(null)}>
          <Handed
            item={inspectedQuick}
            preview={quickSlideFileUrl(inspectedQuick.id, { inline: true })}
            download={quickSlideFileUrl(inspectedQuick.id, { raw: true })}
            remove={`/api/quick-slides/${inspectedQuick.id}`}
            onRemoved={() => {
              setInspectedQuick(null);
              void load();
            }}
          />
        </Sheet>
      )}
    </main>
  );
}

function ZoneLobbyCard({ zone: p, onOpen }: { zone: PresentationSession; onOpen: () => void }) {
  let state = '未交';
  let tone = '';
  if (p.mySubmission) {
    state = p.mySubmission.presented ? '已報告' : '已交';
    tone = ' cat-bring';
  } else if (!canStudentSubmit(p).ok) {
    state = p.status === 'closed' ? '已結束' : '已截止';
  } else if (isPastDue(p.dueAt)) {
    state = '可補交';
    tone = ' cat-exam';
  } else if (p.dueAt) {
    state = `${dayOf(p.dueAt)} 截止`;
    tone = ' cat-homework';
  }

  const metaParts: string[] = [];
  if (p.subject) metaParts.push(p.subject);
  if (p.presentationDate) metaParts.push(`${formatDateKeyShort(p.presentationDate)} 報告`);
  if (p.mode === 'group') metaParts.push('一組一份');
  metaParts.push(`${p.submissionCount} 份`);

  return (
    <li>
      <button
        type="button"
        className={`zone-card${p.mySubmission ? ' is-submitted' : ''}`}
        onClick={onOpen}
      >
        <span className="zone-card-body">
          <span className="zone-card-top">
            <span className="zone-card-title">{p.title}</span>
          </span>
          <span className="zone-card-meta">{metaParts.join(' · ')}</span>
          {p.mySubmission && (
            <span className="zone-card-mine">
              <Icon name="check" />
              <span>{nameOf(p.mySubmission)}</span>
            </span>
          )}
        </span>
        <span className="zone-card-right">
          {state && <span className={`tag${tone}`}>{state}</span>}
          <Icon name="chevronRight" />
        </span>
      </button>
    </li>
  );
}

function ZoneUploadPanel({
  zone,
  isAdmin,
  online,
  onChanged,
}: {
  zone: PresentationSession;
  isAdmin: boolean;
  online: boolean;
  onChanged: () => void;
}) {
  const mine = zone.mySubmission;
  const state = canStudentSubmit(zone);
  const canSend = state.ok || isAdmin;
  const [replacing, setReplacing] = useState(false);

  const headClass = mine && !replacing ? ' is-done' : !canSend ? ' is-closed' : '';
  const statusLabel =
    mine && !replacing
      ? mine.presented
        ? '已完成繳交 · 已報告'
        : '已完成繳交'
      : !canSend
        ? zone.status === 'closed'
          ? '此上傳區已關閉'
          : '已超過截止時間'
        : replacing
          ? '更換已交的簡報'
          : '開放上傳中';

  const chips: string[] = [
    zone.mode === 'group' ? '一組一份' : '一人一份',
    `目前 ${zone.submissionCount} 份`,
  ];
  if (zone.presentationDate) chips.push(`報告日 ${formatDateKeyShort(zone.presentationDate)}`);
  if (zone.dueAt) chips.push(`截止 ${formatDateTimeTaipei(zone.dueAt)}`);

  const shortTitle = zone.title.length > 18 ? `${zone.title.slice(0, 18)}…` : zone.title;

  return (
    <section className="zone-panel">
      <div className={`zone-panel-head${headClass}`}>
        <div className="zone-panel-dest">
          <span className="zone-panel-dest-left">
            <Icon name={mine && !replacing ? 'checkCircle' : canSend ? 'upload' : 'lock'} />
            <span className="zone-panel-dest-name">{statusLabel}</span>
          </span>
        </div>
        <div className="zone-panel-chips">
          {chips.map((c) => (
            <span key={c}>{c}</span>
          ))}
        </div>
        {zone.description && <p className="zone-panel-desc">{zone.description}</p>}
      </div>

      <div className="zone-panel-body">
        {mine && !replacing ? (
          <>
            <Facts
              rows={[
                mine.groupLabel && ['組別', mine.groupLabel],
                mine.membersText && ['組員', mine.membersText],
                ['繳交時間', formatDateTimeTaipei(mine.updatedAt)],
              ]}
            />
            <Handed
              item={mine}
              preview={slideFileUrl(zone.id, mine.id, { inline: true })}
              download={slideFileUrl(zone.id, mine.id, { raw: true })}
              remove={canSend ? `/api/presentations/${zone.id}/submissions/${mine.id}` : null}
              onRemoved={onChanged}
            />
            {canSend && (
              <button type="button" className="key is-big" onClick={() => setReplacing(true)}>
                <Icon name="upload" />
                {'更換檔案或連結'}
              </button>
            )}
          </>
        ) : canSend ? (
          <InlineUploadForm
            report={zone}
            online={online}
            submitLabel={mine ? `更新「${shortTitle}」的簡報` : `交到「${shortTitle}」`}
            onCancel={replacing ? () => setReplacing(false) : undefined}
            onSent={() => {
              setReplacing(false);
              onChanged();
            }}
          />
        ) : (
          <p className="is-centred-text">{state.reason}</p>
        )}
      </div>
    </section>
  );
}

function InlineUploadForm({
  report,
  online,
  submitLabel,
  onCancel,
  onSent,
}: {
  /** Null for secondary quick-slide upload. */
  report: PresentationSession | null;
  online: boolean;
  submitLabel: string;
  onCancel?: () => void;
  onSent: () => void;
}) {
  const mine = report?.mySubmission;
  const isGroup = report?.mode === 'group';
  const [kind, setKind] = useState<Kind>(mine?.submissionType === 'link' ? 'link' : 'file');
  const [file, setFile] = useState<File | null>(null);
  const [dragging, setDragging] = useState(false);
  const [linkUrl, setLinkUrl] = useState(mine?.linkUrl ?? '');
  const [groupLabel, setGroupLabel] = useState(mine?.groupLabel ?? '');
  const [membersText, setMembersText] = useState(mine?.membersText ?? '');
  const [title, setTitle] = useState(mine?.title ?? '');
  const [note, setNote] = useState(mine?.note ?? '');
  const [progress, setProgress] = useState<number | null>(null);
  const [error, setError] = useState('');

  const shown = useRef(true);
  const uploadAbort = useRef<AbortController | null>(null);
  const progressRef = useRef<number | null>(progress);
  progressRef.current = progress;
  const closingByUserRef = useRef(false);

  useEffect(() => {
    shown.current = true;
    return () => {
      shown.current = false;
      uploadAbort.current?.abort();
      uploadAbort.current = null;
    };
  }, []);

  const busy = progress !== null;
  const fileProblem = file ? validateSlideFile(file) : null;
  const hasContent = kind === 'file' ? file !== null && !fileProblem : linkUrl.trim() !== '';
  const ready = hasContent && (!isGroup || groupLabel.trim() !== '');
  const detectedProvider = linkUrl.trim().startsWith('http') ? detectLinkProvider(linkUrl.trim()) : '';

  const cancelUpload = () => {
    const nearComplete = (progressRef.current ?? 0) >= 99;
    closingByUserRef.current = true;
    uploadAbort.current?.abort();
    uploadAbort.current = null;
    setProgress(null);
    if (nearComplete) {
      onSent();
    } else {
      setError('已取消上傳。');
    }
  };

  const send = async () => {
    if (!ready || busy) return;
    setError('');
    setProgress(0);
    closingByUserRef.current = false;
    const controller = new AbortController();
    uploadAbort.current = controller;
    const path = report ? `/api/presentations/${report.id}/submissions` : '/api/quick-slides';
    const words = {
      title: title.trim(),
      note: note.trim(),
      ...(report && { groupLabel: groupLabel.trim(), membersText: membersText.trim() }),
    };
    try {
      if (kind === 'link') {
        await api<PresentationSubmissionSingleResponse | QuickSlideSingleResponse>(path, {
          method: 'POST',
          signal: controller.signal,
          body: { ...words, linkUrl: linkUrl.trim() },
        });
      } else if (file) {
        const form = new FormData();
        form.append('file', file);
        for (const [name, value] of Object.entries(words)) if (value || report) form.append(name, value);
        await apiUpload<PresentationSubmissionSingleResponse | QuickSlideSingleResponse>(path, form, {
          signal: controller.signal,
          onProgress: (done) => {
            if (shown.current) setProgress(done);
          },
        });
      }
      if (shown.current) {
        setFile(null);
        setProgress(null);
        if (!report) {
          setLinkUrl('');
          setTitle('');
          setNote('');
        }
        onSent();
      }
    } catch (e) {
      if (!shown.current || closingByUserRef.current) return;
      setError((e as Error).message || '沒有交出去，請再試一次。');
      setProgress(null);
    } finally {
      if (uploadAbort.current === controller) uploadAbort.current = null;
    }
  };

  const handleDrop = (e: DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setDragging(false);
    if (busy) return;
    const dropped = e.dataTransfer.files[0];
    if (dropped) {
      setKind('file');
      setFile(dropped);
    }
  };

  return (
    <form
      className="edit"
      onDragOver={(e) => {
        e.preventDefault();
        if (!busy) setDragging(true);
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target) setDragging(false);
      }}
      onDrop={handleDrop}
      onSubmit={(e) => {
        e.preventDefault();
        void send();
      }}
    >
      <div className="segmented" role="tablist" aria-label="上傳方式">
        <button
          type="button"
          role="tab"
          aria-selected={kind === 'file'}
          disabled={busy}
          onClick={() => setKind('file')}
        >
          {'上傳檔案'}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={kind === 'link'}
          disabled={busy}
          onClick={() => setKind('link')}
        >
          {'貼上連結'}
        </button>
      </div>

      {kind === 'file' ? (
        file ? (
          <div className="zone-file-pill">
            <Icon name="file" />
            <div className="zone-file-meta">
              <strong>{file.name}</strong>
              <span>{formatBytes(file.size)}</span>
            </div>
            <PickFile className="key is-small" disabled={busy} onPick={setFile}>
              {'更換'}
            </PickFile>
          </div>
        ) : (
          <PickFile
            className={`zone-dropzone${dragging ? ' is-drag' : ''}`}
            disabled={busy}
            onPick={setFile}
          >
            <Icon name="upload" />
            <strong>{'點此選擇簡報檔案，或拖曳到此'}</strong>
            <span>{`支援 PPTX、PDF、PPT、KEY、ODP（上限 ${Math.round(SLIDE_MAX_FILE_BYTES / (1024 * 1024))} MB）`}</span>
          </PickFile>
        )
      ) : (
        <>
          <input
            className="input"
            type="url"
            aria-label="簡報連結"
            value={linkUrl}
            disabled={busy}
            onChange={(e) => setLinkUrl(e.target.value)}
            placeholder="貼上 Google 簡報、Canva、OneDrive 或 Figma 連結"
            maxLength={1024}
          />
          <p className="zone-link-hint">
            <span>{'記得開啟「知道連結的人都能看」權限。'}</span>
            {detectedProvider && <span className="zone-link-provider">{`✓ ${detectedProvider}`}</span>}
          </p>
        </>
      )}

      {kind === 'file' && fileProblem && <InlineError message={fileProblem} />}

      {isGroup && (
        <>
          <input
            className="input"
            aria-label="組別"
            value={groupLabel}
            disabled={busy}
            onChange={(e) => setGroupLabel(e.target.value)}
            placeholder="第幾組（必填）"
            maxLength={40}
          />
          <input
            className="input"
            aria-label="組員"
            value={membersText}
            disabled={busy}
            onChange={(e) => setMembersText(e.target.value)}
            placeholder="組員名單（可不填）"
            maxLength={200}
          />
        </>
      )}

      <input
        className="input"
        aria-label="簡報名稱"
        value={title}
        disabled={busy}
        onChange={(e) => setTitle(e.target.value)}
        placeholder="簡報名稱（可不填）"
        maxLength={120}
      />
      <input
        className="input"
        aria-label="備註"
        value={note}
        disabled={busy}
        onChange={(e) => setNote(e.target.value)}
        placeholder="給老師或同學的備註（可不填）"
        maxLength={500}
      />

      {busy && (
        <div className="zone-progress">
          <div className="zone-progress-bar" aria-hidden="true">
            <i style={{ transform: `scaleX(${Math.max(0.04, (progress ?? 0) / 100)})` }} />
          </div>
          <div className="zone-progress-row">
            <span>{kind === 'file' && progress < 99 ? `上傳中 ${progress}%` : '處理中，快好了…'}</span>
            <button type="button" className="link-button" onClick={cancelUpload}>
              {'中斷'}
            </button>
          </div>
        </div>
      )}

      {error && <InlineError message={error} />}

      <button
        type="submit"
        className="key is-main is-big zone-submit-btn"
        disabled={!ready || busy || !online}
      >
        <Icon name="upload" />
        <span>{busy ? '上傳中…' : submitLabel}</span>
      </button>

      {onCancel && !busy && (
        <button type="button" className="key is-big" onClick={onCancel}>
          {'取消更換'}
        </button>
      )}
    </form>
  );
}

/** 12.31, in Taipei. */
function dayOf(iso: string): string {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Taipei', month: 'numeric', day: 'numeric' }).format(new Date(iso));
  return parts.replace('/', '.');
}

/** A key or dropzone that opens the file chooser. */
function PickFile({
  className,
  disabled = false,
  onPick,
  children,
}: {
  className: string;
  disabled?: boolean;
  onPick: (file: File) => void;
  children: ReactNode;
}) {
  return (
    <label className={className} aria-disabled={disabled || undefined}>
      {children}
      <input
        type="file"
        accept={SLIDE_ACCEPT_ATTR}
        disabled={disabled}
        className="visually-hidden"
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = '';
          if (file && !disabled) onPick(file);
        }}
      />
    </label>
  );
}

/** What was handed in, with the ways to open it and to take it back. */
function Handed({
  item,
  preview,
  download,
  remove,
  onRemoved,
}: {
  item: HandedInItem;
  preview: string;
  download: string;
  /** Null when it can no longer be taken back. */
  remove: string | null;
  onRemoved: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const { confirm, sheet } = useConfirm();

  const takeBack = async () => {
    if (!remove || busy || !(await confirm('收回這一份？', '收回後就看不到了，要再交一次。', '收回', true))) return;
    setBusy(true);
    setError('');
    try {
      await api(remove, { method: 'DELETE' });
      onRemoved();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="edit">
      <HandedIn item={item} preview={preview} download={download}>
        {remove && (
          <button type="button" className="key cat-exam" disabled={busy} onClick={() => void takeBack()}>
            {busy ? '收回中…' : '收回'}
          </button>
        )}
      </HandedIn>
      {error && <InlineError message={error} />}
      {sheet}
    </div>
  );
}
