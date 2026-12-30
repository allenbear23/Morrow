# Morrow（智慧課表提醒）

給班級使用的課表與課堂事項系統：採用 **Cloudflare Workers + Hono + TypeScript + D1** 後端與 **Next.js 靜態匯出** 前端，搭配 LINE 機器人「Mo」在班級群組回答課表問題、AI 解析聯絡簿與課堂事項，並在平日定時推播「明日課表」與值日座號提醒。

---

## 功能與介面

- **五分頁導覽（支援手機底部 TabBar 與電腦左側 Sidebar）**：
  - **課表首頁（`/`）**：天空那一句話說出現在最重要的事（正在上的課、明天考什麼），下面是週一至週五的週課表與段考倒數；點「共幾件」可看當天的事項與值日；支援左右滑動或箭頭切換第 1–21 週、假日與段考標示，點選節次可新增／編輯／完成／刪除課堂事項（含 6 秒復原提示）。`/timetable` 為相容別名。
  - **Mo 助理（`/mo/`）**：獨立 AI 貼上解析工作區，支援貼上文字、圖片或 PDF 經 Gemini 解析並預覽核對後登記（與 LINE 卡片跳轉頁 `/confirm-task` 共用核對元件）。
  - **簡報繳交與班級講台（`/slides/`、`/slides/admin/`、`/slides/desk/`）**：
    - 同學可依報告場次或快速上傳模式繳交簡報檔（`.pptx`、`.ppt`、`.pdf`、`.key`、`.odp`）或外部簡報連結；檔案採用純 D1 分塊（750 KiB／塊 base64）儲存，單檔上限 **15 MiB**、全站原始檔總量上限 **300 MiB**（約 400 MB base64，安全落在 D1 免費 500 MB 內）。
    - **班級講台（`/slides/desk/`，短網址 `/d` 與 `/desk` 皆 302 導向）**：支援限時講台通行碼（`classroom_access_keys`）與管理員操作，方便教室電腦免登入個人 LINE 即可快速開啟、下載與標記已報告；管理員可於 `/slides/admin/` 建立報告場次、檢視繳交狀況、管理通行碼與批次匯出／清理檔案。
  - **班級點歌系統（`/music/`、`/music/play/`、`/music/admin/`）**：
    - 單一班級房間、低讀取量設計；`/music/play/`（短網址 `/m` 302 導向）為教室播放端，顯示每 3 分鐘自動輪替的限時點歌 QR Code 與目前播放佇列；支援直接貼上 YouTube 連結／影片 ID（透過 YouTube oEmbed 解析，免金鑰）或設定選用 `YT_API_KEY` 進行關鍵字搜尋（未設定時自動退回班級歷史曲庫搜尋）、投票切歌（vote-skip）與播放紀錄／排行榜。
    - **權限模型**：`/api/music/qr` 與 `/api/music/finish` 僅允許已登入的管理員或持有效教室講台限時金鑰（通行碼／Cookie）的裝置呼叫（一般班級成員不可呼叫）；點歌、投票切歌與取消自己點的歌需為已登入班級成員／管理員、持有效教室講台通行碼的裝置，或持有效輪替 QR Token 向 `POST /api/music/guest` 換取由伺服器 HMAC 簽章、12 小時有效的訪客徽章（`X-Music-Guest-Token`）；`/api/music/search` 接受上述身分或有效的輪替 QR Token／訪客徽章。公開端點（`state`／`history`／`leaderboards`）對非管理員不回傳他人的 LINE 使用者識別碼與頭像（管理員仍可看到完整資料）。管理員可於 `/music/admin/` 調整投票切歌門檻／逾時、音量、禁用字詞與封鎖名單。
  - **我的（`/me/`）**：LINE LIFF 登入與座號設定（1–99）、可展開班級貢獻排行榜（考試 +3、作業／帶東西 +2、其他 +1）、使用教學（`/guide`，舊路徑 `/tutorial` 自動 301 轉址）、隱私權政策（`/privacy`）、服務條款（`/terms`）與管理員登入。
- **管理後台（`/admin/`）**：分為「推播（含明日 Flex 卡片預覽與 LINE 額度）」、「值日（支援依序、隨機、循環抽籤、固定分組 4 種模式及 AI 規則建立）」、「成員」、「副帳號（掃碼登入、橋接設定、測試發課表與 @標記）」、「教室（Google Classroom 授權與課程同步）」五個分區；推播頁與副帳號頁的群組清單都會自動更新（每 30 秒、回到頁面或視窗 focus 時重抓）。電腦版管理員側邊欄另提供 `/slides/admin/`（簡報管理）與 `/admin/` 捷徑，點歌管理位於 `/music/admin/`。
- **LINE 機器人（Mo）**：於班級群組支援 `@Mo 課表`、`/課表`、自然語言問答與新增／刪除待辦確認卡片，並內建 Prompt Injection 防護。
  - **刻意設計的 `/課表` 防重複推播機制**：在已設定的班級群組中觸發 `/課表`（或 `@Mo 課表`）回覆明日課表時，會**刻意寫入**當日的 `last_daily_schedule_date`，避免當晚 18:00 排程再次重複推播打擾全班；私訊（DM）或其他非班級群組觸發則**不會**影響班級排程推播。
- **每日定時推播與值日輪替**：由 Cloudflare Cron Triggers 統一排程（Asia/Taipei 週一至週五每 15 分鐘檢查一次），週末與國定假日不推播且零資料庫寫入。
- **自託管字體與跟隨系統深淺模式**：內建本地 `.woff2` 字體（Google Sans 與 Noto Sans TC），不連線外部 CDN；使用跨瀏覽器 CSS 語義變數與跟隨系統深淺色設計（詳見 `design.md`）。

---

## 專案架構

| 路徑 | 說明 |
|---|---|
| `worker/src/` | Cloudflare Workers 後端（Hono 路由、D1 資料存取與快取、`edgeCache.ts` SWR/SIE 邊緣快取、Web Crypto 驗簽、LINE Flex 卡片、Gemini AI 解析、座號提醒、簡報與點歌系統、Cron 排程） |
| `worker/src/testSite.ts` | 測試站專用 Worker 進入點（提供 `/test-login` 測試帳號登入，不會打包進正式站） |
| `web/` | Next.js 靜態匯出前端（輸出至 `web/out`，由 Workers Static Assets `ASSETS` 託管） |
| `shared/` | 前後端共用的單一資料來源：課表／假日／段考（`school.ts`）、Taipei 時區日期工具（`dates.ts`）、天空情境文案（`scene.ts`）、簡報檔案常數（`slideFiles.ts`）、API Zod 合約（`contracts.ts`）、官方與 bridge 群組合併／目標對應（`adminGroups.ts`） |
| `migrations/` | Cloudflare D1 資料庫結構遷移檔（`0001_initial.sql`、`0002_line_group_members.sql`、`0003_audit_logs.sql`、`0004_webhook_events.sql`、`0005_bridge_settings.sql`、`0006_presentations.sql`、`0007_classroom_desk_and_quick_slides.sql`、`0008_music_requests.sql`、`0009_performance_indexes.sql` 僅新增索引之效能遷移、`0010_google_classroom.sql`、`0011_google_classroom_records.sql`） |
| `scripts/` | 供應鏈白名單檢查（`check-deps.mjs`）、Worker 打包體積檢查（`check-bundle.mjs`）、靜態頁 CSP hash 產生器（`generate-static-csp-hashes.mjs`）、Apple HIG 彈簧動態 Token 生成器（`motion-tokens.mjs`）、Supabase 匯入轉換工具（`migrate-from-supabase.mjs`） |
| `tests/` | Node 22 內建 `node:test` 自動化測試（零第三方測試套件依賴） |
| `design.md` | 全站視覺與動態設計規範（天空／地平線／Mo、字體、色彩、觸控與無障礙準則，與版面改動同步維護） |
| `server/secondaryBot.js` | 既有副帳號 LINE 機器人程式（保留不動）：由外部 Node 程序執行，Worker 不直接載入 |
| `server/bridge-server.js` | 副帳號外部橋接服務（Node 內建模組，Bearer Token 保護）：包裝 `secondaryBot.js` 供 Worker 以 HTTP 呼叫，不引入 Worker 依賴 |
| `wrangler.toml` | Cloudflare Workers、Static Assets、D1 與 Cron Triggers（主排程＋Render keep-alive）設定檔 |
| `test-site/wrangler.toml` | 測試站專用 Wrangler 設定檔（獨立 `morrow-test` 本機 D1，與正式設定隔離） |
| `.github/workflows/ci.yml` | GitHub Actions CI（供應鏈檢查、`npm audit`、嚴格 TypeScript 檢查、`node:test`、`next build`、`wrangler deploy --dry-run` 體積檢查） |

---

## 部署到自己的 Cloudflare 帳號（給 Allen 或 Fork 部署者的設定步驟）

> 本倉庫 `wrangler.toml` 刻意不寫入 `account_id`，但目前保留了本班正式站所綁定的 `database_id` 與非機敏 `[vars]`（例如 `SITE_URL`、`SECONDARY_BOT_URL`、`CLOUDFLARE_TURNSTILE_SITE_KEY`）。若你要 Fork 並部署到**另一個 Cloudflare 帳號**，請務必依以下步驟建立自己的 D1 資料庫並替換 `wrangler.toml` 中的 `database_id` 與 `[vars]`（**所有機敏金鑰均不在倉庫中，必須透過 Secrets 設定**）。

### 前置需求

- Node.js 22
- Cloudflare 帳號（免費方案即可）
- LINE Developers Console 頻道（Messaging API + LINE Login / LIFF）
- Google AI Studio API Key（選用，供 AI 解析使用）
- YouTube Data API v3 Key（選用，供點歌系統關鍵字搜尋使用）
- Cloudflare Turnstile Widget（正式環境建議設定，供 AI 解析人機驗證）

### 步驟 1：安裝依賴與登入 Wrangler

```bash
npm ci --ignore-scripts
npm --prefix web ci --ignore-scripts
npx wrangler login
```

### 步驟 2：建立 D1 資料庫並填入 `database_id`

```bash
npx wrangler d1 create morrow-db
```

指令輸出會顯示新的 `database_id`（UUID）。若是全新帳號或 Fork 部署，請打開 `wrangler.toml`，將 `[[d1_databases]]` 區塊中的 `database_id` 替換成你剛剛取得的新 UUID，並視需要更新 `[vars]` 內的 `SITE_URL`、`CLOUDFLARE_TURNSTILE_SITE_KEY` 與 `SECONDARY_BOT_URL`（**切勿把任何機敏金鑰寫入 `wrangler.toml` 或提交到 Git**）。

### 步驟 3：執行 D1 資料表結構遷移

```bash
npm run db:migrate:remote
```

（若只要在本機開發測試，可改執行 `npm run db:migrate:local`。）

### 步驟 4：（選用）從舊版 Supabase 匯入既有資料

如果你原本有執行中的 Supabase 資料，可先從 Supabase 匯出 JSON 或 `pg_dump` SQL，再用內建零依賴轉換工具轉成 D1 相容的 SQL（會自動過濾所有機敏金鑰，不會把密鑰寫進 D1）：

```bash
node scripts/migrate-from-supabase.mjs --input export.json --output d1-import.sql
npx wrangler d1 execute morrow-db --remote --file=d1-import.sql
```

確認匯入完成後，建議將本機暫存的 `d1-import.sql` 與 `export.json` 刪除，避免留存班級資料檔案。

### 步驟 5：設定 Cloudflare Worker Secrets 與環境變數

請使用 `wrangler secret put` 逐一寫入機敏金鑰與執行環境設定（完整清單與說明請參考 `.env.example`）：

```bash
# 必填或核心機敏金鑰
npx wrangler secret put LINE_CHANNEL_ACCESS_TOKEN
npx wrangler secret put LINE_CHANNEL_SECRET
npx wrangler secret put SESSION_SECRET
npx wrangler secret put ADMIN_KEY
npx wrangler secret put GEMINI_API_KEY
npx wrangler secret put CLOUDFLARE_TURNSTILE_SECRET_KEY

# 選用功能機敏金鑰
npx wrangler secret put SECONDARY_BOT_TOKEN   # 若啟用副帳號外部橋接，須與橋接端 SECONDARY_BOT_BRIDGE_TOKEN 相同
npx wrangler secret put YT_API_KEY            # 若啟用點歌系統 YouTube 關鍵字搜尋
npx wrangler secret put GOOGLE_OAUTH_CLIENT_ID      # 若啟用 Google Classroom 同步（OAuth 用戶端 ID）
npx wrangler secret put GOOGLE_OAUTH_CLIENT_SECRET  # 若啟用 Google Classroom 同步（OAuth 用戶端密鑰）

# 公開或設定型變數（可用 secret put 或於 wrangler.toml 的 [vars] 設定）
npx wrangler secret put LINE_CHANNEL_ID
npx wrangler secret put LINE_LIFF_ID
npx wrangler secret put ADMIN_USER_IDS
npx wrangler secret put CLOUDFLARE_TURNSTILE_SITE_KEY
npx wrangler secret put SITE_URL
npx wrangler secret put ENVIRONMENT   # 正式環境請填 production
```

> **重要安全提醒**：當 `ENVIRONMENT=production` 時，若未設定 `CLOUDFLARE_TURNSTILE_SECRET_KEY`，AI 解析端點會採取安全失敗（Fail-Closed）並拒絕請求；請務必到 Cloudflare Dashboard 建立 Turnstile Widget 並同時設定 Site Key 與 Secret Key。

### 步驟 6：建置靜態前端並部署 Worker

```bash
npm run build:web
npm run deploy
```

部署成功後終端機會顯示你的 Worker 網址（例如 `https://morrow.<你的子網域>.workers.dev`）。

### 步驟 7：設定 LINE Developers Console 與管理後台

1. 若先前未填入 `SITE_URL`，請補上實際 Worker 網址：
   ```bash
   npx wrangler secret put SITE_URL
   ```
2. 到 **LINE Developers Console > Messaging API**，將 Webhook URL 設為 `https://<你的-worker-網址>/api/webhook` 並開啟 **Use webhook**。
3. 到 **LINE Developers Console > LIFF**，確認 Endpoint URL 指向你的 Worker 網址。
4. 把 Mo 機器人加入班級群組，開啟網站的 `/me` 登入管理員（可用 LINE 白名單或 `ADMIN_KEY`），進入 `/admin` 的「推播與課表」分區選擇推播目標群組並測試預覽卡片。

---

## 測試站（測試帳號登入）

```bash
npm run test-site                # 建置網頁並啟動，開啟 http://localhost:8788/test-login
```

可直接以同學或管理員身分登入，不需要 LINE。測試站使用獨立設定（`test-site/wrangler.toml`）與獨立的本機資料庫，不會推播 LINE，也不會喚醒副帳號。正式站的進入點不包含這個登入頁。若要部署成線上測試站，必須使用另一個 D1 資料庫，並設定 `ENVIRONMENT=test`、`TEST_LOGIN_KEY`（至少 24 字元）與 `SESSION_SECRET`。

## 本機開發

```bash
cp .dev.vars.example .dev.vars   # 依需要填入測試變數（.dev.vars 已加入 .gitignore）
npm run db:migrate:local         # 初始化本機 D1 SQLite
npm run build:web                # 產生 web/out 靜態資源
npm run dev                      # 啟動 wrangler dev（預設 http://localhost:8787）
```

常用檢查指令：

```bash
npm run check:deps               # 檢查供應鏈白名單與 .npmrc
npm run typecheck                # Worker + shared 嚴格型別檢查
npm run typecheck:web            # Web 前端嚴格型別檢查
npm test                         # 執行網站的 node:test 單元與安全測試
npm run test:server              # 執行副帳號（server/）的測試；CI 的 server job 也會跑（Node 24），先 npm --prefix server ci --ignore-scripts
npm run check:bundle             # 驗證 Worker 打包體積 <= 1.5 MiB gzip
```

---

## Cloudflare 免費方案 50% 預算天花板

本架構以 **Cloudflare 免費方案上限的 50%** 作為硬性設計預算，確保班級長期穩定運行且不觸及限額：

| 資源項目 | Cloudflare 免費上限 | 本專案 50% 預算天花板 | 架構落實方式 |
|---|---|---|---|
| **Worker 請求數** | 100,000 次／日 | **≤ 50,000 次／日** | 靜態頁面、字體與圖片由 Workers Static Assets 直接提供；僅 `/api/*`、`/health`、`/tutorial*`、`/d`、`/desk`、`/m` 先經 Worker |
| **單次 CPU 時間** | 10 ms／次 | **≤ 5 ms／次** | 零肥大套件；LINE 驗簽與 Session 簽章改用硬體加速 Web Crypto API |
| **Worker 打包體積** | 3 MiB（gzip） | **≤ 1.5 MiB（gzip）** | 僅含 `hono`、`zod` 與精簡 TypeScript 程式；CI 以 `npm run check:bundle` 自動把關 |
| **D1 每日讀取列數** | 5,000,000 列／日 | **≤ 2,500,000 列／日** | 以 Cloudflare Cache API（`caches.default`）實作 SWR/SIE 邊緣快取（`worker/src/services/edgeCache.ts`，涵蓋 `/api/todos`、`/api/duties/today`、`/api/public-config`）；`settings` 與天氣預報採短時快取；登入 Session 支援滾動續期（成員 30 天／管理員 7 天）；高頻查詢皆建立索引（含 `0009_performance_indexes.sql`）避免全表掃描 |
| **D1 每日寫入列數** | 100,000 列／日 | **≤ 50,000 列／日** | `users.last_seen` 節流為每小時最多更新 1 次；Cron 於週末／國定假日與非推播時段保持 0 寫入 |
| **D1 儲存容量** | 500 MB／資料庫 | **≤ 250 MB**（常規資料）＋ 簡報總量硬上限 **300 MiB 原始檔（約 400 MB base64）** | 對齊 `shared/contracts.ts` `SLIDE_TOTAL_STORAGE_LIMIT_BYTES` 避免觸及 500 MB 上限；Cron 每週自動清理過期 Session、過期 `pending_tasks`、過期／撤銷的 `classroom_access_keys`、超過 90 天的推播紀錄與舊 `audit_logs` |
| **Cron Triggers** | 5 個排程 | **≤ 2 個排程** | 僅註冊 **2 個**排程：主排程 `*/15 * * * SUN-FRI` UTC（UTC 週日至週五，涵蓋台北時間週一 00:00 至週六 07:45 全部推播與清理任務；Cloudflare 星期編號為 1=週日…7=週六，`0` 無效）＋ `*/10 * * * *` keep-alive（每 10 分鐘 ping Render 免費橋接 `/health`，避免 15 分鐘休眠） |

---

## 供應鏈安全與程式防護政策

1. **禁止安裝期執行腳本**：根目錄、`web/` 與 `server/` 皆設有 `.npmrc`，強制開啟 `ignore-scripts=true` 與 `save-exact=true`。
2. **嚴格依賴白名單（CI 強制檢查）**：`scripts/check-deps.mjs` 與 `.github/workflows/ci.yml` 會拒絕任何未核准套件或 `^` / `~` 浮動版號：
   - Worker 正式環境僅允許 `hono`、`zod`（兩者皆為零連帶依賴）。
   - 前端正式環境僅允許 `next`、`react`、`react-dom`（無任何第三方 UI／CSS／圖示庫或外部字體 CDN）。
   - 測試全面使用 Node.js 22 內建 `node:test`。
3. **確定性安裝與漏洞掃描**：CI 一律執行 `npm ci --ignore-scripts` 與 `npm audit --audit-level=high`。
4. **GitHub Actions 最小權限與雜湊鎖定**：CI 工作流程外部 Action 皆鎖定 40 碼完整 Commit SHA，並限制 `permissions: contents: read`。
5. **機敏金鑰嚴格隔離**：`LINE_CHANNEL_ACCESS_TOKEN`、`LINE_CHANNEL_SECRET`、`LINE_LIFF_ID`、`GEMINI_API_KEY`、`YT_API_KEY`、`ADMIN_KEY`、`SESSION_SECRET`、`CLOUDFLARE_TURNSTILE_SECRET_KEY`、`SECONDARY_BOT_TOKEN`、`secondary_bot_storage`、`GOOGLE_OAUTH_CLIENT_ID` 與 `GOOGLE_OAUTH_CLIENT_SECRET` 僅能由環境變數／Secrets 或專屬隔離通道管理，D1 `settings` 資料表與 `/api/settings` 明確拒絕讀取與寫入這些鍵值；管理員登入改用 `Authorization: Bearer` 標頭與 `HttpOnly` Cookie，移除舊版會外洩憑證的 `?admin_token=` 網址參數。
6. **同源部署**：前端靜態檔與 Worker API 必須同源提供（同一 Worker 或同源反向代理）；會話 Cookie 為 `HttpOnly; Secure; SameSite=Lax`，且 Worker 阻擋跨來源的 Cookie 寫入請求，`NEXT_PUBLIC_API_BASE` 僅能用於同源路徑前綴，不可指向另一個來源。

---

## 副帳號模組（外部橋接服務）

副帳號功能採「Worker ＋ 外部 Node 橋接服務」分工，維持 Worker 輕量與安全：

- **Worker 不執行 LINE 輪詢或掃碼**：橋接邏輯封裝於 `server/secondaryBot.js`（Worker 本體不引入 `@evex-dev/linejs`，也不執行輪詢，只透過 HTTP 呼叫外部橋接服務）；本功能僅將課表觸發訊息變體收斂為主帳號會確定回覆課表的斜線指令。
- **橋接服務（`server/bridge-server.js`）**：以 Node.js 內建模組包裝 `secondaryBot.js`，提供 `GET /health`（公開，僅回報 ok/service/time 供平台健康檢查）、`GET /status`、`POST /login-qr`、`GET /qr-status`、`GET /groups`、`POST /logout`、`POST /trigger`、`POST /send`、`POST /unsend`；除 `/health` 外全部要求 `Authorization: Bearer <token>`。
  - **濫用防護**：每個 handler 實例內建固定窗口限流（全域 300 次/分、單一 IP 120 次/分；僅於連線來源為本機迴圈時信任 `cf-connecting-ip`；部署於 Render 等代理後方時設 `TRUST_PROXY=1`，依序優先採用 Cloudflare 覆寫的 `cf-connecting-ip`、`true-client-ip`、`x-real-ip`，最後才用 `x-forwarded-for` 最後一筆／socket 來源 IP；Render 的 XFF 最後一筆是 edge／Render proxy，不可當 client IP）、單一 IP 未授權嘗試 20 次/分後回傳 `429 RATE_LIMITED`（附 `Retry-After`）、並行請求上限 32（超過回傳 `503 BUSY`）；請求主體上限 64KB、回應/請求逾時與 headers timeout 已收緊，日誌僅記錄方法與路徑且權杖會遮蔽。
  - **停用開關**：若設定（`server/config.js` 的 `secondary_bot_enabled`）明確為 `'0'`，狀態變更端點（`/login-qr`、`/logout`、`/trigger`、`/send`、`/unsend`）回傳 `403 SECONDARY_BOT_DISABLED`；設定缺漏時視為啟用，但讀取失敗時 fail-closed（回傳 403 停用）。遠端設定模式下此鍵唯讀鏡像自 D1 `settings`，遠端讀取失敗時視為停用（fail-closed）。Worker 收到 bridge 的 `403 SECONDARY_BOT_DISABLED` JSON envelope 時，代理端點回傳 `400 SECONDARY_BOT_DISABLED` 與 bridge 的錯誤訊息、狀態端點回報 `disconnected`，不再誤報為權杖驗證失敗或休眠喚醒。
- **啟動方式**：於可執行 `server/`（已安裝 `@evex-dev/linejs`、`qrcode`）的外部主機設定 `SECONDARY_BOT_BRIDGE_TOKEN`（必填，未設定拒絕啟動），選填 `PORT`（預設 8790）、`HOST`（預設 `127.0.0.1`；Render 設 `0.0.0.0`），執行 `npm --prefix server run start:bridge`；正式環境請置於 HTTPS 反向代理後方（Render 已內建 TLS）。
- **Render 免費部署（正式站）**：
  - 服務：`https://smartreminder-cwaw.onrender.com`（Web Service、Free plan、region oregon、repo `allenbear23/Morrow` branch `main`、Root Directory `server`、Build `npm ci`、Start `node bridge-server.js`、Health Check `/health`）。
  - 環境變數：`HOST=0.0.0.0`、`TRUST_PROXY=1`、`TZ=Asia/Taipei`、`NODE_VERSION=24.21.0`、`SECONDARY_BOT_BRIDGE_TOKEN=<與 Worker SECONDARY_BOT_TOKEN 相同>`、`BRIDGE_REMOTE_SETTINGS_URL=https://morrow.allenwesu.workers.dev`、`BRIDGE_REMOTE_SETTINGS_TOKEN=<同上>`。不需要 `SECONDARY_BOT_DB_PATH` 或磁碟。
  - **憑證持久化（D1 `bridge_settings`）**：Render 免費方案沒有持久磁碟、重啟或重新部署會清空檔案；`server/config.js` 在遠端模式會把 `secondary_bot_token`、`secondary_bot_storage`、`secondary_bot_ratelimit_state`、`secondary_bot_risk_patterns`、`secondary_bot_qr_restricted_until` 透過 Worker 內部 API `GET/PUT /api/internal/bridge-settings/:key` 存到 D1 新表 `bridge_settings`（migration `0005_bridge_settings.sql`），並保留本地 SQLite/JSON 作 fallback。內部 API 僅接受 `Authorization: Bearer <Worker SECONDARY_BOT_TOKEN>`（限流 300 次/分/IP、金鑰白名單、value 上限 64KB、`Cache-Control: no-store`；PUT 回應不回傳 value；`secondary_bot_token` 等密鑰永不寫入 `settings` 表或回傳前端）。遠端 PUT 失敗時該鍵在目前 process 以本地新值為準並標記為 pending，較慢的舊寫入不會清除或覆蓋較新的 pending 值；`secondary_bot_enabled` 與 `secondary_bot_qr_restricted_until` 遠端讀取失敗時 fail-closed；環境變數只設一半會警告並停用遠端模式。遠端寫入失敗（token 清除、storage 清除、冷卻設定）會暫存 pending 並在清除流程重試 flush；若全部重試仍失敗，bridge log 會警告，但 logout 仍回成功，D1 可能保留舊憑證，Render 重啟後可能自動還原；此時需於管理後台再次登出，或手動清除 D1 `bridge_settings` 的 `secondary_bot_token`／`secondary_bot_storage`。遠端設定服務很慢或不可用時，`/logout` 可能超過 Worker 等待逾時，但橋接服務會繼續完成清除。
  - **登入狀態保存與掃碼冷卻**：裝置槽固定為 Android 追加裝置（`ANDROIDSECONDARY`），已移除早期 `DESKTOPMAC`／`IOSIPAD`／`ANDROIDSECONDARY` 的輪換機制；`DESKTOPMAC` 與官方 LINE 電腦版共用同一個 PC 裝置槽，會互相把對方踢掉，因此不再使用。依 linejs 官方 `docs/docs/auth.md`，所有 `update:authtoken` 事件都會先把新 token 寫回 `base.authToken`（避免下一個請求仍帶已被輪替的舊 token 而被 LINE 回 `V3_TOKEN_CLIENT_LOGGED_OUT`），再依事件順序序列化寫入 D1（`secondary_bot_token`）；`accessToken`／`refreshToken`／`cert`／`device` 一併持久化並重複使用，重啟後優先以儲存的 `refreshToken`（`tryRefreshToken()` + `loginProcess.ready()`）恢復，失敗才退回 access token。舊版（輪換時期或其他裝置槽）留下的 token 不再還原，升級後需手動重新掃碼一次。若 LINE 明確回覆 `NOT_AUTHORIZED_DEVICE`／`V3_TOKEN_CLIENT_LOGGED_OUT`，視為裝置工作階段失效（並非帳號被封鎖），立即停止重試並自動清除 D1 憑證，要求管理員重新掃碼登入。
  - **掃碼身分驗證受限冷卻**：當 LINE 回覆 `E2EE_GROUP_TOO_MANY_MEMBERS`／「本人確認が一時的にできません」等條碼身分驗證風控時，橋接服務會將冷卻到期時間（epoch ms）持久化到 D1 `secondary_bot_qr_restricted_until`，冷卻期間（15 分鐘起，連續失敗 30／60／120 分鐘上限）即使帶 `?force=1` 也不再呼叫 LINE，改回傳剩餘等待分鐘數；成功登入後自動清除。冷卻到期時間上限 clamp 為 24 小時（異常遠未來值不再造成永久封鎖）；`secondary_bot_qr_restricted_until` 遠端讀取失敗時採用 60 秒安全冷卻（fail-safe）且不永久快取，遠端恢復後重新讀取。
  - **避免休眠**：Worker 第二個 cron `*/10 * * * *`（`BRIDGE_KEEPALIVE_CRON`）呼叫 `pingBridgeHealth()`，每 10 分鐘公開 `GET <SECONDARY_BOT_URL>/health`（不帶權杖、不跟隨重導）喚醒/保持 Render 免費服務，避免 15 分鐘無流量休眠造成 LINE 連線中斷。bridge 啟動後會以 `checkSecondaryBotStatus()` 非阻塞暖機（`secondary_bot_enabled='0'` 時跳過）；平台重啟或冷啟動時會從 D1 讀回憑證自動重連。
  - **Render 免費額度風險**：Render 每個 workspace 每月有 750 free instance hours，且所有免費 Web Service 共用；本服務被 keep-alive 24/7 保持清醒約需 720h（30 天）／744h（31 天）。若同一 workspace 還有其他免費 Web Service 長時間運行，可能超額而導致所有免費服務被停到隔月；目前 workspace 僅此一個免費服務。Render 冷啟動約 1 分鐘，若真的休眠，第一次 keep-alive ping（20 秒逾時）可能失敗但請求仍會喚醒服務；Worker 端對休眠喚醒（429／非 JSON 的 502-504／逾時）回報「喚醒中（waking）」並在後台自動重試，而非直接判定斷線。
  - 本機 Mac 的 LaunchAgents（`com.morrow.secondary-bridge`、`com.morrow.secondary-bridge-tunnel`）與 Cloudflare Tunnel 僅保留為備援，正式站不再依賴。
- **Worker 設定**：
  - Secret `SECONDARY_BOT_TOKEN`（`npx wrangler secret put SECONDARY_BOT_TOKEN`）必須與橋接服務的 `SECONDARY_BOT_BRIDGE_TOKEN` 相同，永不寫入 D1 或回傳前端。
  - **橋接網址限制**：僅接受不含帳密的公開 `https://` 網址；拒絕 `http://`、`localhost`、`127.*`、`10.*`、`172.16-31.*`、`192.168.*`、`169.254.*`、`::1`、`fc/fd/fe80:*`、單一標籤主機名稱（如 `metadata`、`instance-data`、`kubernetes`）、`.local`、`.internal`、`.svc`、`.localdomain`、`0.0.0.0` 等本機／內網／link-local 位址。Worker 呼叫橋接服務時使用 `redirect: 'manual'` 並且不接受任何 3xx 重導向（避免 Workers 不支援 `redirect: 'error'` 的相容性問題）、不帶 ambient cookie，並將回應主體限制在 256 KiB；橋接服務自身回傳的 JSON 429（限流）維持應用錯誤訊息，不會誤判為休眠喚醒。
  - **環境變數優先與鎖定**：橋接網址以環境變數 `SECONDARY_BOT_URL` 優先於 D1 `secondary_bot_url`。只要 `SECONDARY_BOT_URL` 非空（正式環境於 `wrangler.toml [vars]` 設定），即鎖定後台修改：`PATCH /api/secondary-bot/settings` 若帶 `bridgeUrl`（即使同時帶其他欄位）一律回傳 `400 BRIDGE_URL_ENV_LOCKED` 且不寫入任何欄位。
  - D1 `secondary_bot_enabled` 控制啟用、`secondary_bot_target` 可指定推播群組（留空跟隨主推播群組；可為官方群組 ID、bridge mid 或只有副帳號加入的群組）；`secondary_bot_url` 僅在未設定 `SECONDARY_BOT_URL` 時可由後台設定。
  - 管理員 API：`GET /api/secondary-bot/status`、`PATCH /api/secondary-bot/settings`，以及代理端點 `POST login-qr`（可用 `?force=1`）、`GET poll-status`、`GET groups`、`POST logout`、`POST trigger`、`POST send`、`POST unsend`（皆須管理員權限；`/api/secondary-bot/*` 回應一律 `Cache-Control: no-store`；設定變更、發起掃碼登入與登出會寫入 `audit_logs`，僅記錄欄位名稱與非敏感狀態）。
- **每日推播整合**：副帳號已啟用且橋接就緒時，Cron 每日提醒與管理後台「現在發到群組」都優先透過副帳號發送課表指令；副帳號未啟用、未就緒、目標無法對映或觸發失敗時，退回官方 LINE 推播。呼叫橋接服務前，Worker 會先用 D1 `line_groups` 把官方 `C…` 群組 ID 對映成群組名稱（因 Render 橋接服務無法直接解析官方群組 ID），對映不到時上述提醒流程直接走官方推播；bridge mid（例如小寫 `c…`）或暱稱則原樣傳給橋接服務。若明確推播目標是只有副帳號加入的 bridge mid，官方帳號無法送達該群組，因此副帳號未就緒或失敗時不會把 bridge mid 當官方 recipient，而是回傳 `400 SECONDARY_ONLY_TARGET` 明確錯誤（Cron 未指定目標時仍依設定退回官方 `line_group_id`）。此退回機制僅適用於每日提醒與手動推播；`/api/secondary-bot/trigger`、`/send` 等副帳號測試端點會將官方 ID 對映成名稱後呼叫橋接服務，對映不到或橋接失敗時直接回傳錯誤，不會自動改用官方帳號。若 D1 `line_group_id` 本身誤設為 bridge mid，官方 fallback 也會拒絕送出並回 `400 SECONDARY_ONLY_TARGET`。推播頁的官方與 bridge 群組合併、同名對應（同名群組以官方群組 ID 為準）與目標解析由 `shared/adminGroups.ts` 提供；後端 bridge 目標名稱對映仍由 `worker/src/services/bridgeTarget.ts` 處理。
- **管理後台**：`/admin` 的「副帳號」分區提供狀態檢視、掃碼登入 QR Code、橋接設定、測試發課表指令、測試 @標記與登出。推播頁的群組選單會合併官方 `line_groups` 與副帳號 bridge `/groups`，同名群組以官方群組 ID 為準；只有副帳號加入的群組也會列在選單中，選取後只寫入 `secondary_bot_target`（班級群組／登入 gate `line_group_id` 不變）。登入權限說明會依實際 `line_group_id` 顯示目前開放的群組。推播頁與副帳號頁的群組清單都會每 30 秒、回到頁面或視窗 focus 時自動更新。

### 裝置槽與 instance lease（永續操作）

- **固定裝置槽**：橋接服務固定以 Android 追加裝置（`ANDROIDSECONDARY`）登入，已移除裝置輪換；請勿修改裝置槽，也不要短時間內重複重新掃碼。
- **掃碼一次、長期重用**：掃碼成功後，access token、refresh token、cert 與 device 都會持久化（D1 `bridge_settings` 的 `secondary_bot_token`）並持續重用；只有工作階段被 LINE 撤銷（含被主裝置踢除）、裝置久未使用自然登出，或偵測到舊版裝置憑證（需遷移至固定槽）時，才需要人工重新掃碼一次。
- **instance lease（部署重疊保護）**：橋接服務在 D1 `bridge_settings` 維護 `secondary_bot_instance_lease`（TTL 60 秒、每 20 秒續期），確保 Render 零停機部署時新舊 instance 重疊也不會有兩個 instance 同時輪替同一組 refresh token。租約的取得、續期與釋放由 Worker 以原子條件更新完成（只有空值、已過期或同一 owner 才能寫入；否則回 `409 LEASE_CONFLICT`），避免兩個 instance 同時自認持有。舊 instance 收到 `SIGTERM` 時會停止續租、等待進行中的請求與憑證寫入完成後才釋放租約；若期限內仍有請求未完成，則不釋放租約也不關閉 SQLite，改由 60 秒 TTL 到期。新 instance 在租約仍由他方持有時會先跳過自動還原，並持續重試取得租約（最長 2 分鐘），不會同時輪替 token。
- **風控與登出代碼**：`ABUSE_BLOCK`／`BANNED`／`EXCESSIVE_ACCESS` 等風控限制代碼會停止所有自動化並套用 24 小時掃碼冷卻；`NOT_AUTHORIZED_DEVICE`／`V3_TOKEN_CLIENT_LOGGED_OUT` 則是裝置工作階段失效，不是帳號被封鎖。
- **自然的裝置登出**：Android 追加裝置仍可能被 LINE 在長時間後自然登出（使用者回報約 2 個月），屬正常現象，重新掃碼一次即可。
- **零風險替代方案**：官方 LINE 官方帳號（LINE Official Account）＋ Messaging API 是沒有這類風險的替代方案，代價是無法讀取既有的歷史訊息與私人聊天。

---

## 金鑰外洩更換程序

1. **立即輪替高權限密鑰與橋接權杖**：透過 `npx wrangler secret put` 重新產生並覆寫 `SESSION_SECRET`（使所有既有登入 Session 與點歌 QR 簽章立即失效）、`ADMIN_KEY`、`LINE_CHANNEL_SECRET` 與 `SECONDARY_BOT_TOKEN`（若使用副帳號橋接，需同步更新 Render／橋接端的 `SECONDARY_BOT_BRIDGE_TOKEN` 與 `BRIDGE_REMOTE_SETTINGS_TOKEN`）。
2. **撤銷教室講台通行碼**：若懷疑教室講台通行碼外洩，請於 `/slides/admin/` 撤銷所有作用中的 `classroom_access_keys`（或於 D1 標記 `revoked_at`），使舊通行碼立即無法存取講台與點歌播放控制。
3. **更新第三方服務憑證**：於 LINE Developers Console 重新發行 `LINE_CHANNEL_ACCESS_TOKEN`，於 Google AI Studio 重新發行 `GEMINI_API_KEY`，於 Google Cloud Console 重新發行 `YT_API_KEY`、`GOOGLE_OAUTH_CLIENT_ID`／`GOOGLE_OAUTH_CLIENT_SECRET`（若有使用），並於 Cloudflare Turnstile 更新 `CLOUDFLARE_TURNSTILE_SECRET_KEY`，各自執行 `npx wrangler secret put <KEY>`。
4. **驗證服務**：確認 LINE Webhook 驗簽正常、管理員重新登入成功、Mo AI 助理可正常驗證與解析、點歌搜尋與副帳號橋接（若有啟用）皆正常運作。
