'use client';

import { useEffect, useState } from 'react';
import { InlineError } from '../../components/Controls';
import { Icon } from '../../components/Icon';
import { Leaderboard } from '../../components/Leaderboard';
import { PageHead } from '../../components/PageHead';
import { Sheet } from '../../components/Sheet';
import { getToken } from '../../lib/api';
import { isInLine, loadLiff, loginWithAdminKey, logout, publicConfig, saveSeat, shareInLine, type User } from '../../lib/auth';
import { useApp } from '../../lib/store';

const SEAT_MIN = 1;
const SEAT_MAX = 99;

export default function MePage() {
  const app = useApp();
  const [canShare, setCanShare] = useState(false);
  const [version, setVersion] = useState('');
  const [adminKeyOpen, setAdminKeyOpen] = useState(false);

  useEffect(() => {
    publicConfig().then((c) => setVersion(c.app_version ?? '')).catch(() => null);
    if (isInLine()) void loadLiff().then((l) => setCanShare(!!l?.isApiAvailable('shareTargetPicker')));
  }, []);

  const signOut = async () => {
    await logout();
    app.setUser(null);
  };

  return (
    <main>
      <PageHead title="我的" />
      <div className="page-body">
        {app.user ? <Profile user={app.user} isAdmin={app.isAdmin} /> : (
          <section className="profile glass">
            <span className="avatar" aria-hidden="true"><Icon name="user" /></span>
            <div className="profile-main">
              <p className="profile-name">還沒登入</p>
              <p className="row-sub">登入後可以新增事項、勾完成，登記的事項也會算進排行榜。</p>
            </div>
            <button type="button" className="button primary wide" onClick={app.login}>用 LINE 登入</button>
          </section>
        )}

        <Leaderboard me={app.user?.userId} />

        <section className="section" aria-label="更多">
          <ul className="rows glass">
            <li>
              <a className="row" href="/guide/">
                <Icon name="book" />
                <span className="row-main"><span className="row-title">使用教學</span></span>
                <Icon name="chevronRight" />
              </a>
            </li>
            {canShare && (
              <li>
                <button type="button" className="row" onClick={() => void shareInLine().catch(() => null)}>
                  <Icon name="share" />
                  <span className="row-main"><span className="row-title">分享給同學</span></span>
                  <Icon name="chevronRight" />
                </button>
              </li>
            )}
            {app.isAdmin && (
              <li>
                <a className="row" href={`/admin/?admin_token=${encodeURIComponent(getToken() ?? '')}`}>
                  <Icon name="settings" />
                  <span className="row-main"><span className="row-title">管理</span><span className="row-sub">推播、值日、使用者</span></span>
                  <Icon name="chevronRight" />
                </a>
              </li>
            )}
            {!app.isAdmin && (
              <li>
                <button type="button" className="row" onClick={() => setAdminKeyOpen(true)}>
                  <Icon name="key" />
                  <span className="row-main"><span className="row-title">管理員金鑰登入</span></span>
                  <Icon name="chevronRight" />
                </button>
              </li>
            )}
            {app.user && (
              <li>
                <button type="button" className="row danger" onClick={() => void signOut()}>
                  <Icon name="logout" />
                  <span className="row-main"><span className="row-title">登出</span></span>
                </button>
              </li>
            )}
          </ul>
        </section>

        <footer className="page-foot">
          <a href="/privacy/">隱私權政策</a>
          <span aria-hidden="true">・</span>
          <a href="/terms/">服務條款</a>
          {version && <><span aria-hidden="true">・</span><span>版本 {version}</span></>}
        </footer>
      </div>
      {adminKeyOpen && <AdminKeySheet onClose={() => setAdminKeyOpen(false)} />}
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
      {user.pictureUrl
        ? <img className="avatar" src={user.pictureUrl} alt="" referrerPolicy="no-referrer" />
        : <span className="avatar" aria-hidden="true">{user.displayName.slice(0, 1)}</span>}
      <div className="profile-main">
        <p className="profile-name">{user.displayName}{isAdmin && <span className="badge">管理員</span>}</p>
        {!editing && (
          <p className="row-sub">
            {user.seatNumber ? `${user.seatNumber} 號` : '還沒設定座號'}
            <button type="button" className="link-button" onClick={() => setEditing(true)}>{user.seatNumber ? '修改' : '設定'}</button>
          </p>
        )}
      </div>
      {editing && (
        <form className="seat-form" onSubmit={(e) => { e.preventDefault(); void save(); }}>
          <label className="field">
            <span className="field-label">座號（{SEAT_MIN}–{SEAT_MAX}）</span>
            <input className="input" inputMode="numeric" pattern="[0-9]*" value={seat} onChange={(e) => setSeat(e.target.value.replace(/\D/g, ''))} autoFocus aria-invalid={!valid} />
          </label>
          {!valid && <p className="hint">座號要是 {SEAT_MIN} 到 {SEAT_MAX} 之間的數字。</p>}
          <div className="button-row">
            <button type="button" className="button" onClick={() => { setEditing(false); setSeat(user.seatNumber ? String(user.seatNumber) : ''); }}>取消</button>
            <button type="submit" className="button primary" disabled={!valid || busy}>{busy ? '儲存中…' : '儲存'}</button>
          </div>
          {error && <InlineError message={error} />}
        </form>
      )}
    </section>
  );
}

function AdminKeySheet({ onClose }: { onClose: () => void }) {
  const [key, setKey] = useState('');
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const submit = async () => {
    setBusy(true);
    setError('');
    try {
      await loginWithAdminKey(key, name.trim() || '管理員');
      window.location.href = `/admin/?admin_token=${encodeURIComponent(getToken() ?? '')}`;
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };

  return (
    <Sheet title="管理員金鑰登入" onClose={onClose}>
      <form className="add" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
        <label className="field">
          <span className="field-label">管理員金鑰</span>
          <input className="input" type="password" autoComplete="current-password" value={key} onChange={(e) => setKey(e.target.value)} autoFocus />
        </label>
        <label className="field">
          <span className="field-label">顯示名稱</span>
          <input className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder="管理員" maxLength={30} />
        </label>
        <button type="submit" className="button primary wide" disabled={!key.trim() || busy}>{busy ? '登入中…' : '登入'}</button>
        {error && <InlineError message={error} />}
      </form>
    </Sheet>
  );
}
