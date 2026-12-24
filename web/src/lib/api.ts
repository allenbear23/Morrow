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

type Options = {
  method?: string;
  body?: unknown;
  auth?: boolean;
  signal?: AbortSignal;
  headers?: Record<string, string>;
};

export async function api<T = unknown>(
  path: string,
  { method = 'GET', body, auth = true, signal, headers: extraHeaders }: Options = {}
): Promise<T> {
  const isFormData = typeof FormData !== 'undefined' && body instanceof FormData;
  const headers: Record<string, string> = { ...(extraHeaders ?? {}) };
  if (body !== undefined && !isFormData) headers['Content-Type'] = 'application/json';

  const url = API_BASE + path;

  let res: Response;
  try {
    res = await fetch(url, {
      method,
      headers,
      signal,
      cache: 'no-store',
      credentials: API_BASE ? 'include' : 'same-origin',
      body: body === undefined ? undefined : isFormData ? body : JSON.stringify(body),
    });
  } catch {
    throw new ApiError('連不上伺服器，請檢查網路。', 0, 'OFFLINE');
  }

  // A rejected cookie session means private class data must be dropped everywhere.
  if (res.status === 401 && auth && typeof window !== 'undefined') {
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
  { auth = true, onProgress }: { auth?: boolean; onProgress?: (percent: number) => void } = {}
): Promise<T> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', API_BASE + path, true);
    xhr.withCredentials = Boolean(API_BASE);

    if (onProgress && xhr.upload) {
      xhr.upload.onprogress = (event) => {
        if (event.lengthComputable && event.total > 0) {
          onProgress(Math.min(99, Math.round((event.loaded / event.total) * 100)));
        }
      };
    }

    xhr.onerror = () => reject(new ApiError('連不上伺服器，請檢查網路。', 0, 'OFFLINE'));
    xhr.onabort = () => reject(new ApiError('上傳已取消。', 0, 'ABORTED'));
    xhr.onload = () => {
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
