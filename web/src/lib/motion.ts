/**
 * Sheet exit timings, mirrored by chrome-motion.css and lib/sheetMotion.ts.
 * The modal stays mounted for the CSS exit animation plus a frame of buffer.
 */
export const SHEET_EXIT_MS = 220;

/** Under reduced motion the sheet cross-fades for 120ms instead of sliding. */
export const SHEET_REDUCED_FADE_OUT_MS = 120;
export const SHEET_REDUCED_EXIT_MS = SHEET_REDUCED_FADE_OUT_MS + 20;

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

/**
 * How long the dialog stays mounted after a close request: the slide-out
 * duration normally, or the shorter opacity cross-fade used when reduced
 * motion is on (the fade must still be allowed to play before unmount).
 */
export function sheetExitDelay(): number {
  return prefersReducedMotion() ? SHEET_REDUCED_EXIT_MS : SHEET_EXIT_MS;
}
