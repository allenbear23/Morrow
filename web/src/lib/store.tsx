'use client';

import type { GetTodosResponse } from '@shared/contracts';
import type { Period, SchoolDay } from '@shared/school';
import { usePathname } from 'next/navigation';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { api, ApiError, hasSessionHint, KEYS, readLocal, writeLocal, preload } from './api';
import {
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
  | { kind: 'slot'; slot: Slot; mode?: 'manual' | 'mo' }
  | { kind: 'login'; reason: string; auto?: boolean }
  | null;
export type LoadState = 'loading' | 'ready' | 'offline' | 'error';
export type Undo = { label: string; restore: () => Promise<void> } | null;
export type ChangeItemsResult = { ok: boolean; error?: string };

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

type AuthCtx = {
  user: User | null;
  isAdmin: boolean;
  sessionReady: boolean;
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
  const [items, setItems] = useState<ItemStore>({});
  const [itemsState, setItemsState] = useState<LoadState>('loading');
  const [itemsError, setItemsError] = useState('');
  const [sheet, setSheet] = useState<SheetState>(null);
  const [undo, setUndo] = useState<Undo>(null);
  const [online, setOnline] = useState(true);
  const userRef = useRef<User | null>(null);
  const hadData = useRef(false);
  const autoLoginPrompted = useRef(false);
  const wasOnline = useRef(true);
  const authEpoch = useRef(0);
  /** The newest list the server is known to hold; the screen can be ahead of it while a change is being saved. */
  const known = useRef<ItemStore>({});
  const saving = useRef(0);
  const lastSave = useRef<Promise<unknown>>(Promise.resolve());
  const signedOut = useRef(false);

  const hasActiveSession = useCallback(() => Boolean(userRef.current) || hasSessionHint(), []);

  const clearPrivateData = useCallback(() => {
    authEpoch.current += 1;
    known.current = {};
    setItems({});
    setItemsState('ready');
    setItemsError('');
    hadData.current = false;
    writeLocal(KEYS.items, null);
  }, []);

  const setUser = useCallback((u: User | null, admin?: boolean) => {
    const prevId = userRef.current?.userId ?? null;
    const nextId = u?.userId ?? null;
    userRef.current = u;
    if (prevId !== nextId) {
      authEpoch.current += 1;
    }
    setUserState(u);
    setIsAdmin(admin ?? Boolean(u?.isAdmin));
    if (!u) clearPrivateData();
  }, [clearPrivateData]);

  const reloadItems = useCallback(async () => {
    if (!hasActiveSession()) {
      clearPrivateData();
      return;
    }
    const epoch = authEpoch.current;
    try {
      const reply = await api<GetTodosResponse>('/api/todos');
      if (epoch !== authEpoch.current) return;
      const store = sanitizeStore(reply.data);
      // A change still being saved is not in this reply yet; the save updates known when it finishes.
      if (saving.current > 0) return;
      known.current = store;
      setItems(store);
      writeLocal(KEYS.items, JSON.stringify(store));
      hadData.current = true;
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
   * avoiding redundant pre/post GET round-trips while keeping local state in sync with the server.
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
          if (!hadData.current) {
            base = sanitizeStore((await api<GetTodosResponse>('/api/todos')).data);
            if (!isCurrent()) return { ok: false, error: '登入狀態已變更。' };
            known.current = base;
            hadData.current = true;
          }
          const next = change(structuredClone(base));
          await api('/api/todos', { method: 'POST', body: { todos: next } });
          if (!isCurrent()) return { ok: false, error: '登入狀態已變更。' };
          known.current = next;
          writeLocal(KEYS.items, JSON.stringify(next));
          setItemsState('ready');
          setItemsError('');
          return { ok: true };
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
              void api<GetTodosResponse>('/api/todos')
                .then((reply) => {
                  if (epoch !== authEpoch.current || saving.current > 0) return;
                  const store = sanitizeStore(reply.data);
                  known.current = store;
                  setItems(store);
                  writeLocal(KEYS.items, JSON.stringify(store));
                  hadData.current = true;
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
    if ('serviceWorker' in navigator) void navigator.serviceWorker.register('/sw.js').catch(() => undefined);
  }, []);

  useEffect(() => {
    const onUnauthorized = () => {
      clearSession();
      userRef.current = null;
      setUserState(null);
      setIsAdmin(false);
      clearPrivateData();
    };
    window.addEventListener('morrow:unauthorized', onUnauthorized);
    return () => window.removeEventListener('morrow:unauthorized', onUnauthorized);
  }, [clearPrivateData]);

  useEffect(() => {
    let cancelled = false;
    if (needsTodosForPath(window.location.pathname)) {
      preload('/api/todos');
    }
    void (async () => {
      try {
        const params = new URLSearchParams(window.location.search);
        const { returningFromLine, backInBrowser } = loginReturnKind(window.location.search, isInLine());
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
        if (session) {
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
        if (!cancelled) setSessionReady(true);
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
    signedOut.current = sessionReady && !user;
  }, [sessionReady, user]);

  // LINE comes back in a new tab. The tab that was left behind signs in by itself.
  useEffect(() => {
    const follow = async () => {
      if (!signedOut.current || document.visibilityState !== 'visible' || !hasSessionHint()) return;
      signedOut.current = false;
      const session = await refreshSession();
      if (!session) {
        signedOut.current = true;
        return;
      }
      setUser(session.user, session.isAdmin);
      setSheet((current) => (current?.kind === 'login' ? null : current));
    };
    const run = () => void follow();
    window.addEventListener('storage', run);
    document.addEventListener('visibilitychange', run);
    window.addEventListener('pageshow', run);
    return () => {
      window.removeEventListener('storage', run);
      document.removeEventListener('visibilitychange', run);
      window.removeEventListener('pageshow', run);
    };
  }, [setUser]);

  const userId = user?.userId ?? null;

  // Private class timetable data is loaded only on routes that use it after session confirmation.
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
    if (!sessionReady || autoLoginPrompted.current) return;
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
  }, [sessionReady, user]);

  const effectiveOnline = online && (!needsTodos || itemsState !== 'offline');

  const authValue = useMemo<AuthCtx>(
    () => ({
      user,
      isAdmin,
      sessionReady,
      openSheet: setSheet,
      needLogin,
      login,
      setUser,
      setUndo,
      online: effectiveOnline,
    }),
    [user, isAdmin, sessionReady, needLogin, login, setUser, effectiveOnline]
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
