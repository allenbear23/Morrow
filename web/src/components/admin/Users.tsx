'use client';

import { useCallback, useEffect, useState } from 'react';
import { api } from '../../lib/api';
import { Note, useConfirm } from '../Confirm';
import { Panel } from './Panel';

export type UserRow = { user_id: string; display_name?: string; seat_number?: number | null; is_admin?: boolean | number; is_env_admin?: boolean | number };

export async function loadUsers() {
  return (await api<{ data: UserRow[] }>('/api/users')).data;
}

export function UsersTab() {
  const [users, setUsers] = useState<UserRow[] | null>(null);
  const [error, setError] = useState('');
  const [bindId, setBindId] = useState('');
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const { confirm, sheet } = useConfirm();

  const load = useCallback(() => {
    setError('');
    loadUsers().then(setUsers).catch((e: Error) => setError(e.message));
  }, []);
  useEffect(load, [load]);

  const bind = async () => {
    const id = bindId.trim();
    if (!id) return;
    setNote(null);
    try {
      const r = await api<{ alreadyAdmin?: boolean }>('/api/auth/claim-admin', { method: 'POST', body: { targetUserId: id } });
      setNote({ ok: true, text: r.alreadyAdmin ? '這個帳號本來就是管理員。' : '已設為管理員，對方重新用 LINE 登入就有管理權限。' });
      setBindId('');
      load();
    } catch (e) {
      setNote({ ok: false, text: `沒有設定：${(e as Error).message}` });
    }
  };

  const toggle = async (u: UserRow) => {
    const make = !u.is_admin;
    const who = u.display_name || '這位使用者';
    if (!(await confirm(make ? `把 ${who} 設為管理員？` : `取消 ${who} 的管理員？`, make ? '對方可以改推播設定、值日和使用者。' : '對方之後不能再進管理頁。', make ? '設為管理員' : '取消管理員', !make))) return;
    try {
      await api(`/api/users/${encodeURIComponent(u.user_id)}/admin`, { method: 'POST', body: { isAdmin: make } });
      load();
    } catch (e) {
      setNote({ ok: false, text: `沒有改成：${(e as Error).message}` });
    }
  };

  const remove = async (u: UserRow) => {
    const who = u.display_name || '這位使用者';
    if (!(await confirm(`刪除 ${who}？`, '會刪掉這個人的資料和登入，刪了不能復原。對方之後可以重新登入。', '刪除', true))) return;
    try {
      await api(`/api/users/${encodeURIComponent(u.user_id)}`, { method: 'DELETE' });
      load();
    } catch (e) {
      setNote({ ok: false, text: `沒有刪除：${(e as Error).message}` });
    }
  };

  return (
    <>
      <Panel title="加一位管理員" note="貼上對方的 LINE User ID（U 開頭）。對方重新用 LINE 登入後就有管理權限。">
        <form className="inline-form" onSubmit={(e) => { e.preventDefault(); void bind(); }}>
          <input className="input" value={bindId} onChange={(e) => setBindId(e.target.value)} placeholder="U 開頭的 LINE User ID" aria-label="LINE User ID" />
          <button type="submit" className="button primary" disabled={!bindId.trim()}>設為管理員</button>
        </form>
        <Note note={note} />
      </Panel>
      <Panel title={`登入過的人${users ? `（${users.length} 位）` : ''}`}>
        {error ? <p className="inline-error">{error}</p> : !users ? <p className="hint">載入中…</p> : users.length === 0 ? <p className="hint">還沒有人登入過。</p> : (
          <ul className="admin-list">
            {users.map((u) => (
              <li key={u.user_id} className="admin-row">
                <span className="row-main">
                  <span className="row-title">{u.display_name || '未命名'}{u.is_admin ? <span className="badge">管理員</span> : null}</span>
                  <span className="row-sub">{u.seat_number != null ? `${u.seat_number} 號` : '沒設座號'}</span>
                </span>
                {!u.is_env_admin && (
                  <button type="button" className="button small-button" onClick={() => void toggle(u)}>{u.is_admin ? '取消管理員' : '設為管理員'}</button>
                )}
                <button type="button" className="button small-button danger" onClick={() => void remove(u)}>刪除</button>
              </li>
            ))}
          </ul>
        )}
      </Panel>
      {sheet}
    </>
  );
}
