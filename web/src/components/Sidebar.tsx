'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useApp } from '../lib/store';
import { useTheme, type ThemePreference } from '../lib/theme';
import { Icon, type AnyIconName } from './Icon';
import { MoFace } from './MoFace';
import { isTabCurrent } from './TabBar';

const NAV_ITEMS: { href: string; label: string; icon: AnyIconName }[] = [
  { href: '/', label: '課表', icon: 'calendar' },
  { href: '/mo/', label: 'Mo 助理', icon: 'chat' },
  { href: '/slides/', label: '簡報', icon: 'slides' },
  { href: '/music/', label: '點歌', icon: 'music' },
  { href: '/me/', label: '我的', icon: 'user' },
];

const NEXT_THEME: Record<ThemePreference, ThemePreference> = {
  system: 'light',
  light: 'dark',
  dark: 'system',
};

const THEME_LABEL: Record<ThemePreference, string> = {
  system: '外觀：跟隨系統',
  light: '外觀：淺色',
  dark: '外觀：深色',
};

const THEME_ICON: Record<ThemePreference, AnyIconName> = {
  system: 'monitor',
  light: 'sun',
  dark: 'moon',
};

export function Sidebar() {
  const pathname = usePathname();
  const app = useApp();
  const { theme, setTheme } = useTheme();

  return (
    <aside className="sidebar glass" aria-label="側邊導覽">
      <div className="sidebar-brand">
        <MoFace size={36} />
        <div>
          <p className="sidebar-brand-title">Morrow</p>
          <p className="sidebar-brand-sub">{'高二 10 班課表'}</p>
        </div>
      </div>

      <nav className="sidebar-nav" aria-label="主選單">
        {NAV_ITEMS.map((item) => {
          const current = isTabCurrent(pathname, item.href);
          return (
            <Link key={item.href} href={item.href} className="sidebar-link" aria-current={current ? 'page' : undefined}>
              <Icon name={item.icon} filled={current} />
              <span>{item.label}</span>
            </Link>
          );
        })}
        {app.isAdmin && (
          <>
            <Link
              href="/slides/admin/"
              className="sidebar-link"
              aria-current={isTabCurrent(pathname, '/slides/admin/') ? 'page' : undefined}
            >
              <Icon name="monitor" filled={isTabCurrent(pathname, '/slides/admin/')} />
              <span>{'簡報管理'}</span>
            </Link>
            <Link
              href="/admin/"
              className="sidebar-link"
              aria-current={isTabCurrent(pathname, '/admin/') ? 'page' : undefined}
            >
              <Icon name="settings" filled={isTabCurrent(pathname, '/admin/')} />
              <span>{'管理後台'}</span>
            </Link>
          </>
        )}
      </nav>

      <div className="sidebar-foot">
        <button
          type="button"
          className="sidebar-link"
          style={{ border: 0, background: 'transparent', width: '100%', textAlign: 'left' }}
          onClick={() => setTheme(NEXT_THEME[theme])}
          aria-label={`切換外觀模式，目前為${THEME_LABEL[theme]}`}
        >
          <Icon name={THEME_ICON[theme]} />
          <span>{THEME_LABEL[theme]}</span>
        </button>

        {app.user ? (
          <Link href="/me/" className="sidebar-user">
            {app.user.pictureUrl ? (
              <img className="sidebar-avatar" src={app.user.pictureUrl} alt="" referrerPolicy="no-referrer" />
            ) : (
              <span className="sidebar-avatar" aria-hidden="true">
                {app.user.displayName.slice(0, 1)}
              </span>
            )}
            <span className="row-main">
              <span className="row-title">{app.user.displayName}</span>
              <span className="row-sub">
                {app.user.seatNumber ? `${app.user.seatNumber} 號` : app.isAdmin ? '管理員' : '尚未設定座號'}
              </span>
            </span>
          </Link>
        ) : (
          <button type="button" className="button primary wide" onClick={app.login}>
            {'用 LINE 登入'}
          </button>
        )}
      </div>
    </aside>
  );
}
