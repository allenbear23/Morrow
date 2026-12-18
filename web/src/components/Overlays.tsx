'use client';

import { useEffect, useRef, useState } from 'react';
import { nextSchoolDay, schoolDayOf, weekOf } from '../lib/dates';
import { OTHER_PERIOD, type Day } from '../lib/school';
import { useApp } from '../lib/store';
import { Icon } from './Icon';
import { Sheet, useSheetClose } from './Sheet';
import { SlotSheet } from './SlotSheet';

/** A button that closes the sheet with the same exit animation as the close icon. */
function SheetDismissButton({ children }: { children: string }) {
  const close = useSheetClose();
  return (
    <button type="button" className="button" onClick={close}>
      {children}
    </button>
  );
}

/** The one sheet that can be open at a time, chosen by the app state. */
export function Sheets() {
  const app = useApp();
  const sheet = app.sheet;
  if (!sheet) return null;

  if (sheet.kind === 'login') {
    return (
      <Sheet title={sheet.auto ? '用 LINE 登入 Morrow' : '先登入 LINE'} onClose={() => app.openSheet(null)}>
        <p className="sheet-sub">{sheet.reason}</p>
        <p className="hint">{'班級課表、事項與值日資料只開放給班級 LINE 群組成員；非群組成員無法登入或查看資料。'}</p>
        <div className="button-row">
          <SheetDismissButton>{'稍後再說'}</SheetDismissButton>
          <button type="button" className="button primary" onClick={app.login}>
            {'用 LINE 登入'}
          </button>
        </div>
      </Sheet>
    );
  }

  if (sheet.kind === 'pick') {
    const next = nextSchoolDay(new Date());
    const day: Day = weekOf(next) === sheet.week ? (schoolDayOf(next) ?? 1) : 1;
    const week = sheet.week;
    return <SlotSheet key="pick" slot={{ week, day, period: OTHER_PERIOD }} picking mode={sheet.mode} />;
  }

  const { week, day, period } = sheet.slot;
  return <SlotSheet key={`${week}-${day}-${period}`} slot={sheet.slot} picking={false} mode={sheet.mode} />;
}

/** How long the undo bar stays before it starts leaving. */
const UNDO_DISMISS_MS = 6000;
/** Length of the CSS exit; the bar unmounts once it has played. */
const UNDO_EXIT_MS = 200;

/** "Deleted, undo" bar; auto-dismisses after a pause unless the user is on it. */
export function UndoBar() {
  const { undo, setUndo } = useApp();
  const [busy, setBusy] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const barRef = useRef<HTMLDivElement>(null);
  const dismissTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const exitTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const remaining = useRef(UNDO_DISMISS_MS);
  const deadline = useRef(0);
  const hovered = useRef(false);
  const focusWithin = useRef(false);
  const busyRef = useRef(false);
  const leavingRef = useRef(false);
  const shown = undo !== null;

  // A manual popover puts the undo bar in the top layer, above an open slot
  // sheet (z-index cannot cross a modal dialog's top layer). Without popover
  // support the class/z-index fallback keeps the old behaviour.
  useEffect(() => {
    const bar = barRef.current;
    if (!shown || !bar || typeof bar.showPopover !== 'function') return;
    try {
      bar.showPopover();
    } catch {
      /* already showing or unsupported */
    }
  }, [shown, undo]);

  const clearDismissTimer = () => {
    if (dismissTimer.current !== null) {
      clearTimeout(dismissTimer.current);
      dismissTimer.current = null;
    }
  };

  /** (Re)arm the auto-dismiss timer unless the bar is hovered, focused or busy. */
  const armDismiss = () => {
    clearDismissTimer();
    if (!undo || busyRef.current || leavingRef.current) return;
    if (hovered.current || focusWithin.current) return;
    deadline.current = Date.now() + remaining.current;
    dismissTimer.current = setTimeout(() => {
      dismissTimer.current = null;
      if (busyRef.current) return;
      leavingRef.current = true;
      setLeaving(true);
      exitTimer.current = setTimeout(() => {
        exitTimer.current = null;
        setUndo(null);
      }, UNDO_EXIT_MS);
    }, remaining.current);
  };

  /** Keep the time already spent, so hovering/focus/busy only pauses the countdown. */
  const pauseDismiss = () => {
    if (dismissTimer.current === null) return;
    clearTimeout(dismissTimer.current);
    dismissTimer.current = null;
    remaining.current = Math.max(0, deadline.current - Date.now());
  };

  /** Cancel an exit already in flight so restoring can never race the unmount. */
  const cancelExit = () => {
    if (exitTimer.current !== null) {
      clearTimeout(exitTimer.current);
      exitTimer.current = null;
    }
    if (leavingRef.current) {
      leavingRef.current = false;
      setLeaving(false);
    }
  };

  // A new undo replaces the old one: drop any exit in flight and restart the
  // full delay. Unmounting clears both timers.
  useEffect(() => {
    clearDismissTimer();
    cancelExit();
    remaining.current = UNDO_DISMISS_MS;
    // A fresh toast may appear under a pointer/focus left over from the old
    // one; start un-paused so a new toast can never stay stuck on screen.
    hovered.current = false;
    focusWithin.current = false;
    armDismiss();
    return () => {
      clearDismissTimer();
      if (exitTimer.current !== null) {
        clearTimeout(exitTimer.current);
        exitTimer.current = null;
      }
    };
  }, [undo]);

  // Restoring must never race the auto-dismiss; hold the countdown while busy.
  useEffect(() => {
    busyRef.current = busy;
    if (busy) {
      pauseDismiss();
      cancelExit();
    } else {
      armDismiss();
    }
  }, [busy]);

  if (!undo) return null;

  const restore = async () => {
    pauseDismiss();
    setBusy(true);
    try {
      await undo.restore();
    } finally {
      setBusy(false);
      setUndo(null);
    }
  };
  return (
    <div
      ref={barRef}
      className={`toast glass${leaving ? ' is-leaving' : ''}`}
      role="status"
      popover="manual"
      onPointerEnter={() => {
        hovered.current = true;
        pauseDismiss();
      }}
      onPointerLeave={() => {
        hovered.current = false;
        armDismiss();
      }}
      onFocus={() => {
        focusWithin.current = true;
        pauseDismiss();
      }}
      onBlur={(event) => {
        const next = event.relatedTarget;
        if (next instanceof Node && event.currentTarget.contains(next)) return;
        focusWithin.current = false;
        armDismiss();
      }}
    >
      <span className="toast-text">{undo.label}</span>
      <button type="button" className="link-button" onClick={() => void restore()} disabled={busy}>
        {'復原'}
      </button>
      <button type="button" className="icon-button small" onClick={() => setUndo(null)} aria-label="關閉">
        <Icon name="close" />
      </button>
    </div>
  );
}

/** One line under the title when offline or items failed to load. */
export function StatusLine() {
  const { itemsState, itemsError, reloadItems, online, user, sessionReady } = useApp();
  if (!sessionReady || !user) return null;
  if (!online) {
    return (
      <p className="status-line">
        <Icon name="cloud" />
        <span>{'目前離線，顯示的是上次的資料。'}</span>
      </p>
    );
  }
  if (itemsState === 'error') {
    return (
      <p className="status-line is-error" role="alert">
        <Icon name="warning" />
        <span>{itemsError || '讀不到課表事項。'}</span>
        <button type="button" className="link-button" onClick={() => void reloadItems()}>
          {'再試一次'}
        </button>
      </p>
    );
  }
  return null;
}
