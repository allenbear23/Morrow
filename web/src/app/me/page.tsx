'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';
import { InlineError } from '../../components/Controls';
import { Icon, type AnyIconName } from '../../components/Icon';
import { Leaderboard } from '../../components/Leaderboard';
import { PageHead } from '../../components/PageHead';
import { Sheet } from '../../components/Sheet';
import { isInLine, loadLiff, loginWithAdminKey, logout, publicConfig, saveSeat, shareInLine, type User } from '../../lib/auth';
import { useApp } from '../../lib/store';
import { useTheme, type ThemePreference } from '../../lib/theme';
import { loadTurnstileSdk, turnstileSdkFailureMessage } from '../../lib/turnstile';

const SEAT_MIN = 1;
const SEAT_MAX = 99;

const THEME_OPTIONS: { value: ThemePreference; label: string; icon: AnyIconName }[] = [
  { value: 'system', label: '跟隨系統', icon: 'monitor' },
  { value: 'light', label: '淺色', icon: 'sun' },
  { value: 'dark', label: '深色', icon: 'moon' },
];

export default function MePage() {
  const app = useApp();
  const router = useRouter();
  const { theme, setTheme } = useTheme();
  const [canShare, setCanShare] = useState(false);
  const [version, setVersion] = useState('');
  const [adminKeyOpen, setAdminKeyOpen] = useState(false);

  useEffect(() => {
    publicConfig().then((c) => setVersion(c.appVersion ?? '2.0.0')).catch(() => null);
    if (isInLine()) void loadLiff().then((l) => setCanShare(!!l?.isApiAvailable('shareTargetPicker')));
  }, []);

  const signOut = async () => {
    await logout();
    app.setUser(null, false);
  };

  return (
    <main>
      <PageHead title="我的" say={app.user ? app.user.displayName : '還沒登入'} />
      <div className="page-body">
        {app.user ? (
          <Profile user={app.user} isAdmin={app.isAdmin} />
        ) : (
          <section className="profile glass">
            <span className="avatar" aria-hidden="true">
              <Icon name="user" />
            </span>
            <div className="profile-main">
              <p className="profile-name">{'還沒登入'}</p>
              <p className="row-sub">{'登入後可以新增事項、勾完成，登記的事項也會算進班級排行榜。'}</p>
            </div>
            <button type="button" className="button primary wide" onClick={app.login}>
              {'用 LINE 登入'}
            </button>
          </section>
        )}

        <section className="section" aria-labelledby="appearance-title">
          <h2 id="appearance-title" className="section-title">
            {'外觀設定'}
          </h2>
          <div className="segmented" role="radiogroup" aria-label="深淺模式">
            {THEME_OPTIONS.map((opt) => (
              <button
                key={opt.value}
                type="button"
                role="radio"
                aria-checked={theme === opt.value}
                onClick={() => setTheme(opt.value)}
              >
                <Icon name={opt.icon} />
                <span>{opt.label}</span>
              </button>
            ))}
          </div>
        </section>

        {app.user ? (
          <Leaderboard me={app.user.userId} />
        ) : app.sessionReady ? (
          <section className="section" aria-labelledby="board-title">
            <h2 id="board-title" className="section-title">
              {'班級貢獻排行榜'}
            </h2>
            <div className="signin-gate glass">
              <p className="hint">{'登入後才能查看班級貢獻排行榜。'}</p>
              <button type="button" className="button primary" onClick={app.login}>
                {'用 LINE 登入'}
              </button>
            </div>
          </section>
        ) : null}

        <section className="section" aria-label="更多功能">
          <ul className="rows glass">
            <li>
              <Link className="row" href="/guide/">
                <Icon name="book" />
                <span className="row-main">
                  <span className="row-title">{'使用教學'}</span>
                  <span className="row-sub">{'課表操作、Mo 助理與 LINE 指令說明'}</span>
                </span>
                <Icon name="chevronRight" />
              </Link>
            </li>
            {canShare && (
              <li>
                <button type="button" className="row" onClick={() => void shareInLine().catch(() => null)}>
                  <Icon name="share" />
                  <span className="row-main">
                    <span className="row-title">{'分享給同學'}</span>
                  </span>
                  <Icon name="chevronRight" />
                </button>
              </li>
            )}
            {app.isAdmin ? (
              <>
                <li>
                  <Link className="row" href="/slides/admin/">
                    <Icon name="monitor" />
                    <span className="row-main">
                      <span className="row-title">{'班級簡報管理台'}</span>
                      <span className="row-sub">{'設定各次報告場次，並在班級電腦管理與下載簡報'}</span>
                    </span>
                    <Icon name="chevronRight" />
                  </Link>
                </li>
                <li>
                  <Link className="row" href="/admin/">
                    <Icon name="settings" />
                    <span className="row-main">
                      <span className="row-title">{'管理後台'}</span>
                      <span className="row-sub">{'推播與課表、值日提醒、成員管理、副帳號'}</span>
                    </span>
                    <Icon name="chevronRight" />
                  </Link>
                </li>
              </>
            ) : (
              <li>
                <button type="button" className="row" onClick={() => setAdminKeyOpen(true)}>
                  <Icon name="key" />
                  <span className="row-main">
                    <span className="row-title">{'管理員金鑰登入'}</span>
                  </span>
                  <Icon name="chevronRight" />
                </button>
              </li>
            )}
            {app.user && (
              <li>
                <button type="button" className="row danger" onClick={() => void signOut()}>
                  <Icon name="logout" />
                  <span className="row-main">
                    <span className="row-title">{'登出'}</span>
                  </span>
                </button>
              </li>
            )}
          </ul>
        </section>

        <footer className="page-foot">
          <Link href="/privacy/">{'隱私權政策'}</Link>
          <span aria-hidden="true">{'・'}</span>
          <Link href="/terms/">{'服務條款'}</Link>
          {version && (
            <>
              <span aria-hidden="true">{'・'}</span>
              <span>{`版本 ${version}`}</span>
            </>
          )}
        </footer>
      </div>

      {adminKeyOpen && (
        <AdminKeySheet
          onClose={() => setAdminKeyOpen(false)}
          onSuccess={(adminUser) => {
            app.setUser(adminUser, true);
            setAdminKeyOpen(false);
            router.push('/admin/');
          }}
        />
      )}
    </main>
  );
}

function Profile({ user, isAdmin }: { user: User; isAdmin: boolean }) {
  const app = useApp();
  const [editing, setEditing] = useState(false);
  const [seat, setSeat] = useState(user.seatNumber ? String(user.seatNumber) : '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const value = seat.trim() === '' ? null : Number(seat);
  const valid = value === null || (Number.isInteger(value) && value >= SEAT_MIN && value <= SEAT_MAX);

  const save = async () => {
    if (!valid) return;
    setBusy(true);
    setError('');
    try {
      const next = await saveSeat(user, value);
      app.setUser(next, isAdmin);
      setEditing(false);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="profile glass">
      {user.pictureUrl ? (
        <img className="avatar" src={user.pictureUrl} alt="" referrerPolicy="no-referrer" />
      ) : (
        <span className="avatar" aria-hidden="true">
          {user.displayName.slice(0, 1)}
        </span>
      )}
      <div className="profile-main">
        <p className="profile-name">
          <span>{user.displayName}</span>
          {isAdmin && <span className="badge">{'管理員'}</span>}
        </p>
        {!editing && (
          <p className="row-sub">
            <span>{user.seatNumber ? `${user.seatNumber} 號` : '還沒設定座號'}</span>
            <button type="button" className="link-button" onClick={() => setEditing(true)}>
              {user.seatNumber ? '修改' : '設定'}
            </button>
          </p>
        )}
      </div>
      {editing && (
        <form
          className="seat-form"
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          <label className="field">
            <span className="field-label">{`座號（${SEAT_MIN}–${SEAT_MAX}）`}</span>
            <input
              className="input"
              inputMode="numeric"
              pattern="[0-9]*"
              value={seat}
              onChange={(e) => setSeat(e.target.value.replace(/\D/g, ''))}
              autoFocus
              aria-invalid={!valid}
            />
          </label>
          {!valid && <p className="hint">{`座號要是 ${SEAT_MIN} 到 ${SEAT_MAX} 之間的數字。`}</p>}
          <div className="button-row">
            <button
              type="button"
              className="button"
              onClick={() => {
                setEditing(false);
                setSeat(user.seatNumber ? String(user.seatNumber) : '');
              }}
            >
              {'取消'}
            </button>
            <button type="submit" className="button primary" disabled={!valid || busy}>
              {busy ? '儲存中…' : '儲存'}
            </button>
          </div>
          {error && <InlineError message={error} />}
        </form>
      )}
    </section>
  );
}

function AdminKeySheet({ onClose, onSuccess }: { onClose: () => void; onSuccess: (u: User) => void }) {
  const [key, setKey] = useState('');
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const turnstile = useAdminTurnstile(true);

  const submit = async () => {
    if (!key.trim() || busy) return;
    if (turnstile.siteKey && !turnstile.token) {
      setError('請先完成人機驗證。');
      return;
    }
    setBusy(true);
    setError('');
    try {
      const adminUser = await loginWithAdminKey(key, name.trim() || '管理員', turnstile.token || undefined);
      onSuccess(adminUser);
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
      turnstile.reset();
    }
  };

  return (
    <Sheet title="管理員金鑰登入" onClose={onClose}>
      <form
        className="add"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <label className="field">
          <span className="field-label">{'管理員金鑰'}</span>
          <input
            className="input"
            type="password"
            autoComplete="current-password"
            value={key}
            onChange={(e) => setKey(e.target.value)}
            autoFocus
          />
        </label>
        <label className="field">
          <span className="field-label">{'顯示名稱'}</span>
          <input
            className="input"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="管理員"
            maxLength={30}
          />
        </label>
        {turnstile.siteKey && <div ref={turnstile.widgetRef} className="turnstile" />}
        {turnstile.hint && <InlineError message={turnstile.hint} onRetry={turnstile.retry} />}
        <button
          type="submit"
          className="button primary wide"
          disabled={!key.trim() || busy || (Boolean(turnstile.siteKey) && !turnstile.token)}
        >
          {busy ? '登入中…' : '登入'}
        </button>
        {error && <InlineError message={error} />}
      </form>
    </Sheet>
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
      } catch (err) {
        if (cancelled) return;
        setToken('');
        setHint(turnstileSdkFailureMessage(err));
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
