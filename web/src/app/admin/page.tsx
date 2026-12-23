'use client';

import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useConfirm } from '../../components/Confirm';
import { InlineError } from '../../components/Controls';
import { Icon, type AnyIconName } from '../../components/Icon';
import { PageHead } from '../../components/PageHead';
import { SeatRemindersTab } from '../../components/admin/SeatReminders';
import { SecondaryBotTab } from '../../components/admin/SecondaryBot';
import { SettingsTab } from '../../components/admin/Settings';
import { UsersTab } from '../../components/admin/Users';
import { loginWithAdminKey, logout, publicConfig } from '../../lib/auth';
import { useApp } from '../../lib/store';
import { loadTurnstileSdk, turnstileSdkFailureMessage } from '../../lib/turnstile';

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
  const turnstile = useAdminTurnstile(!app.isAdmin && app.sessionReady);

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
    if (!adminKey.trim() || loginBusy) return;
    if (turnstile.siteKey && !turnstile.token) {
      setLoginError('請先完成人機驗證。');
      return;
    }
    setLoginBusy(true);
    setLoginError('');
    try {
      const user = await loginWithAdminKey(adminKey, adminName.trim() || '管理員', turnstile.token || undefined);
      app.setUser(user, true);
      setAdminKey('');
    } catch (e) {
      setLoginError((e as Error).message);
      turnstile.reset();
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
          <>
            {app.isAdmin && (
              <Link className="pill-link glass" href="/slides/admin/">
                <Icon name="monitor" />
                <span>{'簡報管理台'}</span>
              </Link>
            )}
            <Link className="icon-button glass" href="/me/" aria-label="回到我的">
              <Icon name="close" />
            </Link>
          </>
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
              {turnstile.siteKey && <div ref={turnstile.widgetRef} className="turnstile" />}
              {turnstile.hint && <InlineError message={turnstile.hint} onRetry={turnstile.retry} />}
              <button
                type="submit"
                className="button primary wide"
                disabled={!adminKey.trim() || loginBusy || (Boolean(turnstile.siteKey) && !turnstile.token)}
              >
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

/** Renders Cloudflare Turnstile explicitly when a site key is configured; dev builds without one skip it. */
function useAdminTurnstile(active: boolean) {
  const [siteKey, setSiteKey] = useState<string | null>(null);
  const [token, setToken] = useState('');
  const [hint, setHint] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [configAttempt, setConfigAttempt] = useState(0);
  const widgetRef = useRef<HTMLDivElement>(null);
  const widgetId = useRef<string | null>(null);

  useEffect(() => {
    if (!active) return;
    let cancelled = false;
    void publicConfig()
      .then((config) => {
        if (!cancelled) setSiteKey(config.turnstileSiteKey.trim());
      })
      .catch(() => {
        if (!cancelled) {
          setSiteKey('');
          setHint('無法取得人機驗證設定，請點此重試。');
        }
      });
    return () => {
      cancelled = true;
    };
  }, [active, configAttempt]);

  useEffect(() => {
    if (!active || !siteKey) return;
    const container = widgetRef.current;
    if (!container) return;
    let cancelled = false;
    setToken('');
    setHint('');
    void (async () => {
      try {
        const sdk = await loadTurnstileSdk();
        if (cancelled || !widgetRef.current) return;
        const id = sdk.render(container, {
          sitekey: siteKey,
          language: 'zh-tw',
          callback: (value) => {
            if (cancelled) return;
            setToken(value);
            setHint('');
          },
          'expired-callback': () => {
            if (cancelled) return;
            setToken('');
            setHint('人機驗證已逾時，請重新驗證。');
          },
          'error-callback': () => {
            if (cancelled) return;
            setToken('');
            setHint('人機驗證發生錯誤，請重新驗證。');
          },
          'timeout-callback': () => {
            if (cancelled) return;
            setToken('');
            setHint('人機驗證逾時，請重新驗證。');
          },
          'unsupported-callback': () => {
            if (cancelled) return;
            setToken('');
            setHint('此瀏覽器不支援人機驗證，請更換瀏覽器後重試。');
          },
        });
        if (cancelled) {
          try {
            sdk.remove(id);
          } catch {
            // Widget was already detached.
          }
          return;
        }
        widgetId.current = id;
      } catch (error) {
        if (cancelled) return;
        setToken('');
        setHint(turnstileSdkFailureMessage(error));
      }
    })();
    return () => {
      cancelled = true;
      const id = widgetId.current;
      widgetId.current = null;
      setToken('');
      if (id && window.turnstile) {
        try {
          window.turnstile.remove(id);
        } catch {
          // Ignore cleanup errors for an already-removed widget.
        }
      }
      container.textContent = '';
    };
  }, [active, siteKey, attempt]);

  const reset = useCallback(() => {
    setToken('');
    const id = widgetId.current;
    if (id && window.turnstile) {
      try {
        window.turnstile.reset(id);
        return;
      } catch {
        // Fall through to a fresh render.
      }
    }
    setAttempt((n) => n + 1);
  }, []);

  const retry = useCallback(() => {
    setHint('');
    setConfigAttempt((n) => n + 1);
    setAttempt((n) => n + 1);
  }, []);

  return { siteKey, widgetRef, token, hint, reset, retry };
}
