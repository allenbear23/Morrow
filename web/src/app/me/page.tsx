'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useConfirm } from '../../components/Confirm';
import { InlineError } from '../../components/Controls';
import { Icon } from '../../components/Icon';
import { Leaderboard, LeaderboardSkeleton } from '../../components/Leaderboard';
import { Scene } from '../../components/Scene';
import { SeatSheet } from '../../components/SeatSheet';
import { Sheet } from '../../components/Sheet';
import { BlankKey, BlankSay, useLikelyAdmin, useLikelySignedIn, useRemembered } from '../../components/Skeleton';
import { hasSessionHint, KEYS, preload, readLocal } from '../../lib/api';
import { useNextDuty } from '../../lib/useDuties';
import { isInLine, loadLiff, loginWithAdminKey, askToSignOut, publicConfig, shareInLine, type User } from '../../lib/auth';
import { useApp } from '../../lib/store';
import { loadTurnstileSdk, turnstileSdkFailureMessage } from '../../lib/turnstile';

export default function MePage() {
  const app = useApp();
  const router = useRouter();
  const user = app.user;
  const nextDuty = useNextDuty(user?.userId ?? null, user?.seatNumber ?? null);
  const { confirm, sheet } = useConfirm();
  const [canShare, setCanShare] = useState<boolean | null>(null);
  const [version, setVersion] = useState('');
  const [panel, setPanel] = useState<'seat' | 'admin-key' | null>(null);
  const close = () => setPanel(null);
  const waiting = useLikelySignedIn() && !app.sessionReady;
  const likelyAdmin = useLikelyAdmin() && !app.sessionReady;
  const inLine = useRemembered(isInLine, false);
  const likelySeated = useRemembered(() => hasSessionHint() && readLocal(KEYS.seat) !== null, true);

  useEffect(() => {
    publicConfig().then((c) => setVersion(c.appVersion ?? '2.0.0')).catch(() => null);
    if (isInLine()) void loadLiff().then((l) => setCanShare(!!l?.isApiAvailable('shareTargetPicker')));
  }, []);

  useEffect(() => {
    if (!app.sessionReady) preload('/api/leaderboard?period=week', '/api/duties/next');
  }, [app.sessionReady]);

  const signOut = async () => {
    if (!(await askToSignOut(confirm, '要登出嗎？', '課表和事項要登入才看得到。'))) return;
    app.setUser(null, false);
  };

  return (
    <main className="page">
      <Scene
        title="我的"
        say={user ? user.displayName : app.sessionReady ? '你是誰？' : <BlankSay />}
        right={
          user && (
            <button type="button" className="key is-square is-sky" aria-label="登出" onClick={() => void signOut()}>
              <Icon name="logout" />
            </button>
          )
        }
        below={
          waiting ? <BlankKey small /> : user && (
            <button type="button" className="key is-small is-sky" onClick={() => setPanel('seat')}>
              {user.seatNumber ? `${user.seatNumber} 號` : '設定座號'}
              <Icon name="chevronRight" />
            </button>
          )
        }
      />
      <div className="ground is-narrow is-stack">
        {!user && !app.sessionReady && !waiting && <BlankKey />}
        {!user && app.sessionReady && (
          <button type="button" className="key is-line is-big" onClick={app.login}>
            {'用 LINE 登入'}
          </button>
        )}
        {(nextDuty || nextDuty === undefined || (waiting && likelySeated)) && (
          <p className="fact">
            <span>{'下次值日'}</span>
            <strong>{nextDuty?.replaceAll('-', '.')}</strong>
          </p>
        )}
        {user ? <Leaderboard me={user.userId} /> : waiting && <LeaderboardSkeleton />}

        <nav className="key-list" aria-label="更多">
          <Link className="key is-big is-row" href="/guide/">
            {'使用教學'}
            <Icon name="chevronRight" />
          </Link>
          {canShare === null && inLine && <BlankKey />}
          {canShare && (
            <button type="button" className="key is-big is-row" onClick={() => void shareInLine().catch(() => null)}>
              {'分享給同學'}
              <Icon name="share" />
            </button>
          )}
          {likelyAdmin && (
            <>
              <BlankKey />
              <BlankKey />
            </>
          )}
          {app.isAdmin && (
            <>
              <Link className="key is-big is-row" href="/slides/admin/">
                {'簡報管理'}
                <Icon name="chevronRight" />
              </Link>
              <Link className="key is-big is-row" href="/admin/">
                {'管理'}
                <Icon name="chevronRight" />
              </Link>
            </>
          )}
        </nav>

        <footer className="page-links">
          <Link href="/privacy/">{'隱私權政策'}</Link>
          <Link href="/terms/">{'服務條款'}</Link>
          {!app.isAdmin && (
            <button type="button" onClick={() => setPanel('admin-key')}>
              {'管理員登入'}
            </button>
          )}
          {version && <span>{version}</span>}
        </footer>
      </div>

      {panel === 'seat' && user && <SeatSheet user={user} onClose={close} />}
      {panel === 'admin-key' && (
        <AdminKeySheet
          onClose={close}
          onSuccess={(adminUser) => {
            app.setUser(adminUser, true);
            close();
            router.push('/admin/');
          }}
        />
      )}
      {sheet}
    </main>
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
    <Sheet title="管理員登入" onClose={onClose}>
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
          className="key is-main is-big"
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
