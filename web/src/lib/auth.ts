import type {
  AdminLoginResponse,
  AuthSessionResponse,
  PublicConfigResponse,
  SessionUser,
  UserProfileUpdateResponse,
} from '@shared/contracts';
import { api, hasSessionHint, KEYS, readLocal, writeLocal } from './api';

export type User = SessionUser;

export type PublicConfigData = PublicConfigResponse['data'] & {
  appVersion?: string;
};

const LIFF_SDK = 'https://static.line-scdn.net/liff/edge/2/sdk.js';
const LIFF_INIT_TIMEOUT_MS = 12000;
const LOGIN_RETURN_KEY = 'morrow_login_return';

export function saveLoginReturnPath(path?: string): void {
  try {
    const target = path ?? `${window.location.pathname}${window.location.hash}`;
    if (target.startsWith('/') && !target.startsWith('//')) {
      sessionStorage.setItem(LOGIN_RETURN_KEY, target);
    }
  } catch {
    // ignore storage errors
  }
}

export function consumeLoginReturnPath(): string | null {
  try {
    const val = sessionStorage.getItem(LOGIN_RETURN_KEY);
    if (val) sessionStorage.removeItem(LOGIN_RETURN_KEY);
    if (val && val.startsWith('/') && !val.startsWith('//')) return val;
  } catch {
    // ignore storage errors
  }
  return null;
}

type Liff = {
  init(o: { liffId: string; withLoginOnExternalBrowser?: boolean }): Promise<void>;
  isLoggedIn(): boolean;
  isInClient(): boolean;
  login(o?: { redirectUri?: string }): void;
  logout(): void;
  getProfile(): Promise<{ userId: string; displayName: string; pictureUrl?: string }>;
  getIDToken(): string | null;
  getAccessToken(): string | null;
  isApiAvailable(name: string): boolean;
  shareTargetPicker(messages: { type: 'text'; text: string }[]): Promise<unknown>;
};

declare global {
  interface Window {
    liff?: Liff;
  }
}

type RawPublicConfigReply = {
  data: Partial<PublicConfigResponse['data']> & {
    line_liff_id?: string;
    turnstile_site_key?: string;
    app_version?: string;
  };
};

let configPromise: Promise<PublicConfigData> | null = null;
export function publicConfig(): Promise<PublicConfigData> {
  if (!configPromise) {
    const pending = api<RawPublicConfigReply>('/api/public-config', { auth: false })
      .then((r): PublicConfigData => {
        const d = r.data;
        return {
          liffId: d.liffId ?? d.line_liff_id ?? '',
          turnstileSiteKey: d.turnstileSiteKey ?? d.turnstile_site_key ?? '',
          weatherEnabled: d.weatherEnabled ?? true,
          weatherLocation: d.weatherLocation ?? '臺北市',
          semesterStart: d.semesterStart ?? '2026-08-31',
          totalWeeks: d.totalWeeks ?? 21,
          secondaryBotReserved: true,
          appVersion: d.app_version ?? '2.0.0',
        };
      })
      .catch((error) => {
        configPromise = null;
        throw error;
      });
    configPromise = pending;
  }
  return configPromise;
}

function loadScript(src: string): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const existing = document.querySelector(`script[src="${src}"]`) as HTMLScriptElement | null;
    if (existing && window.liff) {
      resolve();
      return;
    }
    if (existing) {
      existing.addEventListener('load', () => resolve(), { once: true });
      existing.addEventListener('error', () => reject(new Error('LIFF SDK 載入失敗')), { once: true });
      return;
    }
    const s = document.createElement('script');
    s.src = src;
    s.async = true;
    s.charset = 'utf-8';
    s.onload = () => resolve();
    s.onerror = () => reject(new Error('LIFF SDK 載入失敗（請檢查網路或廣告阻擋器）'));
    document.head.appendChild(s);
  });
}

let liffPromise: Promise<Liff | null> | null = null;
let lastLiffError: string | null = null;

export function getLastLiffError(): string | null {
  return lastLiffError;
}

export function loadLiff(): Promise<Liff | null> {
  if (!liffPromise) {
    liffPromise = (async () => {
      try {
        lastLiffError = null;
        const { liffId } = await publicConfig();
        if (!liffId) {
          lastLiffError = '系統尚未設定 LINE_LIFF_ID';
          liffPromise = null;
          return null;
        }
        await loadScript(LIFF_SDK);
        const liff = window.liff;
        if (!liff) {
          lastLiffError = 'LIFF SDK 未正確初始化';
          liffPromise = null;
          return null;
        }
        await Promise.race([
          liff.init({ liffId, withLoginOnExternalBrowser: false }),
          new Promise((_, reject) =>
            setTimeout(() => reject(new Error('LINE 登入初始化逾時，請重新整理後再試')), LIFF_INIT_TIMEOUT_MS)
          ),
        ]);
        return liff;
      } catch (err) {
        lastLiffError = err instanceof Error ? err.message : String(err);
        liffPromise = null;
        return null;
      }
    })();
  }
  return liffPromise;
}

export function isInLine(): boolean {
  return typeof navigator !== 'undefined' && /\bLine\//i.test(navigator.userAgent);
}

export function cachedUser(): User | null {
  if (!hasSessionHint()) return null;
  try {
    return JSON.parse(readLocal(KEYS.user) ?? 'null') as User | null;
  } catch {
    return null;
  }
}

export function cachedAdmin(): boolean {
  return readLocal(KEYS.admin) === 'true' && hasSessionHint();
}

function storeSession(user: User): void {
  // The session itself is an HttpOnly cookie; never persist a bearer token in JS-readable storage.
  writeLocal(KEYS.token, null);
  writeLocal(KEYS.user, JSON.stringify(user));
  writeLocal(KEYS.admin, user.isAdmin ? 'true' : null);
  writeLocal(KEYS.loggedOut, null);
  if (user.seatNumber) writeLocal(KEYS.seat, String(user.seatNumber));
}

/** Confirms a stored sign-in with the server when a session endpoint is available; clears only on 401. */
export async function refreshSession(): Promise<{ user: User; isAdmin: boolean } | null> {
  if (readLocal(KEYS.loggedOut) === '1') return null;
  try {
    const reply = await api<AuthSessionResponse & { data?: User; isAdmin?: boolean }>('/api/auth/session', {
      method: 'GET',
    });
    const user = reply.user ?? reply.data;
    if (!user) return null;
    const isAdmin = Boolean(user.isAdmin ?? reply.isAdmin);
    const normalized: User = { ...user, isAdmin };
    storeSession(normalized);
    return { user: normalized, isAdmin };
  } catch (e) {
    const status = (e as { status?: number }).status;
    if (status === 401) clearSession();
    return null;
  }
}

/** Exchanges an active LIFF LINE login into a Morrow session cookie. */
export async function exchangeLiffSession(): Promise<{ user: User; isAdmin: boolean } | null> {
  if (readLocal(KEYS.loggedOut) === '1') return null;
  const params = new URLSearchParams(window.location.search);
  const oauthError = params.get('error');
  if (oauthError) {
    const desc = params.get('error_description');
    throw new Error(desc ? `LINE 登入失敗：${desc}` : `LINE 登入已取消或失敗（${oauthError}）`);
  }

  const hasCode = params.has('code');
  const liff = await loadLiff();
  if (!liff) {
    if (hasCode) {
      throw new Error(lastLiffError || 'LINE 登入初始化失敗，請改用一般瀏覽器重新開啟或稍後再試');
    }
    return null;
  }
  if (!liff.isLoggedIn()) {
    if (hasCode) {
      throw new Error('瀏覽器未完成 LINE 驗證狀態（可能是隱私模式或擋掉了 Cookie／儲存空間），請重新點一次「用 LINE 登入」');
    }
    return null;
  }
  const idToken = liff.getIDToken() ?? undefined;
  const accessToken = liff.getAccessToken() ?? undefined;
  if (!idToken && !accessToken) {
    if (hasCode) {
      throw new Error('未能取得 LINE 驗證憑證，請重新登入');
    }
    return null;
  }

  const reply = await api<AuthSessionResponse>('/api/auth/session', {
    method: 'POST',
    auth: false,
    body: { idToken, accessToken },
  });
  storeSession(reply.user);
  return { user: reply.user, isAdmin: reply.user.isAdmin };
}

/** Starts LINE login via LIFF and returns to the current page. */
export async function startLogin(): Promise<void> {
  writeLocal(KEYS.loggedOut, null);
  saveLoginReturnPath();
  const config = await publicConfig().catch(() => null);
  const liff = await loadLiff();
  const liffId = config?.liffId ?? '';
  if (liff && liff.isInClient() && liffId) {
    window.location.href = `https://liff.line.me/${liffId}`;
    return;
  }
  if (liff) {
    try {
      liff.login({ redirectUri: window.location.href.split('#')[0] });
      return;
    } catch {
      // Fall through to universal LIFF URL.
    }
  }
  if (liffId) {
    window.location.href = `https://liff.line.me/${liffId}`;
    return;
  }
  throw new Error(lastLiffError || '無法啟動 LINE 登入，請稍後再試');
}

export function clearSession(): void {
  writeLocal(KEYS.token, null);
  writeLocal(KEYS.user, null);
  writeLocal(KEYS.admin, null);
  // Derived class data must never outlive the session that was allowed to read it.
  writeLocal(KEYS.items, null);
}

export async function logout(): Promise<void> {
  await api('/api/auth/logout', { method: 'POST' }).catch(() => null);
  const liff = await loadLiff();
  try {
    liff?.logout();
  } catch {
    // Morrow session is already cleared.
  }
  clearSession();
  writeLocal(KEYS.loggedOut, '1');
}

export async function loginWithAdminKey(adminKey: string, name: string, turnstileToken?: string): Promise<User> {
  await api<AdminLoginResponse>('/api/auth/login-admin', {
    method: 'POST',
    auth: false,
    body: { adminKey: adminKey.trim(), turnstileToken },
  });
  const adminUser: User = {
    userId: 'admin',
    displayName: name.trim() || '管理員',
    pictureUrl: '',
    seatNumber: null,
    isAdmin: true,
    isEnvAdmin: true,
  };
  storeSession(adminUser);
  return adminUser;
}

/** Saves the signed-in person's seat number and returns the updated user record. */
export async function saveSeat(user: User, seat: number | null): Promise<User> {
  const reply = await api<UserProfileUpdateResponse>('/api/user/profile', {
    method: 'POST',
    body: { seatNumber: seat },
  });
  storeSession(reply.user);
  return reply.user;
}

/** Opens LINE ShareTargetPicker with a link to Morrow; returns false outside LINE. */
export async function shareInLine(): Promise<boolean> {
  const liff = await loadLiff();
  const config = await publicConfig().catch(() => null);
  if (!liff || !config?.liffId || !liff.isApiAvailable('shareTargetPicker')) return false;
  await liff.shareTargetPicker([
    { type: 'text', text: `高二10班課表與事項通知系統（LINE MINI App）：\nhttps://liff.line.me/${config.liffId}` },
  ]);
  return true;
}
