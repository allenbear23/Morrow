'use client';

import { useCallback, useEffect, useState } from 'react';
import { api } from '../../lib/api';
import { Note, useConfirm } from '../Confirm';
import { InlineError } from '../Controls';
import { Facts, Group, SetRow, Switch } from '../Group';
import { ListSkeleton } from '../Skeleton';

interface ClassroomCourse {
  courseId: string;
  name: string;
  section: string;
  descriptionHeading: string;
  alternateLink: string;
  enabled: boolean;
}

interface ClassroomItem {
  itemKey: string;
  courseId: string;
  courseName: string;
  itemType: 'coursework' | 'announcement';
  title: string;
  description: string;
  dueDate: string | null;
  dueTime: string | null;
  alternateLink: string;
  todoSynced: boolean;
  syncedTaskCount: number;
}

interface ClassroomStatusData {
  configured: boolean;
  connected: boolean;
  email: string;
  autoSyncEnabled: boolean;
  connectedAt: number;
  lastSyncedAt: number;
  lastError: string;
  courseCount: number;
  itemCount: number;
  redirectUri: string;
  courses: ClassroomCourse[];
  recentItems: ClassroomItem[];
}

function formatTime(ms: number): string {
  if (!ms) return '尚未同步';
  try {
    return new Intl.DateTimeFormat('zh-TW', {
      timeZone: 'Asia/Taipei',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format(new Date(ms));
  } catch {
    return new Date(ms).toLocaleString();
  }
}

export function GoogleClassroomTab() {
  const [data, setData] = useState<ClassroomStatusData | null>(null);
  const [error, setError] = useState('');
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const { confirm, sheet } = useConfirm();

  const load = useCallback(() => {
    setError('');
    api<{ success: true; data: ClassroomStatusData }>('/api/admin/google-classroom/status')
      .then((r) => setData(r.data))
      .catch((e: Error) => setError(e.message));
  }, []);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get('gc_connected') === '1') {
      setNote({ ok: true, text: '已成功連結 Google Classroom 並完成首次同步！' });
      params.delete('gc_connected');
      const qs = params.toString();
      window.history.replaceState(null, '', qs ? `${window.location.pathname}?${qs}` : window.location.pathname);
    } else if (params.get('gc_error')) {
      setNote({ ok: false, text: `連結失敗：${params.get('gc_error')}` });
      params.delete('gc_error');
      const qs = params.toString();
      window.history.replaceState(null, '', qs ? `${window.location.pathname}?${qs}` : window.location.pathname);
    }
    load();
  }, [load]);

  const connect = async () => {
    setBusy(true);
    setNote(null);
    try {
      const r = await api<{ success: true; data: { authUrl: string } }>('/api/admin/google-classroom/connect');
      window.location.href = r.data.authUrl;
    } catch (e) {
      setNote({ ok: false, text: `無法啟動授權：${(e as Error).message}` });
      setBusy(false);
    }
  };

  const disconnect = async () => {
    if (
      !(await confirm(
        '中斷 Google Classroom 連結？',
        '中斷後將停止背景自動同步，不會刪除已加入課表的事項。',
        '中斷連結',
        true
      ))
    ) {
      return;
    }
    setBusy(true);
    setNote(null);
    try {
      await api('/api/admin/google-classroom/disconnect', { method: 'POST' });
      setNote({ ok: true, text: '已中斷 Google Classroom 連結。' });
      load();
    } catch (e) {
      setNote({ ok: false, text: `中斷失敗：${(e as Error).message}` });
    } finally {
      setBusy(false);
    }
  };

  const syncNow = async () => {
    setSyncing(true);
    setNote(null);
    try {
      const r = await api<{
        success: true;
        data: { coursesSynced: number; itemsFetched: number; tasksAdded: number };
      }>('/api/admin/google-classroom/sync', { method: 'POST' });
      const d = r.data;
      setNote({
        ok: true,
        text: `已同步 ${d.coursesSynced} 門課程、讀取 ${d.itemsFetched} 筆作業／公告，自動新增 ${d.tasksAdded} 筆課表事項。`,
      });
      load();
    } catch (e) {
      setNote({ ok: false, text: `同步失敗：${(e as Error).message}` });
    } finally {
      setSyncing(false);
    }
  };

  const toggleAutoSync = async (next: boolean) => {
    setNote(null);
    try {
      await api('/api/admin/google-classroom/settings', {
        method: 'PATCH',
        body: { autoSyncEnabled: next },
      });
      setData((prev) => (prev ? { ...prev, autoSyncEnabled: next } : prev));
    } catch (e) {
      setNote({ ok: false, text: `設定未儲存：${(e as Error).message}` });
    }
  };

  const toggleCourse = async (course: ClassroomCourse, enabled: boolean) => {
    setNote(null);
    try {
      await api(`/api/admin/google-classroom/courses/${encodeURIComponent(course.courseId)}`, {
        method: 'PATCH',
        body: { enabled },
      });
      setData((prev) =>
        prev
          ? {
              ...prev,
              courses: prev.courses.map((c) => (c.courseId === course.courseId ? { ...c, enabled } : c)),
            }
          : prev
      );
    } catch (e) {
      setNote({ ok: false, text: `無法更新課程設定：${(e as Error).message}` });
    }
  };

  const copyRedirectUri = async () => {
    if (!data?.redirectUri) return;
    try {
      await navigator.clipboard.writeText(data.redirectUri);
      setNote({ ok: true, text: '已複製重新導向 URI。' });
    } catch {
      setNote({ ok: false, text: '無法自動複製，請手動選取複製。' });
    }
  };

  if (error) {
    return (
      <Group title="Google Classroom">
        <InlineError message={error} onRetry={load} />
      </Group>
    );
  }

  if (!data) {
    return (
      <Group title="Google Classroom">
        <ListSkeleton rows={4} />
      </Group>
    );
  }

  return (
    <>
      <Group
        title="Google Classroom 同步"
        tool={
          data.connected ? (
            <button type="button" className="key is-small" disabled={syncing} onClick={() => void syncNow()}>
              {syncing ? '同步中…' : '立即同步'}
            </button>
          ) : null
        }
      >
        <Note note={note} />
        <Facts
          rows={[
            ['OAuth 金鑰', data.configured ? '已設定' : '尚未設定（需設定 GOOGLE_OAUTH_CLIENT_ID / SECRET）'],
            ['連結狀態', data.connected ? `已連結（${data.email || 'Google 帳號'}）` : '未連結'],
            data.connected && ['最後同步', formatTime(data.lastSyncedAt)],
            data.connected && ['快取資料', `${data.courseCount} 門課程・${data.itemCount} 筆作業／公告`],
            data.lastError && ['最近錯誤', data.lastError],
          ]}
        />

        {!data.configured && (
          <div className="panel" style={{ marginTop: 12 }}>
            <p className="hint" style={{ margin: '0 0 8px' }}>
              {'請在 Google Cloud Console 建立 Web OAuth 2.0 用戶端，並加入以下已授權的重新導向 URI：'}
            </p>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
              <code style={{ fontSize: 12, wordBreak: 'break-all' }}>{data.redirectUri}</code>
              <button type="button" className="key is-small" onClick={() => void copyRedirectUri()}>
                {'複製 URI'}
              </button>
            </div>
          </div>
        )}

        <div className="button-row" style={{ marginTop: 12 }}>
          {data.connected ? (
            <>
              <button type="button" className="key is-primary" disabled={syncing} onClick={() => void syncNow()}>
                {syncing ? '同步與解析中…' : '立即同步並加入課表'}
              </button>
              <button type="button" className="key" disabled={busy} onClick={() => void connect()}>
                {'重新授權'}
              </button>
              <button type="button" className="key is-danger" disabled={busy} onClick={() => void disconnect()}>
                {'中斷連結'}
              </button>
            </>
          ) : (
            <button
              type="button"
              className="key is-primary"
              disabled={busy || !data.configured}
              onClick={() => void connect()}
            >
              {busy ? '前往 Google 授權…' : '連結 Google Classroom（唯讀）'}
            </button>
          )}
        </div>

        {data.connected && (
          <div style={{ marginTop: 12 }}>
            <SetRow name="上學日每小時自動同步並加入課表">
              <Switch on={data.autoSyncEnabled} onChange={(on) => void toggleAutoSync(on)} />
            </SetRow>
          </div>
        )}
      </Group>

      {data.connected && data.courses.length > 0 && (
        <Group title={`同步課程（${data.courses.filter((c) => c.enabled).length}/${data.courses.length}）`}>
          <div className="list">
            {data.courses.map((course) => (
              <SetRow
                key={course.courseId}
                name={course.section ? `${course.name}（${course.section}）` : course.name}
              >
                <Switch on={course.enabled} onChange={(on) => void toggleCourse(course, on)} />
              </SetRow>
            ))}
          </div>
        </Group>
      )}

      {data.connected && data.recentItems.length > 0 && (
        <Group title={`AI 可查詢的近期資料（${data.recentItems.length}）`}>
          <ul className="rows">
            {data.recentItems.map((it) => (
              <li key={it.itemKey} className="row">
                <div className="row-main">
                  <span className="row-title">
                    {`[${it.courseName}] ${it.title}`}
                  </span>
                  <span className="row-sub">
                    {it.itemType === 'coursework' ? '作業' : '公告'}
                    {it.dueDate ? ` · 截止 ${it.dueDate}${it.dueTime ? ` ${it.dueTime}` : ''}` : ''}
                    {it.todoSynced
                      ? it.syncedTaskCount > 0
                        ? ` · 已自動加入課表（${it.syncedTaskCount}）`
                        : ' · 已檢查'
                      : ' · 待同步'}
                  </span>
                </div>
              </li>
            ))}
          </ul>
        </Group>
      )}

      {sheet}
    </>
  );
}
