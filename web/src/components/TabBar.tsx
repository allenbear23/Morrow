'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { Icon, type AnyIconName } from './Icon';

const TABS: { href: string; label: string; icon: AnyIconName }[] = [
  { href: '/', label: '課表', icon: 'calendar' },
  { href: '/mo/', label: 'Mo 助理', icon: 'chat' },
  { href: '/slides/', label: '簡報', icon: 'slides' },
  { href: '/music/', label: '點歌', icon: 'music' },
  { href: '/me/', label: '我的', icon: 'user' },
];

const POP_MS = 260;

export function isTabCurrent(pathname: string, href: string): boolean {
  if (href === '/') return pathname === '/' || pathname === '/timetable' || pathname === '/timetable/';
  const base = href.endsWith('/') ? href.slice(0, -1) : href;
  return pathname === base || pathname.startsWith(`${base}/`);
}

export function TabBar() {
  const pathname = usePathname();
  const [pressed, setPressed] = useState<string | null>(null);
  const [popping, setPopping] = useState<string | null>(null);
  const lastPath = useRef(pathname);
  const popTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (lastPath.current === pathname) return;
    lastPath.current = pathname;
    setPressed(null);
    setPopping(null);

    const current = TABS.find((tab) => isTabCurrent(pathname, tab.href));
    if (!current) return;
    setPopping(current.href);

    if (popTimer.current !== null) clearTimeout(popTimer.current);
    popTimer.current = setTimeout(() => {
      popTimer.current = null;
      setPopping(null);
    }, POP_MS);

    return () => {
      if (popTimer.current !== null) {
        clearTimeout(popTimer.current);
        popTimer.current = null;
      }
    };
  }, [pathname]);

  return (
    <nav className="tabbar glass" aria-label="主要分頁">
      {TABS.map((tab) => {
        const current = isTabCurrent(pathname, tab.href);
        const className = `tab${pressed === tab.href ? ' is-pressed' : ''}${popping === tab.href ? ' is-popping' : ''}`;
        return (
          <Link
            key={tab.href}
            href={tab.href}
            className={className}
            aria-current={current ? 'page' : undefined}
            onPointerDown={(event) => {
              if (event.button === 0) setPressed(tab.href);
            }}
            onPointerUp={() => setPressed((href) => (href === tab.href ? null : href))}
            onPointerCancel={() => setPressed((href) => (href === tab.href ? null : href))}
            onPointerLeave={() => setPressed((href) => (href === tab.href ? null : href))}
            onBlur={() => setPressed((href) => (href === tab.href ? null : href))}
          >
            <Icon name={tab.icon} filled={current} />
            <span>{tab.label}</span>
          </Link>
        );
      })}
    </nav>
  );
}
