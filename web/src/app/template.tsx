'use client';

import { useEffect, useRef } from 'react';
import type { ReactNode } from 'react';

/**
 * App Router remounts templates on every navigation. A module-level flag skips
 * the entrance on the first client render (including a hard reload) and lets
 * every later route switch play a short cross-fade/rise. There is no exit
 * phase and nothing blocks the swap.
 */
let hasNavigated = false;

export default function Template({ children }: { children: ReactNode }) {
  const entering = useRef(typeof window !== 'undefined' && hasNavigated);

  useEffect(() => {
    hasNavigated = true;
  }, []);

  return (
    <div className={entering.current ? 'route-transition route-enter' : 'route-transition'}>
      <div className="route-stage">{children}</div>
    </div>
  );
}
