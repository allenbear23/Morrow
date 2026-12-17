'use client';

import { useCallback, useEffect, useState } from 'react';
import { api } from '../../lib/api';
import { Note, useConfirm } from '../Confirm';
import { Icon } from '../Icon';
import { Sheet } from '../Sheet';
import { Panel } from './Panel';

type Mode = 'order' | 'fixed_groups' | 'random_cycle' | 'random';
type State = { fixed_groups?: number[][]; anchor_week_start?: string; next_seat?: number };
type Reminder = {
  id: number; title: string; content?: string; mode: Mode; mode_label?: string; send_format?: string;
  count_per_time?: number; schedule_time?: string; seat_min?: number; seat_max?: number; exclude_seats?: string;
  next_seat?: number | null; schedule_days?: string; is_active?: boolean | number; current_state?: State | string | null;
  preview_next_seats?: number[]; today_assigned?: number[];
};
type ActionLog = { action: string; title?: string; next_seat?: number };

const MODE_LABEL: Record<Mode, string> = {
  order: '依座號輪流',
  fixed_groups: '固定分組，每週順延一天',
  random_cycle: '抽籤，抽完一輪才重來',
  random: '每次重新抽籤',
};
const WEEKDAYS = [['1', '一'], ['2', '二'], ['3', '三'], ['4', '四'], ['5', '五'], ['6', '六'], ['0', '日']] as const;
const AI_EXAMPLES = [
  '幫我排平日值日生每天2人，從1號開始依序輪流，排除3號，早上 07:30 提醒',
  '排平日放學環境打掃3人，按照座號順序輪替，放學 16:00 提醒',
  '每週五作業抽查5人，隨機抽籤不重複',
];
// The first Monday the fixed groups were set against in the earlier admin page.
const DEFAULT_ANCHOR = '2026-11-09';
const DEFAULT_SEAT_MAX = 45;

function stateOf(r: Reminder): State {
  if (!r.current_state) return {};
  if (typeof r.current_state === 'string') { try { return JSON.parse(r.current_state) as State; } catch { return {}; } }
  return r.current_state;
}

const seats = (list: number[]) => list.map((s) => `${s} 號`).join('、');

export function SeatRemindersTab() {
  const [list, setList] = useState<Reminder[] | null>(null);
  const [error, setError] = useState('');
  const [editing, setEditing] = useState<Reminder | 'new' | null>(null);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const { confirm, sheet } = useConfirm();

  const load = useCallback(() => {
    setError('');
    api<{ data: Reminder[] }>('/api/seat-reminders').then((r) => setList(r.data)).catch((e: Error) => setError(e.message));
  }, []);
  useEffect(load, [load]);

  const act = async (r: Reminder, kind: 'trigger' | 'reset' | 'delete') => {
    const asks = {
      trigger: [`現在推播「${r.title}」？`, '會馬上選出座號並發到 LINE 群組。', '推播', false],
      reset: [`重設「${r.title}」的進度？`, '輪流或抽籤會從頭開始。', '重設', true],
      delete: [`刪除「${r.title}」？`, '刪了不能復原。', '刪除', true],
    } as const;
    const [title, body, yes, danger] = asks[kind];
    if (!(await confirm(title, body, yes, danger))) return;
    setNote(null);
    try {
      if (kind === 'delete') await api(`/api/seat-reminders/${r.id}`, { method: 'DELETE' });
      else if (kind === 'reset') await api(`/api/seat-reminders/${r.id}/reset`, { method: 'POST' });
      else {
        const res = await api<{ message?: string }>(`/api/seat-reminders/${r.id}/trigger`, { method: 'POST', body: { sendLine: true } });
        setNote({ ok: true, text: res.message || '已推播。' });
      }
      load();
    } catch (e) {
      setNote({ ok: false, text: `沒有完成：${(e as Error).message}` });
    }
  };

  return (
    <>
      <AiPlanner onDone={load} />
      <Panel
        title="座號提醒"
        actions={<button type="button" className="button small-button primary" onClick={() => setEditing('new')}><Icon name="plus" />新增</button>}
      >
        <Note note={note} />
        {error ? <p className="inline-error">{error}</p> : !list ? <p className="hint">載入中…</p> : list.length === 0 ? (
          <p className="hint">還沒有座號提醒。可以按「新增」，或在上面用一句話請 Mo 排。</p>
        ) : (
          <ul className="admin-list">
            {list.map((r) => <ReminderRow key={r.id} r={r} onEdit={() => setEditing(r)} onAct={(k) => void act(r, k)} />)}
          </ul>
        )}
      </Panel>
      {editing && <ReminderForm reminder={editing === 'new' ? null : editing} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); load(); }} />}
      {sheet}
    </>
  );
}

function ReminderRow({ r, onEdit, onAct }: { r: Reminder; onEdit: () => void; onAct: (k: 'trigger' | 'reset' | 'delete') => void }) {
  const state = stateOf(r);
  const next = r.next_seat ?? r.seat_min ?? 1;
  const preview = r.preview_next_seats?.length ? seats(r.preview_next_seats) : `${next} 號`;
  let status = '';
  if (r.today_assigned?.length) {
    status = `今天推播了 ${seats(r.today_assigned)}` + (r.mode === 'order' ? `，下次從 ${next} 號開始（${preview}）` : '');
  } else if (r.mode === 'order') {
    status = `下次從 ${next} 號開始（${preview}）`;
  } else if (r.mode === 'fixed_groups') {
    status = r.preview_next_seats?.length ? `今天這組：${preview}` : '今天不用輪值';
  }
  const days = (r.schedule_days ?? '').split(',').map((d) => WEEKDAYS.find(([v]) => v === d.trim())?.[1]).filter(Boolean).join('、');
  const meta = r.mode === 'fixed_groups'
    ? `${state.fixed_groups?.length ?? 0} 組・${r.schedule_time}・星期${days}`
    : `${r.seat_min ?? 1}–${r.seat_max ?? DEFAULT_SEAT_MAX} 號・每次 ${r.count_per_time ?? 1} 人・${r.schedule_time}・星期${days}${r.exclude_seats ? `・不排 ${r.exclude_seats}` : ''}`;

  return (
    <li className="reminder">
      <div className="reminder-head">
        <span className="row-title">{r.title}</span>
        <span className={`badge${r.is_active ? '' : ' tone-muted'}`}>{r.is_active ? '開啟' : '暫停'}</span>
      </div>
      <p className="row-sub">{r.mode_label || MODE_LABEL[r.mode] || r.mode}{r.content ? `・${r.content}` : ''}</p>
      {status && <p className="reminder-status">{status}</p>}
      <p className="row-sub">{meta}</p>
      <div className="button-row">
        <button type="button" className="button small-button" onClick={onEdit}>修改</button>
        <button type="button" className="button small-button" onClick={() => onAct('trigger')}>現在推播</button>
        <button type="button" className="button small-button" onClick={() => onAct('reset')}>重設進度</button>
        <button type="button" className="button small-button danger" onClick={() => onAct('delete')}>刪除</button>
      </div>
    </li>
  );
}

function AiPlanner({ onDone }: { onDone: () => void }) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);

  const run = async () => {
    if (!text.trim()) return;
    setBusy(true);
    setNote(null);
    try {
      const r = await api<{ message?: string; actionLogs?: ActionLog[] }>('/api/seat-reminders/ai-apply', { method: 'POST', body: { instruction: text.trim() } });
      const done = (r.actionLogs ?? []).map((l) => {
        if (l.action === 'create') return `新增「${l.title}」`;
        if (l.action === 'update') return `修改「${l.title}」`;
        if (l.action === 'set_next_seat') return `「${l.title}」下次從 ${l.next_seat} 號開始`;
        if (l.action === 'delete') return `刪除「${l.title}」`;
        if (l.action === 'reset_state') return `重設「${l.title}」的進度`;
        return `${l.action}「${l.title ?? ''}」`;
      });
      setNote({ ok: true, text: [r.message || 'Mo 排好了。', ...done].join('\n') });
      setText('');
      onDone();
    } catch (e) {
      setNote({ ok: false, text: `沒有排好：${(e as Error).message}` });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Panel title="用一句話請 Mo 排" note="說清楚要排什麼、幾個人、怎麼輪、幾點提醒。Mo 會直接新增或修改下面的座號提醒。">
      <form className="admin-form" onSubmit={(e) => { e.preventDefault(); void run(); }}>
        <textarea className="input" rows={2} value={text} onChange={(e) => setText(e.target.value)} placeholder="例如：排平日值日生每天2人，從5號開始輪流，排除3號和18號，早上07:30提醒" aria-label="排法" />
        <div className="examples">
          {AI_EXAMPLES.map((ex) => <button key={ex} type="button" className="example" onClick={() => setText(ex)}>{ex}</button>)}
        </div>
        <button type="submit" className="button primary wide" disabled={busy || !text.trim()}>{busy ? 'Mo 正在排…' : '請 Mo 排'}</button>
        <Note note={note} />
      </form>
    </Panel>
  );
}

function ReminderForm({ reminder, onClose, onSaved }: { reminder: Reminder | null; onClose: () => void; onSaved: () => void }) {
  const state = reminder ? stateOf(reminder) : {};
  const [f, setF] = useState({
    title: reminder?.title ?? '',
    content: reminder?.content ?? '',
    mode: (reminder?.mode ?? 'order') as Mode,
    count: String(reminder?.count_per_time ?? 1),
    time: reminder?.schedule_time ?? '07:30',
    min: String(reminder?.seat_min ?? 1),
    max: String(reminder?.seat_max ?? DEFAULT_SEAT_MAX),
    exclude: reminder?.exclude_seats ?? '',
    next: String(reminder?.next_seat ?? state.next_seat ?? reminder?.seat_min ?? 1),
    days: new Set((reminder?.schedule_days ?? '1,2,3,4,5').split(',').map((d) => d.trim())),
    active: reminder ? !!reminder.is_active : true,
    groups: (state.fixed_groups ?? []).map((g) => g.join(',')).join('\n'),
    anchor: state.anchor_week_start ?? DEFAULT_ANCHOR,
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const set = <K extends keyof typeof f>(k: K, v: (typeof f)[K]) => setF((x) => ({ ...x, [k]: v }));

  const save = async () => {
    const min = parseInt(f.min, 10) || 1;
    const max = Math.max(min, parseInt(f.max, 10) || DEFAULT_SEAT_MAX);
    const next = f.next.trim() ? parseInt(f.next, 10) : min;
    if (f.mode === 'order' && (Number.isNaN(next) || next < min || next > max)) {
      setError(`下次從幾號開始要在 ${min} 到 ${max} 號之間。`);
      return;
    }
    const days = WEEKDAYS.map(([v]) => v).filter((v) => f.days.has(v)).join(',') || '1,2,3,4,5';
    const body: Record<string, unknown> = {
      title: f.title.trim(), content: f.content.trim(), mode: f.mode, send_format: 'text',
      count_per_time: parseInt(f.count, 10) || 1, schedule_time: f.time, seat_min: min, seat_max: max,
      exclude_seats: f.exclude.trim(), next_seat: next, schedule_days: days, is_active: f.active ? 1 : 0,
    };
    if (f.mode === 'fixed_groups') Object.assign(body, { fixed_groups: f.groups, anchor_week_start: f.anchor });
    setBusy(true);
    setError('');
    try {
      await api(reminder ? `/api/seat-reminders/${reminder.id}` : '/api/seat-reminders', { method: reminder ? 'PUT' : 'POST', body });
      onSaved();
    } catch (e) {
      setError(`沒有儲存：${(e as Error).message}`);
      setBusy(false);
    }
  };

  return (
    <Sheet title={reminder ? '修改座號提醒' : '新增座號提醒'} onClose={onClose}>
      <form className="admin-form" onSubmit={(e) => { e.preventDefault(); void save(); }}>
        <label className="field">
          <span className="field-label">名稱</span>
          <input className="input" value={f.title} onChange={(e) => set('title', e.target.value)} placeholder="例如：值日生、環境打掃" required />
        </label>
        <label className="field">
          <span className="field-label">要做什麼</span>
          <input className="input" value={f.content} onChange={(e) => set('content', e.target.value)} placeholder="例如：擦黑板、放學前確認門窗" />
        </label>
        <label className="field">
          <span className="field-label">怎麼排</span>
          <select className="input" value={f.mode} onChange={(e) => set('mode', e.target.value as Mode)}>
            {(Object.keys(MODE_LABEL) as Mode[]).map((m) => <option key={m} value={m}>{MODE_LABEL[m]}</option>)}
          </select>
        </label>
        {f.mode === 'fixed_groups' ? (
          <>
            <label className="field">
              <span className="field-label">每一組的座號（一行一組，第一行是基準週的星期一）</span>
              <textarea className="input" rows={5} value={f.groups} onChange={(e) => set('groups', e.target.value)} placeholder={'3,10\n2,11\n31,28\n17,34\n20,27'} />
            </label>
            <label className="field">
              <span className="field-label">基準週的星期一</span>
              <input className="input" type="date" value={f.anchor} onChange={(e) => set('anchor', e.target.value)} />
            </label>
          </>
        ) : (
          <>
            <div className="field-pair">
              <label className="field">
                <span className="field-label">最小座號</span>
                <input className="input" type="number" min={1} max={99} value={f.min} onChange={(e) => set('min', e.target.value)} required />
              </label>
              <label className="field">
                <span className="field-label">最大座號</span>
                <input className="input" type="number" min={1} max={99} value={f.max} onChange={(e) => set('max', e.target.value)} required />
              </label>
            </div>
            <div className="field-pair">
              <label className="field">
                <span className="field-label">每次幾人</span>
                <input className="input" type="number" min={1} max={20} value={f.count} onChange={(e) => set('count', e.target.value)} required />
              </label>
              {f.mode === 'order' && (
                <label className="field">
                  <span className="field-label">下次從幾號開始</span>
                  <input className="input" type="number" min={1} max={99} value={f.next} onChange={(e) => set('next', e.target.value)} />
                </label>
              )}
            </div>
            <label className="field">
              <span className="field-label">不排的座號（用逗號分開）</span>
              <input className="input" value={f.exclude} onChange={(e) => set('exclude', e.target.value)} placeholder="例如：3, 18" />
            </label>
          </>
        )}
        <label className="field">
          <span className="field-label">提醒時間</span>
          <input className="input" type="time" value={f.time} onChange={(e) => set('time', e.target.value)} required />
        </label>
        <fieldset className="field weekday-picker">
          <legend className="field-label">哪幾天提醒</legend>
          <div className="segmented">
            {WEEKDAYS.map(([v, label]) => (
              <button
                key={v}
                type="button"
                role="checkbox"
                aria-checked={f.days.has(v)}
                onClick={() => { const d = new Set(f.days); if (d.has(v)) d.delete(v); else d.add(v); set('days', d); }}
              >{label}</button>
            ))}
          </div>
        </fieldset>
        <label className="toggle">
          <input type="checkbox" checked={f.active} onChange={(e) => set('active', e.target.checked)} />
          開啟這個提醒
        </label>
        <button type="submit" className="button primary wide" disabled={busy || !f.title.trim()}>{busy ? '儲存中…' : '儲存'}</button>
        {error && <p className="inline-error">{error}</p>}
      </form>
    </Sheet>
  );
}
