/** Matches the CSS sheet exit duration (0.2s) with a small buffer for the last frame. */
export const SHEET_EXIT_MS = 220;

export type WeekDirection = -1 | 0 | 1;

/**
 * Travel distance for week navigation: the next week enters from the right,
 * the previous week from the left. Kept subtle so the table stays readable.
 */
export const WEEK_ENTER_DISTANCE_PX = 18;

/** Slight opacity ramp paired with the slide (avoids a heavy whole-table cross-fade). */
export const WEEK_ENTER_OPACITY_FROM = 0.78;

export type WeekEnterTiming = {
  durationMs: number;
  easing: string;
  reducedDurationMs: number;
  reducedEasing: string;
};

/** Mirrors the foundation.css tokens when computed styles are unavailable (SSR/tests). */
export const WEEK_ENTER_TIMING_FALLBACK: WeekEnterTiming = {
  durationMs: 350,
  easing: 'ease-out',
  reducedDurationMs: 200,
  reducedEasing: 'ease-out',
};

/** Parses a CSS time token (`0.35s`, `200ms`) into milliseconds, or null when invalid. */
export function parseCssTimeMs(value: string): number | null {
  const match = /^(-?(?:\d+\.?\d*|\.\d+))(ms|s)$/.exec(value.trim());
  if (!match) return null;
  const amount = Number(match[1]);
  if (!Number.isFinite(amount) || amount <= 0) return null;
  const ms = amount * (match[2] === 's' ? 1000 : 1);
  return Math.round(ms * 1000) / 1000;
}

/**
 * Resolves week transition timing from CSS custom properties so the Web
 * Animations API uses the same spring tokens as the rest of the UI.
 */
export function resolveWeekEnterTiming(readToken: (name: string) => string): WeekEnterTiming {
  const read = (name: string) => {
    try {
      return readToken(name).trim();
    } catch {
      return '';
    }
  };
  const easing = read('--spring-snappy');
  const reducedEasing = read('--ease-out-quart');
  return {
    durationMs: parseCssTimeMs(read('--spring-snappy-duration')) ?? WEEK_ENTER_TIMING_FALLBACK.durationMs,
    easing: easing || WEEK_ENTER_TIMING_FALLBACK.easing,
    reducedDurationMs: parseCssTimeMs(read('--duration-hover')) ?? WEEK_ENTER_TIMING_FALLBACK.reducedDurationMs,
    reducedEasing: reducedEasing || WEEK_ENTER_TIMING_FALLBACK.reducedEasing,
  };
}

/**
 * Compositor-only keyframes for a week change.
 * direction +1 (next week) enters from the right; -1 (previous week) enters from the left.
 * Reduced motion keeps only the gentle opacity fade and drops every transform.
 */
export function weekEnterKeyframes(direction: -1 | 1, reducedMotion = false): Keyframe[] {
  if (reducedMotion) {
    return [{ opacity: 0 }, { opacity: 1 }];
  }
  const offset = direction === 1 ? WEEK_ENTER_DISTANCE_PX : -WEEK_ENTER_DISTANCE_PX;
  return [
    { opacity: WEEK_ENTER_OPACITY_FROM, transform: `translate3d(${offset}px, 0, 0)` },
    { opacity: 1, transform: 'translate3d(0, 0, 0)' },
  ];
}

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
