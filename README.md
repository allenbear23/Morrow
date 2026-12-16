# Morrow（智慧課表提醒）

給一個班級使用的課表與課堂事項系統：網頁上管理週課表與待辦，LINE 機器人「Mo」在班級群組裡回答課表問題、登記課堂事項，並在平日定時推播「明日課表」。

---

## 功能

- **週課表與課堂事項**：週課表格與清單兩種檢視，課堂事項（考試、作業、帶東西等）可在網頁新增與確認。
- **LINE 機器人（Mo）**：在班級官方群組中，以 `@Mo 課表` 或 `/課表` 查詢明日課表；`@Mo` 加上自然語言可詢問課表、新增或刪除課堂事項（由 Gemini 解析，新增前會先出確認卡片）。只有系統管理員能更改推播目標群組。
- **每日推播**：週一至週五在設定的時間（預設 18:00，時區 Asia/Taipei）把明日課表以卡片推播到指定群組，可附上明日天氣；週末與國定假日不推播。
- **座號提醒**：依座號做值日輪替，支援依序、隨機、循環抽籤、固定分組每週輪替，可用 AI 以自然語言建立規則，並在 LINE 中 @ 該座號的使用者。
- **貢獻分數與排行榜**：班級成員透過 AI 登記事項會累積分數（考試 +3、作業或帶東西 +2、其他 +1）。
- **管理後台**（`/admin`）：管理使用者與管理員、推播設定、座號提醒、LINE 推播額度與紀錄、副帳號。
- **副帳號**：以掃 QR Code 登入的第二個 LINE 帳號（`@evex-dev/linejs`），用來觸發機器人免額度回覆課表；登入憑證由系統存入資料庫並自動續期。
- 登入方式：LINE 登入（LIFF）；管理員另可用 `ADMIN_KEY` 登入。AI 解析課堂事項時需通過 Cloudflare Turnstile 人機驗證。

## 專案結構

| 路徑 | 內容 |
|---|---|
| `server/` | Express 後端：API、LINE Webhook、排程、AI 解析、資料庫（`db.js`） |
| `web/` | 前端（Next.js 靜態匯出，只做手機版）；`npm run build` 產生 `web/out`，由伺服器託管 |
| `tests/` | 測試（Node 內建 `node:test`） |
| `supabase.sql` | Supabase 資料表結構（伺服器啟動時也會自動建立缺少的資料表） |
| `video/` | 宣傳影片（Remotion），與伺服器無關 |
| `render.yaml` | Render 部署設定 |

資料庫：設定了 `DATABASE_URL` 就使用 Supabase Postgres；沒有設定則使用本機 SQLite（`server/database.sqlite`），僅供本機開發與測試。

---

## 本機執行

需要 Node.js 22。

```bash
npm install
npm run build            # 建置前端到 web/out
cp .env.example .env     # 然後依 .env 內的說明填入需要的值
npm start                # 伺服器在 http://localhost:3001
```

- 沒填 `DATABASE_URL` 時使用本機 SQLite，不會連到正式資料庫。
- 要登入管理後台，需在 `.env` 設定 `ADMIN_KEY`，再用它登入。
- LINE 與 AI 相關功能需要對應的環境變數（見下表）；沒設定的功能會停用或回報未設定。
- 執行測試：`node --test "tests/*.test.js"`。
- 改了前端後執行 `npm run build`，再用 `npm start` 在 `http://localhost:3001` 看整個網站；`npm run web` 只開前端（網址 `http://localhost:3000`，沒有 API）。
- 前端照 Vega 設計規範；`/admin` 只有管理員打得開。

## 部署到 Render

1. 在 Render 以這個 repository 建立 Web Service（可直接使用 `render.yaml` 的 Blueprint）；建置指令 `npm ci && npm run build`，啟動指令 `npm start`，健康檢查路徑 `/`。
2. 在服務的 **Environment** 填入下方表格中標示「機敏」與必要的環境變數。`render.yaml` 內 `sync: false` 的項目不會從檔案帶值，必須在 Render 後台自行填寫。
3. 到 LINE Developers Console，把 Messaging API 的 Webhook URL 設為 `https://<你的網址>/api/webhook` 並啟用。
4. 把機器人加入班級群組，在管理後台選擇推播目標群組。

四個憑證 `LINE_CHANNEL_ACCESS_TOKEN`、`LINE_CHANNEL_SECRET`、`LINE_LIFF_ID`、`GEMINI_API_KEY` **只讀環境變數**：資料庫與網頁設定頁裡即使有這些值也一律忽略，網頁也不能寫入。沒設定時，對應功能（推播、Webhook、AI）會停用。

> **Cloudflare Turnstile 注意**：`CLOUDFLARE_TURNSTILE_SECRET_KEY` 沒設定時，程式會改用 Cloudflare 官方的測試金鑰，這把金鑰會讓**所有**驗證都通過，等於沒有人機驗證。正式環境請在 Cloudflare 後台建立 Turnstile Widget，把 Site Key 與 Secret Key 都填進環境變數。

---

## 環境變數

「機敏」代表外洩會造成風險，只能放環境變數（本機 `.env`、Render Environment），不可寫進程式碼、文件或提交紀錄。

| 變數 | 說明 | 機敏 | 取得位置 |
|---|---|---|---|
| `LINE_CHANNEL_ACCESS_TOKEN` | 機器人推播與回覆用的 Channel access token（僅限環境變數） | 是 | LINE Developers Console > Messaging API 頁籤 |
| `LINE_CHANNEL_SECRET` | Webhook 簽章驗證與授權碼交換（僅限環境變數；未設定時 Webhook 停用） | 是 | LINE Developers Console > Basic settings |
| `LINE_LIFF_ID` | 前端 LINE 登入的 LIFF ID（僅限環境變數） | 否 | LINE Developers Console > LIFF 分頁 |
| `LINE_CHANNEL_ID` | LINE Login 的 Channel ID（純數字） | 否 | LINE Developers Console > Basic settings |
| `LINE_GROUP_ID` | 推播目標群組 ID（C 開頭）；留空則用管理後台選定的群組 | 否 | 機器人入群後由 Webhook 偵測，於管理後台選擇 |
| `LINE_REMIND_TIME` | 每日推播時間 HH:MM（預設 18:00）；留空則用網頁設定 | 否 | 自行決定 |
| `LINE_IS_ACTIVE` | 是否啟用每日推播（1 或 0）；留空則用網頁設定 | 否 | 自行決定 |
| `GEMINI_API_KEY` | Gemini AI 解析課堂事項與座號提醒（僅限環境變數；未設定時 AI 功能停用） | 是 | Google AI Studio |
| `ADMIN_KEY` | 管理員金鑰登入用；未設定則停用此登入方式 | 是 | 自行產生一組長隨機字串 |
| `ADMIN_USER_IDS` | 初始管理員的 LINE User ID，逗號分隔 | 否 | LINE Developers Console 的 Your user ID，或登入後於管理後台查看 |
| `SESSION_SECRET` | 登入 Session 的簽章密鑰；未設定則每次啟動隨機產生，重啟後所有人需重新登入 | 是 | 自行產生一組長隨機字串 |
| `DATABASE_URL` | Supabase Postgres 連線字串（含資料庫密碼）；未設定則用本機 SQLite | 是 | Supabase 專案 > Connect |
| `SUPABASE_URL` | Supabase 專案網址 | 否 | Supabase 專案 > Project Settings > API |
| `SUPABASE_SERVICE_ROLE_KEY` | Supabase service_role 金鑰，可讀寫刪除整個資料庫 | 是 | Supabase 專案 > Project Settings > API |
| `SECONDARY_BOT_TOKEN` | 副帳號登入憑證的備用初始值；通常由管理後台掃碼登入後自動存入資料庫，不必設定 | 是 | 由掃碼登入產生 |
| `SECONDARY_BOT_ENABLED` | 是否啟用副帳號（1 或 0）；留空則用網頁設定 | 否 | 自行決定 |
| `SECONDARY_BOT_TARGET`、`SECONDARY_BOT_URL` | 保留欄位，目前程式不使用 | 否 | 無需設定 |
| `SITE_URL` | 網站對外網址，用於產生連結（預設 `https://smartreminder-cwaw.onrender.com`） | 否 | 換網域時才設定 |
| `WEATHER_ENABLED`、`WEATHER_LOCATION` | 推播是否附天氣、天氣縣市（預設啟用、臺北市） | 否 | 自行決定 |
| `TRUST_CLOUDFLARE` | 設為 1 才採用 Cloudflare 的 `cf-connecting-ip`；僅在服務位於 Cloudflare 之後才設 | 否 | 自行決定（`render.yaml` 設為 1） |
| `CLOUDFLARE_TURNSTILE_SITE_KEY` | Turnstile 人機驗證的 Site Key（公開，會送到瀏覽器） | 否 | Cloudflare 後台 > Turnstile |
| `CLOUDFLARE_TURNSTILE_SECRET_KEY` | Turnstile 的 Secret Key；未設定時改用「永遠通過」的測試金鑰 | 是 | Cloudflare 後台 > Turnstile |
| `PORT` | 伺服器監聽埠（預設 3001；Render 自動提供） | 否 | 通常不用設定 |
| `TZ` | 時區（預設 Asia/Taipei） | 否 | `render.yaml` 已設定 |
| `DB_PATH` | 本機 SQLite 檔案路徑（僅在未設定 `DATABASE_URL` 時使用） | 否 | 通常不用設定 |

另有 `NODE_ENV`、`NODE_VERSION`（`render.yaml` 已設定），不需手動處理。`TURNSTILE_SITE_KEY`、`TURNSTILE_SECRET_KEY` 是上述兩個 Turnstile 變數的舊名稱，程式仍會讀取。

---

## 更換金鑰

金鑰外洩後，依下列順序更換，**新值只放進 Render 的環境變數**（本機則放 `.env`），不要寫進程式碼、文件或提交紀錄。

1. **Supabase service_role 金鑰**（最優先，它能讀寫刪除整個資料庫）：到 Supabase 專案的 Project Settings > API 重新產生，再更新 `SUPABASE_SERVICE_ROLE_KEY`。若連資料庫連線字串也可能外洩，一併重設資料庫密碼並更新 `DATABASE_URL`。
2. **管理員密碼 `ADMIN_KEY`**：產生新的長隨機字串，更新 `ADMIN_KEY`。同時更換 `SESSION_SECRET` 會讓所有已登入的 Session 失效（包含可能已被冒用的管理員登入），所有人需重新登入。
3. **LINE Channel secret `LINE_CHANNEL_SECRET`**：到 LINE Developers Console 的 Basic settings 重新發行，更新 `LINE_CHANNEL_SECRET`。若 Channel access token 也可能外洩，一併重新發行並更新 `LINE_CHANNEL_ACCESS_TOKEN`。
4. 其他曾出現在文件、對話或程式碼中的金鑰（`GEMINI_API_KEY`、`CLOUDFLARE_TURNSTILE_SECRET_KEY` 等）同樣重新產生。
5. 更新 Render 環境變數後重新部署（Render 通常會自動重啟），再確認 LINE Webhook 驗證成功、管理員可登入、AI 功能正常。

之後換任何金鑰都只需要改環境變數這一處。
