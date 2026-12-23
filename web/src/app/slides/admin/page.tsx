'use client';

import type {
  ClassroomAccessKey,
  ClassroomKeyListResponse,
  CreateClassroomKeyResponse,
  ListUsersResponse,
  PresentationListResponse,
  PresentationMode,
  PresentationSession,
  PresentationSingleResponse,
  PresentationStatus,
  PresentationStorageResponse,
  PresentationStorageStats,
  PresentationSubmission,
  PresentationSubmissionListResponse,
  PresentationSubmissionSingleResponse,
  QuickSlide,
  QuickSlideAdminListResponse,
  QuickSlideSingleResponse,
  UserRecord,
} from '@shared/contracts';
import Link from 'next/link';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Note, useConfirm } from '../../../components/Confirm';
import { InlineError } from '../../../components/Controls';
import { Icon } from '../../../components/Icon';
import { PageHead } from '../../../components/PageHead';
import { QrCode } from '../../../components/QrCode';
import { Sheet } from '../../../components/Sheet';
import { api } from '../../../lib/api';
import { loginWithAdminKey, publicConfig } from '../../../lib/auth';
import {
  buildBatchZipEntryName,
  buildQuickSlideZipEntryName,
  detectLinkProvider,
  formatBytes,
  formatDateKeyShort,
  formatDateTimeTaipei,
  formatRemainingTime,
  formatTimestampTaipei,
  isoToTaipeiInput,
  isPastDue,
  quickSlideDisplayWho,
  quickSlideFileUrl,
  slideFileUrl,
  SUBJECT_PRESETS,
  submissionDisplayWho,
  taipeiInputToIso,
} from '../../../lib/slides';
import { useApp } from '../../../lib/store';
import { loadTurnstileSdk, turnstileSdkFailureMessage } from '../../../lib/turnstile';
import { buildZipBlob, type ZipEntryInput } from '../../../lib/zip';

type FilterTab = 'all' | 'pending' | 'presented' | 'missing';
type SortMode = 'seat' | 'updated' | 'group';
type AdminSelection = 'quick' | number | null;

export default function SlidesAdminPage() {
  const app = useApp();
  const [adminKey, setAdminKey] = useState('');
  const [adminName, setAdminName] = useState('');
  const [loginBusy, setLoginBusy] = useState(false);
  const [loginError, setLoginError] = useState('');
  const turnstile = useSlidesAdminTurnstile(!app.isAdmin && app.sessionReady);

  const [presentations, setPresentations] = useState<PresentationSession[] | null>(null);
  const [quickSlides, setQuickSlides] = useState<QuickSlide[]>([]);
  const [classroomKeys, setClassroomKeys] = useState<ClassroomAccessKey[]>([]);
  const [selectedTarget, setSelectedTarget] = useState<AdminSelection>('quick');
  const [submissions, setSubmissions] = useState<PresentationSubmission[]>([]);
  const [storage, setStorage] = useState<PresentationStorageStats | null>(null);
  const [classUsers, setClassUsers] = useState<UserRecord[] | null>(null);
  const [loadingList, setLoadingList] = useState(false);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [error, setError] = useState('');
  const [actionNote, setActionNote] = useState<{ ok: boolean; text: string } | null>(null);

  const [filter, setFilter] = useState<FilterTab>('all');
  const [sortMode, setSortMode] = useState<SortMode>('seat');
  const [quickOrder, setQuickOrder] = useState<'asc' | 'desc'>('asc');
  const [query, setQuery] = useState('');
  const [editorMode, setEditorMode] = useState<'create' | 'edit' | null>(null);
  const [zipProgress, setZipProgress] = useState<string>('');
  const [busySubId, setBusySubId] = useState<number | null>(null);
  const [busyQuickId, setBusyQuickId] = useState<number | null>(null);
  const [copiedMissing, setCopiedMissing] = useState(false);

  const { confirm, sheet } = useConfirm();

  const submitKey = async () => {
    if (!adminKey.trim() || loginBusy) return;
    if (turnstile.siteKey && !turnstile.token) {
      setLoginError('請先完成人機驗證。');
      return;
    }
    setLoginBusy(true);
    setLoginError('');
    try {
      const user = await loginWithAdminKey(adminKey, adminName.trim() || '管理員', turnstile.token || undefined);
      app.setUser(user, true);
      setAdminKey('');
    } catch (e) {
      setLoginError((e as Error).message);
      turnstile.reset();
    } finally {
      setLoginBusy(false);
    }
  };

  const loadClassroomKeys = useCallback(async () => {
    if (!app.isAdmin) return;
    try {
      const res = await api<ClassroomKeyListResponse>('/api/presentations/classroom-keys');
      setClassroomKeys(res.data);
    } catch {
      // Ignore transient key fetch failure; main console still works.
    }
  }, [app.isAdmin]);

  const loadQuickSlides = useCallback(async () => {
    if (!app.isAdmin) return;
    try {
      const res = await api<QuickSlideAdminListResponse>('/api/quick-slides/all');
      setQuickSlides(res.data.slides);
      setStorage(res.data.storage);
    } catch (e) {
      setError((e as Error).message);
    }
  }, [app.isAdmin]);

  const loadPresentations = useCallback(async () => {
    if (!app.isAdmin) return;
    setLoadingList(true);
    setError('');
    try {
      const [presRes, storageRes, quickRes, keysRes] = await Promise.all([
        api<PresentationListResponse>('/api/presentations'),
        api<PresentationStorageResponse>('/api/presentations/storage'),
        api<QuickSlideAdminListResponse>('/api/quick-slides/all').catch(() => null),
        api<ClassroomKeyListResponse>('/api/presentations/classroom-keys').catch(() => null),
      ]);
      setPresentations(presRes.data);
      setStorage(quickRes?.data.storage ?? storageRes.data);
      if (quickRes) setQuickSlides(quickRes.data.slides);
      if (keysRes) setClassroomKeys(keysRes.data);
      setSelectedTarget((prev) => {
        if (prev === 'quick') return 'quick';
        if (typeof prev === 'number' && presRes.data.some((p) => p.id === prev)) return prev;
        return 'quick';
      });
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoadingList(false);
    }
  }, [app.isAdmin]);

  const loadDetail = useCallback(
    async (presId: number) => {
      if (!app.isAdmin) return;
      setLoadingDetail(true);
      setError('');
      try {
        const res = await api<PresentationSubmissionListResponse>(
          `/api/presentations/${presId}/submissions`
        );
        setSubmissions(res.data.submissions);
        setStorage(res.data.storage);
        setPresentations((prev) =>
          prev
            ? prev.map((item) => (item.id === presId ? res.data.presentation : item))
            : [res.data.presentation]
        );
      } catch (e) {
        setError((e as Error).message);
      } finally {
        setLoadingDetail(false);
      }
    },
    [app.isAdmin]
  );

  useEffect(() => {
    if (!app.sessionReady || !app.isAdmin) return;
    void loadPresentations();
    api<ListUsersResponse>('/api/users')
      .then((r) => setClassUsers(r.data))
      .catch(() => setClassUsers(null));
  }, [app.sessionReady, app.isAdmin, loadPresentations]);

  useEffect(() => {
    if (!app.isAdmin || typeof selectedTarget !== 'number') {
      setSubmissions([]);
      return;
    }
    void loadDetail(selectedTarget);
  }, [app.isAdmin, selectedTarget, loadDetail]);

  const selected = useMemo(
    () =>
      typeof selectedTarget === 'number'
        ? (presentations ?? []).find((p) => p.id === selectedTarget) ?? null
        : null,
    [presentations, selectedTarget]
  );

  useEffect(() => {
    if (selected?.mode === 'group' && filter === 'missing') {
      setFilter('all');
    }
  }, [selected?.mode, filter]);

  const missingStudents = useMemo(() => {
    if (!classUsers || !selected || selected.mode !== 'individual') return [];
    const submittedIds = new Set(submissions.map((s) => s.userId));
    return classUsers
      .filter((u) => !u.user_id.startsWith('admin_') && !submittedIds.has(u.user_id))
      .sort((a, b) => {
        const sa = a.seat_number ?? 999;
        const sb = b.seat_number ?? 999;
        if (sa !== sb) return sa - sb;
        return (a.display_name || '').localeCompare(b.display_name || '', 'zh-Hant');
      });
  }, [classUsers, selected, submissions]);

  const filteredSubmissions = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = submissions.filter((s) => {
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

    return [...list].sort((a, b) => {
      if (sortMode === 'updated') {
        return b.updatedAt.localeCompare(a.updatedAt);
      }
      if (sortMode === 'group') {
        const ga = a.groupLabel || 'zzz';
        const gb = b.groupLabel || 'zzz';
        const cmp = ga.localeCompare(gb, 'zh-Hant', { numeric: true });
        if (cmp !== 0) return cmp;
      }
      const sa = a.seatNumber ?? 999;
      const sb = b.seatNumber ?? 999;
      if (sa !== sb) return sa - sb;
      return a.createdAt.localeCompare(b.createdAt);
    });
  }, [submissions, filter, query, sortMode]);

  const downloadableFiles = useMemo(
    () => submissions.filter((s) => s.submissionType === 'file' && s.hasFile),
    [submissions]
  );

  const presentedCount = useMemo(
    () => submissions.filter((s) => s.presented).length,
    [submissions]
  );

  const toggleStatus = async (p: PresentationSession) => {
    const nextStatus: PresentationStatus = p.status === 'open' ? 'closed' : 'open';
    setActionNote(null);
    try {
      const res = await api<PresentationSingleResponse>(`/api/presentations/${p.id}`, {
        method: 'PUT',
        body: { status: nextStatus },
      });
      setPresentations((prev) =>
        prev ? prev.map((item) => (item.id === p.id ? res.data : item)) : [res.data]
      );
      setActionNote({
        ok: true,
        text: nextStatus === 'closed' ? '已關閉此場報告的繳交。' : '已重新開放繳交。',
      });
    } catch (e) {
      setActionNote({ ok: false, text: (e as Error).message });
    }
  };

  const togglePresented = async (sub: PresentationSubmission) => {
    if (!selected || busySubId === sub.id) return;
    setBusySubId(sub.id);
    setActionNote(null);
    try {
      const res = await api<PresentationSubmissionSingleResponse>(
        `/api/presentations/${selected.id}/submissions/${sub.id}`,
        {
          method: 'PATCH',
          body: { presented: !sub.presented },
        }
      );
      setSubmissions((prev) => prev.map((s) => (s.id === sub.id ? res.data : s)));
      setPresentations((prev) =>
        prev
          ? prev.map((p) =>
              p.id === selected.id
                ? {
                    ...p,
                    presentedCount: p.presentedCount + (res.data.presented ? 1 : -1),
                  }
                : p
            )
          : prev
      );
    } catch (e) {
      setActionNote({ ok: false, text: (e as Error).message });
    } finally {
      setBusySubId(null);
    }
  };

  const removeSubmission = async (sub: PresentationSubmission) => {
    if (!selected) return;
    const who = submissionDisplayWho(sub, selected.mode);
    if (
      !(await confirm(
        `刪除 ${who} 的簡報？`,
        '會移除該筆繳交紀錄與檔案，對方之後可重新上傳。',
        '確認刪除',
        true
      ))
    ) {
      return;
    }
    setActionNote(null);
    try {
      await api(`/api/presentations/${selected.id}/submissions/${sub.id}`, {
        method: 'DELETE',
      });
      setActionNote({ ok: true, text: `已刪除 ${who} 的簡報。` });
      await loadDetail(selected.id);
    } catch (e) {
      setActionNote({ ok: false, text: (e as Error).message });
    }
  };

  const clearFilesForSelected = async () => {
    if (!selected) return;
    if (
      !(await confirm(
        `清理「${selected.title}」的簡報檔案？`,
        `將刪除這場報告共 ${formatBytes(selected.totalFileBytes)} 的檔案以釋放 D1 空間；已繳交名單、連結與已報告紀錄都會保留。`,
        '清理檔案',
        true
      ))
    ) {
      return;
    }
    setActionNote(null);
    try {
      const res = await api<{
        success: true;
        data: { clearedCount: number; freedBytes: number; storage: PresentationStorageStats };
      }>(`/api/presentations/${selected.id}/clear-files`, { method: 'POST' });
      setStorage(res.data.storage);
      setActionNote({
        ok: true,
        text: `已清理 ${res.data.clearedCount} 份檔案，釋放 ${formatBytes(res.data.freedBytes)} 資料庫空間。`,
      });
      await loadDetail(selected.id);
    } catch (e) {
      setActionNote({ ok: false, text: (e as Error).message });
    }
  };

  const deleteSelectedPresentation = async () => {
    if (!selected) return;
    if (
      !(await confirm(
        `刪除報告「${selected.title}」？`,
        `這會永久刪除該場報告及底下 ${selected.submissionCount} 筆學生繳交與所有簡報檔案，無法復原。`,
        '永久刪除',
        true
      ))
    ) {
      return;
    }
    setActionNote(null);
    try {
      await api(`/api/presentations/${selected.id}`, { method: 'DELETE' });
      setActionNote({ ok: true, text: `已刪除「${selected.title}」。` });
      setSelectedTarget('quick');
      await loadPresentations();
    } catch (e) {
      setActionNote({ ok: false, text: (e as Error).message });
    }
  };

  const quickWithOrder = useMemo(
    () => quickSlides.map((slide, idx) => ({ slide, order: idx + 1 })),
    [quickSlides]
  );

  const filteredQuickSlides = useMemo(() => {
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

  const downloadableQuickFiles = useMemo(
    () => quickSlides.filter((s) => s.submissionType === 'file' && s.hasFile),
    [quickSlides]
  );

  const quickPresentedCount = useMemo(
    () => quickSlides.filter((s) => s.presented).length,
    [quickSlides]
  );

  const quickTotalFileBytes = useMemo(
    () =>
      quickSlides.reduce(
        (sum, s) => sum + (s.submissionType === 'file' && s.hasFile ? s.fileSize : 0),
        0
      ),
    [quickSlides]
  );

  const toggleQuickPresented = async (slide: QuickSlide) => {
    if (busyQuickId === slide.id) return;
    setBusyQuickId(slide.id);
    setActionNote(null);
    try {
      const res = await api<QuickSlideSingleResponse>(`/api/quick-slides/${slide.id}`, {
        method: 'PATCH',
        body: { presented: !slide.presented },
      });
      setQuickSlides((prev) => prev.map((s) => (s.id === slide.id ? res.data : s)));
    } catch (e) {
      setActionNote({ ok: false, text: (e as Error).message });
    } finally {
      setBusyQuickId(null);
    }
  };

  const removeQuickSlide = async (slide: QuickSlide) => {
    const who = quickSlideDisplayWho(slide);
    if (
      !(await confirm(
        `刪除 ${who} 的直接上傳簡報？`,
        '會移除該筆紀錄與實體檔案，班級電腦上將不再顯示。',
        '確認刪除',
        true
      ))
    ) {
      return;
    }
    setActionNote(null);
    try {
      await api(`/api/quick-slides/${slide.id}`, { method: 'DELETE' });
      setActionNote({ ok: true, text: `已刪除 ${who} 的簡報。` });
      await loadQuickSlides();
    } catch (e) {
      setActionNote({ ok: false, text: (e as Error).message });
    }
  };

  const clearQuickSlideFiles = async () => {
    if (quickTotalFileBytes <= 0) return;
    if (
      !(await confirm(
        '清理所有「直接上傳」的簡報檔案？',
        `將刪除直接上傳區共 ${formatBytes(quickTotalFileBytes)} 的實體檔案以釋放 D1 空間；紀錄與雲端連結都會保留。`,
        '清理檔案',
        true
      ))
    ) {
      return;
    }
    setActionNote(null);
    try {
      const res = await api<{
        success: true;
        data: { clearedCount: number; freedBytes: number; storage: PresentationStorageStats };
      }>('/api/quick-slides/clear-files', { method: 'POST' });
      setStorage(res.data.storage);
      setActionNote({
        ok: true,
        text: `已清理 ${res.data.clearedCount} 份直接上傳檔案，釋放 ${formatBytes(res.data.freedBytes)} 資料庫空間。`,
      });
      await loadQuickSlides();
    } catch (e) {
      setActionNote({ ok: false, text: (e as Error).message });
    }
  };

  const downloadAllQuickSlidesAsZip = async () => {
    if (downloadableQuickFiles.length === 0 || zipProgress) return;
    setActionNote(null);
    const entries: ZipEntryInput[] = [];
    try {
      for (let i = 0; i < downloadableQuickFiles.length; i += 1) {
        const slide = downloadableQuickFiles[i]!;
        setZipProgress(`正在打包 ${i + 1} / ${downloadableQuickFiles.length}…`);
        const url = quickSlideFileUrl(slide.id);
        const res = await fetch(url, { credentials: 'same-origin', cache: 'no-store' });
        if (!res.ok) {
          throw new Error(`下載「${slide.fileName}」失敗（HTTP ${res.status}）`);
        }
        const buf = await res.arrayBuffer();
        entries.push({
          name: buildQuickSlideZipEntryName(slide, i),
          data: new Uint8Array(buf),
          modified: new Date(slide.createdAt || Date.now()),
        });
      }
      setZipProgress('正在產生壓縮檔…');
      const blob = buildZipBlob(entries);
      const blobUrl = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = blobUrl;
      a.download = '直接上傳_全部簡報.zip';
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(blobUrl), 10_000);
      setActionNote({ ok: true, text: `已依上傳順序打包下載 ${entries.length} 份簡報檔案！` });
    } catch (e) {
      setActionNote({ ok: false, text: `打包失敗：${(e as Error).message}` });
    } finally {
      setZipProgress('');
    }
  };

  const downloadAllAsZip = async () => {
    if (!selected || downloadableFiles.length === 0 || zipProgress) return;
    setActionNote(null);
    const entries: ZipEntryInput[] = [];
    try {
      for (let i = 0; i < downloadableFiles.length; i += 1) {
        const sub = downloadableFiles[i]!;
        setZipProgress(`正在打包 ${i + 1} / ${downloadableFiles.length}…`);
        const url = slideFileUrl(selected.id, sub.id);
        const res = await fetch(url, { credentials: 'same-origin', cache: 'no-store' });
        if (!res.ok) {
          throw new Error(`下載「${sub.fileName}」失敗（HTTP ${res.status}）`);
        }
        const buf = await res.arrayBuffer();
        entries.push({
          name: buildBatchZipEntryName(selected, sub),
          data: new Uint8Array(buf),
          modified: new Date(sub.updatedAt || Date.now()),
        });
      }
      setZipProgress('正在產生壓縮檔…');
      const blob = buildZipBlob(entries);
      const blobUrl = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = blobUrl;
      const safeTitle = selected.title.replace(/[\\/:*?"<>|]+/g, '_').slice(0, 60) || 'presentations';
      a.download = `${safeTitle}_全部簡報.zip`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(blobUrl), 10_000);
      setActionNote({ ok: true, text: `已打包下載 ${entries.length} 份簡報檔案！` });
    } catch (e) {
      setActionNote({ ok: false, text: `打包失敗：${(e as Error).message}` });
    } finally {
      setZipProgress('');
    }
  };

  const copyMissingList = async () => {
    if (!selected || missingStudents.length === 0) return;
    const names = missingStudents
      .map((u) => `${u.seat_number ? `${u.seat_number}號 ` : ''}${u.display_name || '未具名'}`)
      .join('、');
    const text = `【${selected.title}】尚未上傳簡報（${missingStudents.length} 人）：${names}`;
    try {
      await navigator.clipboard.writeText(text);
      setCopiedMissing(true);
      setTimeout(() => setCopiedMissing(false), 2500);
    } catch {
      setActionNote({ ok: false, text: '無法寫入剪貼簿，請手動複製。' });
    }
  };

  const storagePct = storage
    ? Math.min(100, Math.round((storage.usedBytes / Math.max(1, storage.limitBytes)) * 100))
    : 0;

  return (
    <main>
      <PageHead
        title="班級簡報管理台"
        sub={
          app.isAdmin
            ? '管理直接上傳與報告場次，並可產生班級電腦專用的限時金鑰'
            : '限管理員存取（若僅有班級電腦限時金鑰，請前往班級簡報台）'
        }
        actions={
          app.isAdmin ? (
            <>
              <button
                type="button"
                className="button primary small-button"
                onClick={() => setEditorMode('create')}
              >
                <Icon name="plus" />
                <span>{'新增報告'}</span>
              </button>
              <Link className="icon-button glass" href="/slides/desk/" aria-label="前往班級電腦簡報台" title="班級電腦簡報台">
                <Icon name="key" />
              </Link>
              <Link className="icon-button glass" href="/slides/" aria-label="前往學生上傳頁" title="學生上傳頁">
                <Icon name="slides" />
              </Link>
              <Link className="icon-button glass" href="/admin/" aria-label="前往管理後台" title="管理後台">
                <Icon name="settings" />
              </Link>
            </>
          ) : (
            <>
              <Link className="pill-link glass" href="/slides/desk/">
                <Icon name="key" />
                <span>{'限時金鑰台'}</span>
              </Link>
              <Link className="icon-button glass" href="/slides/" aria-label="回到簡報上傳">
                <Icon name="close" />
              </Link>
            </>
          )
        }
      />

      <div className="page-body">
        {!app.sessionReady ? (
          <div className="panel glass">
            <p className="hint">{'正在確認管理員權限…'}</p>
          </div>
        ) : !app.isAdmin ? (
          <div className="panel glass" style={{ maxWidth: 480 }}>
            <div className="panel-head">
              <h2>{'管理員登入'}</h2>
            </div>
            <p className="hint">
              {'若只需在教室電腦快速打開同學的簡報，建議改用管理員產生的 6 碼限時金鑰前往「班級電腦簡報台」，不需輸入主管理員金鑰。'}
            </p>
            <div className="button-row" style={{ marginBottom: 14 }}>
              <Link href="/slides/desk/" className="button wide">
                <Icon name="key" />
                <span>{'前往班級電腦簡報台（輸入限時金鑰）'}</span>
              </Link>
            </div>
            <form
              className="admin-form"
              onSubmit={(e) => {
                e.preventDefault();
                void submitKey();
              }}
            >
              <label className="field">
                <span className="field-label">{'管理員金鑰'}</span>
                <input
                  className="input"
                  type="password"
                  autoComplete="current-password"
                  value={adminKey}
                  onChange={(e) => setAdminKey(e.target.value)}
                  autoFocus
                />
              </label>
              <label className="field">
                <span className="field-label">{'顯示名稱（選填）'}</span>
                <input
                  className="input"
                  value={adminName}
                  onChange={(e) => setAdminName(e.target.value)}
                  placeholder="班級電腦管理員"
                  maxLength={30}
                />
              </label>
              {turnstile.siteKey && <div ref={turnstile.widgetRef} className="turnstile" />}
              {turnstile.hint && <InlineError message={turnstile.hint} onRetry={turnstile.retry} />}
              <button
                type="submit"
                className="button primary wide"
                disabled={!adminKey.trim() || loginBusy || (Boolean(turnstile.siteKey) && !turnstile.token)}
              >
                {loginBusy ? '登入中…' : '登入簡報管理台'}
              </button>
              {loginError && <InlineError message={loginError} />}
            </form>
          </div>
        ) : (
          <>
            {error && <InlineError message={error} onRetry={() => void loadPresentations()} />}
            <Note note={actionNote} />

            <div className="slides-admin-layout">
              <div className="slides-admin-rail">
                <ClassroomKeyPanel
                  keys={classroomKeys}
                  onChanged={() => void loadClassroomKeys()}
                  onNotify={(n) => setActionNote(n)}
                />

                {storage && (
                  <section className="panel glass">
                    <div className="panel-head">
                      <h2>{'D1 簡報儲存空間'}</h2>
                      <span className={`badge ${storagePct >= 80 ? 'tone-warn' : 'tone-muted'}`}>
                        {`${storagePct}%`}
                      </span>
                    </div>
                    <div className="quota">
                      <p className="quota-figure">
                        <strong>{formatBytes(storage.usedBytes)}</strong>
                        <span className="hint">{`/ ${formatBytes(storage.limitBytes)}`}</span>
                      </p>
                      <div className="meter" aria-hidden="true">
                        <span style={{ width: `${storagePct}%` }} />
                      </div>
                      <p className="hint">
                        {`共 ${storage.fileCount} 份實體簡報檔案。報告結束後可清理檔案釋放 D1 空間。`}
                      </p>
                    </div>
                  </section>
                )}

                <section className="panel glass">
                  <div className="panel-head">
                    <h2>{'簡報來源'}</h2>
                    <button
                      type="button"
                      className="icon-button small"
                      onClick={() => void loadPresentations()}
                      disabled={loadingList}
                      aria-label="重新整理列表"
                      title="重新整理"
                    >
                      <Icon name="undo" />
                    </button>
                  </div>

                  <ul className="slides-session-nav">
                    <li>
                      <button
                        type="button"
                        className="slides-session-btn"
                        aria-selected={selectedTarget === 'quick'}
                        onClick={() => {
                          setSelectedTarget('quick');
                          setFilter('all');
                          setActionNote(null);
                        }}
                      >
                        <span className="slides-session-top">
                          <span className="slides-session-title">{'直接上傳（免指定報告）'}</span>
                          <span className="badge tone-ok">{`${quickSlides.length}`}</span>
                        </span>
                        <span className="slides-session-sub">
                          {`依上傳順序排序 · 已報 ${quickPresentedCount} / ${quickSlides.length}`}
                        </span>
                      </button>
                    </li>

                    {presentations &&
                      presentations.map((p) => {
                        const active = selectedTarget === p.id;
                        return (
                          <li key={p.id}>
                            <button
                              type="button"
                              className="slides-session-btn"
                              aria-selected={active}
                              onClick={() => {
                                setSelectedTarget(p.id);
                                setFilter('all');
                                setActionNote(null);
                              }}
                            >
                              <span className="slides-session-top">
                                <span className="slides-session-title">{p.title}</span>
                                <span
                                  className={`badge ${p.status === 'open' ? 'tone-ok' : 'tone-muted'}`}
                                >
                                  {p.status === 'open' ? '開放' : '關閉'}
                                </span>
                              </span>
                              <span className="slides-session-sub">
                                {[
                                  p.subject,
                                  p.mode === 'group' ? '分組' : '個人',
                                  p.presentationDate ? formatDateKeyShort(p.presentationDate) : '',
                                  `已交 ${p.submissionCount}`,
                                ]
                                  .filter(Boolean)
                                  .join(' · ')}
                              </span>
                            </button>
                          </li>
                        );
                      })}
                  </ul>
                </section>
              </div>

              <div className="slides-admin-main">
                {selectedTarget === 'quick' ? (
                  <>
                    <section className="panel glass">
                      <div className="slides-console-head">
                        <div className="slides-console-info">
                          <div className="slide-badges">
                            <span className="badge tone-ok">{'免指定報告'}</span>
                            <span className="badge tone-muted">{'依上傳順序排序'}</span>
                          </div>
                          <h2 className="slides-console-title">{'直接上傳簡報區'}</h2>
                          <p className="slide-workspace-desc">
                            {'同學在「簡報」頁直接上傳的檔案與連結會依照上傳時間先後（#1、#2、#3…）即時顯示在這裡與班級電腦簡報台。'}
                          </p>
                          <p className="hint">
                            {`目前檔案佔用：${formatBytes(quickTotalFileBytes)}`}
                          </p>
                        </div>

                        <div className="slides-console-actions">
                          {downloadableQuickFiles.length > 0 && (
                            <button
                              type="button"
                              className="button primary small-button"
                              disabled={Boolean(zipProgress)}
                              onClick={() => void downloadAllQuickSlidesAsZip()}
                            >
                              <Icon name="download" />
                              <span>{zipProgress || `打包下載全部 (${downloadableQuickFiles.length})`}</span>
                            </button>
                          )}
                          <button
                            type="button"
                            className="button small-button"
                            onClick={() => void loadQuickSlides()}
                            disabled={loadingList}
                          >
                            <Icon name="undo" />
                            <span>{'重新整理'}</span>
                          </button>
                          {quickTotalFileBytes > 0 && (
                            <button
                              type="button"
                              className="button danger small-button"
                              onClick={() => void clearQuickSlideFiles()}
                            >
                              <Icon name="trash" />
                              <span>{'清理直接上傳檔案'}</span>
                            </button>
                          )}
                        </div>
                      </div>

                      <div className="slides-metrics">
                        <div className="slides-metric glass-inset">
                          <span className="hint">{'全部上傳'}</span>
                          <strong>{quickSlides.length}</strong>
                        </div>
                        <div className="slides-metric glass-inset">
                          <span className="hint">{'已報告'}</span>
                          <strong>{quickPresentedCount}</strong>
                        </div>
                        <div className="slides-metric glass-inset">
                          <span className="hint">{'待報告'}</span>
                          <strong>{Math.max(0, quickSlides.length - quickPresentedCount)}</strong>
                        </div>
                      </div>
                    </section>

                    <section className="panel glass">
                      <div className="slides-toolbar">
                        <div className="segmented" role="tablist" aria-label="篩選直接上傳">
                          <button
                            type="button"
                            role="tab"
                            aria-selected={filter === 'all'}
                            onClick={() => setFilter('all')}
                          >
                            {`全部 (${quickSlides.length})`}
                          </button>
                          <button
                            type="button"
                            role="tab"
                            aria-selected={filter === 'pending'}
                            onClick={() => setFilter('pending')}
                          >
                            {`待報告 (${Math.max(0, quickSlides.length - quickPresentedCount)})`}
                          </button>
                          <button
                            type="button"
                            role="tab"
                            aria-selected={filter === 'presented'}
                            onClick={() => setFilter('presented')}
                          >
                            {`已報告 (${quickPresentedCount})`}
                          </button>
                        </div>

                        <div className="slides-search-row">
                          <input
                            className="input"
                            type="search"
                            value={query}
                            onChange={(e) => setQuery(e.target.value)}
                            placeholder="搜尋座號、姓名、標題或檔名…"
                            aria-label="搜尋直接上傳簡報"
                          />
                          <select
                            className="input slides-sort-select"
                            value={quickOrder}
                            onChange={(e) => setQuickOrder(e.target.value as 'asc' | 'desc')}
                            aria-label="排序方式"
                          >
                            <option value="asc">{'依上傳順序（先傳在前）'}</option>
                            <option value="desc">{'最新上傳優先'}</option>
                          </select>
                        </div>
                      </div>

                      {filteredQuickSlides.length === 0 ? (
                        <p className="empty">
                          {quickSlides.length === 0
                            ? '目前還沒有同學直接上傳簡報。'
                            : '沒有符合目前篩選條件的簡報。'}
                        </p>
                      ) : (
                        <ul className="slides-sub-list">
                          {filteredQuickSlides.map(({ slide, order }) => {
                            const isPdf = slide.fileMime === 'application/pdf';
                            return (
                              <li
                                key={slide.id}
                                className={`slides-sub-row${slide.presented ? ' is-presented' : ''}`}
                              >
                                <div className="slides-sub-main">
                                  <div className="slides-sub-who">
                                    <span className="slide-order-badge">{`#${order}`}</span>
                                    {slide.seatNumber && (
                                      <span className="badge">{`${String(slide.seatNumber).padStart(2, '0')} 號`}</span>
                                    )}
                                    <strong>{slide.displayName || '未具名'}</strong>
                                    {slide.presented && (
                                      <span className="badge tone-ok">{'已報告'}</span>
                                    )}
                                  </div>

                                  {slide.title && <p className="slides-sub-title">{slide.title}</p>}

                                  <div className="slides-sub-meta">
                                    {slide.submissionType === 'link' ? (
                                      <>
                                        <Icon name="link" />
                                        <span>{detectLinkProvider(slide.linkUrl)}</span>
                                      </>
                                    ) : (
                                      <>
                                        <Icon name="file" />
                                        <span>
                                          {slide.fileCleared
                                            ? `${slide.fileName}（檔案已清理）`
                                            : `${slide.fileName} · ${formatBytes(slide.fileSize)}`}
                                        </span>
                                      </>
                                    )}
                                    <span>{'·'}</span>
                                    <span>{`上傳於 ${formatDateTimeTaipei(slide.createdAt)}`}</span>
                                  </div>

                                  {slide.note && (
                                    <p className="slides-sub-note">{`備註：${slide.note}`}</p>
                                  )}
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
                                          href={quickSlideFileUrl(slide.id, { inline: true })}
                                          target="_blank"
                                          rel="noopener noreferrer"
                                          className="button primary small-button"
                                        >
                                          <Icon name="play" />
                                          <span>{'放映預覽'}</span>
                                        </a>
                                      )}
                                      <a
                                        href={quickSlideFileUrl(slide.id)}
                                        className={`button small-button${isPdf ? '' : ' primary'}`}
                                      >
                                        <Icon name="download" />
                                        <span>{'下載簡報'}</span>
                                      </a>
                                    </>
                                  ) : (
                                    <span className="badge tone-muted">{'檔案已清理'}</span>
                                  )}

                                  <button
                                    type="button"
                                    className="button small-button"
                                    disabled={busyQuickId === slide.id}
                                    onClick={() => void toggleQuickPresented(slide)}
                                  >
                                    <Icon name="check" />
                                    <span>{slide.presented ? '取消已報告' : '標記已報告'}</span>
                                  </button>

                                  <button
                                    type="button"
                                    className="icon-button small"
                                    onClick={() => void removeQuickSlide(slide)}
                                    aria-label={`刪除 ${quickSlideDisplayWho(slide)} 的簡報`}
                                    title="刪除"
                                  >
                                    <Icon name="trash" />
                                  </button>
                                </div>
                              </li>
                            );
                          })}
                        </ul>
                      )}
                    </section>
                  </>
                ) : !selected ? (
                  <section className="panel glass">
                    <p className="empty">
                      {'從左側選擇「直接上傳」或任一場報告檢視全班簡報。'}
                    </p>
                  </section>
                ) : (
                  <>
                    <section className="panel glass">
                      <div className="slides-console-head">
                        <div className="slides-console-info">
                          <div className="slide-badges">
                            {selected.subject && (
                              <span className="badge tone-muted">{selected.subject}</span>
                            )}
                            <span className="badge tone-muted">
                              {selected.mode === 'group' ? '分組報告' : '個人報告'}
                            </span>
                            <span
                              className={`badge ${selected.status === 'open' ? 'tone-ok' : 'tone-muted'}`}
                            >
                              {selected.status === 'open' ? '開放繳交中' : '已關閉繳交'}
                            </span>
                            {selected.dueAt && isPastDue(selected.dueAt) && (
                              <span className="badge tone-warn">
                                {selected.allowLate ? '已過截止（允許補交）' : '已過截止'}
                              </span>
                            )}
                          </div>
                          <h2 className="slides-console-title">{selected.title}</h2>
                          {selected.description && (
                            <p className="slide-workspace-desc">{selected.description}</p>
                          )}
                          <p className="hint">
                            {[
                              selected.presentationDate ? `報告日：${selected.presentationDate}` : '',
                              selected.dueAt
                                ? `截止時間：${formatDateTimeTaipei(selected.dueAt)}`
                                : '不限截止時間',
                              `本場檔案：${formatBytes(selected.totalFileBytes)}`,
                            ]
                              .filter(Boolean)
                              .join(' · ')}
                          </p>
                        </div>

                        <div className="slides-console-actions">
                          {downloadableFiles.length > 0 && (
                            <button
                              type="button"
                              className="button primary small-button"
                              disabled={Boolean(zipProgress)}
                              onClick={() => void downloadAllAsZip()}
                            >
                              <Icon name="download" />
                              <span>{zipProgress || `打包下載全部 (${downloadableFiles.length})`}</span>
                            </button>
                          )}
                          <button
                            type="button"
                            className="button small-button"
                            onClick={() => void loadDetail(selected.id)}
                            disabled={loadingDetail}
                          >
                            <Icon name="undo" />
                            <span>{'重新整理'}</span>
                          </button>
                          <button
                            type="button"
                            className="button small-button"
                            onClick={() => setEditorMode('edit')}
                          >
                            <Icon name="edit" />
                            <span>{'編輯'}</span>
                          </button>
                          <button
                            type="button"
                            className="button small-button"
                            onClick={() => void toggleStatus(selected)}
                          >
                            <span>{selected.status === 'open' ? '關閉繳交' : '重新開放'}</span>
                          </button>
                          {selected.totalFileBytes > 0 && (
                            <button
                              type="button"
                              className="button danger small-button"
                              onClick={() => void clearFilesForSelected()}
                            >
                              <Icon name="trash" />
                              <span>{'清理本場檔案'}</span>
                            </button>
                          )}
                          <button
                            type="button"
                            className="button danger small-button"
                            onClick={() => void deleteSelectedPresentation()}
                          >
                            <span>{'刪除場次'}</span>
                          </button>
                        </div>
                      </div>

                      <div className="slides-metrics">
                        <div className="slides-metric glass-inset">
                          <span className="hint">{'已繳交'}</span>
                          <strong>{submissions.length}</strong>
                        </div>
                        <div className="slides-metric glass-inset">
                          <span className="hint">{'已報告'}</span>
                          <strong>{presentedCount}</strong>
                        </div>
                        <div className="slides-metric glass-inset">
                          <span className="hint">{'待報告'}</span>
                          <strong>{Math.max(0, submissions.length - presentedCount)}</strong>
                        </div>
                        {selected.mode === 'individual' && classUsers && (
                          <div className="slides-metric glass-inset">
                            <span className="hint">{'尚未繳交'}</span>
                            <strong>{missingStudents.length}</strong>
                          </div>
                        )}
                      </div>
                    </section>

                    <section className="panel glass">
                      <div className="slides-toolbar">
                        <div className="segmented" role="tablist" aria-label="篩選繳交名單">
                          <button
                            type="button"
                            role="tab"
                            aria-selected={filter === 'all'}
                            onClick={() => setFilter('all')}
                          >
                            {`全部 (${submissions.length})`}
                          </button>
                          <button
                            type="button"
                            role="tab"
                            aria-selected={filter === 'pending'}
                            onClick={() => setFilter('pending')}
                          >
                            {`待報告 (${Math.max(0, submissions.length - presentedCount)})`}
                          </button>
                          <button
                            type="button"
                            role="tab"
                            aria-selected={filter === 'presented'}
                            onClick={() => setFilter('presented')}
                          >
                            {`已報告 (${presentedCount})`}
                          </button>
                          {selected.mode === 'individual' && classUsers && (
                            <button
                              type="button"
                              role="tab"
                              aria-selected={filter === 'missing'}
                              onClick={() => setFilter('missing')}
                            >
                              {`未繳交 (${missingStudents.length})`}
                            </button>
                          )}
                        </div>

                        {filter !== 'missing' && (
                          <div className="slides-search-row">
                            <input
                              className="input"
                              type="search"
                              value={query}
                              onChange={(e) => setQuery(e.target.value)}
                              placeholder="搜尋座號、姓名、組別、主題或檔名…"
                              aria-label="搜尋簡報"
                            />
                            <select
                              className="input slides-sort-select"
                              value={sortMode}
                              onChange={(e) => setSortMode(e.target.value as SortMode)}
                              aria-label="排序方式"
                            >
                              <option value="seat">{'依座號排序'}</option>
                              {selected.mode === 'group' && (
                                <option value="group">{'依組別排序'}</option>
                              )}
                              <option value="updated">{'最新上傳優先'}</option>
                            </select>
                          </div>
                        )}
                      </div>

                      {filter === 'missing' ? (
                        <div className="slides-missing-box">
                          <div className="panel-head">
                            <p className="hint">
                              {missingStudents.length > 0
                                ? `以下 ${missingStudents.length} 位班級成員尚未上傳本場簡報：`
                                : '所有已登入班級成員都已繳交！'}
                            </p>
                            {missingStudents.length > 0 && (
                              <button
                                type="button"
                                className="button small-button"
                                onClick={() => void copyMissingList()}
                              >
                                <Icon name="check" />
                                <span>{copiedMissing ? '已複製名單' : '複製未交名單'}</span>
                              </button>
                            )}
                          </div>
                          {missingStudents.length > 0 && (
                            <ul className="admin-list">
                              {missingStudents.map((u) => (
                                <li key={u.user_id} className="admin-row">
                                  <span className="row-title">
                                    {u.seat_number && (
                                      <span className="badge tone-muted">{`${u.seat_number} 號`}</span>
                                    )}
                                    <span>{u.display_name || '未具名成員'}</span>
                                  </span>
                                </li>
                              ))}
                            </ul>
                          )}
                        </div>
                      ) : loadingDetail && submissions.length === 0 ? (
                        <p className="hint">{'正在載入學生簡報…'}</p>
                      ) : filteredSubmissions.length === 0 ? (
                        <p className="empty">
                          {submissions.length === 0
                            ? '目前還沒有同學上傳這場報告的簡報。'
                            : '沒有符合目前篩選條件的簡報。'}
                        </p>
                      ) : (
                        <ul className="slides-sub-list">
                          {filteredSubmissions.map((sub) => {
                            const isPdf = sub.fileMime === 'application/pdf';
                            return (
                              <li
                                key={sub.id}
                                className={`slides-sub-row${sub.presented ? ' is-presented' : ''}`}
                              >
                                <div className="slides-sub-main">
                                  <div className="slides-sub-who">
                                    {selected.mode === 'group' ? (
                                      <span className="badge">{sub.groupLabel || '未填組別'}</span>
                                    ) : sub.seatNumber ? (
                                      <span className="badge">{`${String(sub.seatNumber).padStart(2, '0')} 號`}</span>
                                    ) : null}
                                    <strong>{sub.displayName || '未具名'}</strong>
                                    {selected.mode === 'group' && sub.seatNumber && (
                                      <span className="hint">{`(${sub.seatNumber} 號上傳)`}</span>
                                    )}
                                    {sub.presented && (
                                      <span className="badge tone-ok">{'已報告'}</span>
                                    )}
                                  </div>

                                  {sub.title && <p className="slides-sub-title">{sub.title}</p>}
                                  {sub.membersText && (
                                    <p className="hint">{`組員：${sub.membersText}`}</p>
                                  )}

                                  <div className="slides-sub-meta">
                                    {sub.submissionType === 'link' ? (
                                      <>
                                        <Icon name="link" />
                                        <span>{detectLinkProvider(sub.linkUrl)}</span>
                                      </>
                                    ) : (
                                      <>
                                        <Icon name="file" />
                                        <span>
                                          {sub.fileCleared
                                            ? `${sub.fileName}（檔案已清理）`
                                            : `${sub.fileName} · ${formatBytes(sub.fileSize)}`}
                                        </span>
                                      </>
                                    )}
                                    <span>{'·'}</span>
                                    <span>{`更新於 ${formatDateTimeTaipei(sub.updatedAt)}`}</span>
                                  </div>

                                  {sub.note && (
                                    <p className="slides-sub-note">{`備註：${sub.note}`}</p>
                                  )}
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
                                  ) : sub.hasFile ? (
                                    <>
                                      {isPdf && (
                                        <a
                                          href={slideFileUrl(selected.id, sub.id, { inline: true })}
                                          target="_blank"
                                          rel="noopener noreferrer"
                                          className="button primary small-button"
                                        >
                                          <Icon name="play" />
                                          <span>{'放映預覽'}</span>
                                        </a>
                                      )}
                                      <a
                                        href={slideFileUrl(selected.id, sub.id)}
                                        className={`button small-button${isPdf ? '' : ' primary'}`}
                                      >
                                        <Icon name="download" />
                                        <span>{'下載簡報'}</span>
                                      </a>
                                    </>
                                  ) : (
                                    <span className="badge tone-muted">{'檔案已清理'}</span>
                                  )}

                                  <button
                                    type="button"
                                    className="button small-button"
                                    disabled={busySubId === sub.id}
                                    onClick={() => void togglePresented(sub)}
                                  >
                                    <Icon name="check" />
                                    <span>{sub.presented ? '取消已報告' : '標記已報告'}</span>
                                  </button>

                                  <button
                                    type="button"
                                    className="icon-button small"
                                    onClick={() => void removeSubmission(sub)}
                                    aria-label={`刪除 ${submissionDisplayWho(sub, selected.mode)} 的簡報`}
                                    title="刪除繳交"
                                  >
                                    <Icon name="trash" />
                                  </button>
                                </div>
                              </li>
                            );
                          })}
                        </ul>
                      )}
                    </section>
                  </>
                )}
              </div>
            </div>
          </>
        )}
      </div>

      {editorMode && (
        <PresentationEditorSheet
          initial={editorMode === 'edit' ? selected : null}
          onClose={() => setEditorMode(null)}
          onSaved={(saved) => {
            setEditorMode(null);
            setSelectedTarget(saved.id);
            setActionNote({
              ok: true,
              text: editorMode === 'edit' ? `已更新「${saved.title}」。` : `已建立報告「${saved.title}」！`,
            });
            void loadPresentations();
          }}
        />
      )}

      {sheet}
    </main>
  );
}

function PresentationEditorSheet({
  initial,
  onClose,
  onSaved,
}: {
  initial: PresentationSession | null;
  onClose: () => void;
  onSaved: (p: PresentationSession) => void;
}) {
  const [title, setTitle] = useState(initial?.title ?? '');
  const [subject, setSubject] = useState(initial?.subject ?? '');
  const [mode, setMode] = useState<PresentationMode>(initial?.mode ?? 'individual');
  const [presentationDate, setPresentationDate] = useState(initial?.presentationDate ?? '');
  const [dueLocal, setDueLocal] = useState(isoToTaipeiInput(initial?.dueAt));
  const [allowLate, setAllowLate] = useState(initial?.allowLate ?? true);
  const [status, setStatus] = useState<PresentationStatus>(initial?.status ?? 'open');
  const [description, setDescription] = useState(initial?.description ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const save = async () => {
    if (!title.trim() || busy) return;
    setBusy(true);
    setError('');
    try {
      const payload = {
        title: title.trim(),
        subject: subject.trim(),
        description: description.trim(),
        mode,
        presentationDate: presentationDate.trim() || null,
        dueAt: taipeiInputToIso(dueLocal),
        allowLate,
        status,
      };
      const res = initial
        ? await api<PresentationSingleResponse>(`/api/presentations/${initial.id}`, {
            method: 'PUT',
            body: payload,
          })
        : await api<PresentationSingleResponse>('/api/presentations', {
            method: 'POST',
            body: payload,
          });
      onSaved(res.data);
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };

  return (
    <Sheet title={initial ? '編輯報告場次' : '新增報告場次'} onClose={onClose}>
      <p className="sheet-sub">{'建立後，同學就可以在「簡報」頁面針對這次報告上傳簡報。'}</p>
      <form
        className="admin-form"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <label className="field">
          <span className="field-label">{'報告名稱（必填）'}</span>
          <input
            className="input"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="例如：公民科期末分組專題報告"
            maxLength={120}
            autoFocus
            required
          />
        </label>

        <div className="field">
          <span className="field-label">{'科目（選填）'}</span>
          <input
            className="input"
            value={subject}
            onChange={(e) => setSubject(e.target.value)}
            placeholder="例如：公民、物理、國文"
            maxLength={60}
            list="slide-subject-presets"
          />
          <datalist id="slide-subject-presets">
            {SUBJECT_PRESETS.map((s) => (
              <option key={s} value={s} />
            ))}
          </datalist>
        </div>

        <div className="field">
          <span className="field-label">{'繳交模式'}</span>
          <div className="segmented" role="radiogroup" aria-label="繳交模式">
            <button
              type="button"
              role="radio"
              aria-checked={mode === 'individual'}
              onClick={() => setMode('individual')}
            >
              {'個人（自動帶座號）'}
            </button>
            <button
              type="button"
              role="radio"
              aria-checked={mode === 'group'}
              onClick={() => setMode('group')}
            >
              {'分組（填組別／組員）'}
            </button>
          </div>
        </div>

        <div className="field-pair">
          <label className="field">
            <span className="field-label">{'報告日期（選填）'}</span>
            <input
              className="input"
              type="date"
              value={presentationDate}
              onChange={(e) => setPresentationDate(e.target.value)}
            />
          </label>
          <label className="field">
            <span className="field-label">{'繳交截止（選填）'}</span>
            <input
              className="input"
              type="datetime-local"
              value={dueLocal}
              onChange={(e) => setDueLocal(e.target.value)}
            />
          </label>
        </div>

        <label className="toggle">
          <input
            type="checkbox"
            checked={allowLate}
            onChange={(e) => setAllowLate(e.target.checked)}
          />
          <span>{'超過截止時間後仍允許補交或更新'}</span>
        </label>

        {initial && (
          <div className="field">
            <span className="field-label">{'開放狀態'}</span>
            <div className="segmented" role="radiogroup" aria-label="開放狀態">
              <button
                type="button"
                role="radio"
                aria-checked={status === 'open'}
                onClick={() => setStatus('open')}
              >
                {'開放繳交'}
              </button>
              <button
                type="button"
                role="radio"
                aria-checked={status === 'closed'}
                onClick={() => setStatus('closed')}
              >
                {'已關閉'}
              </button>
            </div>
          </div>
        )}

        <label className="field">
          <span className="field-label">{'報告說明／注意事項（選填）'}</span>
          <textarea
            className="input"
            rows={3}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="例如：每人報告 5 分鐘，建議同時轉成 PDF 避免跑版"
            maxLength={1000}
          />
        </label>

        {error && <InlineError message={error} />}

        <div className="button-row">
          <button type="button" className="button" onClick={onClose}>
            {'取消'}
          </button>
          <button type="submit" className="button primary" disabled={!title.trim() || busy}>
            {busy ? '儲存中…' : initial ? '儲存變更' : '建立報告'}
          </button>
        </div>
      </form>
    </Sheet>
  );
}

/** Renders Cloudflare Turnstile explicitly when a site key is configured; dev builds without one skip it. */
function useSlidesAdminTurnstile(active: boolean) {
  const [siteKey, setSiteKey] = useState<string | null>(null);
  const [token, setToken] = useState('');
  const [hint, setHint] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [configAttempt, setConfigAttempt] = useState(0);
  const widgetRef = useRef<HTMLDivElement>(null);
  const widgetId = useRef<string | null>(null);

  useEffect(() => {
    if (!active) return;
    let cancelled = false;
    void publicConfig()
      .then((config) => {
        if (!cancelled) setSiteKey(config.turnstileSiteKey.trim());
      })
      .catch(() => {
        if (!cancelled) {
          setSiteKey('');
          setHint('無法取得人機驗證設定，請點此重試。');
        }
      });
    return () => {
      cancelled = true;
    };
  }, [active, configAttempt]);

  useEffect(() => {
    if (!active || !siteKey) return;
    const container = widgetRef.current;
    if (!container) return;
    let cancelled = false;
    setToken('');
    setHint('');
    void (async () => {
      try {
        const sdk = await loadTurnstileSdk();
        if (cancelled || !widgetRef.current) return;
        const id = sdk.render(container, {
          sitekey: siteKey,
          language: 'zh-tw',
          callback: (value) => {
            if (cancelled) return;
            setToken(value);
            setHint('');
          },
          'expired-callback': () => {
            if (cancelled) return;
            setToken('');
            setHint('人機驗證已逾時，請重新驗證。');
          },
          'error-callback': () => {
            if (cancelled) return;
            setToken('');
            setHint('人機驗證發生錯誤，請重新驗證。');
          },
          'timeout-callback': () => {
            if (cancelled) return;
            setToken('');
            setHint('人機驗證逾時，請重新驗證。');
          },
          'unsupported-callback': () => {
            if (cancelled) return;
            setToken('');
            setHint('此瀏覽器不支援人機驗證，請更換瀏覽器後重試。');
          },
        });
        if (cancelled) {
          try {
            sdk.remove(id);
          } catch {
            // Widget was already detached.
          }
          return;
        }
        widgetId.current = id;
      } catch (err) {
        if (cancelled) return;
        setToken('');
        setHint(turnstileSdkFailureMessage(err));
      }
    })();
    return () => {
      cancelled = true;
      const id = widgetId.current;
      widgetId.current = null;
      setToken('');
      if (id && window.turnstile) {
        try {
          window.turnstile.remove(id);
        } catch {
          // Ignore cleanup errors for an already-removed widget.
        }
      }
      container.textContent = '';
    };
  }, [active, siteKey, attempt]);

  const reset = useCallback(() => {
    setToken('');
    const id = widgetId.current;
    if (id && window.turnstile) {
      try {
        window.turnstile.reset(id);
        return;
      } catch {
        // Fall through to a fresh render.
      }
    }
    setAttempt((n) => n + 1);
  }, []);

  const retry = useCallback(() => {
    setHint('');
    setConfigAttempt((n) => n + 1);
    setAttempt((n) => n + 1);
  }, []);

  return { siteKey, widgetRef, token, hint, reset, retry };
}

const KEY_TTL_OPTIONS = [
  { minutes: 30, label: '30 分鐘' },
  { minutes: 60, label: '1 小時' },
  { minutes: 120, label: '2 小時（預設）' },
  { minutes: 240, label: '4 小時' },
  { minutes: 480, label: '8 小時' },
  { minutes: 720, label: '12 小時' },
] as const;

function ClassroomKeyPanel({
  keys,
  onChanged,
  onNotify,
}: {
  keys: ClassroomAccessKey[];
  onChanged: () => void;
  onNotify: (note: { ok: boolean; text: string }) => void;
}) {
  const [label, setLabel] = useState('');
  const [ttlMinutes, setTtlMinutes] = useState<number>(120);
  const [creating, setCreating] = useState(false);
  const [revokingId, setRevokingId] = useState<number | null>(null);
  const [freshCode, setFreshCode] = useState<{ code: string; expiresAt: number; label: string } | null>(null);
  const [copiedBundle, setCopiedBundle] = useState(false);
  const [copiedCode, setCopiedCode] = useState(false);
  const [copiedUrl, setCopiedUrl] = useState(false);

  const shortDeskUrl =
    typeof window !== 'undefined'
      ? `${window.location.origin}/d`
      : 'https://morrow.allenwesu.workers.dev/d';
  const shortDeskDisplay = shortDeskUrl.replace(/^https?:\/\//, '');

  const activeKeys = useMemo(() => keys.filter((k) => k.isActive), [keys]);

  const handleGenerate = async () => {
    if (creating) return;
    setCreating(true);
    try {
      const res = await api<CreateClassroomKeyResponse>('/api/presentations/classroom-keys', {
        method: 'POST',
        body: {
          label: label.trim(),
          ttlMinutes,
        },
      });
      setFreshCode({
        code: res.data.code,
        expiresAt: res.data.key.expiresAt,
        label: res.data.key.label,
      });
      setLabel('');
      onNotify({
        ok: true,
        text: `已產生班級電腦限時金鑰 ${res.data.code}（有效至 ${formatTimestampTaipei(res.data.key.expiresAt)}）。`,
      });
      onChanged();
    } catch (e) {
      onNotify({ ok: false, text: (e as Error).message });
    } finally {
      setCreating(false);
    }
  };

  const handleRevoke = async (keyId: number) => {
    if (revokingId !== null) return;
    setRevokingId(keyId);
    try {
      await api(`/api/presentations/classroom-keys/${keyId}`, { method: 'DELETE' });
      onNotify({ ok: true, text: '已立即停用該組班級電腦金鑰。' });
      onChanged();
    } catch (e) {
      onNotify({ ok: false, text: (e as Error).message });
    } finally {
      setRevokingId(null);
    }
  };

  const copyBundle = async () => {
    if (!freshCode) return;
    const text = `班級電腦講台：${shortDeskUrl}\n限時金鑰：${freshCode.code}（有效至 ${formatTimestampTaipei(freshCode.expiresAt)}）`;
    try {
      await navigator.clipboard.writeText(text);
      setCopiedBundle(true);
      setTimeout(() => setCopiedBundle(false), 2000);
    } catch {
      onNotify({ ok: false, text: '無法寫入剪貼簿，請手動複製。' });
    }
  };

  const copyCode = async () => {
    if (!freshCode) return;
    try {
      await navigator.clipboard.writeText(freshCode.code);
      setCopiedCode(true);
      setTimeout(() => setCopiedCode(false), 2000);
    } catch {
      onNotify({ ok: false, text: '無法寫入剪貼簿，請手動複製金鑰。' });
    }
  };

  const copyDeskUrl = async () => {
    try {
      await navigator.clipboard.writeText(shortDeskUrl);
      setCopiedUrl(true);
      setTimeout(() => setCopiedUrl(false), 2000);
    } catch {
      onNotify({ ok: false, text: '無法寫入剪貼簿，請手動複製網址。' });
    }
  };

  return (
    <section className="panel glass">
      <div className="panel-head">
        <h2>{'班級電腦限時金鑰'}</h2>
        <span className={`badge ${activeKeys.length > 0 ? 'tone-ok' : 'tone-muted'}`}>
          {`${activeKeys.length} 組有效`}
        </span>
      </div>

      <p className="hint">
        {'產生一組 6 碼限時密碼，在教室電腦輸入短網址 '}
        <Link href="/slides/desk/" className="slides-inline-link">
          {shortDeskDisplay}
        </Link>
        {'（或前往大螢幕播放頁 /m）即可操作全班簡報與點歌，不需登入帳號。'}
      </p>

      <form
        className="admin-form"
        onSubmit={(e) => {
          e.preventDefault();
          void handleGenerate();
        }}
      >
        <label className="field">
          <span className="field-label">{'有效時間'}</span>
          <select
            className="input"
            value={ttlMinutes}
            onChange={(e) => setTtlMinutes(Number(e.target.value))}
          >
            {KEY_TTL_OPTIONS.map((opt) => (
              <option key={opt.minutes} value={opt.minutes}>
                {opt.label}
              </option>
            ))}
          </select>
        </label>

        <label className="field">
          <span className="field-label">{'備註（選填）'}</span>
          <input
            className="input"
            value={label}
            onChange={(e) => setLabel(e.target.value)}
            placeholder="例如：第 3 節國文報告"
            maxLength={60}
          />
        </label>

        <button type="submit" className="button primary wide" disabled={creating}>
          <Icon name="key" />
          <span>{creating ? '產生中…' : '產生限時金鑰'}</span>
        </button>
      </form>

      {freshCode && (
        <div className="desk-key-callout" role="status">
          <div className="panel-head">
            <span className="badge tone-ok">{'新金鑰（僅顯示這一次）'}</span>
            <span className="hint">{formatRemainingTime(freshCode.expiresAt)}</span>
          </div>
          <div className="desk-key-qr-row">
            <QrCode value={shortDeskUrl} size={84} label="班級電腦簡報台短網址 QR Code" />
            <div className="desk-key-qr-info">
              <p className="desk-key-code">{freshCode.code}</p>
              <p className="hint" style={{ margin: 0 }}>
                {shortDeskDisplay}
              </p>
              <p className="hint" style={{ margin: 0 }}>
                {`有效至 ${formatTimestampTaipei(freshCode.expiresAt)}`}
                {freshCode.label ? ` · ${freshCode.label}` : ''}
              </p>
            </div>
          </div>
          <div className="button-row">
            <button type="button" className="button primary small-button" onClick={() => void copyBundle()}>
              <Icon name="clipboard" />
              <span>{copiedBundle ? '已複製全部' : '複製金鑰與短網址'}</span>
            </button>
            <button type="button" className="button small-button" onClick={() => void copyCode()}>
              <Icon name="check" />
              <span>{copiedCode ? '已複製金鑰' : '只複製金鑰'}</span>
            </button>
            <button type="button" className="button small-button" onClick={() => void copyDeskUrl()}>
              <Icon name="link" />
              <span>{copiedUrl ? '已複製網址' : '短網址 /d'}</span>
            </button>
          </div>
        </div>
      )}

      {activeKeys.length > 0 && (
        <ul className="desk-key-list">
          {activeKeys.map((k) => (
            <li key={k.id} className="desk-key-item glass-inset">
              <div className="desk-key-meta">
                <span className="desk-key-hint">
                  {k.keyHint}
                  {k.label ? ` · ${k.label}` : ''}
                </span>
                <span className="hint">
                  {`至 ${formatTimestampTaipei(k.expiresAt)}（${formatRemainingTime(k.expiresAt)}）`}
                </span>
              </div>
              <button
                type="button"
                className="button danger small-button"
                disabled={revokingId === k.id}
                onClick={() => void handleRevoke(k.id)}
              >
                {revokingId === k.id ? '停用中…' : '停用'}
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

