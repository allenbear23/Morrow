// Unified 15-minute weekday Cron dispatcher for Cloudflare Workers.
// Guarantees ZERO D1 reads/writes on weekends & national holidays,
// idempotent daily schedule push, seat reminder dispatch, and weekly log/session cleanup.

import { readEnvString, type WorkerEnv } from '../env.ts';
import {
  cleanupExpiredPendingTasks,
  cleanupExpiredSessions,
  cleanupOldPushLogs,
  getSettings,
} from '../db/repositories.ts';
import { getAllSeatReminders, executeSeatReminder } from './seatReminders.ts';
import { invalidateDutiesTodayCache } from './edgeCache.ts';
import { sendDailyReminder } from './reminder.ts';
import { getTaipeiNowParts, isHoliday, isWeekend } from '../../../shared/dates.ts';

function parseHHMMToMinutes(hhmm: string): number | null {
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(hhmm.trim());
  if (!m?.[1] || !m[2]) return null;
  return parseInt(m[1], 10) * 60 + parseInt(m[2], 10);
}

function isInCronWindow(currentMinutes: number, targetHHMM: string): boolean {
  const targetMinutes = parseHHMMToMinutes(targetHHMM);
  if (targetMinutes === null) return false;
  return currentMinutes >= targetMinutes && currentMinutes < targetMinutes + 15;
}

export interface CronRunSummary {
  readonly dateKey: string;
  readonly timeHHMM: string;
  readonly skipped: boolean;
  readonly reason?: string;
  readonly dailyPushSent: boolean;
  readonly seatRemindersDispatched: number;
  readonly cleanedUp: boolean;
}

export async function runScheduledCron(
  env: WorkerEnv,
  scheduledTimeMs: number = Date.now()
): Promise<CronRunSummary> {
  const refDate = new Date(scheduledTimeMs);
  const taipei = getTaipeiNowParts(refDate);

  // Zero D1 reads/writes on weekends and Taiwan national holidays
  if (isWeekend(taipei.dateKey) || isHoliday(taipei.dateKey)) {
    return {
      dateKey: taipei.dateKey,
      timeHHMM: taipei.timeHHMM,
      skipped: true,
      reason: isHoliday(taipei.dateKey) ? 'holiday' : 'weekend',
      dailyPushSent: false,
      seatRemindersDispatched: 0,
      cleanedUp: false,
    };
  }

  const currentMinutes = taipei.hour * 60 + taipei.minute;
  const settings = await getSettings(env);
  let dailyPushSent = false;

  // 1. Daily tomorrow schedule push
  const isActive = (settings.is_active ?? '1') === '1';
  const remindTime = settings.remind_time || '18:00';
  const lastDailyDate = settings.last_daily_schedule_date || '';

  if (
    isActive &&
    lastDailyDate !== taipei.dateKey &&
    isInCronWindow(currentMinutes, remindTime)
  ) {
    const lineCredential = readEnvString(env, 'LINE_CHANNEL_ACCESS_TOKEN');
    const groupId = settings.line_group_id || '';
    if (lineCredential && groupId) {
      const res = await sendDailyReminder(env, { referenceDate: refDate }).catch(() => null);
      if (res && !res.skipped) {
        dailyPushSent = true;
      }
    }
  }

  // 2. Active seat reminders matching current 15-minute window
  let seatRemindersDispatched = 0;
  const reminders = await getAllSeatReminders(env, taipei.dateKey);

  for (const reminder of reminders) {
    if (!reminder.is_active) continue;
    const days = reminder.schedule_days
      .split(',')
      .map((s) => parseInt(s.trim(), 10))
      .filter((n) => !Number.isNaN(n));
    if (!days.includes(taipei.dayOfWeek)) continue;
    if (!isInCronWindow(currentMinutes, reminder.schedule_time)) continue;

    // Idempotency: skip if already assigned today
    if (reminder.current_state.last_assigned_date === taipei.dateKey) {
      continue;
    }

    try {
      // executeSeatReminder persists the assignment before LINE delivery, so a
      // push failure still advances the rota and blocks duplicate same-day runs.
      await executeSeatReminder(env, reminder.id, {
        sendLine: true,
        dryRun: false,
        targetDate: refDate,
        targetDateKey: taipei.dateKey,
      });
      seatRemindersDispatched += 1;
    } catch {
      // Picking or persistence failed; keep state untouched for a later attempt.
    }
  }
  if (seatRemindersDispatched > 0) {
    // Duty labels/schedules may have advanced; publish the new state to edge caches.
    await invalidateDutiesTodayCache(taipei.dateKey);
  }

  // 3. Weekly retention cleanup (Friday 23:45 Asia/Taipei window)
  let cleanedUp = false;
  if (taipei.dayOfWeek === 5 && taipei.hour === 23 && taipei.minute >= 45) {
    await Promise.all([
      cleanupExpiredSessions(env, scheduledTimeMs),
      cleanupExpiredPendingTasks(env, scheduledTimeMs),
      cleanupOldPushLogs(env, 90, scheduledTimeMs),
    ]);
    cleanedUp = true;
  }

  return {
    dateKey: taipei.dateKey,
    timeHHMM: taipei.timeHHMM,
    skipped: false,
    dailyPushSent,
    seatRemindersDispatched,
    cleanedUp,
  };
}
