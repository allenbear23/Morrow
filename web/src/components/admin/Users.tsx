'use client';

import type { ListUsersResponse, UserRecord } from '@shared/contracts';
import { useCallback, useEffect, useState } from 'react';
import { api } from '../../lib/api';
import { Note, useConfirm } from '../Confirm';
import { Icon } from '../Icon';
import { Sheet } from '../Sheet';
import { Panel } from './Panel';

export function UsersTab() {
  const [users, setUsers] = useState<UserRecord[] | null>(null);
  const [error, setError] = useState('');
  const [bindId, setBindId] = useState('');
  const [editingUser, setEditingUser] = useState<UserRecord | null>(null);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const { confirm, sheet } = useConfirm();

  const load = useCallback(() => {
    setError('');
    api<ListUsersResponse>('/api/users')
      .then((r) => setUsers(r.data))
      .catch((e: Error) => setError(e.message));
  }, []);

  useEffect(load, [load]);

  const bind = async () => {
    const id = bindId.trim();
    if (!id) return;
    setNote(null);
    try {
      const r = await api<{ alreadyAdmin?: boolean }>('/api/auth/claim-admin', {
        method: 'POST',
        body: { userId: id },
      });
      setNote({
        ok: true,
        text: r.alreadyAdmin ? '這個帳號本來就是管理員。' : '已設為管理員，對方重新登入後即有管理權限。',
      });
      setBindId('');
      load();
    } catch (e) {
      setNote({ ok: false, text: `沒有設定：${(e as Error).message}` });
    }
  };

  const toggleAdmin = async (u: UserRecord) => {
    const make = !u.is_admin;
    const who = u.display_name || '這位成員';
    if (
      !(await confirm(
        make ? `把 ${who} 設為管理員？` : `取消 ${who} 的管理員？`,
        make ? '對方可以調整推播設定、值日提醒與成員資料。' : '對方之後無法進入管理後台。',
        make ? '設為管理員' : '取消管理員',
        !make
      ))
    ) {
      return;
    }
    try {
      await api(`/api/users/${encodeURIComponent(u.user_id)}/admin`, {
        method: 'POST',
        body: { isAdmin: make },
      });
      load();
    } catch (e) {
      setNote({ ok: false, text: `沒有變更：${(e as Error).message}` });
    }
  };

  const remove = async (u: UserRecord) => {
    const who = u.display_name || '這位成員';
    if (
      !(await confirm(
        `刪除 ${who}？`,
        '會移除這位成員的帳號紀錄與登入工作階段，對方之後可重新透過 LINE 登入。',
        '刪除',
        true
      ))
    ) {
      return;
    }
    try {
      await api(`/api/users/${encodeURIComponent(u.user_id)}`, { method: 'DELETE' });
      load();
    } catch (e) {
      setNote({ ok: false, text: `沒有刪除：${(e as Error).message}` });
    }
  };

  const countPart = users ? `（${users.length} 位）` : '';
  const listTitle = `班級成員名單${countPart}`;

  return (
    <>
      <Panel title="指定管理員" note="貼上對方的 LINE User ID（U 開頭），對方重新用 LINE 登入後就有管理權限。">
        <form
          className="inline-form"
          onSubmit={(e) => {
            e.preventDefault();
            void bind();
          }}
        >
          <input
            className="input"
            value={bindId}
            onChange={(e) => setBindId(e.target.value)}
            placeholder="U 開頭"
            aria-label="LINE User ID"
          />
          <button type="submit" className="button primary" disabled={!bindId.trim()}>
            {'設為管理員'}
          </button>
        </form>
        <Note note={note} />
      </Panel>

      <Panel title={listTitle}>
        {error ? (
          <p className="inline-error">{error}</p>
        ) : !users ? (
          <p className="hint">{'載入中…'}</p>
        ) : users.length === 0 ? (
          <p className="hint">{'還沒有成員登入過。'}</p>
        ) : (
          <ul className="admin-list">
            {users.map((u) => (
              <li key={u.user_id}>
                <button type="button" className="member" onClick={() => setEditingUser(u)}>
                  <span className={`member-seat${u.seat_number == null ? ' is-empty' : ''}`} aria-label={u.seat_number == null ? '沒有座號' : `${u.seat_number} 號`}>
                    {u.seat_number ?? '?'}
                  </span>
                  <span className="member-name">{u.display_name || '未命名'}</span>
                  {(u.is_admin || u.is_env_admin) && <span className="badge">{'管理員'}</span>}
                  <Icon name="chevronRight" />
                </button>
              </li>
            ))}
          </ul>
        )}
      </Panel>

      {editingUser && (
        <MemberSheet
          user={editingUser}
          onToggleAdmin={() => {
            setEditingUser(null);
            void toggleAdmin(editingUser);
          }}
          onRemove={() => {
            setEditingUser(null);
            void remove(editingUser);
          }}
          onClose={() => setEditingUser(null)}
          onSaved={() => {
            setEditingUser(null);
            load();
          }}
        />
      )}
      {sheet}
    </>
  );
}

/** Everything an administrator can change about one member. */
function MemberSheet({
  user,
  onToggleAdmin,
  onRemove,
  onClose,
  onSaved,
}: {
  user: UserRecord;
  onToggleAdmin: () => void;
  onRemove: () => void;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [seat, setSeat] = useState(user.seat_number != null ? String(user.seat_number) : '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const parsed = seat.trim() === '' ? null : Number(seat);
  const valid = parsed === null || (Number.isInteger(parsed) && parsed >= 1 && parsed <= 99);

  const save = async () => {
    if (!valid) return;
    setBusy(true);
    setError('');
    try {
      await api(`/api/users/${encodeURIComponent(user.user_id)}`, {
        method: 'PUT',
        body: { seatNumber: parsed },
      });
      onSaved();
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };

  return (
    <Sheet title={user.display_name || '未命名'} onClose={onClose}>
      <form
        className="admin-form"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <label className="field">
          <span className="field-label">{'座號'}</span>
          <input
            className="input"
            inputMode="numeric"
            pattern="[0-9]*"
            value={seat}
            onChange={(e) => setSeat(e.target.value.replace(/\D/g, ''))}
            maxLength={2}
            aria-invalid={!valid}
          />
        </label>
        {!valid && <p className="hint">{'座號必須在 1 到 99 之間。'}</p>}
        <button type="submit" className="button primary wide" disabled={!valid || busy}>
          {busy ? '儲存中…' : '儲存座號'}
        </button>
        {error && <p className="inline-error">{error}</p>}
      </form>
      <div className="button-row">
        {!user.is_env_admin && (
          <button type="button" className="button" onClick={onToggleAdmin}>
            {user.is_admin ? '取消管理員' : '設為管理員'}
          </button>
        )}
        <button type="button" className="button danger-fill" onClick={onRemove}>
          {'刪除成員'}
        </button>
      </div>
    </Sheet>
  );
}
