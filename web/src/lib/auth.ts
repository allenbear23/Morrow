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
const LIFF_INIT_TIMEOUT_MS = 15000;
/** Coming back from LINE, the SDK also trades the code for tokens, so a slow phone network gets longer. */
const LIFF_RETURN_TIMEOUT_MS = 20000;
/** How long a login begun in this browser is still expected to come back from LINE. */
const LOGIN_STARTED_TTL_MS = 10 * 60_000;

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
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('timeout')), timeoutMs);
        const settle = (ok: boolean, error?: unknown) => {
          clearTimeout(timer);
          if (ok) resolve();
          else reject(error);
        };
        try {
          liff.init({ liffId, withLoginOnExternalBrowser: false }).then(
            () => settle(true),
            (error) => settle(false, error)
          );
        } catch (error) {
          settle(false, error);
        }
      });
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
  else writeLocal(KEYS.seat, null);
}

/** Confirms a stored sign-in with the server when a session endpoint is available; clears only on 401. */
export async function refreshSession(): Promise<{ user: User; isAdmin: boolean } | null> {
  if (readLocal(KEYS.loggedOut) === '1') return null;
  try {
    const reply = await api<AuthSessionResponse & { data?: User; isAdmin?: boolean }>('/api/auth/session', {
      method: 'GET',
      // A 401 here is just "not signed in yet"; the store applies the returned null
      // only if no explicit login happened while this probe was in flight.
      silentUnauthorized: true,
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

/**
 * True while a login started in this browser may still be on its way back from LINE.
 * The marker holds the start time; the legacy value '1' has no age and is ignored.
 */
export function pendingBrowserLogin(): boolean {
  const raw = readLocal(KEYS.loginStarted);
  if (!raw || raw === '1') return false;
  const at = Number(raw);
  if (!Number.isFinite(at) || at <= 0) return false;
  const age = Date.now() - at;
  // A small negative age means the clock moved; a large one means the marker is stale.
  return age < LOGIN_STARTED_TTL_MS && age >= -60_000;
}

/** How a page load should treat a possible return from LINE. */
export function loginReturnKind(
  search: string,
  inLine: boolean
): { returningFromLine: boolean; backInBrowser: boolean } {
  const params = new URLSearchParams(search);
  const loginStarted = pendingBrowserLogin();
  return {
    returningFromLine: params.has('code') || params.has('liff.state') || loginStarted,
    backInBrowser: !inLine && (params.has('code') || params.has('error') || loginStarted),
  };
}

/** What to tell someone who came back from LINE in a browser and is still not signed in. */
function returnFailure(startedHere: boolean, cancelled: boolean): Error {
  if (cancelled) return new Error('LINE 登入取消了。');
  // LINE opens the phone's default browser, and only the browser that began can finish.
  if (!startedHere) return new Error('LINE 換了一個瀏覽器打開。在這裡再按一次就好。');
  return new Error('這次沒有登入成功，請再按一次。');
}

/** Finishes a sign-in that began in a browser outside LINE. Throws the reason when it did not work. */
export async function finishBrowserLogin(
  cancelled: boolean
): Promise<{ user: User; isAdmin: boolean } | null> {
  const startedHere = readLocal(KEYS.loginStarted) !== null;
  const fresh = pendingBrowserLogin();
  const params = new URLSearchParams(window.location.search);
  const oauthReturn = params.has('code') || params.has('liff.state') || params.has('error');
  // A signed-out browser is not waiting for LINE; drop any leftover marker instead of retrying LIFF.
  if (readLocal(KEYS.loggedOut) === '1') {
    writeLocal(KEYS.loginStarted, null);
    return null;
  }
  if (cancelled) {
    writeLocal(KEYS.loginStarted, null);
    throw returnFailure(startedHere, true);
  }
  // A slow sign-in may reach the callback page long after the click; restart the clock so the landing page still finishes.
  // Ordinary page loads while a sign-in is pending do not refresh it, so an abandoned sign-in expires.
  if (oauthReturn) writeLocal(KEYS.loginStarted, String(Date.now()));
  // On a real return from LINE the SDK redirects the page during liff.init and never resolves here.
  // The marker therefore has to outlive this await so the landing page still knows to exchange the tokens.
  const liff = await loadLiff(LIFF_RETURN_TIMEOUT_MS);
  if (!liff) {
    // On a LINE return the SDK may still be trading the code; keep the marker so its redirect can still finish.
    if (!oauthReturn) writeLocal(KEYS.loginStarted, null);
    throw returnFailure(startedHere, false);
  }
  let session: { user: User; isAdmin: boolean } | null = null;
  try {
    session = await exchangeLiffSession();
  } catch (error) {
    const status = (error as { status?: number }).status;
    // A refused sign-in must not retry on every later page load; a network or server hiccup may.
    if (!(status === 0 || (typeof status === 'number' && status >= 500))) {
      writeLocal(KEYS.loginStarted, null);
    }
    throw error;
  }
  if (session) {
    writeLocal(KEYS.loginStarted, null);
    return session;
  }
  if (startedHere && fresh && !oauthReturn) {
    // Another tab may still be at LINE; leave the marker for the tab that finishes.
    return null;
  }
  writeLocal(KEYS.loginStarted, null);
  throw returnFailure(startedHere, false);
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
  const liffId = config?.liffId ?? '';
  // Inside LINE the LIFF address signs in directly; waiting for the SDK here would only add a way to fail.
  if (liffId && isInLine()) {
    window.location.href = `https://liff.line.me/${liffId}`;
    return;
  }
  const liff = await loadLiff();
  // Outside LINE, that address would open the LINE app and leave this browser signed out.
  if (!liff) throw new Error('連不上 LINE，請再按一次。');
  if (isInLine()) {
    // The config lookup may have failed once before loadLiff retried it; inside LINE, open the LIFF address.
    const id = (await publicConfig().catch(() => null))?.liffId ?? '';
    if (id) {
      window.location.href = `https://liff.line.me/${id}`;
      return;
    }
  }
  writeLocal(KEYS.loginStarted, String(Date.now()));
  try {
    liff.login({ redirectUri: window.location.href.split('#')[0] });
  } catch (error) {
    writeLocal(KEYS.loginStarted, null);
    throw error;
  }
}

export function clearSession(): void {
  writeLocal(KEYS.token, null);
  writeLocal(KEYS.user, null);
  writeLocal(KEYS.admin, null);
  writeLocal(KEYS.seat, null);
  writeLocal(KEYS.pendingSlot, null);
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
  writeLocal(KEYS.loginStarted, null);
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

export async function loginWithAdminKey(adminKey: string, turnstileToken?: string): Promise<User> {
  const reply = await api<
    AdminLoginResponse & {
      user?: {
        userId: string;
        displayName: string;
        isAdmin?: boolean;
        pictureUrl?: string | null;
        seatNumber?: number | null;
      };
    }
  >('/api/auth/login-admin', {
    method: 'POST',
    auth: false,
    body: { adminKey: adminKey.trim(), turnstileToken },
  });
  if (reply.user) {
    const adminUser: User = {
      userId: reply.user.userId,
      displayName: reply.user.displayName || '系統管理員',
      pictureUrl: reply.user.pictureUrl ?? '',
      seatNumber: reply.user.seatNumber ?? null,
      isAdmin: true,
      isEnvAdmin: true,
    };
    storeSession(adminUser);
    return adminUser;
  }
  const confirmed = await refreshSession();
  if (confirmed) return confirmed.user;
  const fallbackAdmin: User = {
    userId: 'admin',
    displayName: '系統管理員',
    pictureUrl: '',
    seatNumber: null,
    isAdmin: true,
    isEnvAdmin: true,
  };
  storeSession(fallbackAdmin);
  return fallbackAdmin;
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
