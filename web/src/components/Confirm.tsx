'use client';

import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from 'react';

type Ask = { title: string; body: ReactNode; yes: string; danger?: boolean; resolve: (ok: boolean) => void };

/** A yes/no question; `confirm` resolves true only when the person presses the yes button. */
export function useConfirm() {
  const [ask, setAsk] = useState<Ask | null>(null);
  const pendingRef = useRef<Ask | null>(null);

  const confirm = useCallback(
    (title: string, body: ReactNode, yes = '確定', danger = false) =>
      new Promise<boolean>((resolve) => {
        if (pendingRef.current) {
          pendingRef.current.resolve(false);
        }
        const next: Ask = { title, body, yes, danger, resolve };
        pendingRef.current = next;
        setAsk(next);
      }),
    []
  );

  const answer = (ok: boolean) => {
    const current = pendingRef.current;
    pendingRef.current = null;
    current?.resolve(ok);
    setAsk(null);
  };

  useEffect(() => {
    return () => {
      pendingRef.current?.resolve(false);
      pendingRef.current = null;
    };
  }, []);

  const sheet = ask && <Alert ask={ask} onAnswer={answer} />;

  return { confirm, sheet };
}

/** A short question in the middle of the screen. Escape or tapping outside answers no. */
function Alert({ ask, onAnswer }: { ask: Omit<Ask, 'resolve'>; onAnswer: (ok: boolean) => void }) {
  const titleId = useId();
  const box = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = box.current;
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (dialog && !dialog.open) dialog.showModal();
    return () => {
      if (dialog?.open) dialog.close();
      if (opener?.isConnected) opener.focus({ preventScroll: true });
    };
  }, []);

  return (
    <dialog
      ref={box}
      className="alert"
      aria-labelledby={titleId}
      onCancel={(e) => {
        e.preventDefault();
        onAnswer(false);
      }}
      onClick={(e) => {
        if (e.target === box.current) onAnswer(false);
      }}
    >
      <h2 id={titleId}>{ask.title}</h2>
      <p>{ask.body}</p>
      <div className="alert-keys">
        <button type="button" className="key" onClick={() => onAnswer(false)}>{'取消'}</button>
        <button type="button" className={`key ${ask.danger ? 'cat-exam' : 'is-main'}`} onClick={() => onAnswer(true)}>{ask.yes}</button>
      </div>
    </dialog>
  );
}

/** A short result line under a form: green when it worked, red when it didn't. */
export function Note({ note }: { note: { ok: boolean; text: string } | null }) {
  if (!note) return null;
  return <p className={note.ok ? 'done-note' : 'inline-error'} role={note.ok ? 'status' : 'alert'}>{note.text}</p>;
}
