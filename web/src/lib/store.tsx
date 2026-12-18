'use client';

import type { DutyEntry, GetTodosResponse, TodayDutiesResponse } from '@shared/contracts';
import type { Period, SchoolDay } from '@shared/school';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { api, ApiError, KEYS, readLocal, writeLocal } from './api';
import { cachedAdmin, cachedUser, exchangeLiffSession, isInLine, refreshSession, startLogin, type User } from './auth';
import { sanitizeStore, type Item, type ItemStore } from './items';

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
  const hadData = useRef(false);
  const autoLoginPrompted = useRef(false);
  const wasOnline = useRef(true);

  const setUser = useCallback((u: User | null, admin?: boolean) => {
    setUserState(u);
    setIsAdmin(admin ?? Boolean(u?.isAdmin));
  }, []);

  const reloadItems = useCallback(async () => {
    try {
      const reply = await api<GetTodosResponse>('/api/todos', { auth: false });
      const store = sanitizeStore(reply.data);
      setItems(store);
      writeLocal(KEYS.items, JSON.stringify(store));
      hadData.current = true;
      setItemsState('ready');
      setItemsError('');
    } catch (e) {
      const offline = (e as ApiError).status === 0;
      setItemsState(offline ? 'offline' : 'error');
      setItemsError((e as Error).message);
    }
  }, []);

  const changeItems = useCallback(
    async (change: (s: ItemStore) => ItemStore) => {
      try {
        const latest = sanitizeStore((await api<GetTodosResponse>('/api/todos', { auth: false })).data);
        const next = change(structuredClone(latest));
        setItems(next);
        await api('/api/todos', { method: 'POST', body: { todos: next } });
        writeLocal(KEYS.items, JSON.stringify(next));
        setItemsError('');
        void reloadItems();
        return true;
      } catch (e) {
        setItemsError((e as Error).message);
        await reloadItems();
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
    const cached = cachedItems();
    if (Object.keys(cached).length > 0) {
      setItems(cached);
      hadData.current = true;
    }
    const u = cachedUser();
    if (u) setUser(u, cachedAdmin());
    void reloadItems();
    void api<TodayDutiesResponse>('/api/duties/today', { auth: false })
      .then((r) => setDuties(r.data))
      .catch(() => setDuties([]));

    void (async () => {
      try {
        const params = new URLSearchParams(window.location.search);
        const returningFromLine = params.has('code') || params.has('liff.state');
        let session = await refreshSession();
        if (!session && (returningFromLine || isInLine())) {
          session = await exchangeLiffSession().catch(() => null);
        }
        if (session) {
          setUser(session.user, session.isAdmin);
          const pending = readLocal(KEYS.pendingSlot);
          if (pending) {
            writeLocal(KEYS.pendingSlot, null);
            try {
              setSheet({ kind: 'slot', slot: JSON.parse(pending) as Slot });
            } catch {
              // Ignore invalid pending slot state.
            }
          }
        } else if (!cachedUser()) {
          setUser(null, false);
        }
        if (returningFromLine) window.history.replaceState(null, '', window.location.pathname);
      } finally {
        setSessionReady(true);
      }
    })();

    const update = () => setOnline(navigator.onLine);
    update();
    window.addEventListener('online', update);
    window.addEventListener('offline', update);
    const onVisible = () => {
      if (document.visibilityState === 'visible') void reloadItems();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.removeEventListener('online', update);
      window.removeEventListener('offline', update);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [reloadItems, setUser]);

  useEffect(() => {
    // The mount effect above already loads items once; only refetch when connectivity comes back.
    if (online && !wasOnline.current) void reloadItems();
    wasOnline.current = online;
  }, [online, reloadItems]);

  // Ask visitors to sign in once the session check settles and no one is signed in.
  // Skip /admin, which already has its own admin-key login card.
  useEffect(() => {
    if (!sessionReady || autoLoginPrompted.current) return;
    autoLoginPrompted.current = true;
    if (user) return;
    if (typeof window !== 'undefined' && /^\/admin(?:\/|$)/.test(window.location.pathname)) return;
    setSheet((current) =>
      current ?? {
        kind: 'login',
        auto: true,
        reason: '登入後就能新增事項、勾選完成、使用 Mo 助理，也會替班級累積貢獻點數。',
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
