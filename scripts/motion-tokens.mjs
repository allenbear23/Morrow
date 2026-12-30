#!/usr/bin/env node
/**
 * Morrow motion tokens — Apple HIG Motion + WWDC23 "Animate with springs".
 *
 * Apple's WWDC23 session "Animate with springs" presents three presets:
 *   .smooth — duration 0.5, bounce 0    (default; no bounce)
 *   .snappy — duration 0.5, bounce 0.15 (navigation / momentum transitions)
 *   .bouncy — duration 0.5, bounce 0.3  (playful; deliberately not used here)
 *
 * Apple HIG Motion guidance: start with bounce 0, reserve a little bounce for
 * momentum-driven gestures, and keep bounce <= 0.15, no gratuitous bounce
 * (bounce beyond ~0.4 reads as cartoonish). The tokens below stay conservative.
 *
 * Physics (mass m = 1), per WWDC23 "Animate with springs":
 *   stiffness k = (2π / duration)^2
 *   damping ratio ζ = 1 - bounce (bounce >= 0)
 *   ω0 = sqrt(k) = 2π / duration
 *   x'' + 2 ζ ω0 x' + ω0^2 x = ω0^2,  x(0) = 0, x'(0) = 0
 *
 * Step response x(t) from rest to 1:
 *   ζ = 1 (critically damped):
 *     x(t) = 1 - (1 + ω0 t) e^(-ω0 t)
 *   ζ < 1 (underdamped), ωd = ω0 √(1 - ζ²):
 *     x(t) = 1 - e^(-ζ ω0 t) [cos(ωd t) + ζ/√(1 - ζ²) sin(ωd t)]
 *
 * The response is sampled over [0, settlingDuration] where both position and
 * velocity have settled within tolerance (|x(t) - 1| <= 1e-4 and |v(t)| <= 1e-3),
 * matching Apple SwiftUI's Spring settling semantics (~1.8-2.1x perceptual
 * duration). Sampling through physical settling preserves the subtle overshoot
 * peak of underdamped springs (bounce > 0) and distinguishes critically damped
 * presets of different stiffness, with a negligible (< 0.01%) final clamp to 1.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

/** Apple WWDC23 spring presets, tuned for Morrow (all bounce <= 0.15). */
export const APPLE_SPRINGS = {
  // WWDC23 "smooth": duration 0.5, bounce 0.
  smooth: { duration: 0.5, bounce: 0 },
  // Near WWDC23 "snappy" (0.5 / 0.15), tightened to 0.35 / 0.12 for UI navigation.
  snappy: { duration: 0.35, bounce: 0.12 },
  // Short critically damped press feedback: duration 0.22, bounce 0.
  press: { duration: 0.22, bounce: 0 },
};

/** Physical rest tolerances used to derive each spring's settling horizon. */
export const SPRING_SETTLE_EPSILON = 0.0001;
export const SPRING_SETTLE_VELOCITY = 0.001;

function resolvePreset(preset) {
  if (typeof preset === 'string') {
    if (!Object.prototype.hasOwnProperty.call(APPLE_SPRINGS, preset)) {
      throw new RangeError(`Unknown spring preset: ${preset}`);
    }
    return APPLE_SPRINGS[preset];
  }
  if (
    preset &&
    typeof preset === 'object' &&
    typeof preset.duration === 'number' &&
    typeof preset.bounce === 'number'
  ) {
    return preset;
  }
  throw new TypeError('preset must be a known preset name or { duration, bounce }');
}

function validateSpring({ duration, bounce }) {
  if (!Number.isFinite(duration) || duration <= 0) {
    throw new RangeError(`Spring duration must be a positive finite number, got ${duration}`);
  }
  if (!Number.isFinite(bounce) || bounce < 0 || bounce >= 1) {
    throw new RangeError(`Spring bounce must be in [0, 1), got ${bounce}`);
  }
}

/** Raw (unnormalized) spring step position and velocity from rest at time t. */
function stepState({ duration, bounce }, t) {
  const omega0 = (2 * Math.PI) / duration;
  const zeta = 1 - bounce;

  if (zeta === 1) {
    // Critically damped (bounce 0).
    const x = omega0 * t;
    const exp = Math.exp(-x);
    return {
      position: 1 - (1 + x) * exp,
      velocity: omega0 * x * exp,
    };
  }

  // Underdamped (bounce > 0).
  const sqrtTerm = Math.sqrt(1 - zeta * zeta);
  const omegaD = omega0 * sqrtTerm;
  const exp = Math.exp(-zeta * omega0 * t);
  const cos = Math.cos(omegaD * t);
  const sin = Math.sin(omegaD * t);
  return {
    position: 1 - exp * (cos + (zeta / sqrtTerm) * sin),
    velocity: (omega0 / sqrtTerm) * exp * sin,
  };
}

/**
 * Physical settling duration (seconds) at which the spring stays within
 * SPRING_SETTLE_EPSILON of 1 and SPRING_SETTLE_VELOCITY of rest.
 *
 * Because velocity scales with ω0 = 2π / duration, stiffer (shorter) critically
 * damped presets settle over a slightly larger multiple of perceptual duration,
 * giving each preset its true physical curve instead of a scale-invariant copy.
 *
 * @param {string | { duration: number, bounce: number }} preset
 * @returns {number}
 */
export function springSettlingDuration(preset) {
  const spring = resolvePreset(preset);
  validateSpring(spring);

  const dt = 0.001;
  const zeta = 1 - spring.bounce;
  const maxT = Math.max((spring.duration * 6) / zeta, 3.0);
  let settled = spring.duration;
  for (let t = 0; t <= maxT; t += dt) {
    const { position, velocity } = stepState(spring, t);
    if (
      Math.abs(position - 1) > SPRING_SETTLE_EPSILON ||
      Math.abs(velocity) > SPRING_SETTLE_VELOCITY
    ) {
      settled = t + dt;
    }
  }
  return Math.round(settled * 1000) / 1000;
}

function formatValue(value) {
  const fixed = value.toFixed(5);
  return fixed === '-0.00000' ? '0.00000' : fixed;
}

/**
 * Build a CSS `linear(...)` easing approximation of a WWDC23 spring.
 * Deterministic: fixed 5-decimal formatting, >= 32 samples, first 0, last 1.
 *
 * @param {string | { duration: number, bounce: number }} preset
 * @param {number} [samples=32]
 * @returns {string}
 */
export function springLinearEasing(preset, samples = 32) {
  const spring = resolvePreset(preset);
  validateSpring(spring);
  if (!Number.isInteger(samples) || samples < 32) {
    throw new RangeError(`samples must be an integer >= 32, got ${samples}`);
  }

  const horizon = springSettlingDuration(spring);
  const values = [];
  for (let i = 0; i < samples; i += 1) {
    if (i === 0) {
      values.push(0);
    } else if (i === samples - 1) {
      values.push(1);
    } else {
      const t = (horizon * i) / (samples - 1);
      values.push(stepState(spring, t).position);
    }
  }

  return `linear(${values.map(formatValue).join(', ')})`;
}

/**
 * The six CSS custom-property declarations for the spring tokens, formatted as
 * they appear in web/src/styles/foundation.css `:root`.
 *
 * @returns {string}
 */
export function motionCssTokens() {
  const lines = [];
  for (const name of ['smooth', 'snappy', 'press']) {
    const preset = APPLE_SPRINGS[name];
    lines.push(`  --spring-${name}: ${springLinearEasing(preset)};`);
    lines.push(`  --spring-${name}-duration: ${springSettlingDuration(preset)}s;`);
  }
  return lines.join('\n');
}

/** Sync the generated spring tokens into web/src/styles/foundation.css. */
export function syncFoundationCss(
  foundationPath = resolve(dirname(fileURLToPath(import.meta.url)), '../web/src/styles/foundation.css')
) {
  const source = readFileSync(foundationPath, 'utf8');
  const blockPattern = /  --spring-smooth:[\s\S]*?  --spring-press-duration: [^;\n]+;/;
  if (!blockPattern.test(source)) {
    throw new Error(`Could not locate spring token block in ${foundationPath}`);
  }
  const updated = source.replace(blockPattern, motionCssTokens());
  writeFileSync(foundationPath, updated, 'utf8');
  return updated;
}

const invokedPath = process.argv[1] ? pathToFileURL(resolve(process.argv[1])).href : '';
if (invokedPath && import.meta.url === invokedPath) {
  if (process.argv.includes('--write')) {
    syncFoundationCss();
  }
  console.log(motionCssTokens());
}
