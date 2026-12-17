'use client';

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { api, ApiError, KEYS, readLocal, writeLocal } from './api';
import { cachedAdmin, cachedUser, exchangeLiffSession, isInLine, refreshSession, startLogin, type User } from './auth';
import { sanitizeStore, type Item, type ItemStore } from './items';
import type { Day } from './school';

export type Slot = { week: number; day: Day; period: number };
export type SheetState = { kind: 'slot'; slot: Slot; mode?: 'manual' | 'mo' } | { kind: 'pick'; week: number; mode?: 'manual' | 'mo' } | { kind: 'login'; reason: string } | null;
export type LoadState = 'loading' | 'ready' | 'offline' | 'error';
export type Duty = { id: number; title: string; assignedList?: { seat: number; name?: string }[]; pickedSeats?: number[] };
export type Undo = { label: string; restore: () => Promise<void> } | null;

type Ctx = {
  user: User | null;
  isAdmin: boolean;
  items: ItemStore;
  itemsState: LoadState;
  itemsError: string;
  reloadItems: () => Promise<void>;
  /** Applies a change to the newest copy of the items and saves it; resolves false on failure. */
  changeItems: (change: (store: ItemStore) => ItemStore) => Promise<boolean>;
  duties: Duty[] | null;
  sheet: SheetState;
  openSheet: (s: SheetState) => void;
  /** Runs `then` when signed in; otherwise asks to sign in and remembers the slot to come back to. */
  needLogin: (reason: string, slot?: Slot) => boolean;
  login: () => void;
  setUser: (u: User | null, admin?: boolean) => void;
  undo: Undo;
  setUndo: (u: Undo) => void;
  online: boolean;
};

const AppContext = createContext<Ctx | null>(null);

export function useApp() {
  const ctx = useContext(AppContext);
  if (!ctx) throw new Error('useApp outside AppProvider');
  return ctx;
}

function cachedItems(): ItemStore {
  try { return sanitizeStore(JSON.parse(readLocal(KEYS.items) ?? '{}')); } catch { return {}; }
}

export function AppProvider({ children }: { children: ReactNode }) {
  const [user, setUserState] = useState<User | null>(null);
  const [isAdmin, setIsAdmin] = useState(false);
  const [items, setItems] = useState<ItemStore>({});
  const [itemsState, setItemsState] = useState<LoadState>('loading');
  const [itemsError, setItemsError] = useState('');
  const [duties, setDuties] = useState<Duty[] | null>(null);
  const [sheet, setSheet] = useState<SheetState>(null);
  const [undo, setUndo] = useState<Undo>(null);
  const [online, setOnline] = useState(true);
  const hadData = useRef(false);

  const setUser = useCallback((u: User | null, admin = false) => { setUserState(u); setIsAdmin(admin); }, []);

  const reloadItems = useCallback(async () => {
    try {
      const reply = await api<{ data: unknown }>('/api/todos', { auth: false });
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

  const changeItems = useCallback(async (change: (s: ItemStore) => ItemStore) => {
    try {
      const latest = sanitizeStore((await api<{ data: unknown }>('/api/todos', { auth: false })).data);
      const next = change(structuredClone(latest));
      setItems(next);
      await api('/api/todos', { method: 'POST', body: next });
      writeLocal(KEYS.items, JSON.stringify(next));
      setItemsError('');
      // The server signs new items with their author; read them back so later edits match.
      void reloadItems();
      return true;
    } catch (e) {
      setItemsError((e as Error).message);
      await reloadItems();
      return false;
    }
  }, [reloadItems]);

  const needLogin = useCallback((reason: string, slot?: Slot) => {
    if (user) return false;
    if (slot) writeLocal(KEYS.pendingSlot, JSON.stringify(slot));
    setSheet({ kind: 'login', reason });
    return true;
  }, [user]);

  const login = useCallback(() => { void startLogin(); }, []);

  // The service worker keeps the last copy of each page for when the phone is offline.
  useEffect(() => {
    if ('serviceWorker' in navigator) void navigator.serviceWorker.register('/sw.js').catch(() => undefined);
  }, []);

  // Start: cached data first so the screen fills at once, then the server's copy.
  useEffect(() => {
    const cached = cachedItems();
    if (Object.keys(cached).length > 0) { setItems(cached); hadData.current = true; }
    const u = cachedUser();
    if (u) setUser(u, cachedAdmin());
    void reloadItems();
    void api<{ data: Duty[] }>('/api/duties/today', { auth: false }).then((r) => setDuties(r.data)).catch(() => setDuties([]));

    void (async () => {
      const params = new URLSearchParams(window.location.search);
      const returningFromLine = params.has('code') || params.has('liff.state');
      let session = await refreshSession();
      if (!session && (returningFromLine || isInLine())) session = await exchangeLiffSession().catch(() => null);
      if (session) {
        setUser(session.user, session.isAdmin);
        const pending = readLocal(KEYS.pendingSlot);
        if (pending) {
          writeLocal(KEYS.pendingSlot, null);
          try { setSheet({ kind: 'slot', slot: JSON.parse(pending) as Slot }); } catch { /* ignore a broken note */ }
        }
      } else if (!cachedUser()) {
        setUser(null);
      }
      if (returningFromLine) window.history.replaceState(null, '', window.location.pathname);
    })();

    const update = () => setOnline(navigator.onLine);
    update();
    window.addEventListener('online', update);
    window.addEventListener('offline', update);
    const onVisible = () => { if (document.visibilityState === 'visible') void reloadItems(); };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.removeEventListener('online', update);
      window.removeEventListener('offline', update);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [reloadItems, setUser]);

  useEffect(() => { if (online) void reloadItems(); }, [online, reloadItems]);

  const value = useMemo<Ctx>(() => ({
    user, isAdmin, items, itemsState, itemsError, reloadItems, changeItems, duties,
    sheet, openSheet: setSheet, needLogin, login, setUser, undo, setUndo,
    online: online && itemsState !== 'offline',
  }), [user, isAdmin, items, itemsState, itemsError, reloadItems, changeItems, duties, sheet, needLogin, login, setUser, undo, online]);

  return <AppContext.Provider value={value}>{children}</AppContext.Provider>;
}

export function itemsAt(store: ItemStore, key: string): Item[] {
  return store[key] ?? [];
}
