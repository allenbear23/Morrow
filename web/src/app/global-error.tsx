'use client';

import { useEffect } from 'react';
import '../styles/foundation.css';
import '../styles/app.css';
import '../styles/scene.css';

function isChunkError(err: Error | undefined): boolean {
  const msg = `${err?.name || ''} ${err?.message || ''}`;
  return /ChunkLoadError|Loading chunk|Failed to fetch dynamically imported module/i.test(msg);
}

export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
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
    <html lang="zh-Hant-TW">
      <head>
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <title>{'Morrow'}</title>
      </head>
      <body
        className="tool"
        style={{
          margin: 0,
          minHeight: '100dvh',
          background: 'var(--ground, #ffffff)',
          color: 'var(--ink, #1b1a19)',
          fontFamily: 'var(--font-sans, system-ui, -apple-system, sans-serif)',
        }}
      >
        <main
          className="page"
          style={{
            minHeight: '100dvh',
            display: 'grid',
            placeItems: 'center',
            padding: '24px 16px',
          }}
        >
          <div
            className="ground is-narrow is-stack"
            style={{ width: '100%', maxWidth: '400px', display: 'grid', gap: '20px', textAlign: 'center' }}
          >
            <p className="is-centred-text" style={{ margin: 0, fontSize: '18px', fontWeight: 700 }}>
              {'Morrow 出了點問題，再試一次就好。'}
            </p>
            <button
              type="button"
              className="key is-main is-big"
              onClick={handleRetry}
              style={{
                minHeight: '52px',
                padding: '0 20px',
                border: 0,
                borderRadius: '16px',
                background: 'var(--main, #cf430b)',
                color: '#ffffff',
                fontSize: '17px',
                fontWeight: 700,
                cursor: 'pointer',
              }}
            >
              {'再試一次'}
            </button>
          </div>
        </main>
      </body>
    </html>
  );
}
