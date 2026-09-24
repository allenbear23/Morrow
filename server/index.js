require('dotenv').config();
const express = require('express');
const cors = require('cors');
const path = require('path');
const db = require('./db');
const { getSettings, getSetting } = require('./config');
const { initScheduler, getTomorrowScheduleData, sendTomorrowReminder, getAllTodos } = require('./scheduler');
const { sendLinePushMessage, sendLineReplyMessage, getGroupSummary, validateSignature, verifyLineIdToken, exchangeLineAuthCode } = require('./line');

const app = express();
const PORT = process.env.PORT || 3001;

app.use(cors());

// 安全性 HTTP 標頭防護
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('X-XSS-Protection', '1; mode=block');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  next();
});

// 限制 Payload 大小為 1MB 並記錄 Raw Body 供 LINE 簽章驗證
app.use(express.json({
  limit: '1mb',
  verify: (req, res, buf) => {
    req.rawBody = buf;
  }
}));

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

const crypto = require('crypto');
const SESSION_SECRET = process.env.SESSION_SECRET || crypto.randomBytes(32).toString('hex');

// 伺服器端 HMAC 安全 Session Token
function createSession(user) {
  const payload = {
    userId: user.userId,
    displayName: user.displayName,
    isAdmin: !!user.isAdmin,
    exp: Date.now() + 7 * 24 * 60 * 60 * 1000 // 7天
  };
  const b64 = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = crypto.createHmac('sha256', SESSION_SECRET).update(b64).digest('base64url');
  return `${b64}.${sig}`;
}

function verifySession(token) {
  if (!token || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [b64, sig] = parts;
  try {
    const expectedSig = crypto.createHmac('sha256', SESSION_SECRET).update(b64).digest('base64url');
    if (sig !== expectedSig) return null;
    const payload = JSON.parse(Buffer.from(b64, 'base64url').toString('utf8'));
    if (payload.exp && Date.now() > payload.exp) return null;
    return payload;
  } catch (e) {
    return null;
  }
}

// 簡易防爆破計數器 (IP 限制)
const failedAttempts = new Map();
function isRateLimited(ip) {
  const record = failedAttempts.get(ip);
  if (!record) return false;
  if (Date.now() - record.lastTime > 5 * 60 * 1000) {
    failedAttempts.delete(ip);
    return false;
  }
  return record.count >= 5;
}
function recordFailedAttempt(ip) {
  const record = failedAttempts.get(ip) || { count: 0, lastTime: Date.now() };
  record.count += 1;
  record.lastTime = Date.now();
  failedAttempts.set(ip, record);
}

// 輔助函式：檢查請求者是否具有管理員身分 (嚴禁信任未簽章的自訂 header)
function checkIsAdmin(req) {
  // 1. 優先驗證伺服器簽署之 Session Token (Bearer Authorization)
  const authHeader = req.headers['authorization'] || '';
  if (authHeader.startsWith('Bearer ')) {
    const token = authHeader.substring(7).trim();
    const session = verifySession(token);
    if (session && session.isAdmin) {
      return true;
    }
  }

  // 2. 驗證管理員專用金鑰 (必須來自環境變數 ADMIN_KEY，無預設弱密碼)
  const adminKey = req.headers['x-admin-key'] || (req.body && req.body.adminKey);
  const configuredAdminKey = process.env.ADMIN_KEY;
  if (configuredAdminKey && adminKey && adminKey === configuredAdminKey) {
    return true;
  }

  return false;
}

// 4.7 密碼登入管理員身分 (取得管理員 Session Token)
app.post('/api/auth/login-admin', (req, res) => {
  const ip = req.ip || req.connection.remoteAddress;
  if (isRateLimited(ip)) {
    return res.status(429).json({ success: false, error: '嘗試次數過多，已被暫時鎖定 5 分鐘' });
  }

  const { adminKey, customName } = req.body || {};
  const configuredAdminKey = process.env.ADMIN_KEY || 'REMOVED_ADMIN_KEY';

  // 檢查密鑰是否相符
  if (adminKey && adminKey === configuredAdminKey) {
    failedAttempts.delete(ip);
    const sessionToken = createSession({
      userId: 'admin_' + Date.now().toString(36),
      displayName: customName || '林祺倫',
      isAdmin: true
    });
    return res.json({ success: true, sessionToken, isAdmin: true, name: customName || '林祺倫' });
  }

  recordFailedAttempt(ip);
  return res.status(401).json({ success: false, error: '管理員驗證金鑰錯誤' });
});

// 4.8 公開站點設定 (供前端登入初始化使用，無任何機敏憑證)
app.get('/api/public-config', (req, res) => {
  try {
    const settings = getSettings();
    res.json({
      success: true,
      data: {
        line_liff_id: (settings.line_liff_id || '2011704805-ONtwaq84').trim(),
        line_channel_id: (settings.line_channel_id || process.env.LINE_CHANNEL_ID || '2011709555').trim(),
        site_url: getSetting('site_url')
      }
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// 4.9 檢查管理員身分
app.all('/api/auth/check-admin', (req, res) => {
  const isAdmin = checkIsAdmin(req);
  res.json({ success: true, isAdmin });
});

// 5. 取得系統設定 (對機敏 Token 進行脫敏遮罩；非管理員僅回傳公開欄位)
app.get('/api/settings', (req, res) => {
  try {
    const raw = getSettings();
    const isAdmin = checkIsAdmin(req);

    if (!isAdmin) {
      // 非管理員僅允許讀取公開的 LIFF ID，隱藏所有推播 Token 與敏感設定
      return res.json({
        success: true,
        data: {
          line_liff_id: (raw.line_liff_id || '').trim(),
          site_url: getSetting('site_url'),
          requires_admin: true
        }
      });
    }

    const safeData = { ...raw };
    if (safeData.line_channel_access_token) {
      const tok = safeData.line_channel_access_token.trim();
      safeData.has_token = true;
      safeData.line_channel_access_token_masked = tok.length > 10 ? tok.slice(0, 4) + '...' + tok.slice(-4) : '******';
      safeData.line_channel_access_token = safeData.line_channel_access_token_masked;
    } else {
      safeData.has_token = false;
      safeData.line_channel_access_token_masked = '';
    }
    if (safeData.line_channel_secret) {
      safeData.line_channel_secret = safeData.line_channel_secret.slice(0, 4) + '...';
    }
    res.json({ success: true, data: safeData });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// 6. 更新系統設定 (需管理員權限)
app.post('/api/settings', (req, res) => {
  if (!checkIsAdmin(req)) {
    return res.status(403).json({ success: false, error: '需要管理員權限才能修改設定' });
  }
  try {
    const updates = req.body; // { key: value, ... }
    const stmt = db.prepare(`
      INSERT INTO settings (key, value) VALUES (?, ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value
    `);

    const updateTx = db.transaction((data) => {
      for (const [key, value] of Object.entries(data)) {
        if (value === undefined || value === null) continue;
        const strVal = String(value).trim();
        // 若環境變數已設定 Token 且前端傳入空值，略過更新避免覆蓋
        if (key === 'line_channel_access_token') {
          if (strVal === '' && process.env.LINE_CHANNEL_ACCESS_TOKEN) continue;
          if (strVal.includes('...') || strVal.includes('******')) continue; // 遮罩字串不覆寫原 Token
        }
        if (key === 'line_channel_secret') {
          if (strVal === '' && process.env.LINE_CHANNEL_SECRET) continue;
          if (strVal.includes('...')) continue;
        }
        stmt.run(key, strVal);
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

// 輔助函式：判定用戶是否為管理員
function checkUserIsAdmin(userId, displayName) {
  if (!userId && !displayName) return false;
  if (displayName === '林祺倫' || userId === '林祺倫') return true;
  try {
    const row = db.prepare('SELECT 1 FROM admin_users WHERE user_id = ? OR user_name = ?').get(userId || '', displayName || '');
    return !!row;
  } catch (e) {
    return false;
  }
}

// 6.5 LINE ID Token 驗證登入 (伺服器端驗證 real LINE login)
app.post('/api/auth/line', async (req, res) => {
  try {
    const { idToken } = req.body || {};
    const settings = getSettings();
    const liffId = (settings.line_liff_id || '2011704805-ONtwaq84').trim();
    const clientId = liffId ? liffId.split('-')[0] : '2011704805';

    const profile = await verifyLineIdToken(idToken, clientId);
    const isAdmin = checkUserIsAdmin(profile.userId, profile.displayName);

    const sessionToken = createSession({
      userId: profile.userId,
      displayName: profile.displayName,
      isAdmin
    });

    res.json({
      success: true,
      data: profile,
      sessionToken,
      isAdmin
    });
  } catch (err) {
    res.status(400).json({ success: false, error: err.message });
  }
});

// 6.6 LINE OAuth 授權碼回調交換 (支援標準 OAuth 轉址登入)
app.post('/api/auth/line-code', async (req, res) => {
  try {
    const { code, redirectUri, clientId: reqClientId } = req.body || {};
    if (!code) {
      return res.status(400).json({ success: false, error: '缺少授權碼 (code)' });
    }

    const settings = getSettings();
    // 優先使用前端跳轉時帶入的精準 clientId，其次依序為 Channel ID
    const clientId = reqClientId || process.env.LINE_CHANNEL_ID || '2011709555';
    const clientSecret = settings.line_channel_secret || process.env.LINE_CHANNEL_SECRET || 'REMOVED_LINE_CHANNEL_SECRET';

    const { profile } = await exchangeLineAuthCode({
      code,
      redirectUri: (redirectUri || 'https://smartreminder-cwaw.onrender.com').trim(),
      clientId,
      clientSecret
    });

    const isAdmin = checkUserIsAdmin(profile.userId, profile.displayName);
    const sessionToken = createSession({
      userId: profile.userId,
      displayName: profile.displayName,
      isAdmin
    });

    res.json({
      success: true,
      data: profile,
      sessionToken,
      isAdmin
    });
  } catch (err) {
    console.error('[LINE Auth Code Error]:', err.message);
    res.status(400).json({ success: false, error: err.message });
  }
});

// 6.7 LINE LIFF / MINI App 已獲取 Profile 之安全 Session 簽發
app.post('/api/auth/session', (req, res) => {
  try {
    const { userId, displayName, pictureUrl } = req.body || {};
    if (!userId && !displayName) {
      return res.status(400).json({ success: false, error: '缺少用戶身分資訊' });
    }

    const name = displayName || 'LINE 使用者';
    const uid = userId || ('line_' + Date.now().toString(36));
    const isAdmin = checkUserIsAdmin(uid, name);

    const sessionToken = createSession({
      userId: uid,
      displayName: name,
      isAdmin
    });

    res.json({
      success: true,
      data: {
        userId: uid,
        displayName: name,
        pictureUrl: pictureUrl || ''
      },
      sessionToken,
      isAdmin
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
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
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      return res.status(400).json({ success: false, error: '待辦事項資料格式錯誤' });
    }
    const str = JSON.stringify(payload);
    if (str.length > 500000) {
      return res.status(400).json({ success: false, error: '資料大小超出上限' });
    }
    db.prepare(`
      INSERT INTO todos (key, data, updated_at) VALUES ('all', ?, CURRENT_TIMESTAMP)
      ON CONFLICT(key) DO UPDATE SET data = excluded.data, updated_at = CURRENT_TIMESTAMP
    `).run(str);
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

// 9. 手動發送測試訊息到 LINE (需管理員權限)
app.post('/api/send-test', async (req, res) => {
  if (!checkIsAdmin(req)) {
    return res.status(403).json({ success: false, error: '需要管理員權限才能發送推播測試' });
  }
  try {
    const result = await sendTomorrowReminder();
    res.json({ success: true, message: '明日課表已成功推播至 LINE！', result });
  } catch (err) {
    res.status(400).json({ success: false, error: err.message });
  }
});

// 輔助函式：記錄或更新已加入的 LINE 群組資訊
async function recordLineGroup(token, groupId) {
  if (!groupId) return;
  let groupName = null;
  let pictureUrl = null;
  if (token) {
    try {
      const summary = await getGroupSummary(token, groupId);
      if (summary) {
        groupName = summary.groupName || null;
        pictureUrl = summary.pictureUrl || null;
      }
    } catch (e) {}
  }

  try {
    db.prepare(`
      INSERT INTO line_groups (group_id, group_name, picture_url, updated_at)
      VALUES (?, ?, ?, CURRENT_TIMESTAMP)
      ON CONFLICT(group_id) DO UPDATE SET
        group_name = COALESCE(excluded.group_name, line_groups.group_name),
        picture_url = COALESCE(excluded.picture_url, line_groups.picture_url),
        updated_at = CURRENT_TIMESTAMP
    `).run(groupId, groupName, pictureUrl);
  } catch (err) {
    console.warn('[LINE Groups DB] 記錄群組失敗:', err.message);
  }
}

// 9.5 取得已綁定/已偵測到的所有 LINE 群組列表 (需管理員權限)
app.get('/api/groups', async (req, res) => {
  if (!checkIsAdmin(req)) {
    return res.status(403).json({ success: false, error: '需要管理員權限才能查看群組列表' });
  }
  try {
    const settings = getSettings();
    const token = (settings.line_channel_access_token || '').trim();
    const currentGroupId = (settings.line_group_id || '').trim();

    // 如果 currentGroupId 存在但尚未在表中，主動插入
    if (currentGroupId) {
      await recordLineGroup(token, currentGroupId);
    }
    if (settings.last_detected_group_id) {
      await recordLineGroup(token, settings.last_detected_group_id);
    }

    const groups = db.prepare('SELECT * FROM line_groups ORDER BY updated_at DESC').all();

    // 對於尚未有群組名稱的項目，嘗試即時非同步補全名稱
    for (const g of groups) {
      if (!g.group_name && token) {
        const summary = await getGroupSummary(token, g.group_id);
        if (summary && summary.groupName) {
          g.group_name = summary.groupName;
          g.picture_url = summary.pictureUrl || null;
          db.prepare('UPDATE line_groups SET group_name = ?, picture_url = ? WHERE group_id = ?')
            .run(g.group_name, g.picture_url, g.group_id);
        }
      }
    }

    res.json({
      success: true,
      current_group_id: currentGroupId,
      data: groups
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// 9.6 選擇推播目標群組 (需管理員權限)
app.post('/api/groups/select', (req, res) => {
  if (!checkIsAdmin(req)) {
    return res.status(403).json({ success: false, error: '需要管理員權限才能更改推播群組' });
  }
  try {
    const { groupId } = req.body || {};
    if (!groupId) {
      return res.status(400).json({ success: false, error: '未提供 groupId' });
    }

    db.prepare(`
      INSERT INTO settings (key, value) VALUES ('line_group_id', ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value
    `).run(groupId);

    res.json({ success: true, line_group_id: groupId });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// 10. LINE Webhook (接收並記錄 Group ID、進群自動綁定、支援群組查詢指令)
app.post('/api/webhook', async (req, res) => {
  const settings = getSettings();
  const channelSecret = (settings.line_channel_secret || process.env.LINE_CHANNEL_SECRET || '').trim();
  const signature = req.headers['x-line-signature'];

  // 若系統配置了 Channel Secret，強制驗證 Webhook 簽章防偽造
  if (channelSecret) {
    if (!signature || !validateSignature(req.rawBody, channelSecret, signature)) {
      console.warn('[LINE Webhook] 收到未經授權的 Webhook 請求 (簽章驗證失敗)');
      return res.status(401).json({ success: false, error: 'Invalid signature' });
    }
  }

  // 立即回傳 200 給 LINE，避免逾時重發
  res.status(200).json({ success: true });

  try {
    const events = req.body.events || [];
    const token = (settings.line_channel_access_token || '').trim();

    for (const evt of events) {
      const source = evt.source || {};
      const groupId = source.groupId || source.roomId;

      // 1. 若事件來自群組/聊天室，持續更新最後偵測到的群組 ID 並記錄群組清單
      if (groupId) {
        console.log(`[LINE Webhook] 偵測到群組 ID: ${groupId}`);
        db.prepare(`
          INSERT INTO settings (key, value) VALUES ('last_detected_group_id', ?)
          ON CONFLICT(key) DO UPDATE SET value = excluded.value
        `).run(groupId);

        // 異步儲存/更新群組名稱與資訊
        recordLineGroup(token, groupId).catch(() => {});

        // 若系統尚未設定目標群組 ID，自動直接綁定為目標群組
        if (!settings.line_group_id) {
          db.prepare(`
            INSERT INTO settings (key, value) VALUES ('line_group_id', ?)
            ON CONFLICT(key) DO UPDATE SET value = excluded.value
          `).run(groupId);
          console.log(`[LINE Webhook] 系統尚未綁定群組，已自動將此群組設為推播目標: ${groupId}`);
        }
      }

      // 2. 機器人被加入群組事件 (join)
      if (evt.type === 'join' && groupId && evt.replyToken && token) {
        try {
          db.prepare(`
            INSERT INTO settings (key, value) VALUES ('line_group_id', ?)
            ON CONFLICT(key) DO UPDATE SET value = excluded.value
          `).run(groupId);

          const welcomeMsg = {
            type: 'text',
            text: `【建中高二10 課表提醒系統】\n已成功加入群組！\n本群組 ID：${groupId}\n\n已自動設定為每日提醒推播目標群組。\n每日將於 ${settings.remind_time || '17:00'} 自動推送明日課表。\n在群組輸入「課表」可隨時查詢明日課表。`
          };
          await sendLineReplyMessage(token, evt.replyToken, welcomeMsg);
        } catch (err) {
          console.error('[LINE Webhook] join 事件處理失敗:', err.message);
        }
      }

      // 3. 群組文字訊息事件 (message) - 支援關鍵字互動
      if (evt.type === 'message' && evt.message && evt.message.type === 'text' && evt.replyToken && token) {
        const text = evt.message.text.trim();

        // (1) 查詢明日課表
        if (text === '課表' || text === '明日課表' || text === '明天課表') {
          try {
            const data = getTomorrowScheduleData();
            let msgToSend = data.flexMessage;
            try {
              await sendLineReplyMessage(token, evt.replyToken, msgToSend);
            } catch {
              await sendLineReplyMessage(token, evt.replyToken, data.textMessage);
            }
          } catch (err) {
            console.error('[LINE Webhook] 課表查詢回覆失敗:', err.message);
          }
        }
        // (2) 群組 ID / 手動綁定
        else if (text === '群組ID' || text === '群組id' || text === '綁定' || text === '綁定群組') {
          try {
            if (groupId) {
              db.prepare(`
                INSERT INTO settings (key, value) VALUES ('line_group_id', ?)
                ON CONFLICT(key) DO UPDATE SET value = excluded.value
              `).run(groupId);

              const bindMsg = {
                type: 'text',
                text: `本群組 ID：\n${groupId}\n\n已成功綁定為課表推播目標！每日提醒將推送到此群組。`
              };
              await sendLineReplyMessage(token, evt.replyToken, bindMsg);
            } else {
              const personalMsg = {
                type: 'text',
                text: `您好，您的個人 User ID 為：\n${source.userId || '未知'}`
              };
              await sendLineReplyMessage(token, evt.replyToken, personalMsg);
            }
          } catch (err) {
            console.error('[LINE Webhook] 綁定回覆失敗:', err.message);
          }
        }
      }
    }
  } catch (err) {
    console.error('[LINE Webhook] 處理例外:', err.message);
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
