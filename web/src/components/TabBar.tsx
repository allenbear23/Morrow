'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useLayoutEffect, useRef } from 'react';
import { prefersReducedMotion } from '../lib/motion';
import { Icon, type AnyIconName } from './Icon';

const TABS: { href: string; label: string; icon: AnyIconName }[] = [
  { href: '/', label: '課表', icon: 'calendar' },
  { href: '/mo/', label: 'Mo', icon: 'chat' },
  { href: '/slides/', label: '簡報', icon: 'slides' },
  { href: '/music/', label: '點歌', icon: 'music' },
  { href: '/me/', label: '我的', icon: 'user' },
];

const SLIDE: KeyframeAnimationOptions = { duration: 400, easing: 'cubic-bezier(0.32, 0.72, 0, 1)' };

const useIsomorphicLayoutEffect = typeof window !== 'undefined' ? useLayoutEffect : useEffect;

export function isTabCurrent(pathname: string, href: string): boolean {
  if (href === '/') return pathname === '/' || pathname === '/timetable' || pathname === '/timetable/';
  if (href === '/slides/' && (pathname === '/slides/admin' || pathname.startsWith('/slides/admin/'))) {
    return false;
  }
  const base = href.endsWith('/') ? href.slice(0, -1) : href;
  return pathname === base || pathname.startsWith(`${base}/`);
}

/** The phone's tabs. Only the current one is a key with its name; the key slides to the tab that was chosen. */
export function TabBar() {
  const pathname = usePathname();
  const bar = useRef<HTMLElement>(null);
  const places = useRef<Map<string, DOMRect>>(new Map());

  // The bar is laid out once in its new state; what moves is a transform from the old place.
  useIsomorphicLayoutEffect(() => {
    if (!bar.current) return;
    const before = places.current;
    const after = new Map<string, DOMRect>();
    for (const part of bar.current.querySelectorAll<HTMLElement>('[data-slide]')) {
      const name = part.dataset.slide!;
      const place = part.getBoundingClientRect();
      after.set(name, place);
      const from = before.get(name);
      if (from && from.x !== place.x && place.width > 0 && !prefersReducedMotion()) {
        for (const anim of part.getAnimations()) anim.cancel();
        part.animate([{ transform: `translateX(${from.x - place.x}px)` }, { transform: 'none' }], SLIDE);
      }
    }
    places.current = after;
  }, [pathname]);

  return (
    <nav ref={bar} className="dock" aria-label="主要分頁">
      {TABS.map((tab) => {
        const current =
          isTabCurrent(pathname, tab.href) ||
          (tab.href === '/me/' && (pathname === '/admin' || pathname.startsWith('/admin/'))) ||
          (tab.href === '/slides/' && (pathname === '/slides/admin' || pathname.startsWith('/slides/admin/')));
        return (
          <Link
            key={tab.href}
            href={tab.href}
            className="dock-tab"
            aria-label={tab.label}
            aria-current={current ? 'page' : undefined}
          >
            {current && <span className="dock-key" data-slide="key" />}
            <span className="dock-icon" data-slide={tab.href}>
              <Icon name={tab.icon} filled={current} />
            </span>
            {current && <span className="dock-name">{tab.label}</span>}
          </Link>
        );
      })}
    </nav>
  );
}
