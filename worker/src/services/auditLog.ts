// Append-only audit logging for privileged / security-sensitive mutations.
// Never pass secrets or tokens in detail: only key names and non-sensitive values.

import type { WorkerEnv } from '../env.ts';

export interface AuditLogInput {
  actorUserId?: string | null;
  action: string;
  target?: string | null;
  detail?: Record<string, unknown> | string | null;
}

const MAX_DETAIL_CHARS = 1000;

function serializeDetail(detail: AuditLogInput['detail']): string | null {
  if (detail === null || detail === undefined) return null;
  let text: string;
  try {
    text = typeof detail === 'string' ? detail : JSON.stringify(detail);
  } catch {
    return null;
  }
  // Defensive redaction even if a caller accidentally passes sensitive text.
  // Any JSON key containing a secret-like word (apiToken, adminKey, ...) is masked.
  text = text
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [redacted]')
    .replace(
      /("[^"]*(?:token|secret|password|passwd|authorization|credential|cookie|(?:api|admin|private)[_-]?key)[^"]*"\s*:\s*")[^"]*"/gi,
      '$1[redacted]"'
    )
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .trim();
  return text.length > MAX_DETAIL_CHARS ? `${text.slice(0, MAX_DETAIL_CHARS - 3)}...` : text;
}

/** Best-effort append-only audit record; never breaks the caller's request. */
export async function recordAuditLog(env: WorkerEnv, input: AuditLogInput): Promise<void> {
  const action = String(input.action ?? '').trim().slice(0, 120);
  if (!action) return;
  const actor = (input.actorUserId ?? '').trim().slice(0, 128) || null;
  const target = (input.target ?? '').trim().slice(0, 200) || null;
  const detail = serializeDetail(input.detail ?? null);
  try {
    await env.DB.prepare(
      'INSERT INTO audit_logs (actor_user_id, action, target, detail) VALUES (?, ?, ?, ?)'
    )
      .bind(actor, action, target, detail)
      .run();
  } catch {
    // Audit failures must not leak or break normal API responses.
  }
}
