import type { WorkerEnv } from '../env.ts';

export type QrLoginTarget = 'admin' | 'desk';
export type QrLoginStatus = 'pending' | 'approved' | 'rejected' | 'consumed';

export interface QrLoginChallengeRow {
  id: string;
  claim_secret_hash: string;
  target: QrLoginTarget;
  status: QrLoginStatus;
  approved_by_user_id: string;
  approved_by_name: string;
  grant_mode: '' | QrLoginTarget;
  grant_ttl_minutes: number;
  created_at: number;
  expires_at: number;
  approved_at: number | null;
  consumed_at: number | null;
}

export async function createQrLoginChallenge(
  env: WorkerEnv,
  params: {
    id: string;
    claimSecretHash: string;
    target: QrLoginTarget;
    createdAt: number;
    expiresAt: number;
  }
): Promise<void> {
  // Opportunistically prune challenges expired more than 1 hour ago.
  const pruneBefore = params.createdAt - 60 * 60_000;
  await env.DB.batch([
    env.DB.prepare('DELETE FROM qr_login_challenges WHERE expires_at < ?').bind(pruneBefore),
    env.DB.prepare(
      `INSERT INTO qr_login_challenges
         (id, claim_secret_hash, target, status, created_at, expires_at)
       VALUES (?, ?, ?, 'pending', ?, ?)`
    ).bind(params.id, params.claimSecretHash, params.target, params.createdAt, params.expiresAt),
  ]);
}

export async function getQrLoginChallenge(
  env: WorkerEnv,
  id: string
): Promise<QrLoginChallengeRow | null> {
  const row = await env.DB.prepare('SELECT * FROM qr_login_challenges WHERE id = ?')
    .bind(id)
    .first<QrLoginChallengeRow>();
  return row ?? null;
}

export async function approveQrLoginChallenge(
  env: WorkerEnv,
  params: {
    id: string;
    approvedByUserId: string;
    approvedByName: string;
    grantMode: QrLoginTarget;
    grantTtlMinutes: number;
    now: number;
  }
): Promise<boolean> {
  const res = await env.DB.prepare(
    `UPDATE qr_login_challenges
     SET status = 'approved',
         approved_by_user_id = ?,
         approved_by_name = ?,
         grant_mode = ?,
         grant_ttl_minutes = ?,
         approved_at = ?
     WHERE id = ? AND status = 'pending' AND expires_at > ?`
  )
    .bind(
      params.approvedByUserId,
      params.approvedByName,
      params.grantMode,
      params.grantTtlMinutes,
      params.now,
      params.id,
      params.now
    )
    .run();
  return Number(res.meta?.changes ?? 0) === 1;
}

export async function rejectQrLoginChallenge(
  env: WorkerEnv,
  id: string,
  now: number
): Promise<boolean> {
  const res = await env.DB.prepare(
    `UPDATE qr_login_challenges
     SET status = 'rejected', approved_at = ?
     WHERE id = ? AND status = 'pending' AND expires_at > ?`
  )
    .bind(now, id, now)
    .run();
  return Number(res.meta?.changes ?? 0) === 1;
}

export async function consumeApprovedQrLoginChallenge(
  env: WorkerEnv,
  id: string,
  now: number
): Promise<boolean> {
  const res = await env.DB.prepare(
    `UPDATE qr_login_challenges
     SET status = 'consumed', consumed_at = ?
     WHERE id = ? AND status = 'approved' AND expires_at > ?`
  )
    .bind(now, id, now)
    .run();
  return Number(res.meta?.changes ?? 0) === 1;
}
