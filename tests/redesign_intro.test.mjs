import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  REDESIGN_INTRO_EVENT,
  REDESIGN_INTRO_STORAGE_KEY,
  REDESIGN_INTRO_TIMING,
  isIntroBlocking,
  parseIntroQuery,
  shouldShowRedesignIntro,
  timingForReducedMotion,
} from '../web/src/lib/redesignIntro.ts';

const REPO_ROOT = resolve(import.meta.dirname, '..');
const read = (path) => readFileSync(resolve(REPO_ROOT, path), 'utf8');

const css = read('web/src/styles/redesign-intro.css');
const component = read('web/src/components/RedesignIntro.tsx');
const bootScript = read('web/public/redesign-intro-boot.js');
const layout = read('web/src/app/layout.tsx');
const store = read('web/src/lib/store.tsx');
const readme = read('README.md');

/** Remove CSS comments so audit regexes only inspect real declarations. */
function stripComments(source) {
  return source.replace(/\/\*[\s\S]*?\*\//g, '');
}

/** Extract a brace-delimited block whose opening brace is at `openIndex`. */
function blockAt(source, openIndex) {
  let depth = 0;
  for (let i = openIndex; i < source.length; i += 1) {
    if (source[i] === '{') depth += 1;
    if (source[i] === '}') {
      depth -= 1;
      if (depth === 0) return { body: source.slice(openIndex + 1, i), end: i };
    }
  }
  throw new Error('unclosed CSS block');
}

/** Extract the first CSS rule block for `selector`. */
function cssBlock(source, selector) {
  const start = source.indexOf(selector);
  assert.ok(start >= 0, `expected to find ${selector}`);
  const open = source.indexOf('{', start + selector.length - 1);
  assert.ok(open >= 0, `expected opening brace after ${selector}`);
  return blockAt(source, open).body;
}

/** Extract the @media (prefers-reduced-motion: reduce) block. */
function reducedMotionBlock(source) {
  const start = source.indexOf('@media (prefers-reduced-motion: reduce)');
  assert.ok(start >= 0, 'reduced-motion media block exists');
  const open = source.indexOf('{', start);
  return blockAt(source, open).body;
}

describe('redesign intro timing and query contract', () => {
  it('pins storage key, event name and Apple-HIG timing bands', () => {
    assert.equal(REDESIGN_INTRO_STORAGE_KEY, 'morrow_redesign_intro_v1');
    assert.equal(REDESIGN_INTRO_EVENT, 'morrow:intro-finished');
    assert.deepEqual(REDESIGN_INTRO_TIMING, {
      autoDismissMs: 2800,
      exitMs: 520,
      reducedAutoDismissMs: 1200,
      reducedExitMs: 140,
    });

    assert.ok(REDESIGN_INTRO_TIMING.autoDismissMs >= 2400 && REDESIGN_INTRO_TIMING.autoDismissMs <= 3200);
    assert.ok(REDESIGN_INTRO_TIMING.exitMs >= 450 && REDESIGN_INTRO_TIMING.exitMs <= 600);
    assert.ok(REDESIGN_INTRO_TIMING.reducedAutoDismissMs <= 1500);
    assert.ok(REDESIGN_INTRO_TIMING.reducedExitMs <= 150);
    assert.ok(REDESIGN_INTRO_TIMING.reducedAutoDismissMs < REDESIGN_INTRO_TIMING.autoDismissMs);
    assert.ok(REDESIGN_INTRO_TIMING.reducedExitMs < REDESIGN_INTRO_TIMING.exitMs);
    assert.ok(REDESIGN_INTRO_TIMING.reducedExitMs <= 150, 'reduced exit within HIG 150ms ceiling');

    assert.deepEqual(timingForReducedMotion(true), { autoDismissMs: 1200, exitMs: 140 });
    assert.deepEqual(timingForReducedMotion(false), { autoDismissMs: 2800, exitMs: 520 });
  });

  it('parses the intro query override tolerantly', () => {
    const cases = [
      ['', 'auto'],
      ['?', 'auto'],
      ['intro=', 'auto'],
      ['?x=1', 'auto'],
      ['?intro=yes', 'auto'],
      ['?intro=1', 'force'],
      ['intro=1', 'force'],
      ['?foo=bar&intro=true', 'force'],
      ['?intro=0', 'suppress'],
      ['intro=0', 'suppress'],
      ['?intro=false', 'suppress'],
      ['?intro=TRUE', 'auto'],
    ];
    for (const [search, expected] of cases) {
      assert.equal(parseIntroQuery(search), expected, `parseIntroQuery(${JSON.stringify(search)})`);
    }
  });

  it('shows the intro only for unseen browsers or explicit force', () => {
    assert.equal(shouldShowRedesignIntro({ search: '', storedValue: null }), true);
    assert.equal(shouldShowRedesignIntro({ search: '', storedValue: '0' }), true);
    assert.equal(shouldShowRedesignIntro({ search: '', storedValue: '' }), true);
    assert.equal(shouldShowRedesignIntro({ search: '', storedValue: '1' }), false);
    assert.equal(shouldShowRedesignIntro({ search: '?intro=1', storedValue: '1' }), true);
    assert.equal(shouldShowRedesignIntro({ search: '?intro=true', storedValue: '1' }), true);
    assert.equal(shouldShowRedesignIntro({ search: '?intro=0', storedValue: null }), false);
    assert.equal(shouldShowRedesignIntro({ search: '?intro=false', storedValue: null }), false);
    assert.equal(shouldShowRedesignIntro({ search: '?intro=off', storedValue: '1' }), false);
  });

  it('treats armed/playing/leaving as blocking and everything else as idle', () => {
    for (const value of ['armed', 'playing', 'leaving']) {
      assert.equal(isIntroBlocking(value), true, `${value} blocks login prompts`);
    }
    for (const value of [undefined, '', 'off', 'done', 'playing ', 'ARMED']) {
      assert.equal(isIntroBlocking(value), false, `${JSON.stringify(value)} does not block`);
    }
  });
});

/** Execute the classic browser boot script against a minimal fake DOM. */
function runBoot({ search = '', stored = null, throwStorage = false } = {}) {
  const timers = [];
  const events = [];
  const root = { dataset: {} };
  let getCalls = 0;

  class FakeEvent {
    constructor(type) {
      this.type = type;
    }
  }

  const window = {
    location: { search },
    localStorage: {
      getItem(key) {
        getCalls += 1;
        assert.equal(key, REDESIGN_INTRO_STORAGE_KEY);
        if (throwStorage) throw new Error('storage blocked');
        return stored;
      },
    },
    dispatchEvent(event) {
      events.push(event);
      return true;
    },
    Event: FakeEvent,
  };

  const sandbox = {
    window,
    document: { documentElement: root },
    URLSearchParams,
    Event: FakeEvent,
    setTimeout(fn, ms) {
      timers.push({ fn, ms });
      return timers.length;
    },
  };

  vm.runInNewContext(bootScript, sandbox, { filename: 'redesign-intro-boot.js' });
  return { root, timers, events, getCalls };
}

describe('redesign intro boot script (pre-paint arming)', () => {
  it('is a classic external script without module syntax', () => {
    assert.match(bootScript, /^\/\*/);
    assert.doesNotMatch(bootScript, /^\s*(?:import|export)\b/m);
    assert.ok(bootScript.includes(`'${REDESIGN_INTRO_STORAGE_KEY}'`));
    assert.ok(bootScript.includes(`'${REDESIGN_INTRO_EVENT}'`));
  });

  it('arms fresh browsers, skips seen browsers and honors query overrides', () => {
    const cases = [
      { search: '', stored: null, armed: true },
      { search: '', stored: '0', armed: true },
      { search: '', stored: '1', armed: false },
      { search: '?intro=1', stored: '1', armed: true },
      { search: '?intro=true', stored: '1', armed: true },
      { search: '?intro=0', stored: null, armed: false },
      { search: '?intro=false', stored: null, armed: false },
      { search: '?intro=yes', stored: '1', armed: false },
      { search: '?intro=1', stored: null, armed: true },
    ];
    for (const { search, stored, armed } of cases) {
      const result = runBoot({ search, stored });
      assert.equal(result.root.dataset.intro === 'armed', armed, `boot ${search || '(none)'} / seen=${stored}`);
      // The boot decision matches the pure TS decision for every non-throwing case.
      assert.equal(armed, shouldShowRedesignIntro({ search, storedValue: stored }));
      if (armed) {
        assert.equal(result.timers.length, 1, 'armed run schedules the hydration failsafe');
      } else {
        assert.equal(result.timers.length, 0, 'unarmed run schedules no timers');
      }
    }
  });

  it('fails closed on blocked storage in auto mode but still honors forced replay', () => {
    const auto = runBoot({ search: '', throwStorage: true });
    assert.equal(auto.root.dataset.intro, undefined);
    assert.equal(auto.timers.length, 0);

    const forced = runBoot({ search: '?intro=1', throwStorage: true });
    assert.equal(forced.root.dataset.intro, 'armed');
    assert.equal(forced.timers.length, 1);
  });

  it('clears a stuck armed state after 9s and emits the finished event once', () => {
    const result = runBoot({ search: '', stored: null });
    assert.equal(result.root.dataset.intro, 'armed');
    assert.equal(result.timers.length, 1);
    assert.equal(result.timers[0].ms, 9000);
    assert.equal(result.events.length, 0);

    result.timers[0].fn();
    assert.equal(result.root.dataset.intro, undefined);
    assert.equal(result.events.length, 1);
    assert.equal(result.events[0].type, REDESIGN_INTRO_EVENT);

    // A second invocation (e.g. duplicate timer) is a no-op.
    result.timers[0].fn();
    assert.equal(result.events.length, 1);
  });

  it('leaves a hydrated/playing overlay untouched when the failsafe fires', () => {
    const result = runBoot({ search: '', stored: null });
    result.root.dataset.intro = 'playing';
    result.timers[0].fn();
    assert.equal(result.root.dataset.intro, 'playing');
    assert.equal(result.events.length, 0);
  });

  it('never throws when query parsing or dispatch support is missing', () => {
    const root = { dataset: {} };
    const windowObj = {
      location: { search: '?intro=1' },
      localStorage: { getItem: () => null },
    };
    const sandbox = {
      window: windowObj,
      document: { documentElement: root },
      setTimeout: () => 1,
    };
    assert.doesNotThrow(() => vm.runInNewContext(bootScript, sandbox));
    // URLSearchParams is absent in this sandbox, so mode stays auto and fresh storage arms.
    assert.equal(root.dataset.intro, 'armed');
  });
});

describe('redesign intro component behavior contract', () => {
  it('is a client component using the shared contract, MoFace and reduced motion', () => {
    assert.match(component, /^'use client';/);
    assert.match(component, /import \{ MoFace \} from '\.\/MoFace';/);
    assert.match(component, /import \{ prefersReducedMotion \} from '\.\.\/lib\/motion';/);
    assert.match(component, /from '\.\.\/lib\/redesignIntro';/);
    assert.match(component, /REDESIGN_INTRO_EVENT/);
    assert.match(component, /REDESIGN_INTRO_STORAGE_KEY/);
    assert.match(component, /reducedMotionRef\.current = prefersReducedMotion\(\)/);
    assert.match(component, /timingForReducedMotion\(reducedMotionRef\.current\)/);
    assert.match(component, /const \[phase, setPhase\] = useState<Phase>\('armed'\)/);
    assert.match(component, /if \(phase === 'off'\) return null;/);
    assert.ok(!component.includes('dangerouslySetInnerHTML'));
  });

  it('renders the agreed accessible dialog markup, copy and CSS hooks', () => {
    for (const text of [
      'Morrow 全新改版',
      '我們重新設計了',
      'Morrow',
      '更安靜、更清晰，也更順手。從課表到提醒，每一處都為班級的每一天重新琢磨。',
      '點一下任意處繼續',
      '跳過開場',
      '我們重新設計了 Morrow',
    ]) {
      assert.ok(component.includes(text), `component includes copy: ${text}`);
    }
    for (const token of [
      'className="redesign-intro"',
      'data-phase={phase}',
      'role="dialog"',
      'aria-modal="true"',
      'aria-labelledby="redesign-intro-title"',
      'aria-describedby="redesign-intro-desc"',
      'tabIndex={-1}',
      'redesign-intro-field',
      'redesign-intro-orb redesign-intro-orb-clay',
      'redesign-intro-orb redesign-intro-orb-blue',
      'redesign-intro-orb redesign-intro-orb-oat',
      'redesign-intro-content',
      'redesign-intro-mark',
      'data-intro-item="mark"',
      'redesign-intro-halo',
      'redesign-intro-tile',
      '<MoFace size={72} />',
      'redesign-intro-eyebrow',
      'data-intro-item="eyebrow"',
      'redesign-intro-eyebrow-dot',
      'redesign-intro-title',
      'data-intro-item="line-1"',
      'data-intro-item="line-2"',
      'redesign-intro-wordmark',
      'redesign-intro-desc',
      'data-intro-item="desc"',
      'redesign-intro-rule',
      'data-intro-item="rule"',
      'redesign-intro-foot',
      'data-intro-item="foot"',
      'redesign-intro-hint',
      'redesign-intro-skip',
    ]) {
      assert.ok(component.includes(token), `component includes markup hook: ${token}`);
    }
    for (const value of ['mark', 'eyebrow', 'line-1', 'line-2', 'desc', 'rule', 'foot']) {
      assert.ok(component.includes(`data-intro-item="${value}"`), `intro item ${value}`);
    }
  });

  it('wires the armed -> playing -> leaving -> off phase machine to data-intro', () => {
    assert.match(component, /document\.documentElement\.dataset\.intro = 'playing'/);
    assert.match(component, /document\.documentElement\.dataset\.intro = 'leaving'/);
    assert.match(component, /delete document\.documentElement\.dataset\.intro/);
    assert.match(component, /window\.dispatchEvent\(new Event\(REDESIGN_INTRO_EVENT\)\)/);
    assert.match(component, /localStorage\.setItem\(REDESIGN_INTRO_STORAGE_KEY,\s*'1'\)/);
    assert.match(component, /requestAnimationFrame/);
    assert.match(component, /cancelAnimationFrame/);
    assert.match(component, /clearTimeout\(/);
    assert.match(component, /let cancelled = false/);
    assert.match(
      component,
      /const detachBlockers = \(\) => \{[\s\S]*removeEventListener\('keydown'[\s\S]*removeEventListener\('wheel'[\s\S]*removeEventListener\('touchmove'/
    );
    assert.match(component, /return \(\) => \{[\s\S]*detachBlockers\(\);/);
  });

  it('supports click/tap, skip button, keyboard and Tab trapping', () => {
    assert.ok(!component.includes('onPointerDown'), 'dismisses on click, never pointerdown (touch click-through)');
    assert.match(component, /onClick=\{\(event\) => \{[\s\S]*?if \(event\.button === 0\) dismiss\(\);[\s\S]*?\n      \}\}/);
    assert.match(component, /onClick=\{\(event\) => \{\s*event\.stopPropagation\(\);\s*dismiss\(\);/);
    for (const key of ['Escape', 'Enter', "' '", 'Space', 'Spacebar']) {
      assert.ok(component.includes(key), `keyboard dismissal includes ${key}`);
    }
    for (const key of ['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End']) {
      assert.ok(component.includes(`'${key}'`), `scroll key blocked: ${key}`);
    }
    assert.match(component, /event\.key === 'Tab'/);
    assert.match(component, /skipRef\.current\?\.focus\(\{ preventScroll: true \}\)/);
    assert.match(component, /preventDefault\(\)/);
    assert.match(component, /addEventListener\('wheel',\s*onBackgroundScroll,\s*\{ passive: false \}\)/);
    assert.match(component, /addEventListener\('touchmove',\s*onBackgroundScroll,\s*\{ passive: false \}\)/);
    assert.match(component, /root\.focus\(\{ preventScroll: true \}\)/);
    assert.match(component, /opener\.focus\(\{ preventScroll: true \}\)/);
  });

  it('makes the page behind the intro inert and never swallows typing or zoom gestures', () => {
    assert.match(component, /el\.setAttribute\('inert', ''\)/);
    assert.match(component, /el\.removeAttribute\('inert'\)/);
    assert.match(component, /document\.addEventListener\('focusin', onFocusIn\)/);
    assert.match(component, /document\.removeEventListener\('focusin', onFocusIn\)/);
    assert.match(component, /root\.contains\(target\)/);
    assert.match(component, /if \(isEditable\(event\.target\)\) return;/);
    assert.match(
      component,
      /event\.target instanceof Element && event\.target\.closest\('dialog\[open\]'\)/
    );
    assert.match(component, /event\.type === 'wheel' && \(event as WheelEvent\)\.ctrlKey/);
    assert.match(component, /event\.type === 'touchmove' && \(event as TouchEvent\)\.touches\.length > 1/);
    // Blockers are released on dismiss and on effect cleanup.
    assert.match(component, /restoreInert\(\);/);
    assert.match(component, /clearBlockersRef\.current = detachBlockers;/);
    assert.match(component, /clearBlockersRef\.current\?\.\(\);/);
  });

  it('releases data-intro and the finished event if unmounted mid-scene', () => {
    assert.match(component, /let advanced = false;/);
    assert.match(component, /advanced = true;/);
    assert.match(
      component,
      /if \(advanced && !finishedRef\.current\) \{[\s\S]*?delete document\.documentElement\.dataset\.intro;[\s\S]*?window\.dispatchEvent\(new Event\(REDESIGN_INTRO_EVENT\)\)/
    );
    assert.match(
      component,
      /const lingering = document\.documentElement\.dataset\.intro;[\s\S]*?lingering === 'playing' \|\| lingering === 'leaving'[\s\S]*?delete document\.documentElement\.dataset\.intro;/
    );
  });

  it('has a CSS rule for every redesign-intro class used by the component', () => {
    const classes = new Set([...component.matchAll(/redesign-intro(?:-[a-z0-9-]+)?/g)].map((match) => match[0]));
    assert.ok(classes.size >= 20, 'component uses a rich class set');
    const cssWithoutComments = stripComments(css);
    for (const className of classes) {
      assert.ok(cssWithoutComments.includes(`.${className}`), `CSS styles .${className}`);
    }
  });
});

describe('redesign intro CSS motion and theming', () => {
  const clean = stripComments(css);
  const reduced = stripComments(reducedMotionBlock(css));

  it('stays hidden until pre-armed and uses an opaque fixed viewport layer', () => {
    const root = cssBlock(clean, '.redesign-intro {');
    assert.match(root, /display:\s*none;/);
    assert.match(root, /position:\s*fixed;/);
    assert.match(root, /inset:\s*0;/);
    assert.match(root, /z-index:\s*60;/);
    assert.match(root, /background-color:\s*var\(--field-base\);/);
    assert.match(root, /height:\s*100dvh;/);
    assert.match(root, /overflow:\s*hidden;/);
    assert.match(root, /overscroll-behavior:\s*contain;/);
    assert.match(
      clean,
      /html\[data-intro="armed"\] \.redesign-intro,\s*html\[data-intro="playing"\] \.redesign-intro,\s*html\[data-intro="leaving"\] \.redesign-intro\s*\{\s*display:\s*grid;/
    );
    assert.ok(!/body\s*\{[^}]*overflow:\s*hidden/.test(clean), 'does not globally lock page scroll');
  });

  it('mirrors the JS exit timings and uses the iOS drawer curve for the curtain lift', () => {
    const root = cssBlock(clean, '.redesign-intro {');
    assert.match(root, /--intro-exit-duration:\s*520ms;/);
    assert.match(root, /--intro-reduced-exit-duration:\s*140ms;/);
    const exitMs = Number(/--intro-exit-duration:\s*(\d+)ms/.exec(clean)[1]);
    const reducedExitMs = Number(/--intro-reduced-exit-duration:\s*(\d+)ms/.exec(clean)[1]);
    assert.equal(exitMs, REDESIGN_INTRO_TIMING.exitMs);
    assert.equal(reducedExitMs, REDESIGN_INTRO_TIMING.reducedExitMs);

    const leaving = cssBlock(clean, '.redesign-intro[data-phase="leaving"] {');
    assert.match(leaving, /pointer-events:\s*none;/);
    assert.match(leaving, /transform:\s*translate3d\(0,\s*-100%,\s*0\);/);
    assert.match(leaving, /transition:\s*transform var\(--intro-exit-duration\) var\(--chrome-ease-drawer\);/);
    assert.match(leaving, /will-change:\s*transform;/);

    const outsideReduced = clean.replace(reducedMotionBlock(clean), '');
    assert.equal([...outsideReduced.matchAll(/\bwill-change\s*:/g)].length, 1, 'will-change only during leaving');
    assert.equal([...clean.matchAll(/\bwill-change\s*:/g)].length, 2, 'reduced block resets will-change');
  });

  it('uses spring tokens and staggered, interruptible transitions from non-zero poses', () => {
    for (const token of [
      'var(--spring-smooth)',
      'var(--spring-smooth-duration)',
      'var(--spring-snappy)',
      'var(--spring-snappy-duration)',
      'var(--spring-press)',
      'var(--spring-press-duration)',
      'var(--ease-out-quart)',
      'var(--chrome-ease-drawer)',
    ]) {
      assert.ok(clean.includes(token), `intro CSS uses motion token ${token}`);
    }
    assert.doesNotMatch(clean, /transition:\s*all\b/);
    assert.doesNotMatch(clean, /\bscale(?:X|Y|3d)?\(\s*0(?:\.0+)?\s*[,)]/, 'never animate scale from 0');
    assert.doesNotMatch(clean, /\bfilter\s*:/, 'does not animate filter');
    assert.doesNotMatch(clean, /\bbackdrop-filter\s*:/, 'avoids moving backdrop-filter layers');

    const delays = [];
    for (const delay of ['0ms', '120ms', '180ms', '250ms', '380ms', '520ms', '720ms']) {
      const index = clean.indexOf(`--intro-delay: ${delay};`);
      assert.ok(index >= 0, `stagger delay ${delay} defined`);
      delays.push(index);
    }
    assert.deepEqual([...delays].sort((a, b) => a - b), delays, 'delays are authored in ascending order');

    const playing = clean.slice(
      clean.indexOf('.redesign-intro[data-phase="playing"] [data-intro-item]'),
      clean.indexOf('/* ---------- Leaving')
    );
    assert.match(playing, /transition-property:\s*opacity,\s*transform;/);
    assert.match(playing, /transition-duration:\s*var\(--intro-duration,\s*var\(--spring-snappy-duration\)\);/);
    assert.match(playing, /transition-timing-function:\s*var\(--intro-ease,\s*var\(--spring-snappy\)\);/);
    assert.match(playing, /transition-delay:\s*var\(--intro-delay,\s*0ms\);/);
    assert.match(playing, /--intro-delay:\s*720ms;[\s\S]*redesign-intro-foot/);

    const leavingItems = clean.slice(
      clean.indexOf('.redesign-intro[data-phase="leaving"] [data-intro-item]'),
      clean.indexOf('/* ---------- Short viewports')
    );
    assert.match(leavingItems, /opacity:\s*0;/);
    assert.match(leavingItems, /transition-duration:\s*200ms;/);
    assert.match(leavingItems, /transition-delay:\s*0ms;/);
  });

  it('only animates compositor-friendly properties in keyframes and drifts are slow/subtle', () => {
    const names = [...clean.matchAll(/@keyframes\s+([\w-]+)/g)].map((match) => match[1]);
    assert.ok(names.length >= 1 && names.length <= 3, 'only the ambient orb drift keyframes');
    for (const name of names) {
      const at = clean.indexOf(`@keyframes ${name}`);
      const open = clean.indexOf('{', at);
      const body = blockAt(clean, open).body;
      const properties = [...body.matchAll(/(?:^|[;{\s])([a-z-]+)\s*:/g)].map((match) => match[1]);
      assert.ok(properties.length > 0);
      for (const property of properties) {
        assert.ok(['transform', 'opacity', 'translate'].includes(property), `${name} animates ${property}`);
      }
      assert.doesNotMatch(body, /\b(?:width|height|top|left|margin|padding)\s*:/);
    }
    const driftDurations = [...clean.matchAll(/animation:\s*redesign-intro-drift-\w+\s+(\d+)s\s+ease-in-out infinite alternate/g)];
    assert.ok(driftDurations.length >= 1);
    for (const match of driftDurations) {
      assert.ok(Number(match[1]) >= 9, 'orb drift is slow (>= 9s)');
    }
  });

  it('defines self-contained light, dark and contrast-aware theme styles', () => {
    assert.match(clean, /@media \(prefers-color-scheme: dark\)\s*\{\s*:root:not\(\[data-theme="light"\]\) \.redesign-intro\s*\{/);
    assert.match(clean, /:root\[data-theme="dark"\] \.redesign-intro\s*\{/);
    assert.ok(clean.includes('var(--clay-text)'), 'wordmark uses the accessible clay text token');
    assert.ok(clean.includes('var(--text-primary)'));
    assert.ok(clean.includes('var(--text-secondary)'));
    assert.ok(!/#[0-9a-fA-F]{3,8}/.test(cssBlock(clean, '.redesign-intro-title {')), 'title color comes from tokens');
  });

  it('wraps the description at phrase boundaries without splitting CJK words', () => {
    const desc = cssBlock(clean, '.redesign-intro-desc {');
    assert.match(desc, /word-break:\s*keep-all;/);
    assert.match(desc, /overflow-wrap:\s*anywhere;/);
  });

  it('keeps text-mix contrast comfortable and covers compact landscape and forced colors', () => {
    const root = cssBlock(clean, '.redesign-intro {');
    assert.match(
      root,
      /--intro-eyebrow-color:\s*color-mix\(in srgb, var\(--text-tertiary\) 35%, var\(--text-secondary\)\);/
    );
    assert.match(
      root,
      /--intro-hint-color:\s*color-mix\(in srgb, var\(--text-tertiary\) 40%, var\(--text-secondary\)\);/
    );

    const compactAt = clean.indexOf('@media (max-height: 420px)');
    assert.ok(compactAt >= 0, 'landscape phone tier exists');
    const compact = blockAt(clean, clean.indexOf('{', compactAt)).body;
    assert.match(compact, /--intro-mark-size:\s*60px;/);
    assert.match(compact, /--intro-face-size:\s*40px;/);
    assert.match(compact, /\.redesign-intro-hint\s*\{\s*display:\s*none;\s*\}/);
    assert.match(
      compact,
      /\.redesign-intro-foot\s*\{\s*gap:\s*0;\s*padding:\s*2px 0 calc\(8px \+ env\(safe-area-inset-bottom\)\);\s*\}/
    );

    const forcedAt = clean.indexOf('@media (forced-colors: active)');
    assert.ok(forcedAt >= 0, 'forced-colors fallback exists');
    const forced = blockAt(clean, clean.indexOf('{', forcedAt)).body;
    assert.match(forced, /\.redesign-intro-skip\s*\{\s*border:\s*1px solid ButtonText;\s*\}/);
  });

  it('reduces motion to <=150ms opacity-only fades with no transforms or orb drift', () => {
    assert.ok(reduced.length > 0);
    assert.match(reduced, /\.redesign-intro \[data-intro-item\],\s*\.redesign-intro \.redesign-intro-halo,\s*\.redesign-intro \.redesign-intro-rule\s*\{\s*transform:\s*none !important;/);
    assert.match(reduced, /\.redesign-intro \.redesign-intro-orb\s*\{\s*animation:\s*none !important;\s*transform:\s*none !important;/);
    assert.match(reduced, /\.redesign-intro\[data-phase="playing"\] \[data-intro-item\]\s*\{\s*opacity:\s*1 !important;\s*transition:\s*opacity 140ms linear !important;/);
    assert.match(
      reduced,
      /\.redesign-intro\[data-phase="leaving"\]\s*\{\s*opacity:\s*0 !important;\s*transform:\s*none !important;\s*transition:\s*opacity var\(--intro-reduced-exit-duration,\s*140ms\) linear !important;\s*will-change:\s*auto !important;\s*pointer-events:\s*none;/
    );
    assert.doesNotMatch(reduced, /(?:translate3d|translateY|translateX|scale)\(/, 'reduced block has no transforms');
    assert.match(
      reduced,
      /\.redesign-intro\[data-phase="leaving"\] \[data-intro-item\]\s*\{\s*opacity:\s*1 !important;\s*transform:\s*none !important;[\s\S]*?transition:\s*opacity 140ms linear !important;/
    );
    const durations = [...reduced.matchAll(/(\d+)ms/g)].map((match) => Number(match[1]));
    assert.ok(durations.length > 0);
    for (const ms of durations) {
      assert.ok(ms <= 140, `reduced duration ${ms}ms within 150ms HIG ceiling`);
    }
    assert.ok((reduced.match(/!important/g) ?? []).length >= 10, 'reduced rules beat the global kill switch');
  });
});

describe('redesign intro wiring and docs', () => {
  it('loads the boot script before paint, intro CSS last and mounts the overlay after AppProvider', () => {
    const appCssAt = layout.indexOf("import '../styles/app.css';");
    const chromeAt = layout.indexOf("import '../styles/chrome-motion.css';");
    const introCssAt = layout.indexOf("import '../styles/redesign-intro.css';");
    assert.ok(appCssAt >= 0 && chromeAt > appCssAt && introCssAt > chromeAt, 'intro CSS loads after chrome motion');

    const themeBootAt = layout.indexOf('<script src="/theme-boot.js" />');
    const introBootAt = layout.indexOf('<script src="/redesign-intro-boot.js" />');
    const headEndAt = layout.indexOf('</head>');
    assert.ok(themeBootAt >= 0 && introBootAt > themeBootAt && introBootAt < headEndAt, 'boot script runs in head after theme boot');
    assert.ok(!layout.includes('<Script'), 'uses plain synchronous script like theme-boot');

    assert.match(layout, /import \{ RedesignIntro \} from '\.\.\/components\/RedesignIntro';/);
    const providerEndAt = layout.indexOf('</AppProvider>');
    const introAt = layout.indexOf('<RedesignIntro />');
    assert.ok(providerEndAt >= 0 && introAt > providerEndAt, 'overlay mounts after AppProvider at body level');
    assert.ok(introAt < layout.indexOf('</body>'));
  });

  it('defers pending-slot, failed-LIFF and auto-login sheets while the intro is blocking, then releases them', () => {
    assert.match(store, /import \{ isIntroBlocking, REDESIGN_INTRO_EVENT \} from '\.\/redesignIntro';/);
    assert.match(store, /const \[introGate, setIntroGate\] = useState\(0\)/);
    assert.equal([...store.matchAll(/isIntroBlocking\(document\.documentElement\.dataset\.intro\)/g)].length, 3);

    // Shared deferred-runner registers a once listener and cleans up on unmount.
    assert.match(
      store,
      /const runAfterIntro = \(callback: \(\) => void\) => \{[\s\S]*?if \(!cancelled\) callback\(\);[\s\S]*?window\.addEventListener\(REDESIGN_INTRO_EVENT, onFinished, \{ once: true \}\)[\s\S]*?introListenerCleanups\.push/
    );
    assert.match(store, /for \(const remove of introListenerCleanups\) remove\(\);/);

    // Pending slot sheet waits for the intro so a native top-layer dialog never
    // opens above the overlay.
    assert.match(
      store,
      /const openPendingSlot = \(\) => \{[\s\S]*?writeLocal\(KEYS\.pendingSlot, null\);[\s\S]*?setSheet\(\(current\) => current \?\? \{ kind: 'slot', slot \}\);[\s\S]*?\};[\s\S]*?isIntroBlocking\(document\.documentElement\.dataset\.intro\)[\s\S]*?runAfterIntro\(openPendingSlot\);/
    );

    // Session-restore loginReason is queued until the finished event, respecting cancellation.
    assert.match(
      store,
      /if \(loginReason && !\/\^\\\/admin[\s\S]*?isIntroBlocking\(document\.documentElement\.dataset\.intro\)[\s\S]*?runAfterIntro\(\(\) =>\s*setSheet\(\(current\) => current \?\? \{ kind: 'login', auto: true, reason: loginReason \}\)/
    );
    assert.match(
      store,
      /const onFinished = \(\) => \{\s*if \(!cancelled\) callback\(\);\s*\};/
    );

    // The auto-login prompt waits without marking itself prompted, then retries on introGate.
    const autoLogin = store.slice(store.indexOf('Ask visitors to sign in'), store.indexOf('}, [sessionReady, user, introGate]);'));
    assert.ok(autoLogin.length > 0);
    const blockingAt = autoLogin.indexOf('isIntroBlocking(document.documentElement.dataset.intro)');
    const listenerAt = autoLogin.indexOf('window.addEventListener(REDESIGN_INTRO_EVENT, onIntroFinished)');
    const promptAt = autoLogin.indexOf('autoLoginPrompted.current = true;\n    setSheet((current) =>');
    assert.ok(blockingAt >= 0 && listenerAt > blockingAt, 'subscribes before deferring');
    assert.ok(promptAt > listenerAt, 'prompt runs only after the deferred branch');
    assert.match(autoLogin, /return \(\) => window\.removeEventListener\(REDESIGN_INTRO_EVENT, onIntroFinished\);/);
    assert.match(autoLogin, /setIntroGate\(\(count\) => count \+ 1\)/);
    assert.ok(store.includes('}, [sessionReady, user, introGate]);'));
  });

  it('documents the one-time storage key, replay/suppress params and reduced motion', () => {
    assert.ok(readme.includes('morrow_redesign_intro_v1'));
    assert.ok(readme.includes('?intro=1'));
    assert.ok(readme.includes('?intro=0'));
    assert.ok(readme.includes('prefers-reduced-motion'));
    assert.ok(readme.includes('redesign-intro-boot.js'));
    assert.ok(readme.includes('跳過開場'));
  });
});
