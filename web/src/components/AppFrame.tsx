'use client';

import { usePathname } from 'next/navigation';
import type { ReactNode } from 'react';
import { Sidebar } from './Sidebar';
import { TabBar } from './TabBar';

export function isFullscreenStagePath(pathname: string): boolean {
  return pathname === '/music/play' || pathname === '/music/play/';
}

/**
 * Adaptive application shell.
 * Full-bleed big-screen routes (such as `/music/play/`) hide the standard
 * navigation sidebar and mobile tab bar so the stage can own the entire viewport.
 */
export function AppFrame({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const isStage = isFullscreenStagePath(pathname);

  if (isStage) {
    return (
      <div className="app-shell app-shell--stage">
        <div className="app-main">{children}</div>
      </div>
    );
  }

  return (
    <>
      <div className="app-shell">
        <Sidebar />
        <div className="app-main">{children}</div>
      </div>
      <TabBar />
    </>
  );
}
