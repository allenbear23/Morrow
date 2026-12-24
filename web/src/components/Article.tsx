import Link from 'next/link';
import type { ReactNode } from 'react';
import { Icon } from './Icon';
import { Scene } from './Scene';

/** A reading page: the scene with a way back, then the text. */
export function Article({ title, dates, children, next }: {
  title: string;
  dates?: string;
  children: ReactNode;
  next?: { href: string; label: string };
}) {
  return (
    <main>
      <Scene
        title="Morrow"
        say={title}
        left={<Link href="/me/" className="key is-square is-sky" aria-label="回到我的"><Icon name="chevronLeft" /></Link>}
      />
      <div className="article-body">
        {dates && <p className="article-dates">{dates}</p>}
        {children}
        {next && <p className="article-next"><Link href={next.href}>{next.label}</Link></p>}
      </div>
    </main>
  );
}
