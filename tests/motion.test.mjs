import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  APPLE_SPRINGS,
  motionCssTokens,
  springLinearEasing,
} from '../scripts/motion-tokens.mjs';
import {
  SHEET_EXIT_MS,
  WEEK_ENTER_DISTANCE_PX,
  WEEK_ENTER_OPACITY_FROM,
  WEEK_ENTER_TIMING_FALLBACK,
  parseCssTimeMs,
  prefersReducedMotion,
  resolveWeekEnterTiming,
  sheetExitDelay,
  weekEnterKeyframes,
} from '../web/src/lib/motion.ts';

const REPO_ROOT = resolve(import.meta.dirname, '..');
const foundationCss = readFileSync(resolve(REPO_ROOT, 'web/src/styles/foundation.css'), 'utf8');
const appCss = readFileSync(resolve(REPO_ROOT, 'web/src/styles/app.css'), 'utf8');
const packageJson = JSON.parse(readFileSync(resolve(REPO_ROOT, 'package.json'), 'utf8'));
const templateSource = readFileSync(resolve(REPO_ROOT, 'web/src/app/template.tsx'), 'utf8');

/** Escape a string for use inside a RegExp. */
const escapeRegExp = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Extract a top-level CSS rule block by selector, including nested blocks
 * (such as @keyframes or @media).
 */
function cssBlock(source, selector) {
  const start = source.indexOf(selector);
  assert.ok(start >= 0, `expected to find ${selector}`);
  const open = source.indexOf('{', start);
  assert.ok(open >= 0, `expected an opening brace after ${selector}`);
  let depth = 0;
  for (let i = open; i < source.length; i += 1) {
    if (source[i] === '{') depth += 1;
    if (source[i] === '}') {
      depth -= 1;
      if (depth === 0) return source.slice(open + 1, i);
    }
  }
  throw new Error(`unclosed block for ${selector}`);
}

describe('Apple spring presets', () => {
  it('matches the conservative WWDC23-derived presets', () => {
    assert.deepEqual(APPLE_SPRINGS, {
      smooth: { duration: 0.5, bounce: 0 },
      snappy: { duration: 0.35, bounce: 0.12 },
      press: { duration: 0.22, bounce: 0 },
    });
  });

  it('keeps every preset within HIG-friendly bounds', () => {
    for (const [name, spring] of Object.entries(APPLE_SPRINGS)) {
      assert.ok(spring.duration >= 0.15 && spring.duration <= 0.5, `${name} duration in [0.15, 0.5]`);
      assert.ok(spring.bounce >= 0 && spring.bounce <= 0.15, `${name} bounce in [0, 0.15]`);
    }
    // No gratuitous bounce: only momentum-driven navigation may have any.
    assert.equal(APPLE_SPRINGS.smooth.bounce, 0);
    assert.equal(APPLE_SPRINGS.press.bounce, 0);
  });

  it('samples deterministic, finite curves that start at 0 and end at 1', () => {
    for (const name of Object.keys(APPLE_SPRINGS)) {
      const easing = springLinearEasing(name);
      assert.equal(easing, springLinearEasing(name), `${name} is deterministic`);
      assert.match(easing, /^linear\(/);
      assert.match(easing, /, 1\.00000\)$/);

      const values = easing
        .slice('linear('.length, -1)
        .split(',')
        .map((value) => Number(value.trim()));
      assert.equal(values.length, 32);
      assert.equal(values[0], 0);
      assert.equal(values.at(-1), 1);
      for (const value of values) {
        assert.ok(Number.isFinite(value), `${name} curve values are finite`);
        assert.ok(value <= 1.01, `${name} overshoot is bounded`);
        assert.ok(value >= -0.01, `${name} undershoot is bounded`);
      }
    }
  });

  it('rejects unknown presets and invalid sample counts', () => {
    assert.throws(() => springLinearEasing('bouncy'), RangeError);
    assert.throws(() => springLinearEasing('smooth', 31), RangeError);
    assert.throws(() => springLinearEasing('smooth', 32.5), RangeError);
  });

  it('prints the six CSS declarations verbatim into foundation.css :root', () => {
    const tokens = motionCssTokens().split('\n');
    assert.equal(tokens.length, 6);
    const rootBody = cssBlock(foundationCss, ':root');
    for (const declaration of tokens) {
      assert.ok(rootBody.includes(declaration), `:root contains ${declaration}`);
    }
  });

  it('removes the previous ad-hoc motion tokens', () => {
    const removed = [
      '--spring-button',
      '--ease-snap',
      '--duration-slow',
      '--duration-fast',
      '--ease-in-rise',
      '--ease-in-opacity',
      '--ease-out-expo',
      '--duration-small',
    ];
    for (const token of removed) {
      assert.ok(!foundationCss.includes(token), `foundation.css should not define ${token}`);
      assert.ok(!appCss.includes(`var(${token})`), `app.css should not use ${token}`);
    }
  });
});

describe('motion CSS audit', () => {
  it('uses only tokenised easings and durations in app.css', () => {
    assert.ok(!appCss.includes('cubic-bezier('), 'app.css uses var(--ease-*) instead of raw cubic-bezier');
    assert.ok(!appCss.includes('linear('), 'app.css uses spring tokens instead of raw linear()');

    const rawTimes = [...appCss.matchAll(/(?<![-\w.])\.?\d+(?:\.\d+)?m?s\b/g)].map((match) => match[0]);
    assert.ok(rawTimes.length > 0, 'reduced-motion kill switch still present');
    assert.deepEqual([...new Set(rawTimes)], ['.01ms']);
  });

  it('only animates compositor-friendly properties in @keyframes', () => {
    const keyframeNames = [...appCss.matchAll(/@keyframes\s+([\w-]+)/g)].map((match) => match[1]);
    assert.ok(keyframeNames.length >= 7, 'expected sheet, route, toast, fade and pulse keyframes');
    assert.ok(keyframeNames.includes('route-enter'), 'route transition keyframes exist');
    assert.ok(!keyframeNames.includes('week-enter-next'), 'old CSS week slide keyframes removed');
    assert.ok(!keyframeNames.includes('week-enter-prev'), 'old CSS week slide keyframes removed');
    for (const name of keyframeNames) {
      const body = cssBlock(appCss, `@keyframes ${name}`);
      const properties = [...body.matchAll(/(?:^|[;{\s])([a-z-]+)\s*:/g)].map((match) => match[1]);
      assert.ok(properties.length > 0, `${name} has declarations`);
      for (const property of properties) {
        assert.ok(
          ['opacity', 'transform', 'translate'].includes(property),
          `${name} must not animate ${property}`
        );
      }
    }
  });

  it('wires sheet enter/exit to the spring and exit tokens', () => {
    const open = cssBlock(appCss, '.sheet[open]');
    assert.match(open, /animation:\s*sheet-in\s+var\(--spring-smooth-duration\)\s+var\(--spring-smooth\)\s+both/);

    const closing = cssBlock(appCss, '.sheet.is-closing');
    assert.match(closing, /animation:\s*sheet-out\s+var\(--duration-exit\)\s+var\(--ease-out-quart\)\s+both/);
    assert.match(closing, /pointer-events:\s*none/);

    assert.match(cssBlock(appCss, '.sheet[open]::backdrop'), /animation:\s*fade-in/);
    assert.match(cssBlock(appCss, '.sheet.is-closing::backdrop'), /animation:\s*fade-out/);
  });

  it('drives week switching from a persistent, compositor-only stage', () => {
    assert.ok(!appCss.includes('week-enter-next'), 'obsolete class-based week slide removed');
    assert.ok(!appCss.includes('week-enter-prev'), 'obsolete class-based week slide removed');
    const stage = cssBlock(appCss, '.week-stage {');
    assert.match(stage, /position:\s*relative/);
    assert.match(stage, /min-width:\s*0/);
    assert.doesNotMatch(stage, /animation:/, 'week motion is driven by WAAPI, not CSS remounts');
    assert.match(cssBlock(appCss, '.week-stage.is-switching'), /will-change:\s*transform,\s*opacity/);
  });

  it('keeps the frosted week surface on a static layer beneath the animated table', () => {
    const week = cssBlock(appCss, '.week {');
    assert.match(week, /position:\s*relative/);
    assert.match(week, /contain:\s*paint/);
    assert.match(week, /-webkit-backdrop-filter:\s*none/);
    assert.match(week, /backdrop-filter:\s*none/);
    assert.match(week, /box-shadow:\s*var\(--glass-shadow\)/);

    const layer = cssBlock(appCss, '.week::before');
    assert.match(layer, /position:\s*absolute/);
    assert.match(layer, /pointer-events:\s*none/);
    assert.match(layer, /background:\s*var\(--glass-fill\)/);
    assert.match(layer, /-webkit-backdrop-filter:\s*var\(--glass-blur\)/);
    assert.match(layer, /backdrop-filter:\s*var\(--glass-blur\)/);
    assert.match(layer, /box-shadow:\s*inset 0 0 0 1px var\(--glass-edge\)/);
  });

  it('animates App Router template changes with a short fade/rise and no exit delay', () => {
    const route = cssBlock(appCss, '.route-stage {');
    assert.match(route, /animation:\s*route-enter\s+var\(--spring-press-duration\)\s+var\(--ease-out-quart\)/);
    assert.doesNotMatch(route, /\bboth\b/, 'no fill mode: transform clears after the settle');
    assert.match(route, /min-width:\s*0/);

    assert.match(templateSource, /^'use client';/);
    assert.match(templateSource, /import type \{ ReactNode \} from 'react';/);
    assert.match(templateSource, /export default function Template\(\{ children \}: \{ children: ReactNode \}\)/);
    assert.match(templateSource, /<div className="route-stage">\{children\}<\/div>/);
    assert.doesNotMatch(templateSource, /setTimeout|useRouter|preventDefault|animationend/);

    const frames = cssBlock(appCss, '@keyframes route-enter');
    assert.match(frames, /opacity:\s*0/);
    assert.match(frames, /transform:\s*translateY\(6px\)/);
    assert.match(frames, /opacity:\s*1/);
    assert.match(frames, /transform:\s*translateY\(0\)/);
    assert.doesNotMatch(frames, /translateX|scale/, 'peer tabs cross-fade/rise instead of sliding sideways');
  });

  it('gives press feedback without animating layout', () => {
    const button = cssBlock(appCss, '.button');
    assert.match(button, /transition:\s*transform\s+var\(--spring-press-duration\)\s+var\(--spring-press\)/);
    assert.match(cssBlock(appCss, '.button:active:not(:disabled)'), /transform:\s*scale\(0\.975\)/);

    const iconButton = cssBlock(appCss, '.icon-button');
    assert.match(iconButton, /transition:\s*transform\s+var\(--spring-press-duration\)\s+var\(--spring-press\)/);
    assert.match(cssBlock(appCss, '.icon-button:active:not(:disabled)'), /transform:\s*scale\(0\.96\)/);

    const sharedReturn = appCss.match(/\.week-label,\s*\.week-return\s*\{([^}]*)\}/);
    assert.ok(sharedReturn, 'week label and return button share one nav slot geometry');
    assert.match(sharedReturn[1], /justify-self:\s*center/);
    assert.match(sharedReturn[1], /min-height:\s*var\(--touch-target\)/);
    assert.match(sharedReturn[1], /display:\s*inline-flex/);
    assert.match(sharedReturn[1], /align-items:\s*center/);
    assert.match(sharedReturn[1], /justify-content:\s*center/);

    const weekReturn = cssBlock(appCss.slice(appCss.indexOf('.week-label { color')), '.week-return {');
    assert.match(weekReturn, /border-radius:\s*var\(--radius-full\)/);
    assert.match(weekReturn, /transition:\s*transform\s+var\(--spring-press-duration\)\s+var\(--spring-press\),\s*background\s+var\(--duration-hover\)\s+var\(--ease-out-quart\)/);
    assert.match(cssBlock(appCss, '.week-return:hover'), /background:/);
    assert.match(cssBlock(appCss, '.week-return:active:not(:disabled)'), /transform:\s*scale\(0\.96\)/);
    assert.ok(!appCss.includes('.back-to-week'), 'standalone back-to-week link styles removed');
  });

  it('keeps the toast and skeleton calm and transform-safe', () => {
    assert.match(cssBlock(appCss, '.toast'), /animation:\s*toast-in\s+var\(--spring-smooth-duration\)\s+var\(--spring-smooth\)/);
    const toastFrames = cssBlock(appCss, '@keyframes toast-in');
    assert.match(toastFrames, /translate:\s*0 8px/);
    assert.ok(!/transform:/.test(toastFrames), 'toast centering transform must not be clobbered');

    assert.match(cssBlock(appCss, '.skeleton-line'), /animation:\s*pulse\s+var\(--duration-skeleton\)/);
    assert.match(cssBlock(appCss, '@keyframes pulse'), /opacity:\s*0\.55/);
  });

  it('swaps the sheet animation on desktop instead of sliding', () => {
    const desktop = cssBlock(appCss, '@media (min-width: 900px)');
    assert.match(desktop, /\.sheet\[open\]\s*\{\s*animation-name:\s*sheet-in-desktop/);
    assert.match(desktop, /\.sheet\.is-closing\s*\{\s*animation-name:\s*sheet-out-desktop/);
  });

  it('replaces transform motion under reduced motion', () => {
    assert.ok(appCss.includes('@media (prefers-reduced-transparency: reduce)'));
    const reduced = cssBlock(appCss, '@media (prefers-reduced-motion: reduce)');

    for (const selector of [
      '.sheet[open]',
      '.sheet.is-closing',
      '.route-stage',
      '.toast',
      '.skeleton-line',
      '.button:active:not(:disabled)',
      '.icon-button:active:not(:disabled)',
      '.week-return:active:not(:disabled)',
    ]) {
      assert.ok(reduced.includes(selector), `reduced motion covers ${selector}`);
    }

    // Opacity-only fades replace slides; no transform-based movement remains.
    assert.ok(!reduced.includes('translateX('), 'no horizontal slide under reduced motion');
    assert.ok(!reduced.includes('scale('), 'no scale under reduced motion');
    assert.match(
      reduced,
      /\.route-stage\s*\{\s*animation:\s*fade-in\s+var\(--duration-hover\)\s+var\(--ease-out-quart\)\s+both\s*!important/
    );
    assert.match(reduced, /\.skeleton-line\s*\{\s*animation:\s*none\s*!important/);
    assert.ok(!reduced.includes('week-enter-next'), 'obsolete week slide selectors removed');
  });
});

describe('week transition helpers', () => {
  it('maps next week to an entrance from the right and previous week from the left', () => {
    assert.ok(WEEK_ENTER_DISTANCE_PX >= 16 && WEEK_ENTER_DISTANCE_PX <= 20);
    assert.ok(WEEK_ENTER_OPACITY_FROM >= 0.7 && WEEK_ENTER_OPACITY_FROM < 1);

    const next = weekEnterKeyframes(1);
    assert.equal(next.length, 2);
    assert.deepEqual(next[0], {
      opacity: WEEK_ENTER_OPACITY_FROM,
      transform: `translate3d(${WEEK_ENTER_DISTANCE_PX}px, 0, 0)`,
    });
    assert.deepEqual(next[1], { opacity: 1, transform: 'translate3d(0, 0, 0)' });

    const prev = weekEnterKeyframes(-1);
    assert.deepEqual(prev[0], {
      opacity: WEEK_ENTER_OPACITY_FROM,
      transform: `translate3d(-${WEEK_ENTER_DISTANCE_PX}px, 0, 0)`,
    });
    assert.deepEqual(prev[1], { opacity: 1, transform: 'translate3d(0, 0, 0)' });
  });

  it('drops every transform under reduced motion (opacity-only fade)', () => {
    for (const direction of [1, -1]) {
      const frames = weekEnterKeyframes(direction, true);
      assert.deepEqual(frames, [{ opacity: 0 }, { opacity: 1 }]);
      for (const frame of frames) {
        assert.ok(!('transform' in frame), 'reduced motion must not slide');
      }
    }
  });

  it('parses CSS time tokens into milliseconds', () => {
    assert.equal(parseCssTimeMs('0.35s'), 350);
    assert.equal(parseCssTimeMs(' 200ms '), 200);
    assert.equal(parseCssTimeMs('.2s'), 200);
    assert.equal(parseCssTimeMs('0s'), null);
    assert.equal(parseCssTimeMs('-1s'), null);
    assert.equal(parseCssTimeMs('fast'), null);
    assert.equal(parseCssTimeMs(''), null);
  });

  it('resolves spring and fade timings from CSS tokens with safe fallbacks', () => {
    const tokens = {
      '--spring-snappy': 'linear(0, 1)',
      '--spring-snappy-duration': '0.35s',
      '--duration-hover': '0.2s',
      '--ease-out-quart': 'cubic-bezier(.165,.84,.44,1)',
    };
    assert.deepEqual(resolveWeekEnterTiming((name) => tokens[name] ?? ''), {
      durationMs: 350,
      easing: 'linear(0, 1)',
      reducedDurationMs: 200,
      reducedEasing: 'cubic-bezier(.165,.84,.44,1)',
    });

    const partial = resolveWeekEnterTiming((name) => (name === '--spring-snappy-duration' ? '0.28s' : ''));
    assert.equal(partial.durationMs, 280);
    assert.equal(partial.easing, WEEK_ENTER_TIMING_FALLBACK.easing);
    assert.equal(partial.reducedDurationMs, WEEK_ENTER_TIMING_FALLBACK.reducedDurationMs);

    assert.deepEqual(resolveWeekEnterTiming(() => ''), WEEK_ENTER_TIMING_FALLBACK);
    assert.deepEqual(
      resolveWeekEnterTiming(() => {
        throw new Error('blocked');
      }),
      WEEK_ENTER_TIMING_FALLBACK
    );
  });
});

describe('motion helpers', () => {
  afterEach(() => {
    delete globalThis.window;
    delete globalThis.matchMedia;
  });

  it('exports the sheet exit delay used by the CSS (0.2s + frame buffer)', () => {
    assert.equal(SHEET_EXIT_MS, 220);
  });

  it('defaults to full motion when matchMedia is unavailable (SSR/Node)', () => {
    assert.equal(prefersReducedMotion(), false);
    assert.equal(sheetExitDelay(), SHEET_EXIT_MS);
  });

  it('honours prefers-reduced-motion and closes without waiting', () => {
    globalThis.window = {
      matchMedia: (query) => {
        assert.equal(query, '(prefers-reduced-motion: reduce)');
        return { matches: true };
      },
    };
    assert.equal(prefersReducedMotion(), true);
    assert.equal(sheetExitDelay(), 0);
  });

  it('falls back safely when matchMedia throws', () => {
    globalThis.window = {
      matchMedia: () => {
        throw new Error('blocked');
      },
    };
    assert.equal(prefersReducedMotion(), false);
    assert.equal(sheetExitDelay(), SHEET_EXIT_MS);
  });

  it('falls back safely when window has no matchMedia', () => {
    globalThis.window = {};
    assert.equal(prefersReducedMotion(), false);
    assert.equal(sheetExitDelay(), SHEET_EXIT_MS);
  });
});

describe('component motion wiring (source regression)', () => {
  const sheetSource = readFileSync(resolve(REPO_ROOT, 'web/src/components/Sheet.tsx'), 'utf8');
  const timetableSource = readFileSync(resolve(REPO_ROOT, 'web/src/components/TimetableView.tsx'), 'utf8');
  const weekGridSource = readFileSync(resolve(REPO_ROOT, 'web/src/components/WeekGrid.tsx'), 'utf8');

  it('keeps the sheet mounted until its exit animation finishes', () => {
    assert.match(sheetSource, /import\s*\{\s*sheetExitDelay\s*\}\s*from\s*['"]\.\.\/lib\/motion['"]/);
    assert.match(sheetSource, /closeRequested\s*=\s*useRef\(false\)/);
    assert.match(sheetSource, /closeTimer\s*=\s*useRef<ReturnType<typeof setTimeout> \| null>\(null\)/);
    assert.match(sheetSource, /if \(closeRequested\.current\) return;/);

    const requestClose = sheetSource.slice(
      sheetSource.indexOf('const requestClose'),
      sheetSource.indexOf('return (', sheetSource.indexOf('const requestClose'))
    );
    assert.match(requestClose, /const delay = sheetExitDelay\(\);/);
    assert.match(requestClose, /if \(delay === 0\) \{\s*onClose\(\);\s*return;\s*\}/);
    assert.match(requestClose, /setClosing\(true\)/);
    assert.match(requestClose, /setTimeout\(\(\) => \{[\s\S]*?onClose\(\);[\s\S]*?\}, delay\)/);

    assert.match(sheetSource, /clearTimeout\(closeTimer\.current\)/);
    assert.match(sheetSource, /className=\{`sheet glass\$\{closing \? ' is-closing' : ''\}`\}/);
  });

  it('routes every close affordance through the guarded requestClose', () => {
    assert.match(sheetSource, /onCancel=\{\(e\) => \{ e\.preventDefault\(\); requestClose\(\); \}\}/);
    assert.match(sheetSource, /onClick=\{\(e\) => \{ if \(e\.target === ref\.current\) requestClose\(\); \}\}/);
    assert.match(sheetSource, /className="icon-button" onClick=\{requestClose\} aria-label="關閉"/);
    assert.match(sheetSource, /dialog\.showModal\(\)/);
  });

  it('maps week navigation and swipes to a direction token', () => {
    assert.match(
      timetableSource,
      /useState<\{ direction: -1 \| 0 \| 1; token: number \}>\(\{ direction: 0, token: 0 \}\)/
    );

    const goToWeek = timetableSource.slice(
      timetableSource.indexOf('const goToWeek'),
      timetableSource.indexOf('const openSlotAt')
    );
    assert.match(goToWeek, /const next = clampWeek\(target\);/);
    assert.match(goToWeek, /if \(next === week\) return;/);
    assert.match(goToWeek, /setWeek\(next\);/);
    assert.match(goToWeek, /setWeekMotion\(\(motion\) => \(\{ direction, token: motion\.token \+ 1 \}\)\);/);

    assert.match(timetableSource, /goToWeek\(week - 1, -1\)/);
    assert.match(timetableSource, /goToWeek\(week \+ 1, 1\)/);
    assert.match(timetableSource, /goToWeek\(current, current > week \? 1 : -1\)/);
    assert.match(timetableSource, /enterDirection=\{weekMotion\.direction\}/);
    assert.match(timetableSource, /motionToken=\{weekMotion\.token\}/);
    assert.match(timetableSource, /onSwipeWeek=\{\(delta\) => \{ goToWeek\(\(week \?\? current \?\? 1\) \+ delta, delta\); \}\}/);
  });

  it('keeps "back to current week" inside the toolbar slot without shifting layout', () => {
    assert.ok(!timetableSource.includes('back-to-week'), 'no standalone back-to-week link below the nav');
    assert.ok(!appCss.includes('.back-to-week'), 'no standalone back-to-week CSS');

    const navStart = timetableSource.indexOf('<div className="week-nav">');
    const navEnd = timetableSource.indexOf('<WeekGrid');
    assert.ok(navStart >= 0 && navEnd > navStart);
    const nav = timetableSource.slice(navStart, navEnd);

    assert.ok(nav.includes('aria-label="上一週"'));
    assert.ok(nav.includes('aria-label="下一週"'));
    assert.ok(nav.includes('className="week-return"'));
    assert.ok(nav.includes('aria-label={`${backTargetLabel}（第 ${current} 週）`}'));
    assert.ok(nav.includes("{backTargetLabel}"));
    assert.ok(nav.includes("week === null ? '\\u00A0' : '本週'"), 'current week shows the non-interactive label');
    assert.ok(!nav.includes('back-to-week'));

    const prevAt = nav.indexOf('aria-label="上一週"');
    const centerReturnAt = nav.indexOf('className="week-return"');
    const centerLabelAt = nav.indexOf("'本週'");
    const nextAt = nav.indexOf('aria-label="下一週"');
    assert.ok(prevAt >= 0 && centerReturnAt > prevAt && centerReturnAt < nextAt, 'return button sits between the arrows');
    assert.ok(centerLabelAt > prevAt && centerLabelAt < nextAt, 'current label sits between the arrows');
  });

  it('keeps the week table DOM stable on one persistent stage wrapper', () => {
    assert.match(weekGridSource, /enterDirection\?: -1 \| 0 \| 1;/);
    assert.match(weekGridSource, /motionToken\?: number;/);
    assert.match(weekGridSource, /enterDirection = 0/);
    assert.match(weekGridSource, /motionToken = 0/);
    assert.ok(!weekGridSource.includes('motionKey'), 'no keyed remount prop');
    assert.ok(!weekGridSource.includes('week-enter-next'));
    assert.ok(!weekGridSource.includes('week-enter-prev'));
    assert.match(weekGridSource, /const stageRef = useRef<HTMLDivElement \| null>\(null\);/);

    // The persistent stage wraps only the table; it is never keyed or conditionally remounted.
    assert.match(weekGridSource, /<div ref=\{stageRef\} className="week-stage">\s*<table className="week-table">/);
    assert.equal((weekGridSource.match(/<table className="week-table">/g) ?? []).length, 1);
    assert.doesNotMatch(weekGridSource, /<div[^>]*\bkey=/);

    // The animated stage wraps only the table; the touch surface and its
    // accessibility hints remain outside and unchanged.
    assert.match(weekGridSource, /className="week glass"/);
    assert.match(weekGridSource, /onTouchStart=\{onTouchStart\}/);
    assert.match(weekGridSource, /onTouchEnd=\{onTouchEnd\}/);
    assert.match(weekGridSource, /onTouchCancel=\{onTouchCancel\}/);
    assert.match(weekGridSource, /<table className="week-table">/);
    assert.match(weekGridSource, /<caption className="visually-hidden">\{`第 \$\{week\} 週課表`\}<\/caption>/);
    assert.match(weekGridSource, /swipeWeekDelta\(/);
    assert.match(weekGridSource, /aria-pressed=\{isSelected \|\| undefined\}/);
    assert.match(weekGridSource, /'左右滑動可切換上一週或下一週'/);
  });

  it('restarts the stage animation per change, cancels the previous run and leaves no stale motion', () => {
    assert.match(weekGridSource, /import\s*\{\s*useEffect,\s*useLayoutEffect,\s*useRef\s*\}\s*from\s*'react'/);
    assert.match(
      weekGridSource,
      /const useIsomorphicLayoutEffect = typeof window !== 'undefined' \? useLayoutEffect : useEffect;/
    );
    assert.match(weekGridSource, /const activeAnimation = useRef<Animation \| null>\(null\);/);
    assert.match(weekGridSource, /const lastToken = useRef\(motionToken\);/);
    assert.match(weekGridSource, /\}, \[enterDirection, motionToken\]\);/);

    const effectStart = weekGridSource.indexOf('useIsomorphicLayoutEffect(() => {');
    const effectEnd = weekGridSource.indexOf('}, [enterDirection, motionToken]);');
    assert.ok(effectStart >= 0 && effectEnd > effectStart);
    const effect = weekGridSource.slice(effectStart, effectEnd);

    const tokenGuardAt = effect.indexOf('if (motionToken === lastToken.current) return;');
    const directionGuardAt = effect.indexOf('if (enterDirection !== 1 && enterDirection !== -1) return;');
    const animateAt = effect.indexOf('stage.animate(keyframes,');
    assert.ok(tokenGuardAt >= 0, 'unchanged token is a no-op');
    assert.ok(directionGuardAt > tokenGuardAt, 'neutral direction never animates');
    assert.ok(animateAt > directionGuardAt, 'guards run before the WAAPI call');
    assert.match(effect, /lastToken\.current = motionToken;/);
    assert.match(effect, /activeAnimation\.current = animation;/);
    assert.match(effect, /animation\.onfinish = cleanup;/);
    assert.match(effect, /animation\.oncancel = cleanup;/);
    assert.match(effect, /stage\.classList\.add\('is-switching'\);/);
    assert.match(effect, /stage\.classList\.remove\('is-switching'\);/);
    assert.match(effect, /fill: 'none'/, 'no fill mode leaves no stale transform/opacity');

    const cleanupAt = effect.indexOf('return () => {');
    assert.ok(cleanupAt > animateAt, 'effect cleanup is registered');
    const cleanupBlock = effect.slice(cleanupAt);
    assert.match(cleanupBlock, /animation\.cancel\(\);/);
    assert.match(cleanupBlock, /cleanup\(\);/);
  });

  it('uses the shared spring tokens and drops transforms for reduced motion', () => {
    assert.match(
      weekGridSource,
      /import\s*\{\s*prefersReducedMotion,\s*resolveWeekEnterTiming,\s*weekEnterKeyframes\s*\}\s*from\s*'\.\.\/lib\/motion'/
    );
    const effect = weekGridSource.slice(
      weekGridSource.indexOf('useIsomorphicLayoutEffect(() => {'),
      weekGridSource.indexOf('}, [enterDirection, motionToken]);')
    );
    assert.match(effect, /const reduced = prefersReducedMotion\(\);/);
    assert.match(effect, /resolveWeekEnterTiming\(\(name\) => computed\?\.getPropertyValue\(name\) \?\? ''\)/);
    assert.match(effect, /const keyframes = weekEnterKeyframes\(enterDirection, reduced\);/);
    assert.match(effect, /const duration = reduced \? timing\.reducedDurationMs : timing\.durationMs;/);
    assert.match(effect, /const easing = reduced \? timing\.reducedEasing : timing\.easing;/);
    assert.match(effect, /stage\.animate\(keyframes, \{ duration, easing, fill: 'none' \}\)/);
    assert.match(effect, /catch \{[\s\S]*?stage\.animate\(keyframes, \{ duration, easing: 'ease-out', fill: 'none' \}\)/, 'older WebKit easing fallback');
  });

  it('does not animate the initial week load', () => {
    assert.ok(
      timetableSource.includes('{ direction: 0, token: 0 }'),
      'initial direction is neutral'
    );
    assert.ok(weekGridSource.includes('enterDirection = 0'), 'WeekGrid defaults to no direction');
    assert.ok(weekGridSource.includes('const lastToken = useRef(motionToken);'), 'mounted token is adopted without animating');
    const effect = weekGridSource.slice(
      weekGridSource.indexOf('useIsomorphicLayoutEffect(() => {'),
      weekGridSource.indexOf('}, [enterDirection, motionToken]);')
    );
    assert.ok(
      effect.indexOf('if (motionToken === lastToken.current) return;') < effect.indexOf('stage.animate('),
      'initial/unchanged token returns before animating'
    );
  });
});

describe('test wiring', () => {
  it('runs the motion suite from npm test', () => {
    const tests = packageJson.scripts.test.split(/\s+/);
    assert.ok(tests.includes('tests/motion.test.mjs'), 'package.json test script includes motion suite');
  });
});
