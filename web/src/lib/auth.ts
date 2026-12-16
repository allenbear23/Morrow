import { api, getToken, KEYS, readLocal, writeLocal } from './api';

export type User = { userId: string; displayName: string; pictureUrl?: string; seatNumber?: number | null };

type SessionReply = { data: User; sessionToken: string; isAdmin?: boolean };
type PublicConfig = { data: { line_liff_id: string; turnstile_site_key: string; site_url?: string; app_version?: string } };

const LIFF_SDK = 'https://static.line-scdn.net/liff/edge/2/sdk.js';
const LIFF_INIT_TIMEOUT_MS = 6000;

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

declare global { interface Window { liff?: Liff } }

let configPromise: Promise<PublicConfig['data']> | null = null;
export function publicConfig() {
  configPromise ??= api<PublicConfig>('/api/public-config', { auth: false }).then((r) => r.data);
  return configPromise;
}

function loadScript(src: string) {
  return new Promise<void>((resolve, reject) => {
    if (document.querySelector(`script[src="${src}"]`)) { resolve(); return; }
    const s = document.createElement('script');
    s.src = src; s.async = true; s.charset = 'utf-8';
    s.onload = () => resolve();
    s.onerror = () => reject(new Error('script'));
    document.head.appendChild(s);
  });
}

let liffPromise: Promise<Liff | null> | null = null;
export function loadLiff() {
  liffPromise ??= (async () => {
    try {
      const { line_liff_id: liffId } = await publicConfig();
      await loadScript(LIFF_SDK);
      const liff = window.liff;
      if (!liff) return null;
      await Promise.race([
        liff.init({ liffId, withLoginOnExternalBrowser: false }),
        new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), LIFF_INIT_TIMEOUT_MS)),
      ]);
      return liff;
    } catch {
      return null;
    }
  })();
  return liffPromise;
}

export function isInLine() {
  return typeof navigator !== 'undefined' && /\bLine\//i.test(navigator.userAgent);
}

export function cachedUser(): User | null {
  if (readLocal(KEYS.loggedOut) === '1' || !getToken()) return null;
  try { return JSON.parse(readLocal(KEYS.user) ?? 'null') as User | null; } catch { return null; }
}

export function cachedAdmin() {
  return readLocal(KEYS.admin) === 'true';
}

function storeSession(reply: SessionReply) {
  writeLocal(KEYS.token, reply.sessionToken);
  writeLocal(KEYS.user, JSON.stringify(reply.data));
  writeLocal(KEYS.admin, reply.isAdmin ? 'true' : null);
  writeLocal(KEYS.loggedOut, null);
  if (reply.data.seatNumber) writeLocal(KEYS.seat, String(reply.data.seatNumber));
}

/** Confirms a stored sign-in with the server; clears it when the server no longer knows it. */
export async function refreshSession(): Promise<{ user: User; isAdmin: boolean } | null> {
  if (!getToken() || readLocal(KEYS.loggedOut) === '1') return null;
  try {
    const reply = await api<SessionReply>('/api/auth/session', { method: 'POST', body: { refreshOnly: true } });
    storeSession(reply);
    return { user: reply.data, isAdmin: !!reply.isAdmin };
  } catch (e) {
    if ((e as { status?: number }).status === 401) clearSession();
    return null;
  }
}

/** Turns a LINE sign-in that LIFF already holds into a Morrow session. */
export async function exchangeLiffSession(): Promise<{ user: User; isAdmin: boolean } | null> {
  if (readLocal(KEYS.loggedOut) === '1') return null;
  const liff = await loadLiff();
  if (!liff || !liff.isLoggedIn()) return null;
  const profile = await liff.getProfile().catch(() => null);
  if (!profile) return null;
  const seat = Number(readLocal(KEYS.seat)) || null;
  const reply = await api<SessionReply>('/api/auth/session', {
    method: 'POST',
    auth: false,
    body: {
      userId: profile.userId, displayName: profile.displayName, pictureUrl: profile.pictureUrl ?? '',
      idToken: liff.getIDToken(), accessToken: liff.getAccessToken(), seatNumber: seat,
    },
  });
  storeSession(reply);
  return { user: reply.data, isAdmin: !!reply.isAdmin };
}

/** Sends the person to LINE to sign in; they come back to the page they were on. */
export async function startLogin() {
  writeLocal(KEYS.loggedOut, null);
  const config = await publicConfig().catch(() => null);
  const liff = await loadLiff();
  const liffId = config?.line_liff_id ?? '';
  if (liff && liff.isInClient()) { window.location.href = `https://liff.line.me/${liffId}`; return; }
  if (liff) {
    try { liff.login({ redirectUri: window.location.href.split('#')[0] }); return; } catch { /* falls through */ }
  }
  if (liffId) window.location.href = `https://liff.line.me/${liffId}`;
}

export function clearSession() {
  writeLocal(KEYS.token, null);
  writeLocal(KEYS.user, null);
  writeLocal(KEYS.admin, null);
}

export async function logout() {
  await api('/api/auth/logout', { method: 'POST' }).catch(() => null);
  const liff = await loadLiff();
  try { liff?.logout(); } catch { /* the Morrow session is already gone */ }
  clearSession();
  writeLocal(KEYS.loggedOut, '1');
}

export async function loginWithAdminKey(adminKey: string, name: string) {
  const reply = await api<{ sessionToken: string; name: string }>('/api/auth/login-admin', {
    method: 'POST', auth: false, body: { adminKey: adminKey.trim(), customName: name },
  });
  writeLocal(KEYS.token, reply.sessionToken);
  writeLocal(KEYS.admin, 'true');
  writeLocal(KEYS.loggedOut, null);
}

/** Saves the signed-in person's seat number and returns the user as the server now has it. */
export async function saveSeat(user: User, seat: number | null) {
  const reply = await api<{ data: { seatNumber: number | null } }>('/api/user/profile', { method: 'POST', body: { seatNumber: seat } });
  const next = { ...user, seatNumber: reply.data.seatNumber };
  writeLocal(KEYS.user, JSON.stringify(next));
  writeLocal(KEYS.seat, next.seatNumber ? String(next.seatNumber) : null);
  return next;
}

/** Opens LINE's friend and group picker with a link to Morrow; false when LINE can't do it here. */
export async function shareInLine() {
  const liff = await loadLiff();
  const config = await publicConfig().catch(() => null);
  if (!liff || !config || !liff.isApiAvailable('shareTargetPicker')) return false;
  await liff.shareTargetPicker([{ type: 'text', text: `高二10班課表與事項通知系統（LINE MINI App）：\n${`https://liff.line.me/${config.line_liff_id}`}` }]);
  return true;
}
