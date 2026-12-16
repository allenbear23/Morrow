'use client';

import { useEffect, useState } from 'react';
import { SeatRemindersTab } from '../../components/admin/SeatReminders';
import { SettingsTab } from '../../components/admin/Settings';
import { UsersTab } from '../../components/admin/Users';
import { useConfirm } from '../../components/Confirm';
import { Icon } from '../../components/Icon';
import { PageHead } from '../../components/PageHead';
import { logout } from '../../lib/auth';
import { useApp } from '../../lib/store';

type Tab = 'push' | 'seats' | 'people';
const TABS: [Tab, string][] = [['push', '推播'], ['seats', '座號提醒'], ['people', '人員']];

export default function AdminPage() {
  const app = useApp();
  const [tab, setTab] = useState<Tab>('push');
  const { confirm, sheet } = useConfirm();

  // The address carries the sign-in once so the server can set its cookie; it is not kept in history.
  useEffect(() => {
    if (window.location.search.includes('admin_token')) window.history.replaceState(null, '', window.location.pathname);
  }, []);

  const signOut = async () => {
    if (!(await confirm('登出管理員？', '登出後要重新登入才能回到管理頁。', '登出', true))) return;
    await logout();
    window.location.href = '/';
  };

  return (
    <main>
      <PageHead
        title="管理"
        sub={app.user?.displayName ?? '管理員'}
        actions={
          <>
            <a className="icon-button glass" href="/me/" aria-label="回到我的"><Icon name="close" /></a>
          </>
        }
      />
      <div className="page-body">
        <div className="segmented" role="tablist" aria-label="管理項目">
          {TABS.map(([id, label]) => (
            <button key={id} type="button" role="tab" aria-selected={tab === id} onClick={() => setTab(id)}>{label}</button>
          ))}
        </div>
        {tab === 'push' && <SettingsTab />}
        {tab === 'seats' && <SeatRemindersTab />}
        {tab === 'people' && <UsersTab />}
        <button type="button" className="button danger wide" onClick={() => void signOut()}>
          <Icon name="logout" />登出管理員
        </button>
      </div>
      {sheet}
    </main>
  );
}
