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

/**
 * 使用 LINE 官方 verify API 驗證 LIFF ID Token。
 * 只需提供 client_id（LIFF 所在 Channel ID，可由 LIFF ID 開頭推導），不需 secret。
 * 回傳 profile（含 sub/userId、name、picture）或拋出錯誤。
 */
async function verifyLineIdToken(idToken, clientId) {
  if (!idToken) throw new Error('缺少 ID Token');
  if (!clientId) throw new Error('未設定 LINE Channel ID');

  const form = new URLSearchParams({
    id_token: idToken,
    client_id: clientId
  });

  const response = await fetch('https://api.line.me/oauth2/v2.1/verify', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: form.toString()
  });

  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(`LINE ID Token 驗證失敗 (${response.status}): ${errorText}`);
  }

  const data = await response.json();
  return {
    userId: data.sub,
    displayName: data.name || '',
    pictureUrl: data.picture || '',
    email: data.email || ''
  };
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
    throw new Error(`LINE API 錯誤 (${response.status}): ${parsed.message || errorText}`);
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
    return hash === signature;
  } catch (e) {
    return false;
  }
}

module.exports = {
  CATEGORY_META,
  verifyLineIdToken,
  sendLinePushMessage,
  sendLineReplyMessage,
  getGroupSummary,
  validateSignature,
  formatScheduleMessage
};
