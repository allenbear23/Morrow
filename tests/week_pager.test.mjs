import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  WEEK_COMMIT_RATIO,
  WEEK_FLICK_VELOCITY_PX_MS,
  WEEK_INTENT_DISTANCE_PX,
  WEEK_INTENT_RATIO,
  WEEK_PROJECTION_MS,
  WEEK_RUBBER_BAND_RATIO,
  WEEK_SPRING_BOUNCE,
  WEEK_SPRING_DAMPING_RATIO,
  WEEK_SPRING_RESPONSE_S,
  WEEK_VELOCITY_WINDOW_MS,
  addVelocitySample,
  clampOffset,
  commitTargetOffset,
  decideRelease,
  pointerVelocity,
  projectOffset,
  resistOffset,
  resolveEnterStart,
  resolveGestureIntent,
  rubberBand,
  stepSpring,
  weekDirectionFromOffset,
  weekSpringConfig,
} from '../web/src/lib/weekPager.ts';

describe('week spring', () => {
  it('derives a 0.4s-response, 0.10-bounce (damping 0.9) mass-spring', () => {
    assert.equal(WEEK_SPRING_RESPONSE_S, 0.4);
    assert.equal(WEEK_SPRING_BOUNCE, 0.1);
    assert.equal(WEEK_SPRING_DAMPING_RATIO, 0.9);

    const config = weekSpringConfig();
    const omega = (2 * Math.PI) / WEEK_SPRING_RESPONSE_S;
    assert.equal(config.mass, 1);
    assert.ok(Math.abs(config.stiffness - omega * omega) < 1e-9);
    assert.ok(Math.abs(config.damping - 2 * 0.9 * omega) < 1e-9);
    const dampingRatio = config.damping / (2 * Math.sqrt(config.stiffness * config.mass));
    assert.ok(Math.abs(dampingRatio - 0.9) < 1e-9);
  });

  it('falls back to sane constants for invalid config input', () => {
    assert.deepEqual(weekSpringConfig(0, -1, 0), weekSpringConfig());
  });

  it('converges to the target with zero velocity and reports done', () => {
    const config = weekSpringConfig();
    let state = { value: 0, velocity: 0 };
    let step = null;
    for (let i = 0; i < 240; i += 1) {
      step = stepSpring(state, 800, config, 1 / 60);
      state = { value: step.value, velocity: step.velocity };
      if (step.done) break;
    }
    assert.ok(step?.done, 'spring settles within 4 seconds');
    assert.equal(state.value, 800);
    assert.equal(state.velocity, 0);
  });

  it('settles calmly without a cheap bouncy overshoot', () => {
    const config = weekSpringConfig();
    let state = { value: 0, velocity: 0 };
    let minValue = 0;
    let maxValue = 0;
    let frames = 0;
    for (let i = 0; i < 240; i += 1) {
      const step = stepSpring(state, 100, config, 1 / 60);
      state = { value: step.value, velocity: step.velocity };
      frames = i + 1;
      minValue = Math.min(minValue, state.value);
      maxValue = Math.max(maxValue, state.value);
      if (step.done) break;
    }
    assert.ok(Math.abs(state.value - 100) < 0.5);
    assert.ok(minValue >= 0, 'from rest the spring approaches from one side');
    assert.ok(maxValue <= 100.5, 'damping 0.9 never rebounds visibly past the target');
    assert.ok(frames <= 36, 'snap lands in roughly 0.4–0.6s, not a lingering wobble');
  });

  it('hands off initial velocity into the spring', () => {
    const config = weekSpringConfig();
    const dt = 1 / 60;
    const still = stepSpring({ value: 0, velocity: 0 }, 100, config, dt);
    const moving = stepSpring({ value: 0, velocity: 1200 }, 100, config, dt);
    assert.ok(moving.value > still.value, 'positive initial velocity advances faster');
    assert.ok(moving.velocity > still.velocity);

    const reversed = stepSpring({ value: 0, velocity: -1200 }, 100, config, dt);
    assert.ok(reversed.value < still.value, 'negative initial velocity first moves away');
  });

  it('does not settle early when crossing the target at speed', () => {
    const config = weekSpringConfig();
    const step = stepSpring({ value: 100, velocity: 2000 }, 100, config, 1 / 60);
    assert.equal(step.done, false);
    assert.ok(step.value > 100);
  });

  it('returns a new state and clamps huge frame times', () => {
    const config = weekSpringConfig();
    const state = { value: 0, velocity: 0 };
    const a = stepSpring(state, 300, config, 10);
    const b = stepSpring(state, 300, config, 0.064);
    assert.deepEqual(state, { value: 0, velocity: 0 });
    assert.ok(Number.isFinite(a.value));
    assert.ok(Math.abs(a.value - b.value) < 1e-9);
    assert.deepEqual(stepSpring({ value: 50, velocity: 0 }, 50, config, 0), {
      value: 50,
      velocity: 0,
      done: true,
    });
  });

  it('uses a 240Hz internal substep so large steps stay stable', () => {
    const config = weekSpringConfig();
    const one = stepSpring({ value: 0, velocity: 0 }, 500, config, 1 / 60);
    const four = [0, 1, 2, 3].reduce(
      (state) => stepSpring(state, 500, config, 1 / 240),
      { value: 0, velocity: 0 }
    );
    assert.ok(Math.abs(one.value - four.value) < 1e-6);
    assert.ok(Math.abs(one.velocity - four.velocity) < 1e-3);
  });
});

describe('momentum projection and release decisions', () => {
  it('projects momentum over 200ms', () => {
    assert.equal(WEEK_PROJECTION_MS, 200);
    assert.equal(projectOffset(40, 0.5), 140);
    assert.equal(projectOffset(-40, -0.5), -140);
    assert.equal(projectOffset(40, 0, 1000), 40);
    assert.equal(projectOffset(40, Number.NaN), 40);
  });

  it('commits at 50% of the page width in either direction', () => {
    const base = { velocity: 0, pageWidth: 300, hasPrev: true, hasNext: true };
    assert.equal(WEEK_COMMIT_RATIO, 0.5);
    assert.deepEqual(decideRelease({ ...base, offset: 150 }), { direction: -1, targetOffset: 300 });
    assert.deepEqual(decideRelease({ ...base, offset: -150 }), { direction: 1, targetOffset: -300 });
    assert.deepEqual(decideRelease({ ...base, offset: 149 }), { direction: 0, targetOffset: 0 });
    assert.deepEqual(decideRelease({ ...base, offset: -149 }), { direction: 0, targetOffset: 0 });
  });

  it('uses projection + distance (a slow drift crosses 50% with less raw drag)', () => {
    const base = { pageWidth: 300, hasPrev: true, hasNext: true };
    // 140px + 0.1 px/ms * 200ms = 160px ≥ 150px.
    assert.deepEqual(decideRelease({ ...base, offset: 140, velocity: 0.1 }), {
      direction: -1,
      targetOffset: 300,
    });
    assert.deepEqual(decideRelease({ ...base, offset: -140, velocity: -0.1 }), {
      direction: 1,
      targetOffset: -300,
    });
    assert.equal(decideRelease({ ...base, offset: 140, velocity: -0.1 }).direction, 0);
  });

  it('commits a fast flick above 0.5 px/ms in either direction', () => {
    const base = { pageWidth: 300, hasPrev: true, hasNext: true };
    assert.equal(WEEK_FLICK_VELOCITY_PX_MS, 0.5);
    assert.deepEqual(decideRelease({ ...base, offset: 20, velocity: 0.6 }), {
      direction: -1,
      targetOffset: 300,
    });
    assert.deepEqual(decideRelease({ ...base, offset: -20, velocity: -0.6 }), {
      direction: 1,
      targetOffset: -300,
    });
    // Exactly at the threshold commits.
    assert.deepEqual(decideRelease({ ...base, offset: 20, velocity: 0.5 }), {
      direction: -1,
      targetOffset: 300,
    });
    assert.deepEqual(decideRelease({ ...base, offset: -20, velocity: -0.5 }), {
      direction: 1,
      targetOffset: -300,
    });
    // Just below the threshold from near zero does not.
    assert.equal(decideRelease({ ...base, offset: 20, velocity: 0.49 }).direction, 0);
    assert.equal(decideRelease({ ...base, offset: -20, velocity: -0.49 }).direction, 0);
  });

  it('cancels a distance commit when the release flicks the opposite way', () => {
    const base = { pageWidth: 300, hasPrev: true, hasNext: true };
    // 60% dragged toward previous, then a 0.8 px/ms flick back toward next.
    assert.equal(decideRelease({ ...base, offset: 180, velocity: -0.8 }).direction, 0);
    assert.equal(decideRelease({ ...base, offset: -180, velocity: 0.8 }).direction, 0);
    // A mild deceleration that still projects past 50% keeps the commit.
    assert.equal(decideRelease({ ...base, offset: 180, velocity: -0.1 }).direction, -1);
    assert.equal(decideRelease({ ...base, offset: -180, velocity: 0.1 }).direction, 1);
  });

  it('decides by velocity sign rather than position alone', () => {
    const base = { pageWidth: 300, hasPrev: true, hasNext: true };
    // Tiny offset, strong flick to the right → previous page.
    assert.equal(decideRelease({ ...base, offset: 10, velocity: 0.8 }).direction, -1);
    // Tiny offset, strong flick to the left → next page.
    assert.equal(decideRelease({ ...base, offset: -10, velocity: -0.8 }).direction, 1);
    // Reversed drag flick: a leftward flick after pulling right commits next.
    assert.equal(decideRelease({ ...base, offset: 20, velocity: -0.6 }).direction, 1);
    assert.equal(decideRelease({ ...base, offset: -20, velocity: 0.6 }).direction, -1);
  });

  it('never commits at semester boundaries', () => {
    const base = { pageWidth: 300, velocity: 0 };
    assert.deepEqual(
      decideRelease({ ...base, offset: 200, hasPrev: false, hasNext: true }),
      { direction: 0, targetOffset: 0 }
    );
    assert.deepEqual(
      decideRelease({ ...base, offset: -200, hasPrev: true, hasNext: false }),
      { direction: 0, targetOffset: 0 }
    );
    assert.equal(
      decideRelease({ ...base, offset: 200, velocity: 0.9, hasPrev: false, hasNext: true }).direction,
      0
    );
    assert.equal(
      decideRelease({ ...base, offset: -200, velocity: -0.9, hasPrev: true, hasNext: false }).direction,
      0
    );
    // The available direction still commits at an edge.
    assert.equal(
      decideRelease({ ...base, offset: -200, velocity: 0, hasPrev: false, hasNext: true }).direction,
      1
    );
    assert.equal(
      decideRelease({ ...base, offset: 200, velocity: 0, hasPrev: true, hasNext: false }).direction,
      -1
    );
  });

  it('handles zero width and non-finite input safely', () => {
    assert.deepEqual(decideRelease({ offset: 100, velocity: 1, pageWidth: 0, hasPrev: true, hasNext: true }), {
      direction: 0,
      targetOffset: 0,
    });
    assert.deepEqual(
      decideRelease({ offset: Number.NaN, velocity: 1, pageWidth: 300, hasPrev: true, hasNext: true }),
      { direction: 0, targetOffset: 0 }
    );
  });

  it('maps offset sign to week direction and commit targets', () => {
    assert.equal(weekDirectionFromOffset(10), -1);
    assert.equal(weekDirectionFromOffset(-10), 1);
    assert.equal(weekDirectionFromOffset(0), 0);
    assert.equal(weekDirectionFromOffset(Number.NaN), 0);
    assert.equal(commitTargetOffset(1, 300), -300);
    assert.equal(commitTargetOffset(-1, 300), 300);
    assert.equal(commitTargetOffset(1, 0), 0);
  });
});

describe('horizontal intent lock', () => {
  it('requires ~9px of travel before locking', () => {
    assert.equal(WEEK_INTENT_DISTANCE_PX, 9);
    assert.equal(resolveGestureIntent(0, 0), 'pending');
    assert.equal(resolveGestureIntent(5, 0), 'pending');
    assert.equal(resolveGestureIntent(-8, 0), 'pending');
    assert.equal(resolveGestureIntent(9, 0), 'horizontal');
    assert.equal(resolveGestureIntent(-9, 0), 'horizontal');
  });

  it('requires horizontal movement to dominate by 1.2x', () => {
    assert.equal(WEEK_INTENT_RATIO, 1.2);
    assert.equal(resolveGestureIntent(10, 5), 'horizontal');
    assert.equal(resolveGestureIntent(-20, 10), 'horizontal');
    assert.equal(resolveGestureIntent(12, 10), 'pending');
    assert.equal(resolveGestureIntent(10, 9), 'pending');
    assert.equal(resolveGestureIntent(13, 10), 'horizontal');
    assert.equal(resolveGestureIntent(10, 10), 'vertical');
  });

  it('abandons to vertical when the drag is predominantly vertical', () => {
    assert.equal(resolveGestureIntent(5, 10), 'vertical');
    assert.equal(resolveGestureIntent(5, 20), 'vertical');
    assert.equal(resolveGestureIntent(0, -9), 'vertical');
    assert.equal(resolveGestureIntent(-10, 30), 'vertical');
    assert.equal(resolveGestureIntent(Number.NaN, 20), 'vertical');
  });
});

describe('rubber band and edge clamping', () => {
  it('is bounded by 28% of the viewport on both sides', () => {
    assert.equal(WEEK_RUBBER_BAND_RATIO, 0.28);
    const width = 300;
    const max = width * 0.28;
    for (const raw of [1, 10, 100, 1000, 1e6]) {
      const positive = rubberBand(raw, width);
      const negative = rubberBand(-raw, width);
      assert.ok(positive > 0 && positive <= max, `${raw} stays within max`);
      assert.ok(negative < 0 && negative >= -max, `-${raw} stays within max`);
      assert.equal(negative, -positive, 'odd symmetry preserves sign');
    }
  });

  it('is asymptotic: further pulls yield progressively less extra travel', () => {
    const width = 300;
    assert.equal(rubberBand(0, width), 0);
    const a = rubberBand(100, width);
    const b = rubberBand(200, width);
    const c = rubberBand(400, width);
    assert.ok(a < b && b < c);
    assert.ok(b - a > c - b, 'increments shrink');
    assert.ok(rubberBand(50, width) < 50, 'resists before 1:1');
    // Near-zero pull tracks almost 1:1 (derivative 1 at the origin).
    assert.ok(Math.abs(rubberBand(0.01, width) - 0.01) < 1e-3);
    assert.ok(Math.abs(rubberBand(1e9, width) - width * 0.28) < 1e-6);
  });

  it('returns zero for zero/invalid dimensions', () => {
    assert.equal(rubberBand(100, 0), 0);
    assert.equal(rubberBand(100, -300), 0);
    assert.equal(rubberBand(Number.NaN, 300), 0);
    assert.equal(rubberBand(Number.POSITIVE_INFINITY, 300), 0);
    assert.equal(resistOffset(100, 0, true, true), 0);
    assert.equal(resistOffset(Number.NaN, 300, true, true), 0);
  });

  it('tracks 1:1 inside an adjacent page and clamps at ±pageWidth', () => {
    assert.equal(resistOffset(0, 300, true, true), 0);
    assert.equal(resistOffset(120, 300, true, true), 120);
    assert.equal(resistOffset(-120, 300, true, true), -120);
    assert.equal(resistOffset(300, 300, true, true), 300);
    assert.equal(resistOffset(-300, 300, true, true), -300);
    assert.equal(resistOffset(500, 300, true, true), 300);
    assert.equal(resistOffset(-500, 300, true, true), -300);
    assert.equal(resistOffset(-120, 300, false, true), -120, 'next page still tracks at week 1');
    assert.equal(resistOffset(-500, 300, false, true), -300, 'next page clamps at week 1');
  });

  it('rubber-bands at semester boundaries instead of showing a phantom page', () => {
    const width = 300;
    const max = width * 0.28;
    // Week 1: pulling right (previous) is resisted; pulling left (next) is 1:1.
    const startPull = resistOffset(400, width, false, true);
    assert.ok(startPull > 0 && startPull < max);
    assert.equal(startPull, rubberBand(400, width));
    assert.equal(resistOffset(-200, width, false, true), -200);

    // Final week: pulling left (next) is resisted; pulling right (previous) is 1:1.
    const endPull = resistOffset(-400, width, true, false);
    assert.ok(endPull < 0 && endPull > -max);
    assert.equal(endPull, rubberBand(-400, width));
    assert.equal(resistOffset(200, width, true, false), 200);

    // Outside the ±pageWidth window, everything is clamped.
    assert.equal(resistOffset(1000, width, true, true), width);
    assert.equal(resistOffset(-1000, width, true, true), -width);
  });

  it('clamps rendered presentation offsets to the three-slot track', () => {
    assert.equal(clampOffset(0, 300), 0);
    assert.equal(clampOffset(450, 300), 300);
    assert.equal(clampOffset(-450, 300), -300);
    assert.equal(clampOffset(120, 300), 120);
    assert.equal(clampOffset(120, 0), 0);
  });
});

describe('pointer velocity sampling', () => {
  it('samples over the most recent 100ms', () => {
    assert.equal(WEEK_VELOCITY_WINDOW_MS, 100);
    let samples = [];
    samples = addVelocitySample(samples, { x: 0, t: 0 });
    samples = addVelocitySample(samples, { x: 10, t: 20 });
    samples = addVelocitySample(samples, { x: 30, t: 40 });
    assert.equal(pointerVelocity(samples), 30 / 40);
    assert.ok(samples.length === 3);

    // A sample 150ms later drops everything older than 100ms before it.
    samples = addVelocitySample(samples, { x: 30, t: 200 });
    assert.equal(samples.length, 1);
    assert.equal(pointerVelocity(samples), 0);
  });

  it('reports negative velocity for right-to-left motion', () => {
    let samples = [];
    samples = addVelocitySample(samples, { x: 100, t: 1000 });
    samples = addVelocitySample(samples, { x: 40, t: 1100 });
    assert.ok(Math.abs(pointerVelocity(samples) - -0.6) < 1e-9);
  });

  it('holding still before release decays velocity to zero', () => {
    let samples = [];
    samples = addVelocitySample(samples, { x: 0, t: 0 });
    samples = addVelocitySample(samples, { x: 80, t: 60 });
    assert.ok(pointerVelocity(samples) > 1);
    samples = addVelocitySample(samples, { x: 80, t: 160 });
    samples = addVelocitySample(samples, { x: 80, t: 180 });
    assert.equal(pointerVelocity(samples), 0);
  });

  it('handles sparse, zero-dt and invalid samples', () => {
    assert.equal(pointerVelocity([]), 0);
    assert.equal(pointerVelocity([{ x: 1, t: 1 }]), 0);
    assert.equal(pointerVelocity([{ x: 0, t: 5 }, { x: 10, t: 5 }]), 0);
    assert.equal(pointerVelocity([{ x: 0, t: 10 }, { x: 10, t: 0 }]), 0);
    let samples = [];
    samples = addVelocitySample(samples, { x: Number.NaN, t: 0 });
    assert.equal(samples.length, 0);
  });
});

describe('enter animation start offset', () => {
  it('starts at ±pageWidth from rest for arrow/return navigation', () => {
    // direction +1 (next) starts at +width: old week visible, new enters right.
    assert.equal(resolveEnterStart(0, 5, 6, 1, 300), 300);
    // direction -1 (previous) starts at -width: new enters from the left.
    assert.equal(resolveEnterStart(0, 5, 4, -1, 300), -300);
  });

  it('slides the offset with the window on a rapid tap', () => {
    // Reversing mid-enter slides the window by one week: the page that was
    // partially visible stays in the same screen position.
    assert.equal(resolveEnterStart(120, 5, 4, -1, 300), -180);
    assert.equal(resolveEnterStart(-120, 5, 6, 1, 300), 180);
    // A second tap in the same direction would need a 4th page; keep the live
    // offset (no transform jump) rather than restarting at ±width.
    assert.equal(resolveEnterStart(120, 5, 6, 1, 300), 120);
    assert.equal(resolveEnterStart(-120, 5, 4, -1, 300), -120);
  });

  it('falls back to a fresh page slide at rest, at the endpoints and for multi-week jumps', () => {
    assert.equal(resolveEnterStart(300, 5, 6, 1, 300), 300);
    assert.equal(resolveEnterStart(-300, 5, 4, -1, 300), -300);
    assert.equal(resolveEnterStart(0.4, 5, 6, 1, 300), 300);
    // Reversing exactly at the far endpoint lands on the visible page instantly.
    assert.equal(resolveEnterStart(300, 5, 4, -1, 300), 0);
    assert.equal(resolveEnterStart(-300, 5, 6, 1, 300), 0);
    // Returning to the current week across several weeks is a fresh slide.
    assert.equal(resolveEnterStart(120, 10, 5, -1, 300), -300);
    assert.equal(resolveEnterStart(120, 2, 9, 1, 300), 300);
    // Unmeasured viewport never produces a translation.
    assert.equal(resolveEnterStart(120, 5, 6, 1, 0), 0);
  });
});
