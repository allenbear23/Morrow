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
const LIFF_INIT_TIMEOUT_MS = 6000;
/** Coming back from LINE, the SDK also trades the code for tokens, so a slow phone network gets longer. */
const LIFF_RETURN_TIMEOUT_MS = 20000;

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
    if (window.liff) {
      resolve();
      return;
    }
    // A tag left by a failed try never fires again, so start over with a new one.
    document.querySelector(`script[src="${src}"]`)?.remove();
    const s = document.createElement('script');
    s.src = src;
    s.async = true;
    s.charset = 'utf-8';
    s.onload = () => resolve();
    s.onerror = () => reject(new Error('script'));
    document.head.appendChild(s);
  });
}

let liffPromise: Promise<Liff | null> | null = null;
/** Resolves to null when LINE cannot be reached. A failed try is forgotten, so the next call tries again. */
export function loadLiff(timeoutMs = LIFF_INIT_TIMEOUT_MS): Promise<Liff | null> {
  liffPromise ??= (async () => {
    try {
      const { liffId } = await publicConfig();
      if (!liffId) throw new Error('no LIFF id');
      await loadScript(LIFF_SDK);
      const liff = window.liff;
      if (!liff) throw new Error('no LIFF SDK');
      await Promise.race([
        liff.init({ liffId, withLoginOnExternalBrowser: false }),
        new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), timeoutMs)),
      ]);
      return liff;
    } catch {
      liffPromise = null;
      return null;
    }
  })();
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
    if (status === 401) {
      clearSession();
      return null;
    }
    // No answer is not a sign-out. The server still decides what this person may read.
    const user = cachedUser();
    return user && { user, isAdmin: cachedAdmin() };
  }
}

/** What to tell someone who came back from LINE in a browser and is still not signed in. */
function returnFailure(startedHere: boolean, cancelled: boolean): Error {
  if (cancelled) return new Error('LINE 登入取消了。');
  // LINE opens the phone's default browser, and only the browser that began can finish.
  if (!startedHere) return new Error('LINE 換了一個瀏覽器打開。在這裡再按一次就好。');
  return new Error('這次沒有登入成功，請再按一次。');
}

/** Finishes a sign-in that began in a browser outside LINE. Throws the reason when it did not work. */
export async function finishBrowserLogin(cancelled: boolean): Promise<{ user: User; isAdmin: boolean }> {
  const startedHere = readLocal(KEYS.loginStarted) === '1';
  writeLocal(KEYS.loginStarted, null);
  if (cancelled) throw returnFailure(startedHere, true);
  await loadLiff(LIFF_RETURN_TIMEOUT_MS);
  const session = await exchangeLiffSession();
  if (!session) throw returnFailure(startedHere, false);
  return session;
}

/** Exchanges an active LIFF LINE login into a Morrow session cookie. */
export async function exchangeLiffSession(): Promise<{ user: User; isAdmin: boolean } | null> {
  if (readLocal(KEYS.loggedOut) === '1') return null;
  const liff = await loadLiff();
  if (!liff || !liff.isLoggedIn()) return null;
  const idToken = liff.getIDToken() ?? undefined;
  const accessToken = liff.getAccessToken() ?? undefined;
  if (!idToken && !accessToken) return null;

  const reply = await api<AuthSessionResponse>('/api/auth/session', {
    method: 'POST',
    auth: false,
    body: { idToken, accessToken },
  });
  storeSession(reply.user);
  return { user: reply.user, isAdmin: reply.user.isAdmin };
}

/** Starts LINE login via LIFF and returns to the current page. Throws the reason when it cannot start. */
export async function startLogin(): Promise<void> {
  writeLocal(KEYS.loggedOut, null);
  const config = await publicConfig().catch(() => null);
  const liff = await loadLiff();
  const liffId = config?.liffId ?? '';
  if (liff && liff.isInClient() && liffId) {
    window.location.href = `https://liff.line.me/${liffId}`;
    return;
  }
  if (!liff && isInLine() && liffId) {
    window.location.href = `https://liff.line.me/${liffId}`;
    return;
  }
  // Outside LINE, that address would open the LINE app and leave this browser signed out.
  if (!liff) throw new Error('連不上 LINE，請再按一次。');
  writeLocal(KEYS.loginStarted, '1');
  liff.login({ redirectUri: window.location.href.split('#')[0] });
}

export function clearSession(): void {
  writeLocal(KEYS.token, null);
  writeLocal(KEYS.user, null);
  writeLocal(KEYS.admin, null);
  // Derived class data must never outlive the session that was allowed to read it.
  writeLocal(KEYS.items, null);
}

/** Signs out here and on the server. False when the server did not confirm it, and then nothing has changed. */
export async function logout(): Promise<boolean> {
  const done = await api('/api/auth/logout', { method: 'POST' }).then(() => true, () => false);
  if (!done) return false;
  const liff = await loadLiff();
  try {
    liff?.logout();
  } catch {
    // Morrow session is already cleared.
  }
  clearSession();
  writeLocal(KEYS.loggedOut, '1');
  return true;
}

/** Asks, signs out, and asks again when it did not work. False when the person stays signed in. */
export async function askToSignOut(
  confirm: (title: string, body: string, yes: string, danger: boolean) => Promise<boolean>,
  title: string,
  body: string
): Promise<boolean> {
  if (!(await confirm(title, body, '登出', true))) return false;
  while (!(await logout())) {
    if (!(await confirm('沒有登出成功', '網路可能不穩，請再試一次。', '再試一次', true))) return false;
  }
  return true;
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
