'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { useConfirm } from '../../components/Confirm';
import { InlineError } from '../../components/Controls';
import { Icon, type AnyIconName } from '../../components/Icon';
import { PageHead } from '../../components/PageHead';
import { SeatRemindersTab } from '../../components/admin/SeatReminders';
import { SecondaryBotTab } from '../../components/admin/SecondaryBot';
import { SettingsTab } from '../../components/admin/Settings';
import { UsersTab } from '../../components/admin/Users';
import { loginWithAdminKey, logout } from '../../lib/auth';
import { useApp } from '../../lib/store';

type Section = 'push' | 'seats' | 'people' | 'secondary';

const SECTIONS: { id: Section; label: string; icon: AnyIconName }[] = [
  { id: 'push', label: '推播與課表', icon: 'bell' },
  { id: 'seats', label: '值日提醒', icon: 'clock' },
  { id: 'people', label: '成員管理', icon: 'users' },
  { id: 'secondary', label: '副帳號', icon: 'key' },
];

export default function AdminPage() {
  const app = useApp();
  const [section, setSection] = useState<Section>('push');
  const [adminKey, setAdminKey] = useState('');
  const [adminName, setAdminName] = useState('');
  const [loginBusy, setLoginBusy] = useState(false);
  const [loginError, setLoginError] = useState('');
  const { confirm, sheet } = useConfirm();

  // Remove any legacy query-string credentials immediately without preserving them in browser history.
  useEffect(() => {
    if (window.location.search.includes('admin_token')) {
      window.history.replaceState(null, '', window.location.pathname);
    }
  }, []);

  const signOut = async () => {
    if (!(await confirm('登出管理員？', '登出後需要重新登入才能回到管理後台。', '登出', true))) return;
    await logout();
    app.setUser(null, false);
    window.location.href = '/';
  };

  const submitKey = async () => {
    if (!adminKey.trim()) return;
    setLoginBusy(true);
    setLoginError('');
    try {
      const user = await loginWithAdminKey(adminKey, adminName.trim() || '管理員');
      app.setUser(user, true);
      setAdminKey('');
    } catch (e) {
      setLoginError((e as Error).message);
    } finally {
      setLoginBusy(false);
    }
  };

  return (
    <main>
      <PageHead
        title="管理後台"
        sub={app.isAdmin ? app.user?.displayName || '管理員' : '請先完成管理員驗證'}
        actions={
          <Link className="icon-button glass" href="/me/" aria-label="回到我的">
            <Icon name="close" />
          </Link>
        }
      />

      <div className="page-body">
        {!app.sessionReady ? (
          <div className="panel glass">
            <p className="hint">{'正在確認管理員權限…'}</p>
          </div>
        ) : !app.isAdmin ? (
          <div className="panel glass" style={{ maxWidth: 460 }}>
            <div className="panel-head">
              <h2>{'管理員金鑰登入'}</h2>
            </div>
            <p className="hint">{'系統改用安全標頭驗證，不再透過網址傳遞憑證。'}</p>
            <form
              className="admin-form"
              onSubmit={(e) => {
                e.preventDefault();
                void submitKey();
              }}
            >
              <label className="field">
                <span className="field-label">{'管理員金鑰'}</span>
                <input
                  className="input"
                  type="password"
                  autoComplete="current-password"
                  value={adminKey}
                  onChange={(e) => setAdminKey(e.target.value)}
                  autoFocus
                />
              </label>
              <label className="field">
                <span className="field-label">{'顯示名稱'}</span>
                <input
                  className="input"
                  value={adminName}
                  onChange={(e) => setAdminName(e.target.value)}
                  placeholder="管理員"
                  maxLength={30}
                />
              </label>
              <button type="submit" className="button primary wide" disabled={!adminKey.trim() || loginBusy}>
                {loginBusy ? '登入中…' : '登入管理後台'}
              </button>
              {loginError && <InlineError message={loginError} />}
            </form>
          </div>
        ) : (
          <>
            <div className="admin-mobile-tabs">
              <div className="segmented admin-segmented" role="tablist" aria-label="管理後台分區">
                {SECTIONS.map((s) => (
                  <button
                    key={s.id}
                    type="button"
                    role="tab"
                    aria-selected={section === s.id}
                    onClick={() => setSection(s.id)}
                  >
                    {s.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="admin-layout">
              <nav className="admin-rail glass" aria-label="後台導覽">
                {SECTIONS.map((s) => (
                  <button
                    key={s.id}
                    type="button"
                    className="admin-rail-btn"
                    aria-selected={section === s.id}
                    onClick={() => setSection(s.id)}
                  >
                    <Icon name={s.icon} />
                    <span>{s.label}</span>
                  </button>
                ))}
              </nav>

              <div className="admin-workspace">
                {section === 'push' && <SettingsTab />}
                {section === 'seats' && <SeatRemindersTab />}
                {section === 'people' && <UsersTab />}
                {section === 'secondary' && <SecondaryBotTab />}

                <button type="button" className="button danger wide" onClick={() => void signOut()}>
                  <Icon name="logout" />
                  <span>{'登出管理員'}</span>
                </button>
              </div>
            </div>
          </>
        )}
      </div>

      {sheet}
    </main>
  );
}
