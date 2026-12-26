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

type Ctx = {
  user: User | null;
  isAdmin: boolean;
  sessionReady: boolean;
  items: ItemStore;
  itemsState: LoadState;
  itemsError: string;
  reloadItems: () => Promise<void>;
  /** Applies a change to the newest copy of the items and saves it; resolves { ok, error }. */
  changeItems: (change: (store: ItemStore) => ItemStore) => Promise<ChangeItemsResult>;
  openSheet: (s: SheetState) => void;
  /** Opens sign-in sheet and stores slot if not signed in; returns true when blocked. */
  needLogin: (reason: string, slot?: Slot) => boolean;
  login: () => void;
  setUser: (u: User | null, admin?: boolean) => void;
  setUndo: (u: Undo) => void;
  online: boolean;
};

type OverlayCtx = {
  sheet: SheetState;
  openSheet: (s: SheetState) => void;
  undo: Undo;
  setUndo: (u: Undo) => void;
};

const AppContext = createContext<Ctx | null>(null);
const OverlayContext = createContext<OverlayCtx | null>(null);

export function useApp(): Ctx {
  const ctx = useContext(AppContext);
  if (!ctx) throw new Error('useApp outside AppProvider');
  return ctx;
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
  const hadData = useRef(false);
  const autoLoginPrompted = useRef(false);
  const wasOnline = useRef(true);
  const authEpoch = useRef(0);
  /** The newest list the server is known to hold; the screen can be ahead of it while a change is being saved. */
  const known = useRef<ItemStore>({});
  const saving = useRef(0);
  const lastSave = useRef<Promise<unknown>>(Promise.resolve());
  const signedOut = useRef(false);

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
    authEpoch.current += 1;
    setUserState(u);
    setIsAdmin(admin ?? Boolean(u?.isAdmin));
    if (!u) clearPrivateData();
  }, [clearPrivateData]);

  const reloadItems = useCallback(async () => {
    if (!hasSessionHint()) {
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
  }, [clearPrivateData]);

  /**
   * Shows a change at once and saves it behind the screen. Changes are serialized one after another,
   * avoiding redundant pre/post GET round-trips while keeping local state in sync with the server.
   */
  const changeItems = useCallback(
    (change: (s: ItemStore) => ItemStore): Promise<ChangeItemsResult> => {
      if (!hasSessionHint()) return Promise.resolve({ ok: false, error: '尚未登入。' });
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
    []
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
      if (document.visibilityState === 'visible' && needsTodosRef.current && hasSessionHint()) void reloadItems();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      cancelled = true;
      window.removeEventListener('online', update);
      window.removeEventListener('offline', update);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [reloadItems, setUser]);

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

  // Private class timetable data is loaded only on routes that use it after session confirmation.
  useEffect(() => {
    if (!sessionReady) return;
    if (!user) {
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
  }, [sessionReady, user, needsTodos, reloadItems, clearPrivateData]);

  useEffect(() => {
    // Re-fetch when connectivity comes back for an active session on a timetable route.
    if (online && !wasOnline.current && needsTodosRef.current && hasSessionHint()) void reloadItems();
    wasOnline.current = online;
  }, [online, reloadItems]);

  // Ask visitors to sign in once the session check settles and no one is signed in.
  // Skip the timetable, whose own page asks, and /admin, which has its own admin-key login card.
  useEffect(() => {
    if (!sessionReady || autoLoginPrompted.current) return;
    if (user) {
      autoLoginPrompted.current = true;
      return;
    }
    if (typeof window !== 'undefined' && /^\/(?:$|timetable|admin|slides\/admin|slides\/desk|music\/play|music\/admin)(?:\/|$)/.test(window.location.pathname)) {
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

  const value = useMemo<Ctx>(
    () => ({
      user,
      isAdmin,
      sessionReady,
      items,
      itemsState,
      itemsError,
      reloadItems,
      changeItems,
      openSheet: setSheet,
      needLogin,
      login,
      setUser,
      setUndo,
      online: online && itemsState !== 'offline',
    }),
    [user, isAdmin, sessionReady, items, itemsState, itemsError, reloadItems, changeItems, needLogin, login, setUser, online]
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
    <AppContext.Provider value={value}>
      <OverlayContext.Provider value={overlayValue}>{children}</OverlayContext.Provider>
    </AppContext.Provider>
  );
}

export function itemsAt(store: ItemStore, key: string): Item[] {
  return store[key] ?? [];
}
