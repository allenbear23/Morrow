'use client';

import { createContext, useContext, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { sheetExitDelay } from '../lib/motion';
import { Icon } from './Icon';

type SavedBodyStyles = {
  position: string;
  top: string;
  width: string;
  overflow: string;
  paddingRight: string;
};

let activeScrollLocks = 0;
let lockedScrollY = 0;
let lockedStartHref = '';
let savedBodyStyles: SavedBodyStyles | null = null;

const openSheets: HTMLDialogElement[] = [];
const sheetListeners = new Set<() => void>();

function notifySheetListeners(): void {
  for (const listener of sheetListeners) listener();
}

export function subscribeTopSheet(listener: () => void): () => void {
  sheetListeners.add(listener);
  return () => {
    sheetListeners.delete(listener);
  };
}

export function getTopSheet(): HTMLDialogElement | null {
  for (let i = openSheets.length - 1; i >= 0; i -= 1) {
    const el = openSheets[i];
    if (el && el.isConnected && el.open) return el;
  }
  return null;
}

/**
 * Lets sheet content dismiss itself through the same animated close path as
 * the close button, instead of unmounting the dialog from parent state.
 */
const SheetCloseContext = createContext<() => void>(() => {});

export function useSheetClose(): () => void {
  return useContext(SheetCloseContext);
}

/** A card in the middle of the screen, built on the native dialog, so focus and Escape work without extra code. */
export function Sheet({
  title,
  onClose,
  beforeClose,
  children,
  actions,
}: {
  title: ReactNode;
  onClose: () => void;
  /** Optional guard called before starting the close animation; return false to keep the sheet open. */
  beforeClose?: () => boolean | Promise<boolean>;
  children: ReactNode;
  actions?: ReactNode;
}) {
  const titleId = useId();
  const ref = useRef<HTMLDialogElement>(null);
  const closeRequested = useRef(false);
  const checkingClose = useRef(false);
  const mounted = useRef(true);
  const closeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [closing, setClosing] = useState(false);

  useEffect(() => {
    mounted.current = true;
    const dialog = ref.current;
    if (!dialog) return () => {
      mounted.current = false;
    };

    // Capture the opener before showModal() moves focus into the dialog, and
    // reference-count body scroll locking so nested sheets never clobber scrollY.
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const body = document.body;
    if (activeScrollLocks === 0) {
      const scrollY = window.scrollY;
      const startHref = window.location.href;
      const previous: SavedBodyStyles = {
        position: body.style.position,
        top: body.style.top,
        width: body.style.width,
        overflow: body.style.overflow,
        paddingRight: body.style.paddingRight,
      };
      lockedScrollY = scrollY;
      lockedStartHref = startHref;
      savedBodyStyles = previous;
      const scrollbar = Math.max(0, window.innerWidth - document.documentElement.clientWidth);
      body.style.position = 'fixed';
      body.style.top = `-${scrollY}px`;
      body.style.width = '100%';
      body.style.overflow = 'hidden';
      if (scrollbar > 0) body.style.paddingRight = `${scrollbar}px`;
    }
    activeScrollLocks += 1;

    if (!dialog.open) dialog.showModal();
    openSheets.push(dialog);
    notifySheetListeners();

    return () => {
      mounted.current = false;
      const idx = openSheets.lastIndexOf(dialog);
      if (idx >= 0) openSheets.splice(idx, 1);

      if (closeTimer.current !== null) {
        clearTimeout(closeTimer.current);
        closeTimer.current = null;
      }

      activeScrollLocks = Math.max(0, activeScrollLocks - 1);
      if (activeScrollLocks === 0 && savedBodyStyles) {
        const previous = savedBodyStyles;
        const scrollY = lockedScrollY;
        const startHref = lockedStartHref;
        savedBodyStyles = null;
        body.style.position = previous.position;
        body.style.top = previous.top;
        body.style.width = previous.width;
        body.style.overflow = previous.overflow;
        body.style.paddingRight = previous.paddingRight;
        if (window.location.href === startHref) window.scrollTo(0, scrollY);
      }

      if (dialog.open) dialog.close();
      notifySheetListeners();
      if (opener?.isConnected) opener.focus({ preventScroll: true });
    };
  }, []);

  const requestClose = () => {
    if (closeRequested.current || checkingClose.current) return;
    const startClose = () => {
      if (closeRequested.current) return;
      closeRequested.current = true;
      const delay = sheetExitDelay();
      if (delay === 0) {
        onClose();
        return;
      }
      setClosing(true);
      closeTimer.current = setTimeout(() => {
        closeTimer.current = null;
        onClose();
      }, delay);
    };
    if (beforeClose) {
      checkingClose.current = true;
      void Promise.resolve(beforeClose())
        .then((allow) => {
          checkingClose.current = false;
          if (!mounted.current || !allow || closeRequested.current) return;
          startClose();
        })
        .catch(() => {
          checkingClose.current = false;
        });
      return;
    }
    startClose();
  };

  // The card stays in the middle of what is left above the on-screen keyboard.
  useEffect(() => {
    const view = window.visualViewport;
    if (!view) return;
    const place = () => {
      ref.current?.style.setProperty('--keyboard', `${Math.max(0, window.innerHeight - view.height - view.offsetTop)}px`);
    };
    place();
    view.addEventListener('resize', place);
    view.addEventListener('scroll', place);
    return () => {
      view.removeEventListener('resize', place);
      view.removeEventListener('scroll', place);
    };
  }, []);

  return (
    <dialog
      ref={ref}
      className={`sheet${closing ? ' is-closing' : ''}`}
      aria-labelledby={titleId}
      onCancel={(e) => { e.preventDefault(); requestClose(); }}
      onClick={(e) => { if (e.target === ref.current) requestClose(); }}
    >
      <SheetCloseContext.Provider value={requestClose}>
        <div className="sheet-inner">
          <header className="sheet-head">
            <h2 id={titleId}>{title}</h2>
            <button type="button" className="icon-button" onClick={requestClose} aria-label="關閉">
              <Icon name="close" />
            </button>
          </header>
          <div className="sheet-body">{children}</div>
          {actions && <footer className="sheet-actions">{actions}</footer>}
        </div>
      </SheetCloseContext.Provider>
    </dialog>
  );
}
