import { Hono, type Context } from 'hono';
import {
  AiParseRequestSchema,
  CancelPendingTaskRequestSchema,
  ConfirmPendingTaskRequestSchema,
  ConfirmPendingTaskResponseSchema,
  GetPendingTaskResponseSchema,
  type AiAttachment,
} from '../../../shared/contracts.ts';
import {
  deletePendingTask,
  formatLineGroupHistoryForAi,
  getAllTodos,
  getPendingTask,
  getSettings,
  listRecentLineGroupMessages,
} from '../db/repositories.ts';
import {
  createRateLimiter,
  getClientIp,
  requireAuth,
  verifyTurnstileToken,
  type AppEnv,
} from '../security.ts';
import {
  GeminiApiError,
  appendTasksToTodos,
  normalizeAttachments,
  parseTasksWithGemini,
} from '../services/aiParser.ts';
import { invalidateTodosCache } from '../services/edgeCache.ts';
import { buildClassroomContextForAi } from '../services/googleClassroom.ts';
import { buildDutiesContextForAi } from '../services/reminder.ts';
import { parseJsonBody } from './validate.ts';

function classifyAiParseError(err: unknown): {
  readonly status: 400 | 429;
  readonly code: 'MISSING_GEMINI_CONFIG' | 'AI_QUOTA_EXHAUSTED' | 'AI_PARSE_FAILED';
  readonly error: string;
} {
  const msg = err instanceof Error ? err.message : '';
  if (msg.includes('GEMINI_API_' + 'KEY')) {
    return {
      status: 400,
      code: 'MISSING_GEMINI_CONFIG',
      error: 'AI 解析服務暫時無法使用，請稍後再試',
    };
  }
  const isQuota =
    (err instanceof GeminiApiError && (err.isQuotaExceeded || err.status === 429)) ||
    /RESOURCE_EXHAUSTED|\(429\)/i.test(msg);
  if (isQuota) {
    return {
      status: 429,
      code: 'AI_QUOTA_EXHAUSTED',
      error: 'Mo 今天的 AI 額度已達上限，請稍後再試或改為手動輸入',
    };
  }
  return {
    status: 400,
    code: 'AI_PARSE_FAILED',
    error: 'AI 解析服務暫時無法使用，請稍後再試',
  };
}

export function createAiRoutes(): Hono<AppEnv> {
  const router = new Hono<AppEnv>();

  const aiTaskLimiter = createRateLimiter({
    windowMs: 60_000,
    maxRequests: 10,
    message: 'AI 任務解析請求過於頻繁，每分鐘上限 10 次，請稍後再試',
    keyStrategy: 'user-or-ip',
  });

  const pendingTaskLimiter = createRateLimiter({
    windowMs: 60_000,
    maxRequests: 30,
    message: '任務確認操作過於頻繁，請稍後再試',
    keyStrategy: 'user-or-ip',
  });

  async function validateAiParseInput(
    c: Context<AppEnv>
  ): Promise<
    | { ok: true; text: string; attachments: AiAttachment[] }
    | { ok: false; response: Response }
  > {
    let rawBody: unknown;
    try {
      rawBody = await c.req.json();
    } catch {
      return {
        ok: false,
        response: c.json(
          { success: false, error: '請求內容必須為有效的 JSON 格式', code: 'INVALID_JSON' },
          400
        ),
      };
    }

    // Normalize legacy field aliases (message -> text, cf-turnstile-response -> turnstileToken)
    const bodyObj =
      rawBody && typeof rawBody === 'object' && !Array.isArray(rawBody)
        ? (rawBody as Record<string, unknown>)
        : {};
    const normalizedInput = {
      text:
        typeof bodyObj.text === 'string'
          ? bodyObj.text
          : typeof bodyObj.message === 'string'
            ? bodyObj.message
            : '',
      attachments: Array.isArray(bodyObj.attachments) ? bodyObj.attachments : [],
      turnstileToken:
        typeof bodyObj.turnstileToken === 'string'
          ? bodyObj.turnstileToken
          : typeof bodyObj['cf-turnstile-response'] === 'string'
            ? bodyObj['cf-turnstile-response']
            : undefined,
    };

    const parsed = AiParseRequestSchema.safeParse(normalizedInput);
    if (!parsed.success) {
      const first = parsed.error.issues[0];
      return {
        ok: false,
        response: c.json(
          {
            success: false,
            error: first?.message ?? '請提供欲解析的文字或附件',
            code: 'VALIDATION_ERROR',
          },
          400
        ),
      };
    }

    const turnstileRes = await verifyTurnstileToken(
      c.env,
      parsed.data.turnstileToken,
      getClientIp(c)
    );
    if (!turnstileRes.success) {
      return {
        ok: false,
        response: c.json(
          {
            success: false,
            error: turnstileRes.error ?? '人機驗證未通過，請重新驗證',
            code: 'TURNSTILE_FAILED',
          },
          403
        ),
      };
    }

    try {
      normalizeAttachments(parsed.data.attachments);
    } catch (err) {
      console.error('[ai-attachments]', err);
      return {
        ok: false,
        response: c.json(
          {
            success: false,
            error: '附件格式或大小不符，請確認後重新上傳',
            code: 'INVALID_ATTACHMENT',
          },
          400
        ),
      };
    }

    return { ok: true, text: parsed.data.text, attachments: parsed.data.attachments };
  }

  async function loadAiParseContext(env: AppEnv['Bindings']) {
    const [allTodos, dutiesContext, classroomContext, groupHistoryContext] = await Promise.all([
      getAllTodos(env),
      buildDutiesContextForAi(env).catch(() => ''),
      buildClassroomContextForAi(env).catch(() => ''),
      getSettings(env)
        .then((s) => {
          const gid = (s.line_group_id ?? '').trim();
          return gid ? listRecentLineGroupMessages(env, gid) : [];
        })
        .then((msgs) => formatLineGroupHistoryForAi(msgs))
        .catch(() => ''),
    ]);
    return { allTodos, dutiesContext, classroomContext, groupHistoryContext };
  }

  async function handleAiParse(c: Context<AppEnv>): Promise<Response> {
    const validated = await validateAiParseInput(c);
    if (!validated.ok) return validated.response;

    try {
      const ctx = await loadAiParseContext(c.env);
      const result = await parseTasksWithGemini(c.env, validated.text, validated.attachments, ctx);
      return c.json(result);
    } catch (err) {
      console.error('[ai-parse]', err);
      const classified = classifyAiParseError(err);
      return c.json(
        {
          success: false,
          error: classified.error,
          code: classified.code,
        },
        classified.status
      );
    }
  }

  async function handleAiParseStream(c: Context<AppEnv>): Promise<Response> {
    const validated = await validateAiParseInput(c);
    if (!validated.ok) return validated.response;

    const encoder = new TextEncoder();
    const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
    const writer = writable.getWriter();

    const writeEvent = async (event: string, data: unknown) => {
      try {
        await writer.write(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
      } catch {
        // Client disconnected
      }
    };

    const run = (async () => {
      try {
        const ctx = await loadAiParseContext(c.env);
        let writeChain = Promise.resolve();
        const result = await parseTasksWithGemini(c.env, validated.text, validated.attachments, {
          ...ctx,
          includeThoughts: true,
          onThought: (delta) => {
            writeChain = writeChain.then(() => writeEvent('thought', { text: delta }));
          },
          onThoughtReset: () => {
            writeChain = writeChain.then(() => writeEvent('thought_reset', {}));
          },
        });
        await writeChain;
        await writeEvent('result', result);
      } catch (err) {
        console.error('[ai-parse-stream]', err);
        const classified = classifyAiParseError(err);
        await writeEvent('error', {
          success: false,
          error: classified.error,
          code: classified.code,
          status: classified.status,
        });
      } finally {
        try {
          await writer.close();
        } catch {
          // ignore
        }
      }
    })();

    try {
      c.executionCtx.waitUntil(run);
    } catch {
      // Unit tests without Cloudflare ExecutionContext
    }

    return new Response(readable, {
      status: 200,
      headers: {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-store, no-transform',
        Connection: 'keep-alive',
      },
    });
  }

  router.post('/api/ai/parse', aiTaskLimiter, requireAuth, handleAiParse);
  router.post('/api/ai/parse/stream', aiTaskLimiter, requireAuth, handleAiParseStream);
  router.post('/api/ai/parse-tasks', aiTaskLimiter, requireAuth, handleAiParse);
  router.post('/api/parse-task', aiTaskLimiter, requireAuth, handleAiParse);

  router.get('/api/pending-task/:id', requireAuth, pendingTaskLimiter, async (c) => {
    c.header('Cache-Control', 'no-store');
    const taskId = c.req.param('id').trim();
    if (!taskId) {
      return c.json({ success: false, error: '缺少 taskId', code: 'VALIDATION_ERROR' }, 400);
    }
    const entry = await getPendingTask(c.env, taskId);
    const user = c.get('user')!;
    if (!entry || (entry.createdByUserId !== user.userId && !user.isAdmin)) {
      return c.json(
        { success: false, error: '此事項已過期或已處理完畢', code: 'NOT_FOUND' },
        404
      );
    }
    return c.json(GetPendingTaskResponseSchema.parse({ success: true, data: entry }));
  });

  router.post('/api/confirm-pending-task', requireAuth, pendingTaskLimiter, async (c) => {
    c.header('Cache-Control', 'no-store');
    const parsed = await parseJsonBody(c, ConfirmPendingTaskRequestSchema);
    if (!parsed.ok) return parsed.response;

    const sessionUser = c.get('user')!;
    const entry = await getPendingTask(c.env, parsed.data.taskId);
    if (!entry || (entry.createdByUserId !== sessionUser.userId && !sessionUser.isAdmin)) {
      return c.json(
        { success: false, error: '此事項已過期或已由其他成員處理完畢', code: 'NOT_FOUND' },
        404
      );
    }

    // Atomically claim the pending task before appending to prevent duplicate commits on concurrent clicks.
    const claimed = await deletePendingTask(c.env, parsed.data.taskId);
    if (!claimed) {
      return c.json(
        { success: false, error: '此事項已過期或已由其他成員處理完畢', code: 'NOT_FOUND' },
        404
      );
    }

    const tasksToCommit =
      parsed.data.selectedTasks && parsed.data.selectedTasks.length > 0
        ? parsed.data.selectedTasks
        : entry.tasks;

    // Identity comes only from the verified session; ignore any client-supplied author.
    const finalName = sessionUser.displayName.slice(0, 30).trim() || '同學';
    const finalPic = sessionUser.pictureUrl;
    const finalUid = sessionUser.userId;
    const finalSeat = sessionUser.seatNumber;

    // appendTasksToTodos already records the user and contributions.
    const count = await appendTasksToTodos(c.env, tasksToCommit, {
      userId: finalUid,
      name: finalName,
      displayName: finalName,
      pictureUrl: finalPic,
      seatNumber: finalSeat,
    });
    await invalidateTodosCache();

    return c.json(
      ConfirmPendingTaskResponseSchema.parse({
        success: true,
        message: '已成功將事項加入課表',
        count,
        author: finalName,
        seatNumber: finalSeat,
      })
    );
  });

  router.post('/api/cancel-pending-task', requireAuth, pendingTaskLimiter, async (c) => {
    c.header('Cache-Control', 'no-store');
    const parsed = await parseJsonBody(c, CancelPendingTaskRequestSchema);
    if (!parsed.ok) return parsed.response;

    const sessionUser = c.get('user')!;
    const entry = await getPendingTask(c.env, parsed.data.taskId);
    if (!entry || (entry.createdByUserId !== sessionUser.userId && !sessionUser.isAdmin)) {
      return c.json(
        { success: false, error: '此事項已過期或已處理完畢', code: 'NOT_FOUND' },
        404
      );
    }

    await deletePendingTask(c.env, parsed.data.taskId);
    return c.json({ success: true, message: '已取消' });
  });

  return router;
}
