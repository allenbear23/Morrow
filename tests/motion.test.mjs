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

const REPO_ROOT = resolve(import.meta.dirname, '..');
const foundationCss = readFileSync(resolve(REPO_ROOT, 'web/src/styles/foundation.css'), 'utf8');
const appCss = readFileSync(resolve(REPO_ROOT, 'web/src/styles/app.css'), 'utf8');
const packageJson = JSON.parse(readFileSync(resolve(REPO_ROOT, 'package.json'), 'utf8'));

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
    assert.ok(keyframeNames.length >= 6, 'expected sheet, week, toast, fade and pulse keyframes');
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

  it('uses a directional spring slide for week changes', () => {
    assert.match(
      cssBlock(appCss, '.week-stage.week-enter-next'),
      /animation:\s*week-enter-next\s+var\(--spring-snappy-duration\)\s+var\(--spring-snappy\)\s+both/
    );
    assert.match(
      cssBlock(appCss, '.week-stage.week-enter-prev'),
      /animation:\s*week-enter-prev\s+var\(--spring-snappy-duration\)\s+var\(--spring-snappy\)\s+both/
    );
    const next = cssBlock(appCss, '@keyframes week-enter-next');
    const prev = cssBlock(appCss, '@keyframes week-enter-prev');
    assert.match(next, /translateX\(18px\)/);
    assert.match(prev, /translateX\(-18px\)/);
    assert.match(cssBlock(appCss, '.week-stage'), /min-width:\s*0/);
  });

  it('gives press feedback without animating layout', () => {
    const button = cssBlock(appCss, '.button');
    assert.match(button, /transition:\s*transform\s+var\(--spring-press-duration\)\s+var\(--spring-press\)/);
    assert.match(cssBlock(appCss, '.button:active:not(:disabled)'), /transform:\s*scale\(0\.975\)/);

    const iconButton = cssBlock(appCss, '.icon-button');
    assert.match(iconButton, /transition:\s*transform\s+var\(--spring-press-duration\)\s+var\(--spring-press\)/);
    assert.match(cssBlock(appCss, '.icon-button:active:not(:disabled)'), /transform:\s*scale\(0\.96\)/);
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
      '.week-stage',
      '.toast',
      '.skeleton-line',
      '.button:active:not(:disabled)',
      '.icon-button:active:not(:disabled)',
    ]) {
      assert.ok(reduced.includes(selector), `reduced motion covers ${selector}`);
    }

    // Opacity-only fades replace slides; no transform-based movement remains.
    assert.ok(!reduced.includes('translateX('), 'no horizontal slide under reduced motion');
    assert.ok(!reduced.includes('scale('), 'no scale under reduced motion');
    assert.match(reduced, /\.week-stage\.week-enter-next[\s\S]*?animation:\s*fade-in/);
    assert.match(reduced, /\.skeleton-line\s*\{\s*animation:\s*none\s*!important/);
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
    assert.match(timetableSource, /motionKey=\{weekMotion\.token\}/);
    assert.match(timetableSource, /onSwipeWeek=\{\(delta\) => \{ goToWeek\(\(week \?\? current \?\? 1\) \+ delta, delta\); \}\}/);
  });

  it('renders a keyed week stage without disturbing the touch surface', () => {
    assert.match(weekGridSource, /enterDirection\?: -1 \| 0 \| 1;/);
    assert.match(weekGridSource, /motionKey\?: number;/);
    assert.match(weekGridSource, /enterDirection = 0/);
    assert.match(weekGridSource, /const stageClass = `week-stage\$\{enterDirection === 1 \? ' week-enter-next' : enterDirection === -1 \? ' week-enter-prev' : ''\}`/);
    assert.match(weekGridSource, /<div key=\{motionKey\} className=\{stageClass\}>/);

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

  it('does not animate the initial week load', () => {
    assert.ok(
      timetableSource.includes('{ direction: 0, token: 0 }'),
      'initial direction is neutral'
    );
    assert.ok(weekGridSource.includes('enterDirection = 0'), 'WeekGrid defaults to no direction');
    assert.ok(
      !/week-enter-(next|prev)'?\s*\}/.test(weekGridSource.split('const stageClass')[0]),
      'no unconditional enter class before stageClass'
    );
  });
});

describe('test wiring', () => {
  it('runs the motion suite from npm test', () => {
    const tests = packageJson.scripts.test.split(/\s+/);
    assert.ok(tests.includes('tests/motion.test.mjs'), 'package.json test script includes motion suite');
  });
});
