'use client';

import Link from 'next/link';
import { Scene } from '../components/Scene';

export default function RouteError({ reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <main className="page">
      <Scene title="Morrow" say="這個畫面出了點問題" />
      <div className="ground is-narrow is-stack">
        <div className="key-list">
          <button type="button" className="key is-main is-big" onClick={reset}>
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
