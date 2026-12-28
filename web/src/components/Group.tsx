import type { ReactNode } from 'react';

/** A titled part of a page, with room for one key beside the title. */
export function Group({ title, tool, children }: { title: string; tool?: ReactNode; children: ReactNode }) {
  return (
    <section className="group">
      <header className="group-head">
        <h2>{title}</h2>
        {tool}
      </header>
      {children}
    </section>
  );
}

/** One setting: its name on the left, its control on the right. */
export function SetRow({ name, children }: { name: string; children: ReactNode }) {
  return (
    <label className="set-row">
      <span>{name}</span>
      {children}
    </label>
  );
}

export function Switch({ on, disabled = false, onChange }: { on: boolean; disabled?: boolean; onChange: (on: boolean) => void }) {
  return <input type="checkbox" role="switch" className="switch" checked={on} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />;
}

/** Facts in two columns: what it is, and its value. */
export function Facts({ rows }: { rows: (readonly [string, ReactNode] | null | false | '' | undefined)[] }) {
  const shown = rows.filter((row): row is readonly [string, ReactNode] => Boolean(row));
  if (shown.length === 0) return null;
  return (
    <dl className="facts">
      {shown.map(([name, value]) => (
        <div key={name}>
          <dt>{name}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}
