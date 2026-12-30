'use client';

import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { prefersReducedMotion } from '../lib/motion';

/** Alert exit delays mirrored by chrome-motion.css (CSS duration + 20ms frame buffer). */
const ALERT_EXIT_MS = 180;
const ALERT_REDUCED_EXIT_MS = 120;

type Ask = { id: number; title: string; body: ReactNode; yes: string; danger?: boolean; resolve: (ok: boolean) => void };

/** A yes/no question; `confirm` resolves true only when the person presses the yes button. */
export function useConfirm() {
  const [ask, setAsk] = useState<Ask | null>(null);
  const pendingRef = useRef<Ask | null>(null);
  const nextIdRef = useRef(0);

  const confirm = useCallback(
    (title: string, body: ReactNode, yes = '確定', danger = false) =>
      new Promise<boolean>((resolve) => {
        if (pendingRef.current) {
          pendingRef.current.resolve(false);
        }
        nextIdRef.current += 1;
        const next: Ask = { id: nextIdRef.current, title, body, yes, danger, resolve };
        pendingRef.current = next;
        setAsk(next);
      }),
    []
  );

  const answer = useCallback((id: number, ok: boolean) => {
    const current = pendingRef.current;
    if (!current || current.id !== id) return;
    pendingRef.current = null;
    current.resolve(ok);
    setAsk((active) => (active?.id === id ? null : active));
  }, []);

  useEffect(() => {
    return () => {
      pendingRef.current?.resolve(false);
      pendingRef.current = null;
    };
  }, []);

  const sheet = ask && <Alert key={ask.id} ask={ask} onAnswer={answer} />;

  return { confirm, sheet };
}

/** A short question in the middle of the screen. Escape or tapping outside answers no. */
function Alert({ ask, onAnswer }: { ask: Omit<Ask, 'resolve'>; onAnswer: (id: number, ok: boolean) => void }) {
  const titleId = useId();
  const box = useRef<HTMLDialogElement>(null);
  const [closing, setClosing] = useState(false);
  const closeRequested = useRef(false);
  const closeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const requestAnswer = (ok: boolean) => {
    if (closeRequested.current) return;
    closeRequested.current = true;
    const delay = prefersReducedMotion() ? ALERT_REDUCED_EXIT_MS : ALERT_EXIT_MS;
    setClosing(true);
    closeTimer.current = setTimeout(() => {
      closeTimer.current = null;
      onAnswer(ask.id, ok);
    }, delay);
  };

  useEffect(() => {
    const dialog = box.current;
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (dialog && !dialog.open) dialog.showModal();
    return () => {
      if (closeTimer.current !== null) {
        clearTimeout(closeTimer.current);
        closeTimer.current = null;
      }
      if (dialog?.open) dialog.close();
      if (opener?.isConnected) opener.focus({ preventScroll: true });
    };
  }, []);

  return (
    <dialog
      ref={box}
      className={`alert${closing ? ' is-closing' : ''}`}
      aria-labelledby={titleId}
      onCancel={(e) => {
        e.preventDefault();
        requestAnswer(false);
      }}
      onClick={(e) => {
        if (e.target === box.current) requestAnswer(false);
      }}
    >
      <h2 id={titleId}>{ask.title}</h2>
      <p>{ask.body}</p>
      <div className="alert-keys">
        <button type="button" className="key" onClick={() => requestAnswer(false)}>{'取消'}</button>
        <button type="button" className={`key ${ask.danger ? 'cat-exam' : 'is-main'}`} onClick={() => requestAnswer(true)}>{ask.yes}</button>
      </div>
    </dialog>
  );
}

/** A short result line under a form: green when it worked, red when it didn't. */
export function Note({ note }: { note: { ok: boolean; text: string } | null }) {
  if (!note) return null;
  return <p className={note.ok ? 'done-note' : 'inline-error'} role={note.ok ? 'status' : 'alert'}>{note.text}</p>;
}
