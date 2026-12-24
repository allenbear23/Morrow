'use client';

import type { GetTodosResponse } from '@shared/contracts';
import type { Period, SchoolDay } from '@shared/school';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { api, ApiError, hasSessionHint, KEYS, readLocal, writeLocal, preload } from './api';
import { clearSession, exchangeLiffSession, finishBrowserLogin, isInLine, refreshSession, startLogin, type User } from './auth';
import { sanitizeStore, type Item, type ItemStore } from './items';

export type Slot = { week: number; day: SchoolDay; period: Period };
export type SheetState =
  | { kind: 'slot'; slot: Slot; mode?: 'manual' | 'mo' }
  | { kind: 'login'; reason: string; auto?: boolean }
  | null;
export type LoadState = 'loading' | 'ready' | 'offline' | 'error';
export type Undo = { label: string; restore: () => Promise<void> } | null;

type Ctx = {
  user: User | null;
  isAdmin: boolean;
  sessionReady: boolean;
  items: ItemStore;
  itemsState: LoadState;
  itemsError: string;
  reloadItems: () => Promise<void>;
  /** Applies a change to the newest copy of the items and saves it; resolves false on failure. */
  changeItems: (change: (store: ItemStore) => ItemStore) => Promise<boolean>;
  sheet: SheetState;
  openSheet: (s: SheetState) => void;
  /** Opens sign-in sheet and stores slot if not signed in; returns true when blocked. */
  needLogin: (reason: string, slot?: Slot) => boolean;
  login: () => void;
  setUser: (u: User | null, admin?: boolean) => void;
  undo: Undo;
  setUndo: (u: Undo) => void;
  online: boolean;
};

const AppContext = createContext<Ctx | null>(null);

export function useApp(): Ctx {
  const ctx = useContext(AppContext);
  if (!ctx) throw new Error('useApp outside AppProvider');
  return ctx;
}

function cachedItems(): ItemStore {
  try {
    return sanitizeStore(JSON.parse(readLocal(KEYS.items) ?? '{}'));
  } catch {
    return {};
  }
}

export function AppProvider({ children }: { children: ReactNode }) {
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
      // A change still being saved is not in this reply yet; the save reads the list again when it is done.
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
   * Shows a change at once and saves it behind the screen. What is saved starts from the newest list on the server,
   * never from this screen, so nobody else's change is lost. Changes are saved one after another.
   */
  const changeItems = useCallback(
    (change: (s: ItemStore) => ItemStore) => {
      if (!hasSessionHint()) return Promise.resolve(false);
      const epoch = authEpoch.current;
      const isCurrent = () => epoch === authEpoch.current;
      saving.current += 1;
      setItems((shown) => change(structuredClone(shown)));

      const save = async () => {
        try {
          if (!isCurrent()) return false;
          const latest = sanitizeStore((await api<GetTodosResponse>('/api/todos')).data);
          if (!isCurrent()) return false;
          const next = change(latest);
          await api('/api/todos', { method: 'POST', body: { todos: next } });
          if (!isCurrent()) return false;
          known.current = next;
          writeLocal(KEYS.items, JSON.stringify(next));
          setItemsError('');
          return true;
        } catch (e) {
          if (isCurrent()) setItemsError((e as Error).message);
          return false;
        } finally {
          saving.current -= 1;
          if (saving.current === 0 && isCurrent()) {
            // Back to what the server is known to hold, which also takes away a change that was not saved.
            setItems(known.current);
            void reloadItems();
          }
        }
      };
      const result = lastSave.current.then(save);
      lastSave.current = result;
      return result;
    },
    [reloadItems]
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
    preload('/api/todos');
    void (async () => {
      try {
        const params = new URLSearchParams(window.location.search);
        const returningFromLine = params.has('code') || params.has('liff.state');
        const backInBrowser = !isInLine() && (params.has('code') || params.has('error'));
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
        if (returningFromLine || backInBrowser) window.history.replaceState(null, '', window.location.pathname);
      } finally {
        if (!cancelled) setSessionReady(true);
      }
    })();

    const update = () => setOnline(navigator.onLine);
    update();
    window.addEventListener('online', update);
    window.addEventListener('offline', update);
    const onVisible = () => {
      if (document.visibilityState === 'visible' && hasSessionHint()) void reloadItems();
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

  // Private class data is loaded only after the server has confirmed the session.
  useEffect(() => {
    if (!sessionReady) return;
    if (!user) {
      clearPrivateData();
      return;
    }
    if (!hadData.current) {
      const cached = cachedItems();
      if (Object.keys(cached).length > 0) {
        known.current = cached;
        setItems(cached);
        hadData.current = true;
      }
    }
    void reloadItems();
  }, [sessionReady, user, reloadItems, clearPrivateData]);

  useEffect(() => {
    // Re-fetch when connectivity comes back for an active session.
    if (online && !wasOnline.current && hasSessionHint()) void reloadItems();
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
      sheet,
      openSheet: setSheet,
      needLogin,
      login,
      setUser,
      undo,
      setUndo,
      online: online && itemsState !== 'offline',
    }),
    [user, isAdmin, sessionReady, items, itemsState, itemsError, reloadItems, changeItems, sheet, needLogin, login, setUser, undo, online]
  );

  return <AppContext.Provider value={value}>{children}</AppContext.Provider>;
}

export function itemsAt(store: ItemStore, key: string): Item[] {
  return store[key] ?? [];
}
