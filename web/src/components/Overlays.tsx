'use client';

import dynamic from 'next/dynamic';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { isInLine } from '../lib/auth';
import { useApp, useAuth, useOverlays } from '../lib/store';
import { prefersReducedMotion } from '../lib/motion';
import { Icon } from './Icon';
import { QrLoginCard } from './QrLoginCard';
import { getTopSheet, Sheet, subscribeTopSheet, useSheetClose } from './Sheet';

const SlotSheet = dynamic(() => import('./SlotSheet').then((m) => m.SlotSheet), { ssr: false });

/** A button that closes the sheet with the same exit animation as the close icon. */
function SheetDismissButton({ children }: { children: string }) {
  const close = useSheetClose();
  return (
    <button type="button" className="key" onClick={close}>
      {children}
    </button>
  );
}

/** The one sheet that can be open at a time, chosen by the app state. */
export function Sheets() {
  const { login, setUser } = useAuth();
  const { sheet, openSheet } = useOverlays();
  if (!sheet) return null;

  if (sheet.kind === 'login') {
    return (
      <Sheet title="先登入" onClose={() => openSheet(null)}>
        <div className="edit">
          <p>{sheet.reason}</p>
          <div className="button-row">
            <SheetDismissButton>{'等一下'}</SheetDismissButton>
            <button type="button" className="key is-line" onClick={login}>
              {'用 LINE 登入'}
            </button>
          </div>
          {!isInLine() && (
            <QrLoginCard
              target="admin"
              compact
              onApproved={({ user }) => {
                if (user) setUser(user, true);
                openSheet(null);
                if (!user) window.location.reload();
              }}
            />
          )}
        </div>
      </Sheet>
    );
  }

  const { week, day, period } = sheet.slot;
  return (
    <SlotSheet
      key={`${week}-${day}-${period}-${sheet.focusItem ?? ''}`}
      slot={sheet.slot}
      mode={sheet.mode}
      focusItem={sheet.focusItem}
    />
  );
}

/** How long the undo bar stays before it starts leaving. */
const UNDO_DISMISS_MS = 6000;
/** Length of the CSS exit; the bar unmounts once it has played. */
const UNDO_EXIT_MS = 200;
const UNDO_REDUCED_EXIT_MS = 140;

/** "Deleted, undo" bar; auto-dismisses after a pause unless the user is on it. */
export function UndoBar() {
  const { undo, setUndo } = useOverlays();
  const topSheet = useSyncExternalStore(subscribeTopSheet, getTopSheet, () => null);
  const [busy, setBusy] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const [restoreError, setRestoreError] = useState('');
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
  // sheet (z-index cannot cross a modal dialog's top layer). Portalling into
  // the open modal dialog keeps it out of the browser's inert subtree so
  // clicks and focus work immediately while the sheet is open.
  useEffect(() => {
    const bar = barRef.current;
    if (!shown || !bar || typeof bar.showPopover !== 'function') return;
    try {
      bar.showPopover();
    } catch {
      /* already showing or unsupported */
    }
  }, [shown, undo, topSheet]);

  const clearDismissTimer = () => {
    if (dismissTimer.current !== null) {
      clearTimeout(dismissTimer.current);
      dismissTimer.current = null;
    }
  };

  /** Play the toast exit animation before unmounting (auto-dismiss or manual ×). */
  const startExit = () => {
    clearDismissTimer();
    if (busyRef.current || leavingRef.current) return;
    leavingRef.current = true;
    setLeaving(true);
    const delay = prefersReducedMotion() ? UNDO_REDUCED_EXIT_MS : UNDO_EXIT_MS;
    exitTimer.current = setTimeout(() => {
      exitTimer.current = null;
      setUndo(null);
    }, delay);
  };

  /** (Re)arm the auto-dismiss timer unless the bar is hovered, focused or busy. */
  const armDismiss = () => {
    clearDismissTimer();
    if (!undo || busyRef.current || leavingRef.current) return;
    if (hovered.current || focusWithin.current) return;
    deadline.current = Date.now() + remaining.current;
    dismissTimer.current = setTimeout(() => {
      dismissTimer.current = null;
      startExit();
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
    setRestoreError('');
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

  // Reparenting the portal when a sheet opens or closes removes the node under
  // the pointer without firing pointerleave/blur; reset hover/focus and re-arm
  // so the undo bar cannot stay stuck on screen (F28).
  useEffect(() => {
    if (!undo) return;
    hovered.current = false;
    focusWithin.current = false;
    armDismiss();
  }, [topSheet]);

  if (!undo) return null;

  const restore = async () => {
    pauseDismiss();
    cancelExit();
    setBusy(true);
    setRestoreError('');
    try {
      await undo.restore();
      setUndo(null);
    } catch (e) {
      setRestoreError((e as Error).message || '復原沒有成功，請再試一次');
      remaining.current = UNDO_DISMISS_MS;
    } finally {
      setBusy(false);
    }
  };
  const bar = (
    <div
      ref={barRef}
      className={`toast${leaving ? ' is-leaving' : ''}`}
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
      <span className="toast-text">{restoreError || undo.label}</span>
      <button type="button" className="link-button" onClick={() => void restore()} disabled={busy}>
        {restoreError ? '再試' : '復原'}
      </button>
      <button type="button" className="icon-button small" onClick={startExit} disabled={busy} aria-label="關閉">
        <Icon name="close" />
      </button>
    </div>
  );
  return topSheet ? createPortal(bar, topSheet) : bar;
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
