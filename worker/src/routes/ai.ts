import { Hono, type Context } from 'hono';
import {
  AiParseRequestSchema,
  CancelPendingTaskRequestSchema,
  ConfirmPendingTaskRequestSchema,
  ConfirmPendingTaskResponseSchema,
  GetPendingTaskResponseSchema,
} from '../../../shared/contracts.ts';
import { deletePendingTask, getPendingTask, recordUser } from '../db/repositories.ts';
import {
  createRateLimiter,
  getClientIp,
  requireAuth,
  verifyTurnstileToken,
  type AppEnv,
} from '../security.ts';
import {
  appendTasksToTodos,
  normalizeAttachments,
  parseTasksWithGemini,
} from '../services/aiParser.ts';
import { invalidateTodosCache } from '../services/edgeCache.ts';
import { parseJsonBody } from './validate.ts';

export function createAiRoutes(): Hono<AppEnv> {
  const router = new Hono<AppEnv>();

  const aiTaskLimiter = createRateLimiter({
    windowMs: 60_000,
    maxRequests: 10,
    message: 'AI 任務解析請求過於頻繁，每分鐘上限 10 次，請稍後再試',
  });

  const pendingTaskLimiter = createRateLimiter({
    windowMs: 60_000,
    maxRequests: 30,
    message: '任務確認操作過於頻繁，請稍後再試',
  });

  async function handleAiParse(c: Context<AppEnv>): Promise<Response> {
    let rawBody: unknown;
    try {
      rawBody = await c.req.json();
    } catch {
      return c.json(
        { success: false, error: '請求內容必須為有效的 JSON 格式', code: 'INVALID_JSON' },
        400
      );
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
      return c.json(
        {
          success: false,
          error: first?.message ?? '請提供欲解析的文字或附件',
          code: 'VALIDATION_ERROR',
        },
        400
      );
    }

    const turnstileRes = await verifyTurnstileToken(
      c.env,
      parsed.data.turnstileToken,
      getClientIp(c)
    );
    if (!turnstileRes.success) {
      return c.json(
        {
          success: false,
          error: turnstileRes.error ?? '人機驗證未通過，請重新驗證',
          code: 'TURNSTILE_FAILED',
        },
        403
      );
    }

    try {
      normalizeAttachments(parsed.data.attachments);
    } catch (err) {
      return c.json(
        {
          success: false,
          error: err instanceof Error ? err.message : '附件格式錯誤',
          code: 'INVALID_ATTACHMENT',
        },
        400
      );
    }

    try {
      const result = await parseTasksWithGemini(
        c.env,
        parsed.data.text,
        parsed.data.attachments
      );
      return c.json(result);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'AI 解析失敗';
      const missingKeyErr = msg.includes('GEMINI_API_' + 'KEY');
      return c.json(
        {
          success: false,
          error: msg,
          code: missingKeyErr ? 'MISSING_GEMINI_CONFIG' : 'AI_PARSE_FAILED',
        },
        400
      );
    }
  }

  router.post('/api/ai/parse', aiTaskLimiter, requireAuth, handleAiParse);
  router.post('/api/ai/parse-tasks', aiTaskLimiter, requireAuth, handleAiParse);
  router.post('/api/parse-task', aiTaskLimiter, requireAuth, handleAiParse);

  router.get('/api/pending-task/:id', pendingTaskLimiter, async (c) => {
    const taskId = c.req.param('id').trim();
    if (!taskId) {
      return c.json({ success: false, error: '缺少 taskId', code: 'VALIDATION_ERROR' }, 400);
    }
    const entry = await getPendingTask(c.env, taskId);
    if (!entry) {
      return c.json(
        { success: false, error: '此事項已過期或已處理完畢', code: 'NOT_FOUND' },
        404
      );
    }
    return c.json(GetPendingTaskResponseSchema.parse({ success: true, data: entry }));
  });

  router.post('/api/confirm-pending-task', pendingTaskLimiter, async (c) => {
    const parsed = await parseJsonBody(c, ConfirmPendingTaskRequestSchema);
    if (!parsed.ok) return parsed.response;

    const entry = await getPendingTask(c.env, parsed.data.taskId);
    if (!entry) {
      return c.json(
        { success: false, error: '此事項已過期或已由其他成員處理完畢', code: 'NOT_FOUND' },
        404
      );
    }

    const tasksToCommit =
      parsed.data.selectedTasks && parsed.data.selectedTasks.length > 0
        ? parsed.data.selectedTasks
        : entry.tasks;

    const sessionUser = c.get('user');
    let finalName = '同學';
    let finalPic = '';
    let finalUid = '';
    let finalSeat: number | null = null;

    if (sessionUser?.userId) {
      finalName = sessionUser.displayName.slice(0, 30).trim() || '同學';
      finalPic = sessionUser.pictureUrl;
      finalUid = sessionUser.userId;
      finalSeat = sessionUser.seatNumber;
    } else if (parsed.data.author) {
      finalName =
        (parsed.data.author.displayName ?? parsed.data.author.name ?? '同學')
          .slice(0, 30)
          .trim() || '同學';
      finalPic = parsed.data.author.pictureUrl ?? '';
      finalUid = parsed.data.author.userId ?? '';
      finalSeat = parsed.data.author.seatNumber ?? null;
    }

    if (finalUid) {
      await recordUser(c.env, {
        userId: finalUid,
        displayName: finalName,
        pictureUrl: finalPic,
        seatNumber: finalSeat,
      });
    }

    const count = await appendTasksToTodos(c.env, tasksToCommit, {
      userId: finalUid,
      name: finalName,
      displayName: finalName,
      pictureUrl: finalPic,
      seatNumber: finalSeat,
    });
    await invalidateTodosCache();

    await deletePendingTask(c.env, parsed.data.taskId);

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

  router.post('/api/cancel-pending-task', pendingTaskLimiter, async (c) => {
    const parsed = await parseJsonBody(c, CancelPendingTaskRequestSchema);
    if (!parsed.ok) return parsed.response;

    await deletePendingTask(c.env, parsed.data.taskId);
    return c.json({ success: true, message: '已取消' });
  });

  return router;
}
