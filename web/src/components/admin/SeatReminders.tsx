'use client';

import type {
  CreateSeatReminderRequest,
  SeatReminder,
  SeatReminderFormat,
  SeatReminderMode,
} from '@shared/contracts';
import { useCallback, useEffect, useState } from 'react';
import { api } from '../../lib/api';
import { Note, useConfirm } from '../Confirm';
import { Icon } from '../Icon';
import { Sheet } from '../Sheet';
import { Panel } from './Panel';

const MODE_LABEL: Record<SeatReminderMode, string> = {
  order: '依座號輪流',
  fixed_groups: '固定分組，每週順延一天',
  random_cycle: '循環抽籤，抽完一輪才重來',
  random: '每次重新抽籤',
};

const FORMAT_LABEL: Record<SeatReminderFormat, string> = {
  text: '純文字',
  card: 'Flex 卡片',
  both: '文字 + 卡片',
};

const WEEKDAYS = [
  ['1', '一'],
  ['2', '二'],
  ['3', '三'],
  ['4', '四'],
  ['5', '五'],
  ['6', '六'],
  ['0', '日'],
] as const;

const AI_EXAMPLES = [
  '幫我排平日值日生每天2人，從1號開始依序輪流，排除3號，早上 07:30 提醒',
  '排平日放學環境打掃3人，按照座號順序輪替，放學 16:00 提醒',
  '每週五作業抽查5人，循環抽籤不重複',
];

const DEFAULT_ANCHOR = '2026-11-09';
const DEFAULT_SEAT_MAX = 45;
const GROUP_SPLIT_RE = new RegExp('[,\\s\\u3001]+');

type ReminderState = {
  fixed_groups?: number[][];
  anchor_week_start?: string;
  next_seat?: number;
};

type ExtendedReminder = SeatReminder & {
  next_seat?: number | null;
  preview_next_seats?: number[];
  today_assigned?: number[];
};

function stateOf(r: SeatReminder): ReminderState {
  return (r.current_state ?? {}) as ReminderState;
}

const formatSeats = (list: number[]) => list.map((s) => `${s} 號`).join('、');

export function SeatRemindersTab() {
  const [list, setList] = useState<ExtendedReminder[] | null>(null);
  const [error, setError] = useState('');
  const [editing, setEditing] = useState<ExtendedReminder | 'new' | null>(null);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const { confirm, sheet } = useConfirm();

  const load = useCallback(() => {
    setError('');
    api<{ data: ExtendedReminder[] }>('/api/seat-reminders')
      .then((r) => setList(r.data))
      .catch((e: Error) => setError(e.message));
  }, []);

  useEffect(load, [load]);

  const act = async (r: ExtendedReminder, kind: 'trigger' | 'reset' | 'delete') => {
    const asks = {
      trigger: [`現在推播「${r.title}」？`, '會馬上選出座號並發到 LINE 群組。', '推播', false],
      reset: [`重設「${r.title}」的進度？`, '輪流或抽籤會從頭開始。', '重設', true],
      delete: [`刪除「${r.title}」？`, '刪了不能復原。', '刪除', true],
    } as const;
    const [title, body, yes, danger] = asks[kind];
    if (!(await confirm(title, body, yes, danger))) return;
    setNote(null);
    try {
      if (kind === 'delete') {
        await api(`/api/seat-reminders/${r.id}`, { method: 'DELETE' });
        setNote({ ok: true, text: `已刪除「${r.title}」。` });
      } else if (kind === 'reset') {
        await api(`/api/seat-reminders/${r.id}/reset`, { method: 'POST' });
        setNote({ ok: true, text: `已重設「${r.title}」的進度。` });
      } else {
        const res = await api<{
          message?: string;
          data?: { pushSent?: boolean; pushError?: string | null };
        }>(`/api/seat-reminders/${r.id}/trigger`, {
          method: 'POST',
          body: { sendLine: true },
        });
        const pushFailed = res.data?.pushSent === false;
        setNote({
          ok: !pushFailed,
          text:
            res.message ||
            (pushFailed ? '已排定號碼，但 LINE 推播失敗。' : '已推播。'),
        });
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
        title="座號與值日提醒"
        actions={
          <button type="button" className="button small-button primary" onClick={() => setEditing('new')}>
            <Icon name="plus" />
            <span>{'新增'}</span>
          </button>
        }
      >
        <Note note={note} />
        {error ? (
          <p className="inline-error">{error}</p>
        ) : !list ? (
          <p className="hint">{'載入中…'}</p>
        ) : list.length === 0 ? (
          <p className="hint">{'還沒有值日提醒。可以按「新增」，或在上方用一句話請 Mo 排。'}</p>
        ) : (
          <ul className="admin-list">
            {list.map((r) => (
              <ReminderRow key={r.id} r={r} onEdit={() => setEditing(r)} onAct={(k) => void act(r, k)} />
            ))}
          </ul>
        )}
      </Panel>
      {editing && (
        <ReminderForm
          reminder={editing === 'new' ? null : editing}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            load();
          }}
        />
      )}
      {sheet}
    </>
  );
}

function ReminderRow({
  r,
  onEdit,
  onAct,
}: {
  r: ExtendedReminder;
  onEdit: () => void;
  onAct: (k: 'trigger' | 'reset' | 'delete') => void;
}) {
  const state = stateOf(r);
  const nextSeat = r.next_seat ?? state.next_seat ?? r.seat_min;
  const preview = r.preview_next_seats?.length ? formatSeats(r.preview_next_seats) : `${nextSeat} 號`;
  let status = '';
  if (r.today_assigned?.length) {
    status = `今天已排定 ${formatSeats(r.today_assigned)}`;
  } else if (r.mode === 'order') {
    status = `下次從 ${nextSeat} 號開始（${preview}）`;
  } else if (r.mode === 'fixed_groups') {
    status = r.preview_next_seats?.length ? `本次分組：${preview}` : `${state.fixed_groups?.length ?? 0} 組固定輪替`;
  }

  const days = r.schedule_days
    .split(',')
    .map((d) => WEEKDAYS.find(([v]) => v === d.trim())?.[1])
    .filter(Boolean)
    .join('、');

  const excludePart = r.exclude_seats ? `・排除 ${r.exclude_seats}` : '';
  const meta =
    r.mode === 'fixed_groups'
      ? `${state.fixed_groups?.length ?? 0} 組・${r.schedule_time}・星期${days}・${FORMAT_LABEL[r.send_format]}`
      : `${r.seat_min}–${r.seat_max} 號・每次 ${r.count_per_time} 人・${r.schedule_time}・星期${days}${excludePart}`;

  const contentPart = r.content ? `・${r.content}` : '';
  const subtitle = `${MODE_LABEL[r.mode]}${contentPart}`;

  return (
    <li className="reminder">
      <div className="reminder-head">
        <span className="row-title">{r.title}</span>
        <span className={`badge${r.is_active ? ' tone-ok' : ' tone-muted'}`}>{r.is_active ? '開啟' : '暫停'}</span>
      </div>
      <p className="row-sub">{subtitle}</p>
      {status && <p className="reminder-status">{status}</p>}
      <p className="row-sub">{meta}</p>
      <div className="button-row">
        <button type="button" className="button small-button" onClick={onEdit}>
          {'修改'}
        </button>
        <button type="button" className="button small-button" onClick={() => onAct('trigger')}>
          {'現在推播'}
        </button>
        <button type="button" className="button small-button" onClick={() => onAct('reset')}>
          {'重設進度'}
        </button>
        <button type="button" className="button small-button danger" onClick={() => onAct('delete')}>
          {'刪除'}
        </button>
      </div>
    </li>
  );
}

type PlanReply = {
  message?: string;
  summary?: string;
  reminders?: CreateSeatReminderRequest[];
  data?: { reminders?: CreateSeatReminderRequest[]; summary?: string };
};

function AiPlanner({ onDone }: { onDone: () => void }) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [planned, setPlanned] = useState<CreateSeatReminderRequest[] | null>(null);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);

  const generatePlan = async () => {
    if (!text.trim()) return;
    setBusy(true);
    setNote(null);
    setPlanned(null);
    try {
      const r = await api<PlanReply>('/api/seat-reminders/ai-plan', {
        method: 'POST',
        body: { instruction: text.trim() },
      });
      const list = r.reminders ?? r.data?.reminders ?? [];
      if (list.length === 0) {
        setNote({ ok: false, text: r.message || r.summary || 'Mo 無法從這句話拆出提醒規則，請試著寫清楚時間與人數。' });
      } else {
        setPlanned(list);
        setNote({ ok: true, text: r.summary || r.message || `Mo 幫你規劃了 ${list.length} 條規則，確認後即可套用。` });
      }
    } catch (e) {
      setNote({ ok: false, text: `規劃失敗：${(e as Error).message}` });
    } finally {
      setBusy(false);
    }
  };

  const applyPlan = async () => {
    if (!planned || planned.length === 0) return;
    setBusy(true);
    setNote(null);
    try {
      const r = await api<{ message?: string }>('/api/seat-reminders/ai-apply', {
        method: 'POST',
        body: { reminders: planned },
      });
      setNote({ ok: true, text: r.message || `已成功套用 ${planned.length} 條值日規則。` });
      setPlanned(null);
      setText('');
      onDone();
    } catch (e) {
      setNote({ ok: false, text: `套用失敗：${(e as Error).message}` });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Panel title="AI 值日規則產生器" note="用一句話描述輪替規則、人數與提醒時間，Mo 會產生結構化設定供確認後套用。">
      <form
        className="admin-form"
        onSubmit={(e) => {
          e.preventDefault();
          void generatePlan();
        }}
      >
        <textarea
          className="input"
          rows={2}
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder="例如：排平日值日生每天2人，從5號開始輪流，排除3號和18號，早上07:30提醒"
          aria-label="自然語言值日規則"
        />
        <div className="examples">
          {AI_EXAMPLES.map((ex) => (
            <button key={ex} type="button" className="example" onClick={() => setText(ex)}>
              {ex}
            </button>
          ))}
        </div>
        <button type="submit" className="button primary wide" disabled={busy || !text.trim()}>
          {busy ? '處理中…' : '請 Mo 產生規則'}
        </button>

        {planned && planned.length > 0 && (
          <div className="reserved-card">
            <strong>{`預覽將套用的規則（${planned.length} 項）`}</strong>
            {planned.map((p, i) => {
              const summaryLine = `${i + 1}. ${p.title}（${MODE_LABEL[p.mode ?? 'order']}・${p.schedule_time ?? '07:30'}・每次 ${p.count_per_time ?? 1} 人）`;
              return (
                <div key={i} className="hint">
                  {summaryLine}
                </div>
              );
            })}
            <div className="button-row">
              <button type="button" className="button" onClick={() => setPlanned(null)} disabled={busy}>
                {'捨棄'}
              </button>
              <button type="button" className="button primary" onClick={() => void applyPlan()} disabled={busy}>
                {'確認套用'}
              </button>
            </div>
          </div>
        )}

        <Note note={note} />
      </form>
    </Panel>
  );
}

function parseFixedGroups(raw: string): number[][] {
  return raw
    .split('\n')
    .map((line) =>
      line
        .split(GROUP_SPLIT_RE)
        .map((n) => parseInt(n.trim(), 10))
        .filter((n) => Number.isInteger(n) && n >= 1 && n <= 99)
    )
    .filter((group) => group.length > 0);
}

function ReminderForm({
  reminder,
  onClose,
  onSaved,
}: {
  reminder: ExtendedReminder | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const state = reminder ? stateOf(reminder) : {};
  const [f, setF] = useState({
    title: reminder?.title ?? '',
    content: reminder?.content ?? '',
    mode: (reminder?.mode ?? 'order') as SeatReminderMode,
    sendFormat: (reminder?.send_format ?? 'text') as SeatReminderFormat,
    count: String(reminder?.count_per_time ?? 1),
    time: reminder?.schedule_time ?? '07:30',
    min: String(reminder?.seat_min ?? 1),
    max: String(reminder?.seat_max ?? DEFAULT_SEAT_MAX),
    exclude: reminder?.exclude_seats ?? '',
    next: String(reminder?.next_seat ?? state.next_seat ?? reminder?.seat_min ?? 1),
    days: new Set((reminder?.schedule_days ?? '1,2,3,4,5').split(',').map((d) => d.trim())),
    active: reminder ? Boolean(reminder.is_active) : true,
    groups: (state.fixed_groups ?? []).map((g) => g.join(',')).join('\n'),
    anchor: state.anchor_week_start ?? DEFAULT_ANCHOR,
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const set = <K extends keyof typeof f>(k: K, v: (typeof f)[K]) => setF((x) => ({ ...x, [k]: v }));

  const save = async () => {
    const min = Math.max(1, Math.min(99, parseInt(f.min, 10) || 1));
    const max = Math.max(min, Math.min(99, parseInt(f.max, 10) || DEFAULT_SEAT_MAX));
    const nextSeat = f.next.trim() ? parseInt(f.next, 10) : min;
    if (f.mode === 'order' && (Number.isNaN(nextSeat) || nextSeat < min || nextSeat > max)) {
      setError(`下次從幾號開始要在 ${min} 到 ${max} 號之間。`);
      return;
    }
    const days =
      WEEKDAYS.map(([v]) => v)
        .filter((v) => f.days.has(v))
        .join(',') || '1,2,3,4,5';

    const currentState: Record<string, unknown> =
      f.mode === 'fixed_groups'
        ? { fixed_groups: parseFixedGroups(f.groups), anchor_week_start: f.anchor }
        : f.mode === 'order'
          ? { next_seat: nextSeat }
          : {};

    const body: CreateSeatReminderRequest = {
      title: f.title.trim(),
      content: f.content.trim(),
      mode: f.mode,
      send_format: f.sendFormat,
      count_per_time: Math.max(1, Math.min(45, parseInt(f.count, 10) || 1)),
      schedule_time: f.time,
      seat_min: min,
      seat_max: max,
      exclude_seats: f.exclude.trim(),
      schedule_days: days,
      current_state: currentState,
      is_active: f.active,
    };

    setBusy(true);
    setError('');
    try {
      await api(reminder ? `/api/seat-reminders/${reminder.id}` : '/api/seat-reminders', {
        method: reminder ? 'PUT' : 'POST',
        body,
      });
      onSaved();
    } catch (e) {
      setError(`沒有儲存：${(e as Error).message}`);
      setBusy(false);
    }
  };

  return (
    <Sheet title={reminder ? '修改值日提醒' : '新增值日提醒'} onClose={onClose}>
      <form
        className="admin-form"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <label className="field">
          <span className="field-label">{'名稱'}</span>
          <input
            className="input"
            value={f.title}
            onChange={(e) => set('title', e.target.value)}
            placeholder="例如：值日生、環境打掃"
            required
          />
        </label>
        <label className="field">
          <span className="field-label">{'提醒內容'}</span>
          <input
            className="input"
            value={f.content}
            onChange={(e) => set('content', e.target.value)}
            placeholder="例如：擦黑板、放學前確認門窗"
          />
        </label>

        <div className="field-pair">
          <label className="field">
            <span className="field-label">{'輪替模式'}</span>
            <select
              className="input"
              value={f.mode}
              onChange={(e) => set('mode', e.target.value as SeatReminderMode)}
            >
              {(Object.keys(MODE_LABEL) as SeatReminderMode[]).map((m) => (
                <option key={m} value={m}>
                  {MODE_LABEL[m]}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span className="field-label">{'推播格式'}</span>
            <select
              className="input"
              value={f.sendFormat}
              onChange={(e) => set('sendFormat', e.target.value as SeatReminderFormat)}
            >
              {(Object.keys(FORMAT_LABEL) as SeatReminderFormat[]).map((fmt) => (
                <option key={fmt} value={fmt}>
                  {FORMAT_LABEL[fmt]}
                </option>
              ))}
            </select>
          </label>
        </div>

        {f.mode === 'fixed_groups' ? (
          <>
            <label className="field">
              <span className="field-label">{'每組座號（一行一組，第一行對應基準週星期一）'}</span>
              <textarea
                className="input"
                rows={5}
                value={f.groups}
                onChange={(e) => set('groups', e.target.value)}
                placeholder={'3,10\n2,11\n31,28\n17,34\n20,27'}
              />
            </label>
            <label className="field">
              <span className="field-label">{'基準週星期一'}</span>
              <input
                className="input"
                type="date"
                value={f.anchor}
                onChange={(e) => set('anchor', e.target.value)}
              />
            </label>
          </>
        ) : (
          <>
            <div className="field-pair">
              <label className="field">
                <span className="field-label">{'最小座號'}</span>
                <input
                  className="input"
                  type="number"
                  min={1}
                  max={99}
                  value={f.min}
                  onChange={(e) => set('min', e.target.value)}
                  required
                />
              </label>
              <label className="field">
                <span className="field-label">{'最大座號'}</span>
                <input
                  className="input"
                  type="number"
                  min={1}
                  max={99}
                  value={f.max}
                  onChange={(e) => set('max', e.target.value)}
                  required
                />
              </label>
            </div>
            <div className="field-pair">
              <label className="field">
                <span className="field-label">{'每次人數'}</span>
                <input
                  className="input"
                  type="number"
                  min={1}
                  max={45}
                  value={f.count}
                  onChange={(e) => set('count', e.target.value)}
                  required
                />
              </label>
              {f.mode === 'order' && (
                <label className="field">
                  <span className="field-label">{'下次從幾號開始'}</span>
                  <input
                    className="input"
                    type="number"
                    min={1}
                    max={99}
                    value={f.next}
                    onChange={(e) => set('next', e.target.value)}
                  />
                </label>
              )}
            </div>
            <label className="field">
              <span className="field-label">{'排除座號（用逗號分開）'}</span>
              <input
                className="input"
                value={f.exclude}
                onChange={(e) => set('exclude', e.target.value)}
                placeholder="例如：3, 18"
              />
            </label>
          </>
        )}

        <label className="field">
          <span className="field-label">{'提醒時間'}</span>
          <input className="input" type="time" value={f.time} onChange={(e) => set('time', e.target.value)} required />
        </label>

        <fieldset className="field weekday-picker">
          <legend className="field-label">{'提醒星期'}</legend>
          <div className="segmented">
            {WEEKDAYS.map(([v, label]) => (
              <button
                key={v}
                type="button"
                role="checkbox"
                aria-checked={f.days.has(v)}
                onClick={() => {
                  const d = new Set(f.days);
                  if (d.has(v)) d.delete(v);
                  else d.add(v);
                  set('days', d);
                }}
              >
                {label}
              </button>
            ))}
          </div>
        </fieldset>

        <label className="toggle">
          <input type="checkbox" checked={f.active} onChange={(e) => set('active', e.target.checked)} />
          <span>{'開啟這個提醒'}</span>
        </label>

        <button type="submit" className="button primary wide" disabled={busy || !f.title.trim()}>
          {busy ? '儲存中…' : '儲存'}
        </button>
        {error && <p className="inline-error">{error}</p>}
      </form>
    </Sheet>
  );
}
