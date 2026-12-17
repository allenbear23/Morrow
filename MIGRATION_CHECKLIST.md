# Cloudflare Workers 遷移清單

> 給未來重寫開發者的完整規格文件
> 現行架構: **Express (Node.js) + SQLite + Next.js Static Export**
> 目標架構: **Cloudflare Workers + D1 + Cloudflare Pages (Next.js)**

---

## 📦 專案結構對照

```
現行 (Render)                    →  目標 (Cloudflare)
├── server/                      →  workers/
│   ├── index.js (Express)       →     ├── index.ts (Hono/Elysia)
│   ├── db.js (better-sqlite3)   →     ├── db/ (D1 client + migrations)
│   ├── secondaryBot.js          →     ├── secondaryBot/ (Durable Object)
│   ├── scheduler.js             →     ├── scheduled/ (Cron Triggers)
│   ├── config.js                →     ├── config.ts (Env binding)
│   └── admin_views/             →     (移至 Pages 前端)
├── web/ (Next.js)               →  apps/web/ (Pages 部署)
│   ├── out/ (static export)     →     ├── .vercel/output/ 或直接 Pages
│   └── wrangler.toml            →     wrangler.toml (Pages config)
├── public/ (已移除)             →  (整併至 web/)
├── client/ (已移除)             →  (整併至 web/)
└── render.yaml                  →  wrangler.toml / wrangler.jsonc
```

---

## ✅ Phase 1: 前端先行部署 (可立即執行)

**目標**: 將 `web/` 部署到 Cloudflare Pages，API 暫指向 Render

| 任務 | 狀態 | 備註 |
|------|------|------|
| `web/wrangler.toml` 建立 | ✅ Done | 已建立 |
| `build:pages` script | ✅ Done | `npm run build:pages` |
| Pages 專案建立 | ⏳ 待做 | CF Dashboard → Pages → Connect Git |
| 環境變數設定 | ⏳ 待做 | `NEXT_PUBLIC_API_BASE=https://smartreminder-cwaw.onrender.com` |
| 自訂網域綁定 | ⏳ 待做 | `web.morrow.app` 或類似 |
| Preview 部署驗證 | ⏳ 待做 | 每 PR 自動產生 preview URL |

**Pages 設定值**：
```
Build command: npm run build:pages
Build output directory: out
Root directory: web
Node.js version: 22 (或最新 LTS)
```

---

## ✅ Phase 2: API 規格文件化 (已完成)

| 文件 | 位置 | 用途 |
|------|------|------|
| OpenAPI 3.0 Spec | `openapi.json` (2176 lines) | 所有 REST endpoint、schemas、auth |
| Database Schema | `DATABASE_SCHEMA.md` | 10 張表、索引、D1 遷移腳本 |
| 環境變數對應表 | `DATABASE_SCHEMA.md` 尾部 | Render → CF 映射 |

**可直接匯入**：
- Postman / Insomnia / Hoppscotch 匯入 `openapi.json`
- Swagger UI: `npx swagger-ui-serve openapi.json`
- TypeScript types: `openapi-typescript openapi.json -o api-types.d.ts`

---

## ✅ Phase 3: 後端 Workers 重寫規格

### 3.1 框架選型建議

| 選項 | 推薦度 | 理由 |
|------|--------|------|
| **Hono** | ⭐⭐⭐ | 輕量、類 Express API、D1 整合佳、TypeScript 優先 |
| **Elysia** | ⭐⭐ | Bun 原生、效能極好、但 CF Workers 需適配 |
| **itty-router** | ⭐ | 原生、零依賴、但需手工處理較多 |

**推薦**: **Hono + D1 + Zod 驗證**

### 3.2 路由對照表 (從 openapi.json 產生)

```typescript
// workers/index.ts 結構範例
import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { jwt } from 'hono/jwt';

const app = new Hono<{ Bindings: Env }>();

app.use('*', cors());
app.use('/api/*', jwt({ secret: env.JWT_SECRET }));

// Auth
app.post('/api/auth/line', authController.lineLogin);
app.get('/api/auth/me', authController.me);
app.post('/api/auth/refresh', authController.refresh);
app.post('/api/auth/logout', authController.logout);

// Todos
app.get('/api/todos', todoController.list);
app.post('/api/todos', todoController.create);
app.put('/api/todos/:id', todoController.update);
app.delete('/api/todos/:id', todoController.delete);
app.post('/api/todos/:id/complete', todoController.toggleComplete);
app.post('/api/todos/batch', todoController.batch);
app.get('/api/todos/stats', todoController.stats);
app.get('/api/todos/export', todoController.export);

// ... 其他路由參考 openapi.json
```

### 3.3 關鍵模組遷移指南

| 模組 | 現行實作 | Workers 遷移方案 | 難度 |
|------|----------|------------------|------|
| **Express 路由** | `server/index.js` | Hono 路由 | 低 |
| **SQLite (better-sqlite3)** | `server/db.js` | D1 (`@cloudflare/d1` 或 `drizzle-orm/d1`) | 中 |
| **Session/JWT** | `server/config.js` + `sessions` 表 | Hono JWT + D1 sessions 表 | 低 |
| **排程器** | `server/scheduler.js` (node-cron) | **Cron Triggers** (`wrangler.toml` `[[triggers]]`) | 中 |
| **副機器人** | `server/secondaryBot.js` (linejs) | **Durable Object** (獨立隔離、狀態持久) | 高 |
| **LINE Webhook** | `server/index.js` `/api/line/webhook` | Workers HTTP 端點 + 簽章驗證 | 低 |
| **管理員後台 API** | `server/index.js` `/api/admin/*` | 同 Hono 路由 + Admin middleware | 低 |
| **靜態檔案服務** | `express.static(webOut)` | **Cloudflare Pages** (分離部署) | 低 |

### 3.4 副機器人 Durable Object 設計 (核心難點)

```typescript
// workers/secondaryBot/SecondaryBotDO.ts
export class SecondaryBotDO implements DurableObject {
  constructor(private ctx: DurableObjectState, private env: Env) {}
  
  async fetch(req: Request): Promise<Response> {
    // 處理 QR 登入、Token 續期、發送訊息、狀態查詢
    // 狀態存在 this.ctx.storage (自動持久化、跨請求共享)
  }
  
  // Cron Trigger 每 30 分鐘喚醒做 keep-alive
  async alarm(): Promise<void> {
    await this.refreshTokenIfNeeded();
  }
}

// wrangler.toml
[[durable_objects.bindings]]
name = "SECONDARY_BOT"
class_name = "SecondaryBotDO"

[[triggers]]
crons = ["*/30 * * * *"]  # 每 30 分鐘
```

> **關鍵優勢**：Durable Object 保證單一實例、內建儲存、自動休眠喚醒、不受請求超時限制

### 3.5 排程器 → Cron Triggers

```toml
# wrangler.toml
[[triggers]]
crons = ["0 18 * * 1-5"]      # 每天 18:00 推播 (週一~五)
[[triggers]]
crons = ["0 7 * * 1-5"]       # 座號提醒 07:30
[[triggers]]
crons = ["0 14 * * 1-5"]      # 座號提醒 14:45
```

```typescript
// workers/scheduled/handlers.ts
export async function dailyReminderHandler(env: Env) { ... }
export async function seatReminderHandler(env: Env) { ... }
```

---

## ✅ Phase 4: 資料遷移

| 步驟 | 指令 | 備註 |
|------|------|------|
| 1. 匯出 SQLite | `sqlite3 data.db .dump > dump.sql` | Render Shell 內執行 |
| 2. 轉換語法 | 手動調整 `PRAGMA`、`AUTOINCREMENT` 等 | 參考 `DATABASE_SCHEMA.md` |
| 3. 建立 D1 | `wrangler d1 create smartreminder-db` | 取得 `database_id` |
| 4. 執行遷移 | `wrangler d1 execute smartreminder-db --file=./migrations/0001_init.sql` | 分批執行 |
| 5. 驗證資料 | `wrangler d1 execute smartreminder-db --command="SELECT count(*) FROM users"` | 確認筆數 |

---

## ✅ Phase 5: 環境變數/Secrets 遷移

```bash
# 必須設定的 Secrets (wrangler secret put)
wrangler secret put LINE_CHANNEL_SECRET
wrangler secret put LINE_CHANNEL_ACCESS_TOKEN
wrangler secret put LINE_CHANNEL_ID
wrangler secret put LINE_LIFF_ID
wrangler secret put ADMIN_KEY
wrangler secret put SESSION_SECRET
wrangler secret put GEMINI_API_KEY
wrangler secret put SECONDARY_BOT_TOKEN
wrangler secret put SUPABASE_SERVICE_ROLE_KEY
wrangler secret put CLOUDFLARE_TURNSTILE_SECRET_KEY

# 一般環境變數 (wrangler.toml [vars])
ADMIN_USER_IDS = "Uxxx,Uyyy"
LINE_GROUP_ID = "Cxxx"
SUPABASE_URL = "https://xxx.supabase.co"
NODE_ENV = "production"
TZ = "Asia/Taipei"
```

---

## ✅ Phase 6: 域名與 DNS

| 服務 | 現行 | 目標 | 設定 |
|------|------|------|------|
| API | `smartreminder-cwaw.onrender.com` | `api.morrow.app` | CF DNS → Workers Custom Domain |
| 前端 | (同 API) | `web.morrow.app` / `morrow.app` | CF Pages Custom Domain |
| Webhook | `smartreminder-cwaw.onrender.com/api/line/webhook` | `api.morrow.app/api/line/webhook` | LINE Console 更新 Webhook URL |

---

## ✅ Phase 7: 測試與上線清單

- [ ] 所有 API endpoint 回傳正確 (對照 `openapi.json`)
- [ ] LINE Webhook 簽章驗證通過
- [ ] LIFF 登入流程正常
- [ ] 副機器人 QR 登入、Token 續期、發送訊息正常
- [ ] 排程器 (Cron) 正確觸發
- [ ] 管理員後台功能完整
- [ ] 前端 Pages 部署、路由正常 (含 SPA fallback)
- [ ] 自訂網域 SSL 憑證生效
- [ ] 滾動式部署 / 回滾機制驗證
- [ ] 監控/告警設定 (CF Workers Metrics + Logs)

---

## 📁 給開發者的檔案清單

```
專案根目錄/
├── openapi.json              # 完整 API 規格 (2176 lines)
├── DATABASE_SCHEMA.md        # 資料庫 Schema + D1 遷移腳本
├── MIGRATION_CHECKLIST.md    # 本文件
├── web/                      # Next.js 前端 (可直接 Pages 部署)
│   ├── wrangler.toml         # Pages 設定
│   ├── package.json          # build:pages script
│   └── out/                  # 建置輸出 (gitignore)
├── server/                   # 現行 Express 後端 (參考用)
│   ├── index.js              # 所有路由定義
│   ├── secondaryBot.js       # 副機器人邏輯 (已強化反偵測)
│   ├── scheduler.js          # 排程邏輯
│   ├── db.js                 # SQLite Schema + 查詢
│   └── config.js             # 認證/設定
└── scripts/
    ├── generate-openapi.js   # 產生 openapi.json
    └── migrate-to-d1.sql     # (待建立) D1 遷移 SQL
```

---

## 💡 遷移建議順序

1. **Week 1**: 前端 Pages 部署完成、DNS 切換、`NEXT_PUBLIC_API_BASE` 指向 Render
2. **Week 2-3**: Workers 專案建立、Hono 路由遷移、D1 連線、基礎 CRUD API
3. **Week 4**: 副機器人 Durable Object 實作 (最複雜、優先原型驗證)
4. **Week 5**: Cron Triggers 遷移排程器、LINE Webhook 驗證
4. **Week 6**: 整合測試、壓力測試、上線切換

---

## ⚠️ 已知風險與對策

| 風險 | 影響 | 對策 |
|------|------|------|
| **副機器人 IP 信譽** | CF Workers 共用 IP 可能被 LINE 風控 | Durable Object 仍用 CF IP，建議搭配 **Cloudflare Tunnel + 固定 IP VPS** 專跑副機器人 |
| **D1 寫入限制** | 免費方案 1M rows/day | 批次寫入、適度快取、付費方案 |
| **Workers CPU 時間** | 免費 10ms/request | 複雜運算移至 Durable Object 或 Queue |
| **linejs 相容性** | 可能需 Node.js polyfill | Workers 內建 `node:` 模組支援，測試 `@evex-dev/linejs` 相容性 |
| **Webhook 超時** | Workers 30s 上限 | 立即回 200 OK，非同步處理 (Queue/DO) |

---

## 📞 聯絡資訊

- 原作者: (你的資訊)
- OpenAPI Spec: `openapi.json` (可用 Swagger UI 瀏覽)
- 測試環境: `https://smartreminder-cwaw.onrender.com` (暫時)
- 目標域名: `api.morrow.app` / `web.morrow.app`

---

> **提醒**: 此清單基於 2024-12-17 代碼庫狀態產生。遷移前請先 `git pull` 確認最新狀態。