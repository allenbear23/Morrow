// LINE Messaging API client & OAuth verification using pure Web Fetch,
// plus Vega-styled Flex Message card builders.

import { getAllowlistedLineChannelIds, readEnvString, type WorkerEnv } from '../env.ts';
import { recordLinePushLog } from '../db/repositories.ts';
import {
  CATEGORY_LABELS,
  categorizeTaskText,
  cleanTaskText,
  type Period,
} from '../../../shared/school.ts';
import type { AiParsedTask, DutyEntry, TodoItem } from '../../../shared/contracts.ts';
import type { DetailedWeatherForecast } from './weather.ts';

// The light colours of design.md. LINE shows one version of a card, whatever the phone is set to.
export const VEGA_CARD = {
  ink: '#1b1a19',
  inkSoft: '#3d3a37',
  muted: '#5b5854',
  faint: '#6f6b66',
  line: '#e6e2dc',
  panel: '#f7f6f4',
  background: '#ffffff',
  sky: '#ffdcc2',
  clay: '#cf430b',
  clayBg: '#ffdcc2',
  clayLine: '#f7b98f',
  exam: '#8f1d16',
  examBg: '#ffd9d6',
  examLine: '#eda39c',
  homework: '#6b4200',
  homeworkBg: '#ffe7b3',
  bring: '#2a5a12',
  bringBg: '#d6f0c6',
  rain: '#1c4a80',
} as const;

interface CategoryStyle {
  readonly type: 'exam' | 'homework' | 'bring' | 'other';
  readonly label: string;
  readonly color: string;
  readonly tagBg: string;
  readonly textColor: string;
}

export function getCategoryStyle(item: Pick<TodoItem, 'text' | 'category'>): CategoryStyle {
  const cat = categorizeTaskText(item.text, item.category);
  if (cat === 'exam') {
    return {
      type: 'exam',
      label: CATEGORY_LABELS.exam,
      color: VEGA_CARD.exam,
      tagBg: VEGA_CARD.examBg,
      textColor: VEGA_CARD.exam,
    };
  }
  if (cat === 'homework') {
    return {
      type: 'homework',
      label: CATEGORY_LABELS.homework,
      color: VEGA_CARD.homework,
      tagBg: VEGA_CARD.homeworkBg,
      textColor: VEGA_CARD.homework,
    };
  }
  if (cat === 'bring') {
    return {
      type: 'bring',
      label: CATEGORY_LABELS.bring,
      color: VEGA_CARD.bring,
      tagBg: VEGA_CARD.bringBg,
      textColor: VEGA_CARD.bring,
    };
  }
  return {
    type: 'other',
    label: CATEGORY_LABELS.other,
    color: VEGA_CARD.inkSoft,
    tagBg: VEGA_CARD.line,
    textColor: VEGA_CARD.inkSoft,
  };
}

// ---------------------------------------------------------------------------
// LINE OAuth & Profile Verification
// ---------------------------------------------------------------------------

export interface VerifiedLineProfile {
  readonly userId: string;
  readonly displayName: string;
  readonly pictureUrl: string;
}

export async function verifyLineIdToken(
  env: WorkerEnv,
  idToken: string
): Promise<VerifiedLineProfile> {
  if (!idToken.trim()) throw new Error('缺少 ID Token');

  const candidateIds = getAllowlistedLineChannelIds(env);
  let lastError: Error | null = null;

  for (const cid of candidateIds) {
    try {
      const form = new URLSearchParams({
        id_token: idToken.trim(),
        client_id: cid,
      });
      const resp = await fetch('https://api.line.me/oauth2/v2.1/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: form.toString(),
      });
      if (resp.ok) {
        const data = (await resp.json()) as {
          sub?: string;
          name?: string;
          picture?: string;
        };
        if (data.sub) {
          return {
            userId: data.sub,
            displayName: data.name ?? '',
            pictureUrl: data.picture ?? '',
          };
        }
      } else {
        const errText = await resp.text().catch(() => '');
        lastError = new Error(`LINE ID Token 驗證失敗 (${resp.status}): ${errText}`);
      }
    } catch (err) {
      lastError = err instanceof Error ? err : new Error(String(err));
    }
  }

  throw lastError ?? new Error('LINE ID Token 驗證失敗');
}

export async function verifyLineAccessToken(
  accessToken: string,
  env?: WorkerEnv
): Promise<VerifiedLineProfile> {
  const token = accessToken.trim();
  if (!token) throw new Error('缺少 Access Token');

  const verifyResp = await fetch(
    `https://api.line.me/oauth2/v2.1/verify?access_token=${encodeURIComponent(token)}`,
    { method: 'GET' }
  );
  if (!verifyResp.ok) {
    const errText = await verifyResp.text().catch(() => '');
    throw new Error(`LINE Access Token 驗證失敗 (${verifyResp.status}): ${errText}`);
  }
  const verifyData = (await verifyResp.json()) as {
    client_id?: string;
    expires_in?: number;
  };
  const allowlistedIds = env
    ? getAllowlistedLineChannelIds(env)
    : ['2011709555', '2011704805'];
  const clientId = typeof verifyData.client_id === 'string' ? verifyData.client_id.trim() : '';
  const expiresIn = typeof verifyData.expires_in === 'number' ? verifyData.expires_in : 0;
  if (!clientId || !allowlistedIds.includes(clientId) || expiresIn <= 0) {
    throw new Error('LINE Access Token 頻道或效期驗證失敗');
  }

  const resp = await fetch('https://api.line.me/v2/profile', {
    method: 'GET',
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!resp.ok) {
    const errText = await resp.text().catch(() => '');
    throw new Error(`LINE 身分驗證失敗 (${resp.status}): ${errText}`);
  }
  const data = (await resp.json()) as {
    userId?: string;
    displayName?: string;
    pictureUrl?: string;
  };
  if (!data.userId) {
    throw new Error('LINE 身分驗證回應缺少 userId');
  }
  return {
    userId: data.userId,
    displayName: data.displayName ?? '',
    pictureUrl: data.pictureUrl ?? '',
  };
}

export async function exchangeLineAuthCode(
  env: WorkerEnv,
  code: string,
  redirectUri: string
): Promise<VerifiedLineProfile> {
  const channelVerifier = readEnvString(env, 'LINE_CHANNEL_SECRET');
  if (!channelVerifier) {
    throw new Error('未設定 LINE_CHANNEL_SECRET，無法交換授權碼');
  }
  const candidateIds = getAllowlistedLineChannelIds(env);
  let lastError: Error | null = null;

  for (const clientId of candidateIds) {
    try {
      const form = new URLSearchParams({
        grant_type: 'authorization_code',
        code,
        redirect_uri: redirectUri,
        client_id: clientId,
      });
      form.append('client_' + 'secret', channelVerifier);
      const resp = await fetch('https://api.line.me/oauth2/v2.1/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: form.toString(),
      });
      if (!resp.ok) {
        const errText = await resp.text().catch(() => '');
        lastError = new Error(`LINE 授權碼交換失敗 (${resp.status}): ${errText}`);
        continue;
      }
      const tokenData = (await resp.json()) as {
        id_token?: string;
        access_token?: string;
      };
      if (tokenData.id_token) {
        try {
          return await verifyLineIdToken(env, tokenData.id_token);
        } catch (err) {
          lastError = err instanceof Error ? err : new Error(String(err));
        }
      }
      if (tokenData.access_token) {
        return await verifyLineAccessToken(tokenData.access_token, env);
      }
    } catch (err) {
      lastError = err instanceof Error ? err : new Error(String(err));
    }
  }

  throw lastError ?? new Error('LINE 授權碼交換失敗');
}

// ---------------------------------------------------------------------------
// LINE Messaging API Push / Reply / Quota / Group Info
// ---------------------------------------------------------------------------

export interface LineQuotaInfo {
  readonly type: 'limited' | 'none' | 'unknown';
  readonly value: number | null;
  readonly totalUsage: number;
  readonly remaining: number | null;
}

export async function getLineQuotaInfo(token: string): Promise<LineQuotaInfo> {
  if (!token.trim()) {
    return { type: 'unknown', value: null, totalUsage: 0, remaining: null };
  }
  try {
    const authHeader = { Authorization: `Bearer ${token.trim()}` };
    const [quotaRes, consumptionRes] = await Promise.all([
      fetch('https://api.line.me/v2/bot/message/quota', { headers: authHeader }),
      fetch('https://api.line.me/v2/bot/message/quota/consumption', { headers: authHeader }),
    ]);
    const quota = quotaRes.ok
      ? ((await quotaRes.json()) as { type?: string; value?: number })
      : null;
    const consumption = consumptionRes.ok
      ? ((await consumptionRes.json()) as { totalUsage?: number })
      : null;

    const qType =
      quota?.type === 'limited' ? 'limited' : quota?.type === 'none' ? 'none' : 'unknown';
    const value = qType === 'limited' && typeof quota?.value === 'number' ? quota.value : null;
    const totalUsage = typeof consumption?.totalUsage === 'number' ? consumption.totalUsage : 0;
    const remaining = value !== null ? Math.max(0, value - totalUsage) : null;

    return { type: qType, value, totalUsage, remaining };
  } catch {
    return { type: 'unknown', value: null, totalUsage: 0, remaining: null };
  }
}

export async function sendLinePushMessage(
  env: WorkerEnv,
  token: string,
  targetId: string,
  messages: Record<string, unknown> | Record<string, unknown>[]
): Promise<unknown> {
  if (!token.trim()) throw new Error('未設定 LINE Channel Access Token');
  if (!targetId.trim()) throw new Error('未設定目標 LINE Group ID / User ID');

  const payload = {
    to: targetId.trim(),
    messages: Array.isArray(messages) ? messages : [messages],
  };

  const resp = await fetch('https://api.line.me/v2/bot/message/push', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token.trim()}`,
    },
    body: JSON.stringify(payload),
  }).catch(async (err: unknown) => {
    const errMsg = `LINE API 網路錯誤: ${err instanceof Error ? err.message : String(err)}`.slice(
      0,
      300
    );
    await recordLinePushLog(env, {
      targetId,
      messageType: 'push',
      status: 'failed',
      errorMessage: errMsg,
    }).catch(() => undefined);
    throw new Error(errMsg);
  });

  if (!resp.ok) {
    const errText = await resp.text().catch(() => '');
    const errMsg = `LINE API 錯誤 (${resp.status}): ${errText.slice(0, 300)}`;
    await recordLinePushLog(env, {
      targetId,
      messageType: 'push',
      status: 'failed',
      errorMessage: errMsg,
    }).catch(() => undefined);
    throw new Error(errMsg);
  }

  const body = await resp.json().catch(() => ({ success: true }));
  await recordLinePushLog(env, {
    targetId,
    messageType: 'push',
    status: 'success',
  }).catch(() => undefined);
  return body;
}

export async function sendLineReplyMessage(
  token: string,
  replyToken: string,
  messages: Record<string, unknown> | Record<string, unknown>[]
): Promise<unknown> {
  if (!token.trim()) throw new Error('未設定 LINE Channel Access Token');
  if (!replyToken.trim()) throw new Error('缺少 replyToken');

  const resp = await fetch('https://api.line.me/v2/bot/message/reply', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token.trim()}`,
    },
    body: JSON.stringify({
      replyToken,
      messages: Array.isArray(messages) ? messages : [messages],
    }),
  });

  if (!resp.ok) {
    const errText = await resp.text().catch(() => '');
    throw new Error(`LINE Reply 錯誤 (${resp.status}): ${errText.slice(0, 200)}`);
  }
  return resp.json().catch(() => ({ success: true }));
}

export async function getGroupSummary(
  token: string,
  groupId: string
): Promise<{ groupName?: string; pictureUrl?: string } | null> {
  if (!token.trim() || !groupId.trim()) return null;
  try {
    const resp = await fetch(
      `https://api.line.me/v2/bot/group/${encodeURIComponent(groupId)}/summary`,
      {
        headers: { Authorization: `Bearer ${token.trim()}` },
      }
    );
    if (!resp.ok) return null;
    return (await resp.json()) as { groupName?: string; pictureUrl?: string };
  } catch {
    return null;
  }
}

export type GroupMembershipStatus = 'member' | 'not_member' | 'unavailable';

/**
 * Authoritative single-user check against the class LINE group using the
 * Messaging API group member profile endpoint (available to all Official
 * Accounts, including non-verified ones). A 200 means the user is in the
 * group; a 404 means they are not (or the bot is no longer in the group);
 * any other outcome is treated as unverifiable so callers can fall back to
 * webhook-observed membership or fail closed.
 */
export async function checkGroupMembership(
  token: string,
  groupId: string,
  userId: string
): Promise<GroupMembershipStatus> {
  if (!token.trim() || !groupId.trim() || !userId.trim()) return 'unavailable';
  try {
    const resp = await fetch(
      `https://api.line.me/v2/bot/group/${encodeURIComponent(groupId)}/member/${encodeURIComponent(userId)}`,
      {
        headers: { Authorization: `Bearer ${token.trim()}` },
      }
    );
    if (resp.ok) return 'member';
    if (resp.status === 404) return 'not_member';
    return 'unavailable';
  } catch {
    return 'unavailable';
  }
}

export async function getLineUserProfile(
  token: string,
  userId: string,
  groupId?: string | null
): Promise<{ displayName?: string; pictureUrl?: string } | null> {
  if (!token.trim() || !userId.trim()) return null;
  try {
    const url = groupId
      ? `https://api.line.me/v2/bot/group/${encodeURIComponent(groupId)}/member/${encodeURIComponent(userId)}`
      : `https://api.line.me/v2/bot/profile/${encodeURIComponent(userId)}`;
    const resp = await fetch(url, {
      headers: { Authorization: `Bearer ${token.trim()}` },
    });
    if (!resp.ok) return null;
    return (await resp.json()) as { displayName?: string; pictureUrl?: string };
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Vega-Styled Flex Card Builders
// ---------------------------------------------------------------------------

export interface ScheduleCardClassInput {
  readonly period: Period;
  readonly periodName: string;
  readonly time: string;
  readonly subject: string;
  readonly todos: TodoItem[];
}

export interface ScheduleCardInput {
  readonly targetDate: string;
  readonly displayDateTitle: string;
  readonly isHoliday: boolean;
  readonly holidayName: string | null;
  readonly isWeekend: boolean;
  readonly exam: { readonly start: string; readonly end: string; readonly name: string } | null;
  readonly examCountdown: { readonly examName: string; readonly days: number } | null;
  readonly weather: DetailedWeatherForecast | null;
  readonly duties: DutyEntry[];
  readonly classes: ScheduleCardClassInput[];
  readonly siteUrl: string;
}

function buildTodoItemRow(item: TodoItem): Record<string, unknown> {
  const cat = getCategoryStyle(item);
  const cleanContent = cleanTaskText(item.text);
  const rawAuthor = item.author?.displayName ?? item.author?.name ?? '';
  const authorName = rawAuthor.replace(/^\[\d+\]\s*/, '').trim();

  return {
    type: 'box',
    layout: 'horizontal',
    margin: 'sm',
    alignItems: 'center',
    contents: [
      {
        type: 'box',
        layout: 'horizontal',
        backgroundColor: cat.tagBg,
        cornerRadius: 'sm',
        width: '46px',
        paddingTop: 'xs',
        paddingBottom: 'xs',
        justifyContent: 'center',
        alignItems: 'center',
        flex: 0,
        contents: [
          {
            type: 'text',
            text: cat.label,
            size: 'xxs',
            color: cat.textColor,
            weight: 'bold',
            align: 'center',
            flex: 0,
          },
        ],
      },
      {
        type: 'text',
        text: cleanContent,
        size: 'sm',
        color: VEGA_CARD.ink,
        weight: 'bold',
        margin: 'md',
        flex: 1,
        wrap: true,
      },
      ...(authorName
        ? [
            {
              type: 'text',
              text: authorName,
              size: 'xxs',
              color: VEGA_CARD.faint,
              flex: 0,
              align: 'end',
              margin: 'sm',
            },
          ]
        : []),
    ],
  };
}

export function buildTomorrowScheduleMessage(input: ScheduleCardInput): {
  text: string;
  flexMessage: Record<string, unknown>;
} {
  const dutyLines = input.duties.filter((d) => d.assignedList.length > 0);
  let text = `${input.displayDateTitle}\n`;
  if (input.weather) {
    text += `天氣預報：${input.weather.singleLineText}\n`;
  }
  if (dutyLines.length > 0) {
    text += `明天輪值：${dutyLines.map((d) => d.summaryText).join('；')}\n`;
  }
  text += '━━━━━━━━━━━━━━━\n';

  if (input.isHoliday) {
    text += `明日為${input.holidayName ?? '國定假日'}，國定假日放假。\n`;
  } else if (input.exam) {
    text += `明日為 ${input.exam.name}。\n`;
  } else if (input.isWeekend) {
    text += '明日為週末無排定課程。\n';
  } else if (input.classes.length === 0) {
    text += '明日無排定事項。\n';
  }

  if (!input.isHoliday && !input.isWeekend && input.classes.length > 0) {
    input.classes.forEach((cls, idx) => {
      text += cls.period === 9 ? '【其他事項】\n' : `【${cls.periodName} ${cls.subject}】\n`;
      for (const todo of cls.todos) {
        const cat = getCategoryStyle(todo);
        const clean = cleanTaskText(todo.text);
        const author = todo.author?.displayName ?? todo.author?.name ?? '';
        const authorSuffix = author ? ` (${author})` : '';
        text += `[${cat.label}] ${clean}${authorSuffix}\n`;
      }
      if (idx < input.classes.length - 1) text += '\n';
    });
  }

  if (!input.exam && input.examCountdown) {
    text += `\n距 ${input.examCountdown.examName} 還有 ${input.examCountdown.days} 天\n`;
  }

  const flexClassItems: Record<string, unknown>[] = [];

  if (input.isHoliday) {
    flexClassItems.push({
      type: 'box',
      layout: 'vertical',
      backgroundColor: VEGA_CARD.examBg,
      borderColor: VEGA_CARD.examLine,
      borderWidth: '1px',
      cornerRadius: 'md',
      paddingAll: 'lg',
      margin: 'lg',
      alignItems: 'center',
      contents: [
        {
          type: 'text',
          text: `明日為 ${input.holidayName ?? '國定假日'}，國定假日放假`,
          color: VEGA_CARD.exam,
          size: 'sm',
          weight: 'bold',
          align: 'center',
        },
      ],
    });
  } else if (input.exam) {
    flexClassItems.push({
      type: 'box',
      layout: 'vertical',
      backgroundColor: VEGA_CARD.examBg,
      borderColor: VEGA_CARD.examLine,
      borderWidth: '1px',
      cornerRadius: 'md',
      paddingAll: 'md',
      margin: 'lg',
      alignItems: 'center',
      contents: [
        {
          type: 'text',
          text: `明日為 ${input.exam.name}`,
          color: VEGA_CARD.exam,
          size: 'sm',
          weight: 'bold',
          align: 'center',
        },
      ],
    });
  } else if (input.isWeekend) {
    flexClassItems.push({
      type: 'box',
      layout: 'vertical',
      backgroundColor: VEGA_CARD.panel,
      cornerRadius: 'md',
      paddingAll: 'lg',
      margin: 'lg',
      alignItems: 'center',
      contents: [
        {
          type: 'text',
          text: '明日為週末無排定課程',
          color: VEGA_CARD.muted,
          size: 'sm',
          align: 'center',
        },
      ],
    });
  } else if (input.classes.length === 0) {
    flexClassItems.push({
      type: 'box',
      layout: 'vertical',
      backgroundColor: VEGA_CARD.panel,
      cornerRadius: 'md',
      paddingAll: 'lg',
      margin: 'lg',
      alignItems: 'center',
      contents: [
        {
          type: 'text',
          text: '明日無排定待辦事項',
          color: VEGA_CARD.muted,
          size: 'sm',
          align: 'center',
        },
      ],
    });
  }

  if (!input.isHoliday && !input.isWeekend && input.classes.length > 0) {
    input.classes.forEach((cls, idx) => {
      const todoItems = cls.todos.map(buildTodoItemRow);
      flexClassItems.push({
        type: 'box',
        layout: 'vertical',
        ...(idx > 0 || input.exam ? { margin: 'xl' } : {}),
        contents: [
          {
            type: 'box',
            layout: 'horizontal',
            alignItems: 'center',
            contents: [
              {
                type: 'box',
                layout: 'vertical',
                width: '3px',
                height: '13px',
                backgroundColor: VEGA_CARD.clay,
                cornerRadius: 'xs',
                flex: 0,
                contents: [],
              },
              {
                type: 'text',
                text: cls.period === 9 ? '其他事項' : `${cls.periodName} ${cls.subject}`,
                size: 'md',
                weight: 'bold',
                color: VEGA_CARD.ink,
                margin: 'sm',
                flex: 1,
              },
            ],
          },
          ...todoItems,
        ],
      });
      if (idx < input.classes.length - 1) {
        flexClassItems.push({
          type: 'separator',
          margin: 'xl',
          color: VEGA_CARD.line,
        });
      }
    });
  }

  if (!input.exam && input.examCountdown) {
    flexClassItems.push({
      type: 'box',
      layout: 'vertical',
      backgroundColor: VEGA_CARD.clayBg,
      borderColor: VEGA_CARD.clayLine,
      borderWidth: '1px',
      cornerRadius: 'md',
      paddingAll: 'md',
      margin: 'xl',
      alignItems: 'center',
      contents: [
        {
          type: 'text',
          text: `距 ${input.examCountdown.examName} 還有 ${input.examCountdown.days} 天`,
          size: 'sm',
          weight: 'bold',
          color: VEGA_CARD.clay,
          align: 'center',
        },
      ],
    });
  }

  const dutyBoxes =
    dutyLines.length === 0
      ? []
      : [
          {
            type: 'box',
            layout: 'vertical',
            margin: 'lg',
            paddingAll: 'md',
            cornerRadius: 'md',
            backgroundColor: VEGA_CARD.clayBg,
            spacing: 'xs',
            contents: [
              {
                type: 'text',
                text: '明天輪值',
                size: 'xs',
                weight: 'bold',
                color: VEGA_CARD.clay,
              },
              ...dutyLines.map((d) => ({
                type: 'box',
                layout: 'horizontal',
                spacing: 'md',
                contents: [
                  {
                    type: 'text',
                    text: d.title,
                    size: 'sm',
                    color: VEGA_CARD.inkSoft,
                    flex: 2,
                    wrap: true,
                  },
                  {
                    type: 'text',
                    text: d.assignedList.map((a) => a.label).join('、'),
                    size: 'sm',
                    weight: 'bold',
                    color: VEGA_CARD.ink,
                    flex: 3,
                    wrap: true,
                    align: 'end',
                  },
                ],
              })),
            ],
          },
        ];

  const cleanSiteUrl = input.siteUrl.replace(/\/+$/, '') || 'https://morrow.example.com';

  const flexMessage: Record<string, unknown> = {
    type: 'flex',
    altText: `${input.displayDateTitle} 課表與待辦事項`,
    contents: {
      type: 'bubble',
      size: 'mega',
      action: { type: 'uri', uri: cleanSiteUrl },
      styles: {
        body: { backgroundColor: VEGA_CARD.background },
        footer: { backgroundColor: VEGA_CARD.background },
      },
      body: {
        type: 'box',
        layout: 'vertical',
        paddingAll: 'xl',
        action: { type: 'uri', uri: cleanSiteUrl },
        contents: [
          {
            type: 'text',
            text: 'Morrow・Mo 的明日提醒',
            size: 'xxs',
            weight: 'bold',
            color: VEGA_CARD.faint,
          },
          {
            type: 'text',
            text: input.displayDateTitle,
            size: 'xxl',
            weight: 'bold',
            color: VEGA_CARD.ink,
            margin: 'xs',
            wrap: true,
          },
          ...(input.weather
            ? [
                {
                  type: 'box',
                  layout: 'vertical',
                  backgroundColor: VEGA_CARD.panel,
                  cornerRadius: 'md',
                  paddingAll: 'md',
                  margin: 'md',
                  contents: [
                    {
                      type: 'text',
                      size: 'xs',
                      wrap: true,
                      contents: [
                        {
                          type: 'span',
                          text: `${input.weather.cityName} ${input.weather.condition}`,
                          weight: 'bold',
                          color: VEGA_CARD.ink,
                        },
                        { type: 'span', text: ' · ', color: VEGA_CARD.faint },
                        {
                          type: 'span',
                          text: `${input.weather.tempMin}~${input.weather.tempMax}°C`,
                          color: VEGA_CARD.inkSoft,
                        },
                        { type: 'span', text: ' · ', color: VEGA_CARD.faint },
                        {
                          type: 'span',
                          text: `降雨率 ${input.weather.rainProb}%`,
                          color:
                            input.weather.rainProb >= 40 ? VEGA_CARD.rain : VEGA_CARD.muted,
                          weight: input.weather.rainProb >= 40 ? 'bold' : 'regular',
                        },
                      ],
                    },
                    ...(input.weather.tip
                      ? [
                          {
                            type: 'text',
                            text: input.weather.tip,
                            size: 'xxs',
                            color:
                              input.weather.rainProb >= 50 ? VEGA_CARD.rain : VEGA_CARD.muted,
                            margin: 'xs',
                            wrap: true,
                          },
                        ]
                      : []),
                  ],
                },
              ]
            : []),
          ...dutyBoxes,
          { type: 'separator', margin: 'lg', color: VEGA_CARD.line },
          {
            type: 'box',
            layout: 'vertical',
            margin: 'lg',
            contents: flexClassItems,
          },
        ],
      },
      footer: {
        type: 'box',
        layout: 'vertical',
        paddingAll: 'lg',
        paddingTop: 'none',
        contents: [
          {
            type: 'button',
            action: { type: 'uri', label: '開啟課表與待辦事項', uri: cleanSiteUrl },
            style: 'primary',
            color: VEGA_CARD.clay,
            height: 'sm',
          },
        ],
      },
    },
  };

  return { text, flexMessage };
}

export function createGroupWelcomeCard(
  groupId: string,
  remindTime: string,
  siteUrl: string
): Record<string, unknown> {
  const cleanSiteUrl = siteUrl.replace(/\/+$/, '') || 'https://morrow.example.com';
  return {
    type: 'flex',
    altText: '【Morrow 班級智慧課表】已加入群組並就緒',
    contents: {
      type: 'bubble',
      size: 'mega',
      header: {
        type: 'box',
        layout: 'vertical',
        backgroundColor: VEGA_CARD.sky,
        paddingAll: 'lg',
        contents: [
          {
            type: 'text',
            text: '高二10 · 班級課業智慧助理',
            size: 'xxs',
            color: VEGA_CARD.clay,
            weight: 'bold',
          },
          {
            type: 'text',
            text: 'Morrow 班級智慧課表',
            weight: 'bold',
            size: 'xl',
            color: VEGA_CARD.ink,
            margin: 'sm',
          },
          {
            type: 'text',
            text: '已成功加入本群組並就緒',
            size: 'xs',
            color: VEGA_CARD.muted,
            margin: 'xs',
            wrap: true,
          },
        ],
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
            backgroundColor: VEGA_CARD.panel,
            cornerRadius: 'sm',
            paddingAll: 'md',
            contents: [
              {
                type: 'text',
                text: `推播設定：每日 ${remindTime || '18:00'} 自動向本群組推播`,
                size: 'xs',
                color: VEGA_CARD.inkSoft,
                weight: 'bold',
              },
              {
                type: 'text',
                text: `群組識別碼：${groupId}`,
                size: 'xxs',
                color: VEGA_CARD.muted,
                wrap: true,
                margin: 'xs',
              },
            ],
          },
        ],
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
            color: VEGA_CARD.clay,
            height: 'sm',
            action: { type: 'uri', label: '開啟班級課表網站', uri: cleanSiteUrl },
          },
          {
            type: 'button',
            style: 'secondary',
            color: VEGA_CARD.line,
            height: 'sm',
            action: { type: 'uri', label: '查看使用說明', uri: `${cleanSiteUrl}/guide` },
          },
        ],
      },
    },
  };
}

export function createGroupBindCard(groupId: string, siteUrl: string): Record<string, unknown> {
  const cleanSiteUrl = siteUrl.replace(/\/+$/, '') || 'https://morrow.example.com';
  return {
    type: 'flex',
    altText: '群組綁定成功',
    contents: {
      type: 'bubble',
      size: 'mega',
      body: {
        type: 'box',
        layout: 'vertical',
        paddingAll: 'xl',
        contents: [
          { type: 'text', text: '群組綁定成功', weight: 'bold', size: 'xl', color: VEGA_CARD.ink },
          {
            type: 'text',
            text: '本群組已設為每日提醒推播目標',
            size: 'xs',
            color: VEGA_CARD.muted,
            margin: 'xs',
          },
          { type: 'separator', margin: 'md', color: VEGA_CARD.line },
          {
            type: 'text',
            text: `群組識別碼：${groupId}`,
            size: 'xxs',
            color: VEGA_CARD.muted,
            margin: 'lg',
            wrap: true,
          },
        ],
      },
      footer: {
        type: 'box',
        layout: 'vertical',
        paddingAll: 'md',
        contents: [
          {
            type: 'button',
            action: { type: 'uri', label: '開啟課表與待辦事項', uri: cleanSiteUrl },
            style: 'primary',
            color: VEGA_CARD.clay,
            height: 'sm',
          },
        ],
      },
    },
  };
}

export function createGroupInfoCard(
  groupId: string,
  isCurrentPushTarget: boolean,
  siteUrl: string
): Record<string, unknown> {
  const cleanSiteUrl = siteUrl.replace(/\/+$/, '') || 'https://morrow.example.com';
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
          { type: 'text', text: '群組識別資訊', weight: 'bold', size: 'xl', color: VEGA_CARD.ink },
          {
            type: 'text',
            text: isCurrentPushTarget ? '目前推播目標' : '未設為推播目標',
            size: 'xs',
            color: isCurrentPushTarget ? VEGA_CARD.bring : VEGA_CARD.muted,
            weight: 'bold',
            margin: 'xs',
          },
          { type: 'separator', margin: 'md', color: VEGA_CARD.line },
          {
            type: 'text',
            text: `群組 Group ID：${groupId || '未知'}`,
            size: 'xs',
            color: VEGA_CARD.muted,
            wrap: true,
            margin: 'lg',
          },
        ],
      },
      footer: {
        type: 'box',
        layout: 'vertical',
        paddingAll: 'md',
        contents: [
          {
            type: 'button',
            action: { type: 'uri', label: '開啟班級課表網站', uri: cleanSiteUrl },
            style: 'primary',
            color: VEGA_CARD.clay,
            height: 'sm',
          },
        ],
      },
    },
  };
}

export function createUserProfileCard(userId: string, siteUrl: string): Record<string, unknown> {
  const cleanSiteUrl = siteUrl.replace(/\/+$/, '') || 'https://morrow.example.com';
  return {
    type: 'flex',
    altText: '使用者識別碼',
    contents: {
      type: 'bubble',
      size: 'mega',
      body: {
        type: 'box',
        layout: 'vertical',
        paddingAll: 'xl',
        contents: [
          { type: 'text', text: '使用者識別資訊', weight: 'bold', size: 'xl', color: VEGA_CARD.ink },
          { type: 'separator', margin: 'md', color: VEGA_CARD.line },
          {
            type: 'text',
            text: `個人 User ID：${userId || '未知'}`,
            size: 'xs',
            color: VEGA_CARD.muted,
            wrap: true,
            margin: 'lg',
          },
        ],
      },
      footer: {
        type: 'box',
        layout: 'vertical',
        paddingAll: 'md',
        contents: [
          {
            type: 'button',
            action: { type: 'uri', label: '開啟課表與待辦事項', uri: cleanSiteUrl },
            style: 'primary',
            color: VEGA_CARD.clay,
            height: 'sm',
          },
        ],
      },
    },
  };
}

export function createAiTaskConfirmationCard(
  tasks: readonly AiParsedTask[],
  siteUrl: string,
  authorName = ''
): Record<string, unknown> {
  const cleanSiteUrl = siteUrl.replace(/\/+$/, '') || 'https://morrow.example.com';
  const contents = tasks.slice(0, 6).map((t) => {
    const isExam = t.category === 'exam';
    const isHw = t.category === 'homework';
    const isBring = t.category === 'bring';
    const badgeBg = isExam ? VEGA_CARD.examBg : isHw ? VEGA_CARD.homeworkBg : isBring ? VEGA_CARD.bringBg : VEGA_CARD.panel;
    const badgeColor = isExam ? VEGA_CARD.exam : isHw ? VEGA_CARD.homework : isBring ? VEGA_CARD.bring : VEGA_CARD.muted;
    const label = isExam ? '考試' : isHw ? '作業' : isBring ? '帶東西' : '事項';

    return {
      type: 'box',
      layout: 'vertical',
      backgroundColor: VEGA_CARD.panel,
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
              text: `第${t.week ?? 1}週 ${t.day_name} ${t.period_name}`,
              size: 'xs',
              color: VEGA_CARD.muted,
              weight: 'bold',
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
                { type: 'text', text: label, size: 'xxs', color: badgeColor, weight: 'bold' },
              ],
            },
          ],
        },
        {
          type: 'text',
          text: `${t.subject}：${t.content}`,
          size: 'sm',
          weight: 'bold',
          color: VEGA_CARD.ink,
          wrap: true,
          margin: 'sm',
        },
      ],
    };
  });

  return {
    type: 'flex',
    altText: `AI 課堂事項已登記：已新增 ${tasks.length} 筆事項至課表`,
    contents: {
      type: 'bubble',
      size: 'mega',
      header: {
        type: 'box',
        layout: 'vertical',
        backgroundColor: VEGA_CARD.sky,
        paddingAll: 'lg',
        contents: [
          { type: 'text', text: 'AI 課堂事項已登記', color: VEGA_CARD.ink, weight: 'bold', size: 'md' },
          {
            type: 'text',
            text: authorName
              ? `已由「${authorName}」登記以下事項至課表：`
              : '已辨識並登記以下事項至課表：',
            color: VEGA_CARD.muted,
            size: 'xs',
            margin: 'xs',
            wrap: true,
          },
        ],
      },
      body: { type: 'box', layout: 'vertical', paddingAll: 'md', contents },
      footer: {
        type: 'box',
        layout: 'vertical',
        paddingAll: 'md',
        contents: [
          {
            type: 'button',
            style: 'primary',
            color: VEGA_CARD.clay,
            height: 'sm',
            action: { type: 'uri', label: '查看新增的事項', uri: cleanSiteUrl },
          },
        ],
      },
    },
  };
}

export function createAiTaskDeletionCard(
  items: ReadonlyArray<{
    readonly text: string;
    readonly day_name?: string;
    readonly period_name?: string;
    readonly subject?: string;
  }>,
  siteUrl: string,
  authorName = ''
): Record<string, unknown> {
  const cleanSiteUrl = siteUrl.replace(/\/+$/, '') || 'https://morrow.example.com';
  const contents = items.slice(0, 8).map((it) => {
    const cleanText = cleanTaskText(it.text);
    const timeText = [it.day_name, it.period_name].filter(Boolean).join(' ').trim();
    return {
      type: 'box',
      layout: 'vertical',
      backgroundColor: VEGA_CARD.examBg,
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
              color: VEGA_CARD.exam,
              weight: 'bold',
            },
            {
              type: 'text',
              text: '已刪除',
              size: 'xxs',
              color: VEGA_CARD.exam,
              weight: 'bold',
            },
          ],
        },
        {
          type: 'text',
          text: it.subject ? `${it.subject}：${cleanText}` : cleanText,
          size: 'sm',
          weight: 'bold',
          color: VEGA_CARD.ink,
          wrap: true,
          margin: 'sm',
        },
      ],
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
        backgroundColor: VEGA_CARD.sky,
        paddingAll: 'lg',
        contents: [
          { type: 'text', text: 'AI 課堂事項已刪除', color: VEGA_CARD.ink, weight: 'bold', size: 'md' },
          {
            type: 'text',
            text: authorName
              ? `已由「${authorName}」自課表移除以下事項：`
              : '已自課表成功移除以下事項：',
            color: VEGA_CARD.muted,
            size: 'xs',
            margin: 'xs',
            wrap: true,
          },
        ],
      },
      body: { type: 'box', layout: 'vertical', paddingAll: 'md', contents },
      footer: {
        type: 'box',
        layout: 'vertical',
        paddingAll: 'md',
        contents: [
          {
            type: 'button',
            style: 'primary',
            color: VEGA_CARD.clay,
            height: 'sm',
            action: { type: 'uri', label: '查看課表與待辦事項', uri: cleanSiteUrl },
          },
        ],
      },
    },
  };
}

export function createPromptInjectionWarningCard(siteUrl: string): Record<string, unknown> {
  const cleanSiteUrl = siteUrl.replace(/\/+$/, '') || 'https://morrow.example.com';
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
        contents: [
          {
            type: 'box',
            layout: 'horizontal',
            alignItems: 'center',
            contents: [
              {
                type: 'box',
                layout: 'vertical',
                backgroundColor: VEGA_CARD.exam,
                cornerRadius: 'xs',
                paddingTop: 'xs',
                paddingBottom: 'xs',
                paddingStart: 'sm',
                paddingEnd: 'sm',
                contents: [
                  { type: 'text', text: '安全攔截', size: 'xxs', color: '#FFFFFF', weight: 'bold' },
                ],
              },
              {
                type: 'text',
                text: '偵測到異常控制指令',
                weight: 'bold',
                size: 'md',
                color: VEGA_CARD.ink,
                margin: 'md',
                flex: 1,
              },
            ],
          },
          {
            type: 'text',
            text: '系統已自動阻斷並拒絕執行該要求',
            size: 'xs',
            color: VEGA_CARD.muted,
            margin: 'sm',
          },
          { type: 'separator', margin: 'md', color: VEGA_CARD.line },
          {
            type: 'box',
            layout: 'vertical',
            margin: 'md',
            spacing: 'sm',
            backgroundColor: VEGA_CARD.panel,
            cornerRadius: 'md',
            paddingAll: 'md',
            contents: [
              {
                type: 'text',
                text: '攔截原因：輸入內容包含指令覆蓋、系統提示詞探測或非授權之控制語法。',
                size: 'xs',
                color: VEGA_CARD.inkSoft,
                wrap: true,
              },
              {
                type: 'text',
                text: '服務規範：Mo 僅限查詢與管理高二10班課表、小考與作業事項。',
                size: 'xs',
                color: VEGA_CARD.muted,
                wrap: true,
              },
            ],
          },
        ],
      },
      footer: {
        type: 'box',
        layout: 'vertical',
        paddingAll: 'lg',
        paddingTop: 'none',
        contents: [
          {
            type: 'button',
            action: { type: 'uri', label: '開啟課表系統', uri: cleanSiteUrl },
            style: 'secondary',
            height: 'sm',
            color: VEGA_CARD.line,
          },
        ],
      },
    },
  };
}

export function createSlideUploadZoneCard(
  zone: {
    id: number;
    title: string;
    subject?: string;
    submissionCount?: number;
    presentationDate?: string | null;
  } | null,
  siteUrl: string
): Record<string, unknown> {
  const cleanSiteUrl = (siteUrl || 'https://morrow.allenwesu.workers.dev').trim().replace(/\/+$/, '');
  const uploadUrl = zone ? `${cleanSiteUrl}/slides/?p=${zone.id}` : `${cleanSiteUrl}/slides/`;
  const deskUrl = zone ? `${cleanSiteUrl}/slides/desk/?p=${zone.id}` : `${cleanSiteUrl}/slides/desk/`;
  const titleText = zone ? zone.title : '簡報上傳區';
  const metaParts: string[] = [];
  if (zone?.subject) metaParts.push(zone.subject);
  if (zone?.presentationDate) metaParts.push(zone.presentationDate.replaceAll('-', '/'));
  if (zone && typeof zone.submissionCount === 'number') {
    metaParts.push(`目前 ${zone.submissionCount} 份`);
  }
  const subtitle = zone
    ? metaParts.length > 0
      ? `${metaParts.join(' · ')}｜支援上傳檔案或貼上雲端連結`
      : '點擊下方按鈕直接上傳到此區（支援檔案與雲端連結）'
    : '目前沒有開放中的指定上傳區，點此查看全部或使用臨時上傳';

  return {
    type: 'flex',
    altText: `簡報上傳區：${titleText}`,
    contents: {
      type: 'bubble',
      size: 'kilo',
      body: {
        type: 'box',
        layout: 'vertical',
        paddingAll: 'lg',
        backgroundColor: VEGA_CARD.background,
        contents: [
          {
            type: 'box',
            layout: 'horizontal',
            alignItems: 'center',
            contents: [
              {
                type: 'box',
                layout: 'vertical',
                backgroundColor: '#C44614',
                cornerRadius: 'sm',
                paddingTop: 'xs',
                paddingBottom: 'xs',
                paddingStart: 'sm',
                paddingEnd: 'sm',
                contents: [
                  {
                    type: 'text',
                    text: zone ? '簡報上傳區' : '快速上傳',
                    size: 'xxs',
                    color: '#FFFFFF',
                    weight: 'bold',
                  },
                ],
              },
              {
                type: 'text',
                text: titleText,
                weight: 'bold',
                size: 'md',
                color: VEGA_CARD.ink,
                margin: 'md',
                flex: 1,
                wrap: true,
              },
            ],
          },
          {
            type: 'text',
            text: subtitle,
            size: 'xs',
            color: VEGA_CARD.muted,
            margin: 'md',
            wrap: true,
          },
        ],
      },
      footer: {
        type: 'box',
        layout: 'vertical',
        spacing: 'sm',
        paddingAll: 'lg',
        paddingTop: 'none',
        contents: [
          {
            type: 'button',
            action: {
              type: 'uri',
              label: zone ? '上傳到此區' : '立即上傳簡報',
              uri: uploadUrl,
            },
            style: 'primary',
            height: 'sm',
            color: '#C44614',
          },
          {
            type: 'button',
            action: {
              type: 'uri',
              label: '班級電腦開啟',
              uri: deskUrl,
            },
            style: 'secondary',
            height: 'sm',
            color: VEGA_CARD.line,
          },
        ],
      },
    },
  };
}
