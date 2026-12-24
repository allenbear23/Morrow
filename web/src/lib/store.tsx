'use client';

import type { DutyEntry, GetTodosResponse, TodayDutiesResponse } from '@shared/contracts';
import type { Period, SchoolDay } from '@shared/school';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { api, ApiError, hasSessionHint, KEYS, readLocal, writeLocal } from './api';
import { clearSession, consumeLoginReturnPath, exchangeLiffSession, isInLine, refreshSession, startLogin, type User } from './auth';
import { sanitizeStore, type Item, type ItemStore } from './items';
import { isIntroBlocking, REDESIGN_INTRO_EVENT } from './redesignIntro';

export type Slot = { week: number; day: SchoolDay; period: Period };
export type SheetState =
  | { kind: 'slot'; slot: Slot; mode?: 'manual' | 'mo' }
  | { kind: 'pick'; week: number; mode?: 'manual' | 'mo' }
  | { kind: 'login'; reason: string; auto?: boolean }
  | null;
export type LoadState = 'loading' | 'ready' | 'offline' | 'error';
export type Duty = DutyEntry;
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
  duties: Duty[] | null;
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
  const [duties, setDuties] = useState<Duty[] | null>(null);
  const [sheet, setSheet] = useState<SheetState>(null);
  const [undo, setUndo] = useState<Undo>(null);
  const [online, setOnline] = useState(true);
  // Bumped when the one-time redesign intro finishes so deferred prompts re-run.
  const [introGate, setIntroGate] = useState(0);
  const hadData = useRef(false);
  const autoLoginPrompted = useRef(false);
  const wasOnline = useRef(true);
  const authEpoch = useRef(0);

  const clearPrivateData = useCallback(() => {
    authEpoch.current += 1;
    setItems({});
    setDuties(null);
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

  const changeItems = useCallback(
    async (change: (s: ItemStore) => ItemStore) => {
      if (!hasSessionHint()) return false;
      const epoch = authEpoch.current;
      try {
        const latest = sanitizeStore((await api<GetTodosResponse>('/api/todos')).data);
        if (epoch !== authEpoch.current) return false;
        const next = change(structuredClone(latest));
        setItems(next);
        await api('/api/todos', { method: 'POST', body: { todos: next } });
        if (epoch !== authEpoch.current) return false;
        writeLocal(KEYS.items, JSON.stringify(next));
        setItemsError('');
        void reloadItems();
        return true;
      } catch (e) {
        if (epoch === authEpoch.current) {
          setItemsError((e as Error).message);
          await reloadItems();
        }
        return false;
      }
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
    void startLogin();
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
    // Deferred prompts register here and are removed on effect cleanup; each
    // listener is also `{ once: true }` and fires when the intro emits finished.
    let introListenerCleanups: Array<() => void> = [];
    const runAfterIntro = (callback: () => void) => {
      const onFinished = () => {
        if (!cancelled) callback();
      };
      window.addEventListener(REDESIGN_INTRO_EVENT, onFinished, { once: true });
      introListenerCleanups.push(() => window.removeEventListener(REDESIGN_INTRO_EVENT, onFinished));
    };
    void (async () => {
      try {
        const params = new URLSearchParams(window.location.search);
        const returningFromLine = params.has('code') || params.has('liff.state') || params.has('error');
        let session = await refreshSession();
        let loginReason = '';
        if (!session && (returningFromLine || isInLine())) {
          try {
            session = await exchangeLiffSession();
          } catch (e) {
            loginReason = (e as Error).message;
          }
        }
        if (cancelled) return;
        if (session) {
          setUser(session.user, session.isAdmin);
          // A successful sign-in replaces any stale sign-in prompt or error sheet.
          setSheet((current) => (current?.kind === 'login' ? null : current));
          const returnPath = consumeLoginReturnPath();
          const liffState = params.get('liff.state');
          const safeReturn =
            (liffState && liffState.startsWith('/') && !liffState.startsWith('//') ? liffState : null) ??
            returnPath;
          if (returningFromLine && safeReturn && safeReturn !== `${window.location.pathname}${window.location.hash}` && window.location.pathname === '/') {
            window.location.replace(safeReturn);
            return;
          }
          const pending = readLocal(KEYS.pendingSlot);
          if (pending) {
            try {
              const slot = JSON.parse(pending) as Slot;
              const openPendingSlot = () => {
                writeLocal(KEYS.pendingSlot, null);
                // Never replace a sheet the user opened while the exit played.
                setSheet((current) => current ?? { kind: 'slot', slot });
              };
              if (typeof document !== 'undefined' && isIntroBlocking(document.documentElement.dataset.intro)) {
                // The intro overlay sits above native top-layer dialogs; open
                // the pending slot sheet only after the intro finishes.
                runAfterIntro(openPendingSlot);
              } else {
                openPendingSlot();
              }
            } catch {
              // Ignore invalid pending slot state.
              writeLocal(KEYS.pendingSlot, null);
            }
          }
        } else {
          setUser(null, false);
          if (loginReason && !/^\/(?:admin|slides\/admin|slides\/desk)(?:\/|$)/.test(window.location.pathname)) {
            if (typeof document !== 'undefined' && isIntroBlocking(document.documentElement.dataset.intro)) {
              // The intro overlay sits above native top-layer dialogs; wait for
              // it to finish before surfacing the failed LINE sign-in reason.
              runAfterIntro(() =>
                setSheet((current) => current ?? { kind: 'login', auto: true, reason: loginReason })
              );
            } else {
              setSheet({ kind: 'login', auto: true, reason: loginReason });
            }
          }
        }
        if (returningFromLine && (session || loginReason || !params.has('liff.state'))) {
          window.history.replaceState(null, '', window.location.pathname);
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
      if (document.visibilityState === 'visible' && hasSessionHint()) void reloadItems();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      cancelled = true;
      for (const remove of introListenerCleanups) remove();
      introListenerCleanups = [];
      window.removeEventListener('online', update);
      window.removeEventListener('offline', update);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [reloadItems, setUser]);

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
        setItems(cached);
        hadData.current = true;
      }
    }
    void reloadItems();

    let cancelled = false;
    const epoch = authEpoch.current;
    api<TodayDutiesResponse>('/api/duties/today')
      .then((r) => {
        if (!cancelled && epoch === authEpoch.current) setDuties(r.data);
      })
      .catch((e) => {
        if (cancelled || epoch !== authEpoch.current) return;
        if ((e as ApiError).status !== 401) setDuties([]);
      });
    return () => {
      cancelled = true;
    };
  }, [sessionReady, user, reloadItems, clearPrivateData]);

  useEffect(() => {
    // Re-fetch when connectivity comes back for an active session.
    if (online && !wasOnline.current && hasSessionHint()) void reloadItems();
    wasOnline.current = online;
  }, [online, reloadItems]);

  // Ask visitors to sign in once the session check settles and no one is signed in.
  // Skip /admin, which already has its own admin-key login card. While the
  // one-time redesign intro owns the screen, wait for it to finish so a native
  // top-layer dialog never opens on top of it.
  useEffect(() => {
    if (!sessionReady || autoLoginPrompted.current) return;
    if (user) {
      autoLoginPrompted.current = true;
      return;
    }
    if (typeof window !== 'undefined' && /^\/(?:admin|slides\/admin|slides\/desk|music\/play|music\/admin)(?:\/|$)/.test(window.location.pathname)) {
      autoLoginPrompted.current = true;
      return;
    }
    if (typeof document !== 'undefined' && isIntroBlocking(document.documentElement.dataset.intro)) {
      const onIntroFinished = () => setIntroGate((count) => count + 1);
      window.addEventListener(REDESIGN_INTRO_EVENT, onIntroFinished);
      return () => window.removeEventListener(REDESIGN_INTRO_EVENT, onIntroFinished);
    }
    autoLoginPrompted.current = true;
    setSheet((current) =>
      current ?? {
        kind: 'login',
        auto: true,
        reason: '登入後才能查看班級課表、事項與值日提醒，也能新增事項、使用 Mo 助理，並替班級累積貢獻點數。',
      }
    );
  }, [sessionReady, user, introGate]);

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
      duties,
      sheet,
      openSheet: setSheet,
      needLogin,
      login,
      setUser,
      undo,
      setUndo,
      online: online && itemsState !== 'offline',
    }),
    [user, isAdmin, sessionReady, items, itemsState, itemsError, reloadItems, changeItems, duties, sheet, needLogin, login, setUser, undo, online]
  );

  return <AppContext.Provider value={value}>{children}</AppContext.Provider>;
}

export function itemsAt(store: ItemStore, key: string): Item[] {
  return store[key] ?? [];
}
