'use client';

import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { sheetExitDelay } from '../lib/motion';
import { Icon } from './Icon';

/**
 * Lets sheet content dismiss itself through the same animated close path as
 * the close button, instead of unmounting the dialog from parent state.
 */
const SheetCloseContext = createContext<() => void>(() => {});

export function useSheetClose(): () => void {
  return useContext(SheetCloseContext);
}

/** A card in the middle of the screen, built on the native dialog, so focus and Escape work without extra code. */
export function Sheet({ title, onClose, children, actions }: { title: ReactNode; onClose: () => void; children: ReactNode; actions?: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  const closeRequested = useRef(false);
  const closeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [closing, setClosing] = useState(false);

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;

    // Capture the opener before showModal() moves focus into the dialog, and
    // lock the page so the frosted sheet never scrolls the content behind it.
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const scrollY = window.scrollY;
    const startHref = window.location.href;
    const body = document.body;
    const previous = {
      position: body.style.position,
      top: body.style.top,
      width: body.style.width,
      overflow: body.style.overflow,
      paddingRight: body.style.paddingRight,
    };
    const scrollbar = Math.max(0, window.innerWidth - document.documentElement.clientWidth);
    body.style.position = 'fixed';
    body.style.top = `-${scrollY}px`;
    body.style.width = '100%';
    body.style.overflow = 'hidden';
    if (scrollbar > 0) body.style.paddingRight = `${scrollbar}px`;

    if (!dialog.open) dialog.showModal();

    return () => {
      if (closeTimer.current !== null) {
        clearTimeout(closeTimer.current);
        closeTimer.current = null;
      }

      body.style.position = previous.position;
      body.style.top = previous.top;
      body.style.width = previous.width;
      body.style.overflow = previous.overflow;
      body.style.paddingRight = previous.paddingRight;
      if (window.location.href === startHref) window.scrollTo(0, scrollY);

      if (dialog.open) dialog.close();
      if (opener?.isConnected) opener.focus({ preventScroll: true });
    };
  }, []);

  const requestClose = () => {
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

  // The card stays in the middle of what is left above the on-screen keyboard.
  useEffect(() => {
    const view = window.visualViewport;
    if (!view) return;
    const place = () => {
      ref.current?.style.setProperty('--keyboard', `${Math.max(0, window.innerHeight - view.height)}px`);
    };
    place();
    view.addEventListener('resize', place);
    return () => view.removeEventListener('resize', place);
  }, []);

  return (
    <dialog
      ref={ref}
      className={`sheet${closing ? ' is-closing' : ''}`}
      aria-labelledby="sheet-title"
      onCancel={(e) => { e.preventDefault(); requestClose(); }}
      onClick={(e) => { if (e.target === ref.current) requestClose(); }}
    >
      <SheetCloseContext.Provider value={requestClose}>
        <div className="sheet-inner">
          <header className="sheet-head">
            <h2 id="sheet-title">{title}</h2>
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
