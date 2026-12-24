'use client';

import { useEffect, useState } from 'react';
import type { DutyEntry, TodayDutiesResponse } from '@shared/contracts';
import { api } from './api';

export type Duty = DutyEntry;

/** Who is on duty on one school day. Empty until it is known, and when it cannot be read. */
export function useDuties(userId: string | null, dateKey: string | null): Duty[] {
  const [loaded, setLoaded] = useState<{ for: string; duties: Duty[] } | null>(null);
  const wanted = userId && dateKey ? `${userId} ${dateKey}` : null;

  useEffect(() => {
    if (!wanted) return;
    let cancelled = false;
    api<TodayDutiesResponse>(`/api/duties/today?date=${dateKey}`)
      .then((response) => {
        if (!cancelled) setLoaded({ for: wanted, duties: response.data });
      })
      .catch(() => null);
    return () => {
      cancelled = true;
    };
  }, [wanted, dateKey]);

  return loaded && loaded.for === wanted ? loaded.duties : [];
}
