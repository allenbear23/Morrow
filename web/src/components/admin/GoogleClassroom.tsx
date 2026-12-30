'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { api } from '../../lib/api';
import { categoryOf, cleanText } from '../../lib/items';
import { Note, useConfirm } from '../Confirm';
import { InlineError } from '../Controls';
import { Facts, Group, SetRow, Switch } from '../Group';
import { Icon } from '../Icon';
import { Tag } from '../Mark';
import { RichText } from '../RichText';
import { Sheet } from '../Sheet';
import { ListSkeleton } from '../Skeleton';

interface ClassroomCourse {
  courseId: string;
  name: string;
  section: string;
  descriptionHeading: string;
  alternateLink: string;
  enabled: boolean;
}

interface SyncedTaskRecord {
  slotKey: string;
  date: string;
  week: number;
  dayOfWeek: number;
  dayName: string;
  period: number;
  periodName: string;
  subject: string;
  category: string;
  text: string;
  addedAt: string;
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
  publishedAt: string;
  updatedAt: string;
  todoSynced: boolean;
  syncedTaskCount: number;
  syncedTasks?: SyncedTaskRecord[];
}

interface AddedRecord {
  id: string;
  slotKey: string;
  date: string;
  week: number;
  dayOfWeek: number;
  dayName: string;
  period: number;
  periodName: string;
  subject: string;
  category: string;
  text: string;
  addedAt: string;
  status: 'active' | 'done' | 'removed';
  itemKey: string;
  courseName: string;
  itemType: 'coursework' | 'announcement';
  sourceTitle: string;
  detail: string;
  dueDate: string | null;
  dueTime: string | null;
  alternateLink: string;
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
  addedRecords?: AddedRecord[];
}

type ItemFilter = 'all' | 'added' | 'announcement' | 'coursework';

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

function formatIsoTime(iso?: string): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return formatTime(d.getTime());
}

function statusLabel(status: AddedRecord['status']): string {
  if (status === 'done') return '已完成';
  if (status === 'removed') return '已從課表移除';
  return '在課表上';
}

function slotSummary(rec: { week: number; dayName: string; periodName: string; subject: string }): string {
  const base = `第 ${rec.week} 週 ${rec.dayName} ${rec.periodName}`;
  return rec.subject ? `${base}・${rec.subject}` : base;
}

function firstLineSnippet(text: string, fallback = ''): string {
  const line = (text || '').split('\n').find((l) => l.trim().length > 0) ?? fallback;
  return line.trim();
}

const GC_ERROR_MESSAGES: Record<string, string> = {
  oauth_denied: '已取消 Google 授權。',
  invalid_state: '授權驗證逾時或無效，請重新點選連結。',
  session_mismatch: '管理員登入狀態已變更，請重新登入後再試。',
  token_exchange_failed: 'Google 權杖交換失敗，請檢查 OAuth 設定後重試。',
  oauth_not_configured: '伺服器尚未設定 Google OAuth 金鑰。',
  sync_failed: '已連結 Google Classroom，但首次同步失敗，請按「立即同步」重試。',
};

function explainGcError(code: string): string {
  return GC_ERROR_MESSAGES[code] ?? '連結失敗，請再試一次。';
}

export function GoogleClassroomTab() {
  const [data, setData] = useState<ClassroomStatusData | null>(null);
  const [error, setError] = useState('');
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [autoSyncBusy, setAutoSyncBusy] = useState(false);
  const [busyCourseId, setBusyCourseId] = useState<string | null>(null);
  const [filter, setFilter] = useState<ItemFilter>('all');
  const [showAllCourses, setShowAllCourses] = useState(false);
  const [selectedRecord, setSelectedRecord] = useState<AddedRecord | null>(null);
  const [selectedItem, setSelectedItem] = useState<ClassroomItem | null>(null);
  const { confirm, sheet } = useConfirm();

  const load = useCallback(() => {
    setError('');
    api<{ success: true; data: ClassroomStatusData }>('/api/admin/google-classroom/status')
      .then((r) => setData(r.data))
      .catch((e: Error) => setError(e.message));
  }, []);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const gcError = params.get('gc_error');
    if (params.get('gc_connected') === '1') {
      setNote({ ok: true, text: '已成功連結 Google Classroom 並完成首次同步！' });
      params.delete('gc_connected');
      const qs = params.toString();
      window.history.replaceState(null, '', qs ? `${window.location.pathname}?${qs}` : window.location.pathname);
    } else if (gcError) {
      setNote({ ok: false, text: explainGcError(gcError) });
      params.delete('gc_error');
      const qs = params.toString();
      window.history.replaceState(null, '', qs ? `${window.location.pathname}?${qs}` : window.location.pathname);
    }
    load();
  }, [load]);

  const filteredItems = useMemo(() => {
    const items = data?.recentItems ?? [];
    if (filter === 'added') return items.filter((it) => it.syncedTaskCount > 0);
    if (filter === 'announcement') return items.filter((it) => it.itemType === 'announcement');
    if (filter === 'coursework') return items.filter((it) => it.itemType === 'coursework');
    return items;
  }, [data?.recentItems, filter]);

  const connect = async () => {
    if (busy) return;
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
    if (busy) return;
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
    if (syncing) return;
    setSyncing(true);
    setNote(null);
    try {
      const r = await api<{
        success: true;
        data: { coursesSynced: number; itemsFetched: number; tasksAdded: number; skipped?: boolean };
      }>('/api/admin/google-classroom/sync', { method: 'POST' });
      const d = r.data;
      if (d.skipped) {
        setNote({
          ok: false,
          text: '已有同步作業進行中，請稍後再試。',
        });
      } else {
        setNote({
          ok: true,
          text: `已同步 ${d.coursesSynced} 門課程、更新 ${d.itemsFetched} 筆作業／公告，新加入 ${d.tasksAdded} 筆課表事項。`,
        });
      }
      load();
    } catch (e) {
      setNote({ ok: false, text: `同步失敗：${(e as Error).message}` });
    } finally {
      setSyncing(false);
    }
  };

  const toggleAutoSync = async (next: boolean) => {
    if (autoSyncBusy) return;
    setAutoSyncBusy(true);
    setNote(null);
    try {
      await api('/api/admin/google-classroom/settings', {
        method: 'PATCH',
        body: { autoSyncEnabled: next },
      });
      setData((prev) => (prev ? { ...prev, autoSyncEnabled: next } : prev));
    } catch (e) {
      setNote({ ok: false, text: `設定未儲存：${(e as Error).message}` });
    } finally {
      setAutoSyncBusy(false);
    }
  };

  const toggleCourse = async (course: ClassroomCourse, enabled: boolean) => {
    if (busyCourseId !== null) return;
    setBusyCourseId(course.courseId);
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
    } finally {
      setBusyCourseId(null);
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

  const addedRecords = data.addedRecords ?? [];
  const visibleCourses = showAllCourses ? data.courses : data.courses.slice(0, 6);

  return (
    <>
      <Group title="Classroom 同步">
        <div className="edit">
          <Note note={note} />
          <Facts
            rows={[
              ['OAuth 金鑰', data.configured ? '已設定' : '尚未設定（需設定 GOOGLE_OAUTH_CLIENT_ID / SECRET）'],
              ['連結狀態', data.connected ? `已連結（${data.email || 'Google 帳號'}）` : '未連結'],
              data.connected && ['最後同步', formatTime(data.lastSyncedAt)],
              data.connected && ['保留資料', `${data.courseCount} 門課程・${data.itemCount} 筆作業／公告`],
              data.connected && ['已加入課表', `${addedRecords.length} 筆紀錄`],
              data.lastError && ['最近錯誤', data.lastError],
            ]}
          />

          {!data.configured && (
            <div className="answer">
              <strong>{'Google Cloud OAuth 重新導向 URI'}</strong>
              <p style={{ marginBottom: 10 }}>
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

          {data.connected ? (
            <>
              <button type="button" className="key is-main is-big" disabled={syncing} onClick={() => void syncNow()}>
                {syncing ? '同步中…' : '立即同步'}
              </button>
              <div className="key-pair">
                <button type="button" className="key" disabled={busy} onClick={() => void connect()}>
                  {'重新授權'}
                </button>
                <button type="button" className="key cat-exam" disabled={busy} onClick={() => void disconnect()}>
                  {'中斷連結'}
                </button>
              </div>
              <SetRow name="自動同步">
                <Switch on={data.autoSyncEnabled} disabled={autoSyncBusy} onChange={(on) => void toggleAutoSync(on)} />
              </SetRow>
            </>
          ) : (
            <button
              type="button"
              className="key is-main is-big"
              disabled={busy || !data.configured}
              onClick={() => void connect()}
            >
              {busy ? '前往授權…' : '連結 Classroom'}
            </button>
          )}
        </div>
      </Group>

      {data.connected && (
        <Group title={`已加入課表紀錄（${addedRecords.length}）`}>
          {addedRecords.length === 0 ? (
            <p className="hint">{'目前尚無自動加入課表的紀錄，點上方「立即同步」即可掃描最新作業與公告。'}</p>
          ) : (
            <ul className="list">
              {addedRecords.map((rec) => {
                const cat = categoryOf({ text: rec.text, category: rec.category });
                return (
                  <li key={rec.id} className={rec.status === 'done' ? 'is-done' : undefined}>
                    <button
                      type="button"
                      className="list-main is-two"
                      onClick={() => setSelectedRecord(rec)}
                    >
                      <span>{cleanText(rec.text) || rec.text}</span>
                      <span className="detail-sub">
                        {slotSummary(rec)}
                        {rec.courseName ? ` · ${rec.courseName}` : ''}
                        {rec.status === 'removed' ? ' · 已移除' : ''}
                      </span>
                    </button>
                    <Tag category={cat} />
                    <Icon name="chevronRight" />
                  </li>
                );
              })}
            </ul>
          )}
        </Group>
      )}

      {data.connected && data.recentItems.length > 0 && (
        <Group title={`課堂公告與作業（${filteredItems.length}）`}>
          <p className="hint" style={{ marginBottom: 10 }}>
            {'僅保留今天起尚未截止的作業、近 30 天內更新的無截止日作業與近 14 天內的公告；已加入課表的紀錄不受影響。'}
          </p>
          <div className="segmented" role="tablist" aria-label="篩選課堂內容" style={{ marginBottom: 12 }}>
            {(
              [
                ['all', `全部 ${data.recentItems.length}`],
                ['added', `已加 ${data.recentItems.filter((i) => i.syncedTaskCount > 0).length}`],
                ['announcement', `公告 ${data.recentItems.filter((i) => i.itemType === 'announcement').length}`],
                ['coursework', `作業 ${data.recentItems.filter((i) => i.itemType === 'coursework').length}`],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                role="tab"
                aria-selected={filter === key}
                onClick={() => setFilter(key)}
              >
                {label}
              </button>
            ))}
          </div>

          <ul className="list">
            {filteredItems.length === 0 ? (
              <li className="board-empty">{'這個分類目前沒有項目'}</li>
            ) : (
              filteredItems.map((it) => {
                const preview = firstLineSnippet(it.description);
                const statusText = it.todoSynced
                  ? it.syncedTaskCount > 0
                    ? `已加課表（${it.syncedTaskCount}）`
                    : '已檢查'
                  : '待同步';
                return (
                  <li key={it.itemKey}>
                    <button
                      type="button"
                      className="list-main is-two"
                      onClick={() => setSelectedItem(it)}
                    >
                      <span>{`[${it.courseName}] ${it.title}`}</span>
                      <span className="detail-sub">
                        {it.itemType === 'coursework' ? '作業' : '公告'}
                        {it.dueDate ? ` · 截止 ${it.dueDate}${it.dueTime ? ` ${it.dueTime}` : ''}` : ''}
                        {` · ${statusText}`}
                        {preview && preview !== it.title ? ` · ${preview}` : ''}
                      </span>
                    </button>
                    {it.syncedTaskCount > 0 && <span className="tag cat-bring">{'已加入'}</span>}
                    <Icon name="chevronRight" />
                  </li>
                );
              })
            )}
          </ul>
        </Group>
      )}

      {data.connected && data.courses.length > 0 && (
        <Group
          title={`同步課程（${data.courses.filter((c) => c.enabled).length}/${data.courses.length}）`}
          tool={
            data.courses.length > 6 ? (
              <button
                type="button"
                className="key is-small"
                onClick={() => setShowAllCourses((v) => !v)}
              >
                {showAllCourses ? '收合' : `全部 (${data.courses.length})`}
              </button>
            ) : null
          }
        >
          <div className="list gc-courses">
            {visibleCourses.map((course) => (
              <SetRow
                key={course.courseId}
                name={course.section ? `${course.name}（${course.section}）` : course.name}
              >
                <Switch
                  on={course.enabled}
                  disabled={busyCourseId === course.courseId}
                  onChange={(on) => void toggleCourse(course, on)}
                />
              </SetRow>
            ))}
          </div>
        </Group>
      )}

      {selectedRecord && (
        <Sheet
          title="加入課表紀錄"
          onClose={() => setSelectedRecord(null)}
          actions={
            selectedRecord.alternateLink ? (
              <a
                className="key is-main"
                href={selectedRecord.alternateLink}
                target="_blank"
                rel="noopener noreferrer"
                style={{ flex: 1 }}
              >
                {'在 Google Classroom 開啟'}
              </a>
            ) : undefined
          }
        >
          <div className="detail-head">
            <strong>{cleanText(selectedRecord.text) || selectedRecord.text}</strong>
            <Tag category={categoryOf({ text: selectedRecord.text, category: selectedRecord.category })} />
          </div>

          <Facts
            rows={[
              ['加入位置', slotSummary(selectedRecord)],
              selectedRecord.date && ['對應日期', selectedRecord.date],
              ['課表狀態', statusLabel(selectedRecord.status)],
              selectedRecord.addedAt && ['加入時間', formatIsoTime(selectedRecord.addedAt)],
              ['來源課程', selectedRecord.courseName],
              ['來源類型', selectedRecord.itemType === 'announcement' ? '課堂公告' : '課堂作業'],
              selectedRecord.dueDate && [
                '截止時間',
                `${selectedRecord.dueDate}${selectedRecord.dueTime ? ` ${selectedRecord.dueTime}` : ''}`,
              ],
            ]}
          />

          <div className="answer">
            <strong>{selectedRecord.itemType === 'announcement' ? '完整公告內文' : '完整作業內容'}</strong>
            <p>
              <RichText text={selectedRecord.detail || selectedRecord.sourceTitle} />
            </p>
          </div>
        </Sheet>
      )}

      {selectedItem && (
        <Sheet
          title={selectedItem.itemType === 'announcement' ? '課堂公告內容' : '課堂作業內容'}
          onClose={() => setSelectedItem(null)}
          actions={
            selectedItem.alternateLink ? (
              <a
                className="key is-main"
                href={selectedItem.alternateLink}
                target="_blank"
                rel="noopener noreferrer"
                style={{ flex: 1 }}
              >
                {'在 Google Classroom 開啟'}
              </a>
            ) : undefined
          }
        >
          <div className="detail-head">
            <strong>{selectedItem.title}</strong>
            <span className={`tag${selectedItem.syncedTaskCount > 0 ? ' cat-bring' : ''}`}>
              {selectedItem.itemType === 'announcement' ? '公告' : '作業'}
            </span>
          </div>

          <Facts
            rows={[
              ['課程', selectedItem.courseName],
              selectedItem.dueDate && [
                '截止時間',
                `${selectedItem.dueDate}${selectedItem.dueTime ? ` ${selectedItem.dueTime}` : ''}`,
              ],
              selectedItem.publishedAt && ['發布時間', formatIsoTime(selectedItem.publishedAt)],
              selectedItem.updatedAt &&
                selectedItem.updatedAt !== selectedItem.publishedAt && [
                  '更新時間',
                  formatIsoTime(selectedItem.updatedAt),
                ],
              [
                '課表同步',
                selectedItem.todoSynced
                  ? selectedItem.syncedTaskCount > 0
                    ? `已加入 ${selectedItem.syncedTaskCount} 筆課表事項`
                    : '已檢查（無需加入）'
                  : '待同步',
              ],
            ]}
          />

          <div className="answer">
            <strong>{selectedItem.itemType === 'announcement' ? '完整公告內文' : '作業說明內文'}</strong>
            <p>
              <RichText text={selectedItem.description || selectedItem.title} />
            </p>
          </div>

          {selectedItem.syncedTasks && selectedItem.syncedTasks.length > 0 && (
            <div className="answer">
              <strong>{`已加入課表的事項（${selectedItem.syncedTasks.length}）`}</strong>
              <ul className="list" style={{ marginTop: 6 }}>
                {selectedItem.syncedTasks.map((t, idx) => (
                  <li key={`${t.slotKey}-${idx}`}>
                    <div className="list-main is-two">
                      <span>{cleanText(t.text) || t.text}</span>
                      <span className="detail-sub">{slotSummary(t)}</span>
                    </div>
                    <Tag category={categoryOf({ text: t.text, category: t.category })} />
                  </li>
                ))}
              </ul>
            </div>
          )}
        </Sheet>
      )}

      {sheet}
    </>
  );
}
