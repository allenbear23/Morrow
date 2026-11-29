const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const tmpDbPath = path.join(os.tmpdir(), `smartreminder_rot_test_${Date.now()}.sqlite`);
process.env.DATABASE_URL = ' ';
process.env.DB_PATH = tmpDbPath;
process.env.SECONDARY_BOT_TOKEN = ' ';

const db = require('../server/db');
const { normalizeMemberName, matchGroupMember, resolveSecondaryBotTarget } = require('../server/secondaryBot');
const { createSeatReminder, updateSeatReminder, getSeatReminderById, executeSeatReminder, setSeatReminderNextSeat, getScheduledDutiesForDate } = require('../server/seatReminders');
const seatRemindersSource = fs.readFileSync(path.join(__dirname, '../server/seatReminders.js'), 'utf8');
const adminJsSource = fs.readFileSync(path.join(__dirname, '../server/admin_views/admin.js'), 'utf8');
const adminHtmlSource = fs.readFileSync(path.join(__dirname, '../server/admin_views/admin.html'), 'utf8');
const schedulerSource = fs.readFileSync(path.join(__dirname, '../server/scheduler.js'), 'utf8');
const indexSource = fs.readFileSync(path.join(__dirname, '../server/index.js'), 'utf8');

test.after(() => {
  for (const suffix of ['', '-wal', '-shm']) {
    try { fs.unlinkSync(tmpDbPath + suffix); } catch (e) {}
  }
});

test('normalizeMemberName 與 matchGroupMember 正確處理座號後綴、空字串與特殊符號', () => {
  assert.equal(normalizeMemberName('李致霆7'), '李致霆');
  assert.equal(normalizeMemberName('李致霆210 7'), '李致霆');
  assert.equal(normalizeMemberName('7號 林棋倫'), '林棋倫');
  assert.equal(normalizeMemberName('12345'), '');

  const contacts = [
    { mid: 'U00000000000000000000000000000001', displayName: '林棋倫' },
    { mid: 'U00000000000000000000000000000007', displayName: '李致霆210 7' },
    { mid: 'U00000000000000000000000000000010', displayName: '' }
  ];

  const m7 = matchGroupMember(contacts, '李致霆7', 'U_WRONG_OA_ID');
  assert.ok(m7);
  assert.equal(m7.mid, 'u00000000000000000000000000000007');

  // 純數字 / 空字串不可誤配第一位群組成員
  assert.equal(matchGroupMember(contacts, '7', ''), null);
  assert.equal(matchGroupMember(contacts, '', ''), null);
});

test('admin.html 與 admin.js 目標群組跟隨主推播群組設定，且編輯輪值不重置 srNextSeat', () => {
  assert.match(adminHtmlSource, /secBotFollowGroupDisplay/);
  assert.doesNotMatch(adminHtmlSource, /selectSecondaryBotTarget|inputSecondaryBotTarget/);
  assert.match(adminJsSource, /window\.onGroupSelectChange\s*=\s*function/);
  assert.match(adminJsSource, /secondary_bot_target:\s*""/);
  assert.match(adminJsSource, /item\.next_seat\s*\?\?\s*parsedCurState\.next_seat/);
  assert.match(adminHtmlSource, /admin\.js\?v=20261111_admin_9/);
});

test('resolveSecondaryBotTarget 一律優先跟隨 line_group_id 而非殘留 secondary_bot_target', async () => {
  await db.run("INSERT OR REPLACE INTO settings (key, value) VALUES ('line_group_id', 'C1e1bd43bea89a2157a868c8e2c94e592')");
  await db.run("INSERT OR REPLACE INTO settings (key, value) VALUES ('secondary_bot_target', 'OLD_GROUP_NAME')");
  const target = await resolveSecondaryBotTarget();
  assert.equal(target, 'C1e1bd43bea89a2157a868c8e2c94e592');
});

test('seatReminders 與 scheduler 包含順延排除座號、失敗不推進狀態與台北時區檢查', () => {
  assert.match(seatRemindersSource, /function findNextSeatIndexAfter/);
  assert.match(seatRemindersSource, /function findSeatIndexAtOrAfter/);
  assert.match(seatRemindersSource, /async function buildSeatUserMap/);
  assert.match(seatRemindersSource, /dryRun:\s*!!options\.dryRun/);

  // 驗證先 sendViaSecondaryBot，之後才 UPDATE seat_reminders current_state
  const sendPos = seatRemindersSource.indexOf('linePushResult = await sendViaSecondaryBot(');
  const updatePos = seatRemindersSource.lastIndexOf('UPDATE seat_reminders SET current_state = ?');
  assert.ok(sendPos !== -1 && updatePos !== -1 && sendPos < updatePos, '必須在 sendViaSecondaryBot 成功後才更新 current_state');

  // 驗證 index.js 預設 Asia/Taipei 且 scheduler 使用 Intl.DateTimeFormat 計算星期
  assert.match(indexSource, /process\.env\.TZ\s*=\s*'Asia\/Taipei'/);
  assert.match(schedulerSource, /new Intl\.DateTimeFormat\('en-US',\s*\{\s*timeZone:\s*tz,\s*weekday:\s*'short'\s*\}\)/);

  // 模擬 UTC 主機在台北週一 07:30 (2026-11-08T23:30:00Z = UTC 週日) 仍算出 refDay = 1 (週一)
  const monTaipei = new Date('2026-11-08T23:30:00.000Z');
  const todayKey = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Taipei' }).format(monTaipei);
  const weekdayStr = new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Taipei', weekday: 'short' }).format(monTaipei);
  const weekdayMap = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
  assert.equal(todayKey, '2026-11-09');
  assert.equal(weekdayMap[weekdayStr], 1);
});

test('last_seat 被排除後應順延至下一位而非跳回 1 號，且推播失敗時不推進狀態', async () => {
  const created = await createSeatReminder({
    title: '輪替排除測試',
    mode: 'order',
    count_per_time: 1,
    seat_min: 1,
    seat_max: 10,
    exclude_seats: '',
    next_seat: 5
  });

  // 先執行一次不實際推播，將 last_seat 推進到 5
  const firstRun = await executeSeatReminder(created.id, { sendLine: false, dryRun: false });
  assert.deepEqual(firstRun.pickedSeats, [5]);

  // 將 5 號加入排除名單後，下一次預計應為 6 號而非跳回 1 號
  const updated = await updateSeatReminder(created.id, { exclude_seats: '5' });
  assert.equal(updated.next_seat, 6);

  // 若副帳號未登入導致 sendLine 失敗，current_state 不可推進到 6
  await assert.rejects(
    () => executeSeatReminder(created.id, { sendLine: true, dryRun: false }),
    /副帳號尚未登入|找不到|群組/
  );
  const afterFail = await getSeatReminderById(created.id);
  assert.equal(afterFail.next_seat, 6);
});

test('首頁今日輪值、設定頁 next_seat 與編輯後行為完全一致', async () => {
  // 建立一筆週一到週日皆啟用（確保任何測試日都有輪值）、每次 2 人、1~35 號、從 19 號開始
  const r = await createSeatReminder({
    title: '一致輪值測試',
    mode: 'order',
    count_per_time: 2,
    seat_min: 1,
    seat_max: 35,
    exclude_seats: '',
    next_seat: 19,
    schedule_days: '0,1,2,3,4,5,6',
    is_active: 1
  });

  // 1. 推播前：設定頁與首頁皆應顯示 19, 20
  assert.equal(r.next_seat, 19);
  assert.deepEqual(r.preview_next_seats, [19, 20]);
  assert.equal(r.today_assigned, null);
  let todayDuties = await getScheduledDutiesForDate(new Date());
  let itemDuty = todayDuties.find(d => d.id === r.id);
  assert.deepEqual(itemDuty.pickedSeats, [19, 20]);

  // 2. 今日實際推播一次：今日應停留在 19, 20，下次預計為 21, 22
  const execRes = await executeSeatReminder(r.id, { sendLine: false, dryRun: false });
  assert.deepEqual(execRes.pickedSeats, [19, 20]);
  const afterPush = await getSeatReminderById(r.id);
  assert.deepEqual(afterPush.today_assigned, [19, 20]);
  assert.equal(afterPush.next_seat, 21);
  assert.deepEqual(afterPush.preview_next_seats, [21, 22]);
  todayDuties = await getScheduledDutiesForDate(new Date());
  itemDuty = todayDuties.find(d => d.id === r.id);
  assert.deepEqual(itemDuty.pickedSeats, [19, 20]);

  // 3. 在設定頁僅編輯標題（未更動 next_seat=21）：不應破壞今日已推播的 19, 20
  await updateSeatReminder(r.id, { title: '一致輪值測試-微調', next_seat: 21 });
  const afterEditSameNext = await getSeatReminderById(r.id);
  assert.deepEqual(afterEditSameNext.today_assigned, [19, 20]);
  assert.equal(afterEditSameNext.next_seat, 21);
  todayDuties = await getScheduledDutiesForDate(new Date());
  assert.deepEqual(todayDuties.find(d => d.id === r.id).pickedSeats, [19, 20]);

  // 4. 明確更改起始座號為 5：設定頁與首頁立即同步為 5, 6
  await updateSeatReminder(r.id, { next_seat: 5 });
  const afterOverride = await getSeatReminderById(r.id);
  assert.equal(afterOverride.next_seat, 5);
  assert.deepEqual(afterOverride.preview_next_seats, [5, 6]);
  assert.equal(afterOverride.today_assigned, null);
  todayDuties = await getScheduledDutiesForDate(new Date());
  assert.deepEqual(todayDuties.find(d => d.id === r.id).pickedSeats, [5, 6]);

  // 5. 指定超出範圍座號（例如 49 號 > 35）應拋出明確錯誤而非默默錯亂
  await assert.rejects(
    () => updateSeatReminder(r.id, { next_seat: 49 }),
    /不在有效範圍/
  );
  await assert.rejects(
    () => setSeatReminderNextSeat(r.id, 49),
    /不在有效座號清單/
  );
});

test('fixed_groups mode rotates 5 groups by +1 weekday per week (Mon->Tue->Wed->Thu->Fri->Mon)', async () => {
  const {
    createSeatReminder,
    getFixedGroupSeatsForDate,
    getScheduledDutiesForDate,
    resetSeatReminderState
  } = require('../server/seatReminders');

  const r = await createSeatReminder({
    title: '外掃',
    content: '請記得進行外掃工作',
    mode: 'fixed_groups',
    count_per_time: 2,
    seat_min: 1,
    seat_max: 35,
    schedule_time: '14:45',
    schedule_days: '1,2,3,4,5',
    fixed_groups: [[3, 10], [2, 11], [31, 28], [17, 34], [20, 27]],
    anchor_week_start: '2026-11-09'
  });

  const state = r.current_state;
  // 上週 (w10: 2026-11-02 ~ 11-06)
  assert.deepEqual(getFixedGroupSeatsForDate(state, '2026-11-02'), [2, 11]);
  assert.deepEqual(getFixedGroupSeatsForDate(state, '2026-11-03'), [31, 28]);
  assert.deepEqual(getFixedGroupSeatsForDate(state, '2026-11-04'), [17, 34]);
  assert.deepEqual(getFixedGroupSeatsForDate(state, '2026-11-05'), [20, 27]);
  assert.deepEqual(getFixedGroupSeatsForDate(state, '2026-11-06'), [3, 10]);

  // 本週 (w11: 2026-11-09 ~ 11-13)
  assert.deepEqual(getFixedGroupSeatsForDate(state, '2026-11-09'), [3, 10]);
  assert.deepEqual(getFixedGroupSeatsForDate(state, '2026-11-10'), [2, 11]);
  assert.deepEqual(getFixedGroupSeatsForDate(state, '2026-11-11'), [31, 28]);
  assert.deepEqual(getFixedGroupSeatsForDate(state, '2026-11-12'), [17, 34]);
  assert.deepEqual(getFixedGroupSeatsForDate(state, '2026-11-13'), [20, 27]);

  // 下週 (w12: 2026-11-16 ~ 11-20)：3、10 從週一順延至週二
  assert.deepEqual(getFixedGroupSeatsForDate(state, '2026-11-16'), [20, 27]);
  assert.deepEqual(getFixedGroupSeatsForDate(state, '2026-11-17'), [3, 10]);
  assert.deepEqual(getFixedGroupSeatsForDate(state, '2026-11-18'), [2, 11]);
  assert.deepEqual(getFixedGroupSeatsForDate(state, '2026-11-19'), [31, 28]);
  assert.deepEqual(getFixedGroupSeatsForDate(state, '2026-11-20'), [17, 34]);

  // 週末應為空陣列
  assert.deepEqual(getFixedGroupSeatsForDate(state, '2026-11-14'), []);
  assert.deepEqual(getFixedGroupSeatsForDate(state, '2026-11-15'), []);

  // getScheduledDutiesForDate 對應任意日期皆應回傳正確組別
  const dutiesNextTue = await getScheduledDutiesForDate(new Date('2026-11-17T04:00:00Z'));
  assert.deepEqual(dutiesNextTue.find(d => d.id === r.id).pickedSeats, [3, 10]);

  // resetSeatReminderState 應保留 fixed_groups 與 anchor_week_start
  const reset = await resetSeatReminderState(r.id);
  assert.deepEqual(reset.current_state.fixed_groups, [[3, 10], [2, 11], [31, 28], [17, 34], [20, 27]]);
  assert.equal(reset.current_state.anchor_week_start, '2026-11-09');
});

test('sendTomorrowReminder skips weekends and holidays even when secondary_bot_enabled is 1, and Friday targets next Monday', async () => {
  const { setSetting } = require('../server/config');
  const secondaryBot = require('../server/secondaryBot');
  const scheduler = require('../server/scheduler');

  await setSetting('secondary_bot_enabled', '1');
  let triggerCalled = 0;
  const origTrigger = secondaryBot.triggerScheduleViaSecondaryBot;
  secondaryBot.triggerScheduleViaSecondaryBot = async () => {
    triggerCalled++;
    return { success: true };
  };

  try {
    // 週六 (2026-11-14 15:00 CST = 07:00 UTC) 與週日 (2026-11-15 15:00 CST = 07:00 UTC)
    const satRes = await scheduler.sendTomorrowReminder(new Date('2026-11-14T07:00:00Z'));
    assert.equal(satRes.skipped, true);
    assert.equal(satRes.reason, 'weekend');

    const sunRes = await scheduler.sendTomorrowReminder(new Date('2026-11-15T07:00:00Z'));
    assert.equal(sunRes.skipped, true);
    assert.equal(sunRes.reason, 'weekend');

    // 國定假日 (2026-10-09 國慶補假 週五 15:00 CST = 07:00 UTC)
    const holidayRes = await scheduler.sendTomorrowReminder(new Date('2026-10-09T07:00:00Z'));
    assert.equal(holidayRes.skipped, true);
    assert.equal(holidayRes.reason, 'holiday');

    assert.equal(triggerCalled, 0);

    // 週五 (2026-11-13 15:00 CST = 07:00 UTC) 應指向下週一 2026-11-16
    const friPayload = await scheduler.getTomorrowReminderPayload(new Date('2026-11-13T07:00:00Z'));
    assert.equal(friPayload.skipped, false);
    assert.equal(friPayload.targetDateStr, '2026-11-16');

    // cron 表達式應限定 1-5（週一至週五）
    const src = fs.readFileSync(path.join(__dirname, '../server/scheduler.js'), 'utf8');
    assert.match(src, /const cronExpression = `\$\{minute\} \$\{hour\} \* \* 1-5`;/);
  } finally {
    secondaryBot.triggerScheduleViaSecondaryBot = origTrigger;
  }
});

test('DbSettingsStorage and persistSecondaryBotCredentials persist refreshToken and expire', async () => {
  const { getSetting } = require('../server/config');
  const {
    DbSettingsStorage,
    persistSecondaryBotCredentials,
    refreshSecondaryBotTokenIfNeeded
  } = require('../server/secondaryBot');

  const storage = new DbSettingsStorage('secondary_bot_storage');
  await storage.clear();
  await storage.set('refreshToken', 'rt-initial-123');
  await storage.set('expire', Math.floor(Date.now() / 1000) + 60); // 1 分鐘內到期，應觸發續期
  await storage.set('qrCert', 'cert-abc');

  assert.equal(await storage.get('refreshToken'), 'rt-initial-123');
  assert.equal(await storage.get('qrCert'), 'cert-abc');

  let refreshCalled = 0;
  const fakeClient = {
    base: {
      authToken: 'at-initial-123',
      storage,
      auth: {
        async tryRefreshToken() {
          refreshCalled++;
          fakeClient.base.authToken = 'at-refreshed-456';
          await storage.set('refreshToken', 'rt-refreshed-456');
          await storage.set('expire', Math.floor(Date.now() / 1000) + 86400);
        }
      }
    }
  };

  await persistSecondaryBotCredentials(fakeClient);
  const savedBefore = JSON.parse(await getSetting('secondary_bot_token'));
  assert.equal(savedBefore.accessToken, 'at-initial-123');
  assert.equal(savedBefore.refreshToken, 'rt-initial-123');

  const didRefresh = await refreshSecondaryBotTokenIfNeeded(fakeClient);
  assert.equal(didRefresh, true);
  assert.equal(refreshCalled, 1);

  const savedAfter = JSON.parse(await getSetting('secondary_bot_token'));
  assert.equal(savedAfter.accessToken, 'at-refreshed-456');
  assert.equal(savedAfter.refreshToken, 'rt-refreshed-456');
});

test('admin.js QR login uses GET /api/secondary-bot/login-qr and matches admin.html element IDs & waiting_scan status', () => {
  const adminHtml = fs.readFileSync(path.join(__dirname, '../server/admin_views/admin.html'), 'utf8');
  const adminJs = fs.readFileSync(path.join(__dirname, '../server/admin_views/admin.js'), 'utf8');

  assert.match(adminHtml, /id="secBotQrImg"/);
  assert.match(adminHtml, /id="secBotDirectLink"/);
  assert.match(adminHtml, /id="secBotLoggedInUser"/);
  assert.match(adminHtml, /id="secBotQrError"/);

  assert.match(adminJs, /fetch\(`\/api\/secondary-bot\/login-qr\$\{qs\}`[\s\S]*method:\s*'GET'/);
  assert.match(adminJs, /getElementById\("secBotQrImg"\)/);
  assert.match(adminJs, /getElementById\("secBotDirectLink"\)/);
  assert.match(adminJs, /getElementById\("secBotLoggedInUser"\)/);
  assert.match(adminJs, /data\.status === 'waiting_scan'/);
  assert.doesNotMatch(adminJs, /getElementById\("secBotQrImage"\)/);
  assert.doesNotMatch(adminJs, /getElementById\("secBotSuccessUser"\)/);
});

test('mightBeScheduleRelated matches duties/next-period/subject keywords and index.js passes dutiesContext', () => {
  const { mightBeScheduleRelated } = require('../server/aiParser');

  const shouldMatch = [
    '今天誰值日生？',
    '明天外掃是誰',
    '下禮拜輪值幾號',
    '下一節是什麼課',
    '下節要上什麼',
    '今天有基本設計嗎',
    '綜合活動要帶什麼',
    '資料科學有作業嗎',
    '值日生',
    '外掃'
  ];
  for (const q of shouldMatch) {
    assert.equal(mightBeScheduleRelated(q), true, `Expected mightBeScheduleRelated(${JSON.stringify(q)}) to be true`);
  }

  assert.equal(mightBeScheduleRelated('哈哈笑死'), false);
  assert.equal(mightBeScheduleRelated('今天中午吃什麼'), false);

  const indexSrc = fs.readFileSync(path.join(__dirname, '../server/index.js'), 'utf8');
  assert.match(indexSrc, /buildDutiesContextForAi/);
  assert.match(indexSrc, /parseTasksWithGemini\(cleanText,\s*null,\s*\[\],\s*\{\s*allTodos,\s*dutiesContext\s*\}\)/);
});

