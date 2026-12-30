// Tomorrow schedule reminder builder & dispatcher shared by admin routes, webhook, and cron.

import { readEnvString, type WorkerEnv } from '../env.ts';
import {
  claimSettingOnce,
  getAllTodos,
  getSetting,
  getSettings,
  recordLinePushLog,
  setSetting,
} from '../db/repositories.ts';
import {
  BRIDGE_GROUP_ID_PATTERN,
  OFFICIAL_LINE_GROUP_ID_PATTERN,
  resolveBridgeTargetName,
} from './bridgeTarget.ts';
import {
  bridgeTrigger,
  resolveSecondaryBotConfig,
  sanitizeBridgeText,
} from './secondaryBotBridge.ts';
import { getWeatherForecast, type DetailedWeatherForecast } from './weather.ts';
import {
  buildSeatUserMap,
  getAllSeatReminders,
  getFixedGroupSeatsForDate,
  getScheduledDutiesForDate,
  getSeatPool,
  predictOrderSeatsForDate,
} from './seatReminders.ts';
import {
  buildTomorrowScheduleMessage,
  sendLinePushMessage,
  type ScheduleCardClassInput,
} from './line.ts';
import {
  ALL_PERIODS,
  FULL_DAY_NAMES,
  PERIOD_NAME,
  PERIOD_TIME,
  examOn,
  nextExamCountdown,
  subjectFor,
} from '../../../shared/school.ts';
import {
  addDaysToKey,
  clampWeek,
  dayOfWeekOfKey,
  displayDateTitle,
  formatDateKey,
  getTaipeiNowParts,
  holidayName,
  isHoliday,
  isSchoolDay,
  isWeekend,
  nextBusinessDay,
  schoolDayOfKey,
  weekOf,
} from '../../../shared/dates.ts';
import type { DutyEntry, ReminderPreviewResponse } from '../../../shared/contracts.ts';

/** Short-lived D1 flag key set when a manual test send triggers the secondary bridge. */
export const MANUAL_BRIDGE_TRIGGER_UNTIL_KEY = 'manual_bridge_trigger_until';
const MANUAL_BRIDGE_TRIGGER_TTL_MS = 90_000;

/**
 * Shared upcoming duties summary for AI prompts (used by both LINE webhook and web /mo).
 */
export async function buildDutiesContextForAi(env: WorkerEnv, daysAhead = 7): Promise<string> {
  try {
    const todayKey = getTaipeiNowParts().dateKey;
    const [allReminders, userMap] = await Promise.all([
      getAllSeatReminders(env, todayKey),
      buildSeatUserMap(env),
    ]);
    const activeReminders = allReminders.filter((r) => r.is_active);
    if (activeReminders.length === 0) return '';

    const lines: string[] = [];
    for (let i = 0; i <= daysAhead; i += 1) {
      const dateKey = addDaysToKey(todayKey, i);
      const dow = dayOfWeekOfKey(dateKey);
      const dayName = FULL_DAY_NAMES[dow] ?? '';
      const daySummaries: string[] = [];

      for (const reminder of activeReminders) {
        const days = reminder.schedule_days
          .split(',')
          .map((s) => parseInt(s.trim(), 10))
          .filter((n) => !Number.isNaN(n))
          .map((n) => (n === 7 ? 0 : n));
        if (!days.includes(dow)) continue;

        const includeWeekend = days.includes(0) || days.includes(6);
        if (!includeWeekend && isHoliday(dateKey)) continue;

        const pool = getSeatPool(reminder.seat_min, reminder.seat_max, reminder.exclude_seats);
        if (pool.length === 0) continue;

        const state = reminder.current_state;
        let pickedSeats: number[] = [];

        if (reminder.mode === 'fixed_groups') {
          pickedSeats = getFixedGroupSeatsForDate(state, dateKey);
          if (pickedSeats.length === 0) continue;
        } else if (dateKey === todayKey && reminder.today_assigned && reminder.today_assigned.length > 0) {
          pickedSeats = reminder.today_assigned;
        } else if (reminder.mode === 'order') {
          pickedSeats = predictOrderSeatsForDate(reminder, pool, dateKey, todayKey);
          if (pickedSeats.length === 0) continue;
        } else {
          // Random / random_cycle reminders are not predetermined for future dates.
          daySummaries.push(`${reminder.title}：待當日抽籤`);
          continue;
        }

        const labels = pickedSeats.map((seat) => {
          const matched = userMap.get(seat);
          const displayName = matched?.displayName ? matched.displayName : null;
          return displayName ? `${seat} 號 (${displayName})` : `${seat} 號`;
        });
        daySummaries.push(`${reminder.title}：${labels.join('、')}`);
      }

      if (daySummaries.length > 0) {
        lines.push(`- ${dateKey} (${dayName}): ${daySummaries.join(' ｜ ')}`);
      }
    }
    return lines.join('\n');
  } catch {
    return '';
  }
}

/**
 * Thrown when an explicitly requested reminder target is a bridge-only group mid.
 * The official LINE account cannot deliver to that mid, so falling back to the
 * official push would only cause an opaque LINE 400 error.
 */
export class SecondaryOnlyTargetError extends Error {
  readonly code = 'SECONDARY_ONLY_TARGET';
  constructor() {
    super('這個群組只能由副帳號推播，副帳號目前未就緒或發送失敗，請稍後再試');
    this.name = 'SecondaryOnlyTargetError';
  }
}

export interface TomorrowSchedulePayload {
  readonly targetDate: string;
  readonly displayDateTitle: string;
  readonly weekNum: number;
  readonly isWeekend: boolean;
  readonly isHoliday: boolean;
  readonly holidayName: string | null;
  readonly exam: { readonly start: string; readonly end: string; readonly name: string } | null;
  readonly examCountdown: { readonly examName: string; readonly days: number } | null;
  readonly weather: DetailedWeatherForecast | null;
  readonly duties: DutyEntry[];
  readonly classes: ScheduleCardClassInput[];
  readonly text: string;
  readonly flexMessage: Record<string, unknown>;
}

export async function buildScheduleDataForTargetDate(
  env: WorkerEnv,
  targetDateKey: string
): Promise<TomorrowSchedulePayload> {
  const weekNum = clampWeek(weekOf(targetDateKey));
  const schoolDay = schoolDayOfKey(targetDateKey);
  const weekend = isWeekend(targetDateKey);
  const holiday = holidayName(targetDateKey);
  const exam = examOn(targetDateKey);
  const countdown = nextExamCountdown(targetDateKey);
  const title = displayDateTitle(targetDateKey);

  const [todosAll, settingsWithWeather, duties] = await Promise.all([
    getAllTodos(env),
    getSettings(env).then(async (settings) => {
      const weatherEnabled = (settings.weather_enabled ?? '1') !== '0';
      const weatherLocation = settings.weather_location || '臺北市';
      const weather = weatherEnabled
        ? await getWeatherForecast(targetDateKey, weatherLocation)
        : null;
      return { settings, weather };
    }),
    getScheduledDutiesForDate(env, targetDateKey).catch(() => []),
  ]);
  const { settings, weather } = settingsWithWeather;
  const classes: ScheduleCardClassInput[] = [];

  if (!weekend && !holiday && schoolDay !== null) {
    for (const period of ALL_PERIODS) {
      const slotKey = `w${weekNum}_${period}-${schoolDay}`;
      const slotTodos = (todosAll[slotKey] ?? []).filter((t) => !t.done);
      if (slotTodos.length === 0) continue;

      const subject =
        period === 9 ? '其他事項' : subjectFor(weekNum, schoolDay, period).full;
      classes.push({
        period,
        periodName: PERIOD_NAME[period],
        time: PERIOD_TIME[period],
        subject,
        todos: slotTodos,
      });
    }
  }

  const siteUrl = settings.site_url || readEnvString(env, 'SITE_URL') || 'https://morrow.example.com';

  const examCountdown =
    !exam && countdown ? { examName: countdown.exam.name, days: countdown.days } : null;

  const { text, flexMessage } = buildTomorrowScheduleMessage({
    targetDate: targetDateKey,
    displayDateTitle: title,
    isHoliday: Boolean(holiday),
    holidayName: holiday,
    isWeekend: weekend,
    exam,
    examCountdown,
    weather,
    duties,
    classes,
    siteUrl,
  });

  return {
    targetDate: targetDateKey,
    displayDateTitle: title,
    weekNum,
    isWeekend: weekend,
    isHoliday: Boolean(holiday),
    holidayName: holiday,
    exam,
    examCountdown,
    weather,
    duties,
    classes,
    text,
    flexMessage,
  };
}

export async function buildTomorrowPreview(
  env: WorkerEnv,
  referenceDate: Date | string = new Date()
): Promise<ReminderPreviewResponse['data']> {
  const refKey = formatDateKey(referenceDate);
  const targetDateKey = nextBusinessDay(refKey);
  const data = await buildScheduleDataForTargetDate(env, targetDateKey);

  return {
    targetDate: data.targetDate,
    displayDateTitle: data.displayDateTitle,
    weekNum: data.weekNum,
    isHoliday: data.isHoliday,
    holidayName: data.holidayName,
    exam: data.exam,
    examCountdown: data.examCountdown,
    weather: data.weather
      ? {
          cityName: data.weather.cityName,
          condition: data.weather.condition,
          tempMin: data.weather.tempMin,
          tempMax: data.weather.tempMax,
          pop: data.weather.pop,
          singleLineText: data.weather.singleLineText,
        }
      : null,
    duties: data.duties,
    classes: data.classes,
    text: data.text,
    flexMessage: data.flexMessage,
  };
}

export async function sendDailyReminder(
  env: WorkerEnv,
  options: {
    readonly referenceDate?: Date;
    readonly targetDate?: string | undefined;
    readonly targetGroupId?: string | undefined;
    readonly forceSend?: boolean;
  } = {}
): Promise<
  | { skipped: true; reason: string; date: string }
  | {
      skipped: false;
      targetDate: string;
      targetGroupId: string;
      via: 'secondary' | 'official';
      message: string;
    }
> {
  const now = options.referenceDate ?? new Date();
  const todayKey = getTaipeiNowParts(now).dateKey;
  const requestedTarget = (options.targetGroupId ?? '').trim();
  const defaultTargetDate = nextBusinessDay(todayKey);
  const targetDateKey = options.targetDate ?? defaultTargetDate;
  const isCustomTargetDate = Boolean(options.targetDate && options.targetDate !== defaultTargetDate);

  // Only record daily idempotency state on scheduled/default-group/default-date sends;
  // manual test sends (forceSend), custom target groups, or custom dates must never
  // suppress that evening's scheduled class push.
  const shouldRecordDailyDate = !options.forceSend && !requestedTarget && !isCustomTargetDate;

  let claimedDailyDate = false;
  let previousDailyDate = '';

  if (!options.forceSend) {
    if (!isSchoolDay(todayKey)) {
      const reason = isHoliday(todayKey) ? 'holiday' : 'weekend';
      return { skipped: true, reason, date: todayKey };
    }
    const lastSent = (await getSetting(env, 'last_daily_schedule_date')) ?? '';
    if (lastSent === todayKey) {
      return { skipped: true, reason: 'already_sent_today', date: todayKey };
    }
    previousDailyDate = lastSent;
  }

  if (!options.forceSend && (isWeekend(targetDateKey) || isHoliday(targetDateKey))) {
    const dow = dayOfWeekOfKey(targetDateKey);
    const reason = dow === 0 || dow === 6 ? 'weekend' : 'holiday';
    return { skipped: true, reason, date: targetDateKey };
  }

  if (shouldRecordDailyDate) {
    // Atomic D1 claim prevents duplicate sends across isolates or duplicate cron deliveries.
    claimedDailyDate = await claimSettingOnce(env, 'last_daily_schedule_date', todayKey);
    if (!claimedDailyDate) {
      return { skipped: true, reason: 'already_sent_today', date: todayKey };
    }
  }

  try {
    // Preferred path: ask the secondary account bridge to send the query command so the
    // main bot replies with the schedule. Bypass bridgeTrigger when an explicit non-default
    // targetDate was requested, since the bridge command only queries tomorrow's schedule.
    if (!isCustomTargetDate) {
      const secondary = await resolveSecondaryBotConfig(env).catch(() => null);
      if (secondary && secondary.enabled && secondary.ready) {
        const settings = await getSettings(env);
        const mainGroupId = (settings.line_group_id ?? '').trim();
        const configuredTarget = (secondary.configuredTargetGroupId ?? '').trim();
        let target = requestedTarget || configuredTarget || mainGroupId || '';
        // The bridge cannot resolve official LINE `C…` group ids (its local group list is
        // empty), so translate a known official id to its D1-stored group name first.
        // The helper leaves bridge mids (lowercase `c…`) and plain group names untouched.
        if (target) {
          target = await resolveBridgeTargetName(env, target);
        }

        if (!target || OFFICIAL_LINE_GROUP_ID_PATTERN.test(target)) {
          // Empty target or an official id the bridge cannot resolve: skip the bridge
          // entirely instead of letting it time out, and fall back to the official push.
          await recordLinePushLog(env, {
            targetId: target || null,
            messageType: 'secondary_daily_reminder',
            status: 'failed',
            errorMessage: target ? 'unresolved_official_group' : 'no_target',
          }).catch(() => undefined);
        } else {
          // Manual/custom-target sends use the secondary bridge to post `/課表` in the
          // group, which triggers the LINE webhook. Record a short-lived flag so the
          // webhook does not mistake this test send for today's scheduled evening push.
          if (!shouldRecordDailyDate) {
            await setSetting(
              env,
              MANUAL_BRIDGE_TRIGGER_UNTIL_KEY,
              String(Date.now() + MANUAL_BRIDGE_TRIGGER_TTL_MS)
            ).catch(() => undefined);
          }
          const result = await bridgeTrigger(secondary, { target, force: true });
          if (result.ok && !result.data.skipped) {
            return {
              skipped: false,
              targetDate: targetDateKey,
              targetGroupId:
                requestedTarget || configuredTarget || mainGroupId || result.data.target,
              via: 'secondary',
              message: '明日課表與提醒已透過副帳號觸發推播',
            };
          }
          if (!shouldRecordDailyDate) {
            await setSetting(env, MANUAL_BRIDGE_TRIGGER_UNTIL_KEY, '').catch(() => undefined);
          }
          await recordLinePushLog(env, {
            targetId: target || null,
            messageType: 'secondary_daily_reminder',
            status: 'failed',
            errorMessage: result.ok
              ? sanitizeBridgeText(`skipped:${result.data.reason ?? 'unknown'}`, secondary.token)
              : sanitizeBridgeText(result.error, secondary.token),
          }).catch(() => undefined);
        }
      }
    }

    // A bridge-only mid (lowercase `c` + 32 hex) cannot be delivered by the official
    // LINE account. Never pass it to the official push API; fail with a clear error
    // so the admin UI can say only the secondary account can reach this group. When no
    // target was explicitly requested (e.g. cron), keep falling back to line_group_id
    // unless that stored gate itself is a bridge mid.
    const lineCredential = readEnvString(env, 'LINE_CHANNEL_ACCESS_TOKEN');
    const groupId = requestedTarget || (await getSetting(env, 'line_group_id')) || '';
    if (groupId && BRIDGE_GROUP_ID_PATTERN.test(groupId)) {
      throw new SecondaryOnlyTargetError();
    }
    if (!lineCredential || !groupId) {
      throw new Error('未設定完整的 LINE Token 或目標 Group ID，無法發送');
    }

    const data = await buildScheduleDataForTargetDate(env, targetDateKey);
    await sendLinePushMessage(env, lineCredential, groupId, [data.flexMessage]);

    return {
      skipped: false,
      targetDate: targetDateKey,
      targetGroupId: groupId,
      via: 'official',
      message: '明日課表與提醒已成功推播至 LINE 群組',
    };
  } catch (err) {
    if (claimedDailyDate) {
      await setSetting(env, 'last_daily_schedule_date', previousDailyDate).catch(() => undefined);
    }
    throw err;
  }
}
