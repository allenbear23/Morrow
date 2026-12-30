'use client';

import { useEffect, useState } from 'react';

const TICK_MS = 60_000;

/** The current time on the phone, read after the page loads so the static page never shows the build day. */
export function useNow() {
  const [now, setNow] = useState<Date | null>(null);
  useEffect(() => {
    let timerId: number | null = null;
    const scheduleNext = () => {
      const current = new Date();
      setNow(current);
      // Align ticks to the top of each minute (:00) so bell countdowns never lag up to 59s.
      const msUntilNextMinute = TICK_MS - (current.getSeconds() * 1000 + current.getMilliseconds());
      timerId = window.setTimeout(scheduleNext, Math.max(50, msUntilNextMinute));
    };
    const resync = () => {
      if (timerId !== null) {
        window.clearTimeout(timerId);
        timerId = null;
      }
      scheduleNext();
    };
    scheduleNext();
    const onVisible = () => {
      if (document.visibilityState === 'visible') resync();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      if (timerId !== null) window.clearTimeout(timerId);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, []);
  return now;
}
