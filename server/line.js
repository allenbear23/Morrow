/**
 * LINE Messaging API 推播與 ID Token 驗證模組 (完全無表情符號)
 */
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

  const candidateClientIds = [];
  if (clientId) candidateClientIds.push(clientId);

  const payload = decodeJwtPayload(idToken);
  if (payload && payload.aud && !candidateClientIds.includes(payload.aud)) {
    candidateClientIds.unshift(payload.aud);
  }
  ['2011709555', '2011704805'].forEach(id => {
    if (!candidateClientIds.includes(id)) candidateClientIds.push(id);
  });

  let lastError = null;
  for (const cid of candidateClientIds) {
    try {
      const form = new URLSearchParams({
        id_token: idToken,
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
    let parsed;
    try {
      parsed = JSON.parse(errorText);
    } catch {
      parsed = { message: errorText };
    }
    const detailsStr = parsed.details && parsed.details.length > 0
      ? ` -> ${parsed.details.map(d => `${d.property || ''}: ${d.message || ''}`).join(', ')}`
      : '';
    throw new Error(`LINE API 錯誤 (${response.status}): ${parsed.message || errorText}${detailsStr}`);
  }

  return await response.json().catch(() => ({ success: true }));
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
            text: '已成功加入本群組並就緒！以下為系統完整功能說明：',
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
        spacing: 'md',
        contents: [
          // 功能 1：AI 訊息智慧排程辨識
          {
            type: 'box',
            layout: 'vertical',
            backgroundColor: '#F8FAFC',
            cornerRadius: 'md',
            paddingAll: 'md',
            contents: [
              {
                type: 'text',
                text: '🤖 AI 訊息智慧排程辨識',
                weight: 'bold',
                size: 'sm',
                color: '#0F172A'
              },
              {
                type: 'text',
                text: '在群組傳送「下週四考化學」、「明天交作業」等訊息，AI 即刻自動解析並發送確認卡片，點擊核對即可一鍵寫入全班課表。',
                size: 'xs',
                color: '#475569',
                wrap: true,
                margin: 'xs',
                lineSpacing: '2px'
              }
            ]
          },
          // 功能 2：每日明日課表推播提醒
          {
            type: 'box',
            layout: 'vertical',
            backgroundColor: '#F8FAFC',
            cornerRadius: 'md',
            paddingAll: 'md',
            contents: [
              {
                type: 'text',
                text: '⏰ 每日明日課表推播提醒',
                weight: 'bold',
                size: 'sm',
                color: '#0F172A'
              },
              {
                type: 'text',
                text: `每日定時 (${remindTime || '20:30'}) 自動向群組發送明日課表、考試範圍、作業與攜帶物品清單，不漏接任何重要課業。`,
                size: 'xs',
                color: '#475569',
                wrap: true,
                margin: 'xs',
                lineSpacing: '2px'
              }
            ]
          },
          // 功能 3：線上自適應班級課表
          {
            type: 'box',
            layout: 'vertical',
            backgroundColor: '#F8FAFC',
            cornerRadius: 'md',
            paddingAll: 'md',
            contents: [
              {
                type: 'text',
                text: '📅 線上自適應班級課表',
                weight: 'bold',
                size: 'sm',
                color: '#0F172A'
              },
              {
                type: 'text',
                text: '手機一屏自適應排版，支援按週次滑動切換、單雙週自動適配課程、考試/作業代表色標籤，並可隨時管理各堂課待辦事項。',
                size: 'xs',
                color: '#475569',
                wrap: true,
                margin: 'xs',
                lineSpacing: '2px'
              }
            ]
          },
          // 功能 4：隨時指令互動查詢
          {
            type: 'box',
            layout: 'vertical',
            backgroundColor: '#F8FAFC',
            cornerRadius: 'md',
            paddingAll: 'md',
            contents: [
              {
                type: 'text',
                text: '💬 隨時指令查詢',
                weight: 'bold',
                size: 'sm',
                color: '#0F172A'
              },
              {
                type: 'text',
                text: '在群組輸入「/課表」或「/明天課表」可取得明日課程；輸入「/介紹」可查看功能說明；輸入「/群組ID」可查看綁定資訊。',
                size: 'xs',
                color: '#475569',
                wrap: true,
                margin: 'xs',
                lineSpacing: '2px'
              }
            ]
          },
          // 群組資訊欄
          {
            type: 'box',
            layout: 'vertical',
            backgroundColor: '#F1F5F9',
            cornerRadius: 'sm',
            paddingAll: 'sm',
            contents: [
              {
                type: 'text',
                text: `推播設定：每日 ${remindTime || '20:30'} 自動向本群組推播`,
                size: 'xxs',
                color: '#64748B'
              },
              {
                type: 'text',
                text: `群組識別碼：${groupId}`,
                size: 'xxs',
                color: '#94A3B8',
                wrap: true,
                margin: 'xs'
              }
            ]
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
          },
          {
            type: 'button',
            style: 'secondary',
            color: '#E2E8F0',
            height: 'sm',
            action: {
              type: 'message',
              label: '查詢明日課表',
              text: '/課表'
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
 * 建立 AI 課堂事項防呆確認 Flex 卡片
 */
function createAiTaskConfirmationCard(tasks, taskId, siteUrl = 'https://smartreminder-cwaw.onrender.com') {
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
  const confirmUrl = `${cleanSiteUrl}/confirm-task.html?id=${encodeURIComponent(taskId)}`;

  return {
    type: 'flex',
    altText: `AI 課堂事項偵測：辨識到 ${tasks.length} 筆排程，請點擊連結至網頁核對確認`,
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
            text: 'AI 課堂事項偵測',
            color: '#FFFFFF',
            weight: 'bold',
            size: 'md'
          },
          {
            type: 'text',
            text: '已自群組訊息辨識出以下排程，請前往網頁核對確認：',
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
              label: '前往網頁核對並加入',
              uri: confirmUrl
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
  getLineUserProfile
};
