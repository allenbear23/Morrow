import { Hono } from 'hono';
import {
  GetTodosResponseSchema,
  SaveTodosRequestSchema,
  SaveTodosResponseSchema,
  TodayDutiesResponseSchema,
  type TodoAuthor,
  type TodoItem,
  type TodoStore,
} from '../../../shared/contracts.ts';
import { formatDateKey, getTaipeiNowParts, isValidDateKey } from '../../../shared/dates.ts';
import { getAllTodos, getUser, recordContributions, saveAllTodos } from '../db/repositories.ts';
import { createRateLimiter, requireAuth, type AppEnv } from '../security.ts';
import {
  DUTIES_TODAY_EDGE_CACHE_POLICY,
  TODOS_EDGE_CACHE_POLICY,
  dutiesTodayCacheKey,
  edgeJsonResponse,
  invalidateTodosCache,
  serveWithEdgeCache,
  todosCacheKey,
  trackDutiesCacheDateKey,
} from '../services/edgeCache.ts';
import { getScheduledDutiesForDate } from '../services/seatReminders.ts';
import { parseJsonBody } from './validate.ts';

const MAX_TODOS_JSON_BYTES = 500_000;

export function createTodoRoutes(): Hono<AppEnv> {
  const router = new Hono<AppEnv>();

  const writeLimiter = createRateLimiter({
    windowMs: 60_000,
    maxRequests: 60,
    message: '資料變更操作過於頻繁，請稍後再試',
  });

  router.get('/api/duties/today', requireAuth, async (c) => {
    const rawDate = c.req.query('date');
    let dateKey = getTaipeiNowParts().dateKey;
    if (rawDate) {
      if (isValidDateKey(rawDate)) {
        dateKey = rawDate;
      } else {
        try {
          dateKey = formatDateKey(rawDate);
        } catch {
          c.header('Cache-Control', 'no-store');
          return c.json(
            { success: false, error: '無效的日期格式 (預期 YYYY-MM-DD)', code: 'VALIDATION_ERROR' },
            400
          );
        }
      }
    }

    trackDutiesCacheDateKey(dateKey);
    return serveWithEdgeCache(c, {
      key: dutiesTodayCacheKey(dateKey),
      policy: DUTIES_TODAY_EDGE_CACHE_POLICY,
      origin: async () => {
        const duties = await getScheduledDutiesForDate(c.env, dateKey);
        return edgeJsonResponse(
          TodayDutiesResponseSchema.parse({
            success: true,
            dateKey,
            data: duties,
          })
        );
      },
    });
  });

  router.get('/api/todos', requireAuth, async (c) => {
    return serveWithEdgeCache(c, {
      key: todosCacheKey(),
      policy: TODOS_EDGE_CACHE_POLICY,
      origin: async () => {
        const data = await getAllTodos(c.env);
        return edgeJsonResponse(GetTodosResponseSchema.parse({ success: true, data }));
      },
    });
  });

  router.post('/api/todos', writeLimiter, requireAuth, async (c) => {
    const parsed = await parseJsonBody(c, SaveTodosRequestSchema);
    if (!parsed.ok) return parsed.response;

    const incoming = parsed.data.todos;
    const existing = await getAllTodos(c.env);
    const user = c.get('user')!;

    // Prevent accidental empty wipe unless explicitly forced by an admin
    if (
      Object.keys(incoming).length === 0 &&
      Object.keys(existing).length > 0 &&
      !(c.req.query('forceClear') === '1' && user.isAdmin)
    ) {
      return c.json(
        SaveTodosResponseSchema.parse({
          success: true,
          updatedAt: new Date().toISOString(),
        })
      );
    }

    // Build fingerprint -> author map so non-admins cannot overwrite existing authors
    const existingAuthorMap = new Map<string, TodoAuthor>();
    for (const arr of Object.values(existing)) {
      for (const item of arr) {
        if (item.author) {
          const fp = `${item.createdAt ?? ''}|${item.text}|${item.category ?? ''}`;
          if (!existingAuthorMap.has(fp)) {
            existingAuthorMap.set(fp, item.author);
          }
        }
      }
    }

    const dbUser = await getUser(c.env, user.userId);
    const authenticatedAuthor: TodoAuthor = {
      userId: user.userId,
      name: dbUser?.displayName || user.displayName || '班級成員',
      displayName: dbUser?.displayName || user.displayName || '班級成員',
      pictureUrl: dbUser?.pictureUrl || user.pictureUrl || '',
      seatNumber: dbUser ? dbUser.seatNumber : user.seatNumber,
    };

    const sanitized: TodoStore = {};
    const allItems: TodoItem[] = [];

    for (const [slotKey, items] of Object.entries(incoming)) {
      sanitized[slotKey] = items.map((item) => {
        const fp = `${item.createdAt ?? ''}|${item.text}|${item.category ?? ''}`;
        const existingAuthor = existingAuthorMap.get(fp);
        const finalAuthor = existingAuthor
          ? user.isAdmin && item.author
            ? item.author
            : existingAuthor
          : authenticatedAuthor;

        const nextItem: TodoItem = {
          text: item.text,
          ...(item.category !== undefined ? { category: item.category } : {}),
          ...(item.done !== undefined ? { done: item.done } : {}),
          author: finalAuthor,
          createdAt: item.createdAt ?? new Date().toISOString(),
        };
        allItems.push(nextItem);
        return nextItem;
      });
    }

    if (JSON.stringify(sanitized).length > MAX_TODOS_JSON_BYTES) {
      return c.json(
        { success: false, error: '資料大小超出上限', code: 'PAYLOAD_TOO_LARGE' },
        400
      );
    }

    const updatedAt = await saveAllTodos(c.env, sanitized);
    await invalidateTodosCache();
    if (allItems.length > 0) {
      await recordContributions(c.env, allItems).catch(() => undefined);
    }

    return c.json(SaveTodosResponseSchema.parse({ success: true, updatedAt }));
  });

  return router;
}
