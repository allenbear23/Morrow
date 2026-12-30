'use client';

import type {
  CreateSeatReminderRequest,
  PlannedSeatReminderItem,
  SeatReminder,
  SeatReminderAiPlanResponse,
  SeatReminderFormat,
  SeatReminderMode,
} from '@shared/contracts';
import { useCallback, useEffect, useState } from 'react';
import { api } from '../../lib/api';
import { Note, useConfirm } from '../Confirm';
import { InlineError } from '../Controls';
import { Facts, SetRow, Switch } from '../Group';
import { Icon } from '../Icon';
import { MoThinking } from '../MoThinking';
import { Sheet } from '../Sheet';
import { ListSkeleton } from '../Skeleton';

const MODE_LABEL: Record<SeatReminderMode, string> = {
  order: '照座號輪流',
  fixed_groups: '固定分組',
  random_cycle: '抽籤，不重複',
  random: '每次重抽',
};

const FORMAT_LABEL: Record<SeatReminderFormat, string> = {
  text: '文字',
  card: '卡片',
  both: '文字和卡片',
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
  '平日每天 2 人值日，從 1 號輪流，早上 07:30 提醒',
  '平日放學 3 人打掃，照座號輪流，16:00 提醒',
  '每週五抽 5 人檢查作業，不要重複',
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
  const [opened, setOpened] = useState<ExtendedReminder | null>(null);
  const [planning, setPlanning] = useState(false);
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
    setOpened(null);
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
      <div className="key-pair">
        <button type="button" className="key is-main is-big" onClick={() => setPlanning(true)}>
          {'請 Mo 排'}
        </button>
        <button type="button" className="key is-big" onClick={() => setEditing('new')}>
          {'自己排'}
        </button>
      </div>
      <Note note={note} />
      {error ? (
        <InlineError message={error} onRetry={load} />
      ) : !list ? (
        <ListSkeleton rows={3} />
      ) : (
        <ul className="list">
          {list.length === 0 && <li className="board-empty">{'還沒有人要值日'}</li>}
          {list.map((r) => (
            <li key={r.id}>
              <button type="button" className="list-main" onClick={() => setOpened(r)}>
                <span className="board-name">{r.title}</span>
              </button>
              <span className={`tag${r.is_active ? ' cat-bring' : ''}`}>{r.is_active ? r.schedule_time : '暫停'}</span>
              <Icon name="chevronRight" />
            </li>
          ))}
        </ul>
      )}
      {opened && (
        <ReminderSheet
          r={opened}
          onClose={() => setOpened(null)}
          onEdit={() => {
            setEditing(opened);
            setOpened(null);
          }}
          onAct={(kind) => void act(opened, kind)}
        />
      )}
      {planning && (
        <AiPlanner
          onClose={() => setPlanning(false)}
          onDone={(text) => {
            setPlanning(false);
            setNote({ ok: true, text });
            load();
          }}
        />
      )}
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

function ReminderSheet({ r, onClose, onEdit, onAct }: {
  r: ExtendedReminder;
  onClose: () => void;
  onEdit: () => void;
  onAct: (kind: 'trigger' | 'reset' | 'delete') => void;
}) {
  const state = stateOf(r);
  const isGroups = r.mode === 'fixed_groups';
  const next = r.preview_next_seats?.length
    ? formatSeats(r.preview_next_seats)
    : r.mode === 'order'
      ? `${r.next_seat ?? state.next_seat ?? r.seat_min} 號`
      : '';
  const days = r.schedule_days
    .split(',')
    .map((d) => WEEKDAYS.find(([v]) => v === d.trim())?.[1])
    .filter(Boolean)
    .join('、');

  return (
    <Sheet title={r.title} onClose={onClose}>
      <div className="edit">
        {r.content && <p>{r.content}</p>}
        <Facts
          rows={[
            r.today_assigned?.length ? ['今天', formatSeats(r.today_assigned)] : null,
            next ? ['下次', next] : null,
            ['怎麼排', MODE_LABEL[r.mode]],
            isGroups ? ['幾組', `${state.fixed_groups?.length ?? 0} 組`] : ['一次', `${r.count_per_time} 人`],
            isGroups ? null : ['座號', `${r.seat_min} 到 ${r.seat_max}`],
            !isGroups && r.exclude_seats ? ['跳過', r.exclude_seats] : null,
            ['提醒', `星期${days} ${r.schedule_time}`],
            ['發成', FORMAT_LABEL[r.send_format]],
          ]}
        />
        <div className="keys-by-two">
          <button type="button" className="key is-main" onClick={onEdit}>
            {'改一下'}
          </button>
          <button type="button" className="key" onClick={() => onAct('trigger')}>
            {'現在發'}
          </button>
          <button type="button" className="key" onClick={() => onAct('reset')}>
            {'從頭排'}
          </button>
          <button type="button" className="key cat-exam" onClick={() => onAct('delete')}>
            {'刪除'}
          </button>
        </div>
      </div>
    </Sheet>
  );
}

type PlanReply =
  | SeatReminderAiPlanResponse
  | {
      message?: string;
      summary?: string;
      reminders?: PlannedSeatReminderItem[];
      data?: PlannedSeatReminderItem[] | { reminders?: PlannedSeatReminderItem[]; summary?: string };
    };

function AiPlanner({ onClose, onDone }: { onClose: () => void; onDone: (text: string) => void }) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [planned, setPlanned] = useState<PlannedSeatReminderItem[] | null>(null);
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
      const list = Array.isArray(r.data)
        ? r.data
        : (('reminders' in r ? r.reminders : undefined) ?? r.data?.reminders ?? []);
      if (list.length === 0) {
        const fallback = ('summary' in r ? r.summary : undefined) ?? 'Mo 看不懂，寫清楚幾點、幾個人再試一次。';
        setNote({ ok: false, text: r.message || fallback });
      } else {
        setPlanned(list);
        setNote(null);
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
      onDone(r.message || `排好 ${planned.length} 個值日了。`);
    } catch (e) {
      setNote({ ok: false, text: `套用失敗：${(e as Error).message}` });
    } finally {
      setBusy(false);
    }
  };

  if (planned) {
    return (
      <Sheet title="這樣排嗎？" onClose={onClose}>
        <div className="edit">
          <ul className="list">
            {planned.map((p, i) => (
              <li key={i}>
                <span className="song-name">
                  {`${p.title}，${MODE_LABEL[p.mode ?? 'order']}，一次 ${p.count_per_time ?? 1} 人`}
                </span>
                <span className="tag cat-bring">{p.schedule_time ?? '07:30'}</span>
              </li>
            ))}
          </ul>
          <div className="key-pair">
            <button type="button" className="key" onClick={() => setPlanned(null)} disabled={busy}>
              {'重來'}
            </button>
            <button type="button" className="key is-main" onClick={() => void applyPlan()} disabled={busy}>
              {busy ? '儲存中…' : '就這樣'}
            </button>
          </div>
          <Note note={note} />
        </div>
      </Sheet>
    );
  }

  return (
    <Sheet title="想怎麼排？" onClose={onClose}>
      <form
        className="edit"
        onSubmit={(e) => {
          e.preventDefault();
          void generatePlan();
        }}
      >
        <textarea
          className="input"
          rows={3}
          value={text}
          onChange={(e) => setText(e.target.value)}
          aria-label="想怎麼排"
          autoFocus
        />
        <button type="submit" className="key is-main is-big" disabled={busy || !text.trim()}>
          {busy ? 'Mo 思考中…' : '請 Mo 排'}
        </button>
        {busy && (
          <MoThinking
            steps={[
              '正在理解你的排班規則…',
              '正在規劃座號與輪值順序…',
              '正在檢查提醒時間與排程…',
              '快好了，正在整理輪值方案…',
            ]}
          />
        )}
        <Note note={note} />
        {!text && (
          <ul className="list">
            {AI_EXAMPLES.map((example) => (
              <li key={example}>
                <button type="button" className="list-main" onClick={() => setText(example)}>
                  {example}
                </button>
              </li>
            ))}
          </ul>
        )}
      </form>
    </Sheet>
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

function parseExcludedSeatSet(raw: string): Set<number> {
  return new Set(
    raw
      .split(GROUP_SPLIT_RE)
      .map((s) => parseInt(s.trim(), 10))
      .filter((n) => Number.isInteger(n) && n >= 1 && n <= 99)
  );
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
    const rawMin = parseInt(f.min, 10);
    const rawMax = parseInt(f.max, 10);
    const min = Math.max(1, Math.min(99, Number.isNaN(rawMin) ? 1 : rawMin));
    const max = Math.max(1, Math.min(99, Number.isNaN(rawMax) ? DEFAULT_SEAT_MAX : rawMax));
    if (f.mode !== 'fixed_groups' && min > max) {
      setError('最小座號不能大於最大座號。');
      return;
    }

    const fixedGroups = f.mode === 'fixed_groups' ? parseFixedGroups(f.groups) : [];
    if (f.mode === 'fixed_groups' && fixedGroups.length === 0) {
      setError('請至少輸入一組有效座號（1 到 99 號，一行一組）。');
      return;
    }

    const nextSeat = f.next.trim() ? parseInt(f.next, 10) : min;
    if (f.mode === 'order') {
      if (Number.isNaN(nextSeat) || nextSeat < min || nextSeat > max) {
        setError(`下次從幾號開始要在 ${min} 到 ${max} 號之間。`);
        return;
      }
      const excluded = parseExcludedSeatSet(f.exclude);
      if (excluded.has(nextSeat)) {
        setError(`下次從幾號開始（${nextSeat} 號）已被排除，請換一個座號。`);
        return;
      }
    }

    const selectedDays = WEEKDAYS.map(([v]) => v).filter((v) => f.days.has(v));
    if (selectedDays.length === 0) {
      setError('請至少選一天星期幾提醒。');
      return;
    }
    const days = selectedDays.join(',');

    const currentState: Record<string, unknown> =
      f.mode === 'fixed_groups'
        ? { fixed_groups: fixedGroups, anchor_week_start: f.anchor }
        : f.mode === 'order'
          ? { next_seat: nextSeat }
          : {};

    const safeMax = Math.max(min, max);
    const body: CreateSeatReminderRequest = {
      title: f.title.trim(),
      content: f.content.trim(),
      mode: f.mode,
      send_format: f.sendFormat,
      count_per_time: Math.max(1, Math.min(45, parseInt(f.count, 10) || 1)),
      schedule_time: f.time,
      seat_min: min,
      seat_max: safeMax,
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
    <Sheet title={reminder ? '改值日' : '新的值日'} onClose={onClose}>
      <form
        className="edit"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <input className="input" aria-label="名稱" placeholder="名稱" value={f.title} onChange={(e) => set('title', e.target.value)} required />
        <input className="input" aria-label="要做什麼" placeholder="要做什麼，可不填" value={f.content} onChange={(e) => set('content', e.target.value)} />
        <div>
          <SetRow name="怎麼排">
            <select className="input" value={f.mode} onChange={(e) => set('mode', e.target.value as SeatReminderMode)}>
              {(Object.keys(MODE_LABEL) as SeatReminderMode[]).map((m) => (
                <option key={m} value={m}>
                  {MODE_LABEL[m]}
                </option>
              ))}
            </select>
          </SetRow>
          {f.mode === 'fixed_groups' ? (
            <>
              <SetRow name="從哪個星期一">
                <input className="input" type="date" value={f.anchor} onChange={(e) => set('anchor', e.target.value)} />
              </SetRow>
              <div className="set-block">
                <p>{'一行一組，第一行是星期一。每週往後一天。'}</p>
                <textarea
                  className="input"
                  aria-label="每組的座號"
                  rows={5}
                  value={f.groups}
                  onChange={(e) => set('groups', e.target.value)}
                  placeholder={'3,10\n2,11\n31,28\n17,34\n20,27'}
                />
              </div>
            </>
          ) : (
            <>
            <SetRow name="一次幾人">
              <input className="input is-number" type="number" inputMode="numeric" min={1} max={45} value={f.count} onChange={(e) => set('count', e.target.value)} required />
            </SetRow>
            <SetRow name="最小座號">
              <input className="input is-number" type="number" inputMode="numeric" min={1} max={99} value={f.min} onChange={(e) => set('min', e.target.value)} required />
            </SetRow>
            <SetRow name="最大座號">
              <input className="input is-number" type="number" inputMode="numeric" min={1} max={99} value={f.max} onChange={(e) => set('max', e.target.value)} required />
            </SetRow>
            {f.mode === 'order' && (
              <SetRow name="從幾號開始">
                <input className="input is-number" type="number" inputMode="numeric" min={1} max={99} value={f.next} onChange={(e) => set('next', e.target.value)} />
              </SetRow>
            )}
            <SetRow name="跳過幾號">
              <input className="input" value={f.exclude} onChange={(e) => set('exclude', e.target.value)} placeholder="3, 12" />
            </SetRow>
            </>
          )}
          <SetRow name="幾點提醒">
            <input className="input" type="time" value={f.time} onChange={(e) => set('time', e.target.value)} required />
          </SetRow>
          <div className="set-block">
            <div className="weekdays" role="group" aria-label="星期幾提醒">
              {WEEKDAYS.map(([v, label]) => (
                <button
                  key={v}
                  type="button"
                  role="checkbox"
                  aria-checked={f.days.has(v)}
                  aria-label={`星期${label}`}
                  className={`key${f.days.has(v) ? ' cat-bring' : ''}`}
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
          </div>
          <SetRow name="發成">
            <select className="input" value={f.sendFormat} onChange={(e) => set('sendFormat', e.target.value as SeatReminderFormat)}>
              {(Object.keys(FORMAT_LABEL) as SeatReminderFormat[]).map((fmt) => (
                <option key={fmt} value={fmt}>
                  {FORMAT_LABEL[fmt]}
                </option>
              ))}
            </select>
          </SetRow>
          <SetRow name="開著">
            <Switch on={f.active} onChange={(on) => set('active', on)} />
          </SetRow>
        </div>
        {error && <InlineError message={error} />}
        <button type="submit" className="key is-main is-big" disabled={busy || !f.title.trim()}>
          {busy ? '儲存中…' : '存好'}
        </button>
      </form>
    </Sheet>
  );
}
