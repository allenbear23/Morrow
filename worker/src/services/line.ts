// LINE Messaging API client & OAuth verification using pure Web Fetch,
// plus Apple HIG + Liquid Glass Flex Message card builders.

import { getAllowlistedLineChannelIds, readEnvString, type WorkerEnv } from '../env.ts';
import { recordLinePushLog } from '../db/repositories.ts';
import {
  CATEGORY_LABELS,
  categorizeTaskText,
  cleanTaskText,
  type Period,
} from '../../../shared/school.ts';
import { clampWeek, isValidDateKey, schoolDayOfKey, weekOf } from '../../../shared/dates.ts';
import type { AiParsedTask, DutyEntry, TodoItem } from '../../../shared/contracts.ts';
import type { DetailedWeatherForecast } from './weather.ts';
import {
  buildGlassFlexBubble,
  buildPorcelainFlexBubble,
  FLEX_PRIMARY_CTA_LABEL,
  FLEX_RADIUS,
  FLEX_SPACE,
  flexDivider,
  flexGlassTile,
  flexPill,
  flexPillButton,
  flexQuietCard,
  flexText,
  getFlexTheme,
  normalizeSiteUrl,
  type FlexThemeTokens,
  type FlexTone,
} from './lineFlexTheme.ts';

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
  clayInk: '#8f2d06',
  clayBg: '#ffdcc2',
  clayLine: '#f7b98f',
  exam: '#8f1d16',
  examBg: '#ffd9d6',
  examLine: '#eda39c',
  homework: '#6b4200',
  homeworkBg: '#ffe7b3',
  homeworkLine: '#e5bd68',
  bring: '#2a5a12',
  bringBg: '#d6f0c6',
  bringLine: '#a0cd85',
  other: '#1c4a80',
  otherBg: '#d9e6f7',
  otherLine: '#a5bfe0',
  rain: '#1c4a80',
} as const;

export interface CategoryStyle {
  readonly type: 'exam' | 'homework' | 'bring' | 'other';
  readonly label: string;
  readonly color: string;
  readonly tagBg: string;
  readonly borderColor: string;
  readonly textColor: string;
  readonly tone: FlexTone;
}

export function getCategoryStyle(
  item: Pick<TodoItem, 'text' | 'category'>,
  theme: FlexThemeTokens = getFlexTheme('light')
): CategoryStyle {
  const cat = categorizeTaskText(item.text, item.category);
  const tone = theme.category[cat];
  return {
    type: cat,
    label: CATEGORY_LABELS[cat],
    color: tone.ink,
    tagBg: tone.bg,
    borderColor: tone.border,
    textColor: tone.ink,
    tone,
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
// Apple HIG + Tinted Liquid Glass Flex Card Builders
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

const AI_CONFIRM_DISPLAY_CAP = 6;
const AI_DELETE_DISPLAY_CAP = 8;

function buildTodoItemUri(
  cleanSiteUrl: string,
  week: number,
  day: number,
  period: Period,
  item: TodoItem
): string {
  const base = cleanSiteUrl.replace(/\/+$/, '');
  const itemToken = (item.createdAt || cleanTaskText(item.text) || item.text).trim();
  const params = new URLSearchParams({
    w: String(week),
    d: String(day),
    p: String(period),
  });
  if (itemToken) {
    params.set('item', itemToken);
  }
  return `${base}/?${params.toString()}`;
}

function buildTodoItemRow(
  item: TodoItem,
  theme: FlexThemeTokens,
  itemUri?: string
): Record<string, unknown> {
  const cat = getCategoryStyle(item, theme);
  const cleanContent = cleanTaskText(item.text);
  const rawDetail = typeof item.detail === 'string' ? item.detail.trim() : '';
  const detailPreview =
    rawDetail
      .split('\n')
      .map((line) => line.trim())
      .find((line) => line.length > 0) ?? '';
  const rawAuthor = item.author?.displayName ?? item.author?.name ?? '';
  const authorName = rawAuthor.replace(/^\[\d+\]\s*/, '').trim();

  const textStack: Record<string, unknown>[] = [
    flexText(cleanContent, {
      size: 'sm',
      weight: 'bold',
      color: theme.ink,
      wrap: true,
      lineSpacing: '4px',
    }),
  ];

  if (detailPreview) {
    textStack.push(
      flexText(detailPreview, {
        size: 'xs',
        color: theme.inkSecondary,
        wrap: true,
        maxLines: 1,
        lineSpacing: '3px',
        margin: FLEX_SPACE.xxs,
      })
    );
  }

  // Keep author metadata under the task line so long LINE nicknames never squeeze task text.
  if (authorName) {
    textStack.push(
      flexText(authorName, {
        size: 'xs',
        color: theme.inkTertiary,
        wrap: true,
        maxLines: 1,
        margin: FLEX_SPACE.xxs,
      })
    );
  }

  const rowContents: Record<string, unknown>[] = [
    flexPill(cat.label, cat.tone, { paddingX: '7px', paddingY: '2px' }),
    {
      type: 'box',
      layout: 'vertical',
      flex: 1,
      contents: textStack,
    },
  ];

  if (itemUri) {
    rowContents.push(
      flexText('›', {
        size: 'md',
        color: theme.inkTertiary,
        flex: 0,
      })
    );
  }

  return {
    type: 'box',
    layout: 'horizontal',
    alignItems: 'flex-start',
    spacing: FLEX_SPACE.sm,
    ...(itemUri
      ? {
          paddingTop: '4px',
          paddingBottom: '4px',
          cornerRadius: '8px',
          action: {
            type: 'uri',
            label: (cleanContent || '查看事項').slice(0, 20),
            uri: itemUri,
          },
        }
      : {}),
    contents: rowContents,
  };
}

export function buildTomorrowScheduleMessage(input: ScheduleCardInput): {
  text: string;
  flexMessage: Record<string, unknown>;
} {
  const theme = getFlexTheme('light');
  const dutyLines = input.duties.filter((d) => d.assignedList.length > 0);
  const cleanSiteUrl = normalizeSiteUrl(input.siteUrl);

  // Plain-text representation preserved for logs and text fallbacks.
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
        const cat = getCategoryStyle(todo, theme);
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

  // ---- Header: Airy Morrow sky/dawn 3-stop glass header ----
  const isSpecialDay = input.isHoliday || Boolean(input.exam);
  const headerGradient = isSpecialDay ? theme.gradients.skyWarm : theme.gradients.skyCalm;
  const totalTodos =
    !input.isHoliday && !input.isWeekend
      ? input.classes.reduce((sum, cls) => sum + cls.todos.length, 0)
      : 0;

  let statusPill: Record<string, unknown> | null = null;
  if (input.isHoliday) {
    statusPill = flexPill('國定假日', theme.status.brand);
  } else if (input.exam) {
    statusPill = flexPill('定期考', theme.status.danger);
  } else if (input.isWeekend) {
    statusPill = flexPill('週末', theme.status.neutral);
  } else if (totalTodos > 0) {
    statusPill = flexPill(`${totalTodos} 項待辦`, theme.status.info);
  }

  const headerContents: Record<string, unknown>[] = [
    {
      type: 'box',
      layout: 'horizontal',
      alignItems: 'center',
      spacing: FLEX_SPACE.sm,
      contents: [
        flexText('Morrow · 明日課表', {
          size: 'xs',
          weight: 'bold',
          color: isSpecialDay ? theme.brandTextStrong : theme.inkSecondary,
          flex: 1,
          wrap: true,
        }),
        ...(statusPill ? [statusPill] : []),
      ],
    },
    flexText(input.displayDateTitle, {
      size: 'xl',
      weight: 'bold',
      color: theme.ink,
      margin: '6px',
      wrap: true,
      lineSpacing: '4px',
    }),
  ];

  // Weather belongs in the sky: one compact frosted translucent strip inside the sky header.
  if (input.weather) {
    const weatherLines: Record<string, unknown>[] = [
      {
        type: 'text',
        size: 'xs',
        wrap: true,
        scaling: true,
        lineSpacing: '4px',
        contents: [
          {
            type: 'span',
            text: `${input.weather.cityName} ${input.weather.condition}`,
            weight: 'bold',
            color: theme.ink,
          },
          { type: 'span', text: ' · ', color: theme.inkMuted },
          {
            type: 'span',
            text: `${input.weather.tempMin}–${input.weather.tempMax}°C`,
            color: theme.inkSoft,
          },
          { type: 'span', text: ' · ', color: theme.inkMuted },
          {
            type: 'span',
            text: `降雨 ${input.weather.rainProb}%`,
            color: input.weather.rainProb >= 40 ? theme.rain : theme.inkSecondary,
            weight: input.weather.rainProb >= 40 ? 'bold' : 'regular',
          },
        ],
      },
    ];
    if (input.weather.tip) {
      weatherLines.push(
        flexText(input.weather.tip, {
          size: 'xs',
          color: input.weather.rainProb >= 50 ? theme.rain : theme.inkSecondary,
          wrap: true,
          lineSpacing: '4px',
          margin: FLEX_SPACE.xs,
        })
      );
    }
    headerContents.push(
      flexGlassTile(weatherLines, theme, {
        backgroundColor: theme.glassSoftBg,
        borderColor: theme.glassSoftBorder,
        paddingAll: '10px',
        margin: FLEX_SPACE.md,
      })
    );
  }

  // ---- Body: Calm porcelain surface with quiet hierarchy ----
  const bodyContents: Record<string, unknown>[] = [];

  if (dutyLines.length > 0) {
    const dutyRows: Record<string, unknown>[] = [
      flexText('明日值日', {
        size: 'xs',
        weight: 'bold',
        color: theme.inkSecondary,
      }),
    ];
    dutyLines.forEach((d, idx) => {
      if (idx > 0) {
        dutyRows.push(flexDivider(theme, FLEX_SPACE.sm));
      }
      dutyRows.push({
        type: 'box',
        layout: 'vertical',
        margin: idx === 0 ? '6px' : FLEX_SPACE.sm,
        spacing: FLEX_SPACE.xxs,
        contents: [
          flexText(d.title, {
            size: 'xs',
            color: theme.inkTertiary,
            wrap: true,
          }),
          flexText(d.assignedList.map((a) => a.label).join('、'), {
            size: 'sm',
            weight: 'bold',
            color: theme.ink,
            wrap: true,
            lineSpacing: '4px',
          }),
        ],
      });
    });

    bodyContents.push(
      flexQuietCard(dutyRows, theme, {
        paddingAll: FLEX_SPACE.md,
      })
    );
  }

  const scheduleSection: Record<string, unknown>[] = [];

  if (input.isHoliday) {
    scheduleSection.push(
      flexQuietCard(
        [
          flexText(`明日為 ${input.holidayName ?? '國定假日'}`, {
            size: 'md',
            weight: 'bold',
            color: theme.brandTextStrong,
            align: 'center',
            wrap: true,
          }),
          flexText('國定假日放假，無排定課程', {
            size: 'xs',
            color: theme.inkSecondary,
            align: 'center',
            wrap: true,
            margin: FLEX_SPACE.xs,
          }),
        ],
        theme,
        {
          backgroundColor: theme.brandSoftBg,
          borderColor: theme.brandSoftBorder,
          paddingAll: FLEX_SPACE.lg,
          alignItems: 'center',
        }
      )
    );
  } else if (input.exam) {
    scheduleSection.push(
      flexQuietCard(
        [
          flexText(`明日為 ${input.exam.name}`, {
            size: 'sm',
            weight: 'bold',
            color: theme.category.exam.ink,
            align: 'center',
            wrap: true,
          }),
        ],
        theme,
        {
          backgroundColor: theme.category.exam.bg,
          borderColor: theme.category.exam.border,
          paddingAll: FLEX_SPACE.md,
          alignItems: 'center',
        }
      )
    );
  } else if (input.isWeekend) {
    scheduleSection.push(
      flexQuietCard(
        [
          flexText('週末無排定課程', {
            size: 'sm',
            weight: 'bold',
            color: theme.inkSoft,
            align: 'center',
            wrap: true,
          }),
          flexText('好好休息，下週見', {
            size: 'xs',
            color: theme.inkTertiary,
            align: 'center',
            wrap: true,
            margin: FLEX_SPACE.xs,
          }),
        ],
        theme,
        {
          paddingAll: FLEX_SPACE.lg,
          alignItems: 'center',
        }
      )
    );
  } else if (input.classes.length === 0) {
    scheduleSection.push(
      flexQuietCard(
        [
          flexText('明天沒有待辦事項', {
            size: 'sm',
            weight: 'bold',
            color: theme.inkSoft,
            align: 'center',
            wrap: true,
          }),
          flexText('課表一切輕鬆', {
            size: 'xs',
            color: theme.inkTertiary,
            align: 'center',
            wrap: true,
            margin: FLEX_SPACE.xs,
          }),
        ],
        theme,
        {
          paddingAll: FLEX_SPACE.lg,
          alignItems: 'center',
        }
      )
    );
  }

  if (!input.isHoliday && !input.isWeekend && input.classes.length > 0) {
    const validTarget = isValidDateKey(input.targetDate);
    const targetWeek = validTarget ? clampWeek(weekOf(input.targetDate)) : null;
    const targetDay = validTarget ? schoolDayOfKey(input.targetDate) : null;

    input.classes.forEach((cls, idx) => {
      const title = cls.period === 9 ? '其他事項' : `${cls.periodName} ${cls.subject}`;
      const showTime = cls.period !== 9 && Boolean(cls.time.trim());
      const todoRows = cls.todos.map((todo) => {
        const itemUri =
          targetWeek !== null && targetDay !== null
            ? buildTodoItemUri(cleanSiteUrl, targetWeek, targetDay, cls.period, todo)
            : cleanSiteUrl;
        return buildTodoItemRow(todo, theme, itemUri);
      });

      scheduleSection.push({
        type: 'box',
        layout: 'vertical',
        ...(idx > 0 || input.exam ? { margin: '14px' } : {}),
        contents: [
          {
            type: 'box',
            layout: 'horizontal',
            alignItems: 'center',
            spacing: FLEX_SPACE.sm,
            contents: [
              {
                type: 'box',
                layout: 'vertical',
                width: '3px',
                height: '14px',
                backgroundColor: theme.brand,
                cornerRadius: FLEX_RADIUS.pill,
                flex: 0,
                contents: [],
              },
              flexText(title, {
                size: 'md',
                weight: 'bold',
                color: theme.ink,
                flex: 1,
                wrap: true,
                lineSpacing: '4px',
              }),
              ...(showTime
                ? [
                    flexText(cls.time.trim(), {
                      size: 'xs',
                      color: theme.inkTertiary,
                      flex: 0,
                      align: 'end',
                    }),
                  ]
                : []),
            ],
          },
          ...(todoRows.length > 0
            ? [
                {
                  type: 'box',
                  layout: 'vertical',
                  margin: FLEX_SPACE.sm,
                  spacing: FLEX_SPACE.sm,
                  contents: todoRows,
                },
              ]
            : []),
        ],
      });

      if (idx < input.classes.length - 1) {
        scheduleSection.push(flexDivider(theme, '14px'));
      }
    });
  }

  bodyContents.push({
    type: 'box',
    layout: 'vertical',
    margin: dutyLines.length > 0 ? FLEX_SPACE.lg : FLEX_SPACE.xs,
    contents: scheduleSection,
  });

  // Distinct quiet capsule for exam countdown (never competes visually with duties).
  if (!input.exam && input.examCountdown) {
    bodyContents.push({
      type: 'box',
      layout: 'horizontal',
      backgroundColor: theme.brandSoftBg,
      borderColor: theme.brandSoftBorder,
      borderWidth: '1px',
      cornerRadius: FLEX_RADIUS.pill,
      paddingTop: FLEX_SPACE.sm,
      paddingBottom: FLEX_SPACE.sm,
      paddingStart: FLEX_SPACE.md,
      paddingEnd: FLEX_SPACE.md,
      margin: FLEX_SPACE.lg,
      justifyContent: 'center',
      alignItems: 'center',
      contents: [
        flexText(`距離 ${input.examCountdown.examName} 還有 ${input.examCountdown.days} 天`, {
          size: 'xs',
          weight: 'bold',
          color: theme.brandTextStrong,
          align: 'center',
          wrap: true,
        }),
      ],
    });
  }

  const flexMessage = buildPorcelainFlexBubble({
    altText: `${input.displayDateTitle} 課表與待辦事項`,
    headerGradient,
    headerContents,
    bodyContents,
    footerContents: [
      flexPillButton({
        label: FLEX_PRIMARY_CTA_LABEL,
        uri: cleanSiteUrl,
        variant: 'primary',
        theme,
      }),
    ],
    actionUri: cleanSiteUrl,
    theme,
  });

  return { text, flexMessage };
}

export function createGroupWelcomeCard(
  _groupId: string,
  remindTime: string,
  siteUrl: string
): Record<string, unknown> {
  const theme = getFlexTheme('light');
  const cleanSiteUrl = normalizeSiteUrl(siteUrl);
  const displayTime = remindTime.trim() || '18:00';

  return buildGlassFlexBubble({
    altText: `Morrow 已加入群組，每日 ${displayTime} 提醒明日課表`,
    gradient: theme.gradients.skyDawn,
    actionUri: cleanSiteUrl,
    theme,
    contents: [
      {
        type: 'box',
        layout: 'horizontal',
        contents: [
          flexPill('高二 10 班', {
            bg: theme.glassSoftBg,
            border: theme.glassSoftBorder,
            ink: theme.inkSecondary,
          }),
        ],
      },
      flexText('嗨，我是 Mo', {
        size: 'xl',
        weight: 'bold',
        color: theme.ink,
        margin: FLEX_SPACE.sm,
        wrap: true,
      }),
      flexText('每天幫班上整理課表、考試與值日。', {
        size: 'sm',
        color: theme.inkSecondary,
        margin: FLEX_SPACE.xs,
        wrap: true,
      }),
      flexGlassTile(
        [
          {
            type: 'box',
            layout: 'horizontal',
            alignItems: 'center',
            spacing: FLEX_SPACE.sm,
            contents: [
              flexText('每日推播', { size: 'xs', color: theme.inkTertiary, flex: 0 }),
              flexText(`每天 ${displayTime}`, {
                size: 'sm',
                weight: 'bold',
                color: theme.ink,
                flex: 1,
                align: 'end',
                wrap: true,
              }),
            ],
          },
        ],
        theme,
        { margin: FLEX_SPACE.lg }
      ),
      flexPillButton({
        label: FLEX_PRIMARY_CTA_LABEL,
        uri: cleanSiteUrl,
        variant: 'primary',
        theme,
        margin: FLEX_SPACE.lg,
      }),
      flexPillButton({
        label: '使用說明',
        uri: `${cleanSiteUrl}/guide`,
        variant: 'glass',
        theme,
        margin: FLEX_SPACE.sm,
      }),
    ],
  });
}

export function createGroupBindCard(_groupId: string, siteUrl: string): Record<string, unknown> {
  const theme = getFlexTheme('light');
  const cleanSiteUrl = normalizeSiteUrl(siteUrl);

  return buildGlassFlexBubble({
    altText: '群組綁定成功，已設為每日推播目標',
    gradient: theme.gradients.skyMint,
    actionUri: cleanSiteUrl,
    theme,
    contents: [
      {
        type: 'box',
        layout: 'horizontal',
        contents: [flexPill('已完成綁定', theme.status.success)],
      },
      flexText('這個群組已綁定', {
        size: 'xl',
        weight: 'bold',
        color: theme.ink,
        margin: FLEX_SPACE.sm,
        wrap: true,
      }),
      flexText('每日課表與輪值將自動推播到這裡。', {
        size: 'sm',
        color: theme.inkSecondary,
        margin: FLEX_SPACE.xs,
        wrap: true,
      }),
      flexPillButton({
        label: FLEX_PRIMARY_CTA_LABEL,
        uri: cleanSiteUrl,
        variant: 'primary',
        theme,
        margin: FLEX_SPACE.lg,
      }),
    ],
  });
}

export function createGroupInfoCard(
  groupId: string,
  isCurrentPushTarget: boolean,
  siteUrl: string
): Record<string, unknown> {
  const theme = getFlexTheme('light');
  const cleanSiteUrl = normalizeSiteUrl(siteUrl);

  return buildGlassFlexBubble({
    altText: `群組識別碼：${groupId || '未知'}`,
    gradient: isCurrentPushTarget ? theme.gradients.skyMint : theme.gradients.skyCalm,
    actionUri: cleanSiteUrl,
    theme,
    contents: [
      {
        type: 'box',
        layout: 'horizontal',
        contents: [
          flexPill(
            isCurrentPushTarget ? '目前推播目標' : '未設為推播目標',
            isCurrentPushTarget ? theme.status.success : theme.status.neutral
          ),
        ],
      },
      flexText('群組資訊', {
        size: 'xl',
        weight: 'bold',
        color: theme.ink,
        margin: FLEX_SPACE.sm,
        wrap: true,
      }),
      flexGlassTile(
        [
          flexText('群組 Group ID', { size: 'xs', weight: 'bold', color: theme.inkTertiary }),
          flexText(groupId || '未知', {
            size: 'xs',
            color: theme.ink,
            margin: FLEX_SPACE.xs,
            wrap: true,
            lineSpacing: '4px',
          }),
        ],
        theme,
        { margin: FLEX_SPACE.lg }
      ),
      flexPillButton({
        label: FLEX_PRIMARY_CTA_LABEL,
        uri: cleanSiteUrl,
        variant: 'primary',
        theme,
        margin: FLEX_SPACE.lg,
      }),
    ],
  });
}

export function createUserProfileCard(userId: string, siteUrl: string): Record<string, unknown> {
  const theme = getFlexTheme('light');
  const cleanSiteUrl = normalizeSiteUrl(siteUrl);

  return buildGlassFlexBubble({
    altText: '你的 LINE 帳號資訊',
    gradient: theme.gradients.skyCalm,
    actionUri: cleanSiteUrl,
    theme,
    contents: [
      {
        type: 'box',
        layout: 'horizontal',
        contents: [flexPill('個人資訊', theme.status.info)],
      },
      flexText('你的 LINE 帳號', {
        size: 'xl',
        weight: 'bold',
        color: theme.ink,
        margin: FLEX_SPACE.sm,
        wrap: true,
      }),
      flexGlassTile(
        [
          flexText('個人 User ID', { size: 'xs', weight: 'bold', color: theme.inkTertiary }),
          flexText(userId || '未知', {
            size: 'xs',
            color: theme.ink,
            margin: FLEX_SPACE.xs,
            wrap: true,
            lineSpacing: '4px',
          }),
        ],
        theme,
        { margin: FLEX_SPACE.lg }
      ),
      flexPillButton({
        label: FLEX_PRIMARY_CTA_LABEL,
        uri: cleanSiteUrl,
        variant: 'primary',
        theme,
        margin: FLEX_SPACE.lg,
      }),
    ],
  });
}

export function createAiTaskConfirmationCard(
  tasks: readonly AiParsedTask[],
  siteUrl: string,
  authorName = ''
): Record<string, unknown> {
  const theme = getFlexTheme('light');
  const cleanSiteUrl = normalizeSiteUrl(siteUrl);
  const visibleTasks = tasks.slice(0, AI_CONFIRM_DISPLAY_CAP);
  const overflowCount = Math.max(0, tasks.length - visibleTasks.length);

  const taskTiles: Record<string, unknown>[] =
    visibleTasks.length > 0
      ? visibleTasks.map((t, idx) => {
          const cat = getCategoryStyle({ text: t.content, category: t.category }, theme);
          return flexGlassTile(
            [
              {
                type: 'box',
                layout: 'horizontal',
                alignItems: 'center',
                spacing: FLEX_SPACE.sm,
                contents: [
                  flexText(`第${t.week ?? 1}週 ${t.day_name} ${t.period_name}`, {
                    size: 'xs',
                    weight: 'bold',
                    color: theme.inkSecondary,
                    flex: 1,
                    wrap: true,
                  }),
                  flexPill(cat.label, cat.tone, { paddingX: FLEX_SPACE.sm, paddingY: '2px' }),
                ],
              },
              flexText(`${t.subject}：${t.content}`, {
                size: 'sm',
                weight: 'bold',
                color: theme.ink,
                margin: '6px',
                wrap: true,
                lineSpacing: '4px',
              }),
            ],
            theme,
            {
              paddingAll: FLEX_SPACE.md,
              margin: idx === 0 ? FLEX_SPACE.md : FLEX_SPACE.sm,
            }
          );
        })
      : [
          flexGlassTile(
            [
              flexText('尚未登記任何事項', {
                size: 'sm',
                color: theme.inkSecondary,
                align: 'center',
                wrap: true,
              }),
            ],
            theme,
            { paddingAll: FLEX_SPACE.md, margin: FLEX_SPACE.md, alignItems: 'center' }
          ),
        ];

  if (overflowCount > 0) {
    taskTiles.push({
      type: 'box',
      layout: 'horizontal',
      backgroundColor: theme.glassSoftBg,
      borderColor: theme.glassSoftBorder,
      borderWidth: '1px',
      cornerRadius: FLEX_RADIUS.pill,
      paddingTop: FLEX_SPACE.sm,
      paddingBottom: FLEX_SPACE.sm,
      paddingStart: FLEX_SPACE.md,
      paddingEnd: FLEX_SPACE.md,
      margin: FLEX_SPACE.sm,
      justifyContent: 'center',
      alignItems: 'center',
      contents: [
        flexText(`還有 ${overflowCount} 筆，點開課表看全部`, {
          size: 'xs',
          weight: 'bold',
          color: theme.brandTextStrong,
          align: 'center',
          wrap: true,
        }),
      ],
    });
  }

  return buildGlassFlexBubble({
    altText: `已登記 ${tasks.length} 筆課堂事項至課表`,
    gradient: theme.gradients.skyWarm,
    actionUri: cleanSiteUrl,
    theme,
    contents: [
      {
        type: 'box',
        layout: 'horizontal',
        alignItems: 'center',
        spacing: FLEX_SPACE.sm,
        contents: [
          flexPill('已登記', theme.status.success),
          flexText(`共 ${tasks.length} 筆`, {
            size: 'xs',
            weight: 'bold',
            color: theme.inkSecondary,
            flex: 1,
            align: 'end',
          }),
        ],
      },
      flexText('已記下課堂事項', {
        size: 'lg',
        weight: 'bold',
        color: theme.ink,
        margin: FLEX_SPACE.sm,
        wrap: true,
      }),
      flexText(
        authorName ? `由 ${authorName} 登記到班級課表` : '已同步更新到班級課表',
        {
          size: 'xs',
          color: theme.inkSecondary,
          margin: FLEX_SPACE.xs,
          wrap: true,
        }
      ),
      ...taskTiles,
      flexPillButton({
        label: FLEX_PRIMARY_CTA_LABEL,
        uri: cleanSiteUrl,
        variant: 'primary',
        theme,
        margin: FLEX_SPACE.lg,
      }),
    ],
  });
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
  const theme = getFlexTheme('light');
  const cleanSiteUrl = normalizeSiteUrl(siteUrl);
  const visibleItems = items.slice(0, AI_DELETE_DISPLAY_CAP);
  const overflowCount = Math.max(0, items.length - visibleItems.length);

  const deletedTiles: Record<string, unknown>[] =
    visibleItems.length > 0
      ? visibleItems.map((it, idx) => {
          const cleanText = cleanTaskText(it.text);
          const timeText = [it.day_name, it.period_name].filter(Boolean).join(' ').trim();
          return flexGlassTile(
            [
              {
                type: 'box',
                layout: 'horizontal',
                alignItems: 'center',
                spacing: FLEX_SPACE.sm,
                contents: [
                  flexText(timeText || '課表事項', {
                    size: 'xs',
                    weight: 'bold',
                    color: theme.category.exam.ink,
                    flex: 1,
                    wrap: true,
                  }),
                  flexPill('已刪除', theme.status.danger, { paddingX: FLEX_SPACE.sm, paddingY: '2px' }),
                ],
              },
              flexText(it.subject ? `${it.subject}：${cleanText}` : cleanText, {
                size: 'sm',
                weight: 'bold',
                color: theme.ink,
                margin: '6px',
                wrap: true,
                lineSpacing: '4px',
              }),
            ],
            theme,
            {
              borderColor: theme.glassRoseTileBorder,
              paddingAll: FLEX_SPACE.md,
              margin: idx === 0 ? FLEX_SPACE.md : FLEX_SPACE.sm,
            }
          );
        })
      : [
          flexGlassTile(
            [
              flexText('沒有移除任何事項', {
                size: 'sm',
                color: theme.inkSecondary,
                align: 'center',
                wrap: true,
              }),
            ],
            theme,
            {
              borderColor: theme.glassRoseTileBorder,
              paddingAll: FLEX_SPACE.md,
              margin: FLEX_SPACE.md,
              alignItems: 'center',
            }
          ),
        ];

  if (overflowCount > 0) {
    deletedTiles.push({
      type: 'box',
      layout: 'horizontal',
      backgroundColor: theme.glassSoftBg,
      borderColor: theme.glassRoseTileBorder,
      borderWidth: '1px',
      cornerRadius: FLEX_RADIUS.pill,
      paddingTop: FLEX_SPACE.sm,
      paddingBottom: FLEX_SPACE.sm,
      paddingStart: FLEX_SPACE.md,
      paddingEnd: FLEX_SPACE.md,
      margin: FLEX_SPACE.sm,
      justifyContent: 'center',
      alignItems: 'center',
      contents: [
        flexText(`還有 ${overflowCount} 筆，點開課表看全部`, {
          size: 'xs',
          weight: 'bold',
          color: theme.category.exam.ink,
          align: 'center',
          wrap: true,
        }),
      ],
    });
  }

  return buildGlassFlexBubble({
    altText: `已從課表移除 ${items.length} 筆事項`,
    gradient: theme.gradients.skyRose,
    actionUri: cleanSiteUrl,
    theme,
    contents: [
      {
        type: 'box',
        layout: 'horizontal',
        alignItems: 'center',
        spacing: FLEX_SPACE.sm,
        contents: [
          flexPill('已移除', theme.status.danger),
          flexText(`共 ${items.length} 筆`, {
            size: 'xs',
            weight: 'bold',
            color: theme.category.exam.ink,
            flex: 1,
            align: 'end',
          }),
        ],
      },
      flexText('已從課表移除事項', {
        size: 'lg',
        weight: 'bold',
        color: theme.ink,
        margin: FLEX_SPACE.sm,
        wrap: true,
      }),
      flexText(
        authorName ? `由 ${authorName} 協助更新課表` : '課表已同步更新',
        {
          size: 'xs',
          color: theme.inkSecondary,
          margin: FLEX_SPACE.xs,
          wrap: true,
        }
      ),
      ...deletedTiles,
      flexPillButton({
        label: FLEX_PRIMARY_CTA_LABEL,
        uri: cleanSiteUrl,
        variant: 'primary',
        theme,
        margin: FLEX_SPACE.lg,
      }),
    ],
  });
}

export function createPromptInjectionWarningCard(siteUrl: string): Record<string, unknown> {
  const theme = getFlexTheme('light');
  const cleanSiteUrl = normalizeSiteUrl(siteUrl);

  return buildGlassFlexBubble({
    altText: '安全提醒：這則訊息無法由 Mo 處理',
    gradient: theme.gradients.skyRose,
    actionUri: cleanSiteUrl,
    theme,
    contents: [
      {
        type: 'box',
        layout: 'horizontal',
        contents: [flexPill('安全提醒', theme.status.danger)],
      },
      flexText('這則訊息無法由 Mo 處理', {
        size: 'lg',
        weight: 'bold',
        color: theme.ink,
        margin: FLEX_SPACE.sm,
        wrap: true,
      }),
      flexText('為了保護班級課表，已略過這次要求。', {
        size: 'sm',
        color: theme.inkSecondary,
        margin: FLEX_SPACE.xs,
        wrap: true,
      }),
      flexGlassTile(
        [
          flexText('Mo 負責協助高二 10 班整理課表、考試與作業，不支援更改系統規則或執行控制指令。', {
            size: 'xs',
            color: theme.inkSoft,
            wrap: true,
            lineSpacing: '5px',
          }),
          flexText('想記小考或作業，直接留言給我就好。', {
            size: 'xs',
            color: theme.inkSecondary,
            margin: FLEX_SPACE.sm,
            wrap: true,
            lineSpacing: '5px',
          }),
        ],
        theme,
        {
          borderColor: theme.glassRoseTileBorder,
          margin: FLEX_SPACE.lg,
        }
      ),
      flexPillButton({
        label: FLEX_PRIMARY_CTA_LABEL,
        uri: cleanSiteUrl,
        variant: 'glass',
        theme,
        margin: FLEX_SPACE.lg,
      }),
    ],
  });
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
  const theme = getFlexTheme('light');
  const cleanSiteUrl = normalizeSiteUrl(siteUrl);
  const uploadUrl = zone ? `${cleanSiteUrl}/slides/?p=${zone.id}` : `${cleanSiteUrl}/slides/`;
  const deskUrl = zone
    ? `${cleanSiteUrl}/slides/desk/?p=${zone.id}`
    : `${cleanSiteUrl}/slides/desk/`;
  const titleText = zone ? zone.title : '簡報上傳區';

  const dateText = zone?.presentationDate ? zone.presentationDate.replaceAll('-', '/') : '';
  const hasSubjectOrDate = Boolean(zone?.subject || dateText);
  const hasCount = Boolean(zone && typeof zone.submissionCount === 'number');

  const tileContents: Record<string, unknown>[] = [];
  if (hasSubjectOrDate) {
    tileContents.push({
      type: 'box',
      layout: 'horizontal',
      alignItems: 'center',
      spacing: FLEX_SPACE.sm,
      contents: [
        flexText(zone?.subject || '報告日期', {
          size: zone?.subject ? 'sm' : 'xs',
          weight: zone?.subject ? 'bold' : 'regular',
          color: zone?.subject ? theme.ink : theme.inkTertiary,
          flex: 1,
          wrap: true,
          lineSpacing: '4px',
        }),
        ...(dateText
          ? [
              flexText(dateText, {
                size: 'xs',
                weight: 'bold',
                color: theme.inkSecondary,
                flex: 0,
                align: 'end',
              }),
            ]
          : []),
      ],
    });
  }

  if (hasCount && zone) {
    if (tileContents.length > 0) {
      tileContents.push(flexDivider(theme, '10px'));
    }
    tileContents.push({
      type: 'box',
      layout: 'horizontal',
      alignItems: 'center',
      spacing: FLEX_SPACE.sm,
      ...(tileContents.length > 0 ? { margin: '10px' } : {}),
      contents: [
        flexText('目前已交', {
          size: 'xs',
          color: theme.inkTertiary,
          flex: 1,
        }),
        flexText(`${zone.submissionCount} 份`, {
          size: 'sm',
          weight: 'bold',
          color: theme.ink,
          flex: 0,
          align: 'end',
        }),
      ],
    });
  }

  if (tileContents.length === 0) {
    tileContents.push(
      flexText(
        zone
          ? '點下方按鈕即可直接上傳到此區，支援檔案或雲端連結。'
          : '目前沒有開放中的指定上傳區，點此查看全部或使用臨時上傳。',
        {
          size: 'sm',
          color: theme.inkSoft,
          wrap: true,
          lineSpacing: '5px',
        }
      )
    );
  }

  return buildGlassFlexBubble({
    altText: `簡報上傳區：${titleText}`,
    gradient: theme.gradients.skyDawn,
    actionUri: uploadUrl,
    theme,
    contents: [
      {
        type: 'box',
        layout: 'horizontal',
        contents: [
          flexPill(
            zone ? '簡報上傳區' : '快速上傳',
            zone ? theme.status.brand : theme.status.info
          ),
        ],
      },
      flexText(titleText, {
        size: 'xl',
        weight: 'bold',
        color: theme.ink,
        margin: FLEX_SPACE.sm,
        wrap: true,
        lineSpacing: '4px',
      }),
      flexGlassTile(tileContents, theme, { margin: FLEX_SPACE.md }),
      flexPillButton({
        label: zone ? '上傳簡報' : '立即上傳',
        uri: uploadUrl,
        variant: 'primary',
        theme,
        margin: FLEX_SPACE.lg,
      }),
      flexPillButton({
        label: '班級電腦開啟',
        uri: deskUrl,
        variant: 'glass',
        theme,
        margin: FLEX_SPACE.sm,
      }),
    ],
  });
}

// ---------------------------------------------------------------------------
// Pre-designed AI Answer Flex Card Templates (LLM selects enum, never raw JSON)
// ---------------------------------------------------------------------------

export interface AiAnswerCardItem {
  readonly label: string;
  readonly value: string;
  readonly tag?: 'exam' | 'homework' | 'bring' | 'other' | undefined;
}

export interface AiAnswerCardData {
  readonly template: 'qa_answer' | 'schedule_brief' | 'duty_notice' | 'quick_tip';
  readonly badge?: string | undefined;
  readonly title?: string | undefined;
  readonly items?: readonly AiAnswerCardItem[] | undefined;
  readonly cta?: 'timetable' | 'slides' | 'mo' | 'none' | undefined;
  readonly source_note?: string | undefined;
}

function clampCardText(raw: string | undefined, maxLen: number): string {
  const cleaned = (raw ?? '').replace(/\s+/g, ' ').trim();
  if (!cleaned) return '';
  return cleaned.length <= maxLen ? cleaned : `${cleaned.slice(0, Math.max(1, maxLen - 1))}…`;
}

function resolveAiAnswerCta(
  cta: AiAnswerCardData['cta'],
  cleanSiteUrl: string
): { readonly label: string; readonly uri: string } | null {
  if (cta === 'none') return null;
  if (cta === 'slides') return { label: '開啟簡報區', uri: `${cleanSiteUrl}/slides/` };
  if (cta === 'mo') return { label: '開啟 Mo 助理', uri: `${cleanSiteUrl}/mo/` };
  return { label: FLEX_PRIMARY_CTA_LABEL, uri: cleanSiteUrl };
}

export function createAiAnswerCard(
  card: AiAnswerCardData,
  answerText: string,
  siteUrl?: string
): Record<string, unknown> {
  const theme = getFlexTheme('light');
  const cleanSiteUrl = normalizeSiteUrl(siteUrl);
  const safeAnswer = clampCardText(answerText, 240) || '已為你整理好資訊。';
  const safeItems = (card.items ?? [])
    .slice(0, 6)
    .map((item) => ({
      label: clampCardText(item.label, 24),
      value: clampCardText(item.value, 80),
      tag: item.tag,
    }))
    .filter((item) => item.label || item.value);
  const sourceNote = clampCardText(card.source_note, 28);
  const cta = resolveAiAnswerCta(card.cta, cleanSiteUrl);

  const templateMeta = {
    qa_answer: {
      gradient: theme.gradients.skyCalm,
      pillTone: theme.status.info,
      defaultBadge: '課表回覆',
      defaultTitle: 'Mo 幫你查到了',
    },
    schedule_brief: {
      gradient: theme.gradients.skyDawn,
      pillTone: theme.status.brand,
      defaultBadge: '課表摘要',
      defaultTitle: '整理好的事項',
    },
    duty_notice: {
      gradient: theme.gradients.skyMint,
      pillTone: theme.status.success,
      defaultBadge: '輪值查詢',
      defaultTitle: '輪值與值日名單',
    },
    quick_tip: {
      gradient: theme.gradients.skyWarm,
      pillTone: theme.status.brand,
      defaultBadge: '小提醒',
      defaultTitle: '目前沒有相關紀錄',
    },
  }[card.template];

  const badgeText = clampCardText(card.badge, 10) || templateMeta.defaultBadge;
  const titleText = clampCardText(card.title, 24) || templateMeta.defaultTitle;

  const contents: Record<string, unknown>[] = [
    {
      type: 'box',
      layout: 'horizontal',
      contents: [flexPill(badgeText, templateMeta.pillTone)],
    },
    flexText(titleText, {
      size: 'lg',
      weight: 'bold',
      color: theme.ink,
      margin: FLEX_SPACE.sm,
      wrap: true,
      lineSpacing: '4px',
    }),
  ];

  if (card.template === 'schedule_brief' && safeItems.length > 0) {
    safeItems.forEach((item, idx) => {
      const tagTone = item.tag ? theme.category[item.tag] : null;
      const tagLabel = item.tag ? CATEGORY_LABELS[item.tag] : '';
      contents.push(
        flexGlassTile(
          [
            {
              type: 'box',
              layout: 'horizontal',
              alignItems: 'center',
              spacing: FLEX_SPACE.sm,
              contents: [
                flexText(item.label || '課表事項', {
                  size: 'xs',
                  weight: 'bold',
                  color: theme.inkSecondary,
                  flex: 1,
                  wrap: true,
                }),
                ...(tagTone && tagLabel
                  ? [flexPill(tagLabel, tagTone, { paddingX: '7px', paddingY: '2px' })]
                  : []),
              ],
            },
            flexText(item.value || item.label, {
              size: 'sm',
              weight: 'bold',
              color: theme.ink,
              margin: '6px',
              wrap: true,
              lineSpacing: '4px',
            }),
          ],
          theme,
          {
            paddingAll: FLEX_SPACE.md,
            margin: idx === 0 ? FLEX_SPACE.md : FLEX_SPACE.sm,
          }
        )
      );
    });
  } else if (card.template === 'duty_notice' && safeItems.length > 0) {
    const dutyRows: Record<string, unknown>[] = [];
    safeItems.forEach((item, idx) => {
      if (idx > 0) {
        dutyRows.push(flexDivider(theme, '10px'));
      }
      dutyRows.push({
        type: 'box',
        layout: 'vertical',
        ...(idx > 0 ? { margin: '10px' } : {}),
        spacing: FLEX_SPACE.xxs,
        contents: [
          ...(item.label
            ? [
                flexText(item.label, {
                  size: 'xs',
                  weight: 'bold',
                  color: theme.inkTertiary,
                  wrap: true,
                }),
              ]
            : []),
          flexText(item.value || item.label, {
            size: 'sm',
            weight: 'bold',
            color: theme.ink,
            wrap: true,
            lineSpacing: '4px',
          }),
        ],
      });
    });
    contents.push(flexGlassTile(dutyRows, theme, { margin: FLEX_SPACE.md }));
  } else {
    const tileRows: Record<string, unknown>[] = [
      flexText(safeAnswer, {
        size: 'sm',
        color: card.template === 'quick_tip' ? theme.inkSoft : theme.ink,
        wrap: true,
        lineSpacing: '5px',
      }),
    ];

    if (safeItems.length > 0) {
      safeItems.forEach((item) => {
        tileRows.push(flexDivider(theme, '10px'));
        tileRows.push({
          type: 'box',
          layout: 'vertical',
          margin: '10px',
          spacing: FLEX_SPACE.xxs,
          contents: [
            ...(item.label
              ? [
                  flexText(item.label, {
                    size: 'xs',
                    weight: 'bold',
                    color: theme.inkTertiary,
                    wrap: true,
                  }),
                ]
              : []),
            flexText(item.value || item.label, {
              size: 'sm',
              weight: 'bold',
              color: theme.ink,
              wrap: true,
              lineSpacing: '4px',
            }),
          ],
        });
      });
    }

    contents.push(flexGlassTile(tileRows, theme, { margin: FLEX_SPACE.md }));
  }

  if (sourceNote) {
    contents.push(
      flexText(sourceNote, {
        size: 'xs',
        color: theme.inkTertiary,
        margin: '10px',
        wrap: true,
      })
    );
  }

  if (cta) {
    contents.push(
      flexPillButton({
        label: cta.label,
        uri: cta.uri,
        variant: 'primary',
        theme,
        margin: FLEX_SPACE.lg,
      })
    );
  }

  return buildGlassFlexBubble({
    altText: `${titleText}：${safeAnswer}`,
    gradient: templateMeta.gradient,
    ...(cta ? { actionUri: cta.uri } : {}),
    theme,
    contents,
  });
}
