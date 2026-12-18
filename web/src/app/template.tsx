'use client';

import type { ReactNode } from 'react';

/**
 * App Router remounts templates on every navigation, so the new page enters
 * with a brief fade/rise. There is no exit phase and nothing blocks the swap.
 */
export default function Template({ children }: { children: ReactNode }) {
  return <div className="route-stage">{children}</div>;
}
