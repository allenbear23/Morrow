'use client';

import { useEffect, useSyncExternalStore } from 'react';
import { Icon } from './Icon';
import { hasSessionHint, KEYS, readLocal, writeLocal } from '../lib/api';

const MOST_ROWS = 8;
const never = () => () => undefined;

/** Something this browser remembers. The page as built does not know it yet, so it starts from `built`. */
export function useRemembered<T extends string | number | boolean | null>(read: () => T, built: T): T {
  return useSyncExternalStore(never, read, () => built);
}

/** Whether to hold the place of a signed-in page while the sign-in is being checked. Most people who open Morrow are signed in. */
export const useLikelySignedIn = () => useRemembered(hasSessionHint, true);

export const useLikelyAdmin = () => useRemembered(() => hasSessionHint() && readLocal(KEYS.admin) === 'true', false);

/**
 * Empty rows as high as the real ones. With a `name`, there are as many as the list had last time,
 * so what stands below does not move when the real rows arrive. `low` rows are those of the leaderboard.
 */
export function ListSkeleton({ rows = 3, name, low = false }: { rows?: number; name?: string; low?: boolean }) {
  const last = useRemembered(() => Number(name && readLocal(KEYS.rows + name)) || rows, rows);
  return (
    <ul className={low ? 'list is-blank is-low' : 'list is-blank'} aria-hidden="true">
      {Array.from({ length: Math.min(MOST_ROWS, last) }, (_, i) => (
        <li key={i}>
          <i className="skeleton-line" />
        </li>
      ))}
    </ul>
  );
}

/** Remembers how many rows a list shows, for the next `ListSkeleton` with this name. Null while the list is not known. */
export function useRowMemory(name: string, rows: number | null): void {
  useEffect(() => {
    if (rows !== null) writeLocal(KEYS.rows + name, String(Math.max(1, rows)));
  }, [name, rows]);
}

/** A titled list that is still loading. */
export function GroupSkeleton({ name }: { name: string }) {
  return (
    <div className="group" aria-hidden="true">
      <div className="group-head">
        <i className="skeleton-line is-title" />
      </div>
      <ListSkeleton name={name} />
    </div>
  );
}

/** The place of a key that is not known yet. */
export function BlankKey({ small = false }: { small?: boolean }) {
  return <span className={small ? 'key is-small is-sky is-blank' : 'key is-big is-blank'} aria-hidden="true" />;
}

/** The place of the sentence in the sky. */
export function BlankSay() {
  return <span className="say-blank" aria-hidden="true" />;
}

/** An arrow of the week, already in place but not to be pressed yet. */
export function BlankArrow({ name }: { name: 'chevronLeft' | 'chevronRight' }) {
  return (
    <span className="key is-square is-sky" aria-hidden="true">
      <Icon name={name} />
    </span>
  );
}
