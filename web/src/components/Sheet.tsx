'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { sheetExitDelay } from '../lib/motion';
import { Icon } from './Icon';

/** A bottom sheet built on the native dialog, so focus and Escape work without extra code. */
export function Sheet({ title, onClose, children, actions }: { title: ReactNode; onClose: () => void; children: ReactNode; actions?: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  const closeRequested = useRef(false);
  const closeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [closing, setClosing] = useState(false);

  useEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open) dialog.showModal();
    return () => {
      if (closeTimer.current !== null) {
        clearTimeout(closeTimer.current);
        closeTimer.current = null;
      }
      if (dialog?.open) dialog.close();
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

  return (
    <dialog
      ref={ref}
      className={`sheet glass${closing ? ' is-closing' : ''}`}
      aria-labelledby="sheet-title"
      onCancel={(e) => { e.preventDefault(); requestClose(); }}
      onClick={(e) => { if (e.target === ref.current) requestClose(); }}
    >
      <div className="sheet-inner">
        <div className="sheet-grip" aria-hidden="true" />
        <header className="sheet-head">
          <h2 id="sheet-title">{title}</h2>
          <button type="button" className="icon-button" onClick={requestClose} aria-label="關閉">
            <Icon name="close" />
          </button>
        </header>
        <div className="sheet-body">{children}</div>
        {actions && <footer className="sheet-actions">{actions}</footer>}
      </div>
    </dialog>
  );
}
