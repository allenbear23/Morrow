'use client';

export default function GlobalError({ reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <html lang="zh-Hant-TW">
      <body className="tool">
        <main className="page">
          <div className="ground is-narrow is-stack">
            <p className="is-centred-text">{'Morrow 出了點問題，再試一次就好。'}</p>
            <button type="button" className="key is-main is-big" onClick={reset}>
              {'再試一次'}
            </button>
          </div>
        </main>
      </body>
    </html>
  );
}
