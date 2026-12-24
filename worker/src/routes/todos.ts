import { Hono } from 'hono';
import {
  GetTodosResponseSchema,
  NextDutyResponseSchema,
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
import { getNextDutyDate, getScheduledDutiesForDate } from '../services/seatReminders.ts';
import { parseJsonBody } from './validate.ts';

const MAX_TODOS_JSON_BYTES = 500_000;

// Slot keys that collide with Object.prototype members (or `prototype`) must
// never be used as store keys: reading `existing[slotKey]` would resolve an
// inherited function instead of an item array.
const RESERVED_SLOT_KEYS: ReadonlySet<string> = new Set([
  ...Object.getOwnPropertyNames(Object.prototype),
  'prototype',
]);

function hasReservedSlotKey(keys: Iterable<string>): boolean {
  for (const key of keys) {
    if (RESERVED_SLOT_KEYS.has(key)) return true;
  }
  return false;
}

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

  router.get('/api/duties/next', requireAuth, async (c) => {
    const member = await getUser(c.env, c.get('user')!.userId);
    const seat = member?.seatNumber;
    const dateKey = seat ? await getNextDutyDate(c.env, seat, getTaipeiNowParts().dateKey) : null;
    c.header('Cache-Control', 'no-store');
    return c.json(NextDutyResponseSchema.parse({ success: true, dateKey }));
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

    // Reject prototype-named slot keys before any merge/replace. The raw body
    // is checked as well because JSON.parse keeps an own "__proto__" key that
    // the schema parser would silently drop.
    const rawTodos =
      parsed.raw && typeof parsed.raw === 'object'
        ? (parsed.raw as { todos?: unknown }).todos
        : undefined;
    const incomingKeysToCheck = Object.keys(parsed.data.todos);
    if (rawTodos && typeof rawTodos === 'object' && !Array.isArray(rawTodos)) {
      incomingKeysToCheck.push(...Object.getOwnPropertyNames(rawTodos));
    }
    if (hasReservedSlotKey(incomingKeysToCheck)) {
      return c.json(
        { success: false, error: '課堂事項的欄位格式錯誤', code: 'VALIDATION_ERROR' },
        400
      );
    }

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

    const dbUser = await getUser(c.env, user.userId);
    const authenticatedAuthor: TodoAuthor = {
      userId: user.userId,
      name: dbUser?.displayName || user.displayName || '班級成員',
      displayName: dbUser?.displayName || user.displayName || '班級成員',
      pictureUrl: dbUser?.pictureUrl || user.pictureUrl || '',
      seatNumber: dbUser ? dbUser.seatNumber : user.seatNumber,
    };

    const fallbackCreatedAt = new Date().toISOString();
    const buildItem = (
      item: TodoItem,
      author: TodoAuthor,
      createdAt: string | undefined
    ): TodoItem => ({
      text: item.text,
      ...(item.category !== undefined ? { category: item.category } : {}),
      ...(item.done !== undefined ? { done: item.done } : {}),
      author,
      createdAt: createdAt ?? fallbackCreatedAt,
    });

    const sanitized: TodoStore = {};

    if (user.isAdmin) {
      // Admins may perform a full-store replace. For an existing item whose
      // fingerprint maps to a stored author, an admin-supplied author
      // intentionally wins; if the admin omits the author the stored author is
      // kept. Brand-new items are stamped with the authenticated admin.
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

      for (const [slotKey, items] of Object.entries(incoming)) {
        sanitized[slotKey] = items.map((item) => {
          const fp = `${item.createdAt ?? ''}|${item.text}|${item.category ?? ''}`;
          const existingAuthor = existingAuthorMap.get(fp);
          const finalAuthor = existingAuthor
            ? item.author ?? existingAuthor
            : authenticatedAuthor;
          return buildItem(item, finalAuthor, item.createdAt);
        });
      }
    } else {
      // Non-admins may add items, edit/delete their own items, but must never
      // modify or remove items authored by others (including legacy items with
      // no author). Merge incoming changes onto the existing store slot by slot.
      const fingerprint = (item: TodoItem): string =>
        `${item.createdAt ?? ''}|${item.text}|${item.category ?? ''}`;
      const matchesExisting = (
        existingItem: TodoItem,
        incomingItem: TodoItem
      ): boolean => {
        if (
          existingItem.createdAt &&
          incomingItem.createdAt &&
          existingItem.createdAt === incomingItem.createdAt
        ) {
          return true;
        }
        return fingerprint(existingItem) === fingerprint(incomingItem);
      };

      const slotKeys = new Set<string>([...Object.keys(existing), ...Object.keys(incoming)]);

      for (const slotKey of slotKeys) {
        // Use an own-property check so prototype-named legacy keys can never
        // resolve inherited Object.prototype members.
        const existingItems = Object.hasOwn(existing, slotKey)
          ? (existing[slotKey] ?? [])
          : [];
        const incomingItems = Object.hasOwn(incoming, slotKey) ? incoming[slotKey] : undefined;
        const entries = existingItems.map((item) => ({
          item,
          isOwn: Boolean(item.author && item.author.userId === user.userId),
          matched: false,
        }));
        const nextItems: TodoItem[] = [];

        for (const incomingItem of incomingItems ?? []) {
          // Prefer an unmatched own entry first: several items may share the
          // same createdAt, and an edit of the caller's own item must not be
          // matched (and silently discarded) against someone else's item.
          let matchIndex = -1;
          let fallbackIndex = -1;
          let matchesConsumedEntry = false;
          for (let i = 0; i < entries.length; i += 1) {
            const candidate = entries[i]!;
            if (!matchesExisting(candidate.item, incomingItem)) continue;
            if (candidate.matched) {
              matchesConsumedEntry = true;
              continue;
            }
            if (candidate.isOwn) {
              matchIndex = i;
              break;
            }
            if (fallbackIndex < 0) fallbackIndex = i;
          }
          if (matchIndex < 0) matchIndex = fallbackIndex;
          if (matchIndex < 0 && matchesConsumedEntry) {
            // Duplicate of an incoming entry already matched to an existing item.
            continue;
          }
          if (matchIndex >= 0) {
            const entry = entries[matchIndex]!;
            entry.matched = true;
            if (!entry.isOwn) {
              // Someone else's item: ignore any edit attempt and keep original.
              nextItems.push(entry.item);
              continue;
            }
            nextItems.push(
              buildItem(
                incomingItem,
                entry.item.author ?? authenticatedAuthor,
                entry.item.createdAt ?? incomingItem.createdAt
              )
            );
            continue;
          }
          // New item: always stamped with the authenticated session author.
          nextItems.push(buildItem(incomingItem, authenticatedAuthor, incomingItem.createdAt));
        }

        // Preserve every existing item owned by someone else, even if omitted.
        for (const entry of entries) {
          if (!entry.isOwn && !entry.matched) {
            nextItems.push(entry.item);
          }
        }

        if (nextItems.length > 0 || incomingItems !== undefined) {
          sanitized[slotKey] = nextItems;
        }
      }
    }

    const allItems = Object.values(sanitized).flat();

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
