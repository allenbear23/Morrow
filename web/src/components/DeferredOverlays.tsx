'use client';

import dynamic from 'next/dynamic';
import { Component, type ReactNode } from 'react';

// Mounted immediately after hydration so the overlay chunks start loading right
// away, without sitting in the initial JS bundle. Both components read their
// state from the store, so an open sheet or pending undo still renders as soon
// as the chunk arrives.
const Sheets = dynamic(() => import('./Overlays').then((m) => m.Sheets), { ssr: false });
const UndoBar = dynamic(() => import('./Overlays').then((m) => m.UndoBar), { ssr: false });

function isChunkError(error: unknown): boolean {
  const err = error as Error | undefined;
  const msg = `${err?.name || ''} ${err?.message || ''}`;
  return /ChunkLoadError|Loading chunk|Failed to fetch dynamically imported module/i.test(msg);
}

/**
 * Overlay UI is optional chrome: if its chunk fails after a deploy, hide it
 * instead of crashing the whole app shell. A chunk error triggers one reload
 * (rate-limited like the route error boundary) so the overlay can recover.
 */
class OverlayErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error: unknown) {
    if (!isChunkError(error)) return;
    try {
      const key = 'morrow.chunk.reload';
      const last = Number(window.sessionStorage.getItem(key) || '0');
      if (Date.now() - last > 15_000) {
        window.sessionStorage.setItem(key, String(Date.now()));
        window.location.reload();
      }
    } catch {
      // ignore storage errors
    }
  }

  render() {
    return this.state.failed ? null : this.props.children;
  }
}

/** The overlay UI (undo bar and sheets), split into a chunk loaded after hydration. */
export function DeferredOverlays() {
  return (
    <OverlayErrorBoundary>
      <UndoBar />
      <Sheets />
    </OverlayErrorBoundary>
  );
}
