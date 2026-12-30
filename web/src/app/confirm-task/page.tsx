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
import { Scene } from '../../components/Scene';
import { BlankSay, ListSkeleton } from '../../components/Skeleton';
import { reviewRowToAiTask, TaskReview, toReviewRows, type ReviewRow } from '../../components/TaskReview';
import { api, ApiError } from '../../lib/api';
import { clampWeek, nextBusinessDay, schoolDayOfKey, weekOf } from '../../lib/dates';
import { OTHER_PERIOD } from '../../lib/school';
import { useApp, type Slot } from '../../lib/store';
import { useNow } from '../../lib/useNow';

export default function ConfirmTaskPage() {
  const app = useApp();
  const now = useNow();
  const [taskId, setTaskId] = useState<string | null>(null);
  const [record, setRecord] = useState<PendingTaskRecord | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notFound, setNotFound] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<{ count: number; message: string } | null>(null);
  const [cancelled, setCancelled] = useState(false);
  const [authRequired, setAuthRequired] = useState(false);

  const fallbackSlot = useMemo<Slot>(() => {
    if (!now) return { week: 1, day: 1, period: OTHER_PERIOD };
    const nextKey = nextBusinessDay(now);
    return {
      week: clampWeek(weekOf(nextKey)),
      day: schoolDayOfKey(nextKey) ?? 1,
      period: OTHER_PERIOD,
    };
  }, [now]);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const id = params.get('id') || params.get('taskId') || '';
    setTaskId(id);
  }, []);

  useEffect(() => {
    if (taskId === null) return;
    if (!taskId) {
      setLoading(false);
      setNotFound(true);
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
      setNotFound(false);
      return;
    }

    let cancelled = false;
    setAuthRequired(false);
    setLoading(true);
    setError('');
    setNotFound(false);
    api<GetPendingTaskResponse>(`/api/pending-task/${encodeURIComponent(taskId)}`)
      .then((res) => {
        if (!cancelled) setRecord(res.data);
      })
      .catch((e: Error) => {
        if (cancelled) return;
        const status = (e as ApiError).status;
        if (status === 401) {
          setRecord(null);
          setAuthRequired(true);
          return;
        }
        if (status === 404) {
          setNotFound(true);
        }
        setError(e.message || '找不到這筆待確認的任務，可能已經過期或處理過了。');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [taskId, app.sessionReady, app.user, attempt]);

  const initialRows = useMemo(() => {
    if (!record) return [];
    return toReviewRows(record.tasks, fallbackSlot, app.items);
  }, [record, fallbackSlot, app.items]);

  const confirmTasks = async (chosen: ReviewRow[]) => {
    if (!record || chosen.length === 0 || !app.online) return;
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
    if (!record || !app.online) return;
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

  const offline = !app.online;
  const canRetryLoad = Boolean(error && !record && !notFound);
  const retryLoad = () => setAttempt((n) => n + 1);

  const say = offline
    ? '沒有網路'
    : loading
      ? <BlankSay />
      : authRequired
        ? '你是誰？'
        : done
          ? `加好 ${done.count} 件了`
          : cancelled
            ? '好，不加了'
            : record && initialRows.length > 0
              ? '這樣對嗎？'
              : canRetryLoad
                ? '讀不到這一則'
                : '找不到這一則';

  return (
    <main className="page">
      <Scene
        title="核對"
        say={say}
        below={
          offline ? (
            <button type="button" className="key is-small is-sky" onClick={retryLoad}>
              <Icon name="refresh" />
              {'再試一次'}
            </button>
          ) : undefined
        }
      />
      <div className={offline ? 'ground is-narrow is-stack is-stale' : 'ground is-narrow is-stack'}>
        {loading ? (
          <ListSkeleton rows={4} />
        ) : authRequired ? (
          <button type="button" className="key is-line is-big" onClick={app.login} disabled={offline}>
            {'用 LINE 登入'}
          </button>
        ) : record && initialRows.length > 0 && !done && !cancelled ? (
          <>
            {record.rawText && <div className="answer"><p>{record.rawText}</p></div>}
            <TaskReview
              initialRows={initialRows}
              fallbackSlot={fallbackSlot}
              backLabel="不加了"
              onBack={() => void cancelTask()}
              backDisabled={offline}
              onSubmit={confirmTasks}
              busy={busy}
              disabled={offline}
              error={error}
            />
          </>
        ) : (
          <div className="key-list">
            {error && !record && <InlineError message={error} onRetry={canRetryLoad ? retryLoad : undefined} />}
            <Link href="/" className="key is-main is-big">
              {'看課表'}
            </Link>
            {!done && (
              <Link href="/mo/" className="key is-big">
                {'找 Mo'}
              </Link>
            )}
          </div>
        )}
      </div>
    </main>
  );
}
