'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { Icon } from './Icon';
import type { IconName } from './iconPaths';

const TABS: { href: string; label: string; icon: IconName }[] = [
  { href: '/', label: '今天', icon: 'home' },
  { href: '/timetable/', label: '課表', icon: 'calendar' },
  { href: '/me/', label: '我的', icon: 'user' },
];

function isCurrent(pathname: string, href: string) {
  if (href === '/') return pathname === '/';
  return pathname === href || pathname === href.slice(0, -1);
}

export function TabBar() {
  const pathname = usePathname();
  return (
    <nav className="tabbar glass" aria-label="主要分頁">
      {TABS.map((tab) => {
        const current = isCurrent(pathname, tab.href);
        return (
          <Link key={tab.href} href={tab.href} className="tab" aria-current={current ? 'page' : undefined}>
            <Icon name={tab.icon} filled={current} />
            {tab.label}
          </Link>
        );
      })}
    </nav>
  );
}
