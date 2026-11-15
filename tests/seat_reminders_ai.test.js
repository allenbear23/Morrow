const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs');

// 強制隔離測試資料庫：使用暫存 SQLite，嚴禁連線/刪除線上 Supabase 資料
const tmpDbPath = path.join(os.tmpdir(), `smartreminder_ai_test_${Date.now()}.sqlite`);
process.env.DATABASE_URL = ' ';
process.env.DB_PATH = tmpDbPath;

const {
  SEAT_REMINDER_TOOLS,
  ruleBasedFallbackParse,
  runSeatRemindersAgent
} = require('../server/seatRemindersAi');
const {
  getAllSeatReminders,
  getSeatReminderById,
  deleteSeatReminder
} = require('../server/seatReminders');
const db = require('../server/db');

test.after(() => {
  for (const suffix of ['', '-wal', '-shm']) {
    try { fs.unlinkSync(tmpDbPath + suffix); } catch (e) {}
  }
});

test('Seat Reminders AI & Tools Comprehensive Test Suite', async (t) => {
  // 清理測試資料
  await db.run("DELETE FROM seat_reminders WHERE title LIKE '%值日生%' OR title LIKE '%打掃%'");

  await t.test('1. 工具箱完備性檢驗 (Tools Definition Check)', async () => {
    const requiredTools = [
      'list_seat_reminders',
      'get_seat_reminder_details',
      'preview_seat_reminder',
      'trigger_seat_reminder',
      'get_student_roster',
      'find_student',
      'create_seat_reminder',
      'batch_create_seat_reminders',
      'update_seat_reminder',
      'set_reminder_next_seat',
      'delete_seat_reminder',
      'reset_reminder_state'
    ];

    const definedToolNames = SEAT_REMINDER_TOOLS.map(tool => tool.name);
    for (const name of requiredTools) {
      assert.ok(
        definedToolNames.includes(name),
        `工具箱中必須包含工具: ${name}`
      );
    }
  });

  await t.test('2. 複雜自然語言規則解析 (Rule-based Fallback Parser)', async () => {
    // 案例 A: 雙人輪值、排除座號、特定時間、平日
    const planA = await ruleBasedFallbackParse(
      '請幫我們設定今日值日生，兩人一組輪流，跳過4號和18號請假，週一到週五早上07:40提醒',
      40
    );
    assert.strictEqual(planA.title, '今日值日生');
    assert.strictEqual(planA.count_per_time, 2);
    assert.strictEqual(planA.schedule_time, '07:40');
    assert.strictEqual(planA.schedule_days, '1,2,3,4,5');
    assert.ok(planA.exclude_seats.includes('4'));
    assert.ok(planA.exclude_seats.includes('18'));

    // 案例 B: 放學打掃除、三人、下午 16:00
    const planB = await ruleBasedFallbackParse(
      '放學大掃除，每天下午4點三人輪流從10號開始',
      40
    );
    assert.strictEqual(planB.title, '環境整潔打掃');
    assert.strictEqual(planB.count_per_time, 3);
    assert.strictEqual(planB.schedule_time, '16:00');
    assert.strictEqual(planB.next_seat, 10);
    assert.strictEqual(planB.schedule_days, '0,1,2,3,4,5,6');
  });

  let createdReminderId = null;

  await t.test('3. Agent 調用迴圈完整執行 (runSeatRemindersAgent)', async () => {
    const result = await runSeatRemindersAgent('幫我建立今日值日生，每週一到週五早上07:30兩人一組輪流，排除3號');
    assert.strictEqual(result.success, true);
    assert.ok(result.actionLogs.length > 0);

    const createdLog = result.actionLogs.find(l => l.action === 'create');
    assert.ok(createdLog, '應該有建立操作紀錄');
    createdReminderId = createdLog.id;

    const item = await getSeatReminderById(createdReminderId);
    assert.ok(item, '資料庫中應能查到新建立的提醒');
    assert.strictEqual(item.count_per_time, 2);
    assert.strictEqual(item.schedule_time, '07:30');
  });

  await t.test('4. 指定座號操作 (Set Next Seat)', async () => {
    assert.ok(createdReminderId, '必須已有提醒項目');

    const updateResult = await runSeatRemindersAgent(`將今日值日生改由 15 號開始`);
    assert.strictEqual(updateResult.success, true);

    const updatedItem = await getSeatReminderById(createdReminderId);
    assert.strictEqual(updatedItem.next_seat, 15);
  });

  await t.test('5. 刪除排程 (Delete Seat Reminder)', async () => {
    if (createdReminderId) {
      const delResult = await runSeatRemindersAgent(`刪除今日值日生`);
      assert.strictEqual(delResult.success, true);

      const deletedItem = await getSeatReminderById(createdReminderId);
      assert.strictEqual(deletedItem, null, '排程項目應已被刪除');
    }
  });

  // 測試完畢清理暫存腳本
  process.exit(0);
});
