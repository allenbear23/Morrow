import type { ReactNode } from 'react';

/** A titled glass card on the admin page. */
export function Panel({ title, note, actions, children }: { title: string; note?: ReactNode; actions?: ReactNode; children: ReactNode }) {
  return (
    <section className="panel glass">
      <header className="panel-head">
        <h2>{title}</h2>
        {actions}
      </header>
      {note && <p className="hint">{note}</p>}
      {children}
    </section>
  );
}
