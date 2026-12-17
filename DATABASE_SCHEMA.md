# SmartReminder 資料庫 Schema 文件 (SQLite → Cloudflare D1 遷移參考)

> 來源: `server/db.js` `applySqliteSchema()`
> 產生時間: 2024-12-17

---

## 表格總覽

| 表格 | 用途 | 關鍵索引 |
|------|------|----------|
| `schedules` | 課表/行程資料 | `idx_schedules_day_of_week` |
| `settings` | 系統設定 (key-value) | PK: `key` |
| `todos` | 待辦事項 (JSON 存儲) | PK: `key` |
| `line_groups` | LINE 群組資訊 | PK: `group_id` |
| `admin_users` | 管理員帳號 (LINE MID) | PK: `user_id` |
| `sessions` | 登入 Session (JWT) | PK: `token`, `idx_sessions_expires_at` |
| `users` | 使用者基本資料 | PK: `user_id`, `idx_users_seat_number` |
| `seat_reminders` | 座號提醒設定 | PK: `id`, `idx_seat_reminders_is_active` |
| `contributions` | 貢獻分數記錄 | PK: `id`, `idx_contributions_user_id`, `idx_contributions_created_at` |
| `line_push_logs` | LINE 推播日誌 | PK: `id`, `idx_line_push_logs_created_at` |

---

## 詳細 Schema

### 1. schedules (課表/行程)
```sql
CREATE TABLE schedules (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  category TEXT DEFAULT 'course',          -- 'course' | 'event' | 'custom'
  day_of_week INTEGER,                     -- 1=週一 ... 7=週日, NULL=單次事件
  start_time TEXT NOT NULL,                -- 'HH:MM' 格式
  end_time TEXT NOT NULL,                  -- 'HH:MM' 格式
  location TEXT,
  instructor TEXT,
  color TEXT DEFAULT '#4F46E5',            -- Hex 色碼
  note TEXT,
  is_recurring INTEGER DEFAULT 1,          -- 0=單次, 1=每週重複
  specific_date TEXT,                      -- 'YYYY-MM-DD' (單次事件用)
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX idx_schedules_day_of_week ON schedules(day_of_week);
```

**D1 遷移注意**：
- `AUTOINCREMENT` → D1 支援
- `DATETIME DEFAULT CURRENT_TIMESTAMP` → D1 支援
- 索引語法相容

---

### 2. settings (系統設定)
```sql
CREATE TABLE settings (
  key TEXT PRIMARY KEY,
  value TEXT
);
```

**重要設定鍵值**：
| key | 說明 | 範例值 |
|-----|------|--------|
| `line_group_id` | 推播目標群組 ID | `C564521f67b22a69898f091bfe27a9a26` |
| `secondary_bot_enabled` | 副機器人啟用 | `1` / `0` |
| `secondary_bot_token` | 副機器人完整 Token (JSON) | `{accessToken,refreshToken,cert,qrCert,device,expire}` |
| `secondary_bot_storage` | linejs 內部儲存 | `{refreshToken,expire,cert,qrCert}` |
| `admin_token` | 管理員 Token | `base64...` |
| `seat_reminder_*` | 座號提醒設定 | JSON 字串 |

---

### 3. todos (待辦事項)
```sql
CREATE TABLE todos (
  key TEXT PRIMARY KEY,                    -- 格式: 'userId:date' 或 'userId:uuid'
  data TEXT NOT NULL,                      -- JSON 字串
  updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
);
```

**data JSON 結構**：
```json
{
  "id": "uuid",
  "user_id": "Uxxx",
  "title": "完成作業",
  "description": "數學第 3 章",
  "completed": false,
  "due_date": "2024-12-20",
  "due_time": "23:59",
  "category": "homework",
  "priority": 2,
  "created_at": "2024-12-17T10:00:00Z",
  "updated_at": "2024-12-17T10:00:00Z"
}
```

**D1 遷移注意**：JSON 存儲在 TEXT，D1 支援 `json_extract()` 查詢。

---

### 4. line_groups (LINE 群組)
```sql
CREATE TABLE line_groups (
  group_id TEXT PRIMARY KEY,               -- LINE 群組 ID (Cxxxx...)
  group_name TEXT,                         -- 群組名稱
  picture_url TEXT,                        -- 群組圖片 URL
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
);
```

---

### 5. admin_users (管理員)
```sql
CREATE TABLE admin_users (
  user_id TEXT PRIMARY KEY,                -- LINE User MID (Uxxxx...)
  user_name TEXT,                          -- 顯示名稱
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);
```
> 種子資料從 `ADMIN_USER_IDS` 環境變數初始化

---

### 6. sessions (登入 Session)
```sql
CREATE TABLE sessions (
  token TEXT PRIMARY KEY,                  -- JWT token (或雜湊值)
  user_id TEXT NOT NULL,                   -- LINE User MID
  display_name TEXT NOT NULL,
  is_admin INTEGER DEFAULT 0,              -- 0/1
  expires_at INTEGER NOT NULL,             -- Unix timestamp (毫秒或秒)
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX idx_sessions_expires_at ON sessions(expires_at);
```

**D1 遷移注意**：定期清理過期 session (`DELETE FROM sessions WHERE expires_at < ?`)

---

### 7. users (使用者基本資料)
```sql
CREATE TABLE users (
  user_id TEXT PRIMARY KEY,                -- LINE User MID
  display_name TEXT,                       -- LINE 顯示名稱
  seat_number INTEGER,                     -- 座號 (1-45 等)
  picture_url TEXT,                        -- 大頭貼 URL
  is_admin INTEGER DEFAULT 0,              -- 0/1
  is_env_admin INTEGER DEFAULT 0,          -- 0/1 (來自環境變數)
  last_seen DATETIME DEFAULT CURRENT_TIMESTAMP,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX idx_users_seat_number ON users(seat_number);
```

---

### 8. seat_reminders (座號提醒設定)
```sql
CREATE TABLE seat_reminders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,                     -- '值日生'、'外掃'
  content TEXT,
  mode TEXT DEFAULT 'order',               -- 'order' | 'group' | 'random'
  count_per_time INTEGER DEFAULT 1,        -- 每次提醒幾個座號
  seat_min INTEGER DEFAULT 1,              -- 座號範圍最小值
  seat_max INTEGER DEFAULT 45,             -- 座號範圍最大值
  exclude_seats TEXT DEFAULT '',           -- 排除座號 (逗號分隔)
  schedule_time TEXT DEFAULT '07:30',      -- 'HH:MM'
  schedule_days TEXT DEFAULT '1,2,3,4,5',  -- 週一到週五
  send_format TEXT DEFAULT 'text',         -- 'text' | 'flex'
  current_state TEXT DEFAULT '{}',         -- JSON: 輪替狀態
  is_active INTEGER DEFAULT 1,             -- 0/1
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX idx_seat_reminders_is_active ON seat_reminders(is_active);
```

---

### 9. contributions (貢獻分數)
```sql
CREATE TABLE contributions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT NOT NULL,                   -- LINE User MID
  display_name TEXT DEFAULT '',            -- 完成當下的名稱
  seat_number INTEGER,                     -- 完成當下的座號
  category TEXT DEFAULT 'other',           -- 'seat' | 'timetable' | 'other'
  points INTEGER DEFAULT 1,                -- 分數
  task_key TEXT NOT NULL,                  -- 關聯的 todo key 或 schedule id
  created_at TEXT                          -- ISO 8601 字串
);

CREATE INDEX idx_contributions_user_id ON contributions(user_id);
CREATE INDEX idx_contributions_created_at ON contributions(created_at);
```

---

### 10. line_push_logs (推播日誌)
```sql
CREATE TABLE line_push_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  target_id TEXT,                          -- 推播目標 (群組 ID 或 user ID)
  message_type TEXT DEFAULT 'push',        -- 'push' | 'multicast' | 'broadcast' | 'reply'
  status TEXT DEFAULT 'success',           -- 'success' | 'failed'
  error_message TEXT,                      -- 失敗時的錯誤訊息
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX idx_line_push_logs_created_at ON line_push_logs(created_at);
```

---

## D1 遷移腳本 (建議順序)

```sql
-- 1. 建立表格 (依相依順序)
-- settings, admin_users, line_groups 無相依
-- schedules, users, seat_reminders
-- sessions (需 users)
-- todos (需 users)
-- contributions (需 users)
-- line_push_logs

-- 2. 建立索引
-- D1 會自動建立 PK 索引，額外索引需手動建立

-- 3. 種子資料
INSERT OR IGNORE INTO admin_users (user_id, user_name) VALUES 
  ('Uxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx', 'Admin Name');

INSERT OR IGNORE INTO line_groups (group_id, group_name) VALUES
  ('C564521f67b22a69898f091bfe27a9a26', '預設群組');

-- 4. 設定預設值
INSERT OR IGNORE INTO settings (key, value) VALUES
  ('secondary_bot_enabled', '0'),
  ('seat_reminder_duty_time', '07:30'),
  ('seat_reminder_sweep_time', '14:45'),
  ('seat_reminder_duty_days', '1,2,3,4,5'),
  ('seat_reminder_sweep_days', '1,2,3,4,5');
```

---

## D1 特殊注意事項

| 項目 | SQLite | D1 | 處理方式 |
|------|--------|-----|----------|
| `AUTOINCREMENT` | ✅ | ✅ | 直接相容 |
| `DATETIME DEFAULT CURRENT_TIMESTAMP` | ✅ | ✅ | 直接相容 |
| `PRAGMA journal_mode=WAL` | ✅ | ❌ | D1 不支援，移除 |
| `PRAGMA synchronous=NORMAL` | ✅ | ❌ | 移除 |
| `sqlite.exec()` 批次執行 | ✅ | ⚠️ | D1 建議用 `batch()` |
| `ALTER TABLE ADD COLUMN` | ✅ | ✅ | 相容 |
| `json_extract()` | ❌ | ✅ | D1 原生支援 JSON 查詢 |
| 連線方式 | 檔案/記憶體 | HTTP API | 改用 `@cloudflare/d1` 或 `wrangler d1 execute` |

---

## 環境變數對應表 (Render → CF)

| Render 環境變數 | CF Pages/Workers 設定位置 | 備註 |
|----------------|--------------------------|------|
| `DATABASE_URL` | D1 Binding (`wrangler.toml` `[[d1_databases]]`) | 改用 Binding 名稱 `DB` |
| `LINE_CHANNEL_SECRET` | Workers Secrets / Pages Environment Variables | `wrangler secret put` |
| `LINE_CHANNEL_ACCESS_TOKEN` | 同上 | 同上 |
| `LINE_CHANNEL_ID` | 同上 | 同上 |
| `LINE_LIFF_ID` | 同上 | 同上 |
| `ADMIN_KEY` | 同上 | 同上 |
| `ADMIN_USER_IDS` | 同上 | 逗號分隔 |
| `SESSION_SECRET` | 同上 | JWT 簽章用 |
| `GEMINI_API_KEY` | 同上 | AI 功能用 |
| `SECONDARY_BOT_TOKEN` | 同上 | 副機器人 Token |
| `LINE_GROUP_ID` | 同上 | 預設推播群組 |
| `SUPABASE_URL` | 同上 | 若仍使用 Supabase |
| `SUPABASE_SERVICE_ROLE_KEY` | 同上 | 同上 |
| `CLOUDFLARE_TURNSTILE_*` | 同上 | 驗證碼 |
| `TRUST_CLOUDFLARE` | 不需要 | CF 原生信任 |
| `NODE_VERSION` | `wrangler.toml` `compatibility_date` | Workers 運行時版本 |
| `TZ` | `wrangler.toml` 或預設 UTC | 時區設定 |

---

## 檔案位置
- Schema 定義: `server/db.js` → `applySqliteSchema()`
- 初始化邏輯: `server/db.js` → `initDatabase()`
- 遷移腳本: `scripts/migrate-to-d1.sql` (待建立)