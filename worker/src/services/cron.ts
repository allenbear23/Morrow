// Unified 15-minute weekday Cron dispatcher for Cloudflare Workers.
// Guarantees ZERO D1 reads/writes on weekends & national holidays,
// idempotent daily schedule push, seat reminder dispatch, and weekly log/session cleanup.

import { readEnvString, type WorkerEnv } from '../env.ts';
import {
  cleanupExpiredClassroomKeys,
  cleanupExpiredPendingTasks,
  cleanupExpiredSessions,
  cleanupOldAuditLogs,
  cleanupOldPushLogs,
  getSettings,
  setSetting,
} from '../db/repositories.ts';
import { getAllSeatReminders, executeSeatReminder } from './seatReminders.ts';
import { invalidateDutiesTodayCache } from './edgeCache.ts';
import { getGoogleClassroomAuth } from '../db/googleClassroom.ts';
import { syncGoogleClassroom } from './googleClassroom.ts';
import { sendDailyReminder } from './reminder.ts';
import { diffDays, getTaipeiNowParts, isHoliday, isValidDateKey, isWeekend } from '../../../shared/dates.ts';

// Skip scanning seat_reminders during overnight hours (22:00–05:59 Asia/Taipei)
// to avoid unnecessary D1 reads on every 15-minute cron tick.
const SEAT_REMINDER_START_HOUR = 6;
const SEAT_REMINDER_END_HOUR = 22;
const CLASSROOM_SYNC_INTERVAL_MS = 60 * 60 * 1000; // Once per hour during active school hours

function parseHHMMToMinutes(hhmm: string): number | null {
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(hhmm.trim());
  if (!m?.[1] || !m[2]) return null;
  return parseInt(m[1], 10) * 60 + parseInt(m[2], 10);
}

function isInCronWindow(
  currentMinutes: number,
  targetHHMM: string,
  windowEndHour = 24
): boolean {
  const targetMinutes = parseHHMMToMinutes(targetHHMM);
  if (targetMinutes === null) return false;
  if (currentMinutes >= targetMinutes && currentMinutes < targetMinutes + 15) {
    return true;
  }
  // Targets in the final 14 minutes before midnight (23:46-23:59) or before the
  // seat-reminder overnight cutoff (21:46-21:59) have no later */15 tick inside
  // the same active window, so fire them on the last tick (:45) of that hour.
  const lastTickMinutes = (windowEndHour - 1) * 60 + 45;
  return (
    currentMinutes === lastTickMinutes &&
    targetMinutes > lastTickMinutes &&
    targetMinutes < windowEndHour * 60
  );
}

function shouldRunWeeklyCleanup(
  taipei: { readonly dateKey: string; readonly dayOfWeek: number; readonly hour: number; readonly minute: number },
  lastCleanupDate: string
): boolean {
  if (taipei.hour !== 23 || taipei.minute < 45) return false;
  if (lastCleanupDate === taipei.dateKey) return false;
  if (taipei.dayOfWeek === 5) return true;
  // If a Friday was a national holiday (cron returned early), catch up on the next weekday 23:45.
  if (isValidDateKey(lastCleanupDate) && diffDays(lastCleanupDate, taipei.dateKey) >= 7) {
    return true;
  }
  return false;
}

export interface CronRunSummary {
  readonly dateKey: string;
  readonly timeHHMM: string;
  readonly skipped: boolean;
  readonly reason?: string;
  readonly dailyPushSent: boolean;
  readonly seatRemindersDispatched: number;
  readonly classroomTasksAdded?: number;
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
    const groupId = (settings.line_group_id || '').trim();
    const secondaryEnabled = (settings.secondary_bot_enabled ?? '0') === '1';
    if ((lineCredential && groupId) || secondaryEnabled) {
      const res = await sendDailyReminder(env, { referenceDate: refDate }).catch((err) => {
        console.error('[cron] sendDailyReminder failed', err);
        return null;
      });
      if (res && !res.skipped) {
        dailyPushSent = true;
      }
    }
  }

  // 2. Active seat reminders matching current 15-minute window (school-day active hours only)
  let seatRemindersDispatched = 0;
  if (taipei.hour >= SEAT_REMINDER_START_HOUR && taipei.hour < SEAT_REMINDER_END_HOUR) {
    const reminders = await getAllSeatReminders(env, taipei.dateKey);

    for (const reminder of reminders) {
      if (!reminder.is_active) continue;
      const days = reminder.schedule_days
        .split(',')
        .map((s) => parseInt(s.trim(), 10))
        .filter((n) => !Number.isNaN(n))
        .map((n) => (n === 7 ? 0 : n));
      if (!days.includes(taipei.dayOfWeek)) continue;
      if (!isInCronWindow(currentMinutes, reminder.schedule_time, SEAT_REMINDER_END_HOUR)) continue;

      // Idempotency: skip if already assigned today
      if (reminder.current_state.last_assigned_date === taipei.dateKey) {
        continue;
      }

      try {
        // executeSeatReminder atomically claims & persists the assignment before LINE
        // delivery, so concurrent cron deliveries cannot double-push or double-advance.
        const execRes = await executeSeatReminder(env, reminder.id, {
          sendLine: true,
          dryRun: false,
          targetDate: refDate,
          targetDateKey: taipei.dateKey,
          oncePerDay: true,
        });
        if (!execRes.alreadyExecuted) {
          seatRemindersDispatched += 1;
        }
      } catch (err) {
        // Picking or persistence failed; keep state untouched for a later attempt.
        console.error('[cron] executeSeatReminder failed', { reminderId: reminder.id, err });
      }
    }
    if (seatRemindersDispatched > 0) {
      // Duty labels/schedules may have advanced; publish the new state to edge caches.
      await invalidateDutiesTodayCache(taipei.dateKey);
    }
  }

  // 2.5 Hourly Google Classroom coursework/announcement sync during school-day active hours.
  // Defer to the next 15-minute tick if LINE pushes already consumed subrequests in this tick.
  let classroomTasksAdded = 0;
  const pushedThisTick = dailyPushSent || seatRemindersDispatched > 0;
  if (
    !pushedThisTick &&
    taipei.hour >= 7 &&
    taipei.hour < SEAT_REMINDER_END_HOUR &&
    (settings.google_classroom_auto_sync ?? '1') !== '0'
  ) {
    const gcAuth = await getGoogleClassroomAuth(env);
    if (
      gcAuth?.encrypted_refresh_token &&
      scheduledTimeMs - Number(gcAuth.last_synced_at ?? 0) >= CLASSROOM_SYNC_INTERVAL_MS
    ) {
      const gcRes = await syncGoogleClassroom(env, { addTodos: true }).catch((err) => {
        console.error('[cron] syncGoogleClassroom failed', err);
        return null;
      });
      if (gcRes) classroomTasksAdded = gcRes.tasksAdded;
    }
  }

  // 3. Weekly retention cleanup (Friday 23:45 Asia/Taipei, or catch-up on next weekday 23:45 if Friday was a holiday)
  let cleanedUp = false;
  const lastCleanupDate = settings.last_weekly_cleanup_date || '';
  if (shouldRunWeeklyCleanup(taipei, lastCleanupDate)) {
    await Promise.all([
      cleanupExpiredSessions(env, scheduledTimeMs).catch((err) => {
        console.error('[cron] cleanupExpiredSessions failed', err);
      }),
      cleanupExpiredPendingTasks(env, scheduledTimeMs).catch((err) => {
        console.error('[cron] cleanupExpiredPendingTasks failed', err);
      }),
      cleanupOldPushLogs(env, 90, scheduledTimeMs).catch((err) => {
        console.error('[cron] cleanupOldPushLogs failed', err);
      }),
      cleanupOldAuditLogs(env, 90, scheduledTimeMs).catch((err) => {
        console.error('[cron] cleanupOldAuditLogs failed', err);
      }),
      cleanupExpiredClassroomKeys(env, 30, scheduledTimeMs).catch((err) => {
        console.error('[cron] cleanupExpiredClassroomKeys failed', err);
      }),
    ]);
    await setSetting(env, 'last_weekly_cleanup_date', taipei.dateKey).catch((err) => {
      console.error('[cron] failed to record last_weekly_cleanup_date', err);
    });
    cleanedUp = true;
  }

  return {
    dateKey: taipei.dateKey,
    timeHHMM: taipei.timeHHMM,
    skipped: false,
    dailyPushSent,
    seatRemindersDispatched,
    classroomTasksAdded,
    cleanedUp,
  };
}
