'use client';

import type {
  ConfirmPendingTaskResponse,
  GetPendingTaskResponse,
  PendingTaskRecord,
} from '@shared/contracts';
import Link from 'next/link';
import { useEffect, useMemo, useState } from 'react';
import { InlineError } from '../../components/Controls';
import { Icon } from '../../components/Icon';
import { MoFace } from '../../components/MoFace';
import { PageHead } from '../../components/PageHead';
import { ListSkeleton } from '../../components/Skeleton';
import { reviewRowToAiTask, TaskReview, toReviewRows, type ReviewRow } from '../../components/TaskReview';
import { api, ApiError } from '../../lib/api';
import { homeWeek, nextSchoolDay, schoolDayOf } from '../../lib/dates';
import { OTHER_PERIOD } from '../../lib/school';
import { useApp, type Slot } from '../../lib/store';

export default function ConfirmTaskPage() {
  const app = useApp();
  const [taskId, setTaskId] = useState<string | null>(null);
  const [record, setRecord] = useState<PendingTaskRecord | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<{ count: number; message: string } | null>(null);
  const [cancelled, setCancelled] = useState(false);
  const [authRequired, setAuthRequired] = useState(false);

  const fallbackSlot = useMemo<Slot>(() => {
    const now = new Date();
    const next = nextSchoolDay(now);
    return {
      week: homeWeek(now),
      day: schoolDayOf(next) ?? 1,
      period: OTHER_PERIOD,
    };
  }, []);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const id = params.get('id') || params.get('taskId') || '';
    setTaskId(id);
  }, []);

  useEffect(() => {
    if (taskId === null) return;
    if (!taskId) {
      setLoading(false);
      return;
    }
    if (!app.sessionReady) {
      setLoading(true);
      return;
    }
    if (!app.user) {
      setLoading(false);
      setRecord(null);
      setAuthRequired(true);
      setError('');
      return;
    }

    let cancelled = false;
    setAuthRequired(false);
    setLoading(true);
    setError('');
    api<GetPendingTaskResponse>(`/api/pending-task/${encodeURIComponent(taskId)}`)
      .then((res) => {
        if (!cancelled) setRecord(res.data);
      })
      .catch((e: Error) => {
        if (cancelled) return;
        if ((e as ApiError).status === 401) {
          setRecord(null);
          setAuthRequired(true);
          return;
        }
        setError(e.message || '找不到這筆待確認的任務，可能已經過期或處理過了。');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [taskId, app.sessionReady, app.user]);

  const initialRows = useMemo(() => {
    if (!record) return [];
    return toReviewRows(record.tasks, fallbackSlot, app.items);
  }, [record, fallbackSlot, app.items]);

  const confirmTasks = async (chosen: ReviewRow[]) => {
    if (!record || chosen.length === 0) return;
    setBusy(true);
    setError('');
    try {
      const res = await api<ConfirmPendingTaskResponse>('/api/confirm-pending-task', {
        method: 'POST',
        body: {
          taskId: record.id,
          selectedTasks: chosen.map(reviewRowToAiTask),
        },
      });
      await app.reloadItems();
      setDone({ count: res.count, message: res.message });
    } catch (e) {
      setError((e as Error).message || '確認加入失敗，請再試一次。');
    } finally {
      setBusy(false);
    }
  };

  const cancelTask = async () => {
    if (!record) return;
    setBusy(true);
    setError('');
    try {
      await api('/api/cancel-pending-task', {
        method: 'POST',
        body: { taskId: record.id },
      });
      setCancelled(true);
    } catch (e) {
      setError((e as Error).message || '取消失敗，請再試一次。');
    } finally {
      setBusy(false);
    }
  };

  return (
    <main>
      <PageHead title="核對任務" sub="確認從 LINE 卡片傳過來的事項內容與節次" />
      <div className="page-body">
        {loading ? (
          <ListSkeleton rows={4} />
        ) : authRequired ? (
          <div className="mo-workspace glass">
            <p className="mo-intro">
              <MoFace size={44} />
              <span>{'登入後才能查看與確認這筆待處理事項。'}</span>
            </p>
            <div className="button-row">
              <button type="button" className="button primary" onClick={app.login}>
                {'用 LINE 登入'}
              </button>
              <Link href="/" className="button">
                {'回到課表'}
              </Link>
            </div>
          </div>
        ) : !taskId ? (
          <div className="mo-workspace glass">
            <p className="mo-intro">
              <MoFace size={44} />
              <span>{'沒有找到待確認的任務編號。你可以直接使用 Mo 助理整理新公告。'}</span>
            </p>
            <div className="button-row">
              <Link href="/mo/" className="button primary">
                {'前往 Mo 助理'}
              </Link>
              <Link href="/" className="button">
                {'回到課表'}
              </Link>
            </div>
          </div>
        ) : done ? (
          <div className="mo-workspace glass">
            <div className="done-note">
              <Icon name="checkCircle" filled />
              <p>{done.message || `已加入 ${done.count} 件事項到課表。`}</p>
            </div>
            <div className="button-row">
              <Link href="/" className="button primary">
                {'查看課表'}
              </Link>
            </div>
          </div>
        ) : cancelled ? (
          <div className="mo-workspace glass">
            <p className="sheet-sub">{'已取消這次的待確認任務，沒有更動課表。'}</p>
            <div className="button-row">
              <Link href="/" className="button primary">
                {'回到課表'}
              </Link>
              <Link href="/mo/" className="button">
                {'開啟 Mo 助理'}
              </Link>
            </div>
          </div>
        ) : error && !record ? (
          <div className="mo-workspace glass">
            <InlineError message={error} />
            <div className="button-row">
              <Link href="/mo/" className="button primary">
                {'前往 Mo 助理'}
              </Link>
              <Link href="/" className="button">
                {'回到課表'}
              </Link>
            </div>
          </div>
        ) : record ? (
          <div className="mo-workspace glass">
            {record.rawText && (
              <div className="mo-answer-card">
                <span className="field-label">{'原始訊息內容'}</span>
                <p>{record.rawText}</p>
              </div>
            )}
            <TaskReview
              initialRows={initialRows}
              fallbackSlot={fallbackSlot}
              summaryText={`Mo 整理出 ${initialRows.length} 件，確認無誤後即可寫入班級課表。`}
              submitPrefix="確認加入"
              backLabel="取消這次登記"
              onBack={() => void cancelTask()}
              onSubmit={confirmTasks}
              busy={busy}
              error={error}
            />
          </div>
        ) : null}
      </div>
    </main>
  );
}
