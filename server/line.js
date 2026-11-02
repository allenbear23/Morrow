/**
 * LINE Messaging API 推播與 ID Token 驗證模組 (完全無表情符號)
 */
const db = require('./db');

const CATEGORY_META = {
  exam: { label: '考試', color: '#EF4444', textColor: '#DC2626', tagBg: '#FEE2E2' },
  homework: { label: '作業', color: '#F59E0B', textColor: '#D97706', tagBg: '#FEF3C7' },
  bring: { label: '帶東西', color: '#10B981', textColor: '#059669', tagBg: '#D1FAE5' },
  course: { label: '課程', color: '#4F46E5', textColor: '#4338CA', tagBg: '#EEF2FF' },
  other: { label: '其他', color: '#8B5CF6', textColor: '#7C3AED', tagBg: '#EDE9FE' }
};

function decodeJwtPayload(token) {
  try {
    const parts = (token || '').split('.');
    if (parts.length !== 3) return null;
    const base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const json = Buffer.from(base64, 'base64').toString('utf8');
    return JSON.parse(json);
  } catch (e) {
    return null;
  }
}

/**
 * 使用 LINE 官方 verify API 驗證 LIFF ID Token。
 * 僅接受官方 API 的回覆；任何失敗一律拋錯，絕不降級信任未驗簽之 JWT payload。
 */
async function verifyLineIdToken(idToken, clientId) {
  if (!idToken) throw new Error('缺少 ID Token');

  // 資安強化：僅接受本專案已知的 LINE Channel ID（白名單），
  // 絕不採納 ID Token 內任意 aud（惡意者可發自己的 Channel token 試圖通過驗證）。
  const candidateClientIds = [];
  ['2011709555', '2011704805'].forEach(id => {
    if (!candidateClientIds.includes(id)) candidateClientIds.push(id);
  });
  if (clientId) {
    const cid = String(clientId).trim();
    if (!candidateClientIds.includes(cid)) candidateClientIds.push(cid);
  }

  let lastError = null;
  for (const cid of candidateClientIds) {
    try {
      const form = new URLSearchParams({
        id_token: idToken.trim(),
        client_id: cid
      });

      const response = await fetch('https://api.line.me/oauth2/v2.1/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: form.toString()
      });

      if (response.ok) {
        const data = await response.json();
        return {
          userId: data.sub,
          displayName: data.name || '',
          pictureUrl: data.picture || '',
          email: data.email || ''
        };
      } else {
        const errorText = await response.text();
        lastError = new Error(`LINE ID Token 驗證失敗 (${response.status}): ${errorText}`);
      }
    } catch (err) {
      lastError = err;
    }
  }

  throw lastError || new Error('LINE ID Token 驗證失敗');
}

/**
 * 使用 LINE 官方 API 以 Access Token 驗證使用者身分。
 * 僅接受官方 API 的回覆；任何失敗一律拋錯。
 * 適用於外部瀏覽器登入時 LIFF 無法提供 idToken 的情況。
 */
async function verifyLineAccessToken(accessToken) {
  if (!accessToken) throw new Error('缺少 Access Token');

  const response = await fetch('https://api.line.me/v2/profile', {
    method: 'GET',
    headers: { 'Authorization': `Bearer ${accessToken.trim()}` }
  });

  if (response.ok) {
    const data = await response.json();
    return {
      userId: data.userId,
      displayName: data.displayName || '',
      pictureUrl: data.pictureUrl || '',
      email: ''
    };
  }

  const errorText = await response.text();
  throw new Error(`LINE 身分驗證失敗 (${response.status}): ${errorText}`);
}

/**
 * 使用 LINE OAuth 授權碼 (code) 交換 Access Token 與 ID Token
 */
async function exchangeLineAuthCode({ code, redirectUri, clientId, clientSecret }) {
  if (!code) throw new Error('缺少授權碼 (code)');
  if (!redirectUri) throw new Error('缺少 redirectUri');

  // LINE_CHANNEL_SECRET 必須存在；不再提供任何硬編碼 fallback
  const cSecret = clientSecret || process.env.LINE_CHANNEL_SECRET;
  if (!cSecret) {
    throw new Error('未設定 LINE_CHANNEL_SECRET，無法交換授權碼');
  }
  const candidateIds = clientId ? [clientId] : ['2011709555'];
  const uriCandidates = [redirectUri];

  let lastError = null;
  for (const cId of candidateIds) {
    for (const rUri of uriCandidates) {
      try {
        const form = new URLSearchParams({
          grant_type: 'authorization_code',
          code,
          redirect_uri: rUri,
          client_id: cId,
          client_secret: cSecret
        });

        const response = await fetch('https://api.line.me/oauth2/v2.1/token', {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: form.toString()
        });

        if (response.ok) {
          const tokenData = await response.json();
          let profile = null;

          if (tokenData.id_token) {
            try {
              profile = await verifyLineIdToken(tokenData.id_token, cId);
            } catch (e) {
              lastError = e;
            }
          }

          if (!profile && tokenData.access_token) {
            const profRes = await fetch('https://api.line.me/v2/profile', {
              headers: { 'Authorization': `Bearer ${tokenData.access_token}` }
            });
            if (profRes.ok) {
              const pData = await profRes.json();
              profile = {
                userId: pData.userId,
                displayName: pData.displayName || '',
                pictureUrl: pData.pictureUrl || '',
                email: ''
              };
            }
          }

          if (profile) {
            return { profile, tokenData };
          }
        } else {
          const errText = await response.text();
          lastError = new Error(`LINE 授權碼交換失敗 (${response.status}) [${cId}|${rUri}]: ${errText}`);
        }
      } catch (err) {
        lastError = err;
      }
    }
  }

  throw lastError || new Error('LINE 授權碼交換失敗');
}

/**
 * 記錄推播歷史到資料庫
 */
async function recordPushLog({ targetId, messageType = 'push', status = 'success', errorMessage = null }) {
  try {
    await db.run(
      'INSERT INTO line_push_logs (target_id, message_type, status, error_message) VALUES (?, ?, ?, ?)',
      [targetId || '', messageType, status, errorMessage ? String(errorMessage).slice(0, 500) : null]
    );
  } catch (err) {
    console.warn('[LINE Push Log] 寫入紀錄失敗:', err.message);
  }
}

/**
 * 查詢 LINE 官方 Messaging API 當月推播訊息額度與消耗量
 */
async function getLineQuotaInfo(token) {
  if (!token) return null;
  try {
    const [quotaRes, consumptionRes] = await Promise.all([
      fetch('https://api.line.me/v2/bot/message/quota', {
        headers: { 'Authorization': `Bearer ${token.trim()}` }
      }),
      fetch('https://api.line.me/v2/bot/message/quota/consumption', {
        headers: { 'Authorization': `Bearer ${token.trim()}` }
      })
    ]);

    const quota = quotaRes.ok ? await quotaRes.json() : null;
    const consumption = consumptionRes.ok ? await consumptionRes.json() : null;

    const limit = (quota && quota.type === 'limited') ? quota.value : (quota && quota.type === 'none' ? -1 : null);
    const used = (consumption && typeof consumption.totalUsage === 'number') ? consumption.totalUsage : 0;
    const remaining = (limit !== null && limit >= 0) ? Math.max(0, limit - used) : null;

    return {
      type: quota ? quota.type : 'unknown',
      limit,
      used,
      remaining
    };
  } catch (err) {
    console.warn('[LINE Quota] 取得額度失敗:', err.message);
    return null;
  }
}

async function sendLinePushMessage(token, targetId, messages) {
  if (!token) {
    throw new Error('未設定 LINE Channel Access Token');
  }
  if (!targetId) {
    throw new Error('未設定目標 LINE Group ID / User ID');
  }

  const payload = {
    to: targetId.trim(),
    messages: Array.isArray(messages) ? messages : [messages]
  };

  console.log('[LINE Push] payload:', JSON.stringify(payload, null, 2));

  const response = await fetch('https://api.line.me/v2/bot/message/push', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${token.trim()}`
    },
    body: JSON.stringify(payload)
  });

  if (!response.ok) {
    const errorText = await response.text();
    console.error('[LINE Push] ERROR response:', errorText);
    let parsed;
    try {
      parsed = JSON.parse(errorText);
    } catch {
      parsed = { message: errorText };
    }
    const detailsStr = parsed.details && parsed.details.length > 0
      ? ` -> ${parsed.details.map(d => `${d.property || ''}: ${d.message || ''}`).join(', ')}`
      : '';
    const finalErr = `LINE API 錯誤 (${response.status}): ${parsed.message || errorText}${detailsStr}`;
    await recordPushLog({ targetId, messageType: 'push', status: 'failed', errorMessage: finalErr });
    throw new Error(finalErr);
  }

  const responseBody = await response.json().catch(() => ({ success: true }));
  console.log('[LINE Push] OK response:', JSON.stringify(responseBody));
  await recordPushLog({ targetId, messageType: 'push', status: 'success' });
  return responseBody;
}

async function sendLineReplyMessage(token, replyToken, messages) {
  if (!token) {
    throw new Error('未設定 LINE Channel Access Token');
  }
  if (!replyToken) {
    throw new Error('缺少 replyToken');
  }

  const payload = {
    replyToken: replyToken,
    messages: Array.isArray(messages) ? messages : [messages]
  };

  const response = await fetch('https://api.line.me/v2/bot/message/reply', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${token.trim()}`
    },
    body: JSON.stringify(payload)
  });

  if (!response.ok) {
    const errorText = await response.text();
    console.error(`[LINE Reply] 回覆失敗 (${response.status}):`, errorText);
  }

  return await response.json().catch(() => ({ success: true }));
}

async function getGroupSummary(token, groupId) {
  if (!token || !groupId) return null;
  try {
    const response = await fetch(`https://api.line.me/v2/bot/group/${encodeURIComponent(groupId)}/summary`, {
      method: 'GET',
      headers: {
        'Authorization': `Bearer ${token.trim()}`
      }
    });
    if (response.ok) {
      return await response.json();
    }
  } catch (err) {
    console.warn(`[LINE Group Summary] 取得群組資訊失敗 (${groupId}):`, err.message);
  }
  return null;
}

/**
 * 將行程資料格式化為文字與 Flex Message 格式 (無表情符號)
 */
function formatScheduleMessage(targetDateStr, dayName, schedules) {
  // 純文字格式
  let text = `【明日行程提醒】${targetDateStr} (${dayName})\n`;
  text += `━━━━━━━━━━━━━━━\n`;

  if (!schedules || schedules.length === 0) {
    text += `明天目前沒有排定的課程、考試或待辦事項。\n祝順心！`;
  } else {
    schedules.forEach((item, index) => {
      const cat = CATEGORY_META[item.category] || CATEGORY_META.course;
      text += `[${cat.label}] ${item.start_time} - ${item.end_time}\n`;
      text += `   事項：${item.title}\n`;
      if (item.location) text += `   地點：${item.location}\n`;
      if (item.instructor) text += `   講師：${item.instructor}\n`;
      if (item.note) text += `   備註：${item.note}\n`;
      if (index < schedules.length - 1) text += `\n`;
    });
    text += `━━━━━━━━━━━━━━━\n`;
    text += `共 ${schedules.length} 項行程，請記得確認準備事項。`;
  }

  // Flex Message
  const contents = [];
  if (!schedules || schedules.length === 0) {
    contents.push({
      type: 'text',
      text: '明日無排定行程，祝順心。',
      color: '#6B7280',
      size: 'sm',
      align: 'center',
      margin: 'md'
    });
  } else {
    schedules.forEach((item) => {
      const cat = CATEGORY_META[item.category] || CATEGORY_META.course;

      contents.push({
        type: 'box',
        layout: 'vertical',
        backgroundColor: '#F8FAFC',
        cornerRadius: 'md',
        paddingAll: 'md',
        margin: 'md',
        contents: [
          {
            type: 'box',
            layout: 'horizontal',
            contents: [
              {
                type: 'text',
                text: `${item.start_time} ~ ${item.end_time}`,
                size: 'xs',
                color: '#64748B',
                weight: 'bold',
                gravity: 'center'
              },
              {
                type: 'box',
                layout: 'horizontal',
                backgroundColor: cat.tagBg,
                cornerRadius: 'sm',
                paddingStart: 'sm',
                paddingEnd: 'sm',
                paddingTop: 'xs',
                paddingBottom: 'xs',
                contents: [
                  {
                    type: 'text',
                    text: `[${cat.label}]`,
                    size: 'xxs',
                    color: cat.textColor,
                    weight: 'bold'
                  }
                ]
              }
            ]
          },
          {
            type: 'text',
            text: item.title,
            size: 'md',
            weight: 'bold',
            color: '#1E293B',
            margin: 'sm'
          },
          ...(item.location ? [{
            type: 'text',
            text: `地點：${item.location}`,
            size: 'xs',
            color: '#64748B',
            margin: 'xs'
          }] : []),
          ...(item.instructor ? [{
            type: 'text',
            text: `講師：${item.instructor}`,
            size: 'xs',
            color: '#64748B',
            margin: 'xs'
          }] : []),
          ...(item.note ? [{
            type: 'text',
            text: `備註：${item.note}`,
            size: 'xs',
            color: '#475569',
            wrap: true,
            margin: 'xs'
          }] : [])
        ]
      });
    });
  }

  const siteUrl = process.env.SITE_URL || 'https://smartreminder-cwaw.onrender.com';

  const flexMessage = {
    type: 'flex',
    altText: `明日提醒通知 (${targetDateStr})`,
    contents: {
      type: 'bubble',
      action: {
        type: 'uri',
        label: '前往課表網站',
        uri: siteUrl
      },
      header: {
        type: 'box',
        layout: 'vertical',
        backgroundColor: '#4F46E5',
        paddingAll: 'lg',
        contents: [
          {
            type: 'text',
            text: '明日行程提醒',
            color: '#FFFFFF',
            weight: 'bold',
            size: 'lg'
          },
          {
            type: 'text',
            text: `${targetDateStr} (${dayName})`,
            color: '#E0E7FF',
            size: 'sm',
            margin: 'xs'
          }
        ]
      },
      body: {
        type: 'box',
        layout: 'vertical',
        paddingAll: 'lg',
        action: {
          type: 'uri',
          label: '前往課表網站',
          uri: siteUrl
        },
        contents: contents
      },
      footer: {
        type: 'box',
        layout: 'vertical',
        paddingAll: 'sm',
        contents: [
          {
            type: 'button',
            action: {
              type: 'uri',
              label: '開啟課表與待辦事項',
              uri: siteUrl
            },
            style: 'secondary',
            color: '#0F172A',
            height: 'sm'
          }
        ]
      }
    }
  };

  return { textMessage: { type: 'text', text }, flexMessage };
}

function validateSignature(rawBody, channelSecret, signature) {
  if (!rawBody || !channelSecret || !signature) return false;
  try {
    const crypto = require('crypto');
    const hash = crypto
      .createHmac('sha256', channelSecret)
      .update(rawBody)
      .digest('base64');
    const bufA = Buffer.from(hash);
    const bufB = Buffer.from(signature);
    if (bufA.length !== bufB.length) return false;
    return crypto.timingSafeEqual(bufA, bufB);
  } catch (e) {
    return false;
  }
}

function createGroupWelcomeCard(groupId, remindTime, siteUrl = 'https://smartreminder-cwaw.onrender.com') {
  const cleanSiteUrl = (siteUrl || 'https://smartreminder-cwaw.onrender.com').replace(/\/+$/, '');

  return {
    type: 'flex',
    altText: '【班級智慧課表系統】已成功加入群組！點此查看完整功能介紹',
    contents: {
      type: 'bubble',
      size: 'mega',
      header: {
        type: 'box',
        layout: 'vertical',
        backgroundColor: '#0F172A',
        paddingAll: 'lg',
        contents: [
          {
            type: 'box',
            layout: 'horizontal',
            backgroundColor: '#1E293B',
            cornerRadius: 'sm',
            paddingStart: 'sm',
            paddingEnd: 'sm',
            paddingTop: 'xs',
            paddingBottom: 'xs',
            width: '175px',
            contents: [
              {
                type: 'text',
                text: '高二10 · 班級課業智慧助理',
                size: 'xxs',
                color: '#38BDF8',
                weight: 'bold'
              }
            ]
          },
          {
            type: 'text',
            text: '班級智慧課表系統',
            weight: 'bold',
            size: 'xl',
            color: '#FFFFFF',
            margin: 'sm'
          },
          {
            type: 'text',
            text: '已成功加入本群組並就緒！',
            size: 'xs',
            color: '#94A3B8',
            margin: 'xs',
            wrap: true
          }
        ]
      },
      body: {
        type: 'box',
        layout: 'vertical',
        paddingAll: 'lg',
        spacing: 'sm',
        contents: [
          {
            type: 'box',
            layout: 'vertical',
            backgroundColor: '#F1F5F9',
            cornerRadius: 'sm',
            paddingAll: 'md',
            contents: [
              {
                type: 'text',
                text: `推播設定：每日 ${remindTime || '18:00'} 自動向本群組推播`,
                size: 'xs',
                color: '#334155',
                weight: 'bold'
              },
              {
                type: 'text',
                text: `群組識別碼：${groupId}`,
                size: 'xxs',
                color: '#64748B',
                wrap: true,
                margin: 'xs'
              }
            ]
          },
          {
            type: 'text',
            text: '系統完整功能與操作手冊請點擊下方按鈕前往網頁查看。',
            size: 'xs',
            color: '#64748B',
            wrap: true,
            margin: 'md'
          }
        ]
      },
      footer: {
        type: 'box',
        layout: 'vertical',
        spacing: 'sm',
        paddingAll: 'md',
        contents: [
          {
            type: 'button',
            style: 'primary',
            color: '#0F172A',
            height: 'sm',
            action: {
              type: 'uri',
              label: '開啟班級課表網站',
              uri: cleanSiteUrl
            }
          },
          {
            type: 'button',
            style: 'secondary',
            color: '#E2E8F0',
            height: 'sm',
            action: {
              type: 'uri',
              label: '📖 查看完整圖文教學手冊',
              uri: `${cleanSiteUrl}/guide`
            }
          }
        ]
      }
    }
  };
}

function createGroupBindCard(groupId, siteUrl = 'https://smartreminder-cwaw.onrender.com') {
  return {
    type: 'flex',
    altText: '群組綁定成功',
    contents: {
      type: 'bubble',
      size: 'mega',
      action: { type: 'uri', uri: siteUrl },
      body: {
        type: 'box',
        layout: 'vertical',
        paddingAll: 'xl',
        action: { type: 'uri', uri: siteUrl },
        contents: [
          {
            type: 'text',
            text: '群組綁定成功',
            weight: 'bold',
            size: 'xl',
            color: '#0F172A'
          },
          {
            type: 'text',
            text: '本群組已設為每日提醒推播目標',
            size: 'xs',
            color: '#64748B',
            margin: 'xs'
          },
          {
            type: 'separator',
            margin: 'md',
            color: '#0F172A'
          },
          {
            type: 'box',
            layout: 'vertical',
            margin: 'lg',
            spacing: 'sm',
            contents: [
              {
                type: 'text',
                text: '每日提醒將準時推播至本群組',
                size: 'sm',
                color: '#334155'
              },
              {
                type: 'text',
                text: `群組識別碼：${groupId}`,
                size: 'xxs',
                color: '#94A3B8',
                wrap: true
              }
            ]
          }
        ]
      },
      footer: {
        type: 'box',
        layout: 'vertical',
        paddingAll: 'md',
        contents: [
          {
            type: 'button',
            action: {
              type: 'uri',
              label: '開啟課表與待辦事項',
              uri: siteUrl
            },
            style: 'primary',
            color: '#0F172A',
            height: 'sm'
          }
        ]
      }
    }
  };
}

function createUserProfileCard(userId, siteUrl = 'https://smartreminder-cwaw.onrender.com') {
  return {
    type: 'flex',
    altText: '使用者識別碼',
    contents: {
      type: 'bubble',
      size: 'mega',
      action: { type: 'uri', uri: siteUrl },
      body: {
        type: 'box',
        layout: 'vertical',
        paddingAll: 'xl',
        action: { type: 'uri', uri: siteUrl },
        contents: [
          {
            type: 'text',
            text: '使用者識別資訊',
            weight: 'bold',
            size: 'xl',
            color: '#0F172A'
          },
          {
            type: 'separator',
            margin: 'md',
            color: '#0F172A'
          },
          {
            type: 'box',
            layout: 'vertical',
            margin: 'lg',
            spacing: 'sm',
            contents: [
              {
                type: 'text',
                text: '個人 User ID：',
                size: 'sm',
                color: '#334155',
                weight: 'bold'
              },
              {
                type: 'text',
                text: userId || '未知',
                size: 'xs',
                color: '#64748B',
                wrap: true
              }
            ]
          }
        ]
      },
      footer: {
        type: 'box',
        layout: 'vertical',
        paddingAll: 'md',
        contents: [
          {
            type: 'button',
            action: {
              type: 'uri',
              label: '開啟課表與待辦事項',
              uri: siteUrl
            },
            style: 'primary',
            color: '#0F172A',
            height: 'sm'
          }
        ]
      }
    }
  };
}

/**
 * 建立 AI 課堂事項已登記 Flex 卡片（原核對確認卡片，現已直接加入，按鈕改為查看新增的事項）
 */
function createAiTaskConfirmationCard(tasks, taskIdOrSiteUrl, maybeSiteUrl = 'https://smartreminder-cwaw.onrender.com', options = {}) {
  let siteUrl = 'https://smartreminder-cwaw.onrender.com';
  let authorName = '';

  if (typeof taskIdOrSiteUrl === 'string' && (taskIdOrSiteUrl.startsWith('http://') || taskIdOrSiteUrl.startsWith('https://'))) {
    siteUrl = taskIdOrSiteUrl;
    if (typeof maybeSiteUrl === 'string' && !maybeSiteUrl.startsWith('http')) {
      authorName = maybeSiteUrl;
    }
  } else {
    if (typeof maybeSiteUrl === 'string' && (maybeSiteUrl.startsWith('http://') || maybeSiteUrl.startsWith('https://'))) {
      siteUrl = maybeSiteUrl;
    }
    if (options && options.authorName) {
      authorName = options.authorName;
    }
  }

  const contents = (tasks || []).slice(0, 6).map(t => {
    const isExam = t.category === 'exam';
    const isHw = t.category === 'homework';
    const isBring = t.category === 'bring';
    const badgeBg = isExam ? '#FEE2E2' : isHw ? '#FEF3C7' : isBring ? '#D1FAE5' : '#F1F5F9';
    const badgeColor = isExam ? '#DC2626' : isHw ? '#D97706' : isBring ? '#059669' : '#475569';
    const label = isExam ? '考試' : isHw ? '作業' : isBring ? '帶東西' : '事項';

    return {
      type: 'box',
      layout: 'vertical',
      backgroundColor: '#F8FAFC',
      cornerRadius: 'md',
      paddingAll: 'md',
      margin: 'md',
      contents: [
        {
          type: 'box',
          layout: 'horizontal',
          justifyContent: 'space-between',
          alignItems: 'center',
          contents: [
            {
              type: 'text',
              text: `第${t.week_num}週 ${t.day_name} ${t.period_name}`,
              size: 'xs',
              color: '#64748B',
              weight: 'bold'
            },
            {
              type: 'box',
              layout: 'horizontal',
              backgroundColor: badgeBg,
              cornerRadius: 'sm',
              paddingStart: 'sm',
              paddingEnd: 'sm',
              paddingTop: 'xs',
              paddingBottom: 'xs',
              contents: [
                {
                  type: 'text',
                  text: label,
                  size: 'xxs',
                  color: badgeColor,
                  weight: 'bold'
                }
              ]
            }
          ]
        },
        {
          type: 'text',
          text: `${t.subject}：${t.content}`,
          size: 'sm',
          weight: 'bold',
          color: '#0F172A',
          wrap: true,
          margin: 'sm'
        }
      ]
    };
  });

  const cleanSiteUrl = (siteUrl || 'https://smartreminder-cwaw.onrender.com').replace(/\/+$/, '');

  return {
    type: 'flex',
    altText: `AI 課堂事項已登記：已新增 ${tasks.length} 筆事項至課表`,
    contents: {
      type: 'bubble',
      size: 'mega',
      header: {
        type: 'box',
        layout: 'vertical',
        backgroundColor: '#0F172A',
        paddingAll: 'lg',
        contents: [
          {
            type: 'text',
            text: 'AI 課堂事項已登記',
            color: '#FFFFFF',
            weight: 'bold',
            size: 'md'
          },
          {
            type: 'text',
            text: authorName
              ? `已由「${authorName}」直接登記以下排程至課表：`
              : '已自群組訊息辨識並直接登記以下排程至課表：',
            color: '#94A3B8',
            size: 'xs',
            margin: 'xs',
            wrap: true
          }
        ]
      },
      body: {
        type: 'box',
        layout: 'vertical',
        paddingAll: 'md',
        contents: contents
      },
      footer: {
        type: 'box',
        layout: 'vertical',
        spacing: 'sm',
        paddingAll: 'md',
        contents: [
          {
            type: 'button',
            style: 'primary',
            color: '#0F172A',
            height: 'sm',
            action: {
              type: 'uri',
              label: '查看新增的事項',
              uri: cleanSiteUrl
            }
          }
        ]
      }
    }
  };
}

/**
 * 建立 AI 課堂事項已刪除 Flex 卡片
 */
function createAiTaskDeletionCard(items, siteUrl = 'https://smartreminder-cwaw.onrender.com', authorName = '') {
  const cleanSiteUrl = (siteUrl || 'https://smartreminder-cwaw.onrender.com').replace(/\/+$/, '');
  const contents = (items || []).slice(0, 8).map(it => {
    const rawText = it.text || it.content || '';
    const cleanText = rawText.replace(/^[\[［]\s*[^\]］]+[\]］]\s*/, '').trim();
    const periodText = it.period_name || (it.period === 9 ? '其他事項' : (it.period ? `第${it.period}節` : ''));
    const timeText = it.day_name ? `${it.day_name} ${periodText}`.trim() : (it.slot_key || '');

    return {
      type: 'box',
      layout: 'vertical',
      backgroundColor: '#FEF2F2',
      cornerRadius: 'md',
      paddingAll: 'md',
      margin: 'md',
      contents: [
        {
          type: 'box',
          layout: 'horizontal',
          justifyContent: 'space-between',
          alignItems: 'center',
          contents: [
            {
              type: 'text',
              text: timeText || '課表事項',
              size: 'xs',
              color: '#991B1B',
              weight: 'bold'
            },
            {
              type: 'box',
              layout: 'horizontal',
              backgroundColor: '#FEE2E2',
              cornerRadius: 'sm',
              paddingStart: 'sm',
              paddingEnd: 'sm',
              paddingTop: 'xs',
              paddingBottom: 'xs',
              contents: [
                {
                  type: 'text',
                  text: '已刪除',
                  size: 'xxs',
                  color: '#DC2626',
                  weight: 'bold'
                }
              ]
            }
          ]
        },
        {
          type: 'text',
          text: it.subject ? `${it.subject}：${cleanText}` : cleanText,
          size: 'sm',
          weight: 'bold',
          color: '#1E293B',
          wrap: true,
          margin: 'sm'
        }
      ]
    };
  });

  return {
    type: 'flex',
    altText: `AI 課堂事項已刪除：已自課表移除 ${items.length} 筆事項`,
    contents: {
      type: 'bubble',
      size: 'mega',
      header: {
        type: 'box',
        layout: 'vertical',
        backgroundColor: '#0F172A',
        paddingAll: 'lg',
        contents: [
          {
            type: 'text',
            text: 'AI 課堂事項已刪除',
            color: '#FFFFFF',
            weight: 'bold',
            size: 'md'
          },
          {
            type: 'text',
            text: authorName
              ? `已由「${authorName}」自課表移除以下事項：`
              : '已自課表成功移除以下事項：',
            color: '#94A3B8',
            size: 'xs',
            margin: 'xs',
            wrap: true
          }
        ]
      },
      body: {
        type: 'box',
        layout: 'vertical',
        paddingAll: 'md',
        contents: contents
      },
      footer: {
        type: 'box',
        layout: 'vertical',
        spacing: 'sm',
        paddingAll: 'md',
        contents: [
          {
            type: 'button',
            style: 'primary',
            color: '#0F172A',
            height: 'sm',
            action: {
              type: 'uri',
              label: '查看課表與待辦事項',
              uri: cleanSiteUrl
            }
          }
        ]
      }
    }
  };
}


async function getLineUserProfile(token, userId, groupId = null) {
  if (!token || !userId) return null;
  try {
    let url = `https://api.line.me/v2/bot/profile/${userId}`;
    if (groupId) {
      url = `https://api.line.me/v2/bot/group/${groupId}/member/${userId}`;
    }
    const res = await fetch(url, {
      headers: { 'Authorization': `Bearer ${token.trim()}` }
    });
    if (res.ok) {
      return await res.json();
    }
  } catch (e) {}
  return null;
}

function createGroupInfoCard(groupId, isCurrentPushTarget = false, siteUrl = 'https://smartreminder-cwaw.onrender.com') {
  const cleanSiteUrl = (siteUrl || 'https://smartreminder-cwaw.onrender.com').replace(/\/+$/, '');
  const statusBadgeBg = isCurrentPushTarget ? '#D1FAE5' : '#F1F5F9';
  const statusBadgeColor = isCurrentPushTarget ? '#059669' : '#64748B';
  const statusText = isCurrentPushTarget ? '目前推播目標' : '未設為推播目標';

  return {
    type: 'flex',
    altText: `群組識別碼：${groupId}`,
    contents: {
      type: 'bubble',
      size: 'mega',
      body: {
        type: 'box',
        layout: 'vertical',
        paddingAll: 'xl',
        contents: [
          {
            type: 'box',
            layout: 'horizontal',
            justifyContent: 'space-between',
            alignItems: 'center',
            contents: [
              {
                type: 'text',
                text: '群組識別資訊',
                weight: 'bold',
                size: 'xl',
                color: '#0F172A'
              },
              {
                type: 'box',
                layout: 'horizontal',
                backgroundColor: statusBadgeBg,
                cornerRadius: 'sm',
                paddingStart: 'sm',
                paddingEnd: 'sm',
                paddingTop: 'xs',
                paddingBottom: 'xs',
                contents: [
                  {
                    type: 'text',
                    text: statusText,
                    size: 'xxs',
                    color: statusBadgeColor,
                    weight: 'bold'
                  }
                ]
              }
            ]
          },
          {
            type: 'separator',
            margin: 'md',
            color: '#0F172A'
          },
          {
            type: 'box',
            layout: 'vertical',
            margin: 'lg',
            spacing: 'sm',
            contents: [
              {
                type: 'text',
                text: '群組 Group ID：',
                size: 'sm',
                color: '#334155',
                weight: 'bold'
              },
              {
                type: 'text',
                text: groupId || '未知',
                size: 'xs',
                color: '#64748B',
                wrap: true
              },
              {
                type: 'text',
                text: 'ℹ️ 提示：為保護班級課表安全，推播群組設定僅限「系統管理員」操作。',
                size: 'xxs',
                color: '#94A3B8',
                wrap: true,
                margin: 'sm'
              }
            ]
          }
        ]
      },
      footer: {
        type: 'box',
        layout: 'vertical',
        paddingAll: 'md',
        contents: [
          {
            type: 'button',
            action: {
              type: 'uri',
              label: '開啟班級課表網站',
              uri: cleanSiteUrl
            },
            style: 'primary',
            color: '#0F172A',
            height: 'sm'
          }
        ]
      }
    }
  };
}

/**
 * 建立提示詞注入 (Prompt Injection) 安全攔截警示卡片 (無表情符號)
 */
function createPromptInjectionWarningCard(detail = '', siteUrl = 'https://smartreminder-cwaw.onrender.com') {
  const cleanSiteUrl = (siteUrl || 'https://smartreminder-cwaw.onrender.com').replace(/\/+$/, '');
  return {
    type: 'flex',
    altText: '安全性攔截：偵測到異常指令',
    contents: {
      type: 'bubble',
      size: 'mega',
      action: { type: 'uri', uri: cleanSiteUrl },
      body: {
        type: 'box',
        layout: 'vertical',
        paddingAll: 'xl',
        action: { type: 'uri', uri: cleanSiteUrl },
        contents: [
          {
            type: 'box',
            layout: 'horizontal',
            alignItems: 'center',
            contents: [
              {
                type: 'box',
                layout: 'vertical',
                backgroundColor: '#DC2626',
                cornerRadius: 'xs',
                paddingTop: 'xs',
                paddingBottom: 'xs',
                paddingStart: 'sm',
                paddingEnd: 'sm',
                contents: [
                  {
                    type: 'text',
                    text: '安全攔截',
                    size: 'xxs',
                    color: '#FFFFFF',
                    weight: 'bold'
                  }
                ]
              },
              {
                type: 'text',
                text: '偵測到異常控制指令',
                weight: 'bold',
                size: 'md',
                color: '#0F172A',
                margin: 'md',
                flex: 1
              }
            ]
          },
          {
            type: 'text',
            text: '系統已自動阻斷並拒絕執行該要求',
            size: 'xs',
            color: '#64748B',
            margin: 'sm'
          },
          {
            type: 'separator',
            margin: 'md',
            color: '#E2E8F0'
          },
          {
            type: 'box',
            layout: 'vertical',
            margin: 'md',
            spacing: 'sm',
            backgroundColor: '#F8FAFC',
            cornerRadius: 'md',
            paddingAll: 'md',
            contents: [
              {
                type: 'text',
                text: '攔截原因：輸入內容包含指令覆蓋、系統提示詞探測或非授權之控制語法。',
                size: 'xs',
                color: '#334155',
                wrap: true
              },
              {
                type: 'text',
                text: '服務規範：威寶僅限查詢與管理高二10班課表、小考與作業事項。',
                size: 'xs',
                color: '#64748B',
                wrap: true
              }
            ]
          }
        ]
      },
      footer: {
        type: 'box',
        layout: 'vertical',
        paddingAll: 'lg',
        paddingTop: 'none',
        contents: [
          {
            type: 'button',
            action: {
              type: 'uri',
              label: '開啟課表系統',
              uri: cleanSiteUrl
            },
            style: 'secondary',
            height: 'sm',
            color: '#0F172A'
          }
        ]
      }
    }
  };
}

module.exports = {
  CATEGORY_META,
  verifyLineIdToken,
  verifyLineAccessToken,
  exchangeLineAuthCode,
  decodeJwtPayload,
  sendLinePushMessage,
  sendLineReplyMessage,
  getGroupSummary,
  validateSignature,
  formatScheduleMessage,
  createGroupWelcomeCard,
  createGroupBindCard,
  createGroupInfoCard,
  createUserProfileCard,
  createAiTaskConfirmationCard,
  createAiTaskDeletionCard,
  createPromptInjectionWarningCard,
  recordPushLog,
  getLineQuotaInfo,
  getLineUserProfile
};
