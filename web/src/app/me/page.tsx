'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { AdminKeyForm } from '../../components/AdminKeyForm';
import { useConfirm } from '../../components/Confirm';
import { Icon } from '../../components/Icon';
import { Leaderboard, LeaderboardSkeleton } from '../../components/Leaderboard';
import { QrLoginCard } from '../../components/QrLoginCard';
import { Scene } from '../../components/Scene';
import { SeatSheet } from '../../components/SeatSheet';
import { Sheet } from '../../components/Sheet';
import { BlankKey, BlankSay, flow, useLikelyAdmin, useLikelySignedIn, useRemembered } from '../../components/Skeleton';
import { hasSessionHint, KEYS, preload, readLocal } from '../../lib/api';
import { useNextDuty } from '../../lib/useDuties';
import { isInLine, loadLiff, askToSignOut, publicConfig, shareInLine } from '../../lib/auth';
import { useApp } from '../../lib/store';

export default function MePage() {
  const app = useApp();
  const router = useRouter();
  const user = app.user;
  const isKeyAdmin = Boolean(user?.userId.startsWith('admin_'));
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
          waiting ? <BlankKey small /> : user && !isKeyAdmin && (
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
          <>
            <button type="button" className="key is-line is-big" onClick={app.login}>
              {'用 LINE 登入'}
            </button>
            {!inLine && (
              <QrLoginCard
                target="admin"
                compact
                onApproved={({ user: approvedUser }) => {
                  if (approvedUser) app.setUser(approvedUser, true);
                  else window.location.reload();
                }}
              />
            )}
          </>
        )}
        {(nextDuty || nextDuty === undefined || (waiting && likelySeated)) && (
          <p className="fact">
            <span>{'下次值日'}</span>
            {nextDuty ? (
              <strong>{nextDuty.replaceAll('-', '.')}</strong>
            ) : (
              <i ref={flow} className="skeleton-line is-title" aria-hidden="true" />
            )}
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
              <Link className="key is-big is-row" href="/qr-login/">
                {'掃碼登入電腦'}
                <Icon name="qr" />
              </Link>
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
              {'管理員掃碼登入'}
            </button>
          )}
          {version && <span>{version}</span>}
        </footer>
      </div>

      {panel === 'seat' && user && !isKeyAdmin && <SeatSheet user={user} onClose={close} />}
      {panel === 'admin-key' && (
        <Sheet title="管理員掃碼登入" onClose={close}>
          <AdminKeyForm
            onSuccess={() => {
              close();
              router.push('/admin/');
            }}
          />
        </Sheet>
      )}
      {sheet}
    </main>
  );
}
