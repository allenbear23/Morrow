// LINE Messaging API Webhook handler for Cloudflare Workers.
// Verifies x-line-signature via Web Crypto HMAC-SHA256 before parsing events.

import { Hono } from 'hono';
import { readEnvString, type WorkerEnv } from '../env.ts';
import { getCached, invalidateCachePrefix, setCached } from '../db/cache.ts';
import {
  deletePendingTask,
  formatLineGroupHistoryForAi,
  getAllTodos,
  getPendingTask,
  getSettings,
  getUser,
  isActiveGroupMember,
  isUserAdmin,
  listRecentLineGroupMessages,
  markLineGroupMemberLeft,
  recordLineGroupMessage,
  recordLinePushLog,
  revokeStudentSessionsForUser,
  setSetting,
  upsertLineGroup,
  upsertLineGroupMember,
} from '../db/repositories.ts';
import {
  createRateLimiter,
  verifyLineWebhookSignature,
  type AppEnv,
} from '../security.ts';
import { createPresentation, listPresentations } from '../db/presentations.ts';
import {
  checkGroupMembership,
  createAiAnswerCard,
  createAiTaskConfirmationCard,
  createAiTaskDeletionCard,
  createGroupBindCard,
  createGroupInfoCard,
  createGroupWelcomeCard,
  createPromptInjectionWarningCard,
  createSlideUploadZoneCard,
  createUserProfileCard,
  getGroupSummary,
  getLineUserProfile,
  sendLineReplyMessage,
  type AiAnswerCardData,
} from '../services/line.ts';
import {
  MAX_AI_INPUT_CHARS,
  MAX_QA_INPUT_CHARS,
  appendTasksToTodos,
  deleteTasksFromTodos,
  isPromptInjectionAttempt,
  mightBeScheduleRelated,
  parseTasksWithGemini,
} from '../services/aiParser.ts';
import { invalidateTodosCache } from '../services/edgeCache.ts';
import { buildClassroomContextForAi } from '../services/googleClassroom.ts';
import {
  MANUAL_BRIDGE_TRIGGER_UNTIL_KEY,
  buildDutiesContextForAi,
  buildTomorrowPreview,
} from '../services/reminder.ts';
import { getTaipeiNowParts } from '../../../shared/dates.ts';

const BOT_MENTION = new RegExp('[@＠]Mo(?![A-Za-z])', 'i');
const BOT_MENTION_ALL = new RegExp('[@＠]Mo(?![A-Za-z])', 'gi');
const SCHEDULE_COMMANDS = new Set(['課表', '明日課表', '明天課表']);

const MAX_WEBHOOK_BODY_BYTES = 1_048_576; // 1 MiB
const WEBHOOK_EVENT_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
const WEBHOOK_EVENT_CLEANUP_INTERVAL_MS = 60 * 60 * 1000;
const GROUP_SYNC_CACHE_TTL_MS = 6 * 60 * 60 * 1000; // 6 hours per isolate
const GROUP_MEMBER_SEEN_TTL_MS = 60 * 60 * 1000; // 1 hour per isolate

// Per-isolate replay guard, group AI cooldown & cleanup throttle
const processedReplyTokens = new Set<string>();
const groupCooldowns = new Map<string, number>();
let lastWebhookEventCleanupAt = 0;

interface LineWebhookEvent {
  webhookEventId?: string;
  type?: string;
  replyToken?: string;
  source?: {
    type?: string;
    groupId?: string;
    roomId?: string;
    userId?: string;
  };
  message?: {
    type?: string;
    text?: string;
  };
  postback?: {
    data?: string;
  };
  joined?: {
    members?: Array<{ userId?: string }>;
  };
  left?: {
    members?: Array<{ userId?: string }>;
  };
}

async function canUseScheduleCommand(
  env: WorkerEnv,
  lineCred: string,
  configuredGroupId: string,
  source: NonNullable<LineWebhookEvent['source']>
): Promise<boolean> {
  const groupId = source.groupId || source.roomId || '';
  // Configured class group: always allowed.
  if (groupId && configuredGroupId && groupId === configuredGroupId) {
    return true;
  }

  const uid = (source.userId ?? '').trim();
  if (!uid) return false;

  // Admins may preview schedule cards in 1-on-1 DMs or unrelated test groups
  // (last_daily_schedule_date is still only written for the configured class group).
  if (await isUserAdmin(env, uid, true).catch(() => false)) {
    return true;
  }

  // Non-admins in unrelated groups are rejected.
  if (groupId) {
    return false;
  }

  // 1-on-1 DM for non-admins: require verified active membership in configuredGroupId.
  if (!configuredGroupId) return false;
  if (await isActiveGroupMember(env, configuredGroupId, uid).catch(() => false)) {
    return true;
  }
  const membership = await checkGroupMembership(lineCred, configuredGroupId, uid);
  if (membership === 'member') {
    await upsertLineGroupMember(env, configuredGroupId, uid).catch(() => undefined);
    return true;
  }
  return false;
}

async function processWebhookEvents(
  env: WorkerEnv,
  events: readonly LineWebhookEvent[]
): Promise<void> {
  const settings = await getSettings(env);
  const lineCred = readEnvString(env, 'LINE_CHANNEL_ACCESS_TOKEN');
  const siteUrl =
    settings.site_url || readEnvString(env, 'SITE_URL') || 'https://morrow.example.com';
  let configuredGroupId = (settings.line_group_id ?? '').trim();

  const nowMs = Date.now();
  let sawReplayProtectedEvent = false;

  for (const evt of events) {
    try {
      const webhookEventId =
        typeof evt.webhookEventId === 'string' ? evt.webhookEventId.trim() : '';
      if (webhookEventId) {
        sawReplayProtectedEvent = true;
        // Persisted replay protection: skip events already accepted before.
        // Semantics are at-most-once per webhookEventId: the row is recorded when
        // the event is accepted, so a retry after a mid-processing crash is skipped.
        // If the replay table is unavailable (e.g. migration not applied), fail open so
        // a database problem does not drop valid webhook events.
        try {
          const inserted = await env.DB.prepare(
            'INSERT OR IGNORE INTO webhook_events (event_id, received_at) VALUES (?, ?)'
          )
            .bind(webhookEventId, nowMs)
            .run();
          if (Number(inserted.meta?.changes ?? 0) === 0) continue;
        } catch (err) {
          console.error('[webhook] replay store unavailable', err);
        }
      }

      if (evt.replyToken) {
        if (processedReplyTokens.has(evt.replyToken)) continue;
        processedReplyTokens.add(evt.replyToken);
        if (processedReplyTokens.size > 500) {
          const oldest = processedReplyTokens.values().next().value;
          if (oldest) processedReplyTokens.delete(oldest);
        }
      }

      const source = evt.source ?? {};
      const groupId = source.groupId || source.roomId || '';

      // Refresh group metadata only on join or once per 6-hour isolate window
      // instead of firing an external LINE HTTP call + D1 write on every chat message.
      if (groupId && evt.type !== 'leave') {
        const groupSyncKey = `webhook_group_sync:${groupId}`;
        if (evt.type === 'join' || !getCached<boolean>(groupSyncKey, nowMs)) {
          const summary = lineCred ? await getGroupSummary(lineCred, groupId) : null;
          await upsertLineGroup(
            env,
            groupId,
            summary?.groupName ?? null,
            summary?.pictureUrl ?? null
          ).catch(() => undefined);
          setCached(groupSyncKey, true, GROUP_SYNC_CACHE_TTL_MS, nowMs);
        }
      }

      if (evt.type === 'join' && groupId && evt.replyToken && lineCred) {
        const card = createGroupWelcomeCard(groupId, settings.remind_time || '18:00', siteUrl);
        await sendLineReplyMessage(lineCred, evt.replyToken, card).catch(() => undefined);
        continue;
      }

      if (evt.type === 'leave' && groupId) {
        invalidateCachePrefix(`webhook_group_sync:${groupId}`);
        invalidateCachePrefix(`webhook_member_seen:${groupId}:`);
        if (configuredGroupId === groupId) {
          configuredGroupId = '';
          await setSetting(env, 'line_group_id', '').catch(() => undefined);
        }
        continue;
      }

      // Track membership of the configured class group from signed webhooks.
      // Only this group is recorded; unrelated groups the bot may be in are ignored.
      if (groupId && configuredGroupId && groupId === configuredGroupId) {
        if (evt.type === 'memberJoined') {
          for (const member of evt.joined?.members ?? []) {
            const uid = member.userId?.trim();
            if (uid) {
              await upsertLineGroupMember(env, groupId, uid).catch(() => undefined);
              setCached(`webhook_member_seen:${groupId}:${uid}`, true, GROUP_MEMBER_SEEN_TTL_MS, nowMs);
            }
          }
          continue;
        }

        if (evt.type === 'memberLeft') {
          for (const member of evt.left?.members ?? []) {
            const uid = member.userId?.trim();
            if (!uid) continue;
            invalidateCachePrefix(`webhook_member_seen:${groupId}:${uid}`);
            await markLineGroupMemberLeft(env, groupId, uid).catch(() => undefined);
            await revokeStudentSessionsForUser(env, uid).catch(() => undefined);
          }
          continue;
        }

        if (evt.type !== 'join' && evt.type !== 'leave') {
          const uid = source.userId?.trim();
          if (uid) {
            const memberSeenKey = `webhook_member_seen:${groupId}:${uid}`;
            if (!getCached<boolean>(memberSeenKey, nowMs)) {
              await upsertLineGroupMember(env, groupId, uid).catch(() => undefined);
              setCached(memberSeenKey, true, GROUP_MEMBER_SEEN_TTL_MS, nowMs);
            }
          }
        }
      }

      if (evt.type === 'message' && evt.replyToken && lineCred) {
        if (evt.message?.type !== 'text' || !evt.message.text) continue;
        const text = evt.message.text.trim();

        const mentionCmd = BOT_MENTION.test(text)
          ? text.replace(BOT_MENTION_ALL, '').trim()
          : '';
        const isScheduleMention = SCHEDULE_COMMANDS.has(mentionCmd);
        const SLIDE_CARD_KEYWORDS = new Set(['簡報', '上傳簡報', '交簡報', '簡報上傳', '簡報上傳區']);
        const isPlainSlideKeyword =
          text === '上傳簡報' || text === '交簡報' || text === '簡報上傳' || text === '簡報上傳區';
        const isSlideMention =
          SLIDE_CARD_KEYWORDS.has(mentionCmd) ||
          mentionCmd === '開簡報' ||
          mentionCmd.startsWith('開簡報 ');
        const isSlashCmd =
          text.startsWith('/') ||
          text.startsWith('／') ||
          isScheduleMention ||
          isSlideMention ||
          isPlainSlideKeyword;

        if (isSlashCmd) {
          const cleanCmd = isScheduleMention || isSlideMention
            ? mentionCmd
            : isPlainSlideKeyword
              ? text
              : text.replace(new RegExp('^[/／]'), '').trim();
          const cleanCmdLower = cleanCmd.toLowerCase();

          if (SCHEDULE_COMMANDS.has(cleanCmd)) {
            const allowed = await canUseScheduleCommand(env, lineCred, configuredGroupId, source);
            if (!allowed) {
              continue;
            }
            const preview = await buildTomorrowPreview(env);
            let replyOk = false;
            try {
              await sendLineReplyMessage(lineCred, evt.replyToken, preview.flexMessage);
              replyOk = true;
            } catch (err) {
              console.error('[webhook] reply_schedule failed', err);
            }
            if (replyOk) {
              // Intentional trade-off: when /課表 (or @Mo 課表) succeeds inside the
              // configured class group, record last_daily_schedule_date so the 18:00 cron
              // does not spam the class again that evening. Never set this on reply failure,
              // in 1-on-1 DMs, in unrelated groups, or during a manual test bridge trigger.
              if (source.type === 'group' && configuredGroupId && groupId === configuredGroupId) {
                const skipRow = await env.DB.prepare('SELECT value FROM settings WHERE key = ?')
                  .bind(MANUAL_BRIDGE_TRIGGER_UNTIL_KEY)
                  .first<{ value?: string }>()
                  .catch(() => null);
                const skipUntil = Number(skipRow?.value ?? 0);
                if (Number.isFinite(skipUntil) && skipUntil > Date.now()) {
                  await setSetting(env, MANUAL_BRIDGE_TRIGGER_UNTIL_KEY, '').catch(() => undefined);
                } else {
                  const todayKey = getTaipeiNowParts().dateKey;
                  await setSetting(env, 'last_daily_schedule_date', todayKey).catch(() => undefined);
                }
              }
              await recordLinePushLog(env, {
                targetId: groupId,
                messageType: 'reply_schedule',
                status: 'success',
              }).catch(() => undefined);
            } else {
              await recordLinePushLog(env, {
                targetId: groupId,
                messageType: 'reply_schedule',
                status: 'failed',
                errorMessage: 'reply_failed',
              }).catch(() => undefined);
            }
          } else if (
            SLIDE_CARD_KEYWORDS.has(cleanCmd) ||
            cleanCmdLower === 'slides' ||
            cleanCmd === '開簡報' ||
            cleanCmd.startsWith('開簡報 ')
          ) {
            const allowed = await canUseScheduleCommand(env, lineCred, configuredGroupId, source);
            if (!allowed) {
              continue;
            }
            const isCreateZone = cleanCmd === '開簡報' || cleanCmd.startsWith('開簡報 ');
            if (isCreateZone) {
              const adminOk = source.userId
                ? await isUserAdmin(env, source.userId, true)
                : false;
              if (!adminOk) {
                await sendLineReplyMessage(lineCred, evt.replyToken, {
                  type: 'text',
                  text: '權限不足：只有管理員可以使用「/開簡報」建立新的上傳區。',
                }).catch(() => undefined);
                continue;
              }
              const todayKey = getTaipeiNowParts().dateKey;
              const customTitle = cleanCmd.slice('開簡報'.length).trim().slice(0, 80);
              const title = customTitle || `${todayKey.slice(5).replace('-', '/')} 簡報上傳區`;
              const created = await createPresentation(
                env,
                {
                  title,
                  subject: '',
                  description: '',
                  mode: 'individual',
                  presentationDate: todayKey,
                  allowLate: true,
                  status: 'open',
                },
                source.userId ?? 'admin'
              );
              const card = createSlideUploadZoneCard(created, siteUrl);
              await sendLineReplyMessage(lineCred, evt.replyToken, card).catch(() => undefined);
            } else {
              const allZones = await listPresentations(env, '');
              const openZones = allZones
                .filter((z) => z.status === 'open')
                .sort((a, b) => b.id - a.id);
              const latestZone = openZones[0] ?? null;
              const card = createSlideUploadZoneCard(latestZone, siteUrl);
              await sendLineReplyMessage(lineCred, evt.replyToken, card).catch(() => undefined);
            }
          } else if (cleanCmdLower === '群組id' || cleanCmdLower === 'groupid') {
            const card = groupId
              ? createGroupInfoCard(groupId, groupId === configuredGroupId, siteUrl)
              : createUserProfileCard(source.userId ?? '', siteUrl);
            await sendLineReplyMessage(lineCred, evt.replyToken, card).catch(() => undefined);
          } else if (cleanCmd === '綁定' || cleanCmd === '綁定群組' || cleanCmdLower === 'bind') {
            if (!groupId) {
              await sendLineReplyMessage(lineCred, evt.replyToken, {
                type: 'text',
                text: '綁定指令僅限於 LINE 群組中使用。',
              }).catch(() => undefined);
            } else {
              const adminOk = source.userId
                ? await isUserAdmin(env, source.userId, true)
                : false;
              if (!adminOk) {
                await sendLineReplyMessage(lineCred, evt.replyToken, {
                  type: 'text',
                  text: '權限不足：推播群組設定僅限「系統管理員」操作。',
                }).catch(() => undefined);
              } else {
                configuredGroupId = groupId;
                await setSetting(env, 'line_group_id', groupId);
                const bindCard = createGroupBindCard(groupId, siteUrl);
                await sendLineReplyMessage(lineCred, evt.replyToken, bindCard).catch(() => undefined);
              }
            }
          } else if (
            cleanCmd === '介紹' ||
            cleanCmd === '使用說明' ||
            cleanCmd === '功能' ||
            cleanCmd === '說明' ||
            cleanCmdLower === 'help' ||
            cleanCmd === '?'
          ) {
            const card = createGroupWelcomeCard(
              groupId || '個人頻道',
              settings.remind_time || '18:00',
              siteUrl
            );
            await sendLineReplyMessage(lineCred, evt.replyToken, card).catch(() => undefined);
          }
          continue;
        }

        const isFromPushGroup = Boolean(configuredGroupId && groupId && groupId === configuredGroupId);
        const hasMention = BOT_MENTION.test(text);

        if (!isFromPushGroup) {
          if (hasMention && !groupId) {
            await sendLineReplyMessage(lineCred, evt.replyToken, {
              type: 'text',
              text: '@Mo AI 課表功能僅限於「班級官方推播群組」內使用，請至班級群組中使用。',
            }).catch(() => undefined);
          }
          continue;
        }

        const cleanText = text.replace(BOT_MENTION_ALL, '').trim();

        const resolveSenderName = async (): Promise<string> => {
          if (!source.userId) return '同學';
          const cachedUser = await getUser(env, source.userId).catch(() => null);
          return cachedUser?.displayName || '同學';
        };

        if (!hasMention) {
          if (isPromptInjectionAttempt(cleanText)) {
            // Never proactively post warning cards into unmentioned group chat.
            continue;
          }

          if (!mightBeScheduleRelated(cleanText) || cleanText.length > MAX_QA_INPUT_CHARS) {
            const senderName = await resolveSenderName();
            await recordLineGroupMessage(env, {
              groupId,
              senderName,
              role: 'user',
              content: cleanText,
            }).catch(() => undefined);
            continue;
          }

          const now = Date.now();
          const cooldownKey = `query_${groupId}`;
          const inCooldown = now - (groupCooldowns.get(cooldownKey) ?? 0) < 3000;
          if (inCooldown) {
            const senderName = await resolveSenderName();
            await recordLineGroupMessage(env, {
              groupId,
              senderName,
              role: 'user',
              content: cleanText,
            }).catch(() => undefined);
            continue;
          }
          groupCooldowns.set(cooldownKey, now);

          try {
            const [allTodos, dutiesContext, classroomContext, recentMsgs, senderName] =
              await Promise.all([
                getAllTodos(env),
                buildDutiesContextForAi(env),
                buildClassroomContextForAi(env).catch(() => ''),
                listRecentLineGroupMessages(env, groupId).catch(() => []),
                resolveSenderName(),
              ]);
            const groupHistoryContext = formatLineGroupHistoryForAi(recentMsgs);
            await recordLineGroupMessage(env, {
              groupId,
              senderName,
              role: 'user',
              content: cleanText,
            }).catch(() => undefined);

            const parsedResult = await parseTasksWithGemini(env, cleanText, [], {
              allTodos,
              dutiesContext,
              classroomContext,
              groupHistoryContext,
            });
            if (parsedResult.action === 'answer' && parsedResult.answer) {
              await sendLineReplyMessage(lineCred, evt.replyToken, {
                type: 'text',
                text: parsedResult.answer,
              }).catch(() => undefined);
              await recordLineGroupMessage(env, {
                groupId,
                senderName: 'Mo',
                role: 'assistant',
                content: parsedResult.answer,
              }).catch(() => undefined);
            }
          } catch {
            // Ignore silent Q&A failures in group chat
          }
          continue;
        }

        // @Mo mentioned in official push group
        if (!cleanText || cleanText.length < 2) {
          await sendLineReplyMessage(lineCred, evt.replyToken, {
            type: 'text',
            text: [
              '您好！請在 @Mo 後面附上課表問題或欲登記/刪除的課堂事項。',
              '例如：「@Mo 明天要考數學嗎」或「@Mo 明天第三節數學小考」。',
            ].join('\n'),
          }).catch(() => undefined);
          continue;
        }

        if (cleanText.length > MAX_AI_INPUT_CHARS) {
          await sendLineReplyMessage(lineCred, evt.replyToken, {
            type: 'text',
            text: `訊息內容過長（目前 ${cleanText.length} 字，限制 ${MAX_AI_INPUT_CHARS} 字以內）。請精簡內容後再標註 @Mo。`,
          }).catch(() => undefined);
          continue;
        }

        if (isPromptInjectionAttempt(cleanText)) {
          await sendLineReplyMessage(
            lineCred,
            evt.replyToken,
            createPromptInjectionWarningCard(siteUrl)
          ).catch(() => undefined);
          continue;
        }

        const now = Date.now();
        const cooldownKey = `mention_${groupId || source.userId || 'global'}`;
        if (now - (groupCooldowns.get(cooldownKey) ?? 0) < 3000) continue;
        groupCooldowns.set(cooldownKey, now);

        try {
          const [allTodos, dutiesContext, classroomContext, recentMsgs, senderName] =
            await Promise.all([
              getAllTodos(env),
              buildDutiesContextForAi(env),
              buildClassroomContextForAi(env).catch(() => ''),
              listRecentLineGroupMessages(env, groupId).catch(() => []),
              resolveSenderName(),
            ]);
          const groupHistoryContext = formatLineGroupHistoryForAi(recentMsgs);
          await recordLineGroupMessage(env, {
            groupId,
            senderName,
            role: 'user',
            content: cleanText,
          }).catch(() => undefined);

          const parsedResult = await parseTasksWithGemini(env, cleanText, [], {
            allTodos,
            dutiesContext,
            classroomContext,
            groupHistoryContext,
          });

          if (parsedResult.action === 'injection_blocked') {
            await sendLineReplyMessage(
              lineCred,
              evt.replyToken,
              createPromptInjectionWarningCard(siteUrl)
            ).catch(() => undefined);
          } else if (parsedResult.action === 'answer' && parsedResult.answer) {
            const answerText = parsedResult.answer;
            const rawCard = parsedResult.card;
            const shouldUseCard = Boolean(
              rawCard &&
                rawCard.template !== 'plain_text' &&
                ((rawCard.items?.length ?? 0) >= 2 || answerText.length >= 30)
            );
            let repliedWithCard = false;
            if (shouldUseCard && rawCard && rawCard.template !== 'plain_text') {
              const cardData: AiAnswerCardData = {
                template: rawCard.template,
                ...(rawCard.badge ? { badge: rawCard.badge } : {}),
                ...(rawCard.title ? { title: rawCard.title } : {}),
                ...(rawCard.items && rawCard.items.length > 0
                  ? {
                      items: rawCard.items.map((item) => ({
                        label: item.label,
                        value: item.value,
                        ...(item.tag ? { tag: item.tag } : {}),
                      })),
                    }
                  : {}),
                ...(rawCard.cta ? { cta: rawCard.cta } : {}),
                ...(rawCard.source_note ? { source_note: rawCard.source_note } : {}),
              };
              try {
                const cardMessage = createAiAnswerCard(cardData, answerText, siteUrl);
                await sendLineReplyMessage(lineCred, evt.replyToken, cardMessage);
                repliedWithCard = true;
              } catch {
                // Fall back cleanly to plain text if Flex card build or LINE delivery fails.
              }
            }
            if (!repliedWithCard) {
              await sendLineReplyMessage(lineCred, evt.replyToken, {
                type: 'text',
                text: answerText,
              }).catch(() => undefined);
            }
            await recordLineGroupMessage(env, {
              groupId,
              senderName: 'Mo',
              role: 'assistant',
              content: answerText,
            }).catch(() => undefined);
          } else if (parsedResult.action === 'delete') {
            const requesterUserId = (source.userId ?? '').trim();
            // Only verified admins may delete other members' items; fail closed on errors.
            const requesterIsAdmin = requesterUserId
              ? await isUserAdmin(env, requesterUserId, true).catch(() => false)
              : false;
            const { deletedCount, deletedItems, error: delError } = await deleteTasksFromTodos(
              env,
              parsedResult,
              allTodos,
              { requesterUserId, isAdmin: requesterIsAdmin }
            );
            if (!delError && deletedCount > 0) {
              await invalidateTodosCache();
            }
            if (delError) {
              await sendLineReplyMessage(lineCred, evt.replyToken, {
                type: 'text',
                text: delError,
              }).catch(() => undefined);
            } else if (deletedCount > 0) {
              const existingUser = source.userId
                ? await getUser(env, source.userId).catch(() => null)
                : null;
              const authorName = existingUser?.displayName || '同學';
              await sendLineReplyMessage(
                lineCred,
                evt.replyToken,
                createAiTaskDeletionCard(deletedItems, siteUrl, authorName)
              ).catch(() => undefined);
            } else {
              await sendLineReplyMessage(lineCred, evt.replyToken, {
                type: 'text',
                text: '未在課表中找到符合條件的事項可刪除。',
              }).catch(() => undefined);
            }
          } else if (parsedResult.tasks.length > 0) {
            const [userProfile, existingUser] = await Promise.all([
              source.userId ? getLineUserProfile(lineCred, source.userId, groupId) : null,
              source.userId ? getUser(env, source.userId).catch(() => null) : null,
            ]);
            const authorName =
              existingUser?.displayName || userProfile?.displayName || '同學';
            const pictureUrl = userProfile?.pictureUrl || existingUser?.pictureUrl || '';
            const seatNumber = existingUser?.seatNumber ?? null;

            await appendTasksToTodos(env, parsedResult.tasks, {
              userId: source.userId ?? '',
              name: authorName,
              displayName: authorName,
              pictureUrl,
              seatNumber,
            });
            await invalidateTodosCache();

            await sendLineReplyMessage(
              lineCred,
              evt.replyToken,
              createAiTaskConfirmationCard(parsedResult.tasks, siteUrl, authorName)
            ).catch(() => undefined);
          } else {
            await sendLineReplyMessage(lineCred, evt.replyToken, {
              type: 'text',
              text: '未在訊息中辨識出具體的事項或問題。請確認包含星期、節次/科目或待辦內容。',
            }).catch(() => undefined);
          }
        } catch {
          await sendLineReplyMessage(lineCred, evt.replyToken, {
            type: 'text',
            text: 'AI 解析服務暫時忙碌中，請稍後再試或直接至課表網站手動登記。',
          }).catch(() => undefined);
        }
        continue;
      }

      if (evt.type === 'postback' && evt.postback?.data && lineCred) {
        const params = new URLSearchParams(evt.postback.data);
        const action = params.get('action');
        const taskId = params.get('taskId');
        if (!taskId) continue;

        if (action === 'confirm_ai_task') {
          if (configuredGroupId && groupId && groupId !== configuredGroupId) {
            if (evt.replyToken) {
              await sendLineReplyMessage(lineCred, evt.replyToken, {
                type: 'text',
                text: '僅限班級官方推播群組成員可執行此確認操作。',
              }).catch(() => undefined);
            }
            continue;
          }
          const entry = await getPendingTask(env, taskId);
          if (!entry || !entry.createdByUserId || entry.createdByUserId !== source.userId) {
            if (evt.replyToken) {
              await sendLineReplyMessage(lineCred, evt.replyToken, {
                type: 'text',
                text: '此確認卡片已過期或已處理完畢。',
              }).catch(() => undefined);
            }
            continue;
          }
          const claimed = await deletePendingTask(env, taskId);
          if (!claimed) {
            if (evt.replyToken) {
              await sendLineReplyMessage(lineCred, evt.replyToken, {
                type: 'text',
                text: '此確認卡片已過期或已處理完畢。',
              }).catch(() => undefined);
            }
            continue;
          }
          const [profile, existingUser] = await Promise.all([
            source.userId ? getLineUserProfile(lineCred, source.userId, groupId) : null,
            source.userId ? getUser(env, source.userId).catch(() => null) : null,
          ]);
          const authorName = existingUser?.displayName || profile?.displayName || '同學';
          await appendTasksToTodos(env, entry.tasks, {
            userId: source.userId ?? '',
            name: authorName,
            displayName: authorName,
            pictureUrl: profile?.pictureUrl || existingUser?.pictureUrl || '',
            seatNumber: existingUser?.seatNumber ?? null,
          });
          await invalidateTodosCache();
          if (evt.replyToken) {
            await sendLineReplyMessage(
              lineCred,
              evt.replyToken,
              createAiTaskConfirmationCard(entry.tasks, siteUrl, authorName)
            ).catch(() => undefined);
          }
        } else if (action === 'dismiss_ai_task') {
          const entry = await getPendingTask(env, taskId);
          if (!entry || !entry.createdByUserId || entry.createdByUserId !== source.userId) {
            if (evt.replyToken) {
              await sendLineReplyMessage(lineCred, evt.replyToken, {
                type: 'text',
                text: '此確認卡片已過期或已處理完畢。',
              }).catch(() => undefined);
            }
            continue;
          }
          await deletePendingTask(env, taskId);
          if (evt.replyToken) {
            await sendLineReplyMessage(lineCred, evt.replyToken, {
              type: 'text',
              text: '已忽略該排程項目，未寫入課表。',
            }).catch(() => undefined);
          }
        }
      }
    } catch (err) {
      console.error('[webhook] event processing failed', {
        eventType: evt.type,
        webhookEventId: evt.webhookEventId,
        err,
      });
    }
  }

  if (
    sawReplayProtectedEvent &&
    nowMs - lastWebhookEventCleanupAt > WEBHOOK_EVENT_CLEANUP_INTERVAL_MS
  ) {
    lastWebhookEventCleanupAt = nowMs;
    await env.DB.prepare('DELETE FROM webhook_events WHERE received_at < ?')
      .bind(nowMs - WEBHOOK_EVENT_RETENTION_MS)
      .run()
      .catch(() => undefined);
  }
}

const webhookBodyDecoder = new TextDecoder();

async function readLimitedWebhookRawBody(
  request: Request,
  maxBytes: number
): Promise<{ ok: true; text: string } | { ok: false; tooLarge: boolean }> {
  const contentLengthHeader = request.headers.get('content-length');
  if (contentLengthHeader !== null) {
    const contentLength = Number(contentLengthHeader);
    if (Number.isFinite(contentLength) && contentLength > maxBytes) {
      return { ok: false, tooLarge: true };
    }
  }

  if (!request.body) return { ok: true, text: '' };

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        try {
          await reader.cancel();
        } catch {
          // Stream may already be closed.
        }
        return { ok: false, tooLarge: true };
      }
      chunks.push(value);
    }
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // Ignore lock release failures on closed streams.
    }
  }

  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { ok: true, text: webhookBodyDecoder.decode(merged) };
}

export function createWebhookRoutes(): Hono<AppEnv> {
  const router = new Hono<AppEnv>();

  const webhookLimiter = createRateLimiter({
    windowMs: 60_000,
    maxRequests: 300,
    message: 'Webhook 請求量過大，請稍後再試',
  });

  router.post('/api/webhook', webhookLimiter, async (c) => {
    const channelVerifier = readEnvString(c.env, 'LINE_CHANNEL_SECRET');
    if (!channelVerifier) {
      return c.json(
        { success: false, error: 'Channel secret not configured', code: 'MISSING_SECRET' },
        503
      );
    }

    let bodyResult: { ok: true; text: string } | { ok: false; tooLarge: boolean };
    try {
      bodyResult = await readLimitedWebhookRawBody(c.req.raw, MAX_WEBHOOK_BODY_BYTES);
    } catch {
      return c.json(
        { success: false, error: '無法讀取請求內容', code: 'INVALID_BODY' },
        400
      );
    }
    if (!bodyResult.ok) {
      return c.json(
        { success: false, error: '請求內容過大', code: 'PAYLOAD_TOO_LARGE' },
        413
      );
    }
    const rawBody = bodyResult.text;
    const signature = c.req.header('x-line-signature');
    const valid = await verifyLineWebhookSignature(rawBody, channelVerifier, signature);
    if (!valid) {
      c.header('Cache-Control', 'no-store');
      return c.json(
        { success: false, error: 'Invalid signature', code: 'INVALID_SIGNATURE' },
        401
      );
    }

    let payload: { events?: LineWebhookEvent[] } = {};
    try {
      payload = JSON.parse(rawBody) as { events?: LineWebhookEvent[] };
    } catch {
      return c.json({ success: false, error: 'Invalid JSON', code: 'INVALID_JSON' }, 400);
    }

    const events = Array.isArray(payload.events) ? payload.events : [];
    const work = processWebhookEvents(c.env, events);

    // Use waitUntil in Workers runtime; await in test runtimes without ExecutionContext
    let hasExecutionCtx = false;
    try {
      c.executionCtx.waitUntil(work);
      hasExecutionCtx = true;
    } catch {
      hasExecutionCtx = false;
    }
    if (!hasExecutionCtx) {
      await work;
    }

    return c.json({ success: true });
  });

  return router;
}
