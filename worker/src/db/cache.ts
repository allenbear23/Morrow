// Short-TTL per-isolate cache to minimize D1 row reads under Cloudflare Free Plan budgets.

interface CacheEntry<T> {
  readonly value: T;
  readonly expiresAt: number;
}

const isolateStore = new Map<string, CacheEntry<unknown>>();
const MAX_CACHE_ENTRIES = 256;

export function getCached<T>(key: string, now = Date.now()): T | undefined {
  const entry = isolateStore.get(key);
  if (!entry) return undefined;
  if (now >= entry.expiresAt) {
    isolateStore.delete(key);
    return undefined;
  }
  return entry.value as T;
}

export function setCached<T>(key: string, value: T, ttlMs: number, now = Date.now()): T {
  if (isolateStore.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = isolateStore.keys().next().value;
    if (oldestKey !== undefined) {
      isolateStore.delete(oldestKey);
    }
  }
  isolateStore.set(key, { value, expiresAt: now + ttlMs });
  return value;
}

export function invalidateCachePrefix(prefix: string): void {
  for (const key of isolateStore.keys()) {
    if (key.startsWith(prefix)) {
      isolateStore.delete(key);
    }
  }
}

export function clearIsolateCache(): void {
  isolateStore.clear();
}
