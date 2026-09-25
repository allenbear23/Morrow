const crypto = require('crypto');
const db = require('./db');

// SESSION_SECRET 不再含任何硬編碼 fallback。
// 未設定時每次啟動產生新隨機密鑰，確保即使原始碼外洩也無法偽造簽章。
const SESSION_SECRET = process.env.SESSION_SECRET || crypto.randomBytes(32).toString('hex');
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 天

/**
 * 記錄/更新使用者主檔 (每個登入過網站的 LINE 身分)
 * admin 狀態：env 白名單優先，其次 DB admin_users / users.is_admin
 */
function recordUser({ userId, displayName, pictureUrl }) {
  const uid = String(userId || '').trim();
  if (!uid) return;
  // 管理員金鑰登入的系統身分不列入「服務使用者」
  if (uid.startsWith('admin_')) return;

  const envAdmins = (process.env.ADMIN_USER_IDS || '')
    .split(',')
    .map(s => s.trim())
    .filter(Boolean);
  const isEnvAdmin = envAdmins.includes(uid) ? 1 : 0;

  let dbAdmin = 0;
  try {
    const row = db.prepare('SELECT 1 FROM admin_users WHERE user_id = ?').get(uid);
    dbAdmin = row ? 1 : 0;
  } catch (e) {}

  try {
    db.prepare(`
      INSERT INTO users (user_id, display_name, picture_url, is_admin, is_env_admin, last_seen)
      VALUES (?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
      ON CONFLICT(user_id) DO UPDATE SET
        display_name = COALESCE(NULLIF(excluded.display_name, ''), users.display_name),
        picture_url = COALESCE(NULLIF(excluded.picture_url, ''), users.picture_url),
        is_admin = excluded.is_admin,
        is_env_admin = excluded.is_env_admin,
        last_seen = CURRENT_TIMESTAMP
    `).run(uid, String(displayName || '').trim(), String(pictureUrl || '').trim(), dbAdmin, isEnvAdmin);
  } catch (err) {
    console.error('[Security] 記錄使用者失敗:', err.message);
  }
}

/**
 * 設定/取消使用者管理員權限 (僅限 DB 管理名單；env 白名單不可覆寫)
 * 回傳 { success, envLocked }：envLocked=true 表示該使用者由環境變數管理、不可由後台變更
 */
function setUserAdmin(userId, isAdmin) {
  const uid = String(userId || '').trim();
  if (!uid) return { success: false, error: '缺少 userId' };

  const envAdmins = (process.env.ADMIN_USER_IDS || '')
    .split(',')
    .map(s => s.trim())
    .filter(Boolean);
  if (envAdmins.includes(uid)) {
    return { success: false, envLocked: true, error: '此帳號由 ADMIN_USER_IDS 環境變數管理，無法在後台變更' };
  }

  try {
    if (isAdmin) {
      db.prepare(`
        INSERT INTO admin_users (user_id, user_name) VALUES (?, ?)
        ON CONFLICT(user_id) DO UPDATE SET user_name = excluded.user_name
      `).run(uid, '');
      db.prepare(`UPDATE users SET is_admin = 1 WHERE user_id = ?`).run(uid);
    } else {
      db.prepare(`DELETE FROM admin_users WHERE user_id = ?`).run(uid);
      db.prepare(`UPDATE users SET is_admin = 0 WHERE user_id = ?`).run(uid);
    }
    return { success: true };
  } catch (err) {
    return { success: false, error: err.message };
  }
}

/**
 * 取得使用者清單 (管理員後台用)
 * 去重且保留 session 中最後見到的顯示名稱
 */
function getUsersList() {
  try {
    const rows = db.prepare(`
      SELECT user_id, display_name, picture_url, is_admin, is_env_admin,
             last_seen, created_at
      FROM users
      ORDER BY is_admin DESC, is_env_admin DESC, last_seen DESC
    `).all();

    const envAdmins = (process.env.ADMIN_USER_IDS || '')
      .split(',')
      .map(s => s.trim())
      .filter(Boolean);

    // 補上 env 白名單中尚未實際登入過的人 (僅存在於 env)
    const known = new Set(rows.map(r => r.user_id));
    for (const id of envAdmins) {
      if (!known.has(id)) {
        rows.push({
          user_id: id,
          display_name: '管理員 (環境變數)',
          picture_url: null,
          is_admin: 1,
          is_env_admin: 1,
          last_seen: null,
          created_at: null
        });
      }
    }

    rows.sort((a, b) => {
      const rank = (r) => (r.is_admin || r.is_env_admin ? 0 : 1);
      if (rank(a) !== rank(b)) return rank(a) - rank(b);
      return String(b.last_seen || '').localeCompare(String(a.last_seen || ''));
    });

    return rows;
  } catch (err) {
    console.error('[Security] 取得使用者清單失敗:', err.message);
    return [];
  }
}

/**
 * 建立持久化 Session 並存入 SQLite
 */
function createSession({ userId, displayName, isAdmin = false, pictureUrl }) {
  const cleanUid = String(userId || '').trim() || ('line_' + Date.now().toString(36));
  const cleanName = String(displayName || '').trim() || '使用者';
  const expiresAt = Date.now() + SESSION_TTL_MS;

  recordUser({ userId: cleanUid, displayName: cleanName, pictureUrl });

  const payload = {
    userId: cleanUid,
    displayName: cleanName,
    isAdmin: !!isAdmin,
    exp: expiresAt,
    nonce: crypto.randomBytes(8).toString('hex')
  };

  const b64 = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = crypto.createHmac('sha256', SESSION_SECRET).update(b64).digest('base64url');
  const token = `${b64}.${sig}`;

  try {
    db.prepare(`
      INSERT INTO sessions (token, user_id, display_name, is_admin, expires_at)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(token) DO UPDATE SET
        expires_at = excluded.expires_at,
        is_admin = excluded.is_admin
    `).run(token, cleanUid, cleanName, isAdmin ? 1 : 0, expiresAt);
  } catch (err) {
    console.error('[Security] 儲存 Session 失敗:', err.message);
  }

  return token;
}

/**
 * 驗證 Session Token (雙重驗證：HMAC 密碼學簽名 + SQLite 資料庫有效性)
 */
function verifySession(token) {
  if (!token || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [b64, sig] = parts;

  try {
    const expectedSig = crypto.createHmac('sha256', SESSION_SECRET).update(b64).digest('base64url');
    const bufSig = Buffer.from(sig);
    const bufExpected = Buffer.from(expectedSig);

    if (bufSig.length !== bufExpected.length) {
      return null;
    }
    if (!crypto.timingSafeEqual(bufSig, bufExpected)) {
      return null;
    }

    const payload = JSON.parse(Buffer.from(b64, 'base64url').toString('utf8'));
    if (!payload || !payload.exp || Date.now() > payload.exp) {
      revokeSession(token);
      return null;
    }

    // 從資料庫核實 session 是否仍然存在且未被撤銷
    const row = db.prepare('SELECT user_id, display_name, is_admin, expires_at FROM sessions WHERE token = ?').get(token);
    if (!row) {
      return null;
    }

    if (Date.now() > row.expires_at) {
      revokeSession(token);
      return null;
    }

    return {
      userId: row.user_id,
      displayName: row.display_name,
      isAdmin: row.is_admin === 1
    };
  } catch (e) {
    return null;
  }
}

/**
 * 撤銷特定 Session (登出時使用)
 */
function revokeSession(token) {
  if (!token) return;
  try {
    db.prepare('DELETE FROM sessions WHERE token = ?').run(token);
  } catch (e) {}
}

/**
 * 清理所有已過期的 Session
 */
function cleanupExpiredSessions() {
  try {
    const now = Date.now();
    db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(now);
  } catch (e) {}
}
// 定期每小時清理一次過期 Session
setInterval(cleanupExpiredSessions, 60 * 60 * 1000);

/**
 * 判定身分是否為管理員（僅接受 LINE 官方驗證通過的 userId，
 * 從不依賴前端可任意偽造的 displayName）。
 * lineVerified: 是否已通過 LINE oauth2.1 verify
 */
function checkUserIsAdmin(userId, displayName, lineVerified) {
  if (!lineVerified) return false;
  const cleanUid = String(userId || '').trim();
  if (!cleanUid) return false;

  // 環境變數額外允許的名單（逗號分隔 LINE userId）優先
  const envAdmins = (process.env.ADMIN_USER_IDS || '')
    .split(',')
    .map(s => s.trim())
    .filter(Boolean);
  if (envAdmins.includes(cleanUid)) return true;

  try {
    const row = db.prepare('SELECT 1 FROM admin_users WHERE user_id = ?').get(cleanUid);
    return !!row;
  } catch (e) {
    return false;
  }
}

/**
 * 檢查請求是否具有管理員身分
 */
function checkRequestIsAdmin(req) {
  // 1. 優先驗證已認證之 Session
  if (req.user && req.user.isAdmin) {
    return true;
  }

  // 2. 驗證 Authorization Header
  const authHeader = req.headers['authorization'] || '';
  if (authHeader.startsWith('Bearer ')) {
    const token = authHeader.substring(7).trim();
    const session = verifySession(token);
    if (session && session.isAdmin) {
      req.user = session;
      return true;
    }
  }

  return false;
}

/**
 * 認證中間件 (解析 Bearer Token，掛載 req.user)
 */
function authenticate(req, res, next) {
  const authHeader = req.headers['authorization'] || '';
  if (authHeader.startsWith('Bearer ')) {
    const token = authHeader.substring(7).trim();
    const session = verifySession(token);
    if (session) {
      req.user = session;
      req.sessionToken = token;
    }
  }
  next();
}

/**
 * 強制登入中間件 (401 Unauthorized)
 */
function requireAuth(req, res, next) {
  if (!req.user) {
    return res.status(401).json({
      success: false,
      error: '需要登入才能執行此操作',
      code: 'UNAUTHORIZED'
    });
  }
  next();
}

/**
 * 強制管理員中間件 (403 Forbidden)
 */
function requireAdmin(req, res, next) {
  if (!checkRequestIsAdmin(req)) {
    return res.status(403).json({
      success: false,
      error: '需要管理員權限才能執行此操作',
      code: 'FORBIDDEN'
    });
  }
  next();
}

/**
 * timing-safe 字串比較 (避免計時側信道)
 */
function safeEqual(a, b) {
  const bufA = Buffer.from(String(a || ''));
  const bufB = Buffer.from(String(b || ''));
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

/**
 * 取得用於 rate-limit 的用戶身分鍵。
 * 信任 X-Forwarded-For 的「最後一個」值 (由上游 proxy 附加，用戶無法偽造)；
 * 若無則退回 socket 位址。
 */
function getClientIp(req) {
  const xff = req.headers['x-forwarded-for'];
  if (typeof xff === 'string' && xff.trim()) {
    const parts = xff.split(',').map(s => s.trim()).filter(Boolean);
    const last = parts[parts.length - 1];
    if (last) return last;
  }
  return req.socket.remoteAddress || 'unknown-ip';
}

/**
 * 簡易高效率滑動視窗 Rate Limiter
 */
function createRateLimiter({ windowMs = 60000, maxRequests = 100, message = '請求過於頻繁，請稍後再試' } = {}) {
  const hits = new Map();

  // 定期清除過期紀錄避免內存洩漏
  setInterval(() => {
    const now = Date.now();
    for (const [ip, record] of hits.entries()) {
      if (now - record.startTime > windowMs) {
        hits.delete(ip);
      }
    }
  }, windowMs);

  return (req, res, next) => {
    const ip = getClientIp(req);
    const now = Date.now();
    const record = hits.get(ip) || { count: 0, startTime: now };

    if (now - record.startTime > windowMs) {
      record.count = 1;
      record.startTime = now;
    } else {
      record.count++;
    }

    hits.set(ip, record);

    if (record.count > maxRequests) {
      res.setHeader('Retry-After', Math.ceil((record.startTime + windowMs - now) / 1000));
      return res.status(429).json({
        success: false,
        error: message,
        code: 'RATE_LIMITED'
      });
    }

    next();
  };
}

module.exports = {
  createSession,
  verifySession,
  revokeSession,
  checkUserIsAdmin,
  checkRequestIsAdmin,
  recordUser,
  setUserAdmin,
  getUsersList,
  authenticate,
  requireAuth,
  requireAdmin,
  createRateLimiter,
  safeEqual,
  getClientIp
};
