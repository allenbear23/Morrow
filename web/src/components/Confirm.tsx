'use client';

import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';

type Ask = { title: string; body: ReactNode; yes: string; danger?: boolean; resolve: (ok: boolean) => void };

/** A yes/no question; `confirm` resolves true only when the person presses the yes button. */
export function useConfirm() {
  const [ask, setAsk] = useState<Ask | null>(null);

  const confirm = useCallback((title: string, body: ReactNode, yes = '確定', danger = false) =>
    new Promise<boolean>((resolve) => setAsk({ title, body, yes, danger, resolve })), []);

  const answer = (ok: boolean) => { ask?.resolve(ok); setAsk(null); };

  const sheet = ask && <Alert ask={ask} onAnswer={answer} />;

  return { confirm, sheet };
}

/** A short question in the middle of the screen. Escape answers no. */
function Alert({ ask, onAnswer }: { ask: Omit<Ask, 'resolve'>; onAnswer: (ok: boolean) => void }) {
  const box = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = box.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, []);

  return (
    <dialog
      ref={box}
      className="alert"
      aria-labelledby="alert-title"
      onCancel={(e) => {
        e.preventDefault();
        onAnswer(false);
      }}
    >
      <h2 id="alert-title">{ask.title}</h2>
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
