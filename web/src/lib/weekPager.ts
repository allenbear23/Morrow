/**
 * Pure spring, gesture, and pager math for the week carousel.
 *
 * Offsets are in CSS pixels and are relative to the centre page:
 *   0            centre page at rest
 *   positive     track moved right, revealing the previous week
 *   negative     track moved left, revealing the next week
 *
 * Pointer velocity is expressed in px/ms (the unit browsers and WWDC sample
 * code use for flick thresholds). Spring velocity is px/s.
 */

export type WeekDirection = -1 | 0 | 1;
export type PageDirection = -1 | 1;

export type PointerSample = { x: number; t: number };
export type GestureIntent = 'pending' | 'horizontal' | 'vertical';

export type SpringConfig = { mass: number; stiffness: number; damping: number };
export type SpringState = { value: number; velocity: number };
export type SpringStep = SpringState & { done: boolean };

/** Apple-style snap: response 0.4s, bounce 0.10 (damping ratio 0.90). */
export const WEEK_SPRING_RESPONSE_S = 0.4;
export const WEEK_SPRING_BOUNCE = 0.1;
export const WEEK_SPRING_DAMPING_RATIO = 0.9;
export const WEEK_SPRING_MASS = 1;

/** Sub-pixel rest thresholds; both must be satisfied before a spring is done. */
export const WEEK_SPRING_REST_DISTANCE_PX = 0.5;
export const WEEK_SPRING_REST_VELOCITY_PX_S = 8;
export const WEEK_SPRING_MAX_DT_S = 0.064;
export const WEEK_SPRING_SUBSTEP_S = 1 / 240;

/**
 * Distance from the commit target (in px) at which the incoming week has
 * visually landed so the header and Mo can update without waiting for the
 * final sub-pixel velocity tail.
 */
export const WEEK_COMMIT_NEAR_PX = 4;

/** Momentum projection time used on release (WWDC carousel range 0.15–0.25s). */
export const WEEK_PROJECTION_MS = 200;
export const WEEK_COMMIT_RATIO = 0.5;
export const WEEK_FLICK_VELOCITY_PX_MS = 0.5;

/**
 * Non-adjacent week jumps (e.g. "回到本週" from five weeks away) cannot slide:
 * the three-slot track has no page for the outgoing week, so a slide would
 * flash an unrelated week. Fade/rise the new centre page instead.
 */
export const WEEK_JUMP_MS = 180;
export const WEEK_JUMP_EASING = 'cubic-bezier(0.32, 0.72, 0, 1)';

/** Horizontal intent lock: ~9px and a 1.2x dominance ratio. */
export const WEEK_INTENT_DISTANCE_PX = 9;
export const WEEK_INTENT_RATIO = 1.2;

/** Edge resistance is asymptotic and bounded to 28% of the viewport. */
export const WEEK_RUBBER_BAND_RATIO = 0.28;

/** Velocity is sampled over the most recent 100ms before release. */
export const WEEK_VELOCITY_WINDOW_MS = 100;

function finiteOr(value: number, fallback: number): number {
  return Number.isFinite(value) ? value : fallback;
}

/**
 * Converts Apple's response + damping-ratio vocabulary into mass-spring
 * constants (mass 1 by default): stiffness = (2π / response)²,
 * damping = 2 · ζ · √(k · m).
 */
export function weekSpringConfig(
  responseSeconds = WEEK_SPRING_RESPONSE_S,
  dampingRatio = WEEK_SPRING_DAMPING_RATIO,
  mass = WEEK_SPRING_MASS
): SpringConfig {
  const response =
    Number.isFinite(responseSeconds) && responseSeconds > 0 ? responseSeconds : WEEK_SPRING_RESPONSE_S;
  const zeta = Number.isFinite(dampingRatio) && dampingRatio > 0 ? dampingRatio : WEEK_SPRING_DAMPING_RATIO;
  const m = Number.isFinite(mass) && mass > 0 ? mass : WEEK_SPRING_MASS;
  const omega = (2 * Math.PI) / response;
  return {
    mass: m,
    stiffness: m * omega * omega,
    damping: 2 * zeta * m * omega,
  };
}

/**
 * One semi-implicit Euler spring step, internally substepped to 1/240s so a
 * long frame cannot destabilise the spring. Returns a new state; never mutates.
 */
export function stepSpring(
  state: SpringState,
  target: number,
  config: SpringConfig,
  dtSeconds: number
): SpringStep {
  const safeTarget = finiteOr(target, 0);
  const safeConfig =
    Number.isFinite(config.mass) && config.mass > 0 && Number.isFinite(config.stiffness) && Number.isFinite(config.damping)
      ? config
      : weekSpringConfig();
  let value = finiteOr(state.value, safeTarget);
  let velocity = finiteOr(state.velocity, 0);
  const dt = Math.min(Math.max(finiteOr(dtSeconds, 0), 0), WEEK_SPRING_MAX_DT_S);
  let remaining = dt;

  while (remaining > 0) {
    const h = Math.min(WEEK_SPRING_SUBSTEP_S, remaining);
    const acceleration =
      (-safeConfig.stiffness * (value - safeTarget) - safeConfig.damping * velocity) / safeConfig.mass;
    velocity += acceleration * h;
    value += velocity * h;
    remaining -= h;
  }

  const done =
    Math.abs(value - safeTarget) <= WEEK_SPRING_REST_DISTANCE_PX &&
    Math.abs(velocity) <= WEEK_SPRING_REST_VELOCITY_PX_S;

  return done
    ? { value: safeTarget, velocity: 0, done: true }
    : { value, velocity, done: false };
}

/**
 * Asymptotic rubber band: 1:1 at zero, then progressively resistant, always
 * bounded below `pageWidth * maxRatio` and preserving the sign of `raw`.
 */
export function rubberBand(raw: number, pageWidth: number, maxRatio = WEEK_RUBBER_BAND_RATIO): number {
  if (!Number.isFinite(raw) || !Number.isFinite(pageWidth) || pageWidth <= 0) return 0;
  const ratio = Number.isFinite(maxRatio) && maxRatio > 0 ? maxRatio : WEEK_RUBBER_BAND_RATIO;
  const max = pageWidth * ratio;
  if (max <= 0) return 0;
  return max * (1 - Math.exp(-Math.abs(raw) / max)) * Math.sign(raw);
}

/**
 * Maps a raw drag offset to the rendered offset.
 *
 * Interior weeks can reveal exactly one neighbouring page and clamp there (a
 * 3-slot track has no fourth page to reveal). Semester edges have no neighbour,
 * so the pull is rubber-banded instead of showing a phantom page.
 */
export function resistOffset(
  raw: number,
  pageWidth: number,
  hasPrev: boolean,
  hasNext: boolean,
  maxRatio = WEEK_RUBBER_BAND_RATIO
): number {
  if (!Number.isFinite(raw) || !Number.isFinite(pageWidth) || pageWidth <= 0) return 0;
  if (raw > 0) {
    if (!hasPrev) return rubberBand(raw, pageWidth, maxRatio);
    return Math.min(raw, pageWidth);
  }
  if (raw < 0) {
    if (!hasNext) return rubberBand(raw, pageWidth, maxRatio);
    return Math.max(raw, -pageWidth);
  }
  return 0;
}

/** Positive offsets/velocities mean "reveal previous" (-1); negative mean next (+1). */
export function weekDirectionFromOffset(value: number): WeekDirection {
  if (!Number.isFinite(value) || value === 0) return 0;
  return value > 0 ? -1 : 1;
}

/** Momentum projection: offset + velocity · projectionTime. */
export function projectOffset(
  offset: number,
  velocityPxPerMs: number,
  projectionMs = WEEK_PROJECTION_MS
): number {
  const safeOffset = finiteOr(offset, 0);
  const velocity = finiteOr(velocityPxPerMs, 0);
  const time = Number.isFinite(projectionMs) && projectionMs >= 0 ? projectionMs : WEEK_PROJECTION_MS;
  return safeOffset + velocity * time;
}

export type ReleaseInput = {
  offset: number;
  velocity: number;
  pageWidth: number;
  hasPrev: boolean;
  hasNext: boolean;
  projectionMs?: number;
  commitRatio?: number;
  flickVelocity?: number;
};

export type ReleaseDecision = { direction: WeekDirection; targetOffset: number };

/**
 * Decides whether a release commits one page, using the projected resting
 * position and the velocity sign. A flick that opposes the current offset
 * cancels a distance-based commit instead of throwing the pager backwards.
 */
export function decideRelease(input: ReleaseInput): ReleaseDecision {
  const { offset, velocity, pageWidth, hasPrev, hasNext } = input;
  if (!Number.isFinite(offset) || !Number.isFinite(velocity) || !Number.isFinite(pageWidth) || pageWidth <= 0) {
    return { direction: 0, targetOffset: 0 };
  }

  const projectionMs = input.projectionMs ?? WEEK_PROJECTION_MS;
  const commitRatio = input.commitRatio ?? WEEK_COMMIT_RATIO;
  const flickVelocity = input.flickVelocity ?? WEEK_FLICK_VELOCITY_PX_MS;

  const projected = projectOffset(offset, velocity, projectionMs);
  const projectedDir = weekDirectionFromOffset(projected);
  const velocityDir = weekDirectionFromOffset(velocity);

  const flick =
    Math.abs(velocity) >= flickVelocity && velocityDir !== 0 && velocityDir === projectedDir;
  const distance =
    Math.abs(projected) >= pageWidth * commitRatio && projectedDir !== 0;

  let direction: WeekDirection = flick ? velocityDir : distance ? projectedDir : 0;
  if (direction === -1 && !hasPrev) direction = 0;
  if (direction === 1 && !hasNext) direction = 0;

  return {
    direction,
    targetOffset: direction === 0 ? 0 : direction === -1 ? pageWidth : -pageWidth,
  };
}

/** Resolves the first 8–10px of a drag into a confident horizontal/vertical lock. */
export function resolveGestureIntent(
  dx: number,
  dy: number,
  threshold = WEEK_INTENT_DISTANCE_PX,
  ratio = WEEK_INTENT_RATIO
): GestureIntent {
  const x = Math.abs(finiteOr(dx, 0));
  const y = Math.abs(finiteOr(dy, 0));
  const min = Number.isFinite(threshold) && threshold > 0 ? threshold : WEEK_INTENT_DISTANCE_PX;
  const dominance = Number.isFinite(ratio) && ratio > 0 ? ratio : WEEK_INTENT_RATIO;

  if (x >= min && x > y * dominance) return 'horizontal';
  if (y >= min && y >= x) return 'vertical';
  return 'pending';
}

/**
 * Start offset for an arrow/return-driven enter animation.
 *
 * At rest this is the full page width on the incoming side. If an animation is
 * already mid-flight and the window advances exactly one week, slide the
 * offset with the window (offset + direction * pageWidth) so the pages keep
 * their on-screen positions; when that would need a fourth slot (continuing
 * further outward), keep the live offset so the track never jumps. Multi-week
 * jumps (back to the current week) always start a fresh full-page slide.
 */
export function resolveEnterStart(
  previousOffset: number,
  previousWeek: number,
  nextWeek: number,
  direction: PageDirection,
  pageWidth: number
): number {
  if (!Number.isFinite(pageWidth) || pageWidth <= 0) return 0;
  const offset = finiteOr(previousOffset, 0);
  const step = nextWeek - previousWeek;
  if (Math.abs(step) !== 1) return direction * pageWidth;
  if (Math.abs(offset) <= 0.5) return direction * pageWidth;
  const shifted = offset + direction * pageWidth;
  if (Math.abs(shifted) <= pageWidth) return shifted;
  // Continuing in the same direction would need a 4th page; keep the live
  // presentation offset so the track never jumps back to a fixed start.
  return Math.max(-pageWidth, Math.min(pageWidth, offset));
}

/** Target offset for a committed swipe: next moves the track left, previous right. */
export function commitTargetOffset(direction: PageDirection, pageWidth: number): number {
  if (!Number.isFinite(pageWidth) || pageWidth <= 0) return 0;
  return direction === 1 ? -pageWidth : pageWidth;
}

/** Clamps a presentation offset to the three-slot track (no phantom gaps). */
export function clampOffset(offset: number, pageWidth: number): number {
  if (!Number.isFinite(offset) || !Number.isFinite(pageWidth) || pageWidth <= 0) return 0;
  return Math.min(pageWidth, Math.max(-pageWidth, offset));
}

/** True once the settling spring is within `thresholdPx` of its commit target. */
export function isNearCommitTarget(
  value: number,
  target: number,
  thresholdPx = WEEK_COMMIT_NEAR_PX
): boolean {
  if (!Number.isFinite(value) || !Number.isFinite(target)) return false;
  const threshold = Number.isFinite(thresholdPx) && thresholdPx >= 0 ? thresholdPx : WEEK_COMMIT_NEAR_PX;
  return Math.abs(value - target) <= threshold;
}

/**
 * Translates a pre-commit track offset into the post-commit centred slot so
 * committing slightly before full velocity rest never causes a visual snap.
 */
export function recenterResidualOffset(
  offset: number,
  direction: PageDirection,
  pageWidth: number
): number {
  if (!Number.isFinite(offset) || !Number.isFinite(pageWidth) || pageWidth <= 0) return 0;
  return clampOffset(offset - commitTargetOffset(direction, pageWidth), pageWidth);
}

/**
 * Adds a pointer sample and discards samples older than `windowMs` relative to
 * the new sample. Holding still before release therefore yields zero velocity.
 */
export function addVelocitySample(
  samples: PointerSample[],
  sample: PointerSample,
  windowMs = WEEK_VELOCITY_WINDOW_MS
): PointerSample[] {
  if (!Number.isFinite(sample.x) || !Number.isFinite(sample.t)) return samples;
  const window = Number.isFinite(windowMs) && windowMs > 0 ? windowMs : WEEK_VELOCITY_WINDOW_MS;
  const cutoff = sample.t - window;
  const next = samples.filter((s) => s.t >= cutoff && s.t <= sample.t);
  next.push(sample);
  return next.slice(-12);
}

/** Velocity (px/ms) across the retained sample window. */
export function pointerVelocity(samples: PointerSample[]): number {
  if (!Array.isArray(samples) || samples.length < 2) return 0;
  const first = samples[0];
  const last = samples[samples.length - 1];
  const dt = last.t - first.t;
  if (!(dt > 0)) return 0;
  return (last.x - first.x) / dt;
}
