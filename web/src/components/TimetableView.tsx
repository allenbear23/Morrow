'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { Attention } from './Attention';
import { Icon } from './Icon';
import { StatusLine } from './Overlays';
import { PageHead } from './PageHead';
import { WeekSkeleton } from './Skeleton';
import { SlotBody, slotTitle } from './SlotSheet';
import { WeekGrid } from './WeekGrid';
import {
  clampWeek,
  displayDateTitle,
  getTaipeiNowParts,
  homeWeek,
  nextSchoolDay,
  schoolDayOf,
  weekOf,
  weekRangeLabel,
} from '../lib/dates';
import { OTHER_PERIOD, TOTAL_WEEKS, examOn, nextExamCountdown, type Day, type Period } from '../lib/school';
import { useApp, type Duty, type Slot } from '../lib/store';
import { useNow } from '../lib/useNow';

type InspectorState = { kind: 'slot'; slot: Slot } | { kind: 'pick'; week: number } | null;

function dutySummary(d: Duty): string {
  // summaryText can carry the reminder title as a "標題：" prefix (e.g. "值日生：25 號");
  // the row already prints the title in its own <strong>, so strip the duplicate.
  const prefix = d.title ? `${d.title}：` : '';
  const text = d.summaryText && prefix && d.summaryText.startsWith(prefix) ? d.summaryText.slice(prefix.length) : d.summaryText;
  if (text) return text;
  if (d.assignedList.length > 0) {
    return d.assignedList
      .map((a) => a.label || (a.displayName ? `${a.seatNumber} 號 ${a.displayName}` : `${a.seatNumber} 號`))
      .join('、');
  }
  return '尚未排定';
}

export function TimetableView() {
  const app = useApp();
  const now = useNow();
  const [week, setWeek] = useState<number | null>(null);
  const [weekMotion, setWeekMotion] = useState<{ direction: -1 | 0 | 1; token: number }>({ direction: 0, token: 0 });
  const [inspector, setInspector] = useState<InspectorState>(null);

  useEffect(() => {
    if (!now || week !== null) return;
    const initialWeek = clampWeek(homeWeek(now));
    setWeek(initialWeek);
    // Only desktop shows the inline inspector; mobile opens a sheet, so it must
    // not pre-select a cell that has no visible panel behind it.
    const isDesktop = typeof window !== 'undefined' && window.matchMedia('(min-width: 900px)').matches;
    if (isDesktop) {
      const initialDay = schoolDayOf(nextSchoolDay(now)) ?? 1;
      setInspector({ kind: 'slot', slot: { week: initialWeek, day: initialDay, period: 1 } });
    }
  }, [now, week]);

  const goToWeek = (target: number, direction: -1 | 1) => {
    if (week === null) return;
    const next = clampWeek(target);
    if (next === week) return;
    setWeek(next);
    setWeekMotion((motion) => ({ direction, token: motion.token + 1 }));
  };

  const openSlotAt = (w: number, d: Day, period: Period) => {
    const slot: Slot = { week: w, day: d, period };
    const isDesktop = typeof window !== 'undefined' && window.matchMedia('(min-width: 900px)').matches;
    if (isDesktop) {
      setInspector({ kind: 'slot', slot });
    } else {
      app.openSheet({ kind: 'slot', slot });
    }
  };

  const openSlot = (d: Day, period: Period) => {
    if (week === null) return;
    openSlotAt(week, d, period);
  };

  const openAdd = () => {
    if (!week) return;
    if (app.needLogin('新增事項要先用 LINE 登入。')) return;
    const isDesktop = typeof window !== 'undefined' && window.matchMedia('(min-width: 900px)').matches;
    if (isDesktop) {
      setInspector({ kind: 'pick', week });
    } else {
      app.openSheet({ kind: 'pick', week });
    }
  };

  const taipei = now ? getTaipeiNowParts(now) : null;
  const todayKey = taipei?.dateKey ?? null;
  const currentExam = todayKey ? examOn(todayKey) : null;
  const countdown = todayKey && !currentExam ? nextExamCountdown(todayKey) : null;

  const current = now ? clampWeek(homeWeek(now)) : null;
  const authPending = !app.sessionReady;
  const signedOut = app.sessionReady && !app.user;
  const ready = now && week !== null && !(app.itemsState === 'loading' && Object.keys(app.items).length === 0);
  const activeSlot = inspector?.kind === 'slot' ? inspector.slot : null;
  const pickFallbackSlot: Slot | null =
    week !== null
      ? {
          week,
          day: now && weekOf(nextSchoolDay(now)) === week ? (schoolDayOf(nextSchoolDay(now)) ?? 1) : 1,
          period: OTHER_PERIOD,
        }
      : null;

  const backTargetLabel = weekOf(now ?? new Date()) === current ? '回到本週' : '回到下週';
  const headSub = week !== null
    ? `${todayKey ? `${displayDateTitle(todayKey)}・` : ''}第 ${week} 週・${weekRangeLabel(week)}`
    : todayKey
      ? displayDateTitle(todayKey)
      : ' ';

  return (
    <main>
      <PageHead
        title="課表"
        sub={headSub}
        actions={
          <>
            <Link href="/mo/" className="pill-link glass" aria-label="開啟 Mo 助理">
              <Icon name="chat" />
              <span>{'問 Mo'}</span>
            </Link>
            <button type="button" className="icon-button glass" aria-label="新增事項" onClick={openAdd}>
              <Icon name="plus" />
            </button>
          </>
        }
      />
      <div className="page-body">
        <StatusLine />

        {signedOut ? (
          <section className="signin-gate glass" aria-labelledby="signin-gate-title">
            <span className="signin-gate-icon" aria-hidden="true">
              <Icon name="shield" />
            </span>
            <h2 id="signin-gate-title" className="section-title">{'登入後查看班級課表'}</h2>
            <p className="hint">{'班級課表、事項與值日提醒只開放給班級 LINE 群組成員。請先用 LINE 登入。'}</p>
            <button type="button" className="button primary" onClick={app.login}>
              {'用 LINE 登入'}
            </button>
          </section>
        ) : authPending ? (
          <WeekSkeleton />
        ) : (
        <div className="timetable-layout">
          <div className="timetable-main">
            {now && todayKey && (
              <div className="timetable-focus">
                {(currentExam || countdown) && (
                  <section className={`highlight-card glass${currentExam ? ' is-exam' : ''}`} aria-label="段考倒數">
                    <span className="highlight-card-icon" aria-hidden="true">
                      <Icon name="clock" />
                    </span>
                    <div className="highlight-card-body">
                      <p className="highlight-card-title">
                        {currentExam ? `進行中：${currentExam.name}` : countdown!.exam.name}
                      </p>
                      <p className="highlight-card-sub">
                        {currentExam
                          ? `${currentExam.start} – ${currentExam.end}`
                          : `${countdown!.exam.start} – ${countdown!.exam.end}`}
                      </p>
                    </div>
                    {countdown && (
                      <span className="countdown-num">
                        {countdown.days === 0
                          ? '今天'
                          : countdown.days === 1
                            ? '明天'
                            : `${countdown.days} 天`}
                      </span>
                    )}
                  </section>
                )}

                <section className="highlight-card is-duty glass" aria-label="今日值日">
                  <span className="highlight-card-icon" aria-hidden="true">
                    <Icon name="bell" />
                  </span>
                  <div className="highlight-card-body">
                    <p className="highlight-card-title">{'今日值日提醒'}</p>
                    {app.duties === null ? (
                      <p className="highlight-card-sub">{'載入中…'}</p>
                    ) : app.duties.length === 0 ? (
                      <p className="highlight-card-sub">{'今天沒有排定的座號值日。'}</p>
                    ) : (
                      app.duties.map((d) => (
                        <p key={d.reminderId} className="highlight-card-sub">
                          <strong>{d.title}</strong>
                          {`（${d.scheduleTime}）：${dutySummary(d)}`}
                        </p>
                      ))
                    )}
                  </div>
                </section>
              </div>
            )}

            <div className="week-nav">
              <button
                type="button"
                className="icon-button glass"
                aria-label="上一週"
                disabled={week === null || week <= 1}
                onClick={() => { if (week !== null) goToWeek(week - 1, -1); }}
              >
                <Icon name="chevronLeft" />
              </button>
              {week !== null && current !== null && week !== current ? (
                <button
                  type="button"
                  className="week-return"
                  aria-label={`${backTargetLabel}（第 ${current} 週）`}
                  onClick={() => { if (week !== null && current !== null) goToWeek(current, current > week ? 1 : -1); }}
                >
                  {backTargetLabel}
                </button>
              ) : (
                <span className="week-label">{week === null ? '\u00A0' : '本週'}</span>
              )}
              <button
                type="button"
                className="icon-button glass"
                aria-label="下一週"
                disabled={week === null || week >= TOTAL_WEEKS}
                onClick={() => { if (week !== null) goToWeek(week + 1, 1); }}
              >
                <Icon name="chevronRight" />
              </button>
            </div>

            {!ready || week === null || !now ? (
              <WeekSkeleton />
            ) : (
              <WeekGrid
                week={week}
                now={now}
                items={app.items}
                selected={activeSlot && activeSlot.week === week ? { day: activeSlot.day, period: activeSlot.period } : null}
                enterDirection={weekMotion.direction}
                motionToken={weekMotion.token}
                onOpen={openSlot}
                onSwipeWeek={(delta) => { goToWeek((week ?? current ?? 1) + delta, delta); }}
              />
            )}

            {ready && now && (
              <Attention now={now} items={app.items} onOpen={openSlotAt} />
            )}
          </div>

          <aside className="inspector-desktop glass" aria-label="節次事項檢視">
            {inspector?.kind === 'pick' && pickFallbackSlot ? (
              <>
                <header className="sheet-head">
                  <h2>{'新增事項'}</h2>
                  <button
                    type="button"
                    className="icon-button small"
                    aria-label="關閉新增"
                    onClick={() => setInspector(null)}
                  >
                    <Icon name="close" />
                  </button>
                </header>
                <div className="inspector-scroll">
                  <SlotBody slot={pickFallbackSlot} picking />
                </div>
              </>
            ) : activeSlot ? (
              <>
                <header className="sheet-head">
                  <h2>{slotTitle(activeSlot)}</h2>
                  <button type="button" className="button small-button" onClick={openAdd}>
                    <Icon name="plus" />
                    <span>{'新增'}</span>
                  </button>
                </header>
                <div className="inspector-scroll">
                  <SlotBody slot={activeSlot} picking={false} />
                </div>
              </>
            ) : (
              <div className="slot-body">
                <p className="sheet-sub">{'點選左側課表的任一節次，即可在這裡檢視或編輯事項。'}</p>
                <button type="button" className="button primary wide" onClick={openAdd}>
                  <Icon name="plus" />
                  <span>{'新增事項'}</span>
                </button>
              </div>
            )}
          </aside>
        </div>
        )}
      </div>
    </main>
  );
}
