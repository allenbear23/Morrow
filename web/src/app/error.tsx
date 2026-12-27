'use client';

import Link from 'next/link';
import { useEffect } from 'react';
import { Scene } from '../components/Scene';

function isChunkError(err: Error | undefined): boolean {
  const msg = `${err?.name || ''} ${err?.message || ''}`;
  return /ChunkLoadError|Loading chunk|Failed to fetch dynamically imported module/i.test(msg);
}

export default function RouteError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => {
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
  }, [error]);

  const handleRetry = () => {
    if (isChunkError(error)) {
      window.location.reload();
      return;
    }
    reset();
  };

  return (
    <main className="page">
      <Scene title="Morrow" say="這個畫面出了點問題" />
      <div className="ground is-narrow is-stack">
        <div className="key-list">
          <button type="button" className="key is-main is-big" onClick={handleRetry}>
            {'再試一次'}
          </button>
          <Link href="/" className="key is-big">
            {'回課表'}
          </Link>
        </div>
      </div>
    </main>
  );
}
