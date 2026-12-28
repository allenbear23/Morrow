// Calls to Morrow's Worker API. Auth lives in an HttpOnly session cookie so JS never handles bearer tokens.
// Session cookies are SameSite=Lax and the Worker rejects cross-origin cookie mutations, so
// NEXT_PUBLIC_API_BASE (when set) must be same-origin (e.g. a path prefix on the Worker origin).
export const API_BASE = (process.env.NEXT_PUBLIC_API_BASE ?? '').replace(/\/+$/, '');

// Storage keys preserved for seamless sign-in continuity across upgrades.
export const KEYS = {
  token: 'ckhs_session_token',
  user: 'ckhs_line_user',
  admin: 'ckhs_is_admin',
  seat: 'ckhs_seat_number',
  loggedOut: 'ckhs_logged_out',
  items: 'ckhs_class_schedule_todos_v2',
  pendingSlot: 'morrow_pending_slot',
  loginStarted: 'morrow_login_started',
  rows: 'morrow_rows_',
} as const;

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

/** Best-effort client hint that a session may exist; the HttpOnly cookie is the real authority. */
export function hasSessionHint(): boolean {
  return readLocal(KEYS.loggedOut) !== '1' && readLocal(KEYS.user) !== null;
}

export class ApiError extends Error {
  readonly status: number;
  readonly code?: string;

  constructor(message: string, status: number, code?: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const EARLY_FOR_MS = 10_000;
const early = new Map<string, { at: number; reply: Promise<Response | null> }>();

const get = (path: string, signal?: AbortSignal) =>
  fetch(API_BASE + path, { signal, cache: 'no-store', credentials: API_BASE ? 'include' : 'same-origin' });

/**
 * Asks for what a page will need while the sign-in is still being checked, which saves one trip.
 * The reply waits here unread: `api` picks it up once the page knows who is signed in, and asks again if it was refused.
 */
export function preload(...paths: string[]): void {
  if (!hasSessionHint()) return;
  for (const path of paths) {
    if (!early.has(path)) early.set(path, { at: Date.now(), reply: get(path).catch(() => null) });
  }
}

async function takeEarly(path: string): Promise<Response | null> {
  const found = early.get(path);
  early.delete(path);
  if (!found || Date.now() - found.at > EARLY_FOR_MS) return null;
  const reply = await found.reply;
  return reply?.ok ? reply : null;
}

type Options = {
  method?: string;
  body?: unknown;
  auth?: boolean;
  signal?: AbortSignal;
  headers?: Record<string, string>;
  /** The session probe handles its own 401; it must not broadcast a global sign-out. */
  silentUnauthorized?: boolean;
};

export async function api<T = unknown>(
  path: string,
  { method = 'GET', body, auth = true, signal, headers: extraHeaders, silentUnauthorized = false }: Options = {}
): Promise<T> {
  const isFormData = typeof FormData !== 'undefined' && body instanceof FormData;
  const headers: Record<string, string> = { ...(extraHeaders ?? {}) };
  if (body !== undefined && !isFormData) headers['Content-Type'] = 'application/json';

  const url = API_BASE + path;

  // Signing in, signing out or saving makes every early reply out of date.
  if (method !== 'GET') early.clear();

  let res: Response;
  try {
    res = (method === 'GET' && auth && !extraHeaders && (await takeEarly(path))) || await fetch(url, {
      method,
      headers,
      signal,
      cache: 'no-store',
      credentials: API_BASE ? 'include' : 'same-origin',
      body: body === undefined ? undefined : isFormData ? body : JSON.stringify(body),
    });
  } catch (err) {
    if (signal?.aborted || (err instanceof Error && err.name === 'AbortError')) {
      throw err;
    }
    throw new ApiError('連不上伺服器，請檢查網路。', 0, 'OFFLINE');
  }

  // A rejected cookie session means private class data must be dropped everywhere.
  if (res.status === 401 && auth && !silentUnauthorized && typeof window !== 'undefined') {
    window.dispatchEvent(new Event('morrow:unauthorized'));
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

export function apiUpload<T = unknown>(
  path: string,
  formData: FormData,
  { auth = true, onProgress, signal }: { auth?: boolean; onProgress?: (percent: number) => void; signal?: AbortSignal } = {}
): Promise<T> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new ApiError('上傳已取消。', 0, 'ABORTED'));
      return;
    }

    const xhr = new XMLHttpRequest();
    xhr.open('POST', API_BASE + path, true);
    xhr.withCredentials = Boolean(API_BASE);

    const onAbort = () => xhr.abort();
    const cleanup = () => {
      signal?.removeEventListener('abort', onAbort);
    };
    signal?.addEventListener('abort', onAbort, { once: true });

    if (onProgress && xhr.upload) {
      xhr.upload.onprogress = (event) => {
        if (event.lengthComputable && event.total > 0) {
          onProgress(Math.min(99, Math.round((event.loaded / event.total) * 100)));
        }
      };
    }

    xhr.onerror = () => {
      cleanup();
      reject(new ApiError('連不上伺服器，請檢查網路。', 0, 'OFFLINE'));
    };
    xhr.onabort = () => {
      cleanup();
      reject(new ApiError('上傳已取消。', 0, 'ABORTED'));
    };
    xhr.onload = () => {
      cleanup();
      if (xhr.status === 401 && auth && typeof window !== 'undefined') {
        window.dispatchEvent(new Event('morrow:unauthorized'));
      }
      let json: { success?: boolean; error?: string; code?: string } | null = null;
      try {
        json = JSON.parse(xhr.responseText) as { success?: boolean; error?: string; code?: string };
      } catch {
        json = null;
      }
      if (xhr.status < 200 || xhr.status >= 300 || !json || json.success === false) {
        const fallback =
          xhr.status === 401
            ? '登入已失效，請重新登入。'
            : xhr.status === 403
              ? '沒有權限做這件事。'
              : '伺服器出了問題，請再試一次。';
        reject(new ApiError(json?.error || fallback, xhr.status, json?.code));
        return;
      }
      onProgress?.(100);
      resolve(json as T);
    };

    xhr.send(formData);
  });
}
