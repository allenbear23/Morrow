'use client';

import type {
  ClassroomAccessKey,
  ClassroomKeyListResponse,
  ListUsersResponse,
  PresentationListResponse,
  PresentationSession,
  PresentationSingleResponse,
  PresentationStorageResponse,
  PresentationStorageStats,
  PresentationSubmission,
  PresentationSubmissionListResponse,
  QuickSlide,
  QuickSlideAdminListResponse,
  UserRecord,
} from '@shared/contracts';
import Link from 'next/link';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AdminKeyForm } from '../../../components/AdminKeyForm';
import { Note, useConfirm } from '../../../components/Confirm';
import { InlineError } from '../../../components/Controls';
import { Facts, Group } from '../../../components/Group';
import { Icon } from '../../../components/Icon';
import { Scene } from '../../../components/Scene';
import { Sheet } from '../../../components/Sheet';
import { BlankKey, BlankSay, ListSkeleton, useLikelyAdmin } from '../../../components/Skeleton';
import { ClassroomKeys } from '../../../components/slides/ClassroomKeys';
import { HandedIn, nameOf } from '../../../components/slides/HandedIn';
import { findEntries, quickEntry, reportEntry, type Entry, type Filter } from '../../../components/slides/entries';
import { ReportEditor } from '../../../components/slides/ReportEditor';
import { api } from '../../../lib/api';
import { formatBytes, formatDateTimeTaipei, parseTimestamp } from '../../../lib/slides';
import { useApp } from '../../../lib/store';
import { buildZipBlobAsync, type ZipEntryInput } from '../../../lib/zip';

type Sort = 'first' | 'last' | 'group';

type ClearResponse = { success: true; data: { clearedCount: number; freedBytes: number; storage: PresentationStorageStats } };

export default function SlidesAdminPage() {
  const app = useApp();
  const likelyAdmin = useLikelyAdmin();
  const [reports, setReports] = useState<PresentationSession[] | null>(null);
  const [quick, setQuick] = useState<QuickSlide[] | null>(null);
  const [submissions, setSubmissions] = useState<PresentationSubmission[] | null>(null);
  const [keys, setKeys] = useState<ClassroomAccessKey[]>([]);
  const [storage, setStorage] = useState<PresentationStorageStats | null>(null);
  const [members, setMembers] = useState<UserRecord[] | null>(null);
  /** The list that is open: one report, or what was handed in without one. */
  const [opened, setOpened] = useState<'quick' | number | null>(null);
  const [sheetOpen, setSheetOpen] = useState<'keys' | 'new' | 'edit' | 'more' | null>(null);
  const [error, setError] = useState('');
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const [copiedZoneLink, setCopiedZoneLink] = useState(false);
  const { confirm, sheet } = useConfirm();
  const openedSeqRef = useRef(0);

  useEffect(() => {
    try {
      const raw = new URLSearchParams(window.location.search).get('p');
      if (raw === 'quick') setOpened('quick');
      else if (raw && /^\d+$/.test(raw)) {
        const id = Number(raw);
        if (Number.isSafeInteger(id) && id > 0) setOpened(id);
      }
    } catch {
      // ignore
    }
  }, []);

  const loadMembers = useCallback(async () => {
    try {
      const r = await api<ListUsersResponse>('/api/users');
      setMembers(r.data);
    } catch {
      // Preserve any previously loaded member list on transient errors.
    }
  }, []);

  const loadHome = useCallback(async () => {
    setError('');
    const [reportRes, storageRes, quickRes, keyRes] = await Promise.allSettled([
      api<PresentationListResponse>('/api/presentations'),
      api<PresentationStorageResponse>('/api/presentations/storage'),
      api<QuickSlideAdminListResponse>('/api/quick-slides/all'),
      api<ClassroomKeyListResponse>('/api/presentations/classroom-keys'),
    ]);
    const errors: string[] = [];
    if (reportRes.status === 'fulfilled') {
      setReports(reportRes.value.data);
    } else {
      errors.push((reportRes.reason as Error).message || '讀不到報告清單。');
    }
    if (quickRes.status === 'fulfilled') {
      setQuick(quickRes.value.data.slides);
      setStorage(quickRes.value.data.storage);
    } else {
      errors.push((quickRes.reason as Error).message || '讀不到直接交的簡報。');
      if (storageRes.status === 'fulfilled') {
        setStorage(storageRes.value.data);
      }
    }
    if (storageRes.status === 'rejected' && quickRes.status === 'rejected') {
      errors.push((storageRes.reason as Error).message || '讀不到儲存空間資訊。');
    }
    if (keyRes.status === 'fulfilled') {
      setKeys(keyRes.value.data);
    } else {
      errors.push((keyRes.reason as Error).message || '讀不到電腦金鑰清單。');
    }
    if (errors.length > 0) setError(errors[0]!);
  }, []);

  const loadOpened = useCallback(async () => {
    const seq = ++openedSeqRef.current;
    if (typeof opened !== 'number') {
      setSubmissions(null);
      return;
    }
    const targetId = opened;
    setError('');
    try {
      const res = await api<PresentationSubmissionListResponse>(`/api/presentations/${targetId}/submissions`);
      if (seq !== openedSeqRef.current) return;
      setSubmissions(res.data.submissions);
      setStorage(res.data.storage);
      setReports((all) => (all ?? []).map((p) => (p.id === targetId ? res.data.presentation : p)));
    } catch (e) {
      if (seq !== openedSeqRef.current) return;
      setError((e as Error).message);
    }
  }, [opened]);

  const refresh = async () => {
    await Promise.all([loadHome(), loadOpened(), members === null ? loadMembers() : null]);
  };

  useEffect(() => {
    if (!app.sessionReady || !app.isAdmin) return;
    void loadHome();
    void loadMembers();
  }, [app.sessionReady, app.isAdmin, loadHome, loadMembers]);

  useEffect(() => {
    if (app.isAdmin) void loadOpened();
  }, [app.isAdmin, loadOpened]);

  const report = typeof opened === 'number' ? (reports?.find((p) => p.id === opened) ?? null) : null;

  const entries = useMemo((): Entry[] | null => {
    if (opened === 'quick') return quick ? quick.map((slide, i) => quickEntry(slide, i, 'admin')) : null;
    return report && submissions ? submissions.map((sub) => reportEntry(report, sub, 'admin')) : null;
  }, [opened, quick, report, submissions]);

  const missing = useMemo(() => {
    if (!members || !submissions || report?.mode !== 'individual') return null;
    const handedIn = new Set(submissions.map((s) => s.userId));
    return members
      .filter((u) => !u.user_id.startsWith('admin_') && !handedIn.has(u.user_id))
      .sort(
        (a, b) =>
          (a.seat_number ?? Infinity) - (b.seat_number ?? Infinity) || (a.display_name || '').localeCompare(b.display_name || '', 'zh-Hant')
      );
  }, [members, submissions, report?.mode]);

  /** Runs one change, then loads what is shown again. */
  const run = async (change: () => Promise<string>) => {
    setNote(null);
    try {
      setNote({ ok: true, text: await change() });
      await refresh();
      return true;
    } catch (e) {
      setNote({ ok: false, text: (e as Error).message });
      return false;
    }
  };

  const markPresented = async (entry: Entry) => {
    setNote(null);
    const presented = !entry.item.presented;
    try {
      await api(entry.path, { method: 'PATCH', body: { presented } });
      if (opened === 'quick') {
        setQuick((all) => all?.map((s) => (s.id === entry.id ? { ...s, presented } : s)) ?? null);
      } else {
        setSubmissions((all) => all?.map((s) => (s.id === entry.id ? { ...s, presented } : s)) ?? null);
      }
    } catch (e) {
      setNote({ ok: false, text: (e as Error).message });
    }
  };

  const remove = async (entry: Entry) => {
    if (!(await confirm(`刪除${entry.who}的簡報？`, '檔案也會刪掉，要請對方再交一次。', '刪除', true))) return false;
    return run(async () => {
      await api(entry.path, { method: 'DELETE' });
      return '刪掉了。';
    });
  };

  const clearFiles = async () => {
    const path = opened === 'quick' ? '/api/quick-slides/clear-files' : `/api/presentations/${opened}/clear-files`;
    if (!(await confirm('清掉這裡的檔案？', '檔案不能復原。名單、連結和報告過的紀錄會留著。', '清掉', true))) return;
    setSheetOpen(null);
    await run(async () => {
      const res = await api<ClearResponse>(path, { method: 'POST' });
      return `清掉 ${res.data.clearedCount} 份，空出 ${formatBytes(res.data.freedBytes)}。`;
    });
  };

  const toggleOpen = async (p: PresentationSession) => {
    setSheetOpen(null);
    await run(async () => {
      const closing = p.status === 'open';
      await api<PresentationSingleResponse>(`/api/presentations/${p.id}`, { method: 'PUT', body: { status: closing ? 'closed' : 'open' } });
      return closing ? '不再收了。' : '可以交了。';
    });
  };

  const removeReport = async (p: PresentationSession) => {
    if (!(await confirm(`刪除「${p.title}」？`, `同學交的 ${p.submissionCount} 份也會刪掉，不能復原。`, '刪除', true))) return;
    setSheetOpen(null);
    setNote(null);
    try {
      await api(`/api/presentations/${p.id}`, { method: 'DELETE' });
      setOpened(null);
      setNote({ ok: true, text: `刪掉「${p.title}」了。` });
      await loadHome();
    } catch (e) {
      setNote({ ok: false, text: (e as Error).message });
    }
  };

  const openList = (target: 'quick' | number) => {
    setNote(null);
    if (target === opened) {
      if (typeof target === 'number') void loadOpened();
      else void loadHome();
    } else {
      setSubmissions(null);
      setOpened(target);
    }
    window.scrollTo(0, 0);
  };

  const retryKey = (
    <button type="button" className="key is-small is-sky" onClick={() => void refresh()}>
      <Icon name="refresh" />
      {'再試一次'}
    </button>
  );

  const copyZoneUploadLink = async () => {
    try {
      const origin = window.location.origin;
      const url = opened === 'quick' ? `${origin}/slides/?p=quick` : `${origin}/slides/?p=${opened}`;
      await navigator.clipboard.writeText(url);
      setCopiedZoneLink(true);
      window.setTimeout(() => setCopiedZoneLink(false), 2000);
    } catch {
      setNote({ ok: false, text: '複製上傳連結失敗。' });
    }
  };

  const say = !app.sessionReady
    ? <BlankSay />
    : !app.online
      ? '沒有網路'
      : !app.isAdmin
        ? '這裡要管理員'
        : error && !reports && opened === null
          ? '讀不到簡報'
          : opened === 'quick'
            ? '臨時自由上傳'
            : (report?.title ?? '上傳區管理');

  const below = !app.sessionReady
    ? null
    : !app.online || (app.isAdmin && Boolean(error) && !reports && opened === null)
      ? retryKey
      : app.isAdmin && opened !== null
        ? (
          <>
            <button type="button" className="key is-small is-sky" onClick={() => void copyZoneUploadLink()}>
              <Icon name="link" />
              {copiedZoneLink ? '已複製連結' : '複製上傳連結'}
            </button>
            <Link
              href={opened === 'quick' ? '/slides/?p=quick' : `/slides/?p=${opened}`}
              className="key is-small is-sky"
            >
              {'前往上傳頁'}
              <Icon name="chevronRight" />
            </Link>
          </>
        )
        : null;

  const usedShare = storage ? Math.min(1, storage.usedBytes / Math.max(1, storage.limitBytes)) : 0;
  const fileBytes = (entries ?? []).reduce((sum, e) => sum + (e.item.hasFile ? e.item.fileSize : 0), 0);
  const deskHref =
    opened === 'quick'
      ? '/slides/desk/?p=quick'
      : typeof opened === 'number'
        ? `/slides/desk/?p=${opened}`
        : '/slides/desk/';

  return (
    <main className="page">
      <Scene
        title="簡報管理"
        say={say}
        below={below}
        left={
          opened === null ? (
            <Link href="/slides/" className="key is-square is-sky" aria-label="回到簡報">
              <Icon name="chevronLeft" />
            </Link>
          ) : (
            <button
              type="button"
              className="key is-square is-sky"
              aria-label="回到所有上傳區"
              onClick={() => {
                setOpened(null);
                setCopiedZoneLink(false);
                try {
                  window.history.replaceState(null, '', window.location.pathname);
                } catch {
                  // ignore
                }
              }}
            >
              <Icon name="chevronLeft" />
            </button>
          )
        }
        right={
          <Link href={deskHref} className="key is-square is-sky" aria-label="班級電腦">
            <Icon name="monitor" />
          </Link>
        }
      />
      <div className={`ground is-narrow is-stack${app.online ? '' : ' is-stale'}`}>
        {!app.sessionReady ? (
          <>
            {likelyAdmin && (
              <div className="key-pair">
                <BlankKey />
                <BlankKey />
              </div>
            )}
            <ListSkeleton rows={4} />
          </>
        ) : !app.isAdmin ? (
          <AdminKeyForm />
        ) : (
          <>
            {error && <InlineError message={error} onRetry={() => void refresh()} />}
            {note && <Note note={note} />}
            {opened === null ? (
              <>
                <div className="key-pair">
                  <button type="button" className="key is-main is-big" onClick={() => setSheetOpen('new')}>
                    {'開上傳區'}
                  </button>
                  <button type="button" className="key is-big" onClick={() => setSheetOpen('keys')}>
                    {'電腦金鑰'}
                  </button>
                </div>
                {!reports ? (
                  !error && <ListSkeleton rows={4} />
                ) : (
                  <ul className="list">
                    {reports.map((p) => (
                      <ListRow key={p.id} name={p.title} count={p.submissionCount} isClosed={p.status === 'closed'} onOpen={() => openList(p.id)} />
                    ))}
                    <ListRow name="臨時自由上傳" count={quick ? quick.length : null} onOpen={() => openList('quick')} />
                  </ul>
                )}
                {storage && (
                  <Group title="放檔案的空間">
                    <div className="edit">
                      <div className="board-meter is-whole" aria-hidden="true">
                        <i style={{ transform: `scaleX(${usedShare})` }} />
                      </div>
                      <Facts
                        rows={[
                          ['用了', `${formatBytes(storage.usedBytes)} / ${formatBytes(storage.limitBytes)}`],
                          ['檔案', `${storage.fileCount} 份`],
                        ]}
                      />
                    </div>
                  </Group>
                )}
              </>
            ) : !entries ? (
              !error && <ListSkeleton rows={5} />
            ) : (
              <EntryList
                key={String(opened)}
                entries={entries}
                missing={missing}
                isGroup={report?.mode === 'group'}
                title={report?.title ?? '臨時自由上傳'}
                onMore={() => setSheetOpen('more')}
                onMark={markPresented}
                onRemove={remove}
                onError={(text) => setNote({ ok: false, text })}
              />
            )}
          </>
        )}
      </div>

      {sheetOpen === 'keys' && <ClassroomKeys keys={keys} onChanged={() => void loadHome()} onClose={() => setSheetOpen(null)} />}
      {(sheetOpen === 'new' || (sheetOpen === 'edit' && report)) && (
        <ReportEditor
          initial={sheetOpen === 'edit' ? report : null}
          onClose={() => setSheetOpen(null)}
          onSaved={(saved) => {
            setSheetOpen(null);
            setReports((all) => {
              const list = all ?? [];
              return list.some((p) => p.id === saved.id)
                ? list.map((p) => (p.id === saved.id ? saved : p))
                : [saved, ...list];
            });
            if (opened === saved.id) {
              setNote(null);
              void loadOpened();
            } else {
              openList(saved.id);
            }
            void loadHome();
          }}
        />
      )}
      {sheetOpen === 'more' && (
        <Sheet title={report?.title ?? '臨時自由上傳'} onClose={() => setSheetOpen(null)}>
          <div className="edit">
            {report?.description && <p>{report.description}</p>}
            <Facts
              rows={[
                report?.subject && ['科目', report.subject],
                report && ['怎麼交', report.mode === 'group' ? '一組一份' : '一人一份'],
                report?.presentationDate && ['報告', report.presentationDate.replaceAll('-', '.')],
                report && ['截止', report.dueAt ? formatDateTimeTaipei(report.dueAt) : '沒有'],
                report?.dueAt && ['補交', report.allowLate ? '可以' : '不行'],
                ['檔案', formatBytes(fileBytes)],
              ]}
            />
            <div className="keys-by-two">
              {report && (
                <>
                  <button type="button" className="key is-main" onClick={() => setSheetOpen('edit')}>
                    {'編輯設定'}
                  </button>
                  <button type="button" className="key" onClick={() => void toggleOpen(report)}>
                    {report.status === 'open' ? '停止收件' : '重新開放'}
                  </button>
                </>
              )}
              <button type="button" className="key cat-exam" disabled={fileBytes === 0} onClick={() => void clearFiles()}>
                {'清掉檔案'}
              </button>
              {report && (
                <button type="button" className="key cat-exam" onClick={() => void removeReport(report)}>
                  {'刪除上傳區'}
                </button>
              )}
            </div>
          </div>
        </Sheet>
      )}
      {sheet}
    </main>
  );
}

function ListRow({ name, count, isClosed, onOpen }: { name: string; count: number | null; isClosed?: boolean; onOpen: () => void }) {
  return (
    <li>
      <button type="button" className="list-main" onClick={onOpen}>
        <span className="song-name">{name}</span>
      </button>
      {isClosed && <span className="tag">{'不收了'}</span>}
      {count !== null && <span className={`tag${count > 0 ? ' cat-bring' : ''}`}>{`${count} 份`}</span>}
      <Icon name="chevronRight" />
    </li>
  );
}

function EntryList({ entries, missing, isGroup, title, onMore, onMark, onRemove, onError }: {
  entries: Entry[];
  /** Who has not handed in; null when that cannot be known. */
  missing: UserRecord[] | null;
  isGroup: boolean;
  title: string;
  onMore: () => void;
  onMark: (entry: Entry) => Promise<void>;
  onRemove: (entry: Entry) => Promise<boolean>;
  onError: (text: string) => void;
}) {
  const [filter, setFilter] = useState<Filter | 'missing'>('all');
  const [sort, setSort] = useState<Sort>('first');
  const [query, setQuery] = useState('');
  const [openId, setOpenId] = useState<number | null>(null);
  const [busyId, setBusyId] = useState<number | null>(null);
  const [deletingId, setDeletingId] = useState<number | null>(null);
  const [zipping, setZipping] = useState('');
  const [copied, setCopied] = useState(false);

  const activeFilter: Filter | 'missing' = !missing && filter === 'missing' ? 'all' : filter;
  const activeSort: Sort = !isGroup && sort === 'group' ? 'first' : sort;

  useEffect(() => {
    if (!missing && filter === 'missing') setFilter('all');
  }, [missing, filter]);

  useEffect(() => {
    if (!isGroup && sort === 'group') setSort('first');
  }, [isGroup, sort]);

  const files = entries.filter((e) => e.item.submissionType === 'file' && e.item.hasFile);
  const presented = entries.filter((e) => e.item.presented).length;
  const seen = entries.find((e) => e.id === openId);

  const shown = useMemo(() => {
    const list = findEntries(entries, activeFilter === 'missing' ? 'all' : activeFilter, query);
    if (activeSort === 'last') return list.sort((a, b) => b.item.updatedAt.localeCompare(a.item.updatedAt));
    if (activeSort === 'group') return list.sort((a, b) => a.who.localeCompare(b.who, 'zh-Hant', { numeric: true }));
    return list;
  }, [entries, activeFilter, query, activeSort]);

  const mark = async (entry: Entry) => {
    if (busyId !== null) return;
    setBusyId(entry.id);
    await onMark(entry);
    setBusyId(null);
  };

  const mountedRef = useRef(true);
  const zipAbortRef = useRef<AbortController | null>(null);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      zipAbortRef.current?.abort();
      zipAbortRef.current = null;
    };
  }, []);

  const downloadAll = async () => {
    if (files.length === 0 || zipping) return;
    const controller = new AbortController();
    zipAbortRef.current = controller;
    const packed: Array<ZipEntryInput | undefined> = new Array(files.length);
    const CONCURRENCY = 3;
    let nextIdx = 0;
    let completed = 0;

    setZipping(`0 / ${files.length}`);
    try {
      const worker = async () => {
        while (true) {
          if (controller.signal.aborted) return;
          const idx = nextIdx++;
          if (idx >= files.length) return;
          const entry = files[idx]!;
          const res = await fetch(entry.download, {
            credentials: 'same-origin',
            cache: 'no-store',
            signal: controller.signal,
          });
          if (!res.ok) {
            controller.abort();
            throw new Error(`「${entry.item.fileName}」下載不下來（${res.status}）。`);
          }
          const data = new Uint8Array(await res.arrayBuffer());
          if (controller.signal.aborted) return;
          packed[idx] = {
            name: entry.zipName,
            data,
            modified: parseTimestamp(entry.item.updatedAt) ?? new Date(),
          };
          completed += 1;
          if (!controller.signal.aborted && mountedRef.current) setZipping(`${completed} / ${files.length}`);
        }
      };

      await Promise.all(Array.from({ length: Math.min(CONCURRENCY, files.length) }, () => worker()));
      if (controller.signal.aborted || !mountedRef.current) return;
      setZipping('打包中…');
      const entriesToZip = packed.filter((item): item is ZipEntryInput => item !== undefined);
      const blob = await buildZipBlobAsync(entriesToZip, controller.signal);
      if (controller.signal.aborted || !mountedRef.current) return;
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${title.replace(/[\\/:*?"<>|]+/g, '_').slice(0, 60)}_全部簡報.zip`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
    } catch (e) {
      controller.abort();
      if (!mountedRef.current) return;
      onError((e as Error).message || '打包下載失敗，請再試一次。');
    } finally {
      controller.abort();
      if (zipAbortRef.current === controller) zipAbortRef.current = null;
      if (mountedRef.current) setZipping('');
    }
  };

  const copyMissing = async () => {
    const names = (missing ?? []).map((u) => (u.seat_number ? `${u.seat_number}號 ` : '') + (u.display_name || '未具名')).join('、');
    try {
      await navigator.clipboard.writeText(`【${title}】還沒交簡報（${missing?.length ?? 0} 人）：${names}`);
      setCopied(true);
      setTimeout(() => setCopied(false), 2500);
    } catch {
      onError('沒有複製成功。');
    }
  };

  const tabs: { id: Filter | 'missing'; label: string }[] = [
    { id: 'all', label: `全部 ${entries.length}` },
    { id: 'pending', label: `未報 ${entries.length - presented}` },
    { id: 'presented', label: `已報 ${presented}` },
    ...(missing ? [{ id: 'missing' as const, label: `未交 ${missing.length}` }] : []),
  ];

  return (
    <>
      <div className="key-pair">
        <button type="button" className="key is-main is-big" disabled={files.length === 0 || Boolean(zipping)} onClick={() => void downloadAll()}>
          {zipping || '全部下載'}
        </button>
        <button type="button" className="key is-big" onClick={onMore}>
          {'設定'}
        </button>
      </div>
      <div className="segmented" role="tablist" aria-label="看哪些">
        {tabs.map((t) => (
          <button key={t.id} type="button" role="tab" aria-selected={activeFilter === t.id} onClick={() => setFilter(t.id)}>
            {t.label}
          </button>
        ))}
      </div>

      {activeFilter === 'missing' ? (
        <>
          {missing && missing.length > 0 && (
            <button type="button" className="key is-big" onClick={() => void copyMissing()}>
              {copied ? '複製好了' : '複製名單'}
            </button>
          )}
          <ul className="list">
            {missing?.length === 0 && <li className="board-empty">{'大家都交了'}</li>}
            {missing?.map((u) => (
              <li key={u.user_id}>
                <span className={`member-seat${u.seat_number == null ? ' is-empty' : ''}`}>{u.seat_number ?? '?'}</span>
                <span className="board-name">{u.display_name || '沒有名字'}</span>
              </li>
            ))}
          </ul>
        </>
      ) : (
        <>
          {entries.length > 1 && (
            <div className="find-line">
              <input className="input" type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="找人或檔名" aria-label="找簡報" />
              <select className="input" value={activeSort} onChange={(e) => setSort(e.target.value as Sort)} aria-label="順序">
                <option value="first">{'照順序'}</option>
                <option value="last">{'最新的'}</option>
                {isGroup && <option value="group">{'照組別'}</option>}
              </select>
            </div>
          )}
          <ul className="list">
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
                <button type="button" className="list-main is-two" onClick={() => setOpenId(entry.id)}>
                  <span className="board-name">{entry.who}</span>
                  <span className="board-name">{nameOf(entry.item)}</span>
                </button>
                <Icon name="chevronRight" />
              </li>
            ))}
          </ul>
        </>
      )}

      {seen && (
        <Sheet title={seen.who} onClose={() => setOpenId(null)}>
          <div className="edit">
            <Facts
              rows={[
                seen.item.title && ['名稱', seen.item.title],
                seen.members && ['組員', seen.members],
                ['交的時間', formatDateTimeTaipei(seen.item.updatedAt)],
              ]}
            />
            <HandedIn item={seen.item} preview={seen.preview} download={seen.download}>
              <button
                type="button"
                className="key cat-exam"
                disabled={deletingId === seen.id}
                onClick={() => {
                  if (deletingId !== null) return;
                  setDeletingId(seen.id);
                  void onRemove(seen)
                    .then((done) => {
                      if (done) setOpenId(null);
                    })
                    .finally(() => {
                      if (mountedRef.current) setDeletingId(null);
                    });
                }}
              >
                {deletingId === seen.id ? '刪除中…' : '刪除'}
              </button>
            </HandedIn>
          </div>
        </Sheet>
      )}
    </>
  );
}
