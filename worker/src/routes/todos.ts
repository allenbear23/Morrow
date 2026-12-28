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
import {
  getAllTodos,
  getAllTodosWithMeta,
  getUser,
  makeContributionTaskKey,
  recordContributions,
  revokeContributions,
  saveAllTodosIfUnchanged,
} from '../db/repositories.ts';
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
const MAX_TODOS_CAS_ATTEMPTS = 3;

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
    keyStrategy: 'user-or-ip',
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
    const seat = c.get('user')!.seatNumber;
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
    const user = c.get('user')!;
    const forceClear = c.req.query('forceClear') === '1' && user.isAdmin;
    const [initialSnapshot, dbUser] = await Promise.all([
      getAllTodosWithMeta(c.env),
      getUser(c.env, user.userId),
    ]);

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
      createdAt: string | undefined,
      allowedSource?: TodoItem['source']
    ): TodoItem => {
      const detail = typeof item.detail === 'string' ? item.detail.trim() : '';
      return {
        text: item.text,
        ...(item.category !== undefined ? { category: item.category } : {}),
        ...(item.done !== undefined ? { done: item.done } : {}),
        ...(detail ? { detail } : {}),
        ...(allowedSource ? { source: allowedSource } : {}),
        author,
        createdAt: createdAt ?? fallbackCreatedAt,
      };
    };

    const fingerprint = (item: TodoItem): string =>
      `${item.createdAt ?? ''}|${item.text}|${item.category ?? ''}`;

    const buildSanitized = (
      existing: TodoStore,
      firstAttemptExisting: TodoStore | null
    ): { sanitized: TodoStore; supersededItems: TodoItem[] } => {
      const sanitized: TodoStore = {};
      const supersededItems: TodoItem[] = [];

      if (user.isAdmin) {
        // Admins may perform a full-store replace. For an existing item whose
        // fingerprint maps to a stored author, an admin-supplied author
        // intentionally wins; if the admin omits the author the stored author is
        // kept. Brand-new items are stamped with the authenticated admin.
        const existingAuthorMap = new Map<string, TodoAuthor>();
        for (const arr of Object.values(existing)) {
          for (const item of arr) {
            if (item.author) {
              const fp = fingerprint(item);
              if (!existingAuthorMap.has(fp)) {
                existingAuthorMap.set(fp, item.author);
              }
            }
          }
        }

        const sanitizedFpsBySlot = new Map<string, Set<string>>();
        for (const [slotKey, items] of Object.entries(incoming)) {
          const fpSet = new Set<string>();
          sanitized[slotKey] = items.map((item) => {
            const fp = fingerprint(item);
            fpSet.add(fp);
            const existingAuthor = existingAuthorMap.get(fp);
            const finalAuthor = existingAuthor
              ? item.author ?? existingAuthor
              : authenticatedAuthor;
            return buildItem(item, finalAuthor, item.createdAt, item.source);
          });
          sanitizedFpsBySlot.set(slotKey, fpSet);
        }

        // On CAS retry after a concurrent write, preserve any brand-new items
        // added to `existing` after our initial snapshot so we don't clobber them.
        if (firstAttemptExisting) {
          for (const [slotKey, items] of Object.entries(existing)) {
            const prevFps = new Set(
              (Object.hasOwn(firstAttemptExisting, slotKey)
                ? (firstAttemptExisting[slotKey] ?? [])
                : []
              ).map(fingerprint)
            );
            const targetFps = sanitizedFpsBySlot.get(slotKey) ?? new Set<string>();
            for (const item of items) {
              const fp = fingerprint(item);
              if (!prevFps.has(fp) && !targetFps.has(fp)) {
                if (!sanitized[slotKey]) sanitized[slotKey] = [];
                sanitized[slotKey]!.push(item);
                targetFps.add(fp);
              }
            }
            sanitizedFpsBySlot.set(slotKey, targetFps);
          }
        }

        // Detect edited items (same author.userId + createdAt, changed text/category)
        // so superseded contribution keys are revoked rather than double-counted.
        const newKeys = new Set<string>();
        const newOwnerCreated = new Set<string>();
        for (const arr of Object.values(sanitized)) {
          for (const item of arr) {
            const uid = item.author?.userId?.trim();
            if (!uid) continue;
            newKeys.add(makeContributionTaskKey(item));
            if (item.createdAt) {
              newOwnerCreated.add(`${uid}|${item.createdAt}`);
            }
          }
        }
        for (const arr of Object.values(existing)) {
          for (const item of arr) {
            const uid = item.author?.userId?.trim();
            if (!uid || !item.createdAt) continue;
            const key = makeContributionTaskKey(item);
            if (!newKeys.has(key) && newOwnerCreated.has(`${uid}|${item.createdAt}`)) {
              supersededItems.push(item);
            }
          }
        }
      } else {
        // Non-admins may add items, edit/delete their own items, but must never
        // modify or remove items authored by others (including legacy items with
        // no author) and cannot inject client-supplied `source` metadata.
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
              // Preserve untouched server-set `source` on existing own items; never accept client `source`.
              const updated = buildItem(
                incomingItem,
                entry.item.author ?? authenticatedAuthor,
                entry.item.createdAt ?? incomingItem.createdAt,
                entry.item.source
              );
              if (makeContributionTaskKey(entry.item) !== makeContributionTaskKey(updated)) {
                supersededItems.push(entry.item);
              }
              nextItems.push(updated);
              continue;
            }
            // New item: always stamped with the authenticated session author and zero client source.
            nextItems.push(
              buildItem(incomingItem, authenticatedAuthor, incomingItem.createdAt, undefined)
            );
          }

          const prevOwnFps = firstAttemptExisting
            ? new Set(
                (Object.hasOwn(firstAttemptExisting, slotKey)
                  ? (firstAttemptExisting[slotKey] ?? [])
                  : []
                )
                  .filter((it) => it.author?.userId === user.userId)
                  .map(fingerprint)
              )
            : null;

          // Preserve every existing item owned by someone else, and on CAS retry
          // also preserve own items added concurrently after our initial snapshot.
          for (const entry of entries) {
            if (entry.matched) continue;
            if (!entry.isOwn) {
              nextItems.push(entry.item);
            } else if (prevOwnFps && !prevOwnFps.has(fingerprint(entry.item))) {
              nextItems.push(entry.item);
            }
          }

          if (nextItems.length > 0 || (incomingItems !== undefined && incomingItems.length > 0)) {
            sanitized[slotKey] = nextItems;
          } else if (incomingItems !== undefined && nextItems.length === 0 && Object.keys(incoming).length > 0) {
            sanitized[slotKey] = nextItems;
          }
        }
      }

      return { sanitized, supersededItems };
    };

    let snapshot = initialSnapshot;
    const firstExisting = initialSnapshot.todos;

    for (let attempt = 0; attempt < MAX_TODOS_CAS_ATTEMPTS; attempt += 1) {
      const existing = snapshot.todos;

      // Guard admins against accidental bulk wipe of multiple items without ?forceClear=1.
      // Deleting the sole remaining todo (or non-admin deleting their own items while
      // non-admin merge protects everyone else's items) proceeds normally.
      if (user.isAdmin && Object.keys(incoming).length === 0 && !forceClear) {
        let existingItemCount = 0;
        for (const arr of Object.values(existing)) {
          if (Array.isArray(arr)) existingItemCount += arr.length;
        }
        if (existingItemCount > 1) {
          return c.json(
            {
              success: false,
              error: '請明確確認清空全部課表事項（需附帶 forceClear=1）',
              code: 'CONFIRM_CLEAR_REQUIRED',
            },
            400
          );
        }
      }

      const { sanitized, supersededItems } = buildSanitized(
        existing,
        attempt === 0 ? null : firstExisting
      );

      const serialized = JSON.stringify(sanitized);
      if (serialized.length > MAX_TODOS_JSON_BYTES) {
        return c.json(
          { success: false, error: '資料大小超出上限', code: 'PAYLOAD_TOO_LARGE' },
          400
        );
      }

      const saveRes = await saveAllTodosIfUnchanged(
        c.env,
        sanitized,
        snapshot.rawData,
        serialized
      );
      if (saveRes.saved) {
        await invalidateTodosCache();
        // Revoke contribution keys superseded by text/category edits so editing a todo
        // never awards duplicate points.
        if (supersededItems.length > 0) {
          await revokeContributions(c.env, supersededItems).catch(() => undefined);
        }
        // Record contributions only for items not already present in the prior store snapshot.
        const existingTaskKeys = new Set<string>();
        for (const arr of Object.values(existing)) {
          for (const item of arr) {
            if (item.author?.userId?.trim()) {
              existingTaskKeys.add(makeContributionTaskKey(item));
            }
          }
        }
        const newlyAddedItems: TodoItem[] = [];
        for (const arr of Object.values(sanitized)) {
          for (const item of arr) {
            if (item.author?.userId?.trim() && !existingTaskKeys.has(makeContributionTaskKey(item))) {
              newlyAddedItems.push(item);
            }
          }
        }
        if (newlyAddedItems.length > 0) {
          await recordContributions(c.env, newlyAddedItems).catch(() => undefined);
        }

        return c.json(SaveTodosResponseSchema.parse({ success: true, updatedAt: saveRes.updatedAt }));
      }

      // Concurrent write detected: re-read latest store and re-merge.
      snapshot = await getAllTodosWithMeta(c.env);
    }

    return c.json(
      {
        success: false,
        error: '同時有其他成員正在更新課表，請稍後再試一次',
        code: 'CONFLICT',
      },
      409
    );
  });

  return router;
}
