# 智慧課表行事曆與 LINE 自動提醒系統 (Smart Reminder)

一個以週課表為介面的智慧行事曆系統，支援可視化課程管理，並於每日下午自動將「明日課表」推播至指定的 LINE 群組。

---

## 系統功能

1. **視覺化週課表**：
   - 橫軸以星期一至星期日排列，並清楚標示「今天」與「明日推播日」。
   - 縱軸涵蓋 08:00 至 21:00 時段，支援學校常見節次（第 1 ~ 12 節）快捷設定。
   - 支援「週課表格」與「清單日程」雙重視圖自由切換。
2. **直覺化編輯**：
   - 點擊任意時段即可新增或修改課程名稱、時間、教室、講師、自訂顏色與備註。
   - 資料自動持久化於本地 SQLite 資料庫 (`server/database.sqlite`)。
3. **每日自動推播排程**：
   - 預設每日下午（例如 17:00 或 18:00，可在介面上隨時自訂）自動撈取次日行程。
   - 自動透過 LINE Messaging API 發送精美卡片（Flex Message）或純文字通知至指定群組。
4. **即時預覽與手動測試**：
   - 提供「明日推播預覽」彈窗，可直接查看明日將被推播的完整格式。
   - 附有「立即發送測試訊息到 LINE」按鈕，方便即時驗證 Token 與 Group ID 設定。

---

## 啟動說明

### 1. 啟動整合伺服器 (包含後端 API 與前端 UI)
```bash
npm start
```
伺服器將在 `http://localhost:3001` 運行，瀏覽器打開此網址即可開始使用。

### 2. 開發模式 (熱重載)
若欲修改前端介面並即時預覽：
```bash
# 終端機 1：啟動後端伺服器
npm run dev

# 終端機 2：啟動前端開發伺服器
npm run client
```
前端開發網址為 `http://localhost:5173`（API 請求會自動代理至 3001 埠）。

---

## LINE Bot 設定指引

1. 前往 [LINE Developers Console](https://developers.line.biz/) 並登入。
2. 建立或選擇現有的 **Provider**，並建立一個 **Messaging API** Channel。
3. 在 Channel 的 **Messaging API** 頁籤中：
   - 產生並複製 **Channel access token (long-lived)**。
4. 將建立的 LINE Bot 邀請加入您的目標 LINE 群組。
5. 取得群組的 **Group ID**：
   - 當 LINE Bot 加入群組或收到訊息時，若設定 Webhook URL 為您的伺服器網址，系統會自動在「LINE 設定」面板中顯示最近偵測到的 Group ID。
   - 亦可直接在網頁右上角點擊 **「LINE 設定」**，將 Token 與 Group ID 填入並儲存。
6. 點擊 **「明日推播預覽」** 裡面的 **「立即發送測試訊息到 LINE」**，即可確認群組是否成功收到訊息。
