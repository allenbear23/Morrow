// Calls to Morrow's Worker API. Uses same-origin by default so session cookies and Bearer auth both work.

export const API_BASE = (process.env.NEXT_PUBLIC_API_BASE ?? '').replace(/\/+$/, '');

declare global {
  interface Window {
    /** Responses started by the inline head script in layout.tsx; each is consumed once by api(). */
    __morrowPrefetch?: Record<string, Promise<Response | null>>;
  }
}

// Storage keys preserved for seamless sign-in continuity across upgrades.
export const KEYS = {
  token: 'ckhs_session_token',
  user: 'ckhs_line_user',
  admin: 'ckhs_is_admin',
  seat: 'ckhs_seat_number',
  loggedOut: 'ckhs_logged_out',
  items: 'ckhs_class_schedule_todos_v2',
  pendingSlot: 'morrow_pending_slot',
} as const;

const TOKEN_PATTERN = /^[A-Za-z0-9_\-.]+$/;

export function readLocal(key: string): string | null {
  try {
    return localStorage.getItem(key) ?? sessionStorage.getItem(key);
  } catch {
    return null;
  }
}

export function writeLocal(key: string, value: string | null): void {
  try {
    if (value === null) {
      localStorage.removeItem(key);
      sessionStorage.removeItem(key);
    } else {
      localStorage.setItem(key, value);
    }
  } catch {
    // Storage can be disabled in restricted WebViews; in-memory state still works.
  }
}

export function getToken(): string {
  const t = (readLocal(KEYS.token) ?? '').trim();
  return TOKEN_PATTERN.test(t) ? t : '';
}

export class ApiError extends Error {
  constructor(message: string, readonly status: number, readonly code?: string) {
    super(message);
  }
}

type Options = { method?: string; body?: unknown; auth?: boolean; signal?: AbortSignal };

function takePrefetched(url: string): Promise<Response | null> | null {
  if (typeof window === 'undefined') return null;
  const prefetched = window.__morrowPrefetch;
  if (!prefetched || !Object.prototype.hasOwnProperty.call(prefetched, url)) return null;
  const pending = prefetched[url];
  delete prefetched[url];
  return pending ?? null;
}

export async function api<T = unknown>(
  path: string,
  { method = 'GET', body, auth = true, signal }: Options = {}
): Promise<T> {
  const headers: Record<string, string> = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const token = auth ? getToken() : '';
  if (token) headers.Authorization = `Bearer ${token}`;

  const url = API_BASE + path;
  // The head script prefetches public GETs with the same URL, credentials and cache mode.
  const prefetched = method === 'GET' && body === undefined && !auth && !signal ? takePrefetched(url) : null;

  let res: Response;
  try {
    const early = prefetched ? await prefetched.catch(() => null) : null;
    res = early ?? await fetch(url, {
      method,
      headers,
      signal,
      cache: 'no-store',
      credentials: 'same-origin',
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new ApiError('連不上伺服器，請檢查網路。', 0, 'OFFLINE');
  }

  const json = (await res.json().catch(() => null)) as { success?: boolean; error?: string; code?: string } | null;
  if (!res.ok || !json || json.success === false) {
    const fallback =
      res.status === 401
        ? '登入已失效，請重新登入。'
        : res.status === 403
          ? '沒有權限做這件事。'
          : '伺服器出了問題，請再試一次。';
    throw new ApiError(json?.error || fallback, res.status, json?.code);
  }
  return json as T;
}
