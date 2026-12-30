'use client';

import type { ListUsersResponse, UserRecord } from '@shared/contracts';
import { useCallback, useEffect, useState } from 'react';
import { api } from '../../lib/api';
import { Note, useConfirm } from '../Confirm';
import { InlineError } from '../Controls';
import { Group } from '../Group';
import { Icon } from '../Icon';
import { Sheet } from '../Sheet';
import { ListSkeleton } from '../Skeleton';

export function UsersTab() {
  const [users, setUsers] = useState<UserRecord[] | null>(null);
  const [error, setError] = useState('');
  const [bindId, setBindId] = useState('');
  const [binding, setBinding] = useState(false);
  const [bindBusy, setBindBusy] = useState(false);
  const [actionBusy, setActionBusy] = useState(false);
  const [editingUser, setEditingUser] = useState<UserRecord | null>(null);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const [bindNote, setBindNote] = useState<{ ok: boolean; text: string } | null>(null);
  const { confirm, sheet } = useConfirm();

  const openBind = () => {
    setBindNote(null);
    setBinding(true);
  };
  const closeBind = () => {
    setBinding(false);
    setBindNote(null);
  };

  const load = useCallback(() => {
    setError('');
    api<ListUsersResponse>('/api/users')
      .then((r) => setUsers(r.data))
      .catch((e: Error) => setError(e.message));
  }, []);

  useEffect(load, [load]);

  const bind = async () => {
    const id = bindId.trim();
    if (!id || bindBusy) return;
    setBindBusy(true);
    setBindNote(null);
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
      closeBind();
      load();
    } catch (e) {
      setBindNote({ ok: false, text: `沒有設定：${(e as Error).message}` });
    } finally {
      setBindBusy(false);
    }
  };

  const toggleAdmin = async (u: UserRecord) => {
    if (actionBusy) return;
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
    setActionBusy(true);
    try {
      await api(`/api/users/${encodeURIComponent(u.user_id)}/admin`, {
        method: 'POST',
        body: { isAdmin: make },
      });
      load();
    } catch (e) {
      setNote({ ok: false, text: `沒有變更：${(e as Error).message}` });
    } finally {
      setActionBusy(false);
    }
  };

  const remove = async (u: UserRecord) => {
    if (actionBusy) return;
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
    setActionBusy(true);
    try {
      await api(`/api/users/${encodeURIComponent(u.user_id)}`, { method: 'DELETE' });
      load();
    } catch (e) {
      setNote({ ok: false, text: `沒有刪除：${(e as Error).message}` });
    } finally {
      setActionBusy(false);
    }
  };

  return (
    <>
      <Group
        title={users ? `${users.length} 個人` : '成員'}
        tool={
          <button type="button" className="key is-small" onClick={openBind}>
            {'加管理員'}
          </button>
        }
      >
        <Note note={note} />
        {error ? (
          <InlineError message={error} onRetry={load} />
        ) : !users ? (
          <ListSkeleton rows={5} />
        ) : (
          <ul className="list">
            {users.length === 0 && <li className="board-empty">{'還沒有人登入過'}</li>}
            {users.map((u) => (
              <li key={u.user_id}>
                <button type="button" className="member" onClick={() => setEditingUser(u)}>
                  <span className={`member-seat${u.seat_number == null ? ' is-empty' : ''}`} aria-label={u.seat_number == null ? '沒有座號' : `${u.seat_number} 號`}>
                    {u.seat_number ?? '?'}
                  </span>
                  <span className="member-name">{u.display_name || '沒有名字'}</span>
                  {(u.is_admin || u.is_env_admin) && <span className="tag">{'管理員'}</span>}
                  <Icon name="chevronRight" />
                </button>
              </li>
            ))}
          </ul>
        )}
      </Group>

      {binding && (
        <Sheet title="加管理員" onClose={closeBind}>
          <form
            className="edit"
            onSubmit={(e) => {
              e.preventDefault();
              void bind();
            }}
          >
            <input
              className="input"
              value={bindId}
              onChange={(e) => setBindId(e.target.value)}
              placeholder="U 開頭的 LINE ID"
              aria-label="LINE User ID"
              autoFocus
            />
            <button type="submit" className="key is-main is-big" disabled={!bindId.trim() || bindBusy}>
              {bindBusy ? '設定中…' : '設為管理員'}
            </button>
            <Note note={bindNote} />
          </form>
        </Sheet>
      )}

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
    <Sheet title={user.display_name || '沒有名字'} onClose={onClose}>
      <form
        className="edit"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <div className="add-line is-wide">
          <input
            className="input"
            aria-label="座號"
            placeholder="幾號"
            inputMode="numeric"
            pattern="[0-9]*"
            value={seat}
            onChange={(e) => setSeat(e.target.value.replace(/\D/g, ''))}
            maxLength={2}
            aria-invalid={!valid}
          />
          <button type="submit" className="key is-main" disabled={!valid || busy}>
            {busy ? '儲存中…' : '存好'}
          </button>
        </div>
        {!valid && <InlineError message="座號是 1 到 99。" />}
        {error && <InlineError message={error} />}
        <div className="key-pair">
          {!user.is_env_admin && (
            <button type="button" className="key" onClick={onToggleAdmin}>
              {user.is_admin ? '取消管理員' : '設為管理員'}
            </button>
          )}
          <button type="button" className="key cat-exam" onClick={onRemove}>
            {'刪除'}
          </button>
        </div>
      </form>
    </Sheet>
  );
}
