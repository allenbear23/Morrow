const express = require('express');
const cors = require('cors');
const path = require('path');
const db = require('./db');
const { getSettings } = require('./config');
const { initScheduler, getTomorrowScheduleData, sendTomorrowReminder, getAllTodos } = require('./scheduler');
const { sendLinePushMessage, verifyLineIdToken } = require('./line');

const app = express();
const PORT = process.env.PORT || 3001;

app.use(cors());
app.use(express.json({ limit: '10mb' }));

// 靜態檔案託管 (優先託管 public 目錄)
const publicDir = path.resolve(__dirname, '../public');
const clientDist = path.resolve(__dirname, '../client/dist');
app.use(express.static(publicDir));
app.use(express.static(clientDist));

// --- API 路由 ---

// 1. 取得所有行程 (可選參數 ?day_of_week=X)
app.get('/api/schedules', (req, res) => {
  try {
    const { day_of_week } = req.query;
    let query = 'SELECT * FROM schedules';
    const params = [];

    if (day_of_week) {
      query += ' WHERE day_of_week = ?';
      params.push(day_of_week);
    }
    query += ' ORDER BY day_of_week ASC, start_time ASC';

    const schedules = db.prepare(query).all(...params);
    res.json({ success: true, data: schedules });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// 2. 新增行程
app.post('/api/schedules', (req, res) => {
  try {
    const {
      title,
      category = 'course',
      day_of_week,
      start_time,
      end_time,
      location,
      instructor,
      color,
      note,
      is_recurring = 1,
      specific_date = null
    } = req.body;

    if (!title || !start_time || !end_time) {
      return res.status(400).json({ success: false, error: '名稱與起訖時間為必填欄位' });
    }

    const stmt = db.prepare(`
      INSERT INTO schedules (
        title, category, day_of_week, start_time, end_time, location, instructor, color, note, is_recurring, specific_date
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const result = stmt.run(
      title,
      category || 'course',
      day_of_week || null,
      start_time,
      end_time,
      location || '',
      instructor || '',
      color || '#4F46E5',
      note || '',
      is_recurring ? 1 : 0,
      specific_date || null
    );

    res.json({ success: true, id: result.lastInsertRowid });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// 3. 更新行程
app.put('/api/schedules/:id', (req, res) => {
  try {
    const { id } = req.params;
    const {
      title,
      category = 'course',
      day_of_week,
      start_time,
      end_time,
      location,
      instructor,
      color,
      note,
      is_recurring,
      specific_date
    } = req.body;

    const stmt = db.prepare(`
      UPDATE schedules SET
        title = ?,
        category = ?,
        day_of_week = ?,
        start_time = ?,
        end_time = ?,
        location = ?,
        instructor = ?,
        color = ?,
        note = ?,
        is_recurring = ?,
        specific_date = ?
      WHERE id = ?
    `);

    stmt.run(
      title,
      category || 'course',
      day_of_week || null,
      start_time,
      end_time,
      location || '',
      instructor || '',
      color || '#4F46E5',
      note || '',
      is_recurring ? 1 : 0,
      specific_date || null,
      id
    );

    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// 4. 刪除行程
app.delete('/api/schedules/:id', (req, res) => {
  try {
    const { id } = req.params;
    db.prepare('DELETE FROM schedules WHERE id = ?').run(id);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// 5. 取得系統設定
app.get('/api/settings', (req, res) => {
  try {
    res.json({ success: true, data: getSettings() });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// 6. 更新系統設定
app.post('/api/settings', (req, res) => {
  try {
    const updates = req.body; // { key: value, ... }
    const stmt = db.prepare(`
      INSERT INTO settings (key, value) VALUES (?, ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value
    `);

    const updateTx = db.transaction((data) => {
      for (const [key, value] of Object.entries(data)) {
        stmt.run(key, String(value));
      }
    });

    updateTx(updates);

    // 重新載入排程設定
    initScheduler();

    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// 6.5 LINE ID Token 驗證登入 (伺服器端驗證 real LINE login)
app.post('/api/auth/line', async (req, res) => {
  try {
    const { idToken } = req.body || {};
    const settings = getSettings();
    const liffId = (settings.line_liff_id || '').trim();
    if (!liffId) {
      return res.status(400).json({ success: false, error: '未設定 LINE LIFF ID' });
    }
    const clientId = liffId.split('-')[0];
    if (!clientId) {
      return res.status(400).json({ success: false, error: 'LIFF ID 格式錯誤' });
    }
    const profile = await verifyLineIdToken(idToken, clientId);
    res.json({ success: true, data: profile });
  } catch (err) {
    res.status(400).json({ success: false, error: err.message });
  }
});

// 7. 課表待辦事項持久化 (GET & POST)
app.get('/api/todos', (req, res) => {
  try {
    const data = getAllTodos();
    res.json({ success: true, data });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.post('/api/todos', (req, res) => {
  try {
    const payload = req.body;
    db.prepare(`
      INSERT INTO todos (key, data, updated_at) VALUES ('all', ?, CURRENT_TIMESTAMP)
      ON CONFLICT(key) DO UPDATE SET data = excluded.data, updated_at = CURRENT_TIMESTAMP
    `).run(JSON.stringify(payload));
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// 8. 預覽明日課表推播內容
app.get('/api/preview-tomorrow', (req, res) => {
  try {
    const data = getTomorrowScheduleData();
    res.json({
      success: true,
      targetDate: data.targetDateStr,
      dayName: data.dayName,
      weekNum: data.weekNum,
      previewText: data.textMessage.text,
      flexMessage: data.flexMessage,
      classes: data.classes,
      importantTasks: data.importantTasks
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// 9. 手動發送測試訊息到 LINE
app.post('/api/send-test', async (req, res) => {
  try {
    const result = await sendTomorrowReminder();
    res.json({ success: true, message: '明日課表已成功推播至 LINE！', result });
  } catch (err) {
    res.status(400).json({ success: false, error: err.message });
  }
});

// 10. LINE Webhook (接收並記錄 Group ID，方便使用者查找群組 ID)
app.post('/api/webhook', (req, res) => {
  try {
    const events = req.body.events || [];
    events.forEach(evt => {
      const source = evt.source || {};
      if (source.groupId) {
        console.log(`[LINE Webhook] 偵測到 Group ID: ${source.groupId}`);
        db.prepare(`
          INSERT INTO settings (key, value) VALUES ('last_detected_group_id', ?)
          ON CONFLICT(key) DO UPDATE SET value = excluded.value
        `).run(source.groupId);
      }
    });
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// SPA fallback
app.get(/^(?!\/api).*/, (req, res) => {
  const publicIndex = path.join(publicDir, 'index.html');
  res.sendFile(publicIndex, (err) => {
    if (err) {
      res.sendFile(path.join(clientDist, 'index.html'), (err2) => {
        if (err2) res.status(404).send('Not Found');
      });
    }
  });
});

app.listen(PORT, () => {
  console.log(`[Server] 後端服務已啟動於 http://localhost:${PORT}`);
  initScheduler();
});
