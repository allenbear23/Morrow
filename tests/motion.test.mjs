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
  prefersReducedMotion,
  sheetExitDelay,
} from '../web/src/lib/motion.ts';
import { SHEET_REDUCED_EXIT_MS, SHEET_REDUCED_FADE_OUT_MS } from '../web/src/lib/sheetMotion.ts';

const REPO_ROOT = resolve(import.meta.dirname, '..');
const foundationCss = readFileSync(resolve(REPO_ROOT, 'web/src/styles/foundation.css'), 'utf8');
const appCss = readFileSync(resolve(REPO_ROOT, 'web/src/styles/app.css'), 'utf8');
const chromeCss = readFileSync(resolve(REPO_ROOT, 'web/src/styles/chrome-motion.css'), 'utf8');
const weekMotionCss = readFileSync(resolve(REPO_ROOT, 'web/src/styles/week-motion.css'), 'utf8');
const motionSource = readFileSync(resolve(REPO_ROOT, 'web/src/lib/motion.ts'), 'utf8');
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
    const keyframeNamesFor = (css) => [...css.matchAll(/@keyframes\s+([\w-]+)/g)].map((match) => match[1]);
    const appNames = keyframeNamesFor(appCss);
    const chromeNames = keyframeNamesFor(chromeCss);

    assert.deepEqual(appNames, ['pulse'], 'only the skeleton pulse keyframes remain in app.css');
    for (const name of [
      'route-chrome-in',
      'route-chrome-fade',
      'sheet-in-chrome',
      'sheet-out-chrome',
      'sheet-in-dialog-chrome',
      'sheet-out-dialog-chrome',
      'toast-in-chrome',
      'toast-chrome-fade',
    ]) {
      assert.ok(chromeNames.includes(name), `chrome-motion.css defines ${name}`);
    }
    for (const removed of ['route-enter', 'sheet-in', 'sheet-out', 'sheet-in-desktop', 'sheet-out-desktop', 'toast-in', 'fade-in', 'fade-out', 'week-enter-next', 'week-enter-prev']) {
      assert.ok(!appNames.includes(removed), `obsolete app.css keyframes removed: ${removed}`);
      assert.ok(!chromeNames.includes(removed), `obsolete keyframes not redefined: ${removed}`);
    }

    for (const [css, label] of [[appCss, 'app.css'], [chromeCss, 'chrome-motion.css']]) {
      for (const name of keyframeNamesFor(css)) {
        const body = cssBlock(css, `@keyframes ${name}`);
        const properties = [...body.matchAll(/(?:^|[;{\s])([a-z-]+)\s*:/g)].map((match) => match[1]);
        assert.ok(properties.length > 0, `${name} has declarations`);
        for (const property of properties) {
          assert.ok(
            ['opacity', 'transform', 'translate'].includes(property),
            `${label} ${name} must not animate ${property}`
          );
        }
      }
    }
  });

  it('drops the old 18px sheet fade and leaves sheet motion to chrome-motion.css', () => {
    assert.ok(!/@keyframes\s+(?:sheet-in|sheet-out|sheet-in-desktop|sheet-out-desktop)\b/.test(appCss), 'no legacy sheet keyframes in app.css');
    assert.ok(!/animation(?:-name)?:\s*(?:sheet-in|sheet-out|sheet-in-desktop|sheet-out-desktop)\b/.test(appCss), 'no legacy sheet animation in app.css');
    assert.ok(!/\.sheet\.is-closing\s*\{[^}]*pointer-events:\s*none/.test(appCss), 'closing sheet keeps swallowing taps');
    assert.match(cssBlock(chromeCss, '.sheet {'), /--sheet-dismiss-duration:\s*200ms;/);
    assert.match(cssBlock(chromeCss, '.sheet[open] {'), /animation:\s*sheet-in-chrome\s+var\(--chrome-sheet-present-duration\)\s+var\(--chrome-ease-drawer\)\s+both/);
    assert.match(cssBlock(chromeCss, '.sheet.is-closing {'), /animation:\s*sheet-out-chrome\s+var\(--chrome-sheet-dismiss-duration\)\s+var\(--chrome-ease-drawer\)\s+both/);
    const mobileIn = cssBlock(chromeCss, '@keyframes sheet-in-chrome');
    assert.match(mobileIn, /from \{ transform: translateY\(100%\); \}/);
    assert.match(mobileIn, /to \{ transform: translateY\(0\); \}/);
    const mobileOut = cssBlock(chromeCss, '@keyframes sheet-out-chrome');
    assert.match(mobileOut, /from \{ transform: translateY\(0\); \}/);
    assert.match(mobileOut, /to \{ transform: translateY\(100%\); \}/);

    assert.match(chromeCss, /\.sheet\[open\]::backdrop\s*\{\s*animation:\s*sheet-backdrop-in/);
    assert.match(chromeCss, /\.sheet\.is-closing::backdrop\s*\{\s*animation:\s*sheet-backdrop-out/);
  });

  it('builds the week pager on a three-slot track with no opacity fade', () => {
    assert.ok(!appCss.includes('week-enter-next'), 'obsolete class-based week slide removed');
    assert.ok(!appCss.includes('week-enter-prev'), 'obsolete class-based week slide removed');

    assert.match(cssBlock(weekMotionCss, '.week {'), /touch-action:\s*pan-y pinch-zoom/);

    const track = cssBlock(weekMotionCss, '.week-track {');
    assert.match(track, /position:\s*relative/);
    assert.match(track, /z-index:\s*1/, 'track paints above the static glass layer');
    assert.match(track, /display:\s*flex/);
    assert.match(track, /flex-wrap:\s*nowrap/);
    assert.match(track, /width:\s*100%/);
    assert.match(track, /transform:\s*translate3d\(-100%,\s*0,\s*0\)/, 'pre-measure rest shows centre slot');
    assert.match(track, /will-change:\s*auto/);
    assert.doesNotMatch(track, /opacity/, 'week paging is a pure slide, no opacity fade');
    assert.doesNotMatch(track, /transition:/, 'no CSS transition fighting the rAF spring');

    const page = cssBlock(weekMotionCss, '.week-track > .week-page {');
    assert.match(page, /flex:\s*0 0 100%/);
    assert.match(page, /width:\s*100%/);
    assert.match(page, /min-width:\s*0/);

    assert.match(weekMotionCss, /\.week-page\[aria-hidden='true'\]\s*\{\s*pointer-events:\s*none;/);

    const active = cssBlock(weekMotionCss, '.week.is-dragging .week-track');
    assert.match(active, /will-change:\s*transform/);
    assert.doesNotMatch(active, /opacity/);
    assert.match(weekMotionCss, /\.week\.is-dragging \{\s*-webkit-user-select:\s*none;\s*user-select:\s*none;/);

    const reduced = cssBlock(weekMotionCss, '@media (prefers-reduced-motion: reduce)');
    assert.match(reduced, /will-change:\s*auto/);
    assert.match(reduced, /transition:\s*none/);
    assert.match(reduced, /animation:\s*none/);

    assert.ok(
      !weekMotionCss.replace(/\/\*[\s\S]*?\*\//g, '').includes('opacity'),
      'no opacity fade anywhere in the week pager'
    );
    assert.ok(
      !/\.sheet|\.toast|\.skeleton|\.route-stage|\.button/.test(weekMotionCss),
      'week-motion.css must not restyle sheet/toast/skeleton/route/button'
    );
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

  it('wires navigation-only route motion through template.tsx and chrome-motion.css', () => {
    const route = cssBlock(appCss, '.route-stage {');
    assert.match(route, /min-width:\s*0/);
    assert.ok(!route.includes('animation'), 'app.css no longer animates every route unconditionally');
    assert.ok(!appCss.includes('@keyframes route-enter'));

    assert.match(templateSource, /^'use client';/);
    assert.match(templateSource, /import type \{ ReactNode \} from 'react';/);
    assert.match(templateSource, /export default function Template\(\{ children \}: \{ children: ReactNode \}\)/);
    assert.match(templateSource, /let hasNavigated = false;/);
    assert.match(templateSource, /const entering = useRef\(typeof window !== 'undefined' && hasNavigated\);/);
    assert.match(templateSource, /useEffect\(\(\) => \{\s*hasNavigated = true;\s*\}, \[\]\);/);
    assert.match(templateSource, /className=\{entering\.current \? 'route-transition route-enter' : 'route-transition'\}/);
    assert.match(templateSource, /<div className="route-stage">\{children\}<\/div>/);
    assert.ok(!templateSource.includes('setTimeout'), 'route motion never blocks the swap');

    assert.match(cssBlock(chromeCss, '.route-transition'), /display:\s*contents/);
    assert.match(cssBlock(chromeCss, '.route-stage {'), /animation:\s*none;/);
    assert.match(
      cssBlock(chromeCss, '.route-enter .route-stage {'),
      /animation:\s*route-chrome-in\s+var\(--chrome-route-duration\)\s+var\(--chrome-ease-out\)\s+backwards/
    );
    const frames = cssBlock(chromeCss, '@keyframes route-chrome-in');
    assert.match(frames, /opacity:\s*0\.82/);
    assert.match(frames, /transform:\s*translateY\(3px\)/);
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
    assert.match(
      cssBlock(chromeCss, '.toast {'),
      /animation:\s*toast-in-chrome\s+280ms\s+var\(--spring-press\)\s+both/
    );
    const toastFrames = cssBlock(chromeCss, '@keyframes toast-in-chrome');
    assert.match(toastFrames, /translate:\s*0 8px/);
    assert.match(toastFrames, /translate:\s*0 0/);
    assert.ok(!/transform:/.test(toastFrames), 'toast centering transform must not be clobbered');
    assert.ok(!appCss.includes('animation: toast-in'), 'old toast keyframe animation removed');
    assert.match(appCss, /\.toast\[popover\]:not\(:popover-open\)\s*\{\s*display:\s*none;/);

    // The undo bar is a manual popover so it rises above an open modal sheet.
    const overlaysSource = readFileSync(resolve(REPO_ROOT, 'web/src/components/Overlays.tsx'), 'utf8');
    assert.match(overlaysSource, /popover="manual"/);
    assert.match(overlaysSource, /typeof bar\.showPopover !== 'function'/);
    assert.match(overlaysSource, /bar\.showPopover\(\)/);

    assert.match(cssBlock(appCss, '.skeleton-line'), /animation:\s*pulse\s+var\(--duration-skeleton\)/);
    assert.match(cssBlock(appCss, '@keyframes pulse'), /opacity:\s*0\.55/);
  });

  it('swaps the sheet animation for a scale/fade dialog on desktop instead of sliding', () => {
    assert.ok(!appCss.includes('sheet-in-desktop'), 'old desktop sheet animation removed from app.css');
    assert.match(
      chromeCss,
      /@media \(min-width: 900px\) \{\s*\.sheet\[open\] \{\s*animation:\s*sheet-in-dialog-chrome/
    );
    assert.match(
      chromeCss,
      /@media \(min-width: 900px\) \{\s*\.sheet\.is-closing \{\s*animation:\s*sheet-out-dialog-chrome/
    );
    const dialogIn = cssBlock(chromeCss, '@keyframes sheet-in-dialog-chrome');
    assert.match(dialogIn, /opacity:\s*0/);
    assert.match(dialogIn, /transform:\s*scale\(0\.96\)/);
  });

  it('replaces transform motion under reduced motion', () => {
    assert.ok(appCss.includes('@media (prefers-reduced-transparency: reduce)'));
    const reduced = cssBlock(appCss, '@media (prefers-reduced-motion: reduce)');

    // app.css keeps the safety-net kill switch and removes transforms from press feedback.
    assert.match(reduced, /\*,\s*\*::before,\s*\*::after\s*\{[^}]*animation-duration:\s*\.01ms\s*!important/);
    assert.match(reduced, /transition-duration:\s*\.01ms\s*!important/);
    assert.match(reduced, /\.skeleton-line\s*\{\s*animation:\s*none\s*!important/);
    for (const selector of [
      '.button:active:not(:disabled)',
      '.icon-button:active:not(:disabled)',
      '.week-return:active:not(:disabled)',
    ]) {
      assert.ok(reduced.includes(selector), `reduced motion disables press transform for ${selector}`);
    }
    assert.ok(!reduced.includes('.sheet[open]'), 'sheet reduced-motion fades live in chrome-motion.css');
    assert.ok(!reduced.includes('.route-stage'), 'route reduced-motion fade lives in chrome-motion.css');

    // chrome-motion.css swaps every slide/scale for an opacity-only fade <= 150ms.
    const chromeReduced = cssBlock(chromeCss, '@media (prefers-reduced-motion: reduce)');
    assert.match(chromeReduced, /\.route-stage\s*\{\s*animation:\s*none\s*!important;/);
    assert.match(
      chromeReduced,
      /\.route-enter \.route-stage\s*\{\s*animation:\s*route-chrome-fade (\d+)ms linear backwards !important;/
    );
    assert.match(
      chromeReduced,
      /\.sheet\[open\],\s*\.sheet\[open\]::backdrop\s*\{\s*animation:\s*sheet-backdrop-in (\d+)ms linear both !important;/
    );
    assert.match(
      chromeReduced,
      /\.sheet\.is-closing,\s*\.sheet\[open\]\.is-closing,\s*\.sheet\.is-closing::backdrop\s*\{\s*animation:\s*sheet-backdrop-out (\d+)ms linear both !important;/
    );
    assert.match(
      chromeReduced,
      /\.toast\s*\{\s*animation:\s*toast-chrome-fade 140ms linear both !important;/
    );
    const durations = [...chromeReduced.matchAll(/(?:fade|backdrop-(?:in|out)|chrome-fade)\s+(\d+)ms/g)].map((m) => Number(m[1]));
    assert.ok(durations.length >= 4);
    for (const ms of durations) assert.ok(ms > 0 && ms <= 150, `reduced fade ${ms}ms <= 150ms`);
    assert.ok(!appCss.includes('week-enter-next'), 'obsolete week slide selectors removed');
  });
});

describe('motion helpers', () => {
  afterEach(() => {
    delete globalThis.window;
    delete globalThis.matchMedia;
  });

  it('exports the sheet exit delay used by the CSS (0.2s + frame buffer)', () => {
    assert.equal(SHEET_EXIT_MS, 220);
    assert.equal(SHEET_REDUCED_FADE_OUT_MS, 120);
    assert.equal(SHEET_REDUCED_EXIT_MS, SHEET_REDUCED_FADE_OUT_MS + 20);
  });

  it('defaults to full motion when matchMedia is unavailable (SSR/Node)', () => {
    assert.equal(prefersReducedMotion(), false);
    assert.equal(sheetExitDelay(), SHEET_EXIT_MS);
  });

  it('honours prefers-reduced-motion and waits only for the short fade', () => {
    globalThis.window = {
      matchMedia: (query) => {
        assert.equal(query, '(prefers-reduced-motion: reduce)');
        return { matches: true };
      },
    };
    assert.equal(prefersReducedMotion(), true);
    // The reduced-motion close is an opacity cross-fade (120ms); unmounting at
    // 0ms would skip it entirely, so the dialog stays for the fade + a frame.
    assert.equal(sheetExitDelay(), SHEET_REDUCED_EXIT_MS);
    assert.ok(sheetExitDelay() < SHEET_EXIT_MS);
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
    assert.match(sheetSource, /import\s*\{[^}]*\bsheetExitDelay\b[^}]*\}\s*from\s*['"]\.\.\/lib\/motion['"]/);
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
    assert.match(sheetSource, /const dragDismissing = closing && dragDismiss\.current;/);
    assert.match(sheetSource, /closing && 'is-closing'/);
    assert.match(sheetSource, /className=\{sheetClass\}/);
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

  it('only pre-selects the default inspector slot on desktop', () => {
    const effect = timetableSource.slice(
      timetableSource.indexOf('if (!now || week !== null) return;'),
      timetableSource.indexOf('const goToWeek')
    );
    assert.match(effect, /const isDesktop = typeof window !== 'undefined' && window\.matchMedia\('\(min-width: 900px\)'\)\.matches;/);
    assert.match(effect, /if \(isDesktop\) \{/);
    assert.match(effect, /setInspector\(\{ kind: 'slot', slot: \{ week: initialWeek, day: initialDay, period: 1 \} \}\);/);
    assert.ok(
      effect.indexOf('if (isDesktop)') < effect.indexOf('setInspector('),
      'mobile leaves the inspector null so no invisible cell is selected'
    );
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

  it('always keeps the today-duty card visible with an empty state', () => {
    assert.ok(
      !timetableSource.includes('app.duties === null || app.duties.length > 0'),
      'the duty card must not disappear when today has no scheduled seats'
    );
    const cardStart = timetableSource.indexOf('<section className="highlight-card is-duty glass"');
    const cardEnd = timetableSource.indexOf('</section>', cardStart);
    assert.ok(cardStart >= 0 && cardEnd > cardStart);
    const card = timetableSource.slice(cardStart, cardEnd);
    assert.match(card, /app\.duties === null \? \(/);
    assert.match(card, /app\.duties\.length === 0 \? \(/);
    assert.match(card, /今天沒有排定的座號值日。/);
    assert.match(card, /app\.duties\.map\(/);
  });

  it('renders a three-slot keyed track with inert offscreen pages', () => {
    assert.match(weekGridSource, /enterDirection\?: -1 \| 0 \| 1;/);
    assert.match(weekGridSource, /motionToken\?: number;/);
    assert.match(weekGridSource, /enterDirection = 0/);
    assert.match(weekGridSource, /motionToken = 0/);
    assert.ok(!weekGridSource.includes('motionKey'), 'no keyed remount prop');
    assert.ok(!weekGridSource.includes('week-enter-next'));
    assert.ok(!weekGridSource.includes('week-enter-prev'));
    assert.ok(!weekGridSource.includes('week-stage'), 'the persistent stage is replaced by the 3-slot track');

    assert.match(weekGridSource, /const trackRef = useRef<HTMLDivElement \| null>\(null\);/);
    assert.match(weekGridSource, /const slots: readonly \(number \| null\)\[\] = \[prevWeek, week, nextWeek\];/);
    assert.match(weekGridSource, /<div ref=\{trackRef\} className="week-track">/);
    assert.match(weekGridSource, /key=\{pageWeek\}/, 'pages are keyed by week number');
    assert.equal((weekGridSource.match(/<table className="week-table">/g) ?? []).length, 1);
    assert.match(weekGridSource, /<caption className="visually-hidden">\{`第 \$\{week\} 週課表`\}<\/caption>/);
    assert.match(weekGridSource, /aria-pressed=\{isSelected \|\| undefined\}/);
    assert.match(weekGridSource, /'左右滑動可切換上一週或下一週'/);

    // Only the centre page is interactive; neighbours are hidden and inert.
    assert.match(weekGridSource, /aria-hidden=\{active \? undefined : true\} inert=\{active \? undefined : true\}/);
    assert.match(weekGridSource, /className="week-page is-empty"\s*aria-hidden="true"\s*inert/);
    assert.match(weekGridSource, /selected=\{pageWeek === week \? selected : null\}/);
    assert.match(weekGridSource, /active=\{pageWeek === week\}/);

    // The outer glass surface stays the pointer viewport.
    assert.match(weekGridSource, /className="week glass"/);
    assert.match(weekGridSource, /onOpen=\{openSlot\}/);
  });

  it('tracks the pointer 1:1 and settles with a small rAF spring', () => {
    assert.match(weekGridSource, /import\s*\{\s*useEffect,\s*useLayoutEffect,\s*useRef\s*\}\s*from\s*'react'/);
    assert.match(
      weekGridSource,
      /const useIsomorphicLayoutEffect = typeof window !== 'undefined' \? useLayoutEffect : useEffect;/
    );
    assert.match(weekGridSource, /const viewportRef = useRef<HTMLDivElement \| null>\(null\);/);
    assert.match(weekGridSource, /const offsetRef = useRef\(0\);/);
    assert.match(weekGridSource, /const velocityRef = useRef\(0\);/);
    assert.ok(!weekGridSource.includes('useState'), 'pointer frames never trigger a React render');

    // Pointer wiring on the viewport only.
    assert.match(weekGridSource, /onPointerDown=\{onPointerDown\}/);
    assert.match(weekGridSource, /onPointerMove=\{onPointerMove\}/);
    assert.match(weekGridSource, /onPointerUp=\{onPointerUp\}/);
    assert.match(weekGridSource, /onPointerCancel=\{onPointerCancel\}/);
    assert.equal(weekGridSource.match(/onPointerDown=/g)?.length, 1);
    assert.match(weekGridSource, /touchAction:\s*'pan-y pinch-zoom'/);
    assert.match(weekGridSource, /if \(!e\.isPrimary\) return;/);
    assert.match(weekGridSource, /if \(pointerIdRef\.current !== null\) return;/);

    // Intent lock + capture happen once, after ~9px of horizontal travel.
    assert.match(weekGridSource, /resolveGestureIntent\(dx, dy\)/);
    assert.match(weekGridSource, /setPointerCapture\(e\.pointerId\)/);
    assert.match(
      weekGridSource,
      /if \(e\.target !== e\.currentTarget\) return;/,
      'a descendant losing implicit touch capture must not cancel the drag'
    );
    assert.match(weekGridSource, /viewportRef\.current\?\.classList\.add\('is-dragging'\)/);
    assert.match(weekGridSource, /resistOffset\(raw, widthRef\.current, drag\.hasPrev, drag\.hasNext\)/);
    assert.match(weekGridSource, /track\.style\.transform = `translate3d\(\$\{-width \+ visual\}px, 0, 0\)`/);

    // Measurement gates every animation until the viewport has width.
    assert.match(weekGridSource, /viewport\.getBoundingClientRect\(\)\.width/);
    assert.match(weekGridSource, /new ResizeObserver\(measure\)/);
    assert.match(weekGridSource, /observer\.observe\(viewport\)/);
    assert.match(weekGridSource, /if \(!track \|\| width <= 0\) return;/);

    // Release: velocity projection → decide → spring, commit once on settle.
    assert.match(weekGridSource, /addVelocitySample\(drag\.samples, \{ x: e\.clientX, t: nowMs\(\) \}\)/);
    assert.match(weekGridSource, /pointerVelocity\(drag\.samples\)/);
    assert.match(weekGridSource, /decideRelease\(\{/);
    assert.match(weekGridSource, /stepSpring\(/);
    assert.match(
      weekGridSource,
      /velocityRef\.current = Number\.isFinite\(initialVelocity\) \? initialVelocity : 0;/,
      'release velocity is handed to the spring'
    );
    assert.match(weekGridSource, /requestAnimationFrame\(tick\)/);
    assert.match(weekGridSource, /cancelAnimationFrame\(rafRef\.current\)/);
    assert.match(weekGridSource, /pendingSwipeRef\.current = \{ direction, week: drag\.startWeek \+ direction \};/);
    assert.match(weekGridSource, /callback\(direction\);/);
    assert.match(weekGridSource, /onSwipeRef\.current = onSwipeWeek;/);
  });

  it('recenters after a committed swipe and keeps rapid taps continuous', () => {
    assert.match(weekGridSource, /const lastTokenRef = useRef\(motionToken\);/);
    assert.match(weekGridSource, /const prevWeekRef = useRef\(week\);/);
    assert.match(weekGridSource, /const pendingSwipeRef = useRef<PendingSwipe \| null>\(null\);/);
    assert.match(weekGridSource, /\}, \[week, motionToken, enterDirection\]\);/);

    const effectStart = weekGridSource.indexOf('// Recenter after a committed swipe');
    const effectEnd = weekGridSource.indexOf('}, [week, motionToken, enterDirection]);');
    assert.ok(effectStart >= 0 && effectEnd > effectStart);
    const effect = weekGridSource.slice(effectStart, effectEnd);

    assert.match(effect, /const tokenChanged = motionToken !== lastTokenRef\.current;/);
    assert.match(effect, /const weekChanged = week !== previousWeek;/);
    assert.match(effect, /if \(!weekChanged && !tokenChanged\) return;/, 'initial mount is a no-op');
    assert.match(
      effect,
      /if \(pending && weekChanged && week === pending\.week && week - previousWeek === pending\.direction\)/,
      'a committed swipe recenters instead of replaying the slide'
    );
    assert.match(effect, /pendingSwipeRef\.current = null;[\s\S]*?offsetRef\.current = 0;/, 'recenter to 0 before paint');
    assert.match(effect, /resolveEnterStart\(previousOffset, previousWeek, week, enterDirection, widthRef\.current\)/);
    assert.match(effect, /startSpring\(0, carryVelocity\);/);
    assert.match(effect, /const carryVelocity = Math\.abs\(week - previousWeek\) === 1 \? previousVelocity : 0;/);
    assert.match(effect, /Math\.abs\(week - previousWeek\) !== 1/, 'multi-week jumps never slide an unrelated page');
    assert.match(effect, /centerPage\.animate\(/);
    assert.ok(effect.indexOf('offsetRef.current = 0') < effect.indexOf('startSpring(0, carryVelocity)'));
  });

  it('drops translation, drag tracking and springs under reduced motion', () => {
    assert.match(weekGridSource, /import\s*\{\s*prefersReducedMotion\s*\}\s*from\s*'\.\.\/lib\/motion'/);
    assert.ok(!weekGridSource.includes('weekEnterKeyframes'));
    assert.ok(!weekGridSource.includes('resolveWeekEnterTiming'));
    assert.ok(!weekGridSource.includes('stage.animate('), 'no WAAPI keyframe animation');

    const down = weekGridSource.slice(
      weekGridSource.indexOf('const onPointerDown'),
      weekGridSource.indexOf('const onPointerMove')
    );
    assert.match(down, /if \(prefersReducedMotion\(\)\) return;/);

    const effect = weekGridSource.slice(
      weekGridSource.indexOf('// Recenter after a committed swipe'),
      weekGridSource.indexOf('}, [week, motionToken, enterDirection]);')
    );
    assert.match(effect, /if \(\(enterDirection !== 1 && enterDirection !== -1\) \|\| prefersReducedMotion\(\)\)/);
    assert.match(effect, /offsetRef\.current = 0;[\s\S]*?applyTransform\(0\);/, 'week switch is instant');
    assert.ok(
      effect.indexOf('prefersReducedMotion()') < effect.indexOf('WEEK_JUMP_MS'),
      'the jump fade is skipped before reduced motion can reach it'
    );
    assert.ok(
      !weekGridSource.slice(weekGridSource.indexOf('const onPointerDown')).includes('opacity'),
      'no opacity fade during a drag'
    );
  });
});

describe('test wiring', () => {
  it('runs the motion suite from npm test', () => {
    const tests = packageJson.scripts.test.split(/\s+/);
    assert.ok(tests.includes('tests/motion.test.mjs'), 'package.json test script includes motion suite');
  });
});
