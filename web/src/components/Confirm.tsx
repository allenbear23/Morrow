'use client';

import { useCallback, useState, type ReactNode } from 'react';
import { Sheet } from './Sheet';

type Ask = { title: string; body: ReactNode; yes: string; danger?: boolean; resolve: (ok: boolean) => void };

/** A yes/no question in a sheet; `confirm` resolves true only when the person presses the yes button. */
export function useConfirm() {
  const [ask, setAsk] = useState<Ask | null>(null);

  const confirm = useCallback((title: string, body: ReactNode, yes = '確定', danger = false) =>
    new Promise<boolean>((resolve) => setAsk({ title, body, yes, danger, resolve })), []);

  const answer = (ok: boolean) => { ask?.resolve(ok); setAsk(null); };

  const sheet = ask && (
    <Sheet
      title={ask.title}
      onClose={() => answer(false)}
      actions={
        <>
          <button type="button" className="button wide" onClick={() => answer(false)}>取消</button>
          <button type="button" className={`button wide ${ask.danger ? 'danger-fill' : 'primary'}`} onClick={() => answer(true)}>{ask.yes}</button>
        </>
      }
    >
      <p className="sheet-sub confirm-body">{ask.body}</p>
    </Sheet>
  );

  return { confirm, sheet };
}

/** A short result line under a form: green when it worked, red when it didn't. */
export function Note({ note }: { note: { ok: boolean; text: string } | null }) {
  if (!note) return null;
  return <p className={note.ok ? 'done-note' : 'inline-error'} role={note.ok ? 'status' : 'alert'}>{note.text}</p>;
}
