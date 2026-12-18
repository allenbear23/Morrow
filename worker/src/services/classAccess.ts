// Class-only access policy: a valid LINE account is not enough; the account
// must belong to the configured class LINE group. Membership is verified from
// webhook-observed group activity first (fast, no LINE API dependency), then
// from the LINE Messaging API group member profile endpoint for members who
// have not yet triggered a group webhook.

import { readEnvString, type WorkerEnv } from '../env.ts';
import {
  getSettings,
  isActiveGroupMember,
  upsertLineGroupMember,
} from '../db/repositories.ts';
import { checkGroupMembership } from './line.ts';

export type ClassAccessDenialCode =
  | 'GROUP_NOT_CONFIGURED'
  | 'GROUP_MEMBERSHIP_REQUIRED'
  | 'GROUP_MEMBERSHIP_UNVERIFIED';

export type ClassAccessResult =
  | { allowed: true }
  | {
      allowed: false;
      status: 403 | 503;
      code: ClassAccessDenialCode;
      error: string;
    };

export async function verifyClassAccess(
  env: WorkerEnv,
  user: { userId: string; displayName?: string; pictureUrl?: string }
): Promise<ClassAccessResult> {
  const settings = await getSettings(env);
  const groupId = (settings.line_group_id ?? '').trim();
  if (!groupId) {
    return {
      allowed: false,
      status: 503,
      code: 'GROUP_NOT_CONFIGURED',
      error: '管理員尚未設定班級 LINE 群組，暫時無法登入。請聯絡班級管理員。',
    };
  }

  const uid = user.userId.trim();
  if (!uid) {
    return {
      allowed: false,
      status: 403,
      code: 'GROUP_MEMBERSHIP_REQUIRED',
      error: '缺少 LINE 使用者識別碼，無法確認班級群組成員資格。',
    };
  }

  // Once observed in the configured group (join event, message, postback…),
  // membership is authoritative until a memberLeft event removes it.
  if (await isActiveGroupMember(env, groupId, uid)) {
    return { allowed: true };
  }

  const token = readEnvString(env, 'LINE_CHANNEL_ACCESS_TOKEN');
  const status = await checkGroupMembership(token, groupId, uid);
  if (status === 'member') {
    await upsertLineGroupMember(env, groupId, uid, {
      displayName: user.displayName ?? null,
      pictureUrl: user.pictureUrl ?? null,
    });
    return { allowed: true };
  }

  if (status === 'not_member') {
    return {
      allowed: false,
      status: 403,
      code: 'GROUP_MEMBERSHIP_REQUIRED',
      error:
        '僅限班級 LINE 群組成員登入。請先加入班級群組，並在群組中傳一則訊息後再回來登入。',
    };
  }

  return {
    allowed: false,
    status: 503,
    code: 'GROUP_MEMBERSHIP_UNVERIFIED',
    error:
      '目前無法確認班級 LINE 群組成員資格。請在班級群組傳一則訊息後再試一次。',
  };
}
