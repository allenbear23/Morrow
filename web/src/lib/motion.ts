/** Matches the CSS sheet exit duration (0.2s) with a small buffer for the last frame. */
export const SHEET_EXIT_MS = 220;

export type WeekDirection = -1 | 0 | 1;

/** Safe to call during SSR or in Node where matchMedia is unavailable. */
export function prefersReducedMotion(): boolean {
  const matchMedia =
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia.bind(window)
      : typeof globalThis.matchMedia === 'function'
        ? globalThis.matchMedia.bind(globalThis)
        : null;
  if (!matchMedia) return false;
  try {
    return matchMedia('(prefers-reduced-motion: reduce)').matches === true;
  } catch {
    return false;
  }
}

/** Closes immediately under reduced motion; otherwise waits for the sheet exit animation. */
export function sheetExitDelay(): number {
  return prefersReducedMotion() ? 0 : SHEET_EXIT_MS;
}
