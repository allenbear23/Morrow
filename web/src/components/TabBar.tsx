'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { Icon, type AnyIconName } from './Icon';

const TABS: { href: string; label: string; icon: AnyIconName }[] = [
  { href: '/', label: '課表', icon: 'calendar' },
  { href: '/mo/', label: 'Mo 助理', icon: 'chat' },
  { href: '/me/', label: '我的', icon: 'user' },
];

export function isTabCurrent(pathname: string, href: string): boolean {
  if (href === '/') return pathname === '/' || pathname === '/timetable' || pathname === '/timetable/';
  return pathname === href || pathname === href.slice(0, -1);
}

export function TabBar() {
  const pathname = usePathname();
  return (
    <nav className="tabbar glass" aria-label="主要分頁">
      {TABS.map((tab) => {
        const current = isTabCurrent(pathname, tab.href);
        return (
          <Link key={tab.href} href={tab.href} className="tab" aria-current={current ? 'page' : undefined}>
            <Icon name={tab.icon} filled={current} />
            <span>{tab.label}</span>
          </Link>
        );
      })}
    </nav>
  );
}
