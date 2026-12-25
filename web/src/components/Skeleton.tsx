'use client';

import { useEffect, useSyncExternalStore } from 'react';
import { Icon } from './Icon';
import { hasSessionHint, KEYS, readLocal, writeLocal } from '../lib/api';

const MOST_ROWS = 8;
const pendingFlow = new Set<HTMLElement>();
let flowScheduled = false;

function flushFlow(): void {
  flowScheduled = false;
  const elements = [...pendingFlow];
  pendingFlow.clear();
  const positions = elements.map((part) => {
    if (!part.isConnected) return null;
    const { left, top, height } = part.getBoundingClientRect();
    return `${Math.round(left + (top + height / 2) * 0.36)}px`;
  });
  for (let i = 0; i < elements.length; i += 1) {
    const at = positions[i];
    if (!at) continue;
    const part = elements[i]!;
    part.style.setProperty('--at', at);
    for (const wave of part.getAnimations?.({ subtree: true }) ?? []) wave.startTime = 0;
  }
}

/**
 * Puts a blank part in the one wave that crosses the whole page: where it stands decides when the wave
 * reaches it, and every part keeps the page's own clock, whenever it was added.
 * Reads and writes are batched across a microtask so mounting many skeleton cells never thrashes layout.
 */
export function flow(part: HTMLElement | null): void {
  if (!part) return;
  pendingFlow.add(part);
  if (!flowScheduled) {
    flowScheduled = true;
    queueMicrotask(flushFlow);
  }
}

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
          <i ref={flow} className="skeleton-line" />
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
        <i ref={flow} className="skeleton-line is-title" />
      </div>
      <ListSkeleton name={name} />
    </div>
  );
}

/** The place of a key that is not known yet. */
export function BlankKey({ small = false }: { small?: boolean }) {
  return <span ref={flow} className={small ? 'key is-small is-sky is-blank' : 'key is-big is-blank'} aria-hidden="true" />;
}

/** The place of the sentence in the sky. */
export function BlankSay() {
  return <span ref={flow} className="say-blank" aria-hidden="true" />;
}

/** An arrow of the week, already in place but not to be pressed yet. */
export function BlankArrow({ name }: { name: 'chevronLeft' | 'chevronRight' }) {
  return (
    <span className="key is-square is-sky" aria-hidden="true">
      <Icon name={name} />
    </span>
  );
}
