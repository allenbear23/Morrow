'use client';

import type {
  PresentationListResponse,
  PresentationSession,
  PresentationSubmissionSingleResponse,
  QuickSlide,
  QuickSlideListResponse,
  QuickSlideSingleResponse,
} from '@shared/contracts';
import Link from 'next/link';
import { useCallback, useEffect, useRef, useState, type DragEvent, type ReactNode } from 'react';
import { useConfirm } from '../../components/Confirm';
import { InlineError } from '../../components/Controls';
import { Facts, Group } from '../../components/Group';
import { Icon } from '../../components/Icon';
import { Scene } from '../../components/Scene';
import { Sheet } from '../../components/Sheet';
import { BlankKey, BlankSay, GroupSkeleton, useLikelySignedIn, useRowMemory } from '../../components/Skeleton';
import { HandedIn, nameOf, type HandedInItem } from '../../components/slides/HandedIn';
import { api, apiUpload, preload } from '../../lib/api';
import {
  canStudentSubmit,
  formatBytes,
  formatDateTimeTaipei,
  isPastDue,
  quickSlideFileUrl,
  SLIDE_ACCEPT_ATTR,
  slideFileUrl,
  validateSlideFile,
} from '../../lib/slides';
import { useApp } from '../../lib/store';

type Kind = 'file' | 'link';

/** Which card is open: handing something in, or looking at what was handed in. */
type Panel =
  | { show: 'send'; kind: Kind; file: File | null; report: PresentationSession | null }
  | { show: 'report'; id: number }
  | { show: 'mine'; slide: QuickSlide }
  | null;

export default function SlidesPage() {
  const app = useApp();
  const likelySignedIn = useLikelySignedIn();
  const [reports, setReports] = useState<PresentationSession[] | null>(null);
  const [slides, setSlides] = useState<QuickSlide[]>([]);
  const [error, setError] = useState('');
  const [panel, setPanel] = useState<Panel>(null);
  const [focusedZoneId, setFocusedZoneId] = useState<number | null>(null);
  const deepLinkAppliedRef = useRef(false);
  const [creatingZone, setCreatingZone] = useState(false);
  const [newZoneTitle, setNewZoneTitle] = useState('');
  const [newZoneBusy, setNewZoneBusy] = useState(false);
  const [newZoneError, setNewZoneError] = useState('');

  useEffect(() => {
    try {
      const raw = new URLSearchParams(window.location.search).get('p');
      if (raw && /^\d+$/.test(raw)) {
        const id = Number(raw);
        if (Number.isSafeInteger(id) && id > 0) setFocusedZoneId(id);
      }
    } catch {
      // ignore
    }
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
      errors.push((reportRes.reason as Error).message || '讀不到報告清單。');
    }
    if (slideRes.status === 'fulfilled') {
      setSlides(slideRes.value.data);
    } else {
      errors.push((slideRes.reason as Error).message || '讀不到直接交的簡報。');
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
      setPanel(null);
    }
  }, [app.sessionReady, app.user, load]);

  const open = (reports ?? []).filter((p) => p.status === 'open');
  useRowMemory('reports', reports && open.length);
  const closed = (reports ?? []).filter((p) => p.status === 'closed');
  const missing = open.filter((p) => !p.mySubmission && canStudentSubmit(p).ok).length;
  const focusedZone = focusedZoneId !== null ? (reports ?? []).find((p) => p.id === focusedZoneId) ?? null : null;
  const report = panel?.show === 'report' ? (reports ?? []).find((p) => p.id === panel.id) : undefined;

  // Auto-open the specific upload zone when arriving from a LINE card (?p=<id>).
  useEffect(() => {
    if (deepLinkAppliedRef.current || !focusedZone) return;
    deepLinkAppliedRef.current = true;
    if (focusedZone.mySubmission || !canStudentSubmit(focusedZone).ok) {
      setPanel({ show: 'report', id: focusedZone.id });
    } else {
      setPanel({ show: 'send', kind: 'file', file: null, report: focusedZone });
    }
  }, [focusedZone]);

  const close = () => setPanel(null);
  const defaultTargetZone = focusedZone && canStudentSubmit(focusedZone).ok ? focusedZone : null;
  const sendFile = (file: File | null) => setPanel({ show: 'send', kind: 'file', file, report: defaultTargetZone });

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
      setFocusedZoneId(res.data.id);
      try {
        const u = new URL(window.location.href);
        u.searchParams.set('p', String(res.data.id));
        window.history.replaceState(null, '', `${u.pathname}${u.search}`);
      } catch {
        // ignore
      }
      await load();
    } catch (e) {
      setNewZoneError((e as Error).message);
    } finally {
      setNewZoneBusy(false);
    }
  };

  const retryKey = (
    <button type="button" className="key is-small is-sky" onClick={() => void load()}>
      <Icon name="refresh" />
      {'再試一次'}
    </button>
  );

  const say = !app.sessionReady
    ? <BlankSay />
    : !app.online
      ? '沒有網路'
      : !app.user
        ? '你是誰？'
        : error && !reports
          ? '讀不到簡報'
          : focusedZone
            ? focusedZone.title
            : missing > 0
              ? `還有 ${missing} 份要交`
              : '要交什麼？';

  const below = !app.sessionReady
    ? null
    : !app.online || (Boolean(app.user) && Boolean(error) && !reports)
      ? retryKey
      : app.isAdmin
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

  return (
    <main className="page">
      <Scene
        title="簡報"
        say={say}
        right={
          <Link
            href={focusedZone ? `/slides/desk/?p=${focusedZone.id}` : '/slides/desk/'}
            className="key is-square is-sky"
            aria-label="班級電腦"
          >
            <Icon name="monitor" />
          </Link>
        }
        below={below}
      />
      <div
        className={`ground is-narrow is-stack${app.online ? '' : ' is-stale'}`}
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          e.preventDefault();
          if (app.user) sendFile(e.dataTransfer.files[0] ?? null);
        }}
      >
        {!app.sessionReady ? (
          <>
            {likelySignedIn && (
              <div className="key-pair">
                <BlankKey />
                <BlankKey />
              </div>
            )}
            <GroupSkeleton name="reports" />
          </>
        ) : !app.user ? (
          <button type="button" className="key is-line is-big" onClick={app.login}>
            {'用 LINE 登入'}
          </button>
        ) : (
          <>
            {focusedZone && (
              <p className="fact">
                <span>{`指定上傳區：${focusedZone.title}`}</span>
                <button
                  type="button"
                  className="link-button"
                  onClick={() => {
                    setFocusedZoneId(null);
                    try {
                      window.history.replaceState(null, '', window.location.pathname);
                    } catch {
                      // ignore
                    }
                  }}
                >
                  {'切換全部'}
                </button>
              </p>
            )}
            <div className="key-pair">
              <PickFile className="key is-main is-big" onPick={sendFile}>
                <Icon name="file" />
                {'檔案'}
              </PickFile>
              <button
                type="button"
                className="key is-big"
                onClick={() => setPanel({ show: 'send', kind: 'link', file: null, report: defaultTargetZone })}
              >
                <Icon name="link" />
                {'連結'}
              </button>
            </div>

            {error && <InlineError message={error} onRetry={() => void load()} />}
            {!reports && !error && <GroupSkeleton name="reports" />}

            {open.length > 0 && (
              <Group title="指定報告">
                <ul className="list">
                  {open.map((p) => (
                    <ReportRow key={p.id} report={p} onOpen={() => setPanel({ show: 'report', id: p.id })} />
                  ))}
                </ul>
              </Group>
            )}
            {slides.length > 0 && (
              <Group title="我交的">
                <ul className="list">
                  {slides.map((slide) => (
                    <li key={slide.id}>
                      <button type="button" className="list-main" onClick={() => setPanel({ show: 'mine', slide })}>
                        <span className="song-name">{nameOf(slide)}</span>
                      </button>
                      {slide.presented && <span className="tag">{'報告過了'}</span>}
                      <Icon name="chevronRight" />
                    </li>
                  ))}
                </ul>
              </Group>
            )}
            {closed.length > 0 && (
              <Group title="結束了">
                <ul className="list">
                  {closed.map((p) => (
                    <ReportRow key={p.id} report={p} onOpen={() => setPanel({ show: 'report', id: p.id })} />
                  ))}
                </ul>
              </Group>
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
            <p className="is-centred-text">{'開啟後，在 LINE 群組傳「/簡報」就會回覆這個上傳區的卡片。'}</p>
          </div>
        </Sheet>
      )}
      {panel?.show === 'send' && (
        <SendSheet
          kind={panel.kind}
          file={panel.file}
          report={panel.report}
          onClose={(reload) => {
            close();
            if (reload) void load();
          }}
          onSent={() => {
            close();
            void load();
          }}
        />
      )}
      {report && (
        <ReportSheet
          report={report}
          onClose={close}
          onChanged={() => void load()}
          onSend={(kind, file) => setPanel({ show: 'send', kind, file, report })}
        />
      )}
      {panel?.show === 'mine' && (
        <Sheet title={nameOf(panel.slide)} onClose={close}>
          <Handed
            item={panel.slide}
            preview={quickSlideFileUrl(panel.slide.id, { inline: true })}
            download={quickSlideFileUrl(panel.slide.id, { raw: true })}
            remove={`/api/quick-slides/${panel.slide.id}`}
            onRemoved={() => {
              close();
              void load();
            }}
          />
        </Sheet>
      )}
    </main>
  );
}

function ReportRow({ report: p, onOpen }: { report: PresentationSession; onOpen: () => void }) {
  let state = '';
  let tone = '';
  if (p.mySubmission) {
    state = p.mySubmission.presented ? '報告過了' : '交了';
    tone = ' cat-bring';
  } else if (!canStudentSubmit(p).ok) {
    state = '沒交';
  } else if (isPastDue(p.dueAt)) {
    state = '可以補交';
    tone = ' cat-exam';
  } else if (p.dueAt) {
    state = `${dayOf(p.dueAt)} 截止`;
    tone = ' cat-homework';
  }
  return (
    <li>
      <button type="button" className="list-main" onClick={onOpen}>
        <span className="song-name">{p.title}</span>
      </button>
      {state && <span className={`tag${tone}`}>{state}</span>}
      <Icon name="chevronRight" />
    </li>
  );
}

/** 12.31, in Taipei. */
function dayOf(iso: string): string {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Taipei', month: 'numeric', day: 'numeric' }).format(new Date(iso));
  return parts.replace('/', '.');
}

/** A key that opens the file chooser. */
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

function ReportSheet({ report: p, onClose, onChanged, onSend }: {
  report: PresentationSession;
  onClose: () => void;
  onChanged: () => void;
  onSend: (kind: Kind, file: File | null) => void;
}) {
  const app = useApp();
  const mine = p.mySubmission;
  const state = canStudentSubmit(p);
  const canSend = state.ok || app.isAdmin;
  const facts: Parameters<typeof Facts>[0]['rows'] = [
    p.presentationDate && ['報告', dayOf(`${p.presentationDate}T12:00:00+08:00`)],
    p.dueAt && ['截止', formatDateTimeTaipei(p.dueAt).replace('/', '.')],
    mine?.groupLabel && ['組別', mine.groupLabel],
  ];

  return (
    <Sheet title={p.title} onClose={onClose}>
      <div className="edit">
        {p.description && <p>{p.description}</p>}
        <Facts rows={facts} />
        {mine && (
          <Handed
            item={mine}
            preview={slideFileUrl(p.id, mine.id, { inline: true })}
            download={slideFileUrl(p.id, mine.id, { raw: true })}
            remove={canSend ? `/api/presentations/${p.id}/submissions/${mine.id}` : null}
            onRemoved={onChanged}
          />
        )}
        {canSend ? (
          <div className="key-pair">
            <PickFile className={`key is-big${mine ? '' : ' is-main'}`} onPick={(file) => onSend('file', file)}>
              <Icon name="file" />
              {mine ? '換檔案' : '檔案'}
            </PickFile>
            <button type="button" className="key is-big" onClick={() => onSend('link', null)}>
              <Icon name="link" />
              {mine ? '換連結' : '連結'}
            </button>
          </div>
        ) : (
          !mine && <p>{state.reason}</p>
        )}
      </div>
    </Sheet>
  );
}

/** What was handed in, with the ways to open it and to take it back. */
function Handed({ item, preview, download, remove, onRemoved }: {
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

function SendSheet({ kind, file: firstFile, report, onClose, onSent }: {
  kind: Kind;
  file: File | null;
  /** The report this belongs to; null for something handed in freely. */
  report: PresentationSession | null;
  onClose: (reload?: boolean) => void;
  onSent: () => void;
}) {
  const app = useApp();
  const mine = report?.mySubmission;
  const isGroup = report?.mode === 'group';
  const [file, setFile] = useState(firstFile);
  const [linkUrl, setLinkUrl] = useState(mine?.linkUrl ?? '');
  const [groupLabel, setGroupLabel] = useState(mine?.groupLabel ?? '');
  const [membersText, setMembersText] = useState(mine?.membersText ?? '');
  const [title, setTitle] = useState(mine?.title ?? '');
  const [note, setNote] = useState(mine?.note ?? '');
  const [progress, setProgress] = useState<number | null>(null);
  const [error, setError] = useState('');
  const { confirm, sheet: confirmSheet } = useConfirm();
  const shown = useRef(true);
  const uploadAbort = useRef<AbortController | null>(null);
  const progressRef = useRef<number | null>(progress);
  progressRef.current = progress;
  const reloadOnCloseRef = useRef(false);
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

  const beforeClose = async () => {
    if (progressRef.current === null) return true;
    const ok = await confirm('取消上傳？', '檔案還在傳，關掉就會中斷。', '中斷上傳', true);
    if (!ok) return false;
    // Once upload progress reaches 99% the payload is already with the server; reload so
    // any submission that finished committing appears instead of tempting a duplicate upload.
    if ((progressRef.current ?? 0) >= 99) reloadOnCloseRef.current = true;
    closingByUserRef.current = true;
    uploadAbort.current?.abort();
    uploadAbort.current = null;
    return true;
  };

  const send = async () => {
    if (!ready || busy) return;
    setError('');
    setProgress(0);
    closingByUserRef.current = false;
    reloadOnCloseRef.current = false;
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
      if (shown.current) onSent();
    } catch (e) {
      if (!shown.current || closingByUserRef.current) return;
      setError((e as Error).message || '沒有交出去，請再試一次。');
      setProgress(null);
    } finally {
      if (uploadAbort.current === controller) uploadAbort.current = null;
    }
  };

  const drop = (e: DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (kind === 'file' && !busy) setFile(e.dataTransfer.files[0] ?? file);
  };

  return (
    <>
      <Sheet
        title={report ? report.title : kind === 'file' ? '直接交檔案' : '直接交連結'}
        beforeClose={beforeClose}
        onClose={() => onClose(reloadOnCloseRef.current)}
      >
        <form
          className="edit"
          onDragOver={(e) => e.preventDefault()}
          onDrop={drop}
          onSubmit={(e) => {
            e.preventDefault();
            void send();
          }}
        >
          <Facts
            rows={[
              ['交到', report ? (mine ? '指定報告（替換已交）' : '指定報告') : '直接交的（非指定報告）'],
            ]}
          />
          {kind === 'link' ? (
            <input
              className="input"
              type="url"
              aria-label="簡報連結"
              value={linkUrl}
              onChange={(e) => setLinkUrl(e.target.value)}
              placeholder="貼上連結"
              maxLength={1024}
              autoFocus
            />
          ) : file ? (
            <p className="handed">
              <Icon name="file" />
              <span className="board-name">{file.name}</span>
              <span>{formatBytes(file.size)}</span>
            </p>
          ) : null}
          {fileProblem && <InlineError message={fileProblem} />}
          {kind === 'file' && (
            <PickFile className="key is-big" disabled={busy} onPick={setFile}>
              {file && !fileProblem ? '換檔案' : '選檔案'}
            </PickFile>
          )}
          {isGroup && (
            <>
              <input className="input" aria-label="組別" value={groupLabel} onChange={(e) => setGroupLabel(e.target.value)} placeholder="第幾組" maxLength={40} />
              <input className="input" aria-label="組員" value={membersText} onChange={(e) => setMembersText(e.target.value)} placeholder="組員，可不填" maxLength={200} />
            </>
          )}
          <input className="input" aria-label="名稱" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="名稱，可不填" maxLength={120} />
          <input className="input" aria-label="備註" value={note} onChange={(e) => setNote(e.target.value)} placeholder="備註，可不填" maxLength={500} />
          {kind === 'link' && <p>{'記得把連結設成「知道連結的人都能看」。'}</p>}
          <button type="submit" className="key is-main is-big" disabled={!ready || busy || !app.online}>
            {!busy ? '交出去' : kind === 'file' && progress < 99 ? `上傳中 ${progress}%` : '快好了…'}
          </button>
          {error && <InlineError message={error} />}
        </form>
      </Sheet>
      {confirmSheet}
    </>
  );
}
