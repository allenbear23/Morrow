require('dotenv').config();
const crypto = require('crypto');
const db = require('./db');

// SESSION_SECRET 不再含任何硬編碼 fallback。
// 未設定時每次啟動產生新隨機密鑰，確保即使原始碼外洩也無法偽造簽章。
const SESSION_SECRET = (process.env.SESSION_SECRET || '').trim() || crypto.randomBytes(32).toString('hex');
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 天

// 座號合法範圍：全站單一出處。
// 過去前端「自行輸入」用 1~60、管理員「後台編輯」用 1~99，兩套標準不一致，
// 導致後台設定 61~99 的座號在學生自己的畫面讀不到（顯示未設座號）。
const SEAT_MIN = 1;
const SEAT_MAX = 99;

// 解析並驗證座號；空值/未提供回傳 null（代表「沿用既有值」），非法值回傳 { invalid: true }。
function parseSeatNumber(value) {
  if (value === undefined || value === null || value === '') return { seat: null };
  const n = parseInt(value, 10);
  if (isNaN(n) || n < SEAT_MIN || n > SEAT_MAX) return { invalid: true };
  return { seat: n };
}

/**
 * 記錄/更新使用者主檔 (每個登入過網站的 LINE 身分)
 * admin 狀態：env 白名單優先，其次 DB admin_users / users.is_admin
 */
async function recordUser({ userId, displayName, pictureUrl, seatNumber }) {
  const uid = String(userId || '').trim();
  if (!uid) return false;
  // 管理員金鑰登入的系統身分不列入「服務使用者」
  if (uid.startsWith('admin_')) return true;

  const envAdmins = (process.env.ADMIN_USER_IDS || '')
    .split(',')
    .map(s => s.trim())
    .filter(Boolean);
  const isEnvAdmin = envAdmins.includes(uid) ? 1 : 0;

  let dbAdmin = 0;
  try {
    const row = await db.get('SELECT 1 AS found FROM admin_users WHERE user_id = ?', [uid]);
    dbAdmin = row ? 1 : 0;
  } catch (e) {}

  const parsedSeat = (seatNumber !== undefined && seatNumber !== null && seatNumber !== '' && !isNaN(parseInt(seatNumber, 10)))
    ? parseInt(seatNumber, 10)
    : null;

  try {
    await db.run(`
      INSERT INTO users (user_id, display_name, seat_number, picture_url, is_admin, is_env_admin, last_seen)
      VALUES (?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
      ON CONFLICT(user_id) DO UPDATE SET
        display_name = COALESCE(NULLIF(excluded.display_name, ''), users.display_name),
        seat_number = COALESCE(excluded.seat_number, users.seat_number),
        picture_url = COALESCE(NULLIF(excluded.picture_url, ''), users.picture_url),
        is_admin = excluded.is_admin,
        is_env_admin = excluded.is_env_admin,
        last_seen = CURRENT_TIMESTAMP
    `, [uid, String(displayName || '').trim(), parsedSeat, String(pictureUrl || '').trim(), dbAdmin, isEnvAdmin]);
    return true;
  } catch (err) {
    // 不可靜默吞掉：呼叫端（尤其 /api/user/profile）需要知道寫入是否真的成功，
    // 否則會出現「API 回 success 但座號實際沒存進資料庫」。
    console.error('[Security] 記錄使用者失敗:', err.message);
    return false;
  }
}

/**
 * 設定/取消使用者管理員權限 (僅限 DB 管理名單；env 白名單不可覆寫)
 * 回傳 { success, envLocked }：envLocked=true 表示該使用者由環境變數管理、不可由後台變更
 */
async function setUserAdmin(userId, isAdmin) {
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
      await db.run(`
        INSERT INTO admin_users (user_id, user_name) VALUES (?, ?)
        ON CONFLICT(user_id) DO UPDATE SET user_name = excluded.user_name
      `, [uid, '']);
      await db.run(`UPDATE users SET is_admin = 1 WHERE user_id = ?`, [uid]);
    } else {
      await db.run(`DELETE FROM admin_users WHERE user_id = ?`, [uid]);
      await db.run(`UPDATE users SET is_admin = 0 WHERE user_id = ?`, [uid]);
    }
    return { success: true };
  } catch (err) {
    return { success: false, error: err.message };
  }
}

/**
 * 管理員編輯使用者資訊 (座號、顯示名稱)
 */
async function updateUserProfileByAdmin(userId, { displayName, seatNumber }) {
  const uid = String(userId || '').trim();
  if (!uid) return { success: false, error: '缺少 userId' };

  let cleanSeat = null;
  const parsedSeat = parseSeatNumber(seatNumber);
  if (parsedSeat.invalid) {
    return { success: false, error: `座號必須為 ${SEAT_MIN} 至 ${SEAT_MAX} 之間的數字` };
  }
  cleanSeat = parsedSeat.seat;

  const cleanName = String(displayName || '').trim();
  if (!cleanName) {
    return { success: false, error: '使用者名稱不可為空' };
  }

  try {
    // 必須用 upsert：getUsersList() 會為 ADMIN_USER_IDS 白名單中「從未登入過」的人
    // 合成一筆列出。若這裡用純 UPDATE，該 user_id 在 users 表不存在，
    // UPDATE 命中 0 列卻仍回 success，造成「座號有時候無法儲存」（重新載入後消失）。
    await db.run(`
      INSERT INTO users (user_id, display_name, seat_number, last_seen)
      VALUES (?, ?, ?, CURRENT_TIMESTAMP)
      ON CONFLICT(user_id) DO UPDATE SET
        display_name = excluded.display_name,
        seat_number = COALESCE(excluded.seat_number, users.seat_number)
    `, [uid, cleanName, cleanSeat]);

    return { success: true };
  } catch (err) {
    return { success: false, error: err.message };
  }
}

/**
 * 管理員刪除使用者
 */
async function deleteUserByAdmin(userId) {
  const uid = String(userId || '').trim();
  if (!uid) return { success: false, error: '缺少 userId' };

  const envAdmins = (process.env.ADMIN_USER_IDS || '')
    .split(',')
    .map(s => s.trim())
    .filter(Boolean);
  if (envAdmins.includes(uid)) {
    return { success: false, error: '此帳號為環境變數指定之管理員，無法刪除' };
  }

  try {
    await db.run('DELETE FROM users WHERE user_id = ?', [uid]);
    await db.run('DELETE FROM admin_users WHERE user_id = ?', [uid]);
    await db.run('DELETE FROM sessions WHERE user_id = ?', [uid]);
    return { success: true };
  } catch (err) {
    return { success: false, error: err.message };
  }
}

/**
 * 取得使用者清單 (管理員後台用)
 * 去重且保留 session 中最後見到的顯示名稱
 */
async function getUsersList() {
  try {
    const rows = await db.all(`
      SELECT user_id, display_name, seat_number, picture_url, is_admin, is_env_admin,
             last_seen, created_at
      FROM users
      ORDER BY is_admin DESC, is_env_admin DESC, last_seen DESC
    `);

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
          seat_number: null,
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
 * 取得單一使用者資料 (包含座號、名稱、權限等)
 */
async function getUser(userId) {
  const uid = String(userId || '').trim();
  if (!uid) return null;
  try {
    return await db.get(`
      SELECT user_id, display_name, seat_number, picture_url, is_admin, is_env_admin, last_seen, created_at
      FROM users
      WHERE user_id = ?
    `, [uid]);
  } catch (e) {
    return null;
  }
}

/**
 * 建立持久化 Session 並存入資料庫
 */
async function createSession({ userId, displayName, isAdmin = false, pictureUrl, seatNumber }) {
  const cleanUid = String(userId || '').trim() || ('line_' + Date.now().toString(36));
  const cleanName = String(displayName || '').trim() || '使用者';
  const expiresAt = Date.now() + SESSION_TTL_MS;

  await recordUser({ userId: cleanUid, displayName: cleanName, pictureUrl, seatNumber });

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
    await db.run(`
      INSERT INTO sessions (token, user_id, display_name, is_admin, expires_at)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(token) DO UPDATE SET
        expires_at = excluded.expires_at,
        is_admin = excluded.is_admin
    `, [token, cleanUid, cleanName, isAdmin ? 1 : 0, expiresAt]);
  } catch (err) {
    console.error('[Security] 儲存 Session 失敗:', err.message);
  }

  return token;
}

/**
 * 驗證 Session Token (雙重驗證：HMAC 密碼學簽名 + 資料庫有效性)
 */
async function verifySession(token) {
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
      await revokeSession(token);
      return null;
    }

    // 從資料庫核實 session 是否仍然存在且未被撤銷，同時關聯最新 users 資料 (座號與頭像)
    const row = await db.get(`
      SELECT s.user_id, s.display_name, s.is_admin, s.expires_at, u.seat_number, u.picture_url
      FROM sessions s
      LEFT JOIN users u ON s.user_id = u.user_id
      WHERE s.token = ?
    `, [token]);
    if (!row) {
      return null;
    }

    if (Date.now() > Number(row.expires_at)) {
      await revokeSession(token);
      return null;
    }

    return {
      userId: row.user_id,
      displayName: row.display_name,
      isAdmin: Number(row.is_admin) === 1,
      seatNumber: row.seat_number ?? null,
      pictureUrl: row.picture_url ?? null
    };
  } catch (e) {
    return null;
  }
}

/**
 * 撤銷特定 Session (登出時使用)
 */
async function revokeSession(token) {
  if (!token) return;
  try {
    await db.run('DELETE FROM sessions WHERE token = ?', [token]);
  } catch (e) {}
}

/**
 * 清理所有已過期的 Session
 */
async function cleanupExpiredSessions() {
  try {
    const now = Date.now();
    await db.run('DELETE FROM sessions WHERE expires_at < ?', [now]);
  } catch (e) {}
}
// 定期每小時清理一次過期 Session
setInterval(cleanupExpiredSessions, 60 * 60 * 1000);

/**
 * 判定身分是否為管理員（僅接受 LINE 官方驗證通過的 userId，
 * 從不依賴前端可任意偽造的 displayName）。
 * lineVerified: 是否已通過 LINE oauth2.1 verify
 */
async function checkUserIsAdmin(userId, displayName, lineVerified) {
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
    const row = await db.get('SELECT 1 AS found FROM admin_users WHERE user_id = ?', [cleanUid]);
    return !!row;
  } catch (e) {
    return false;
  }
}

/**
 * 檢查請求是否具有管理員身分
 */
async function checkRequestIsAdmin(req) {
  // 1. 優先驗證已認證之 Session
  if (req.user && req.user.isAdmin) {
    return true;
  }

  // 2. 驗證 Authorization Header
  const authHeader = req.headers['authorization'] || '';
  if (authHeader.startsWith('Bearer ')) {
    const token = authHeader.substring(7).trim();
    const session = await verifySession(token);
    if (session && session.isAdmin) {
      req.user = session;
      return true;
    }
  }

  // 2.1 驗證 Cookie 中的 ckhs_admin_session
  const rawCookie = req.headers['cookie'] || '';
  const cookieMatch = rawCookie.match(/(?:^|;\s*)ckhs_admin_session=([^;]+)/);
  if (cookieMatch) {
    const token = decodeURIComponent(cookieMatch[1].trim());
    const session = await verifySession(token);
    if (session && session.isAdmin) {
      req.user = session;
      return true;
    }
  }

  // 2.2 驗證 Query Parameter 中的 admin_token
  if (req.query && req.query.admin_token) {
    const token = String(req.query.admin_token).trim();
    const session = await verifySession(token);
    if (session && session.isAdmin) {
      req.user = session;
      return true;
    }
  }

  // 3. 如果 session 檢查失敗，但請求有 userId，則直接查詢資料庫中的最新 admin 狀態
  // 這可以處理 session 中的 is_admin 值過時的問題（例如在管理員權限授予後但未重新登入的情況）
  if (req.user && req.user.userId) {
    try {
      const row = await db.get('SELECT is_admin FROM users WHERE user_id = ?', [req.user.userId]);
      if (row && row.is_admin === 1) {
        // 更新 req.user 以反映最新狀態，避免後續檢查再次查詢資料庫
        req.user.isAdmin = 1;
        return true;
      }
    } catch (e) {
      // 查詢失敗時保持原行為，不影響現有功能
    }
  }

  return false;
}

/**
 * 認證中間件 (解析 Bearer Token，掛載 req.user)
 */
async function authenticate(req, res, next) {
  const authHeader = req.headers['authorization'] || '';
  if (authHeader.startsWith('Bearer ')) {
    const token = authHeader.substring(7).trim();
    const session = await verifySession(token);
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
async function requireAdmin(req, res, next) {
  const ok = await checkRequestIsAdmin(req);
  if (!ok) {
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
 * 取得用於 rate-limit 的用戶身分鍵。
 * 支援 Cloudflare、反向代理、express trust proxy 及直連位址。
 */
function getClientIp(req) {
  // 安全原則：永遠不直接信任 client 可自由偽造的 cf-connecting-ip / x-real-ip / x-forwarded-for。
  // 僅在「明確部署於 Cloudflare/反向代理之後」且由環境變數 TRUST_CLOUDFLARE=1 啟用時
  // 才採納 Edge 替換過的 cf-connecting-ip（Cloudflare 會覆寫為真實對端 IP）。
  if ((process.env.TRUST_CLOUDFLARE || '').trim() === '1') {
    const cfIp = req.headers['cf-connecting-ip'];
    if (typeof cfIp === 'string' && cfIp.trim()) return cfIp.trim();
  }

  // 1. Express req.ip：在 app.set('trust proxy', 1) 下由 Express 依信任的代理層
  //    正確解析出真實 Client IP，不會被單一 request header 偽造。
  if (req.ip && String(req.ip).trim()) return String(req.ip).trim();

  // 2. 僅在完全直連 (無代理) 時才回傳 socket 對端位址
  return (req.socket && req.socket.remoteAddress) ? String(req.socket.remoteAddress).trim() : 'unknown-ip';
}

/**
 * 簡易高效率滑動視窗 Rate Limiter
 * 包含標準 RateLimit-Limit, RateLimit-Remaining, RateLimit-Reset 與 Retry-After 標頭
 */
function createRateLimiter({
  windowMs = 60000,
  maxRequests = 100,
  message = '請求過於頻繁，請稍後再試',
  keyGenerator = null
} = {}) {
  const hits = new Map();

  // 定期清除過期紀錄避免記憶體洩漏
  const cleanupTimer = setInterval(() => {
    const now = Date.now();
    for (const [key, record] of hits.entries()) {
      if (now - record.startTime > windowMs) {
        hits.delete(key);
      }
    }
  }, Math.min(windowMs, 60000));
  if (cleanupTimer.unref) cleanupTimer.unref();

  return (req, res, next) => {
    const key = typeof keyGenerator === 'function' ? keyGenerator(req) : getClientIp(req);
    const now = Date.now();
    const record = hits.get(key) || { count: 0, startTime: now };

    if (now - record.startTime > windowMs) {
      record.count = 1;
      record.startTime = now;
    } else {
      record.count++;
    }

    hits.set(key, record);

    const remaining = Math.max(0, maxRequests - record.count);
    const resetTimeSec = Math.ceil((record.startTime + windowMs - now) / 1000);

    res.setHeader('RateLimit-Limit', maxRequests);
    res.setHeader('RateLimit-Remaining', remaining);
    res.setHeader('RateLimit-Reset', resetTimeSec);

    if (record.count > maxRequests) {
      res.setHeader('Retry-After', resetTimeSec);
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
  getUser,
  setUserAdmin,
  updateUserProfileByAdmin,
  parseSeatNumber,
  SEAT_MIN,
  SEAT_MAX,
  deleteUserByAdmin,
  getUsersList,
  authenticate,
  requireAuth,
  requireAdmin,
  createRateLimiter,
  safeEqual,
  getClientIp
};