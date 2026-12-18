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

/**
 * Like parseJsonBody, but an empty request body is treated as `{}` (for optional-body POST routes).
 */
export async function parseOptionalJsonBody<T extends z.ZodTypeAny>(
  c: Context<AppEnv>,
  schema: T
): Promise<{ ok: true; data: z.infer<T>; raw: unknown } | { ok: false; response: Response }> {
  const text = await c.req.text().catch(() => '');
  if (!text.trim()) {
    const parsed = schema.safeParse({});
    if (parsed.success) {
      return { ok: true, data: parsed.data, raw: {} };
    }
    const firstIssue = parsed.error.issues[0];
    return {
      ok: false,
      response: c.json(
        {
          success: false,
          error: firstIssue
            ? `${firstIssue.path.join('.') || 'body'}: ${firstIssue.message}`
            : '請求參數格式錯誤',
          code: 'VALIDATION_ERROR',
        },
        400
      ),
    };
  }

  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return {
      ok: false,
      response: c.json(
        { success: false, error: '請求內容必須為有效的 JSON 格式', code: 'INVALID_JSON' },
        400
      ),
    };
  }

  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    const firstIssue = parsed.error.issues[0];
    return {
      ok: false,
      response: c.json(
        {
          success: false,
          error: firstIssue
            ? `${firstIssue.path.join('.') || 'body'}: ${firstIssue.message}`
            : '請求參數格式錯誤',
          code: 'VALIDATION_ERROR',
        },
        400
      ),
    };
  }

  return { ok: true, data: parsed.data, raw };
}
