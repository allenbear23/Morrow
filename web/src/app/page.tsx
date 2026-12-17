'use client';

import Link from 'next/link';
import { useState } from 'react';
import { Attention } from '../components/Attention';
import { Icon } from '../components/Icon';
import { Chip } from '../components/Mark';
import { StatusLine } from '../components/Overlays';
import { PageHead } from '../components/PageHead';
import { ListSkeleton } from '../components/Skeleton';
import {
  clampWeek,
  displayDateTitle,
  fullKey,
  getTaipeiNowParts,
  holidayName,
  isSchoolDay,
  nextBusinessDay,
  schoolDayOfKey,
  weekOf,
} from '../lib/dates';
import { categoryOf, cleanText, sortByImportance } from '../lib/items';
import {
  ALL_PERIODS,
  OTHER_PERIOD,
  PERIOD_NAME,
  PERIOD_RANGE,
  PERIOD_TIME,
  examOn,
  nextExamCountdown,
  subjectFor,
  type Day,
} from '../lib/school';
import { useApp, type Duty } from '../lib/store';
import { useNow } from '../lib/useNow';

function isPeriodActiveNow(range: string, timeHHMM: string): boolean {
  if (!range || !range.includes('~')) return false;
  const [start, end] = range.split('~');
  if (!start || !end) return false;
  return timeHHMM >= start && timeHHMM <= end;
}

function dutySummary(d: Duty): string {
  if (d.summaryText) return d.summaryText;
  if (d.assignedList.length > 0) {
    return d.assignedList
      .map((a) => a.label || (a.displayName ? `${a.seatNumber} 號 ${a.displayName}` : `${a.seatNumber} 號`))
      .join('、');
  }
  return '尚未排定';
}

export default function HomePage() {
  const app = useApp();
  const now = useNow();
  const [previewNextDay, setPreviewNextDay] = useState(false);

  const taipei = now ? getTaipeiNowParts(now) : null;
  const todayKey = taipei?.dateKey ?? null;
  const todayIsSchool = todayKey ? isSchoolDay(todayKey) : false;
  const nextSchoolKey = todayKey ? nextBusinessDay(todayKey) : null;

  const targetKey = todayKey ? (todayIsSchool && !previewNextDay ? todayKey : nextSchoolKey) : null;
  const targetWeek = targetKey ? clampWeek(weekOf(targetKey)) : null;
  const targetDay: Day | null = targetKey ? schoolDayOfKey(targetKey) : null;
  const showingToday = Boolean(todayKey && targetKey === todayKey);

  const todayHoliday = todayKey ? holidayName(todayKey) : null;
  const currentExam = todayKey ? examOn(todayKey) : null;
  const countdown = todayKey && !currentExam ? nextExamCountdown(todayKey) : null;
  const targetExam = targetKey ? examOn(targetKey) : null;

  const waiting = !now || !todayKey || (app.itemsState === 'loading' && Object.keys(app.items).length === 0);
  const headSub = todayKey ? `${displayDateTitle(todayKey)}・第 ${clampWeek(weekOf(todayKey))} 週` : ' ';

  return (
    <main>
      <PageHead
        title="今天"
        sub={headSub}
        actions={
          <>
            <Link href="/mo/" className="pill-link glass" aria-label="開啟 Mo 助理">
              <Icon name="chat" />
              <span>{'問 Mo'}</span>
            </Link>
            <button
              type="button"
              className="icon-button glass"
              aria-label="新增事項"
              onClick={() => targetWeek && app.openSheet({ kind: 'pick', week: targetWeek })}
            >
              <Icon name="plus" />
            </button>
          </>
        }
      />

      <div className="page-body">
        <StatusLine />

        {waiting || !targetKey || !targetWeek || !targetDay || !taipei ? (
          <div className="today-grid">
            <ListSkeleton rows={6} />
            <div className="today-side">
              <ListSkeleton rows={2} />
              <ListSkeleton rows={3} />
            </div>
          </div>
        ) : (
          <div className="today-grid">
            <section className="section" aria-labelledby="timeline-title">
              <div className="section-head">
                <h2 id="timeline-title" className="section-title">
                  {showingToday ? '今日課表時間軸' : '下個上課日課表'}
                  <span className="section-note">{`${displayDateTitle(targetKey)}・第 ${targetWeek} 週`}</span>
                </h2>
                {todayIsSchool && (
                  <div className="segmented" role="tablist" aria-label="切換日期">
                    <button
                      type="button"
                      role="tab"
                      aria-selected={!previewNextDay}
                      onClick={() => setPreviewNextDay(false)}
                    >
                      {'今天'}
                    </button>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={previewNextDay}
                      onClick={() => setPreviewNextDay(true)}
                    >
                      {'明天'}
                    </button>
                  </div>
                )}
              </div>

              {!todayIsSchool && (
                <p className="status-line">
                  <Icon name="info" />
                  <span>
                    {todayHoliday
                      ? `${todayHoliday}放假中，以下顯示下個上課日課表。`
                      : '週末休假中，以下顯示下個上課日課表。'}
                  </span>
                </p>
              )}

              {targetExam && (
                <p className="status-line">
                  <Icon name="warning" />
                  <span>{`這天為「${targetExam.name}」期間，考試時間依學校公告為準。`}</span>
                </p>
              )}

              <ol className="timeline glass" aria-label={`${displayDateTitle(targetKey)}各節課表`}>
                {ALL_PERIODS.map((period) => {
                  const isOther = period === OTHER_PERIOD;
                  const subject = subjectFor(targetWeek, targetDay, period);
                  const range = PERIOD_RANGE[period];
                  const activeNow = showingToday && isPeriodActiveNow(range, taipei.timeHHMM);
                  const list = sortByImportance(app.items[fullKey(targetWeek, period, targetDay)] ?? []);

                  return (
                    <li key={period}>
                      <button
                        type="button"
                        className={`timeline-btn${activeNow ? ' is-now' : ''}`}
                        onClick={() =>
                          app.openSheet({ kind: 'slot', slot: { week: targetWeek, day: targetDay, period } })
                        }
                      >
                        <span className="timeline-time">
                          <span className="timeline-period">{isOther ? '其他' : `第 ${period} 節`}</span>
                          {!isOther && <span className="timeline-clock">{PERIOD_TIME[period]}</span>}
                        </span>
                        <span className="timeline-main">
                          <span className="timeline-subject">
                            <span>{isOther ? PERIOD_NAME[period] : subject.full}</span>
                            {activeNow && <span className="badge">{'上課中'}</span>}
                            {subject.isAlternating && <span className="badge tone-muted">{'單雙週輪替'}</span>}
                          </span>
                          {list.length > 0 && (
                            <span className="timeline-items">
                              {list.map((it, idx) => (
                                <span key={idx} className={`timeline-item${it.done ? ' is-done' : ''}`}>
                                  <Chip category={categoryOf(it)} />
                                  <span>{cleanText(it.text)}</span>
                                </span>
                              ))}
                            </span>
                          )}
                        </span>
                        <Icon name="chevronRight" />
                      </button>
                    </li>
                  );
                })}
              </ol>
            </section>

            <div className="today-side">
              {(currentExam || countdown) && (
                <section className="section" aria-label="段考倒數">
                  <div className={`highlight-card glass${currentExam ? ' is-exam' : ''}`}>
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
                  </div>
                </section>
              )}

              <section className="section" aria-label="今日值日">
                <div className="highlight-card is-duty glass">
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
                </div>
              </section>

              <Attention
                now={now}
                items={app.items}
                onOpen={(w, d, p) => app.openSheet({ kind: 'slot', slot: { week: w, day: d, period: p } })}
              />
            </div>
          </div>
        )}
      </div>
    </main>
  );
}
