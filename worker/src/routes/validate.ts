// Shared Zod request parsing helper for Hono route handlers.

import type { Context } from 'hono';
import type { z } from 'zod';
import type { AppEnv } from '../security.ts';

export async function parseJsonBody<T extends z.ZodTypeAny>(
  c: Context<AppEnv>,
  schema: T
): Promise<{ ok: true; data: z.infer<T>; raw: unknown } | { ok: false; response: Response }> {
  let raw: unknown;
  try {
    raw = await c.req.json();
  } catch {
    return {
      ok: false,
      response: c.json(
        {
          success: false,
          error: '請求內容必須為有效的 JSON 格式',
          code: 'INVALID_JSON',
        },
        400
      ),
    };
  }

  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    const firstIssue = parsed.error.issues[0];
    const detail = firstIssue
      ? `${firstIssue.path.join('.') || 'body'}: ${firstIssue.message}`
      : '請求參數格式錯誤';
    return {
      ok: false,
      response: c.json(
        {
          success: false,
          error: detail,
          code: 'VALIDATION_ERROR',
        },
        400
      ),
    };
  }

  return { ok: true, data: parsed.data, raw };
}
