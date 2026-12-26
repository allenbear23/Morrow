'use client';

import dynamic from 'next/dynamic';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { AdminKeyForm } from '../../components/AdminKeyForm';
import { useConfirm } from '../../components/Confirm';
import { Icon } from '../../components/Icon';
import { Scene } from '../../components/Scene';
import { BlankSay, ListSkeleton } from '../../components/Skeleton';
import { askToSignOut } from '../../lib/auth';
import { useApp } from '../../lib/store';

const TabFallback = () => <ListSkeleton rows={4} />;
const SettingsTab = dynamic(() => import('../../components/admin/Settings').then((m) => m.SettingsTab), { loading: TabFallback });
const SeatRemindersTab = dynamic(() => import('../../components/admin/SeatReminders').then((m) => m.SeatRemindersTab), { loading: TabFallback });
const UsersTab = dynamic(() => import('../../components/admin/Users').then((m) => m.UsersTab), { loading: TabFallback });
const SecondaryBotTab = dynamic(() => import('../../components/admin/SecondaryBot').then((m) => m.SecondaryBotTab), { loading: TabFallback });
const GoogleClassroomTab = dynamic(() => import('../../components/admin/GoogleClassroom').then((m) => m.GoogleClassroomTab), { loading: TabFallback });

type Section = 'push' | 'seats' | 'people' | 'secondary' | 'classroom';

const SECTIONS: { id: Section; label: string; say: string }[] = [
  { id: 'push', label: '推播', say: '每天幾點發？' },
  { id: 'seats', label: '值日', say: '輪到誰值日？' },
  { id: 'people', label: '成員', say: '班上有誰？' },
  { id: 'secondary', label: '副帳號', say: '副帳號還好嗎？' },
  { id: 'classroom', label: 'Classroom', say: '教室裡有新作業嗎？' },
];

export default function AdminPage() {
  const app = useApp();
  const [section, setSection] = useState<Section>('push');
  const { confirm, sheet } = useConfirm();

  // Remove any legacy query-string credentials immediately without preserving them in browser history.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get('tab') === 'classroom') {
      setSection('classroom');
    }
    if (window.location.search.includes('admin_token')) {
      window.history.replaceState(null, '', window.location.pathname);
    }
  }, []);

  const signOut = async () => {
    if (!(await askToSignOut(confirm, '登出管理員？', '要再登入一次才能回來。'))) return;
    app.setUser(null, false);
    window.location.href = '/';
  };

  const say = !app.sessionReady
    ? <BlankSay />
    : app.isAdmin
      ? (SECTIONS.find((s) => s.id === section)?.say ?? '')
      : '這裡要管理員';

  return (
    <main className="page">
      <Scene
        title="管理"
        say={say}
        left={
          <Link href="/me/" className="key is-square is-sky" aria-label="回到我的">
            <Icon name="chevronLeft" />
          </Link>
        }
        right={
          app.isAdmin && (
            <button type="button" className="key is-square is-sky" aria-label="登出管理員" onClick={() => void signOut()}>
              <Icon name="logout" />
            </button>
          )
        }
      />
      <div className="ground is-narrow is-stack">
        {!app.sessionReady ? (
          <ListSkeleton rows={3} />
        ) : !app.isAdmin ? (
          <AdminKeyForm />
        ) : (
          <>
            <div className="segmented" role="tablist" aria-label="管理的項目">
              {SECTIONS.map((s) => (
                <button key={s.id} type="button" role="tab" aria-selected={section === s.id} onClick={() => setSection(s.id)}>
                  {s.label}
                </button>
              ))}
            </div>
            {section === 'push' && <SettingsTab />}
            {section === 'seats' && <SeatRemindersTab />}
            {section === 'people' && <UsersTab />}
            {section === 'secondary' && <SecondaryBotTab />}
            {section === 'classroom' && <GoogleClassroomTab />}
          </>
        )}
      </div>
      {sheet}
    </main>
  );
}
