/**
 * Sheet motion timing, drag thresholds and the pure spring/drag math used by
 * `components/Sheet.tsx`. Kept free of DOM imports so the decisions can be
 * unit-tested in Node.
 *
 * The numbers mirror `styles/chrome-motion.css`; keep both in sync.
 */

/** Mobile bottom-sheet present: iOS drawer curve, translateY(100%) -> 0. */
export const SHEET_PRESENT_MS = 440;

/** Mobile dismiss is faster than present and mirrors the same path. */
export const SHEET_DISMISS_MS = 200;

/** A frame of slack so the component unmounts after the last painted frame. */
export const SHEET_EXIT_BUFFER_MS = 20;

/** How long the dialog stays mounted after `requestClose` (CSS + buffer). */
export const SHEET_EXIT_MS = SHEET_DISMISS_MS + SHEET_EXIT_BUFFER_MS;

/** Desktop dialog: a centered scale/fade, not a slide. */
export const SHEET_DIALOG_PRESENT_MS = 240;
export const SHEET_DIALOG_DISMISS_MS = 200;

/** Backdrop dim fades independently from the sheet surface. */
export const SHEET_BACKDROP_IN_MS = 220;
export const SHEET_BACKDROP_OUT_MS = 180;

/** Reduced motion replaces slides/scales with a short in-place opacity fade. */
export const SHEET_REDUCED_FADE_IN_MS = 140;
export const SHEET_REDUCED_FADE_OUT_MS = 120;

/** Under reduced motion the sheet cross-fades instead of sliding; wait for that fade. */
export const SHEET_REDUCED_EXIT_MS = SHEET_REDUCED_FADE_OUT_MS + SHEET_EXIT_BUFFER_MS;

/** iOS-style drawer curve: fast start, long calm settle. */
export const SHEET_DRAWER_EASE = 'cubic-bezier(0.32, 0.72, 0, 1)';

/** Strong ease-out for the desktop dialog scale. */
export const SHEET_DIALOG_EASE = 'cubic-bezier(0.16, 1, 0.3, 1)';

/** At or above this width the sheet is a centered dialog (see app.css). */
export const SHEET_DESKTOP_BREAKPOINT_PX = 900;

/** Commit the dismiss once the sheet has travelled more than a quarter of its height. */
export const SHEET_DRAG_COMMIT_RATIO = 0.25;

/** Or once the downward release velocity exceeds 0.5 px/ms (a deliberate flick). */
export const SHEET_DRAG_COMMIT_VELOCITY = 0.5;

/** Movement before a touch/pointer gesture becomes a sheet drag. */
export const SHEET_DRAG_SLOP_PX = 6;

/** Spring-back duration after a cancelled drag. */
export const SHEET_DRAG_RETURN_MS = 350;

/**
 * WWDC23 mapping: damping ratio = 1 - bounce, so 0.9 is Apple bounce 0.10.
 * Near-critical: calm settle with only ~0.15% overshoot above the bottom edge.
 */
export const SHEET_DRAG_RETURN_DAMPING = 0.9;

/** How far the scrim dims when the sheet is pulled all the way down. */
export const SHEET_DRAG_SCRIM_FLOOR = 0.35;

export type SheetDragSample = { y: number; time: number };

export type SheetDragRelease = {
  /** How far down the sheet was pulled, in px. */
  offset: number;
  /** Release velocity in px/ms; positive is downward. */
  velocity: number;
  /** Sheet height in px, used for the 25% rule. */
  height: number;
};

export type SheetDragOutcome = 'dismiss' | 'cancel';

/**
 * Release decision: dismiss when dragged past 25% of the sheet height, or when
 * the downward velocity exceeds 0.5 px/ms. Everything else springs back.
 */
export function sheetDragOutcome({ offset, velocity, height }: SheetDragRelease): SheetDragOutcome {
  if (!Number.isFinite(offset) || !Number.isFinite(velocity) || !Number.isFinite(height) || height <= 0) {
    return 'cancel';
  }
  if (offset > height * SHEET_DRAG_COMMIT_RATIO) return 'dismiss';
  if (velocity > SHEET_DRAG_COMMIT_VELOCITY) return 'dismiss';
  return 'cancel';
}

/** Keep 1:1 tracking bounded so the sheet is never pulled above the top edge. */
export function clampSheetDrag(offset: number, height: number): number {
  if (!Number.isFinite(offset) || offset <= 0) return 0;
  if (!Number.isFinite(height) || height <= 0) return offset;
  return Math.min(offset, height);
}

/**
 * Velocity over the last ~100 ms of samples, in px/ms. The release sample is
 * appended by the caller, so a finger that pauses before lifting reports 0.
 */
export function sheetDragVelocity(samples: readonly SheetDragSample[]): number {
  if (samples.length < 2) return 0;
  const last = samples[samples.length - 1];
  if (!Number.isFinite(last.y) || !Number.isFinite(last.time)) return 0;

  let first = last;
  for (let index = samples.length - 1; index >= 0; index -= 1) {
    const sample = samples[index];
    if (!Number.isFinite(sample.y) || !Number.isFinite(sample.time)) return 0;
    if (last.time - sample.time > 100) break;
    first = sample;
  }

  const elapsed = last.time - first.time;
  if (!Number.isFinite(elapsed) || elapsed <= 0) return 0;
  const velocity = (last.y - first.y) / elapsed;
  return Number.isFinite(velocity) ? velocity : 0;
}

/** Drag is a mobile bottom-sheet gesture; the desktop dialog stays put. */
export function canDragSheet(viewportWidth: number, reducedMotion: boolean): boolean {
  if (reducedMotion) return false;
  if (!Number.isFinite(viewportWidth)) return false;
  return viewportWidth < SHEET_DESKTOP_BREAKPOINT_PX;
}

/** Scrim opacity (1 = full dim, floor = nearly dismissed) tied to drag progress. */
export function sheetScrimForOffset(offset: number, height: number): number {
  if (!Number.isFinite(offset) || offset <= 0) return 1;
  if (!Number.isFinite(height) || height <= 0) return SHEET_DRAG_SCRIM_FLOOR;
  const progress = Math.min(1, offset / height);
  return 1 - (1 - SHEET_DRAG_SCRIM_FLOOR) * progress;
}

/**
 * Velocity-scaled dismiss duration on the remaining travel, bounded between a
 * snappy floor and the CSS dismiss duration so the JS unmount never cuts it.
 */
export function sheetDismissDuration(velocity: number, remainingDistance: number): number {
  const speed = Number.isFinite(velocity) ? Math.max(0.6, velocity) : 0.6;
  const remaining = Number.isFinite(remainingDistance) ? Math.max(0, remainingDistance) : 0;
  const travel = remaining / speed;
  return Math.round(Math.min(SHEET_DISMISS_MS, Math.max(140, travel)));
}

export type SheetSpringOptions = {
  /** Current translateY in px (positive = below the resting position). */
  from: number;
  /** Resting translateY; the sheet returns to 0. */
  to?: number;
  /** Release velocity in px/ms; positive continues downward. */
  velocity?: number;
  durationMs?: number;
  dampingRatio?: number;
  fps?: number;
};

/**
 * Damped-spring keyframes for the cancelled-drag return. Starting from the
 * release velocity is what removes the seam between the finger and the spring.
 */
export function sheetSpringKeyframes({
  from,
  to = 0,
  velocity = 0,
  durationMs = SHEET_DRAG_RETURN_MS,
  dampingRatio = SHEET_DRAG_RETURN_DAMPING,
  fps = 60,
}: SheetSpringOptions): Keyframe[] {
  const start = Number.isFinite(from) ? from : 0;
  const target = Number.isFinite(to) ? to : 0;
  const duration = Number.isFinite(durationMs) && durationMs > 0 ? durationMs : SHEET_DRAG_RETURN_MS;
  const damping = Math.min(
    0.999,
    Math.max(0.1, Number.isFinite(dampingRatio) ? dampingRatio : SHEET_DRAG_RETURN_DAMPING)
  );
  const sampleRate = Number.isFinite(fps) && fps > 0 ? Math.min(120, Math.max(24, fps)) : 60;
  const initialVelocity = (Number.isFinite(velocity) ? velocity : 0) * 1000; // px/s
  const displacement = start - target;
  const omega = (2 * Math.PI) / (duration / 1000);
  const dampedOmega = omega * Math.sqrt(1 - damping * damping);
  const steps = Math.max(2, Math.round((duration / 1000) * sampleRate));
  const frames: Keyframe[] = [];

  for (let index = 0; index <= steps; index += 1) {
    const progress = index / steps;
    let offset = 0;
    if (index === steps) {
      offset = 0; // land exactly on the resting position
    } else {
      const seconds = progress * (duration / 1000);
      const envelope = Math.exp(-damping * omega * seconds);
      offset =
        envelope *
        (displacement * Math.cos(dampedOmega * seconds) +
          ((initialVelocity + damping * omega * displacement) / dampedOmega) *
            Math.sin(dampedOmega * seconds));
    }
    const y = target + offset;
    const rounded = Math.round(y * 100) / 100;
    frames.push({
      offset: progress,
      transform: `translateY(${Object.is(rounded, -0) ? 0 : rounded}px)`,
      easing: 'linear',
    });
  }

  return frames;
}
