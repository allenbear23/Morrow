// Class-only access policy: a valid LINE account is not enough; the account
// must belong to the configured class LINE group. At sign-in, membership is
// checked against the LINE Messaging API group member profile endpoint; if
// that lookup is unavailable, a webhook-observed active membership is accepted.
// Per-request enforcement in verifySession then trusts the recorded membership,
// which signed webhooks keep current (memberJoined / memberLeft).

import { readEnvString, type WorkerEnv } from '../env.ts';
import {
  getSettings,
  isActiveGroupMember,
  markLineGroupMemberLeft,
  revokeStudentSessionsForUser,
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
    // A definitive "not in the group" answer also invalidates any earlier
    // webhook-observed membership and that user's existing student sessions.
    await markLineGroupMemberLeft(env, groupId, uid).catch(() => undefined);
    await revokeStudentSessionsForUser(env, uid).catch(() => undefined);
    return {
      allowed: false,
      status: 403,
      code: 'GROUP_MEMBERSHIP_REQUIRED',
      error:
        '僅限班級 LINE 群組成員登入。請先加入班級群組，並在群組中傳一則訊息後再回來登入。',
    };
  }

  // LINE API unavailable: accept only a membership already observed via a
  // signed webhook for the configured group; otherwise fail closed.
  if (await isActiveGroupMember(env, groupId, uid)) {
    return { allowed: true };
  }

  return {
    allowed: false,
    status: 503,
    code: 'GROUP_MEMBERSHIP_UNVERIFIED',
    error:
      '目前無法確認班級 LINE 群組成員資格。請在班級群組傳一則訊息後再試一次。',
  };
}
