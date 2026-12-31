'use client';

import type { GetTodosResponse, SaveTodosResponse } from '@shared/contracts';
import type { Period, SchoolDay } from '@shared/school';
import { usePathname } from 'next/navigation';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { api, ApiError, hasSessionHint, KEYS, readLocal, writeLocal, preload } from './api';
import {
  cachedAdmin,
  cachedUser,
  clearSession,
  exchangeLiffSession,
  finishBrowserLogin,
  isInLine,
  loginReturnKind,
  refreshSession,
  startLogin,
  type User,
} from './auth';
import { parseStore, sanitizeStore, type Item, type ItemStore } from './items';

export type Slot = { week: number; day: SchoolDay; period: Period };
export type SheetState =
  | { kind: 'slot'; slot: Slot; mode?: 'manual' | 'mo'; focusItem?: string }
  | { kind: 'login'; reason: string; auto?: boolean }
  | null;
export type LoadState = 'loading' | 'ready' | 'offline' | 'error';
export type Undo = { label: string; restore: () => Promise<void> } | null;
export type ChangeItemsResult = { ok: boolean; error?: string };

const MAX_CONFLICT_RETRIES = 2;

function needsTodosForPath(pathname: string): boolean {
  return (
    pathname === '/' ||
    pathname === '/timetable' ||
    pathname === '/timetable/' ||
    pathname === '/mo' ||
    pathname === '/mo/' ||
    pathname === '/confirm-task' ||
    pathname === '/confirm-task/'
  );
}

/** Admin auth shells must wait for real session verification instead of flashing cached state (F37). */
function isAdminShellPath(pathname: string): boolean {
  return /^\/(?:admin|slides\/admin|music\/admin)(?:\/|$)/.test(pathname);
}

type AuthCtx = {
  user: User | null;
  isAdmin: boolean;
  sessionReady: boolean;
  /** True once the initial server session verification has settled. */
  authChecked: boolean;
  openSheet: (s: SheetState) => void;
  /** Opens sign-in sheet and stores slot if not signed in; returns true when blocked. */
  needLogin: (reason: string, slot?: Slot) => boolean;
  login: () => void;
  setUser: (u: User | null, admin?: boolean) => void;
  setUndo: (u: Undo) => void;
  online: boolean;
};

type ItemsCtx = {
  items: ItemStore;
  itemsState: LoadState;
  itemsError: string;
  reloadItems: () => Promise<void>;
  /** Applies a change to the newest copy of the items and saves it; resolves { ok, error }. */
  changeItems: (change: (store: ItemStore) => ItemStore) => Promise<ChangeItemsResult>;
};

type Ctx = AuthCtx & ItemsCtx;

type OverlayCtx = {
  sheet: SheetState;
  openSheet: (s: SheetState) => void;
  undo: Undo;
  setUndo: (u: Undo) => void;
};

const AuthContext = createContext<AuthCtx | null>(null);
const ItemsContext = createContext<ItemsCtx | null>(null);
const OverlayContext = createContext<OverlayCtx | null>(null);

export function useAuth(): AuthCtx {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth outside AppProvider');
  return ctx;
}

export function useItems(): ItemsCtx {
  const ctx = useContext(ItemsContext);
  if (!ctx) throw new Error('useItems outside AppProvider');
  return ctx;
}

export function useApp(): Ctx {
  const auth = useAuth();
  const items = useItems();
  return useMemo<Ctx>(() => ({ ...auth, ...items }), [auth, items]);
}

export function useOverlays(): OverlayCtx {
  const ctx = useContext(OverlayContext);
  if (!ctx) throw new Error('useOverlays outside AppProvider');
  return ctx;
}

export function AppProvider({ children }: { children: ReactNode }) {
  const pathname = usePathname() || '/';
  const needsTodos = needsTodosForPath(pathname);
  const needsTodosRef = useRef(needsTodos);
  needsTodosRef.current = needsTodos;

  const [user, setUserState] = useState<User | null>(null);
  const [isAdmin, setIsAdmin] = useState(false);
  const [sessionReady, setSessionReady] = useState(false);
  /** False until the real session check settles, even when a cached session renders early. */
  const [authChecked, setAuthChecked] = useState(false);
  const [items, setItems] = useState<ItemStore>({});
  const [itemsState, setItemsState] = useState<LoadState>('loading');
  const [itemsError, setItemsError] = useState('');
  const [sheet, setSheet] = useState<SheetState>(null);
  const [undo, setUndo] = useState<Undo>(null);
  const [online, setOnline] = useState(true);
  const userRef = useRef<User | null>(null);
  const hadData = useRef(false);
  /** True once known/items came from the server rather than the local cache. */
  const dataVerified = useRef(false);
  /** Bumped whenever known.current is replaced by a server-backed value, so older GET replies are dropped. */
  const knownEpoch = useRef(0);
  /** Bumped by every explicit auth change in setUser (login, logout, admin, seat), so a late session check cannot clobber it. */
  const sessionOp = useRef(0);
  const isAdminRef = useRef(false);
  const autoLoginPrompted = useRef(false);
  const wasOnline = useRef(true);
  const authEpoch = useRef(0);
  /** The newest list the server is known to hold; the screen can be ahead of it while a change is being saved. */
  const known = useRef<ItemStore>({});
  /** Optimistic-lock version token matching `known.current` (F08). */
  const knownUpdatedAt = useRef<string | undefined>(undefined);
  const saving = useRef(0);
  const lastSave = useRef<Promise<unknown>>(Promise.resolve());
  const signedOut = useRef(false);

  const hasActiveSession = useCallback(() => Boolean(userRef.current) || hasSessionHint(), []);

  const clearPrivateData = useCallback(() => {
    authEpoch.current += 1;
    knownEpoch.current += 1;
    known.current = {};
    knownUpdatedAt.current = undefined;
    setItems({});
    setItemsState('ready');
    setItemsError('');
    // Drop any pending undo bar and close private slot sheet immediately (F27).
    setUndo(null);
    setSheet((current) => (current?.kind === 'slot' ? null : current));
    hadData.current = false;
    dataVerified.current = false;
    writeLocal(KEYS.items, null);
  }, []);

  const setUser = useCallback((u: User | null, admin?: boolean) => {
    sessionOp.current += 1;
    const prev = userRef.current;
    const prevId = prev?.userId ?? null;
    const nextId = u?.userId ?? null;
    const nextAdmin = admin ?? Boolean(u?.isAdmin);
    userRef.current = u;
    if (prevId !== nextId) authEpoch.current += 1;
    // Re-confirming the same identity (e.g. the background session check) must not churn
    // the user object reference, or effects keyed on app.user fetch everything twice.
    const unchanged = prev !== null && u !== null && prevId === nextId && isAdminRef.current === nextAdmin && JSON.stringify(prev) === JSON.stringify(u);
    isAdminRef.current = nextAdmin;
    if (!unchanged) {
      setUserState(u);
      setIsAdmin(nextAdmin);
    }
    // A cached session for another identity must not linger once the server answers.
    if (!u || (prevId !== null && prevId !== nextId)) clearPrivateData();
  }, [clearPrivateData]);

  const reloadItems = useCallback(async () => {
    if (!hasActiveSession()) {
      clearPrivateData();
      return;
    }
    const epoch = authEpoch.current;
    const version = knownEpoch.current;
    try {
      const reply = await api<GetTodosResponse>('/api/todos');
      if (epoch !== authEpoch.current || version !== knownEpoch.current) return;
      const store = sanitizeStore(reply.data);
      // A change still being saved is not in this reply yet; the save updates known when it finishes.
      if (saving.current > 0) return;
      knownEpoch.current += 1;
      known.current = store;
      knownUpdatedAt.current = reply.updatedAt;
      setItems(store);
      writeLocal(KEYS.items, JSON.stringify(store));
      hadData.current = true;
      dataVerified.current = true;
      setItemsState('ready');
      setItemsError('');
    } catch (e) {
      if (epoch !== authEpoch.current) return;
      const offline = (e as ApiError).status === 0;
      setItemsState(offline ? 'offline' : 'error');
      setItemsError((e as Error).message);
    }
  }, [clearPrivateData, hasActiveSession]);

  /**
   * Shows a change at once and saves it behind the screen. Changes are serialized one after another,
   * using optimistic locking (`baseUpdatedAt`) with automatic merge-retry on 409 conflicts and
   * syncing authoritative server `data` back to local state (F07, F08).
   */
  const changeItems = useCallback(
    (change: (s: ItemStore) => ItemStore): Promise<ChangeItemsResult> => {
      if (!hasActiveSession()) return Promise.resolve({ ok: false, error: '尚未登入。' });
      const epoch = authEpoch.current;
      const isCurrent = () => epoch === authEpoch.current;
      saving.current += 1;
      setItems((shown) => change(structuredClone(shown)));

      const save = async (): Promise<ChangeItemsResult> => {
        let failed = false;
        let conflict = false;
        try {
          if (!isCurrent()) return { ok: false, error: '登入狀態已變更。' };
          let base = known.current;
          let baseVersion = knownUpdatedAt.current;
          if (!dataVerified.current || !baseVersion) {
            const latest = await api<GetTodosResponse>('/api/todos');
            if (!isCurrent()) return { ok: false, error: '登入狀態已變更。' };
            base = sanitizeStore(latest.data);
            baseVersion = latest.updatedAt;
            knownEpoch.current += 1;
            known.current = base;
            knownUpdatedAt.current = baseVersion;
            hadData.current = true;
            dataVerified.current = true;
          }

          for (let attempt = 0; attempt <= MAX_CONFLICT_RETRIES; attempt += 1) {
            const next = change(structuredClone(base));
            try {
              const saved = await api<SaveTodosResponse>('/api/todos', {
                method: 'POST',
                body: {
                  todos: next,
                  ...(baseVersion ? { baseUpdatedAt: baseVersion } : {}),
                },
              });
              if (!isCurrent()) return { ok: false, error: '登入狀態已變更。' };
              const authoritative = saved.data ? sanitizeStore(saved.data) : next;
              knownEpoch.current += 1;
              known.current = authoritative;
              knownUpdatedAt.current = saved.updatedAt;
              dataVerified.current = true;
              writeLocal(KEYS.items, JSON.stringify(authoritative));
              setItemsState('ready');
              setItemsError('');
              return { ok: true };
            } catch (e) {
              const status = (e as ApiError).status;
              if (status === 409 && attempt < MAX_CONFLICT_RETRIES) {
                // Concurrent update detected: fetch latest server snapshot and re-apply `change`.
                const fresh = await api<GetTodosResponse>('/api/todos');
                if (!isCurrent()) return { ok: false, error: '登入狀態已變更。' };
                base = sanitizeStore(fresh.data);
                baseVersion = fresh.updatedAt;
                knownEpoch.current += 1;
                known.current = base;
                knownUpdatedAt.current = baseVersion;
                hadData.current = true;
                dataVerified.current = true;
                writeLocal(KEYS.items, JSON.stringify(base));
                continue;
              }
              throw e;
            }
          }
          return { ok: false, error: '同時有其他成員正在更新課表，請再試一次。' };
        } catch (e) {
          failed = true;
          conflict = (e as ApiError).status === 409;
          const message = (e as Error).message || '儲存失敗，請再試一次。';
          if (isCurrent()) setItemsError(message);
          return { ok: false, error: message };
        } finally {
          saving.current -= 1;
          if (saving.current === 0 && isCurrent()) {
            setItems(known.current);
            if (conflict) {
              // Refresh from server on version conflict without clobbering the error returned to the caller.
              const version = knownEpoch.current;
              void api<GetTodosResponse>('/api/todos')
                .then((reply) => {
                  if (epoch !== authEpoch.current || saving.current > 0 || version !== knownEpoch.current) return;
                  const store = sanitizeStore(reply.data);
                  knownEpoch.current += 1;
                  known.current = store;
                  knownUpdatedAt.current = reply.updatedAt;
                  setItems(store);
                  writeLocal(KEYS.items, JSON.stringify(store));
                  hadData.current = true;
                  dataVerified.current = true;
                })
                .catch(() => null);
            } else if (!failed) {
              setItems(known.current);
            }
          }
        }
      };
      const result = lastSave.current.then(save);
      lastSave.current = result;
      return result;
    },
    [hasActiveSession]
  );

  const needLogin = useCallback(
    (reason: string, slot?: Slot) => {
      if (user) return false;
      if (slot) writeLocal(KEYS.pendingSlot, JSON.stringify(slot));
      setSheet({ kind: 'login', reason });
      return true;
    },
    [user]
  );

  const login = useCallback(() => {
    startLogin().catch((e) => setSheet({ kind: 'login', reason: (e as Error).message }));
  }, []);

  useEffect(() => {
    if (!('serviceWorker' in navigator)) return;
    let idleId: number | null = null;
    let timerId: number | null = null;
    let cancelled = false;
    const register = () => {
      if (!cancelled) void navigator.serviceWorker.register('/sw.js').catch(() => undefined);
    };
    const schedule = () => {
      if (cancelled) return;
      if (typeof window.requestIdleCallback === 'function') {
        idleId = window.requestIdleCallback(register, { timeout: 3000 });
      } else {
        timerId = window.setTimeout(register, 0);
      }
    };
    if (document.readyState === 'complete') schedule();
    else window.addEventListener('load', schedule, { once: true });
    return () => {
      cancelled = true;
      window.removeEventListener('load', schedule);
      if (idleId !== null) window.cancelIdleCallback(idleId);
      if (timerId !== null) window.clearTimeout(timerId);
    };
  }, []);

  useEffect(() => {
    const onUnauthorized = () => {
      clearSession();
      // Do not bump sessionOp here: the session probe itself returns 401 for signed-out
      // visitors, and a LINE login that finishes right after must still be applied.
      userRef.current = null;
      isAdminRef.current = false;
      setUserState(null);
      setIsAdmin(false);
      clearPrivateData();
    };
    window.addEventListener('morrow:unauthorized', onUnauthorized);
    return () => window.removeEventListener('morrow:unauthorized', onUnauthorized);
  }, [clearPrivateData]);

  useEffect(() => {
    let cancelled = false;
    const currentPath = window.location.pathname;
    const wantsTodos = needsTodosForPath(currentPath);
    const adminShell = isAdminShellPath(currentPath);
    // Render the last known session and timetable at once on member pages; admin auth shells
    // wait for server confirmation so an expired admin never flashes into /admin (F37).
    const cached = adminShell ? null : cachedUser();
    if (cached) {
      setUser(cached, cachedAdmin());
      setSessionReady(true);
      if (wantsTodos) {
        const cachedItems = parseStore(readLocal(KEYS.items));
        if (Object.keys(cachedItems).length > 0) {
          known.current = cachedItems;
          setItems(cachedItems);
          hadData.current = true;
          dataVerified.current = false;
          setItemsState('ready');
        }
      }
    }
    if (wantsTodos) {
      preload('/api/todos');
    }
    void (async () => {
      try {
        const params = new URLSearchParams(window.location.search);
        const { returningFromLine, backInBrowser } = loginReturnKind(window.location.search, isInLine());
        const opAtStart = sessionOp.current;
        let session = await refreshSession();
        let loginReason = '';
        if (!session && (returningFromLine || backInBrowser || isInLine())) {
          try {
            session = backInBrowser ? await finishBrowserLogin(params.has('error')) : await exchangeLiffSession();
          } catch (e) {
            loginReason = (e as Error).message;
          }
        }
        if (cancelled) return;
        // An explicit login, logout or seat change happened while this check was in flight;
        // its result is newer than this snapshot, so keep it instead of overwriting it.
        if (sessionOp.current !== opAtStart) {
          // Still drop LINE's return parameters below.
        } else if (session) {
          // The sign-in finished; any pending-login marker has served its purpose.
          writeLocal(KEYS.loginStarted, null);
          setUser(session.user, session.isAdmin);
          // A successful sign-in replaces any stale sign-in prompt or error sheet.
          setSheet((current) => (current?.kind === 'login' ? null : current));
          const pending = readLocal(KEYS.pendingSlot);
          if (pending) {
            try {
              const slot = JSON.parse(pending) as Slot;
              writeLocal(KEYS.pendingSlot, null);
              setSheet((current) => current ?? { kind: 'slot', slot });
            } catch {
              // Ignore invalid pending slot state.
              writeLocal(KEYS.pendingSlot, null);
            }
          }
        } else {
          setUser(null, false);
          if (loginReason && (backInBrowser || !/^\/admin(?:\/|$)|^\/slides\/(?:admin|desk)(?:\/|$)|^\/music(?:\/|$)/.test(window.location.pathname))) {
            setSheet({ kind: 'login', auto: true, reason: loginReason });
          }
        }
        // Drop only LINE's return parameters, keeping any query the page itself needs (e.g. ?id=).
        if (params.has('code') || params.has('liff.state') || params.has('error')) {
          for (const key of ['code', 'state', 'liff.state', 'error', 'error_description', 'error_uri', 'friendship_status_changed']) {
            params.delete(key);
          }
          const rest = params.toString();
          window.history.replaceState(null, '', window.location.pathname + (rest ? `?${rest}` : ''));
        }
      } finally {
        if (!cancelled) {
          setSessionReady(true);
          setAuthChecked(true);
        }
      }
    })();

    const update = () => setOnline(navigator.onLine);
    update();
    window.addEventListener('online', update);
    window.addEventListener('offline', update);
    const onVisible = () => {
      if (document.visibilityState === 'visible' && needsTodosRef.current && hasActiveSession()) void reloadItems();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      cancelled = true;
      window.removeEventListener('online', update);
      window.removeEventListener('offline', update);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [reloadItems, setUser, hasActiveSession]);

  useEffect(() => {
    signedOut.current = authChecked && !user;
  }, [authChecked, user]);

  // Keep tabs aligned on login, logout, and account switches (F36).
  useEffect(() => {
    let inFlight = false;
    const syncCrossTab = async (fromStorage: boolean, key?: string | null) => {
      if (
        fromStorage &&
        key !== null &&
        key !== undefined &&
        key !== KEYS.loggedOut &&
        key !== KEYS.user &&
        key !== KEYS.admin
      ) {
        return;
      }

      const currentUser = userRef.current;
      const loggedOutNow = readLocal(KEYS.loggedOut) === '1';
      const storedUser = cachedUser();

      // Another tab signed out: clear private data immediately even while this tab is hidden.
      if (currentUser && (loggedOutNow || !storedUser)) {
        setUser(null, false);
        return;
      }

      // Another tab switched to a different account: drop old private data and re-verify session.
      if (currentUser && storedUser && storedUser.userId !== currentUser.userId) {
        if (inFlight) return;
        inFlight = true;
        clearPrivateData();
        try {
          const session = await refreshSession();
          if (session) {
            setUser(session.user, session.isAdmin);
            setSheet((current) => (current?.kind === 'login' ? null : current));
          } else {
            setUser(null, false);
          }
        } finally {
          inFlight = false;
        }
        return;
      }

      // LINE comes back in a new tab. The tab that was left behind signs in by itself.
      if (!signedOut.current || document.visibilityState !== 'visible' || !hasSessionHint()) return;
      if (inFlight) return;
      inFlight = true;
      signedOut.current = false;
      try {
        const session = await refreshSession();
        if (!session) {
          signedOut.current = true;
          return;
        }
        setUser(session.user, session.isAdmin);
        setSheet((current) => (current?.kind === 'login' ? null : current));
      } finally {
        inFlight = false;
      }
    };
    const onStorage = (event: StorageEvent) => void syncCrossTab(true, event.key);
    const onFocusCheck = () => void syncCrossTab(false);
    window.addEventListener('storage', onStorage);
    document.addEventListener('visibilitychange', onFocusCheck);
    window.addEventListener('pageshow', onFocusCheck);
    return () => {
      window.removeEventListener('storage', onStorage);
      document.removeEventListener('visibilitychange', onFocusCheck);
      window.removeEventListener('pageshow', onFocusCheck);
    };
  }, [setUser, clearPrivateData]);

  const userId = user?.userId ?? null;

  // Private class timetable data is refreshed on routes that use it once a session is known.
  useEffect(() => {
    if (!sessionReady) return;
    if (!userId) {
      clearPrivateData();
      return;
    }
    if (!needsTodos) return;
    if (!hadData.current) {
      const cached = parseStore(readLocal(KEYS.items));
      if (Object.keys(cached).length > 0) {
        known.current = cached;
        setItems(cached);
        hadData.current = true;
      }
    }
    void reloadItems();
  }, [sessionReady, userId, needsTodos, reloadItems, clearPrivateData]);

  useEffect(() => {
    // Re-fetch when connectivity comes back; clear stale offline state even on non-timetable routes.
    if (online && !wasOnline.current) {
      if (needsTodosRef.current && hasActiveSession()) {
        void reloadItems();
      } else {
        setItemsState((state) => (state === 'offline' ? 'ready' : state));
      }
    }
    wasOnline.current = online;
  }, [online, reloadItems, hasActiveSession]);

  // Ask visitors to sign in once the session check settles and no one is signed in.
  // Skip routes that handle their own sign-in, guest QR access, or public reading content.
  useEffect(() => {
    if (!authChecked || autoLoginPrompted.current) return;
    if (user) {
      autoLoginPrompted.current = true;
      return;
    }
    if (
      typeof window !== 'undefined' &&
      /^\/(?:$|timetable|admin|slides\/admin|slides\/desk|music|guide|terms|privacy|confirm-task|me)(?:\/|$)/.test(
        window.location.pathname
      )
    ) {
      autoLoginPrompted.current = true;
      return;
    }
    autoLoginPrompted.current = true;
    setSheet((current) =>
      current ?? {
        kind: 'login',
        auto: true,
        reason: '登入就能看課表和大家加的事項。',
      }
    );
  }, [authChecked, user]);

  const effectiveOnline = online && (!needsTodos || itemsState !== 'offline');

  const authValue = useMemo<AuthCtx>(
    () => ({
      user,
      isAdmin,
      sessionReady,
      authChecked,
      openSheet: setSheet,
      needLogin,
      login,
      setUser,
      setUndo,
      online: effectiveOnline,
    }),
    [user, isAdmin, sessionReady, authChecked, needLogin, login, setUser, effectiveOnline]
  );

  const itemsValue = useMemo<ItemsCtx>(
    () => ({
      items,
      itemsState,
      itemsError,
      reloadItems,
      changeItems,
    }),
    [items, itemsState, itemsError, reloadItems, changeItems]
  );

  const overlayValue = useMemo<OverlayCtx>(
    () => ({
      sheet,
      openSheet: setSheet,
      undo,
      setUndo,
    }),
    [sheet, undo]
  );

  return (
    <AuthContext.Provider value={authValue}>
      <ItemsContext.Provider value={itemsValue}>
        <OverlayContext.Provider value={overlayValue}>{children}</OverlayContext.Provider>
      </ItemsContext.Provider>
    </AuthContext.Provider>
  );
}

export function itemsAt(store: ItemStore, key: string): Item[] {
  return store[key] ?? [];
}
