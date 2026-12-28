// Explicit stale-while-revalidate + stale-if-error edge caching for public JSON
// GET endpoints, backed by the Cloudflare Cache API (caches.default).
//
// Entries are stored under synthetic canonical GET URLs on a fake internal origin
// so request headers, cookies and tracking query params can never fragment or
// poison the cache. Freshness windows are evaluated explicitly from an internal
// stored-at timestamp; the stored HTTP max-age only controls physical retention.

import { addDaysToKey, getTaipeiNowParts } from '../../../shared/dates.ts';

export const EDGE_CACHE_ORIGIN = 'https://edge-cache.morrow.internal';
export const EDGE_CACHE_STATUS_HEADER = 'X-Morrow-Cache';
export const EDGE_CACHE_STORED_AT_HEADER = 'X-Morrow-Cache-Stored-At';

export type EdgeCacheStatus = 'HIT' | 'STALE' | 'MISS' | 'BYPASS';

export interface EdgeCachePolicy {
  /** Age below which a cached entry is served without contacting the origin. */
  readonly freshMs: number;
  /** Additional window where entries are served immediately while refreshing in the background. */
  readonly staleMs: number;
  /** Extra grace beyond freshMs + staleMs where stale entries may be served if origin revalidation fails. */
  readonly staleIfErrorMs: number;
}

export const TODOS_EDGE_CACHE_POLICY: EdgeCachePolicy = {
  freshMs: 20_000,
  staleMs: 180_000,
  staleIfErrorMs: 120_000,
};

export const DUTIES_TODAY_EDGE_CACHE_POLICY: EdgeCachePolicy = {
  freshMs: 20_000,
  staleMs: 180_000,
  staleIfErrorMs: 120_000,
};

export const PUBLIC_CONFIG_EDGE_CACHE_POLICY: EdgeCachePolicy = {
  freshMs: 300_000,
  staleMs: 300_000,
  staleIfErrorMs: 300_000,
};

export const LEADERBOARD_EDGE_CACHE_POLICY: EdgeCachePolicy = {
  freshMs: 30_000,
  staleMs: 180_000,
  staleIfErrorMs: 120_000,
};

export interface EdgeCacheKeyInput {
  readonly path: string;
  readonly query?: Readonly<Record<string, string | number | boolean | null | undefined>>;
}

/** Builds the canonical cache key URL; empty values and unsupported request params are ignored. */
export function buildEdgeCacheKey({ path, query }: EdgeCacheKeyInput): string {
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  const params = new URLSearchParams();
  if (query) {
    for (const name of Object.keys(query).sort()) {
      const value = query[name];
      if (value === undefined || value === null) continue;
      const text = String(value).trim();
      if (!text) continue;
      params.append(name, text);
    }
  }
  const queryString = params.toString();
  return queryString
    ? `${EDGE_CACHE_ORIGIN}${normalizedPath}?${queryString}`
    : `${EDGE_CACHE_ORIGIN}${normalizedPath}`;
}

export function todosCacheKey(): string {
  return buildEdgeCacheKey({ path: '/api/todos' });
}

export function dutiesTodayCacheKey(dateKey: string): string {
  return buildEdgeCacheKey({ path: '/api/duties/today', query: { date: dateKey } });
}

export function publicConfigCacheKey(): string {
  return buildEdgeCacheKey({ path: '/api/public-config' });
}

export function leaderboardCacheKey(period: 'week' | 'all'): string {
  return buildEdgeCacheKey({ path: '/api/leaderboard', query: { period } });
}

// Recently served duty date keys (bounded) so invalidation can also clear
// explicit ?date=... variants handled by this isolate, not just today's key.
const MAX_TRACKED_DUTIES_DATE_KEYS = 64;
const trackedDutiesDateKeys = new Set<string>();

export function trackDutiesCacheDateKey(dateKey: string): void {
  if (!dateKey) return;
  trackedDutiesDateKeys.delete(dateKey);
  trackedDutiesDateKeys.add(dateKey);
  while (trackedDutiesDateKeys.size > MAX_TRACKED_DUTIES_DATE_KEYS) {
    const oldest = trackedDutiesDateKeys.values().next().value;
    if (oldest === undefined) break;
    trackedDutiesDateKeys.delete(oldest);
  }
}

// Per-isolate dedupe + invalidation generation guard for background refreshes.
const MAX_KEY_GENERATIONS = 256;
const inFlightRefreshes = new Map<string, Promise<void>>();
const keyGenerations = new Map<string, number>();

function currentGeneration(key: string): number {
  return keyGenerations.get(key) ?? 0;
}

function bumpGeneration(key: string): void {
  const next = currentGeneration(key) + 1;
  keyGenerations.delete(key);
  while (keyGenerations.size >= MAX_KEY_GENERATIONS) {
    const oldest = keyGenerations.keys().next().value;
    if (oldest === undefined) break;
    keyGenerations.delete(oldest);
  }
  keyGenerations.set(key, next);
}

function totalRetentionMs(policy: EdgeCachePolicy): number {
  return Math.max(
    1,
    Math.max(0, policy.freshMs) + Math.max(0, policy.staleMs) + Math.max(0, policy.staleIfErrorMs)
  );
}

function getDefaultEdgeCache(): Cache | null {
  try {
    const storage = (globalThis as unknown as { caches?: { default?: Partial<Cache> } }).caches;
    const cache = storage?.default;
    if (
      cache &&
      typeof cache.match === 'function' &&
      typeof cache.put === 'function' &&
      typeof cache.delete === 'function'
    ) {
      return cache as Cache;
    }
  } catch {
    // Cache API is unavailable outside the Workers runtime or restricted contexts.
  }
  return null;
}

interface CachedEntry {
  readonly bodyText: string;
  readonly headers: Headers;
  readonly storedAt: number;
}

function isJsonContentType(headers: Headers): boolean {
  return (headers.get('Content-Type') ?? '').toLowerCase().includes('application/json');
}

function hasNoStoreOrPrivateDirective(headers: Headers): boolean {
  const cacheControl = headers.get('Cache-Control') ?? '';
  return cacheControl
    .split(',')
    .map((part) => part.trim().split('=')[0]?.trim().toLowerCase())
    .some((directive) => directive === 'no-store' || directive === 'private');
}

function isCacheableOriginResponse(res: Response, bodyText: string): boolean {
  if (res.status !== 200) return false;
  if (!isJsonContentType(res.headers)) return false;
  if (res.headers.has('Set-Cookie')) return false;
  if (hasNoStoreOrPrivateDirective(res.headers)) return false;
  if (!bodyText.trim()) return false;
  try {
    JSON.parse(bodyText);
  } catch {
    return false;
  }
  return true;
}

function isOriginFailureResponse(res: Response, bodyText: string): boolean {
  if (res.status >= 500) return true;
  // A 200 that cannot be cached (malformed JSON, wrong content type, no-store/private,
  // Set-Cookie) is treated as unusable during the stale-if-error window.
  return res.status === 200 && !isCacheableOriginResponse(res, bodyText);
}

async function readCachedEntry(cache: Cache, key: string): Promise<CachedEntry | null> {
  try {
    const res = await cache.match(key);
    if (!res) return null;
    if (res.status !== 200) return null;
    if (!isJsonContentType(res.headers)) return null;
    if (res.headers.has('Set-Cookie')) return null;
    const storedAtRaw = res.headers.get(EDGE_CACHE_STORED_AT_HEADER);
    if (!storedAtRaw) return null;
    const storedAt = Number(storedAtRaw);
    if (!Number.isFinite(storedAt) || storedAt <= 0) return null;
    const bodyText = await res.text();
    if (!bodyText.trim()) return null;
    return { bodyText, headers: new Headers(res.headers), storedAt };
  } catch {
    return null;
  }
}

function buildStoredResponse(
  originHeaders: Headers,
  bodyText: string,
  storedAt: number,
  policy: EdgeCachePolicy
): Response {
  const headers = new Headers(originHeaders);
  headers.delete('Set-Cookie');
  headers.delete('Content-Encoding');
  headers.delete('Content-Length');
  headers.delete(EDGE_CACHE_STATUS_HEADER);
  headers.delete(EDGE_CACHE_STORED_AT_HEADER);
  const retentionSeconds = Math.max(1, Math.ceil(totalRetentionMs(policy) / 1000));
  headers.set('Cache-Control', `public, max-age=${retentionSeconds}, s-maxage=${retentionSeconds}`);
  headers.set(EDGE_CACHE_STORED_AT_HEADER, String(storedAt));
  return new Response(bodyText, { status: 200, headers });
}

function buildClientResponse(
  bodyText: string,
  originHeaders: Headers,
  status: number,
  statusText: string,
  cacheStatus: EdgeCacheStatus
): Response {
  const headers = new Headers(originHeaders);
  // Internal cache metadata must never leak to clients.
  headers.delete(EDGE_CACHE_STORED_AT_HEADER);
  headers.delete(EDGE_CACHE_STATUS_HEADER);
  // The body is rebuilt from decoded text, so origin encoding/length no longer apply.
  headers.delete('Content-Encoding');
  headers.delete('Content-Length');
  headers.set('Cache-Control', 'no-store');
  headers.set(EDGE_CACHE_STATUS_HEADER, cacheStatus);
  const body = bodyText.length > 0 ? bodyText : null;
  return new Response(body, { status, statusText, headers });
}

function buildResponseFromEntry(entry: CachedEntry, cacheStatus: EdgeCacheStatus): Response {
  return buildClientResponse(entry.bodyText, entry.headers, 200, '', cacheStatus);
}

async function putCacheEntry(
  cache: Cache,
  key: string,
  originRes: Response,
  bodyText: string,
  storedAt: number,
  policy: EdgeCachePolicy,
  expectedGeneration: number
): Promise<void> {
  if (!isCacheableOriginResponse(originRes, bodyText)) return;
  // Skip storing if the key was invalidated while the origin response was in flight.
  if (currentGeneration(key) !== expectedGeneration) return;
  try {
    await cache.put(key, buildStoredResponse(originRes.headers, bodyText, storedAt, policy));
  } catch {
    // Cache API writes are best-effort; never fail the request because of them.
  }
}

function startBackgroundRefresh(
  cache: Cache,
  key: string,
  policy: EdgeCachePolicy,
  origin: () => Promise<Response> | Response,
  nowFn: () => number
): Promise<void> {
  const existing = inFlightRefreshes.get(key);
  if (existing) return existing;

  const generation = currentGeneration(key);
  let tracked!: Promise<void>;
  const run = Promise.resolve().then(async () => {
    try {
      const res = await origin();
      const bodyText = await res.text();
      await putCacheEntry(cache, key, res, bodyText, nowFn(), policy, generation);
    } catch {
      // Keep serving the stale copy when the background refresh fails.
    }
  });
  tracked = run.finally(() => {
    if (inFlightRefreshes.get(key) === tracked) {
      inFlightRefreshes.delete(key);
    }
  });
  inFlightRefreshes.set(key, tracked);
  return tracked;
}

/**
 * Creates a standalone JSON 200 Response without touching Hono's context state.
 * Background refreshes run after the original handler returned, so calling c.json()
 * there would inherit the already-finalized client response headers (e.g. no-store).
 */
export function edgeJsonResponse(payload: unknown): Response {
  return new Response(JSON.stringify(payload), {
    status: 200,
    headers: { 'Content-Type': 'application/json; charset=UTF-8' },
  });
}

export interface EdgeCacheContext {
  readonly req: { readonly raw: Request };
  readonly executionCtx?: {
    readonly waitUntil?: (promise: Promise<unknown>) => void;
  };
}

export interface ServeWithEdgeCacheOptions {
  readonly key: string;
  readonly policy: EdgeCachePolicy;
  readonly origin: () => Promise<Response> | Response;
  readonly now?: () => number;
}

function getWaitUntil(
  ctx: EdgeCacheContext | null | undefined
): ((promise: Promise<void>) => void) | null {
  if (!ctx) return null;
  try {
    // Hono's Context#executionCtx getter throws when no ExecutionContext was provided.
    const executionCtx = ctx.executionCtx;
    if (!executionCtx) return null;
    const waitUntil = executionCtx.waitUntil;
    if (typeof waitUntil !== 'function') return null;
    return (promise) => waitUntil.call(executionCtx, promise);
  } catch {
    // No ExecutionContext available (tests / local runtime); caller awaits synchronously.
  }
  return null;
}

async function fetchOrigin(
  origin: () => Promise<Response> | Response
): Promise<{ res: Response; bodyText: string }> {
  const res = await origin();
  const bodyText = await res.text();
  return { res, bodyText };
}

export async function serveWithEdgeCache(
  ctx: EdgeCacheContext,
  options: ServeWithEdgeCacheOptions
): Promise<Response> {
  const { key, policy, origin } = options;
  const nowFn = options.now ?? (() => Date.now());
  const cache = getDefaultEdgeCache();

  if (!cache) {
    const { res, bodyText } = await fetchOrigin(origin);
    return buildClientResponse(bodyText, res.headers, res.status, res.statusText, 'BYPASS');
  }

  const entry = await readCachedEntry(cache, key);
  if (entry) {
    const ageMs = Math.max(0, nowFn() - entry.storedAt);
    const freshUntil = Math.max(0, policy.freshMs);
    const staleUntil = freshUntil + Math.max(0, policy.staleMs);
    const hardUntil = staleUntil + Math.max(0, policy.staleIfErrorMs);

    if (ageMs < freshUntil) {
      return buildResponseFromEntry(entry, 'HIT');
    }

    if (ageMs < staleUntil) {
      const refreshPromise = startBackgroundRefresh(cache, key, policy, origin, nowFn);
      let scheduled = false;
      const waitUntil = getWaitUntil(ctx);
      if (waitUntil) {
        try {
          waitUntil(refreshPromise);
          scheduled = true;
        } catch {
          scheduled = false;
        }
      }
      if (!scheduled) {
        // Without waitUntil the refresh would otherwise be dropped; wait for it.
        await refreshPromise.catch(() => undefined);
      }
      return buildResponseFromEntry(entry, 'STALE');
    }

    if (ageMs < hardUntil) {
      // Stale-if-error window: revalidate synchronously, but fall back to the
      // cached stale copy if the origin fails or returns an unusable response.
      const generation = currentGeneration(key);
      let fetched: { res: Response; bodyText: string } | null = null;
      try {
        fetched = await fetchOrigin(origin);
      } catch {
        return buildResponseFromEntry(entry, 'STALE');
      }
      const { res, bodyText } = fetched;
      if (isCacheableOriginResponse(res, bodyText)) {
        await putCacheEntry(cache, key, res, bodyText, nowFn(), policy, generation);
        return buildClientResponse(bodyText, res.headers, res.status, res.statusText, 'MISS');
      }
      if (isOriginFailureResponse(res, bodyText)) {
        return buildResponseFromEntry(entry, 'STALE');
      }
      return buildClientResponse(bodyText, res.headers, res.status, res.statusText, 'MISS');
    }
    // Beyond freshMs + staleMs + staleIfErrorMs: fall through to a normal fetch.
  }

  const generation = currentGeneration(key);
  const { res, bodyText } = await fetchOrigin(origin);
  if (isCacheableOriginResponse(res, bodyText)) {
    await putCacheEntry(cache, key, res, bodyText, nowFn(), policy, generation);
  }
  return buildClientResponse(bodyText, res.headers, res.status, res.statusText, 'MISS');
}

export async function invalidateEdgeCacheKeys(keys: readonly string[]): Promise<void> {
  const uniqueKeys = Array.from(new Set(keys.filter((key) => Boolean(key))));
  if (uniqueKeys.length === 0) return;
  for (const key of uniqueKeys) {
    bumpGeneration(key);
    inFlightRefreshes.delete(key);
  }
  const cache = getDefaultEdgeCache();
  if (!cache) return;
  await Promise.all(
    uniqueKeys.map(async (key) => {
      try {
        await cache.delete(key);
      } catch {
        // Invalidation is best-effort; entries also expire via their stored max-age.
      }
    })
  );
}

export async function invalidateTodosCache(): Promise<void> {
  await invalidateEdgeCacheKeys([todosCacheKey()]);
}

export async function invalidateDutiesTodayCache(
  dateKeys?: string | readonly string[]
): Promise<void> {
  const dates = new Set<string>(trackedDutiesDateKeys);
  const todayKey = getTaipeiNowParts().dateKey;
  // Deterministic rolling 7-day window guarantees cross-isolate invalidation for
  // upcoming duty queries even if another isolate served ?date=YYYY-MM-DD.
  for (let offset = 0; offset < 7; offset += 1) {
    dates.add(addDaysToKey(todayKey, offset));
  }
  if (typeof dateKeys === 'string') {
    if (dateKeys) dates.add(dateKeys);
  } else if (dateKeys) {
    for (const dateKey of dateKeys) {
      if (dateKey) dates.add(dateKey);
    }
  }
  trackedDutiesDateKeys.clear();
  await invalidateEdgeCacheKeys(Array.from(dates, (dateKey) => dutiesTodayCacheKey(dateKey)));
}

export async function invalidatePublicConfigCache(): Promise<void> {
  await invalidateEdgeCacheKeys([publicConfigCacheKey()]);
}

export async function invalidateLeaderboardCache(): Promise<void> {
  await invalidateEdgeCacheKeys([leaderboardCacheKey('week'), leaderboardCacheKey('all')]);
}
