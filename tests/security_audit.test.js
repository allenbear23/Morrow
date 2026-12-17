const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');

process.env.PORT = '3889';
process.env.NODE_ENV = 'test';

const app = require('../server/index');
const { createSession } = require('../server/security');
const db = require('../server/db');

function request(options, postData = null) {
  return new Promise((resolve, reject) => {
    const req = http.request({
      hostname: '127.0.0.1',
      port: 3889,
      ...options
    }, (res) => {
      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', () => {
        resolve({
          statusCode: res.statusCode,
          headers: res.headers,
          body: data
        });
      });
    });
    req.on('error', reject);
    if (postData) {
      req.write(typeof postData === 'string' ? postData : JSON.stringify(postData));
    }
    req.end();
  });
}

test('Security Audit Test Suite', async (t) => {
  // 等待伺服器啟動就緒
  await new Promise(r => setTimeout(r, 600));

  // 確保測試啟動前無殘留測試帳號
  await db.run('DELETE FROM users WHERE user_id LIKE ?', ['U_TEST_%']);

  // createSession 回傳的是 token 字串 (測試帳號不指派班級座號，避免污染名冊)
  const normalToken = await createSession({
    userId: 'U_TEST_NORMAL_STUDENT_001',
    displayName: '一般學生小明',
    isAdmin: false,
    seatNumber: null
  });

  const adminToken = await createSession({
    userId: 'U_TEST_ADMIN_USER_999',
    displayName: '系統管理員',
    isAdmin: true,
    seatNumber: null
  });

  await t.test('1. 未授權（無 Token）存取敏感管理員端點必須回傳 403 Forbidden', async () => {
    const sensitiveEndpoints = [
      { method: 'GET', path: '/admin' },
      { method: 'GET', path: '/admin/admin.js' },
      { method: 'GET', path: '/api/secondary-bot/status' },
      { method: 'GET', path: '/api/secondary-bot/poll-status' },
      { method: 'POST', path: '/api/secondary-bot/trigger' },
      { method: 'GET', path: '/api/settings' },
      { method: 'POST', path: '/api/settings' },
      { method: 'GET', path: '/api/seat-reminders' },
      { method: 'POST', path: '/api/seat-reminders' },
      { method: 'GET', path: '/api/users' },
      { method: 'POST', path: '/api/schedules' },
      { method: 'POST', path: '/api/send-test' }
    ];

    for (const ep of sensitiveEndpoints) {
      const res = await request({
        method: ep.method,
        path: ep.path,
        headers: { 'Content-Type': 'application/json' }
      }, ep.method === 'POST' ? {} : null);

      assert.strictEqual(
        res.statusCode,
        403,
        `端點 ${ep.method} ${ep.path} 應該回傳 403 Forbidden，實際回傳: ${res.statusCode}`
      );
    }
  });

  await t.test('2. 一般學生（非管理員）Token 存取敏感管理員端點必須回傳 403 Forbidden', async () => {
    const studentHeaders = {
      'Authorization': `Bearer ${normalToken}`,
      'Content-Type': 'application/json'
    };

    const sensitiveEndpoints = [
      { method: 'GET', path: '/admin' },
      { method: 'GET', path: '/admin/admin.js' },
      { method: 'GET', path: '/api/secondary-bot/status' },
      { method: 'GET', path: '/api/secondary-bot/poll-status' },
      { method: 'POST', path: '/api/secondary-bot/trigger' },
      { method: 'GET', path: '/api/settings' },
      { method: 'POST', path: '/api/settings' },
      { method: 'GET', path: '/api/seat-reminders' },
      { method: 'POST', path: '/api/seat-reminders' },
      { method: 'GET', path: '/api/users' },
      { method: 'POST', path: '/api/schedules' },
      { method: 'POST', path: '/api/send-test' }
    ];

    for (const ep of sensitiveEndpoints) {
      const res = await request({
        method: ep.method,
        path: ep.path,
        headers: studentHeaders
      }, ep.method === 'POST' ? {} : null);

      assert.strictEqual(
        res.statusCode,
        403,
        `一般學生嘗試存取 ${ep.method} ${ep.path} 應該被拒絕 403，實際回傳: ${res.statusCode}`
      );
    }
  });

  await t.test('3. 偽造與篡改 Token 必須被拒絕 403', async () => {
    const forgedTokens = [
      'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.invalid.signature',
      'bad_token_123',
      adminToken.slice(0, -6) + 'xxxxxx' // 篡改簽名
    ];

    for (const token of forgedTokens) {
      const res = await request({
        method: 'GET',
        path: '/admin',
        headers: { 'Authorization': `Bearer ${token}` }
      });
      assert.strictEqual(res.statusCode, 403);
    }
  });

  await t.test('4. SQL Injection 惡意輸入測試', async () => {
    const sqlPayloads = [
      "' OR '1'='1",
      "1; DROP TABLE schedules; --",
      "' UNION SELECT * FROM users --"
    ];

    for (const payload of sqlPayloads) {
      const res1 = await request({
        method: 'GET',
        path: `/api/schedules?day_of_week=${encodeURIComponent(payload)}`
      });
      assert.strictEqual(res1.statusCode, 200);
      const json1 = JSON.parse(res1.body);
      assert.strictEqual(json1.success, true);

      const res2 = await request({
        method: 'GET',
        path: `/api/public-config?test=${encodeURIComponent(payload)}`
      });
      assert.strictEqual(res2.statusCode, 200);
    }

    // 驗證 schedules 依然可正常查詢
    const checkTable = await db.get("SELECT COUNT(*) AS cnt FROM schedules");
    assert.ok(checkTable, 'schedules table 應完整無損');
  });

  await t.test('5. 合法管理員 Token 存取敏感端點必須成功 (200 OK)', async () => {
    const adminHeaders = {
      'Authorization': `Bearer ${adminToken}`,
      'Content-Type': 'application/json'
    };

    // 存取 /admin (HTML)
    const resHtml = await request({
      method: 'GET',
      path: '/admin',
      headers: adminHeaders
    });
    // 管理頁來自 web/out (要先執行 npm run build)
    assert.strictEqual(resHtml.statusCode, 200);
    assert.ok(resHtml.body.includes('<h1>管理</h1>'));
    assert.ok(resHtml.body.includes('座號提醒'));

    // 存取 /admin 底下的頁面資料檔 (index.txt 是 Next.js 切換頁面時讀的資料)
    const resData = await request({
      method: 'GET',
      path: '/admin/index.txt',
      headers: adminHeaders
    });
    assert.strictEqual(resData.statusCode, 200);

    // 存取 /api/settings (JSON)
    const resSettings = await request({
      method: 'GET',
      path: '/api/settings',
      headers: adminHeaders
    });
    assert.strictEqual(resSettings.statusCode, 200);
    const jsonSettings = JSON.parse(resSettings.body);
    assert.strictEqual(jsonSettings.success, true);
    assert.ok(jsonSettings.data.credentials_env_managed);

    // 存取 /api/seat-reminders (JSON)
    const resSr = await request({
      method: 'GET',
      path: '/api/seat-reminders',
      headers: adminHeaders
    });
    assert.strictEqual(resSr.statusCode, 200);
    const jsonSr = JSON.parse(resSr.body);
    assert.strictEqual(jsonSr.success, true);
    assert.ok(Array.isArray(jsonSr.data));
  });

  await t.test('6. 透過 URL Query ?admin_token=... 存取 /admin 必須成功並發布 Cookie', async () => {
    const res = await request({
      method: 'GET',
      path: `/admin?admin_token=${encodeURIComponent(adminToken)}`
    });
    assert.strictEqual(res.statusCode, 200);
    const setCookie = res.headers['set-cookie'];
    assert.ok(setCookie, '應該下發 Set-Cookie');
    assert.ok(String(setCookie).includes('ckhs_admin_session='));
  });

  // 測試完畢清理測試 session
  await db.run('DELETE FROM sessions WHERE token IN (?, ?)', [normalToken, adminToken]);
  await db.run('DELETE FROM users WHERE user_id IN (?, ?)', ['U_TEST_NORMAL_STUDENT_001', 'U_TEST_ADMIN_USER_999']);
  
  process.exit(0);
});
