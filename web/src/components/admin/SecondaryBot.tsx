'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../../lib/api';
import { Note, useConfirm } from '../Confirm';
import { Sheet } from '../Sheet';
import { Panel } from './Panel';
import type { Group } from './Settings';
import { loadUsers, type UserRow } from './Users';

type BotStatus = { online?: boolean; login_status?: string; status?: string; user?: { displayName?: string }; profile?: { displayName?: string } };
type QrState = { status?: string; error?: string; qrDataUrl?: string; url?: string; loginUrl?: string; pin?: string; pinCode?: string; user?: { displayName?: string }; profile?: { displayName?: string } };

const POLL_MS = 2000;
const LINE_USER_ID = /^U[0-9a-f]{32}$/i;

function describe(s: BotStatus | null) {
  if (!s) return { text: '查詢中…', tone: 'muted' };
  const login = s.login_status || s.status;
  if (s.online || login === 'logged_in') return { text: `已登入（${s.user?.displayName || s.profile?.displayName || '副帳號'}）`, tone: 'ok' };
  if (login === 'qr_ready') return { text: '等待掃碼', tone: 'warn' };
  if (login === 'logging_in') return { text: '登入中…', tone: 'warn' };
  return { text: '未登入', tone: 'bad' };
}

/** The secondary LINE account that posts the timetable command in the group. */
export function SecondaryBot({ group }: { group: Group | null }) {
  const [status, setStatus] = useState<BotStatus | null>(null);
  const [failed, setFailed] = useState(false);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const [qrOpen, setQrOpen] = useState(false);
  const [mentionOpen, setMentionOpen] = useState(false);
  const { confirm, sheet } = useConfirm();

  const refresh = useCallback(() => {
    setFailed(false);
    api<{ data: BotStatus }>('/api/secondary-bot/status').then((r) => setStatus(r.data)).catch(() => setFailed(true));
  }, []);
  useEffect(refresh, [refresh]);

  const groupName = group ? group.group_name || group.group_id : '';
  const state = failed ? { text: '查不到', tone: 'muted' } : describe(status);

  const trigger = async () => {
    if (!group) { setNote({ ok: false, text: '請先在上面的「推播到哪個群組」選好群組並儲存。' }); return; }
    if (!(await confirm('用副帳號發指令？', `會在「${groupName}」發出課表指令，2.5 秒後自動收回。`, '發送'))) return;
    try {
      const r = await api<{ message?: string; data?: { skipped?: boolean; reason?: string } }>('/api/secondary-bot/trigger', { method: 'POST', body: { target: group.group_id } });
      if (r.data?.skipped) setNote({ ok: false, text: `沒有發送：${r.data.reason || '副帳號略過了這次。'}` });
      else setNote({ ok: true, text: r.message || '已發送，指令會在 2.5 秒後收回。' });
    } catch (e) {
      setNote({ ok: false, text: `沒有發送：${(e as Error).message}` });
    }
  };

  const logout = async () => {
    if (!(await confirm('登出副帳號？', '會清除保存的登入資料，之後要重新掃碼才能用。', '登出', true))) return;
    try {
      await api('/api/secondary-bot/logout', { method: 'POST' });
      setNote({ ok: true, text: '副帳號已登出。' });
      refresh();
    } catch (e) {
      setNote({ ok: false, text: `沒有登出：${(e as Error).message}` });
    }
  };

  return (
    <Panel title="副帳號" note={group ? `跟著推播群組：${groupName}` : '跟著上面的推播群組（還沒選）'} actions={<span className={`badge tone-${state.tone}`}>{state.text}</span>}>
      <div className="button-row">
        <button type="button" className="button" onClick={() => setQrOpen(true)}>掃碼登入</button>
        <button type="button" className="button" onClick={() => void trigger()}>測試發指令</button>
        <button type="button" className="button" onClick={() => setMentionOpen(true)}>測試 @標記</button>
        <button type="button" className="button danger" onClick={() => void logout()}>登出</button>
      </div>
      <Note note={note} />
      {qrOpen && <QrSheet onClose={() => { setQrOpen(false); refresh(); }} />}
      {mentionOpen && <MentionSheet groupName={groupName} onClose={() => setMentionOpen(false)} />}
      {sheet}
    </Panel>
  );
}

function QrSheet({ onClose }: { onClose: () => void }) {
  const [qr, setQr] = useState<QrState>({ status: 'initializing' });
  const timer = useRef<number | null>(null);

  const request = useCallback(async (force = false) => {
    setQr({ status: 'initializing' });
    try {
      const r = await api<{ data?: QrState } & QrState>(`/api/secondary-bot/login-qr${force ? '?force=1' : ''}`);
      setQr(r.data ?? r);
    } catch (e) {
      setQr({ status: 'error', error: (e as Error).message });
    }
  }, []);

  useEffect(() => {
    void request();
    timer.current = window.setInterval(() => {
      api<{ data: QrState }>('/api/secondary-bot/poll-status').then((r) => {
        setQr(r.data);
        if (r.data.status === 'logged_in' && timer.current) { window.clearInterval(timer.current); timer.current = null; }
      }).catch(() => null);
    }, POLL_MS);
    return () => { if (timer.current) window.clearInterval(timer.current); };
  }, [request]);

  const waiting = qr.status === 'waiting_scan' || qr.status === 'waiting_pin' || qr.status === 'qr_ready';
  const link = qr.url || qr.loginUrl;
  const pin = qr.pin || qr.pinCode;
  const who = (qr.user || qr.profile)?.displayName;

  return (
    <Sheet title="副帳號掃碼登入" onClose={onClose}>
      {(qr.status === 'initializing' || qr.status === 'idle') && <p className="sheet-sub">正在產生登入碼…</p>}
      {qr.status === 'logged_in' && <p className="done-note">{who ? `已登入：${who}` : '登入完成。'}</p>}
      {waiting && (
        <div className="qr">
          <p className="sheet-sub">用副帳號的 LINE 掃這個碼。</p>
          {qr.qrDataUrl && <img src={qr.qrDataUrl} alt="LINE 登入 QR Code" width={220} height={220} />}
          {link && <a className="button" href={link} target="_blank" rel="noopener noreferrer">在手機上直接開啟</a>}
          {pin && <p className="qr-pin">手機上要輸入的碼：<strong>{pin}</strong></p>}
        </div>
      )}
      {(qr.status === 'error' || (qr.error && !waiting)) && <p className="inline-error">{qr.error || '登入碼產生失敗，請再試一次。'}</p>}
      <button type="button" className="button wide" onClick={() => void request(true)}>重新產生登入碼</button>
    </Sheet>
  );
}

function MentionSheet({ groupName, onClose }: { groupName: string; onClose: () => void }) {
  const [target, setTarget] = useState(groupName);
  const [kind, setKind] = useState<'all' | 'student' | 'custom'>('all');
  const [users, setUsers] = useState<UserRow[]>([]);
  const [student, setStudent] = useState('');
  const [mid, setMid] = useState('');
  const [name, setName] = useState('');
  const [message, setMessage] = useState('【系統測試】這是一則由副帳號發送的 @ 標記測試訊息，收到請確認藍字標註是否正常。');
  const [unsend, setUnsend] = useState('0');
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    loadUsers().then((list) => setUsers([...list].sort((a, b) => (a.seat_number ?? 999) - (b.seat_number ?? 999)))).catch(() => null);
  }, []);

  const chosen = users.find((u) => u.user_id === student);

  const send = async () => {
    const body: Record<string, unknown> = { target: target.trim(), message: message.trim(), unsendAfterMs: Number(unsend) };
    if (kind === 'all') body.mentionType = 'all';
    else if (kind === 'student') {
      if (!chosen) { setNote({ ok: false, text: '請選一位學生。' }); return; }
      Object.assign(body, { mentionType: 'user', mentionMid: chosen.user_id, mentionName: chosen.display_name || '同學' });
    } else {
      if (!mid.trim().startsWith('U')) { setNote({ ok: false, text: 'LINE User ID 要以 U 開頭。' }); return; }
      Object.assign(body, { mentionType: 'user', mentionMid: mid.trim(), mentionName: name.trim() || '同學' });
    }
    setBusy(true);
    setNote(null);
    try {
      const r = await api<{ data?: { messageId?: string } }>('/api/secondary-bot/send', { method: 'POST', body });
      setNote({ ok: true, text: `已發送到「${target}」${Number(unsend) > 0 ? `，${Number(unsend) / 1000} 秒後收回` : ''}。${r.data?.messageId ? `訊息編號 ${r.data.messageId}` : ''}` });
    } catch (e) {
      setNote({ ok: false, text: `沒有發送：${(e as Error).message}` });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet title="測試 @標記" onClose={onClose}>
      <form className="admin-form" onSubmit={(e) => { e.preventDefault(); void send(); }}>
        <p className="hint">這則訊息會真的發到群組，群組裡的人都看得到。</p>
        <label className="field">
          <span className="field-label">發到哪個群組（名稱或編號）</span>
          <input className="input" value={target} onChange={(e) => setTarget(e.target.value)} required />
        </label>
        <div className="segmented" role="radiogroup" aria-label="標記誰">
          <button type="button" role="radio" aria-checked={kind === 'all'} onClick={() => setKind('all')}>全體</button>
          <button type="button" role="radio" aria-checked={kind === 'student'} onClick={() => setKind('student')}>班上同學</button>
          <button type="button" role="radio" aria-checked={kind === 'custom'} onClick={() => setKind('custom')}>自己輸入</button>
        </div>
        {kind === 'student' && (
          <label className="field">
            <span className="field-label">同學</span>
            <select className="input" value={student} onChange={(e) => setStudent(e.target.value)}>
              <option value="">請選擇</option>
              {users.map((u) => (
                <option key={u.user_id} value={u.user_id}>
                  {u.seat_number != null ? `${u.seat_number} 號 ` : ''}{u.display_name || '未命名'}{LINE_USER_ID.test(u.user_id) ? '' : '（只能文字標記）'}
                </option>
              ))}
            </select>
          </label>
        )}
        {kind === 'custom' && (
          <div className="field-pair">
            <label className="field">
              <span className="field-label">LINE User ID</span>
              <input className="input" value={mid} onChange={(e) => setMid(e.target.value)} placeholder="U 開頭的 33 碼" />
            </label>
            <label className="field">
              <span className="field-label">顯示名字</span>
              <input className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder="同學" />
            </label>
          </div>
        )}
        <label className="field">
          <span className="field-label">訊息內容</span>
          <textarea className="input" rows={3} value={message} onChange={(e) => setMessage(e.target.value)} required />
        </label>
        <label className="field">
          <span className="field-label">發出後收回</span>
          <select className="input" value={unsend} onChange={(e) => setUnsend(e.target.value)}>
            <option value="0">不收回</option>
            <option value="3000">3 秒後</option>
            <option value="5000">5 秒後</option>
            <option value="10000">10 秒後</option>
          </select>
        </label>
        <button type="submit" className="button primary wide" disabled={busy || !target.trim()}>{busy ? '發送中…' : '發送'}</button>
        <Note note={note} />
      </form>
    </Sheet>
  );
}
