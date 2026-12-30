'use client';

import { useEffect, useState } from 'react';
import type { DutyEntry, NextDutyResponse, TodayDutiesResponse } from '@shared/contracts';
import { api, preload } from './api';

export type Duty = DutyEntry;

const EMPTY_DUTIES: Duty[] = [];

export type DutiesState = {
  duties: Duty[];
  loading: boolean;
  error: boolean;
};

/** Who is on duty on one school day, with loading/error status and online/visibility recovery (F26, F30). */
export function useDutiesState(
  userId: string | null,
  dateKey: string | null,
  reloadToken = 0
): DutiesState {
  const [loaded, setLoaded] = useState<{ for: string; duties: Duty[]; failed: boolean } | null>(null);
  const [retryTick, setRetryTick] = useState(0);
  const wanted = userId && dateKey ? `${userId} ${dateKey}` : null;

  useEffect(() => {
    if (!wanted) return;
    const triggerRefresh = () => setRetryTick((n) => n + 1);
    const onVisible = () => {
      if (document.visibilityState === 'visible') triggerRefresh();
    };
    window.addEventListener('online', triggerRefresh);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.removeEventListener('online', triggerRefresh);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [wanted]);

  useEffect(() => {
    const path = `/api/duties/today?date=${dateKey}`;
    if (!wanted) {
      if (dateKey) preload(path);
      return;
    }
    const controller = new AbortController();
    api<TodayDutiesResponse>(path, { signal: controller.signal })
      .then((response) => {
        if (!controller.signal.aborted) {
          setLoaded({ for: wanted, duties: response.data, failed: false });
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setLoaded((prev) =>
            prev && prev.for === wanted && !prev.failed
              ? prev
              : { for: wanted, duties: EMPTY_DUTIES, failed: true }
          );
        }
      });
    return () => {
      controller.abort();
    };
  }, [wanted, dateKey, reloadToken, retryTick]);

  const matched = loaded && loaded.for === wanted ? loaded : null;
  return {
    duties: matched ? matched.duties : EMPTY_DUTIES,
    loading: Boolean(wanted) && !matched,
    error: Boolean(matched?.failed),
  };
}

/** Who is on duty on one school day. Empty until it is known, and when it cannot be read. */
export function useDuties(userId: string | null, dateKey: string | null, reloadToken = 0): Duty[] {
  return useDutiesState(userId, dateKey, reloadToken).duties;
}

/** The day this member is on duty next. Undefined until it is known, and null when there is none to tell. */
export function useNextDuty(userId: string | null, seat: number | null): string | null | undefined {
  const [loaded, setLoaded] = useState<{ for: string; dateKey: string | null } | null>(null);
  const wanted = userId && seat ? `${userId} ${seat}` : null;

  useEffect(() => {
    if (!wanted) return;
    const controller = new AbortController();
    api<NextDutyResponse>('/api/duties/next', { signal: controller.signal })
      .then((response) => {
        if (!controller.signal.aborted) setLoaded({ for: wanted, dateKey: response.dateKey });
      })
      .catch(() => {
        if (!controller.signal.aborted) setLoaded({ for: wanted, dateKey: null });
      });
    return () => {
      controller.abort();
    };
  }, [wanted]);

  if (!wanted) return null;
  return loaded?.for === wanted ? loaded.dateKey : undefined;
}
