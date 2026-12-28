'use client';

import { useEffect, useState } from 'react';
import type { DutyEntry, NextDutyResponse, TodayDutiesResponse } from '@shared/contracts';
import { api, preload } from './api';

export type Duty = DutyEntry;

const EMPTY_DUTIES: Duty[] = [];

/** Who is on duty on one school day. Empty until it is known, and when it cannot be read. */
export function useDuties(userId: string | null, dateKey: string | null): Duty[] {
  const [loaded, setLoaded] = useState<{ for: string; duties: Duty[] } | null>(null);
  const wanted = userId && dateKey ? `${userId} ${dateKey}` : null;

  useEffect(() => {
    const path = `/api/duties/today?date=${dateKey}`;
    if (!wanted) {
      if (dateKey) preload(path);
      return;
    }
    const controller = new AbortController();
    api<TodayDutiesResponse>(path, { signal: controller.signal })
      .then((response) => {
        if (!controller.signal.aborted) setLoaded({ for: wanted, duties: response.data });
      })
      .catch(() => null);
    return () => {
      controller.abort();
    };
  }, [wanted, dateKey]);

  return loaded && loaded.for === wanted ? loaded.duties : EMPTY_DUTIES;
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
