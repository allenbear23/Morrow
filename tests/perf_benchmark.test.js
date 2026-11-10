const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');

process.env.PORT = '3892';
process.env.NODE_ENV = 'test';

const app = require('../server/index');
const db = require('../server/db');

function request(path) {
  return new Promise((resolve, reject) => {
    const start = process.hrtime.bigint();
    const req = http.request({
      hostname: '127.0.0.1',
      port: 3892,
      method: 'GET',
      path
    }, (res) => {
      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', () => {
        const end = process.hrtime.bigint();
        const durationMs = Number(end - start) / 1e6;
        resolve({
          statusCode: res.statusCode,
          durationMs,
          bodyLength: data.length
        });
      });
    });
    req.on('error', reject);
    req.end();
  });
}

test('Performance Benchmark Test Suite', async (t) => {
  // 等待伺服器啟動與資料庫 SSL 連線預熱
  await new Promise(r => setTimeout(r, 800));
  try {
    await db.get('SELECT 1');
  } catch (e) {}

  await t.test('1. 資料庫索引查詢驗證 (Indexed Query Test)', async () => {
    const start = Date.now();
    const row = await db.get('SELECT * FROM schedules WHERE day_of_week = ? LIMIT 1', [1]);
    const elapsed = Date.now() - start;
    console.log(`[DB Benchmark] 索引查詢耗時: ${elapsed}ms`);
    assert.ok(elapsed < 2000, `單次資料庫查詢應正常完成，耗時: ${elapsed}ms`);
  });

  await t.test('2. 公開設定快取響應延遲測試 (/api/public-config)', async () => {
    // 預熱快取
    await request('/api/public-config');

    const rounds = 20;
    let totalMs = 0;
    for (let i = 0; i < rounds; i++) {
      const res = await request('/api/public-config');
      assert.strictEqual(res.statusCode, 200);
      totalMs += res.durationMs;
    }
    const avgMs = totalMs / rounds;
    console.log(`[API Benchmark] /api/public-config 記憶體快取命中平均延遲: ${avgMs.toFixed(3)}ms`);
    assert.ok(avgMs < 10.0, `快取命中時平均延遲應小於 10ms，實際: ${avgMs.toFixed(2)}ms`);
  });

  await t.test('3. 行程課表快取並發吞吐測試 (/api/schedules)', async () => {
    // 預熱快取
    await request('/api/schedules');

    const concurrentRequests = 50;
    const start = Date.now();
    const promises = Array.from({ length: concurrentRequests }, () => request('/api/schedules'));
    const results = await Promise.all(promises);
    const elapsed = Date.now() - start;

    for (const r of results) {
      assert.strictEqual(r.statusCode, 200);
    }
    const rps = (concurrentRequests / (Math.max(1, elapsed) / 1000)).toFixed(1);
    console.log(`[API Benchmark] /api/schedules 50 筆並發總耗時: ${elapsed}ms, 預估吞吐量: ${rps} req/sec`);
    assert.ok(elapsed < 250, `50 筆並發在記憶體快取支援下應於 250ms 內完成，實際: ${elapsed}ms`);
  });

  await t.test('4. 靜態首頁 HTML 載入測試 (/)', async () => {
    const res = await request('/');
    assert.strictEqual(res.statusCode, 200);
    console.log(`[Static Benchmark] 首頁 HTML 載入耗時: ${res.durationMs.toFixed(2)}ms, 大小: ${(res.bodyLength / 1024).toFixed(1)} KB`);
    assert.ok(res.durationMs < 100.0, `首頁 HTML 載入應在 100ms 內完成，實際: ${res.durationMs}ms`);
  });

  process.exit(0);
});
