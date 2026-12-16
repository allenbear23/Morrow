import Link from 'next/link';
import type { ReactNode } from 'react';
import { Icon } from './Icon';

/** A reading page: back link, title, date line, then the text in one glass card. */
export function Article({ title, dates, children, next }: {
  title: string;
  dates?: string;
  children: ReactNode;
  next?: { href: string; label: string };
}) {
  return (
    <main className="article">
      <Link href="/me/" className="back-link"><Icon name="chevronLeft" />我的</Link>
      <header className="article-head">
        <h1>{title}</h1>
        {dates && <p>{dates}</p>}
      </header>
      <div className="article-body glass">{children}</div>
      {next && <p className="article-next"><Link href={next.href}>{next.label}</Link></p>}
    </main>
  );
}
