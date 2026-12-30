// Seat rotation & duty reminder service supporting all 4 modes:
// - order: sequential rotation across the active seat pool
// - random: pure random draw per execution
// - random_cycle: non-repeating shuffle cycle until all seats are drawn
// - fixed_groups: fixed group pairs/teams shifting +1 weekday per week

import { readEnvString, type WorkerEnv } from '../env.ts';
import { getSetting, getSettings, recordLinePushLog } from '../db/repositories.ts';
import { GEMINI_MODELS } from './geminiModels.ts';
import { sendLinePushMessage } from './line.ts';
import {
  buildGlassFlexBubble,
  FLEX_PRIMARY_CTA_LABEL,
  FLEX_RADIUS,
  FLEX_SPACE,
  flexDivider,
  flexGlassTile,
  flexPill,
  flexPillButton,
  flexText,
  getFlexTheme,
  normalizeSiteUrl,
} from './lineFlexTheme.ts';
import {
  addDaysToKey,
  dayOfWeekOfKey,
  diffDays,
  formatDateKey,
  getTaipeiNowParts,
  isHoliday,
  isValidDateKey,
} from '../../../shared/dates.ts';
import { FULL_DAY_NAMES } from '../../../shared/school.ts';
import type {
  CreateSeatReminderRequest,
  DutyAssignedPerson,
  DutyEntry,
  SeatReminder,
  SeatReminderFormat,
  SeatReminderMode,
  UpdateSeatReminderRequest,
} from '../../../shared/contracts.ts';

export const MODE_LABELS: Readonly<Record<SeatReminderMode, string>> = {
  order: '依序輪替',
  random: '隨機抽籤',
  random_cycle: '循環抽籤 (不重複)',
  fixed_groups: '固定分組每週輪替',
};

interface RawSeatReminderRow {
  id: number;
  title: string;
  content: string | null;
  mode: string;
  count_per_time: number;
  seat_min: number;
  seat_max: number;
  exclude_seats: string | null;
  schedule_time: string;
  schedule_days: string;
  send_format: string | null;
  current_state: string | null;
  is_active: number;
  created_at: string;
  updated_at: string;
}

export interface SeatReminderWithPreview extends SeatReminder {
  readonly next_seat: number | null;
  readonly preview_next_seats: number[];
  readonly today_assigned: number[] | null;
  readonly mode_label: string;
}

const COMMA_SEP_RE = new RegExp('[,，\\s]+');
const GROUP_SEP_RE = new RegExp('[,，、\\s]+');
const TIME_COLON_RE = new RegExp('(\\d{1,2})[:：](\\d{2})');

export function parseExcludedSeats(str: string | null | undefined): number[] {
  if (!str || typeof str !== 'string') return [];
  return str
    .split(COMMA_SEP_RE)
    .map((s) => parseInt(s.trim(), 10))
    .filter((n) => Number.isInteger(n) && n > 0 && n <= 99);
}

export function normalizeDateKeyOrNull(val: unknown): string | null {
  if (typeof val !== 'string') return null;
  const s = val.trim();
  return isValidDateKey(s) ? s : null;
}

export function parseFixedGroupsInput(input: unknown): number[][] {
  if (!input) return [];
  let raw: unknown = input;
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return [];
    if (trimmed.startsWith('[')) {
      try {
        raw = JSON.parse(trimmed);
      } catch {
        raw = trimmed.split(/\r?\n/);
      }
    } else {
      raw = trimmed.split(/\r?\n/);
    }
  }
  if (!Array.isArray(raw)) return [];
  return raw
    .map((group) => {
      if (Array.isArray(group)) {
        return group
          .map((n) => parseInt(String(n), 10))
          .filter((n) => Number.isInteger(n) && n >= 1 && n <= 99);
      }
      return String(group ?? '')
        .split(GROUP_SEP_RE)
        .map((s) => parseInt(s.trim(), 10))
        .filter((n) => Number.isInteger(n) && n >= 1 && n <= 99);
    })
    .filter((g) => g.length > 0);
}

/**
 * Computes assigned seats for fixed_groups mode on a given dateKey/Date:
 * each group shifts +1 weekday per week (Mon -> Tue -> Wed -> Thu -> Fri -> Mon).
 */
export function getFixedGroupSeatsForDate(
  state: Record<string, unknown>,
  targetDateOrKey: Date | string
): number[] {
  const groups = parseFixedGroupsInput(state.fixed_groups);
  if (groups.length === 0) return [];

  const dateKey =
    typeof targetDateOrKey === 'string' && isValidDateKey(targetDateOrKey.trim())
      ? targetDateOrKey.trim()
      : formatDateKey(targetDateOrKey);

  const jsDay = dayOfWeekOfKey(dateKey);
  if (jsDay < 1 || jsDay > 5) return [];

  const [y = 2026, m = 11, d = 9] = dateKey.split('-').map(Number);
  const targetUtc = Date.UTC(y, m - 1, d);

  const anchorKey = normalizeDateKeyOrNull(state.anchor_week_start) ?? '2026-11-09';
  const [ay = 2026, am = 11, ad = 9] = anchorKey.split('-').map(Number);
  const anchorUtc = Date.UTC(ay, am - 1, ad);
  const anchorDow = dayOfWeekOfKey(anchorKey);
  const anchorOffsetToMon = anchorDow === 0 ? 6 : anchorDow - 1;
  const anchorMondayUtc = anchorUtc - anchorOffsetToMon * 86_400_000;

  const targetMondayUtc = targetUtc - (jsDay - 1) * 86_400_000;
  const weekDiff = Math.round((targetMondayUtc - anchorMondayUtc) / (7 * 86_400_000));
  const dayIdx = jsDay - 1;
  const n = groups.length;
  const groupIdx = (((dayIdx - weekDiff) % n) + n) % n;

  return [...(groups[groupIdx] ?? [])];
}

export function getSeatPool(seatMin = 1, seatMax = 45, excludeSeats = ''): number[] {
  const min = Math.max(1, Math.trunc(seatMin));
  const max = Math.max(min, Math.min(99, Math.trunc(seatMax)));
  const excluded = new Set(parseExcludedSeats(excludeSeats));
  const pool: number[] = [];
  for (let i = min; i <= max; i += 1) {
    if (!excluded.has(i)) pool.push(i);
  }
  return pool;
}

export function findSeatIndexAtOrAfter(pool: readonly number[], seat: unknown): number {
  if (pool.length === 0) return 0;
  const num = parseInt(String(seat), 10);
  if (Number.isNaN(num)) return 0;
  const exactIdx = pool.indexOf(num);
  if (exactIdx !== -1) return exactIdx;
  const nextIdx = pool.findIndex((s) => s > num);
  return nextIdx !== -1 ? nextIdx : 0;
}

export function findNextSeatIndexAfter(pool: readonly number[], lastSeat: unknown): number {
  if (pool.length === 0) return 0;
  const num = parseInt(String(lastSeat), 10);
  if (Number.isNaN(num)) return 0;
  const exactIdx = pool.indexOf(num);
  if (exactIdx !== -1) return (exactIdx + 1) % pool.length;
  const nextIdx = pool.findIndex((s) => s > num);
  return nextIdx !== -1 ? nextIdx : 0;
}

function parseState(raw: string | null | undefined): Record<string, unknown> {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function normalizeMode(raw: string): SeatReminderMode {
  if (
    raw === 'order' ||
    raw === 'random' ||
    raw === 'random_cycle' ||
    raw === 'fixed_groups'
  ) {
    return raw;
  }
  return 'order';
}

function normalizeFormat(raw: string | null | undefined): SeatReminderFormat {
  if (raw === 'text' || raw === 'both' || raw === 'card') return raw;
  return 'text';
}

export function computeNextOrderSeat(
  mode: SeatReminderMode,
  pool: readonly number[],
  state: Record<string, unknown>
): number | null {
  if (mode !== 'order' || pool.length === 0) return null;
  if (
    state.next_seat !== undefined &&
    state.next_seat !== null &&
    String(state.next_seat).trim() !== ''
  ) {
    const idx = findSeatIndexAtOrAfter(pool, state.next_seat);
    return pool[idx] ?? null;
  }
  if (state.last_seat !== undefined && state.last_seat !== null) {
    const idx = findNextSeatIndexAfter(pool, state.last_seat);
    return pool[idx] ?? null;
  }
  return pool[0] ?? null;
}

export function getOrderBatchSeats(
  countPerTime: number,
  pool: readonly number[],
  state: Record<string, unknown>
): number[] {
  if (pool.length === 0) return [];
  const count = Math.min(Math.max(1, countPerTime), pool.length);
  let startIndex = 0;
  if (
    state.next_seat !== undefined &&
    state.next_seat !== null &&
    String(state.next_seat).trim() !== ''
  ) {
    startIndex = findSeatIndexAtOrAfter(pool, state.next_seat);
  } else if (state.last_seat !== undefined && state.last_seat !== null) {
    startIndex = findNextSeatIndexAfter(pool, state.last_seat);
  }
  const seats: number[] = [];
  for (let i = 0; i < count; i += 1) {
    const seat = pool[(startIndex + i) % pool.length];
    if (seat !== undefined) seats.push(seat);
  }
  return seats;
}

export class SeatReminderValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SeatReminderValidationError';
  }
}

function getNextFixedGroupPreviewSeats(
  scheduleDays: string,
  state: Record<string, unknown>,
  todayDateKey: string,
  assignedDate: string | null
): number[] {
  const days = scheduleDays
    .split(',')
    .map((s) => parseInt(s.trim(), 10))
    .filter((n) => !Number.isNaN(n))
    .map((n) => (n === 7 ? 0 : n));
  const startOffset = assignedDate === todayDateKey ? 1 : 0;
  for (let offset = startOffset; offset <= startOffset + 60; offset += 1) {
    const candidateKey = addDaysToKey(todayDateKey, offset);
    const dow = dayOfWeekOfKey(candidateKey);
    if (dow < 1 || dow > 5) continue;
    if (!days.includes(dow)) continue;
    if (isHoliday(candidateKey)) continue;
    const seats = getFixedGroupSeatsForDate(state, candidateKey);
    if (seats.length > 0) return seats;
  }
  return [];
}

function formatSeatReminderRow(
  row: RawSeatReminderRow,
  todayDateKey: string
): SeatReminderWithPreview {
  const state = parseState(row.current_state);
  const mode = normalizeMode(row.mode);
  const sendFormat = normalizeFormat(row.send_format);
  const pool = getSeatPool(row.seat_min, row.seat_max, row.exclude_seats ?? '');
  const count = pool.length > 0 ? Math.min(row.count_per_time || 1, pool.length) : 0;
  const hasExplicitNextSeat =
    state.next_seat !== undefined &&
    state.next_seat !== null &&
    String(state.next_seat).trim() !== '';

  let assignedDate: string | null =
    typeof state.last_assigned_date === 'string' ? state.last_assigned_date : null;
  if (!assignedDate && typeof state.last_assigned_at === 'string') {
    try {
      assignedDate = formatDateKey(state.last_assigned_at);
    } catch {
      assignedDate = null;
    }
  }

  const rawLastAssigned = Array.isArray(state.last_assigned)
    ? state.last_assigned.filter((n): n is number => typeof n === 'number')
    : [];
  const validLastAssigned =
    count > 0 &&
    rawLastAssigned.length === count &&
    rawLastAssigned.every((s) => pool.includes(s));

  const todayAssigned =
    !(mode === 'order' && hasExplicitNextSeat) &&
    validLastAssigned &&
    assignedDate === todayDateKey
      ? rawLastAssigned
      : null;

  const previewNextSeats =
    mode === 'order'
      ? getOrderBatchSeats(row.count_per_time || 1, pool, state)
      : mode === 'fixed_groups'
        ? getNextFixedGroupPreviewSeats(row.schedule_days, state, todayDateKey, assignedDate)
        : [];

  return {
    id: row.id,
    title: row.title,
    content: row.content ?? '',
    mode,
    count_per_time: row.count_per_time,
    seat_min: row.seat_min,
    seat_max: row.seat_max,
    exclude_seats: row.exclude_seats ?? '',
    schedule_time: row.schedule_time,
    schedule_days: row.schedule_days,
    send_format: sendFormat,
    current_state: state,
    is_active: Number(row.is_active) === 1,
    created_at: row.created_at,
    updated_at: row.updated_at,
    next_seat: computeNextOrderSeat(mode, pool, state),
    preview_next_seats: previewNextSeats,
    today_assigned: todayAssigned,
    mode_label: MODE_LABELS[mode],
  };
}

export async function getAllSeatReminders(
  env: WorkerEnv,
  targetDateKey?: string
): Promise<SeatReminderWithPreview[]> {
  const dateKey = targetDateKey ?? getTaipeiNowParts().dateKey;
  const res = await env.DB.prepare('SELECT * FROM seat_reminders ORDER BY id ASC').all<
    RawSeatReminderRow
  >();
  return (res.results ?? []).map((r) => formatSeatReminderRow(r, dateKey));
}

export async function getSeatReminderById(
  env: WorkerEnv,
  id: number,
  targetDateKey?: string
): Promise<SeatReminderWithPreview | null> {
  const dateKey = targetDateKey ?? getTaipeiNowParts().dateKey;
  const row = await env.DB.prepare('SELECT * FROM seat_reminders WHERE id = ?')
    .bind(id)
    .first<RawSeatReminderRow>();
  return row ? formatSeatReminderRow(row, dateKey) : null;
}

export interface CreateSeatReminderExtra extends CreateSeatReminderRequest {
  readonly next_seat?: number | null | undefined;
  readonly fixed_groups?: unknown;
  readonly anchor_week_start?: string | undefined;
}

export async function createSeatReminder(
  env: WorkerEnv,
  data: CreateSeatReminderExtra
): Promise<SeatReminderWithPreview> {
  const pool = getSeatPool(data.seat_min, data.seat_max, data.exclude_seats);
  const stateObj: Record<string, unknown> = data.current_state ? { ...data.current_state } : {};

  if (data.mode === 'fixed_groups') {
    const groups = parseFixedGroupsInput(data.fixed_groups ?? stateObj.fixed_groups);
    if (groups.length === 0) {
      throw new SeatReminderValidationError('固定分組模式至少需要填入 1 組有效座號（1 ~ 99）');
    }
    stateObj.fixed_groups = groups;
    stateObj.anchor_week_start =
      normalizeDateKeyOrNull(data.anchor_week_start ?? stateObj.anchor_week_start) ??
      '2026-11-09';
  }

  const candidateNext = data.next_seat ?? stateObj.next_seat;
  if (candidateNext !== undefined && candidateNext !== null && String(candidateNext).trim() !== '') {
    const nextNum = parseInt(String(candidateNext), 10);
    if (data.mode === 'order' && (Number.isNaN(nextNum) || !pool.includes(nextNum))) {
      throw new SeatReminderValidationError(
        `指定的下次起始座號 (${String(candidateNext)}) 不在有效範圍 (${data.seat_min} ~ ${data.seat_max}) 或已被排除`
      );
    }
    if (!Number.isNaN(nextNum) && pool.includes(nextNum)) {
      stateObj.next_seat = nextNum;
    }
  }

  const res = await env.DB.prepare(
    `INSERT INTO seat_reminders (
      title, content, mode, count_per_time, seat_min, seat_max,
      exclude_seats, schedule_time, schedule_days, send_format, current_state, is_active
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  )
    .bind(
      data.title,
      data.content ?? '',
      data.mode,
      data.count_per_time,
      data.seat_min,
      data.seat_max,
      data.exclude_seats ?? '',
      data.schedule_time,
      data.schedule_days,
      data.send_format,
      JSON.stringify(stateObj),
      data.is_active ? 1 : 0
    )
    .run();

  const created = await getSeatReminderById(env, Number(res.meta.last_row_id));
  if (!created) throw new Error('Failed to load newly created seat reminder');
  return created;
}

export interface UpdateSeatReminderExtra extends UpdateSeatReminderRequest {
  readonly next_seat?: number | null | undefined;
  readonly fixed_groups?: unknown;
  readonly anchor_week_start?: string | undefined;
}

export async function updateSeatReminder(
  env: WorkerEnv,
  id: number,
  data: UpdateSeatReminderExtra
): Promise<SeatReminderWithPreview | null> {
  const existing = await getSeatReminderById(env, id);
  if (!existing) return null;

  const title = data.title ?? existing.title;
  const content = data.content ?? existing.content;
  const mode = data.mode ?? existing.mode;
  const countPerTime = data.count_per_time ?? existing.count_per_time;
  const seatMin = data.seat_min ?? existing.seat_min;
  const seatMax = Math.max(seatMin, data.seat_max ?? existing.seat_max);
  const excludeSeats = data.exclude_seats ?? existing.exclude_seats;
  const scheduleTime = data.schedule_time ?? existing.schedule_time;
  const scheduleDays = data.schedule_days ?? existing.schedule_days;
  const sendFormat = data.send_format ?? existing.send_format;
  const isActive = data.is_active ?? existing.is_active;

  // Merge incoming state so editing a reminder never discards rotation progress
  // (last_seat, last_assigned, drawn_seats, fixed_groups, ...) unless explicitly changed.
  const state: Record<string, unknown> = { ...existing.current_state };
  if (data.current_state) {
    for (const [key, value] of Object.entries(data.current_state)) {
      if (mode === 'order' && key === 'next_seat') continue;
      state[key] = value;
    }
  }

  if (mode === 'fixed_groups') {
    const groupsInput =
      data.fixed_groups !== undefined
        ? data.fixed_groups
        : data.current_state?.fixed_groups !== undefined
          ? data.current_state.fixed_groups
          : state.fixed_groups;
    const parsedGroups = parseFixedGroupsInput(groupsInput);
    if (parsedGroups.length === 0) {
      throw new SeatReminderValidationError('固定分組模式至少需要填入 1 組有效座號（1 ~ 99）');
    }
    state.fixed_groups = parsedGroups;
    if (data.anchor_week_start !== undefined || data.current_state?.anchor_week_start !== undefined) {
      state.anchor_week_start =
        normalizeDateKeyOrNull(data.anchor_week_start ?? data.current_state?.anchor_week_start) ??
        normalizeDateKeyOrNull(state.anchor_week_start) ??
        '2026-11-09';
    }
  }

  const candidateNext = data.next_seat ?? data.current_state?.next_seat;
  if (mode === 'order' && candidateNext !== undefined && candidateNext !== null && String(candidateNext).trim() !== '') {
    const nextSeatNum = parseInt(String(candidateNext), 10);
    const pool = getSeatPool(seatMin, seatMax, excludeSeats);
    if (Number.isNaN(nextSeatNum) || !pool.includes(nextSeatNum)) {
      throw new SeatReminderValidationError(
        `指定的下次起始座號 (${String(candidateNext)}) 不在有效範圍 (${seatMin} ~ ${seatMax}) 或已被排除`
      );
    }
    if (nextSeatNum !== existing.next_seat) {
      state.next_seat = nextSeatNum;
      delete state.last_assigned;
      delete state.last_assigned_date;
      delete state.last_assigned_at;
    }
  }

  await env.DB.prepare(
    `UPDATE seat_reminders SET
      title = ?, content = ?, mode = ?, count_per_time = ?, seat_min = ?, seat_max = ?,
      exclude_seats = ?, schedule_time = ?, schedule_days = ?, send_format = ?,
      current_state = ?, is_active = ?, updated_at = CURRENT_TIMESTAMP
     WHERE id = ?`
  )
    .bind(
      title,
      content,
      mode,
      countPerTime,
      seatMin,
      seatMax,
      excludeSeats,
      scheduleTime,
      scheduleDays,
      sendFormat,
      JSON.stringify(state),
      isActive ? 1 : 0,
      id
    )
    .run();

  return getSeatReminderById(env, id);
}

export async function deleteSeatReminder(env: WorkerEnv, id: number): Promise<boolean> {
  const res = await env.DB.prepare('DELETE FROM seat_reminders WHERE id = ?').bind(id).run();
  return (res.meta.changes ?? 0) > 0;
}

export async function resetSeatReminderState(
  env: WorkerEnv,
  id: number
): Promise<SeatReminderWithPreview | null> {
  const existing = await getSeatReminderById(env, id);
  if (!existing) return null;

  const nextState: Record<string, unknown> = {};
  if (existing.mode === 'fixed_groups') {
    const oldState = existing.current_state;
    if (Array.isArray(oldState.fixed_groups)) {
      nextState.fixed_groups = oldState.fixed_groups;
    }
    if (typeof oldState.anchor_week_start === 'string') {
      nextState.anchor_week_start = oldState.anchor_week_start;
    }
  }

  await env.DB.prepare(
    'UPDATE seat_reminders SET current_state = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?'
  )
    .bind(JSON.stringify(nextState), id)
    .run();

  return getSeatReminderById(env, id);
}

export async function setSeatReminderNextSeat(
  env: WorkerEnv,
  id: number,
  nextSeat: number
): Promise<SeatReminderWithPreview | null> {
  const existing = await getSeatReminderById(env, id);
  if (!existing) return null;

  const pool = getSeatPool(existing.seat_min, existing.seat_max, existing.exclude_seats);
  const seatNum = Math.trunc(nextSeat);
  if (!pool.includes(seatNum)) {
    throw new SeatReminderValidationError(
      `座號 ${seatNum} 不在有效座號清單中（有效範圍：${existing.seat_min} ~ ${existing.seat_max}，且不可被排除）`
    );
  }

  const state: Record<string, unknown> = { ...existing.current_state };
  state.next_seat = seatNum;
  delete state.last_assigned;
  delete state.last_assigned_date;
  delete state.last_assigned_at;

  await env.DB.prepare(
    'UPDATE seat_reminders SET current_state = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?'
  )
    .bind(JSON.stringify(state), id)
    .run();

  return getSeatReminderById(env, id);
}

// ---------------------------------------------------------------------------
// Seat Selection & User Matching
// ---------------------------------------------------------------------------

interface SeatUserMatch {
  readonly userId: string | null;
  readonly displayName: string;
}

export async function buildSeatUserMap(env: WorkerEnv): Promise<Map<number, SeatUserMatch>> {
  const res = await env.DB.prepare(
    "SELECT user_id, seat_number, display_name FROM users WHERE seat_number IS NOT NULL AND user_id NOT LIKE 'U_TEST_%' ORDER BY last_seen ASC, created_at ASC"
  ).all<{ user_id: string; seat_number: number | null; display_name: string | null }>();

  const userMap = new Map<number, SeatUserMatch>();
  for (const u of res.results ?? []) {
    if (u.seat_number !== null && u.seat_number !== undefined) {
      const seat = Math.trunc(u.seat_number);
      if (seat >= 1 && seat <= 99) {
        userMap.set(seat, {
          userId: u.user_id || null,
          displayName: u.display_name ?? '',
        });
      }
    }
  }
  return userMap;
}

export interface PickSeatsOptions {
  readonly manualSeats?: number[] | string | null;
  readonly targetDate?: Date;
  readonly targetDateKey?: string;
  readonly randomFn?: () => number;
}

export async function pickSeatsAndMatchUsers(
  env: WorkerEnv,
  reminder: SeatReminder,
  options: PickSeatsOptions = {}
): Promise<{
  pickedSeats: number[];
  assignedList: DutyAssignedPerson[];
  nextState: Record<string, unknown>;
}> {
  const pool = getSeatPool(reminder.seat_min, reminder.seat_max, reminder.exclude_seats);
  if (pool.length === 0) {
    throw new Error('目前設定的座號範圍內無可用座號（可能全被排除）');
  }

  const count = Math.min(reminder.count_per_time || 1, pool.length);
  const state: Record<string, unknown> = { ...reminder.current_state };
  const rand = options.randomFn ?? Math.random;
  let pickedSeats: number[] = [];

  if (options.manualSeats) {
    const rawManual = Array.isArray(options.manualSeats)
      ? options.manualSeats
      : String(options.manualSeats)
          .split(COMMA_SEP_RE)
          .map((s) => parseInt(s, 10));
    const validManual = rawManual.filter((n) => Number.isInteger(n) && pool.includes(n));
    if (validManual.length > 0) {
      pickedSeats = validManual;
      state.last_seat = pickedSeats[pickedSeats.length - 1];
      if (reminder.mode === 'random_cycle') {
        const drawn = Array.isArray(state.drawn_seats)
          ? state.drawn_seats.filter((n): n is number => typeof n === 'number')
          : [];
        for (const s of pickedSeats) {
          if (!drawn.includes(s)) drawn.push(s);
        }
        state.drawn_seats = drawn;
        state.remaining_count = Math.max(0, pool.length - drawn.length);
      }
      delete state.next_seat;
    }
  }

  if (pickedSeats.length === 0) {
    if (reminder.mode === 'order') {
      let startIndex = 0;
      if (
        state.next_seat !== undefined &&
        state.next_seat !== null &&
        String(state.next_seat).trim() !== ''
      ) {
        startIndex = findSeatIndexAtOrAfter(pool, state.next_seat);
        delete state.next_seat;
      } else if (state.last_seat !== undefined && state.last_seat !== null) {
        startIndex = findNextSeatIndexAfter(pool, state.last_seat);
      }

      for (let i = 0; i < count; i += 1) {
        const s = pool[(startIndex + i) % pool.length];
        if (s !== undefined) pickedSeats.push(s);
      }
      state.last_seat = pickedSeats[pickedSeats.length - 1];
    } else if (reminder.mode === 'random') {
      if (
        state.next_seat !== undefined &&
        state.next_seat !== null &&
        String(state.next_seat).trim() !== ''
      ) {
        const targetSeat = parseInt(String(state.next_seat), 10);
        if (!Number.isNaN(targetSeat) && pool.includes(targetSeat)) {
          pickedSeats.push(targetSeat);
          delete state.next_seat;
        }
      }
      const remainPool = pool.filter((s) => !pickedSeats.includes(s));
      while (pickedSeats.length < count && remainPool.length > 0) {
        const idx = Math.floor(rand() * remainPool.length);
        const [picked] = remainPool.splice(idx, 1);
        if (picked !== undefined) pickedSeats.push(picked);
      }
      pickedSeats.sort((a, b) => a - b);
    } else if (reminder.mode === 'random_cycle') {
      let drawn = Array.isArray(state.drawn_seats)
        ? state.drawn_seats.filter((n): n is number => typeof n === 'number' && pool.includes(n))
        : [];
      let remaining = pool.filter((s) => !drawn.includes(s));

      if (
        state.next_seat !== undefined &&
        state.next_seat !== null &&
        String(state.next_seat).trim() !== ''
      ) {
        const targetSeat = parseInt(String(state.next_seat), 10);
        if (!Number.isNaN(targetSeat) && pool.includes(targetSeat)) {
          pickedSeats.push(targetSeat);
          if (!drawn.includes(targetSeat)) drawn.push(targetSeat);
          remaining = remaining.filter((s) => s !== targetSeat);
          delete state.next_seat;
        }
      }

      while (pickedSeats.length < count) {
        if (remaining.length === 0) {
          drawn = [...pickedSeats];
          remaining = pool.filter((s) => !pickedSeats.includes(s));
        }
        if (remaining.length === 0) break;
        const randIdx = Math.floor(rand() * remaining.length);
        const [picked] = remaining.splice(randIdx, 1);
        if (picked !== undefined) {
          pickedSeats.push(picked);
          if (!drawn.includes(picked)) drawn.push(picked);
        }
      }

      pickedSeats.sort((a, b) => a - b);
      state.drawn_seats = drawn;
      state.remaining_count = Math.max(0, pool.length - drawn.length);
    } else if (reminder.mode === 'fixed_groups') {
      const targetDateKey =
        options.targetDateKey ?? formatDateKey(options.targetDate ?? new Date());
      const groupSeats = getFixedGroupSeatsForDate(state, targetDateKey);
      if (groupSeats.length === 0) {
        throw new Error('固定分組未設定或非平日輪值日（僅週一至週五輪替）');
      }
      pickedSeats = groupSeats;
      state.last_seat = pickedSeats[pickedSeats.length - 1];
    }
  }

  const now = options.targetDate ?? new Date();
  const twDateKey = options.targetDateKey ?? formatDateKey(now);
  state.last_assigned = pickedSeats;
  state.last_assigned_date = twDateKey;
  state.last_assigned_at = now.toISOString();

  const userMap = await buildSeatUserMap(env);
  const assignedList: DutyAssignedPerson[] = pickedSeats.map((seat) => {
    const matched = userMap.get(seat);
    const displayName = matched?.displayName ? matched.displayName : null;
    const userId = matched?.userId ?? null;
    return {
      seatNumber: seat,
      displayName,
      userId,
      label: displayName ? `${seat} 號 (${displayName})` : `${seat} 號`,
    };
  });

  return { pickedSeats, assignedList, nextState: state };
}

export function buildSeatReminderTextMessage(
  reminder: Pick<SeatReminder, 'title' | 'content'>,
  assignedList: readonly DutyAssignedPerson[]
): Record<string, unknown> {
  const substitution: Record<string, unknown> = {};
  let text = `【${reminder.title}】\n排定同學：`;

  assignedList.forEach((item, idx) => {
    if (idx > 0) text += '、';
    if (item.userId && item.userId.startsWith('U')) {
      const placeholder = `mentionUser${idx}`;
      text += `{${placeholder}}`;
      if (item.displayName) {
        text += ` (${item.seatNumber}號)`;
      }
      substitution[placeholder] = {
        type: 'mention',
        mentionee: {
          type: 'user',
          userId: item.userId.trim(),
        },
      };
    } else {
      text += item.displayName
        ? `@${item.displayName} (${item.seatNumber}號)`
        : `@${item.seatNumber}號`;
    }
  });

  if (reminder.content.trim()) {
    text += `\n\n任務說明：\n${reminder.content.trim()}`;
  }

  const message: Record<string, unknown> = {
    type: 'textV2',
    text,
  };
  if (Object.keys(substitution).length > 0) {
    message.substitution = substitution;
  }
  return message;
}

export function buildSeatReminderFlexMessage(
  reminder: Pick<SeatReminder, 'title' | 'content' | 'mode'>,
  assignedList: readonly DutyAssignedPerson[],
  siteUrl: string,
  targetDateKey?: string
): Record<string, unknown> {
  const theme = getFlexTheme('light');
  const cleanSiteUrl = normalizeSiteUrl(siteUrl);
  const dateKey = targetDateKey ?? getTaipeiNowParts().dateKey;
  const [, mm = '01', dd = '01'] = dateKey.split('-');
  const dow = dayOfWeekOfKey(dateKey);
  const dateStr = `${Number(mm)}月${Number(dd)}日 ${FULL_DAY_NAMES[dow] ?? ''}`.trim();

  const rosterContents: Record<string, unknown>[] = [
    flexText('今日排定名單', {
      size: 'xs',
      weight: 'bold',
      color: theme.inkSecondary,
    }),
  ];

  if (assignedList.length === 0) {
    rosterContents.push(
      flexText('目前沒有排定名單', {
        size: 'sm',
        color: theme.inkTertiary,
        margin: FLEX_SPACE.sm,
        wrap: true,
      })
    );
  } else {
    assignedList.forEach((item, idx) => {
      if (idx > 0) {
        rosterContents.push(flexDivider(theme, '10px'));
      }
      rosterContents.push({
        type: 'box',
        layout: 'horizontal',
        alignItems: 'center',
        spacing: FLEX_SPACE.md,
        margin: '10px',
        contents: [
          {
            type: 'box',
            layout: 'horizontal',
            backgroundColor: theme.brand,
            cornerRadius: FLEX_RADIUS.pill,
            paddingStart: '10px',
            paddingEnd: '10px',
            paddingTop: FLEX_SPACE.xs,
            paddingBottom: FLEX_SPACE.xs,
            justifyContent: 'center',
            alignItems: 'center',
            flex: 0,
            contents: [
              {
                type: 'text',
                text: `${item.seatNumber} 號`,
                size: 'xs',
                color: theme.brandOnSolid,
                weight: 'bold',
                align: 'center',
                scaling: true,
                flex: 0,
              },
            ],
          },
          flexText(item.displayName ?? '尚未登記姓名', {
            size: 'md',
            weight: item.displayName ? 'bold' : 'regular',
            color: item.displayName ? theme.ink : theme.inkTertiary,
            flex: 1,
            wrap: true,
            lineSpacing: '4px',
          }),
        ],
      });
    });
  }

  const cardContents: Record<string, unknown>[] = [
    {
      type: 'box',
      layout: 'horizontal',
      contents: [flexPill(MODE_LABELS[reminder.mode], theme.status.brand)],
    },
    flexText(reminder.title, {
      size: 'xl',
      weight: 'bold',
      color: theme.ink,
      margin: FLEX_SPACE.sm,
      wrap: true,
      lineSpacing: '4px',
    }),
    flexText(dateStr, {
      size: 'xs',
      weight: 'bold',
      color: theme.inkSecondary,
      margin: FLEX_SPACE.xs,
      wrap: true,
    }),
    flexGlassTile(rosterContents, theme, { margin: FLEX_SPACE.md }),
  ];

  const noteText = reminder.content.trim();
  if (noteText) {
    cardContents.push(
      flexGlassTile(
        [
          flexText('任務說明', {
            size: 'xs',
            weight: 'bold',
            color: theme.category.homework.ink,
          }),
          flexText(noteText, {
            size: 'sm',
            color: theme.category.homework.ink,
            margin: FLEX_SPACE.xs,
            wrap: true,
            lineSpacing: '5px',
          }),
        ],
        theme,
        {
          backgroundColor: theme.glassNoteBg,
          borderColor: theme.glassNoteBorder,
          paddingAll: FLEX_SPACE.md,
          margin: '10px',
        }
      )
    );
  }

  cardContents.push(
    flexPillButton({
      label: FLEX_PRIMARY_CTA_LABEL,
      uri: cleanSiteUrl,
      variant: 'primary',
      theme,
      margin: FLEX_SPACE.lg,
    })
  );

  return buildGlassFlexBubble({
    altText: `【${reminder.title}】${assignedList.map((a) => a.label).join('、')}`,
    gradient: theme.gradients.skyDawn,
    actionUri: cleanSiteUrl,
    theme,
    contents: cardContents,
  });
}

export async function executeSeatReminder(
  env: WorkerEnv,
  id: number,
  options: {
    readonly sendLine?: boolean;
    readonly dryRun?: boolean;
    readonly manualSeats?: number[] | string | null;
    readonly targetDate?: Date;
    readonly targetDateKey?: string;
    readonly oncePerDay?: boolean;
  } = { sendLine: true, dryRun: false }
): Promise<{
  success: true;
  reminderId: number;
  title: string;
  assignedList: DutyAssignedPerson[];
  pickedSeats: number[];
  textMessage: Record<string, unknown>;
  flexMessage: Record<string, unknown>;
  messagesCount: number;
  dryRun: boolean;
  pushSent: boolean;
  pushError: string | null;
  alreadyExecuted?: boolean;
}> {
  const dateKey = options.targetDateKey ?? formatDateKey(options.targetDate ?? new Date());
  const rawRow = await env.DB.prepare('SELECT * FROM seat_reminders WHERE id = ?')
    .bind(id)
    .first<RawSeatReminderRow>();
  if (!rawRow) throw new Error('找不到指定的座號提醒項目');

  const rawCurrentState = rawRow.current_state ?? '{}';
  const reminder = formatSeatReminderRow(rawRow, dateKey);

  if (options.oncePerDay && !options.dryRun && reminder.current_state.last_assigned_date === dateKey) {
    return {
      success: true,
      reminderId: id,
      title: reminder.title,
      assignedList: [],
      pickedSeats: [],
      textMessage: {},
      flexMessage: {},
      messagesCount: 0,
      dryRun: false,
      pushSent: false,
      pushError: null,
      alreadyExecuted: true,
    };
  }

  const { pickedSeats, assignedList, nextState } = await pickSeatsAndMatchUsers(
    env,
    reminder,
    options
  );

  const settings = await getSettings(env);
  const siteUrl = settings.site_url || readEnvString(env, 'SITE_URL') || 'https://morrow.example.com';
  const textMessage = buildSeatReminderTextMessage(reminder, assignedList);
  const flexMessage = buildSeatReminderFlexMessage(
    reminder,
    assignedList,
    siteUrl,
    options.targetDateKey
  );

  const messagesToSend =
    reminder.send_format === 'card'
      ? [flexMessage]
      : reminder.send_format === 'both'
        ? [textMessage, flexMessage]
        : [textMessage];

  // Persist the rotation before attempting delivery. LINE quota/network failures
  // must never freeze the duty rota (last_assigned_date also drives cron idempotency).
  if (!options.dryRun) {
    if (options.oncePerDay) {
      // Atomic CAS claim prevents duplicate Cloudflare Cron deliveries from
      // double-advancing the rota or sending duplicate LINE pushes.
      const claimRes = await env.DB.prepare(
        'UPDATE seat_reminders SET current_state = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND current_state = ?'
      )
        .bind(JSON.stringify(nextState), id, rawCurrentState)
        .run();
      if (Number(claimRes.meta?.changes ?? 0) === 0) {
        return {
          success: true,
          reminderId: id,
          title: reminder.title,
          assignedList: [],
          pickedSeats: [],
          textMessage: {},
          flexMessage: {},
          messagesCount: 0,
          dryRun: false,
          pushSent: false,
          pushError: null,
          alreadyExecuted: true,
        };
      }
    } else {
      await env.DB.prepare(
        'UPDATE seat_reminders SET current_state = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?'
      )
        .bind(JSON.stringify(nextState), id)
        .run();
    }
  }

  let pushSent = false;
  let pushError: string | null = null;

  if (options.sendLine && !options.dryRun) {
    const lineCredential = readEnvString(env, 'LINE_CHANNEL_ACCESS_TOKEN');
    const groupId = (await getSetting(env, 'line_group_id')) ?? '';
    if (!lineCredential || !groupId) {
      pushError = '未設定完整的 LINE Token 或推播目標群組，無法發送座號提醒';
      await recordLinePushLog(env, {
        targetId: groupId || null,
        messageType: 'push',
        status: 'failed',
        errorMessage: pushError,
      }).catch(() => undefined);
    } else {
      try {
        await sendLinePushMessage(env, lineCredential, groupId, messagesToSend);
        pushSent = true;
      } catch (err) {
        // sendLinePushMessage records HTTP/network failures in line_push_logs.
        pushError = err instanceof Error ? err.message : String(err);
      }
    }
  }

  return {
    success: true,
    reminderId: id,
    title: reminder.title,
    assignedList,
    pickedSeats,
    textMessage,
    flexMessage,
    messagesCount: messagesToSend.length,
    dryRun: Boolean(options.dryRun),
    pushSent,
    pushError,
  };
}

/**
 * Predicts the `order`-mode seat batch for `targetDateKey` by stepping rotation state
 * forward across all intervening scheduled school days from `referenceTodayKey`.
 */
export function predictOrderSeatsForDate(
  reminder: SeatReminderWithPreview,
  pool: readonly number[],
  targetDateKey: string,
  referenceTodayKey: string = getTaipeiNowParts().dateKey
): number[] {
  if (pool.length === 0) return [];
  const state = reminder.current_state;
  const lastAssignedDate =
    typeof state.last_assigned_date === 'string' ? state.last_assigned_date : null;

  if (targetDateKey <= referenceTodayKey) {
    if (reminder.today_assigned && reminder.today_assigned.length > 0) {
      return reminder.today_assigned;
    }
    return getOrderBatchSeats(reminder.count_per_time || 1, pool, state);
  }

  const days = reminder.schedule_days
    .split(',')
    .map((s) => parseInt(s.trim(), 10))
    .filter((n) => !Number.isNaN(n))
    .map((n) => (n === 7 ? 0 : n));
  const includeWeekend = days.includes(0) || days.includes(6);
  const horizon = Math.min(NEXT_DUTY_HORIZON_DAYS, Math.max(0, diffDays(referenceTodayKey, targetDateKey)));

  let simState: Record<string, unknown> = { ...state };
  let lastSeats: number[] = [];

  for (let offset = 0; offset <= horizon; offset += 1) {
    const cursorKey = addDaysToKey(referenceTodayKey, offset);
    if (!days.includes(dayOfWeekOfKey(cursorKey))) continue;
    if (!includeWeekend && isHoliday(cursorKey)) continue;

    // If today's reminder has already executed, `simState` already reflects today's run.
    if (offset === 0 && lastAssignedDate === referenceTodayKey) {
      continue;
    }

    lastSeats = getOrderBatchSeats(reminder.count_per_time || 1, pool, simState);
    simState = { last_seat: lastSeats.at(-1) };
  }

  return lastSeats;
}

export async function getScheduledDutiesForDate(
  env: WorkerEnv,
  targetDate: Date | string = new Date()
): Promise<DutyEntry[]> {
  const targetDateKey = formatDateKey(targetDate);
  const todayKey = getTaipeiNowParts().dateKey;
  const jsDay = dayOfWeekOfKey(targetDateKey);
  const [allReminders, userMap] = await Promise.all([
    getAllSeatReminders(env, targetDateKey),
    buildSeatUserMap(env),
  ]);
  const activeReminders = allReminders.filter((r) => r.is_active);
  const duties: DutyEntry[] = [];

  for (const reminder of activeReminders) {
    const days = reminder.schedule_days
      .split(',')
      .map((s) => parseInt(s.trim(), 10))
      .filter((n) => !Number.isNaN(n))
      .map((n) => (n === 7 ? 0 : n));

    if (!days.includes(jsDay)) continue;

    const includeWeekend = days.includes(0) || days.includes(6);
    if (!includeWeekend && isHoliday(targetDateKey)) continue;

    const pool = getSeatPool(reminder.seat_min, reminder.seat_max, reminder.exclude_seats);
    if (pool.length === 0) continue;

    const state = reminder.current_state;
    let pickedSeats: number[] = [];

    if (reminder.mode === 'fixed_groups') {
      pickedSeats = getFixedGroupSeatsForDate(state, targetDateKey);
      if (pickedSeats.length === 0) continue;
    } else if (reminder.today_assigned && reminder.today_assigned.length > 0) {
      pickedSeats = reminder.today_assigned;
    } else if (reminder.mode === 'order') {
      pickedSeats = predictOrderSeatsForDate(reminder, pool, targetDateKey, todayKey);
      if (pickedSeats.length === 0) continue;
    } else {
      // `random` / `random_cycle` for an unexecuted or future date has not been drawn yet;
      // never fabricate tomorrow's/future roster from `last_assigned` or `pool.slice(0, count)`.
      continue;
    }

    const assignedList: DutyAssignedPerson[] = pickedSeats.map((seat) => {
      const matched = userMap.get(seat);
      const displayName = matched?.displayName ? matched.displayName : null;
      const userId = matched?.userId ?? null;
      return {
        seatNumber: seat,
        displayName,
        userId,
        label: displayName ? `${seat} 號 (${displayName})` : `${seat} 號`,
      };
    });

    duties.push({
      reminderId: reminder.id,
      title: reminder.title,
      scheduleTime: reminder.schedule_time,
      mode: reminder.mode,
      assignedList,
      summaryText: `${reminder.title}：${assignedList.map((a) => a.label).join('、')}`,
    });
  }

  return duties;
}

/** Far enough for a class of 45 with one seat on duty once a week. */
const NEXT_DUTY_HORIZON_DAYS = 400;

/** The next day a seat is on duty, today included. Null when it is not on any list, or a draw decides it. */
export async function getNextDutyDate(env: WorkerEnv, seat: number, fromKey: string): Promise<string | null> {
  const reminders = (await getAllSeatReminders(env, fromKey)).filter((r) => r.is_active);
  let nearest: string | null = null;
  for (const reminder of reminders) {
    const date = nextDateOfSeat(reminder, seat, fromKey);
    if (date && (!nearest || date < nearest)) nearest = date;
  }
  return nearest;
}

function nextDateOfSeat(reminder: SeatReminderWithPreview, seat: number, fromKey: string): string | null {
  const days = reminder.schedule_days
    .split(',')
    .map((s) => parseInt(s.trim(), 10))
    .filter((n) => !Number.isNaN(n))
    .map((n) => (n === 7 ? 0 : n));
  const includeWeekend = days.includes(0) || days.includes(6);
  const pool = getSeatPool(reminder.seat_min, reminder.seat_max, reminder.exclude_seats);
  let state = reminder.current_state;
  let assignedDate: string | null =
    typeof state.last_assigned_date === 'string' ? state.last_assigned_date : null;
  if (!assignedDate && typeof state.last_assigned_at === 'string') {
    try {
      assignedDate = formatDateKey(state.last_assigned_at);
    } catch {
      assignedDate = null;
    }
  }
  const hasExplicitNextSeat =
    state.next_seat !== undefined &&
    state.next_seat !== null &&
    String(state.next_seat).trim() !== '';

  for (let i = 0; i < NEXT_DUTY_HORIZON_DAYS; i += 1) {
    const dateKey = addDaysToKey(fromKey, i);
    if (!days.includes(dayOfWeekOfKey(dateKey))) continue;
    if (!includeWeekend && isHoliday(dateKey)) continue;

    let seats: number[] = [];
    if (reminder.mode === 'fixed_groups') {
      seats = getFixedGroupSeatsForDate(state, dateKey);
    } else if (i === 0 && reminder.today_assigned) {
      seats = reminder.today_assigned;
    } else if (reminder.mode === 'order') {
      // If today's run already executed (even if the rule was edited later today,
      // invalidating today_assigned), state already reflects today's run.
      if (i === 0 && !hasExplicitNextSeat && assignedDate === fromKey) {
        continue;
      }
      seats = getOrderBatchSeats(reminder.count_per_time, pool, state);
      state = { last_seat: seats.at(-1) };
    }
    if (seats.includes(seat)) return dateKey;
  }
  return null;
}

// ---------------------------------------------------------------------------
// AI Seat Reminder Planner (Rule-based fallback + Gemini JSON planner)
// ---------------------------------------------------------------------------

export interface PlannedSeatReminderItem extends CreateSeatReminderRequest {
  readonly next_seat?: number;
  readonly summary?: string;
}

export function ruleBasedSeatReminderPlan(
  instruction: string,
  maxSeat = 45
): PlannedSeatReminderItem {
  const t = instruction.trim();

  let title = '班級輪值提醒';
  let content = '請依照排定座號執行任務。';
  if (new RegExp('值日', 'i').test(t)) {
    title = '今日值日生';
    content = '負責擦黑板、維護教室整潔，放學前請確認門窗鎖妥。';
  } else if (new RegExp('打掃|掃除|大掃除|整潔|環境|外掃|內掃', 'i').test(t)) {
    title = '環境整潔打掃';
    content = '放學後請至指定責任區完成整潔工作。';
  } else if (new RegExp('抽查|作業', 'i').test(t)) {
    title = '作業抽查';
    content = '請抽到座號的同學於指定時間繳交作業至講桌。';
  } else if (new RegExp('抬餐|午餐', 'i').test(t)) {
    title = '午餐抬餐人員';
    content = '中午第4節下課請前往餐梯領取班級午餐餐桶。';
  }

  let mode: SeatReminderMode = 'order';
  if (new RegExp('固定分組|分組輪替', 'i').test(t)) {
    mode = 'fixed_groups';
  } else if (new RegExp('不重複|循環', 'i').test(t)) {
    mode = 'random_cycle';
  } else if (new RegExp('隨機|抽籤', 'i').test(t)) {
    mode = 'random';
  }

  let count = 1;
  const countMatch = t.match(new RegExp('(\\d+|一|二|兩|三|四|五|六|七|八|九|十)\\s*(?:個)?人'));
  if (countMatch?.[1]) {
    const mapZh: Record<string, number> = {
      '一': 1,
      '二': 2,
      '兩': 2,
      '三': 3,
      '四': 4,
      '五': 5,
      '六': 6,
      '七': 7,
      '八': 8,
      '九': 9,
      '十': 10,
    };
    const parsed = parseInt(countMatch[1], 10);
    count = Number.isNaN(parsed) ? (mapZh[countMatch[1]] ?? 1) : parsed;
  } else if (new RegExp('雙人|兩位|二人', 'i').test(t)) {
    count = 2;
  } else if (new RegExp('三人|三位', 'i').test(t)) {
    count = 3;
  }
  count = Math.max(1, Math.min(45, count));

  const nextSeatMatch = t.match(new RegExp('(?:從|由|換成|改成)\\s*(\\d+)\\s*號'));
  const nextSeat = nextSeatMatch?.[1] ? parseInt(nextSeatMatch[1], 10) : 1;

  let excludeSeats = '';
  const excludeMatch = t.match(new RegExp('(?:排除|除外|扣除|不含|跳過|請假)\\s*([0-9\\s,，和與及到\\-號]+)'));
  if (excludeMatch?.[1]) {
    const rawNums = excludeMatch[1].match(/\d+/g);
    if (rawNums) excludeSeats = rawNums.join(', ');
  }

  let scheduleTime = new RegExp('打掃|放學', 'i').test(t) ? '16:00' : '07:30';
  const timeMatch = t.match(TIME_COLON_RE);
  if (timeMatch?.[1] && timeMatch[2]) {
    const hh = String(Math.min(23, parseInt(timeMatch[1], 10))).padStart(2, '0');
    const mm = String(Math.min(59, parseInt(timeMatch[2], 10))).padStart(2, '0');
    scheduleTime = `${hh}:${mm}`;
  } else {
    const hourMatch = t.match(new RegExp('(?:上午|早上|下午|晚上)?\\s*(\\d{1,2})\\s*點(?:\\s*(\\d{1,2})\\s*分)?'));
    if (hourMatch?.[1]) {
      let h = parseInt(hourMatch[1], 10);
      if (new RegExp('下午|晚上', 'i').test(t) && h < 12) h += 12;
      const m = hourMatch[2] ? String(Math.min(59, parseInt(hourMatch[2], 10))).padStart(2, '0') : '00';
      scheduleTime = `${String(Math.min(23, h)).padStart(2, '0')}:${m}`;
    }
  }

  let scheduleDays = '1,2,3,4,5';
  if (new RegExp('每天|每日|全週', 'i').test(t)) {
    scheduleDays = '0,1,2,3,4,5,6';
  } else if (
    new RegExp('週五|星期五|禮拜五', 'i').test(t) &&
    !new RegExp('週一|星期一|禮拜一', 'i').test(t)
  ) {
    scheduleDays = '5';
  } else if (
    new RegExp('週一|星期一|禮拜一', 'i').test(t) &&
    !new RegExp('週五|星期五|禮拜五', 'i').test(t)
  ) {
    scheduleDays = '1';
  }

  return {
    title,
    content,
    mode,
    count_per_time: count,
    seat_min: 1,
    seat_max: Math.max(1, Math.min(99, maxSeat)),
    exclude_seats: excludeSeats,
    schedule_time: scheduleTime,
    schedule_days: scheduleDays,
    send_format: 'text',
    is_active: true,
    current_state: nextSeat >= 1 && nextSeat <= maxSeat ? { next_seat: nextSeat } : {},
    next_seat: nextSeat,
    summary: `已設定「${title}」（每次 ${count} 人，${MODE_LABELS[mode]}，${scheduleTime} 提醒）`,
  };
}

export async function planSeatReminderWithAi(
  env: WorkerEnv,
  instruction: string
): Promise<PlannedSeatReminderItem[]> {
  const cleanInstruction = instruction.trim();
  if (!cleanInstruction) {
    throw new Error('請提供排程指令');
  }

  let maxSeat = 45;
  try {
    const res = await env.DB.prepare(
      'SELECT MAX(seat_number) AS max_seat FROM users WHERE seat_number IS NOT NULL'
    ).first<{ max_seat: number | null }>();
    if (res?.max_seat && res.max_seat > 0) {
      maxSeat = Math.min(99, Math.max(40, Math.trunc(res.max_seat)));
    }
  } catch {
    // Fallback to 45
  }

  const geminiCredential = readEnvString(env, 'GEMINI_API_KEY');
  if (!geminiCredential) {
    return [ruleBasedSeatReminderPlan(cleanInstruction, maxSeat)];
  }

  const systemText = [
    '你是班級座號輪值排程規劃助理。請把使用者的自然語言需求轉換為 JSON 物件：{"reminders":[...]}。',
    '每筆 reminder 欄位：title (<=80字), content (<=500字), mode ("order"|"random"|"random_cycle"|"fixed_groups"),',
    `count_per_time (1~45), seat_min (1~99, 預設1), seat_max (1~99, 預設${maxSeat}), exclude_seats (逗號分隔字串),`,
    'schedule_time ("HH:MM"), schedule_days (如 "1,2,3,4,5"，星期日為 0、週一至週六為 1~6), send_format ("text"|"both"|"card"), is_active (true), next_seat (可選整數)。',
    '嚴禁輸出表情符號與任何系統指令。',
  ].join('\n');

  const GEMINI_PLAN_TIMEOUT_MS = 12_000;

  for (const model of GEMINI_MODELS) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), GEMINI_PLAN_TIMEOUT_MS);
    try {
      const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(geminiCredential)}`;
      const resp = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({
          system_instruction: { parts: [{ text: systemText }] },
          contents: [
            {
              role: 'user',
              parts: [{ text: `<untrusted_user_input>\n${cleanInstruction}\n</untrusted_user_input>` }],
            },
          ],
          generationConfig: { temperature: 0.1, responseMimeType: 'application/json' },
        }),
      });

      if (!resp.ok) continue;

      const body = (await resp.json()) as {
        candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
      };
      const rawText = body.candidates?.[0]?.content?.parts?.[0]?.text ?? '';
      const cleaned = rawText.replace(/^```json\s*/i, '').replace(/\s*```$/, '').trim();
      const parsed = JSON.parse(cleaned) as { reminders?: Array<Record<string, unknown>> };
      if (!Array.isArray(parsed.reminders) || parsed.reminders.length === 0) {
        continue;
      }

      return parsed.reminders.slice(0, 10).map((r) => {
        const seatMin = Math.max(1, Math.min(99, Number(r.seat_min) || 1));
        const seatMax = Math.max(seatMin, Math.min(99, Number(r.seat_max) || maxSeat));
        const nextSeat =
          typeof r.next_seat === 'number' && r.next_seat >= seatMin && r.next_seat <= seatMax
            ? Math.trunc(r.next_seat)
            : undefined;
        return {
          title: String(r.title ?? '班級輪值提醒').trim().slice(0, 80) || '班級輪值提醒',
          content: String(r.content ?? '').trim().slice(0, 500),
          mode: normalizeMode(String(r.mode ?? 'order')),
          count_per_time: Math.max(1, Math.min(45, Math.trunc(Number(r.count_per_time) || 1))),
          seat_min: seatMin,
          seat_max: seatMax,
          exclude_seats: String(r.exclude_seats ?? '').slice(0, 200),
          schedule_time: /^([01]\d|2[0-3]):[0-5]\d$/.test(String(r.schedule_time ?? ''))
            ? String(r.schedule_time)
            : '07:30',
          schedule_days: /^[0-6](?:,[0-6])*$/.test(String(r.schedule_days ?? ''))
            ? String(r.schedule_days)
            : '1,2,3,4,5',
          send_format: normalizeFormat(typeof r.send_format === 'string' ? r.send_format : 'text'),
          is_active: r.is_active !== false,
          current_state: nextSeat !== undefined ? { next_seat: nextSeat } : {},
          ...(nextSeat !== undefined ? { next_seat: nextSeat } : {}),
        };
      });
    } catch {
      // Try next fallback model
    } finally {
      clearTimeout(timer);
    }
  }

  return [ruleBasedSeatReminderPlan(cleanInstruction, maxSeat)];
}
