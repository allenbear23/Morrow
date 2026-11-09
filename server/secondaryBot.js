/**
 * 副機器人 (Secondary LINE Bot / Automation Bridge Client)
 * 原生內嵌於 SmartReminder 服務中，採用純 Node.js LINE 協定函式庫 (@evex-dev/linejs)
 * 記憶體佔用小於 50MB，免 Docker、免額外 Render 服務、免開啟本機電腦。
 * 支援手機瀏覽器掃碼登入、自動保存 Token，重啟或休眠喚醒自動重連。
 */
const { getSetting, setSetting } = require('./config');
const db = require('./db');
const QRCode = require('qrcode');

let client = null;
let currentProfile = null;
let qrStatus = {
  status: 'idle', // 'idle' | 'initializing' | 'waiting_scan' | 'waiting_pin' | 'logged_in' | 'error'
  url: null,
  qrDataUrl: null,
  pin: null,
  error: null,
  updatedAt: null
};
let isLoggingIn = false;

/**
 * 伺服器啟動時自動嘗試以持久化 Token 登入
 */
async function initSecondaryBot() {
  try {
    const savedToken = (await getSetting('secondary_bot_token')) || process.env.SECONDARY_BOT_TOKEN;
    if (!savedToken || !savedToken.trim()) {
      console.log('[SecondaryBot] 尚未設定副機器人 Token，處於待掃碼狀態');
      return;
    }

    console.log('[SecondaryBot] 發現副機器人持久化 Token，正在嘗試直接登入...');
    const { loginWithAuthToken } = await import('@evex-dev/linejs');
    client = await loginWithAuthToken(savedToken.trim());
    currentProfile = await client.getMyProfile();
    qrStatus = {
      status: 'logged_in',
      url: null,
      qrDataUrl: null,
      pin: null,
      error: null,
      updatedAt: new Date().toISOString()
    };
    console.log(`[SecondaryBot] 自動登入成功！副帳號: ${currentProfile.displayName} (MID: ${currentProfile.mid})`);
  } catch (err) {
    console.warn('[SecondaryBot] Token 登入失效或過期，請重新掃碼登入:', err.message);
    qrStatus.status = 'idle';
    qrStatus.error = err.message;
  }
}

/**
 * 取得當前副機器人狀態
 */
async function checkSecondaryBotStatus() {
  return {
    online: qrStatus.status === 'logged_in',
    status: qrStatus.status === 'logged_in' ? 'online' : 'offline',
    login_status: qrStatus.status,
    connectedClients: qrStatus.status === 'logged_in' ? 1 : 0,
    user: currentProfile ? { displayName: currentProfile.displayName, mid: currentProfile.mid } : null,
    error: qrStatus.error,
    embedded: true
  };
}

/**
 * 取得或啟動 QR Code 登入流程
 * @param {boolean} force 是否強制重新產生 QR Code
 */
async function startSecondaryBotQrLogin(force = false) {
  if (qrStatus.status === 'logged_in' && !force) {
    return {
      status: 'logged_in',
      user: currentProfile ? { displayName: currentProfile.displayName, mid: currentProfile.mid } : null
    };
  }

  // 若已經在等待掃碼或輸入 PIN 且時間在 90 秒內，直接回傳當前狀態
  const now = Date.now();
  const lastUpdate = qrStatus.updatedAt ? new Date(qrStatus.updatedAt).getTime() : 0;
  if (!force && isLoggingIn && (now - lastUpdate < 90000) && (qrStatus.status === 'waiting_scan' || qrStatus.status === 'waiting_pin')) {
    return {
      status: qrStatus.status,
      url: qrStatus.url,
      qrDataUrl: qrStatus.qrDataUrl,
      pin: qrStatus.pin
    };
  }

  // 啟動新的 QR Code 流程
  isLoggingIn = true;
  qrStatus.status = 'initializing';
  qrStatus.url = null;
  qrStatus.qrDataUrl = null;
  qrStatus.pin = null;
  qrStatus.error = null;
  qrStatus.updatedAt = new Date().toISOString();

  try {
    const { loginWithQR } = await import('@evex-dev/linejs');

    // 異步執行登入過程，不阻塞 HTTP 請求
    loginWithQR({
      onReceiveQRUrl: async (url) => {
        try {
          qrStatus.url = url;
          qrStatus.qrDataUrl = await QRCode.toDataURL(url, { width: 300, margin: 2 });
          qrStatus.status = 'waiting_scan';
          qrStatus.updatedAt = new Date().toISOString();
          console.log('[SecondaryBot] 新 QR Code 已生成，等待手機 LINE 掃描...');
        } catch (qrErr) {
          console.error('[SecondaryBot] QR 生成 DataURL 錯誤:', qrErr.message);
        }
      },
      onPincodeRequest: (pin) => {
        qrStatus.pin = pin;
        qrStatus.status = 'waiting_pin';
        qrStatus.updatedAt = new Date().toISOString();
        console.log(`[SecondaryBot] 請在手機 LINE 填入驗證碼: [ ${pin} ]`);
      }
    }).then(async (loggedClient) => {
      client = loggedClient;
      isLoggingIn = false;
      currentProfile = await client.getMyProfile().catch(() => null);
      
      const token = client.base?.authToken || client.authToken;
      if (token) {
        await setSetting('secondary_bot_token', token);
        console.log('[SecondaryBot] 登入成功，Token 已保存至 settings 資料庫');
      }

      qrStatus = {
        status: 'logged_in',
        url: null,
        qrDataUrl: null,
        pin: null,
        error: null,
        updatedAt: new Date().toISOString()
      };
      console.log(`[SecondaryBot] 副機器人已上線！使用者: ${currentProfile ? currentProfile.displayName : '未知'}`);
    }).catch(err => {
      isLoggingIn = false;
      qrStatus.status = 'error';
      qrStatus.error = err.message || String(err);
      console.error('[SecondaryBot] 登入過程失敗:', err.message);
    });

    // 稍候 500ms 讓 onReceiveQRUrl 盡快觸發
    await new Promise(r => setTimeout(r, 600));

    return {
      status: qrStatus.status,
      url: qrStatus.url,
      qrDataUrl: qrStatus.qrDataUrl,
      pin: qrStatus.pin,
      error: qrStatus.error
    };
  } catch (err) {
    isLoggingIn = false;
    qrStatus.status = 'error';
    qrStatus.error = err.message;
    throw err;
  }
}

/**
 * 取得當前 QR 登入狀態 (輪詢用)
 */
async function getSecondaryBotQrStatus() {
  return {
    status: qrStatus.status,
    url: qrStatus.url,
    qrDataUrl: qrStatus.qrDataUrl,
    pin: qrStatus.pin,
    error: qrStatus.error,
    user: currentProfile ? { displayName: currentProfile.displayName, mid: currentProfile.mid } : null
  };
}

/**
 * 登出副機器人
 */
async function logoutSecondaryBot() {
  client = null;
  currentProfile = null;
  isLoggingIn = false;
  qrStatus = {
    status: 'idle',
    url: null,
    qrDataUrl: null,
    pin: null,
    error: null,
    updatedAt: new Date().toISOString()
  };
  await setSetting('secondary_bot_token', '');
  return { success: true };
}

/**
 * 呼叫副機器人發送一則訊息到指定群組/聯絡人
 * @param {string} target 目標群組名稱或 MID (例如 "高二10班")
 * @param {string} message 要發送的訊息文字
 */
async function sendViaSecondaryBot(target, message) {
  const cleanTarget = String(target || '').trim();
  const cleanMsg = String(message || '').trim();

  if (!cleanTarget) throw new Error('未提供副機器人發送目標 (群組名稱)');
  if (!cleanMsg) throw new Error('未提供副機器人發送內容');

  if (!client || qrStatus.status !== 'logged_in') {
    throw new Error('副機器人尚未登入，請先於管理後台點選「手機掃碼登入副帳號」完成登入。');
  }

  console.log(`[SecondaryBot] 正在搜尋目標群組: "${cleanTarget}"...`);
  const chats = await client.fetchJoinedChats();

  // 1. 完全比對名稱
  let targetChat = chats.find(c => (c.name || c.extra?.groupName) === cleanTarget);
  // 2. 部分包含比對
  if (!targetChat) {
    targetChat = chats.find(c => ((c.name || c.extra?.groupName) || '').includes(cleanTarget));
  }
  // 3. MID 比對
  if (!targetChat) {
    targetChat = chats.find(c => c.mid === cleanTarget);
  }

  if (!targetChat) {
    const chatNames = chats.map(c => c.name || c.extra?.groupName).filter(Boolean);
    throw new Error(`副帳號尚未加入名稱為「${cleanTarget}」的群組。副帳號目前所在群組有: [${chatNames.join(', ') || '無'}]`);
  }

  console.log(`[SecondaryBot] 找到群組: "${targetChat.name || targetChat.mid}"，正在發送訊息...`);
  await targetChat.sendMessage(cleanMsg);
  console.log(`[SecondaryBot] 發送成功: "${cleanMsg}" -> "${targetChat.name || targetChat.mid}"`);

  return {
    success: true,
    chatId: targetChat.mid,
    chatName: targetChat.name || targetChat.extra?.groupName,
    message: cleanMsg
  };
}

/**
 * 觸發主機器人回覆課表：
 * 讓副機器人在群組中發送指令 (如 "/課表")，主機器人 Webhook 收到後會用 ReplyToken 免費回傳課表卡片
 */
async function triggerScheduleViaSecondaryBot() {
  const isEnabled = (await getSetting('secondary_bot_enabled')) === '1';
  if (!isEnabled) {
    return { skipped: true, reason: 'secondary_bot_disabled' };
  }

  let target = (await getSetting('secondary_bot_target')) || '';
  if (!target) {
    const defaultGroup = await db.get('SELECT group_name FROM line_groups WHERE group_name IS NOT NULL ORDER BY updated_at DESC LIMIT 1');
    if (defaultGroup && defaultGroup.group_name) {
      target = defaultGroup.group_name;
    }
  }

  if (!target) {
    throw new Error('未設定副機器人發送目標群組名稱，請在管理後台「副機器人設定」中填寫群組名稱');
  }

  console.log(`[SecondaryBot] 觸發課表：正在透過副帳號向群組「${target}」發送 "/課表"...`);
  const result = await sendViaSecondaryBot(target, '/課表');
  return {
    success: true,
    target,
    result
  };
}

module.exports = {
  initSecondaryBot,
  checkSecondaryBotStatus,
  startSecondaryBotQrLogin,
  getSecondaryBotQrStatus,
  logoutSecondaryBot,
  sendViaSecondaryBot,
  triggerScheduleViaSecondaryBot
};
