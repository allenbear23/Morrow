/**
 * Contract for the one-time "Morrow redesigned" opening intro, shared by the
 * head boot script (public/redesign-intro-boot.js), the overlay component and
 * the app store. Kept dependency-free and deterministic so Node tests can
 * import it directly via type stripping.
 */

/** localStorage key written once the intro has been dismissed (value '1'). */
export const REDESIGN_INTRO_STORAGE_KEY = 'morrow_redesign_intro_v1';

/** Window event fired once the overlay has left the DOM / stopped blocking. */
export const REDESIGN_INTRO_EVENT = 'morrow:intro-finished';

/**
 * Lifecycle timings. The exit durations are mirrored by redesign-intro.css so
 * the overlay stays mounted for exactly as long as its leave animation runs.
 */
export const REDESIGN_INTRO_TIMING = {
  autoDismissMs: 2800,
  exitMs: 520,
  reducedAutoDismissMs: 1200,
  reducedExitMs: 140,
} as const;

export type IntroMode = 'force' | 'suppress' | 'auto';

/**
 * Read the `intro` query override: `1`/`true` forces the intro,
 * `0`/`false` suppresses it, anything else (or a missing value) is auto.
 * Tolerates `''`, a leading `?`, or a full query string.
 */
export function parseIntroQuery(search: string): IntroMode {
  const params = new URLSearchParams(search);
  const value = params.get('intro');
  if (value === '1' || value === 'true') return 'force';
  if (value === '0' || value === 'false') return 'suppress';
  return 'auto';
}

/**
 * Decide whether the intro should be armed for this load. Explicit overrides
 * win; in auto mode it shows until the stored "seen" flag is exactly '1'.
 */
export function shouldShowRedesignIntro(input: { search: string; storedValue: string | null }): boolean {
  const mode = parseIntroQuery(input.search);
  if (mode === 'suppress') return false;
  if (mode === 'force') return true;
  return input.storedValue !== '1';
}

/** Shorter timings under `prefers-reduced-motion: reduce`; no motion listeners. */
export function timingForReducedMotion(reduced: boolean): { autoDismissMs: number; exitMs: number } {
  return reduced
    ? {
        autoDismissMs: REDESIGN_INTRO_TIMING.reducedAutoDismissMs,
        exitMs: REDESIGN_INTRO_TIMING.reducedExitMs,
      }
    : {
        autoDismissMs: REDESIGN_INTRO_TIMING.autoDismissMs,
        exitMs: REDESIGN_INTRO_TIMING.exitMs,
      };
}

/**
 * True while the intro owns the screen and UI prompts (login sheets, focus
 * traps) must wait: boot-armed, playing, or playing its exit animation.
 */
export function isIntroBlocking(datasetValue: string | undefined): boolean {
  return datasetValue === 'armed' || datasetValue === 'playing' || datasetValue === 'leaving';
}
