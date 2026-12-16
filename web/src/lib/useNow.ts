'use client';

import { useEffect, useState } from 'react';

const TICK_MS = 60_000;

/** The current time on the phone, read after the page loads so the static page never shows the build day. */
export function useNow() {
  const [now, setNow] = useState<Date | null>(null);
  useEffect(() => {
    setNow(new Date());
    const id = window.setInterval(() => setNow(new Date()), TICK_MS);
    return () => window.clearInterval(id);
  }, []);
  return now;
}
