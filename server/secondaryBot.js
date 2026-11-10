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
let initPromise = null;

async function initSecondaryBot() {
  if (initPromise) return initPromise;
  initPromise = (async () => {
    try {
      const savedToken = (await getSetting('secondary_bot_token')) || process.env.SECONDARY_BOT_TOKEN;
      if (!savedToken || !savedToken.trim()) {
        console.log('[SecondaryBot] 尚未設定副機器人 Token，處於待掃碼狀態');
        return;
      }

      console.log('[SecondaryBot] 發現副機器人持久化 Token，正在嘗試直接登入...');
      const { loginWithAuthToken } = await import('@evex-dev/linejs');
      client = await loginWithAuthToken(savedToken.trim(), { device: 'DESKTOPWIN' });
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
    } finally {
      initPromise = null;
    }
  })();
  return initPromise;
}

/**
 * 取得當前副機器人狀態
 */
async function checkSecondaryBotStatus() {
  // 若尚未登入且未在掃碼中，嘗試從資料庫 Token 自動連線恢復
  if (qrStatus.status !== 'logged_in' && !isLoggingIn) {
    const savedToken = await getSetting('secondary_bot_token');
    if (savedToken && savedToken.trim()) {
      await initSecondaryBot();
    }
  }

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

    // 建立條碼回呼 Promise
    let resolveQr;
    const qrReceivedPromise = new Promise(resolve => {
      resolveQr = resolve;
    });

    // 異步執行登入過程，不阻塞後續登入判定
    loginWithQR({
      onReceiveQRUrl: async (url) => {
        try {
          qrStatus.url = url;
          qrStatus.qrDataUrl = await QRCode.toDataURL(url, { width: 260, margin: 1 });
          qrStatus.status = 'waiting_scan';
          qrStatus.updatedAt = new Date().toISOString();
          console.log('[SecondaryBot] 新 QR Code 已生成，等待手機 LINE 掃描...');
          if (resolveQr) resolveQr(qrStatus);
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
    }, { device: 'DESKTOPWIN' }).then(async (loggedClient) => {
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
      if (resolveQr) resolveQr(qrStatus);
    });

    // 等待 QR Code 產生 (最多等 4.5 秒)，確保 API 回應時已帶有條碼圖片
    await Promise.race([
      qrReceivedPromise,
      new Promise(r => setTimeout(r, 4500))
    ]);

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

// 記憶體防重複發送防抖鎖 (避免 4 秒內重複送出相同訊息)
let lastSentSecBotTime = 0;
let lastSentSecBotKey = '';

/**
 * 收回副帳號發送之訊息 (Unsend Message)
 * @param {string} messageId LINE 訊息 ID
 */
async function unsendSecondaryBotMessage(messageId) {
  if (!client || !messageId) return false;
  try {
    const seq = await client.base.getReqseq();
    await client.base.talk.unsendMessage({
      seq,
      messageId: String(messageId)
    });
    console.log(`[SecondaryBot] 已成功收回訊息 (ID: ${messageId})`);
    return true;
  } catch (err) {
    console.warn(`[SecondaryBot] 收回訊息失敗 (ID: ${messageId}):`, err.message);
    return false;
  }
}

/**
 * 呼叫副機器人發送一則訊息到指定群組/聯絡人
 * @param {string} target 目標群組名稱或 MID (例如 "高二10班")
 * @param {string} message 要發送的訊息文字
 * @param {Object} options 選項：可帶入 mentions (標記清單), unsendAfterMs (幾毫秒後自動收回)
 */
async function sendViaSecondaryBot(target, message, options = {}) {
  const cleanTarget = String(target || '').trim();
  const cleanMsg = String(message || '').trim();

  if (!cleanTarget) throw new Error('未提供副帳號發送目標 (群組名稱或 ID)');
  if (!cleanMsg) throw new Error('未提供發送內容');

  // 防短時間重複發送（連點或重試）
  const sendKey = `${cleanTarget}::${cleanMsg}`;
  const now = Date.now();
  if (now - lastSentSecBotTime < 4000 && lastSentSecBotKey === sendKey) {
    console.warn(`[SecondaryBot] 4 秒內偵測到重複發送請求 (${sendKey})，自動略過重複發送`);
    return {
      success: true,
      deduplicated: true,
      message: cleanMsg
    };
  }

  // 若記憶體內客戶端不存在但有持久化 Token，自動嘗試恢復登入態
  if (!client || qrStatus.status !== 'logged_in') {
    const savedToken = (await getSetting('secondary_bot_token')) || process.env.SECONDARY_BOT_TOKEN;
    if (savedToken && savedToken.trim()) {
      try {
        console.log('[SecondaryBot] 記憶體客戶端未就緒，嘗試使用儲存之 Token 自動重連...');
        const { loginWithAuthToken } = await import('@evex-dev/linejs');
        client = await loginWithAuthToken(savedToken.trim(), { device: 'DESKTOPWIN' });
        currentProfile = await client.getMyProfile();
        qrStatus.status = 'logged_in';
        qrStatus.error = null;
      } catch (authErr) {
        throw new Error('副帳號登入態已過期，請於管理後台重新掃碼登入');
      }
    } else {
      throw new Error('副帳號尚未登入，請先於管理後台點選「掃碼登入副帳號」完成登入。');
    }
  }

  console.log(`[SecondaryBot] 正在搜尋目標群組: "${cleanTarget}"...`);
  const chats = await client.fetchJoinedChats();

  const targetLower = cleanTarget.toLowerCase();
  // 1. 完全比對名稱或 MID
  let targetChat = chats.find(c => {
    const name = c.name || c.raw?.chatName;
    return name === cleanTarget || c.mid === cleanTarget;
  });
  // 2. 不分大小寫比對
  if (!targetChat) {
    targetChat = chats.find(c => {
      const name = (c.name || c.raw?.chatName || '').toLowerCase();
      return name === targetLower || (c.mid && c.mid.toLowerCase() === targetLower);
    });
  }
  // 3. 部分包含比對
  if (!targetChat) {
    targetChat = chats.find(c => {
      const name = (c.name || c.raw?.chatName || '').toLowerCase();
      return name.includes(targetLower) || targetLower.includes(name);
    });
  }
  // 4. 若目標為 MID 且在清單中未找到，嘗試直接 getChat
  if (!targetChat && (cleanTarget.startsWith('c') || cleanTarget.startsWith('u') || cleanTarget.startsWith('r'))) {
    try {
      targetChat = await client.getChat(cleanTarget);
    } catch (e) {}
  }

  if (!targetChat) {
    const chatNames = chats.map(c => c.name || c.raw?.chatName).filter(Boolean);
    throw new Error(`副帳號尚未加入名稱為「${cleanTarget}」的群組。副帳號目前所在群組有: [${chatNames.join('、') || '無'}]`);
  }

  // 構造官方 Mention 標註 metadata
  let contentMetadata = undefined;
  if (Array.isArray(options.mentions) && options.mentions.length > 0) {
    let groupContacts = [];
    try {
      const chatInfo = await client.base.talk.getChats({ chatMids: [targetChat.mid], withMembers: true });
      const rawMids = chatInfo.chats?.[0]?.extra?.groupExtra?.memberMids;
      if (rawMids && typeof rawMids === 'object') {
        const mids = Object.keys(rawMids);
        if (mids.length > 0) {
          groupContacts = await client.base.talk.getContacts({ mids });
        }
      }
    } catch (e) {
      console.warn('[SecondaryBot] 取得群組成員聯絡資訊略過:', e.message);
    }

    const mentionees = [];
    for (const m of options.mentions) {
      if (m.all) {
        mentionees.push({ S: String(m.start || 0), E: String(m.end || 4), A: "1" });
      } else {
        let matchedMid = null;
        const targetMid = String(m.mid || '').trim().toLowerCase();
        const targetName = String(m.name || options.mentionName || '').trim();

        // 1. 若傳入之 MID 正好在群組成員中
        if (targetMid && groupContacts.some(c => c.mid?.toLowerCase() === targetMid)) {
          matchedMid = targetMid;
        }

        // 2. 若傳入的是 LIFF 虛擬 ID，或未直接比對到 MID，則以名稱智慧比對群組成員真實 MID
        if (!matchedMid && targetName && groupContacts.length > 0) {
          const cleanTargetName = targetName.replace(/^[0-9\s號]+/, '').trim();
          let found = groupContacts.find(c => c.displayName?.trim() === cleanTargetName || c.displayName?.trim() === targetName);
          if (!found) {
            found = groupContacts.find(c => c.displayName?.includes(cleanTargetName) || cleanTargetName.includes(c.displayName));
          }
          if (found) {
            matchedMid = found.mid.toLowerCase();
            console.log(`[SecondaryBot] 成功智慧比對到成員「${targetName}」之真實群組 MID: ${matchedMid} (${found.displayName})`);
          }
        }

        // 若成功找到真實群組 MID，檢查並自動校準 S/E 偏移量（必須以 @ 開頭，防止 LINE Thrift 伺服器拒絕並拋出 invalid mention）
        if (matchedMid) {
          let s = Number(m.start);
          let e = Number(m.end);
          if (isNaN(s) || isNaN(e) || s < 0 || e <= s || !message.slice(s, e).startsWith('@')) {
            const cleanName = targetName.replace(/^[0-9\s號]+/, '').trim();
            const searchCandidates = [
              `@${targetName}`,
              `@${cleanName}`,
              '@'
            ];
            let foundIdx = -1;
            let tagLen = 0;
            for (const cand of searchCandidates) {
              if (!cand || cand === '@') continue;
              const idx = message.indexOf(cand);
              if (idx !== -1) {
                foundIdx = idx;
                tagLen = cand.length;
                break;
              }
            }
            if (foundIdx !== -1) {
              s = foundIdx;
              e = foundIdx + tagLen;
            }
          }

          // 只有當切片確實以 @ 開頭時才構造 metadata
          if (s >= 0 && e > s && message.slice(s, e).startsWith('@')) {
            mentionees.push({ S: String(s), E: String(e), M: matchedMid });
          } else {
            console.warn(`[SecondaryBot] 標記區間 [${s}, ${e}) 未以 @ 開頭，略過 MENTION metadata 防護崩潰`);
          }
        } else {
          console.warn(`[SecondaryBot] 無法在群組中比對到成員「${targetName || targetMid}」，保留純文字標註`);
        }
      }
    }

    if (mentionees.length > 0) {
      contentMetadata = {
        MENTION: JSON.stringify({ MENTIONEES: mentionees })
      };
    }
  }

  console.log(`[SecondaryBot] 找到群組: "${targetChat.name || targetChat.mid}"，直接發送訊息一次...`);
  // 直接以底層 talk.sendMessage 發送純文字與標註
  const sent = await client.base.talk.sendMessage({
    to: targetChat.mid,
    text: cleanMsg,
    e2ee: false,
    contentMetadata
  });

  lastSentSecBotTime = Date.now();
  lastSentSecBotKey = sendKey;
  const msgId = sent && sent.id;
  console.log(`[SecondaryBot] 發送成功 (ID: ${msgId || '未知'}): "${cleanMsg}" -> "${targetChat.name || targetChat.mid}"`);

  // 若指定 unsendAfterMs，於指定延遲後自動收回訊息
  if (options.unsendAfterMs && msgId) {
    const delay = parseInt(options.unsendAfterMs, 10) || 2500;
    setTimeout(() => {
      unsendSecondaryBotMessage(msgId).catch(() => {});
    }, delay);
  }

  return {
    success: true,
    messageId: msgId,
    chatId: targetChat.mid,
    chatName: targetChat.name || targetChat.raw?.chatName,
    message: cleanMsg
  };
}

/**
 * 觸發主機器人回覆課表：
 * 讓副機器人在群組中發送指令 (如 "/課表")，主機器人 Webhook 收到後會用 ReplyToken 免費回傳課表卡片
 * 發送後自動收回觸發訊息，保持群組版面乾淨。
 * @param {Object|string} options 可包含 { target, force, unsend, unsendAfterMs } 或直接為 target 字串
 */
async function triggerScheduleViaSecondaryBot(options = {}) {
  const force = typeof options === 'boolean' ? options : !!(options && options.force);
  const explicitTarget = typeof options === 'string' ? options : (options && options.target);

  const isEnabled = (await getSetting('secondary_bot_enabled')) === '1';
  if (!isEnabled && !force) {
    return { skipped: true, reason: 'secondary_bot_disabled' };
  }

  let target = String(explicitTarget || '').trim();
  if (!target) {
    target = (await getSetting('secondary_bot_target')) || '';
  }
  if (!target) {
    target = (await getSetting('line_group_id')) || '';
  }
  if (!target) {
    const defaultGroup = await db.get('SELECT group_name, group_id FROM line_groups WHERE (group_name IS NOT NULL OR group_id IS NOT NULL) ORDER BY updated_at DESC LIMIT 1');
    if (defaultGroup) {
      target = defaultGroup.group_name || defaultGroup.group_id;
    }
  }

  if (!target) {
    throw new Error('未設定副帳號發送目標群組，請在「副帳號自動推播設定」輸入目標群組名稱或 ID');
  }

  // 預設發送後 2.5 秒自動收回指令訊息
  const shouldUnsend = options.unsend !== false;
  const unsendAfterMs = shouldUnsend ? (options.unsendAfterMs || 2500) : null;

  console.log(`[SecondaryBot] 觸發課表：正在透過副帳號向「${target}」發送 "/課表" (自動收回: ${shouldUnsend ? unsendAfterMs + 'ms' : '否'})...`);
  const result = await sendViaSecondaryBot(target, '/課表', { unsendAfterMs });
  return {
    success: true,
    target,
    unsendAfterMs,
    result
  };
}

/**
 * 取得副帳號目前加入的所有群組清單
 */
async function getSecondaryBotJoinedGroups() {
  if (!client || qrStatus.status !== 'logged_in') {
    const savedToken = (await getSetting('secondary_bot_token')) || process.env.SECONDARY_BOT_TOKEN;
    if (savedToken && savedToken.trim()) {
      try {
        const { loginWithAuthToken } = await import('@evex-dev/linejs');
        client = await loginWithAuthToken(savedToken.trim(), { device: 'DESKTOPWIN' });
        currentProfile = await client.getMyProfile();
        qrStatus.status = 'logged_in';
        qrStatus.error = null;
      } catch (authErr) {
        throw new Error('副帳號尚未登入或登入態已過期，請先掃碼登入');
      }
    } else {
      throw new Error('副帳號尚未登入，請先掃碼登入');
    }
  }

  const chats = await client.fetchJoinedChats();
  return chats.map(c => ({
    id: c.mid,
    name: c.name || c.raw?.chatName || c.mid
  })).filter(g => Boolean(g.id && g.name));
}

module.exports = {
  initSecondaryBot,
  checkSecondaryBotStatus,
  startSecondaryBotQrLogin,
  getSecondaryBotQrStatus,
  logoutSecondaryBot,
  sendViaSecondaryBot,
  triggerScheduleViaSecondaryBot,
  getSecondaryBotJoinedGroups,
  unsendSecondaryBotMessage
};
