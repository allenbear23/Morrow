import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { SHEET_EXIT_MS as MOTION_SHEET_EXIT_MS, sheetExitDelay } from '../web/src/lib/motion.ts';
import {
  canDragSheet,
  clampSheetDrag,
  SHEET_BACKDROP_IN_MS,
  SHEET_BACKDROP_OUT_MS,
  SHEET_DESKTOP_BREAKPOINT_PX,
  SHEET_DIALOG_DISMISS_MS,
  SHEET_DIALOG_EASE,
  SHEET_DIALOG_PRESENT_MS,
  SHEET_DISMISS_MS,
  SHEET_DRAWER_EASE,
  SHEET_DRAG_COMMIT_RATIO,
  SHEET_DRAG_COMMIT_VELOCITY,
  SHEET_DRAG_RETURN_DAMPING,
  SHEET_DRAG_RETURN_MS,
  SHEET_DRAG_SCRIM_FLOOR,
  SHEET_DRAG_SLOP_PX,
  SHEET_EXIT_BUFFER_MS,
  SHEET_EXIT_MS,
  SHEET_PRESENT_MS,
  SHEET_REDUCED_FADE_IN_MS,
  SHEET_REDUCED_FADE_OUT_MS,
  sheetDismissDuration,
  sheetDragOutcome,
  sheetDragVelocity,
  sheetScrimForOffset,
  sheetSpringKeyframes,
} from '../web/src/lib/sheetMotion.ts';

const REPO_ROOT = resolve(import.meta.dirname, '..');
const read = (path) => readFileSync(resolve(REPO_ROOT, path), 'utf8');

const templateSource = read('web/src/app/template.tsx');
const sheetSource = read('web/src/components/Sheet.tsx');
const tabBarSource = read('web/src/components/TabBar.tsx');
const layoutSource = read('web/src/app/layout.tsx');
const chromeCss = read('web/src/styles/chrome-motion.css');
const overlaysSource = read('web/src/components/Overlays.tsx');

/** Extract a brace-delimited block starting at `selector` (handles nested braces). */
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

describe('sheet motion timing', () => {
  it('stays inside the Apple-style timing bands', () => {
    assert.ok(SHEET_PRESENT_MS >= 420 && SHEET_PRESENT_MS <= 480, 'mobile present 420-480ms');
    assert.ok(SHEET_DISMISS_MS >= 180 && SHEET_DISMISS_MS <= 240, 'dismiss faster than present');
    assert.ok(SHEET_DISMISS_MS < SHEET_PRESENT_MS);
    assert.ok(SHEET_DIALOG_PRESENT_MS >= 220 && SHEET_DIALOG_PRESENT_MS <= 260, 'desktop present 220-260ms');
    assert.ok(SHEET_DIALOG_DISMISS_MS <= SHEET_DIALOG_PRESENT_MS);
    assert.ok(SHEET_BACKDROP_IN_MS >= 200 && SHEET_BACKDROP_IN_MS <= 240, 'backdrop fade 200-240ms');
    assert.ok(SHEET_BACKDROP_OUT_MS < SHEET_BACKDROP_IN_MS);
    assert.ok(SHEET_REDUCED_FADE_IN_MS <= 150 && SHEET_REDUCED_FADE_OUT_MS <= 150, 'reduced fade <=150ms');
  });

  it('keeps the JS unmount wait equal to the CSS dismiss plus buffer', () => {
    assert.equal(SHEET_EXIT_BUFFER_MS, 20);
    assert.equal(SHEET_EXIT_MS, SHEET_DISMISS_MS + SHEET_EXIT_BUFFER_MS);
    assert.equal(SHEET_EXIT_MS, MOTION_SHEET_EXIT_MS, 'Sheet requestClose waits for the same 220ms');
    assert.equal(sheetExitDelay(), MOTION_SHEET_EXIT_MS);
  });

  it('pins the drag thresholds and spring parameters', () => {
    assert.equal(SHEET_DRAG_COMMIT_RATIO, 0.25);
    assert.equal(SHEET_DRAG_COMMIT_VELOCITY, 0.5);
    assert.ok(SHEET_DRAG_SLOP_PX >= 6 && SHEET_DRAG_SLOP_PX <= 8, 'slop 6-8px');
    assert.equal(SHEET_DRAG_RETURN_MS, 350);
    // WWDC23 mapping: damping ratio = 1 - bounce, so 0.9 is bounce 0.10.
    assert.ok(Math.abs(1 - SHEET_DRAG_RETURN_DAMPING - 0.1) < 1e-9, 'bounce ~0.10');
    assert.equal(SHEET_DESKTOP_BREAKPOINT_PX, 900);
    assert.equal(SHEET_DRAWER_EASE, 'cubic-bezier(0.32, 0.72, 0, 1)');
    assert.equal(SHEET_DIALOG_EASE, 'cubic-bezier(0.16, 1, 0.3, 1)');
  });
});

describe('sheetDragOutcome', () => {
  const height = 400;

  it('dismisses past 25% of the sheet height', () => {
    assert.equal(sheetDragOutcome({ offset: 101, velocity: 0, height }), 'dismiss');
    assert.equal(sheetDragOutcome({ offset: 250, velocity: 0, height }), 'dismiss');
  });

  it('cancels at or below the 25% boundary without velocity', () => {
    assert.equal(sheetDragOutcome({ offset: 100, velocity: 0, height }), 'cancel');
    assert.equal(sheetDragOutcome({ offset: 30, velocity: 0, height }), 'cancel');
  });

  it('dismisses on a downward flick faster than 0.5 px/ms', () => {
    assert.equal(sheetDragOutcome({ offset: 20, velocity: 0.51, height }), 'dismiss');
    assert.equal(sheetDragOutcome({ offset: 20, velocity: 0.5, height }), 'cancel');
    assert.equal(sheetDragOutcome({ offset: 20, velocity: 1.2, height }), 'dismiss');
  });

  it('ignores upward velocity and malformed input', () => {
    assert.equal(sheetDragOutcome({ offset: 80, velocity: -2, height }), 'cancel');
    assert.equal(sheetDragOutcome({ offset: 80, velocity: 0, height: 0 }), 'cancel');
    assert.equal(sheetDragOutcome({ offset: Number.NaN, velocity: 2, height }), 'cancel');
    assert.equal(sheetDragOutcome({ offset: 80, velocity: Number.NaN, height }), 'cancel');
    assert.equal(sheetDragOutcome({ offset: 80, velocity: 0, height: Number.POSITIVE_INFINITY }), 'cancel');
  });
});

describe('sheet drag helpers', () => {
  it('tracks 1:1 within [0, height]', () => {
    assert.equal(clampSheetDrag(120, 500), 120);
    assert.equal(clampSheetDrag(500, 500), 500);
    assert.equal(clampSheetDrag(900, 500), 500);
    assert.equal(clampSheetDrag(-40, 500), 0);
    assert.equal(clampSheetDrag(Number.NaN, 500), 0);
    assert.equal(clampSheetDrag(40, 0), 40);
  });

  it('computes velocity over the last ~100ms and respects a pause before release', () => {
    assert.equal(sheetDragVelocity([{ y: 0, time: 0 }]), 0);
    assert.equal(
      sheetDragVelocity([
        { y: 0, time: 0 },
        { y: 25, time: 50 },
        { y: 50, time: 100 },
      ]),
      0.5
    );
    // Finger stopped 150ms before lifting: the release sample is appended at t=200.
    assert.equal(
      sheetDragVelocity([
        { y: 0, time: 0 },
        { y: 50, time: 50 },
        { y: 50, time: 200 },
      ]),
      0
    );
    assert.equal(sheetDragVelocity([{ y: Number.NaN, time: 0 }, { y: 0, time: 10 }]), 0);
    assert.equal(
      sheetDragVelocity([
        { y: 0, time: 10 },
        { y: 0, time: 10 },
      ]),
      0
    );
  });

  it('only allows dragging on the mobile layout with motion enabled', () => {
    assert.equal(canDragSheet(899, false), true);
    assert.equal(canDragSheet(900, false), false);
    assert.equal(canDragSheet(1200, false), false);
    assert.equal(canDragSheet(390, true), false);
    assert.equal(canDragSheet(Number.NaN, false), false);
  });

  it('ties scrim opacity to the drag offset', () => {
    assert.equal(sheetScrimForOffset(0, 400), 1);
    assert.equal(sheetScrimForOffset(-10, 400), 1);
    assert.equal(sheetScrimForOffset(400, 400), SHEET_DRAG_SCRIM_FLOOR);
    assert.equal(sheetScrimForOffset(9999, 400), SHEET_DRAG_SCRIM_FLOOR);
    const half = sheetScrimForOffset(200, 400);
    assert.ok(half > SHEET_DRAG_SCRIM_FLOOR && half < 1);
    assert.equal(sheetScrimForOffset(100, 0), SHEET_DRAG_SCRIM_FLOOR);
  });

  it('bounds the velocity-scaled dismiss duration', () => {
    const fast = sheetDismissDuration(2, 100);
    const slow = sheetDismissDuration(0.6, 100);
    assert.ok(fast >= 140 && fast <= SHEET_DISMISS_MS);
    assert.ok(slow >= fast && slow <= SHEET_DISMISS_MS);
    assert.equal(sheetDismissDuration(10, 5000), SHEET_DISMISS_MS);
    assert.equal(sheetDismissDuration(0, 5000), SHEET_DISMISS_MS);
    assert.equal(sheetDismissDuration(Number.NaN, Number.NaN), 140);
  });
});

describe('sheetSpringKeyframes', () => {
  it('starts at the release offset and lands exactly at rest', () => {
    const frames = sheetSpringKeyframes({ from: 120, velocity: 0 });
    assert.ok(frames.length > 10);
    assert.equal(frames[0].offset, 0);
    assert.equal(frames[0].transform, 'translateY(120px)');
    assert.equal(frames.at(-1).offset, 1);
    assert.equal(frames.at(-1).transform, 'translateY(0px)');
  });

  it('produces finite, bounded translateY frames that never droop far past rest', () => {
    const frames = sheetSpringKeyframes({ from: 180, velocity: 0.4 });
    for (const frame of frames) {
      assert.equal(typeof frame.transform, 'string');
      const match = /^translateY\((-?\d+(?:\.\d+)?)px\)$/.exec(frame.transform);
      assert.ok(match, `unexpected transform ${frame.transform}`);
      const y = Number(match[1]);
      assert.ok(Number.isFinite(y));
      assert.ok(y >= -1 && y <= 182, `frame ${y} stays bounded`);
      assert.ok(frame.offset >= 0 && frame.offset <= 1);
    }
  });

  it('carries release velocity into the start of the return', () => {
    const still = sheetSpringKeyframes({ from: 100, velocity: 0 });
    const flicked = sheetSpringKeyframes({ from: 100, velocity: 0.6 });
    assert.notEqual(still[1].transform, flicked[1].transform);
  });
});

describe('route transition wiring', () => {
  it('adds a display-contents wrapper around the exact route-stage markup', () => {
    assert.match(templateSource, /^'use client';/);
    assert.match(templateSource, /<div className="route-stage">\{children\}<\/div>/);
    assert.match(templateSource, /route-transition/);
    assert.match(templateSource, /route-enter/);
    assert.doesNotMatch(templateSource, /setTimeout|useRouter|preventDefault|animationend/);
  });

  it('skips the entrance on initial load and enables it after mount', () => {
    assert.match(templateSource, /let hasNavigated = false;/);
    assert.match(templateSource, /typeof window !== 'undefined' && hasNavigated/);
    assert.match(templateSource, /useEffect\(\(\) => \{\s*hasNavigated = true;\s*\}, \[\]\);/);
  });

  it('turns the old always-on route animation off until a navigation enters', () => {
    assert.match(chromeCss, /\.route-transition\s*\{\s*display:\s*contents;\s*\}/);
    assert.match(chromeCss, /\.route-stage\s*\{\s*animation:\s*none;\s*\}/);
    assert.match(chromeCss, /\.route-enter \.route-stage\s*\{[^}]*animation:\s*route-chrome-in\s+var\(--chrome-route-duration\)/);
    const frames = cssBlock(chromeCss, '@keyframes route-chrome-in');
    assert.match(frames, /opacity:\s*0\.8[0-9]/);
    assert.match(frames, /translateY\(3px\)/);
    assert.match(frames, /opacity:\s*1/);
    assert.match(frames, /translateY\(0\)/);
  });

  it('keeps the route duration in the 180-220ms band and degrades on coarse pointers', () => {
    const match = /--chrome-route-duration:\s*(\d+)ms/.exec(chromeCss);
    assert.ok(match, 'route duration token exists');
    const duration = Number(match[1]);
    assert.ok(duration >= 180 && duration <= 220);
    assert.match(chromeCss, /@media \(hover: none\) and \(pointer: coarse\)/);
    const touch = cssBlock(chromeCss, '@keyframes route-chrome-in-touch');
    assert.match(touch, /opacity:\s*0\.9/);
    assert.match(touch, /translateY\(2px\)/);
  });
});

describe('tab bar motion wiring', () => {
  it('drives press feedback from pointer events instead of relying on :active', () => {
    assert.match(tabBarSource, /onPointerDown=/);
    assert.match(tabBarSource, /onPointerUp=/);
    assert.match(tabBarSource, /onPointerCancel=/);
    assert.match(tabBarSource, /is-pressed/);
    assert.match(tabBarSource, /setPressed\(/);
    assert.match(tabBarSource, /onPointerDown=\{\(event\) => \{\s*if \(event\.button === 0\) setPressed\(tab\.href\);/);
  });

  it('pops the selected icon only when the pathname changes after mount', () => {
    assert.match(tabBarSource, /lastPath = useRef\(pathname\)/);
    assert.match(tabBarSource, /if \(lastPath\.current === pathname\) return;/);
    assert.match(tabBarSource, /setPopping\(current\.href\)/);
    assert.match(tabBarSource, /is-popping/);
    assert.match(tabBarSource, /clearTimeout\(popTimer\.current\)/);
  });

  it('keeps the 44px target, focus ring, aria-current and shared path helper', () => {
    assert.match(tabBarSource, /export function isTabCurrent\(pathname: string, href: string\): boolean/);
    assert.match(tabBarSource, /aria-current=\{current \? 'page' : undefined\}/);
    assert.match(tabBarSource, /aria-label="主要分頁"/);
    assert.match(tabBarSource, /<Icon name=\{tab\.icon\} filled=\{current\} \/>/);
    assert.match(tabBarSource, /<span>\{tab\.label\}<\/span>/);
    assert.match(tabBarSource, /<Link/);
  });

  it('uses a 94% press, quick press-in and calm release in CSS', () => {
    const pressed = cssBlock(chromeCss, '.tab.is-pressed {');
    assert.match(pressed, /transform:\s*scale\(0\.94\)/);
    assert.match(pressed, /transition-duration:\s*var\(--chrome-press-in-duration\)/);
    assert.match(chromeCss, /\.tab \{[^}]*touch-action:\s*manipulation;/);
    assert.match(chromeCss, /\.tab \{[^}]*transition:[\s\S]*?transform var\(--chrome-press-out-duration\) var\(--spring-press\)/);
    assert.match(chromeCss, /@keyframes tab-icon-pop/);
    assert.match(chromeCss, /\.tab\.is-popping \.icon\s*\{\s*animation:\s*tab-icon-pop/);
  });

  it('gates every added hover rule behind hover:hover and pointer:fine', () => {
    assert.match(chromeCss, /@media \(hover: hover\) and \(pointer: fine\)/);
    assert.match(chromeCss, /\.tab:hover\s*\{\s*background:\s*var\(--fill-hover\);\s*\}/);
    // The selected pill keeps its selected surface on hover.
    assert.match(chromeCss, /\.tab\[aria-current="page"\]:hover\s*\{\s*background:\s*var\(--glass-selected\);\s*\}/);
  });
});

describe('press timing', () => {
  it('presses in around 100ms and releases around 240ms', () => {
    const pressIn = /--chrome-press-in-duration:\s*(\d+)ms/.exec(chromeCss);
    const pressOut = /--chrome-press-out-duration:\s*(\d+)ms/.exec(chromeCss);
    assert.ok(pressIn && pressOut);
    assert.ok(Number(pressIn[1]) >= 80 && Number(pressIn[1]) <= 120);
    assert.ok(Number(pressOut[1]) >= 220 && Number(pressOut[1]) <= 250);
  });

  it('covers buttons, icon buttons, week return, pills, link buttons and rows', () => {
    for (const selector of ['.button', '.icon-button', '.week-return', '.pill-link', '.link-button']) {
      assert.ok(chromeCss.includes(selector), `chrome CSS covers ${selector}`);
    }
    const shared = chromeCss.slice(
      chromeCss.indexOf('.button,\n.icon-button'),
      chromeCss.indexOf('.button:active:not(:disabled),')
    );
    assert.match(shared, /transform var\(--chrome-press-out-duration\) var\(--spring-press\)/);
    assert.match(chromeCss, /\.row:active\s*\{\s*background:\s*var\(--fill-hover\);/);
    assert.match(chromeCss, /\.button,[\s\S]*?\.link-button \{\s*touch-action:\s*manipulation;/);
  });
});

describe('sheet CSS wiring', () => {
  it('slides the mobile sheet from 100% with the drawer curve', () => {
    assert.match(chromeCss, /--chrome-sheet-present-duration:\s*440ms/);
    assert.match(chromeCss, /--chrome-ease-drawer:\s*cubic-bezier\(0\.32,\s*0\.72,\s*0,\s*1\)/);
    assert.match(
      chromeCss,
      /\.sheet\[open\]\s*\{\s*animation:\s*sheet-in-chrome var\(--chrome-sheet-present-duration\) var\(--chrome-ease-drawer\) both;/
    );
    const enter = cssBlock(chromeCss, '@keyframes sheet-in-chrome');
    assert.match(enter, /translateY\(100%\)/);
    assert.match(enter, /translateY\(0\)/);
    const exit = cssBlock(chromeCss, '@keyframes sheet-out-chrome');
    assert.match(exit, /translateY\(0\)/);
    assert.match(exit, /translateY\(100%\)/);
  });

  it('dismisses faster than it presents and keeps swallowing taps while closing', () => {
    const dismiss = /--chrome-sheet-dismiss-duration:\s*(\d+)ms/.exec(chromeCss);
    assert.ok(dismiss);
    assert.ok(Number(dismiss[1]) < SHEET_PRESENT_MS);
    const closing = cssBlock(chromeCss, '.sheet.is-closing {');
    assert.match(closing, /animation:\s*sheet-out-chrome var\(--chrome-sheet-dismiss-duration\) var\(--chrome-ease-drawer\) both;/);
    assert.match(closing, /pointer-events:\s*auto;/);
  });

  it('uses a scale/fade dialog on desktop (>=900px) and never slides it', () => {
    assert.match(chromeCss, /@media \(min-width: 900px\)/);
    assert.match(
      chromeCss,
      /\.sheet\[open\]\s*\{\s*animation:\s*sheet-in-dialog-chrome var\(--chrome-sheet-dialog-present-duration\) var\(--chrome-ease-out\) both;/
    );
    const enter = cssBlock(chromeCss, '@keyframes sheet-in-dialog-chrome');
    assert.match(enter, /scale\(0\.96\)/);
    assert.match(enter, /opacity:\s*0/);
    assert.match(enter, /scale\(1\)/);
    assert.match(enter, /opacity:\s*1/);
    const exit = cssBlock(chromeCss, '@keyframes sheet-out-dialog-chrome');
    assert.match(exit, /scale\(1\)/);
    assert.match(exit, /scale\(0\.97\)/);
    assert.match(exit, /opacity:\s*0/);
    assert.match(
      chromeCss,
      /\.sheet\.is-closing\s*\{\s*animation:\s*sheet-out-dialog-chrome var\(--chrome-sheet-dialog-dismiss-duration\)/
    );
  });

  it('fades the backdrop on its own cadence and ties its alpha to the drag', () => {
    assert.match(chromeCss, /--chrome-sheet-backdrop-in-duration:\s*220ms/);
    assert.match(chromeCss, /--chrome-sheet-backdrop-out-duration:\s*180ms/);
    assert.match(chromeCss, /@property --sheet-scrim/);
    assert.match(
      chromeCss,
      /\.sheet::backdrop\s*\{\s*background:\s*color-mix\(in srgb, var\(--backdrop\) calc\(var\(--sheet-scrim, 1\) \* 100%\), transparent\);/
    );
    assert.match(chromeCss, /\.sheet\[open\]::backdrop\s*\{\s*animation:\s*sheet-backdrop-in/);
    assert.match(chromeCss, /\.sheet\.is-closing::backdrop\s*\{\s*animation:\s*sheet-backdrop-out/);
  });

  it('lets drag transforms override the entrance fill and swaps off blur while moving', () => {
    assert.match(chromeCss, /\.sheet\.is-settled,\s*\.sheet\.has-dragged\s*\{\s*animation:\s*none;\s*\}/);
    const dragging = cssBlock(chromeCss, '.sheet.is-dragging {');
    assert.match(dragging, /animation:\s*none !important;/);
    assert.match(dragging, /transition:\s*none;/);
    assert.match(dragging, /will-change:\s*transform;/);
    assert.match(
      chromeCss,
      /\.sheet\.is-dragging,\s*\.sheet\.is-returning,\s*\.sheet\.is-closing\s*\{[^}]*backdrop-filter:\s*none;[^}]*background:\s*var\(--bg-raised\);/
    );
    assert.match(
      chromeCss,
      /\.sheet\.is-dragging\.is-dismissing\s*\{\s*transition:\s*transform var\(--sheet-dismiss-duration\) var\(--sheet-dismiss-ease\);/
    );
    assert.match(chromeCss, /\.sheet\.is-dismissing\s*\{\s*animation:\s*none !important;\s*\}/);
  });

  it('limits touch-action:none to the grip/header and leaves the body scrollable', () => {
    const head = cssBlock(chromeCss, '.sheet-grip,\n.sheet-head {\n  touch-action: none;\n}');
    assert.match(head, /touch-action:\s*none;/);
    assert.doesNotMatch(chromeCss, /\.sheet-body[^{]*\{[^}]*touch-action:\s*none/);
  });
});

describe('sheet component wiring', () => {
  it('keeps the test-pinned exit handshake and uses the shared sheet helpers', () => {
    assert.match(sheetSource, /import\s*\{[^}]*\bsheetExitDelay\b[^}]*\}\s*from\s*['"]\.\.\/lib\/motion['"]/);
    assert.match(sheetSource, /from '\.\.\/lib\/sheetMotion'/);
    for (const helper of [
      'canDragSheet',
      'sheetDragOutcome',
      'sheetDragVelocity',
      'sheetSpringKeyframes',
      'sheetDismissDuration',
      'sheetScrimForOffset',
      'clampSheetDrag',
    ]) {
      assert.ok(sheetSource.includes(helper), `Sheet uses ${helper}`);
    }
    assert.match(sheetSource, /const delay = sheetExitDelay\(\);/);
    assert.match(sheetSource, /if \(delay === 0\) \{\s*onClose\(\);\s*return;\s*\}/);
    assert.match(sheetSource, /setClosing\(true\)/);
    assert.match(sheetSource, /const dragDismissing = closing && dragDismiss\.current;/);
    assert.match(sheetSource, /closing && 'is-closing'/);
    assert.match(sheetSource, /dragDismissing && 'is-dismissing'/);
    assert.match(sheetSource, /className=\{sheetClass\}/);
  });

  it('locks body scrolling while open and restores it with the scroll position', () => {
    assert.match(sheetSource, /body\.style\.position = 'fixed';/);
    assert.match(sheetSource, /body\.style\.top = `-\$\{scrollY\}px`;/);
    assert.match(sheetSource, /body\.style\.overflow = 'hidden';/);
    assert.match(sheetSource, /window\.scrollTo\(0, scrollY\)/);
    assert.match(sheetSource, /body\.style\.position = previous\.position;/);
    assert.match(sheetSource, /body\.style\.overflow = previous\.overflow;/);
    assert.match(sheetSource, /window\.location\.href === startHref/);
  });

  it('captures the opener before showModal and restores focus after close', () => {
    const openerAt = sheetSource.indexOf('document.activeElement');
    const showAt = sheetSource.indexOf('dialog.showModal()');
    assert.ok(openerAt >= 0 && showAt > openerAt, 'opener captured before showModal');
    assert.match(sheetSource, /opener\?\.isConnected/);
    assert.match(sheetSource, /opener\.focus\(\{ preventScroll: true \}\)/);
    assert.match(sheetSource, /if \(dialog\.open\) dialog\.close\(\);/);
  });

  it('starts drags only from non-interactive surfaces at the top of the sheet body', () => {
    assert.match(sheetSource, /target\.closest\(/);
    assert.match(sheetSource, /button, a, input, textarea, select, label, \[role="button"\], \[contenteditable="true"\]/);
    assert.match(sheetSource, /bodyEl\.scrollTop <= 0/);
    assert.match(sheetSource, /if \(!canDragSheet\(window\.innerWidth, prefersReducedMotion\(\)\)\) return;/);
    assert.match(sheetSource, /SHEET_DRAG_SLOP_PX/);
    assert.match(sheetSource, /if \(dy < -SHEET_DRAG_SLOP_PX\)/);
    assert.match(sheetSource, /Math\.abs\(dx\) > SHEET_DRAG_SLOP_PX && Math\.abs\(dx\) >= Math\.abs\(dy\)/);
  });

  it('ignores multi-touch and non-primary pointers, prevents scroll only while dragging', () => {
    assert.match(sheetSource, /if \(!event\.isPrimary \|\| event\.button !== 0\) return;/);
    assert.match(sheetSource, /if \(event\.touches\.length === 1\) return;/);
    assert.match(sheetSource, /if \(state\.locked\) springBack\(state\);/);
    assert.match(sheetSource, /if \(!state \|\| event\.touches\.length !== 1\) return;/);
    assert.match(sheetSource, /addEventListener\('touchmove', onTouchMove, \{ passive: false \}\)/);
    assert.match(sheetSource, /if \(event\.cancelable\) event\.preventDefault\(\);/);
  });

  it('captures the pointer, springs cancelled drags back, and cleans everything up', () => {
    assert.match(sheetSource, /dialog\.setPointerCapture\(event\.pointerId\)/);
    assert.match(sheetSource, /dialog\.releasePointerCapture\(event\.pointerId\)/);
    assert.match(sheetSource, /dialog\.animate\(/);
    assert.match(sheetSource, /sheetSpringKeyframes\(\{/);
    assert.match(sheetSource, /animation\.onfinish = clear;/);
    assert.match(sheetSource, /animation\.oncancel = clear;/);
    assert.match(sheetSource, /removeEventListener\('touchmove', onTouchMove\)/);
    assert.match(sheetSource, /removeEventListener\('pointermove', onPointerMove\)/);
    assert.match(sheetSource, /dragAnimation\.current = null;\s*animation\?\.cancel\(\);/);
    assert.match(sheetSource, /dialog\.style\.removeProperty\('transform'\)/);
    assert.match(sheetSource, /suppressClick/);
    assert.match(sheetSource, /event\.stopPropagation\(\)/);
  });

  it('re-grabs mid spring-back from the visible position and resumes a 1:1 drag', () => {
    assert.match(sheetSource, /translateYOf\(dialog\)/);
    assert.match(sheetSource, /DOMMatrixReadOnly/);
    assert.match(sheetSource, /running\.cancel\(\)/);
  });
});

describe('toast and shared CSS guardrails', () => {
  it('refines the toast enter with the independent translate property only', () => {
    const frames = cssBlock(chromeCss, '@keyframes toast-in-chrome');
    assert.match(frames, /translate:\s*0 8px/);
    assert.match(frames, /translate:\s*0 0/);
    assert.doesNotMatch(frames, /transform:/);
    assert.match(chromeCss, /\.toast\s*\{\s*animation:\s*toast-in-chrome 280ms var\(--spring-press\) both;\s*\}/);
  });

  it('fades the undo toast out on opacity and translate only', () => {
    const frames = cssBlock(chromeCss, '@keyframes toast-out-chrome');
    assert.match(frames, /from\s*\{\s*opacity:\s*1;\s*translate:\s*0 0;\s*\}/);
    assert.match(frames, /to\s*\{\s*opacity:\s*0;\s*translate:\s*0 6px;\s*\}/);
    assert.doesNotMatch(frames, /transform:/);
    const props = [...frames.matchAll(/(?:^|[;{\s])([a-z-]+)\s*:/g)].map((match) => match[1]).sort();
    assert.deepEqual([...new Set(props)], ['opacity', 'translate']);
    assert.match(
      chromeCss,
      /\.toast\.is-leaving\s*\{\s*animation:\s*toast-out-chrome 200ms var\(--ease-out-quart\) both;\s*\}/
    );
  });

  it('keeps the exiting toast to an opacity-only fade under reduced motion', () => {
    const reduced = cssBlock(chromeCss, '@media (prefers-reduced-motion: reduce)');
    assert.match(reduced, /\.toast\.is-leaving\s*\{\s*animation:\s*toast-chrome-fade-out 140ms linear both !important;\s*\}/);
    const out = cssBlock(chromeCss, '@keyframes toast-chrome-fade-out');
    assert.match(out, /from\s*\{\s*opacity:\s*1;\s*\}/);
    assert.match(out, /to\s*\{\s*opacity:\s*0;\s*\}/);
    assert.doesNotMatch(out, /transform|translate/);
    // The enter fade stays in place alongside the exit override.
    assert.match(reduced, /\.toast\s*\{\s*animation:\s*toast-chrome-fade 140ms linear both !important;\s*\}/);
  });

  it('never uses transition: all and loads after app.css', () => {
    assert.doesNotMatch(chromeCss, /transition:\s*all\b/);
    const appAt = layoutSource.indexOf("import '../styles/app.css';");
    const chromeAt = layoutSource.indexOf("import '../styles/chrome-motion.css';");
    assert.ok(appAt >= 0 && chromeAt > appAt, 'chrome-motion.css loads after app.css');
  });

  it('replaces every sheet/route transform with an opacity-only fade <=150ms under reduced motion', () => {
    const reduced = cssBlock(chromeCss, '@media (prefers-reduced-motion: reduce)');
    assert.match(reduced, /\.route-stage\s*\{\s*animation:\s*none !important;/);
    assert.match(reduced, /\.route-enter \.route-stage\s*\{[^}]*route-chrome-fade (\d+)ms linear backwards !important/);
    const routeMs = Number(/route-chrome-fade (\d+)ms/.exec(reduced)[1]);
    assert.ok(routeMs <= 150);

    assert.match(reduced, /\.sheet\[open\],\s*\.sheet\[open\]::backdrop\s*\{\s*animation:\s*sheet-backdrop-in (\d+)ms linear both !important;/);
    assert.match(reduced, /\.sheet\.is-closing,\s*\.sheet\[open\]\.is-closing,\s*\.sheet\.is-closing::backdrop\s*\{\s*animation:\s*sheet-backdrop-out (\d+)ms linear both !important;/);
    const fadeInMs = Number(/sheet-backdrop-in (\d+)ms/.exec(reduced)[1]);
    const fadeOutMs = Number(/sheet-backdrop-out (\d+)ms/.exec(reduced)[1]);
    assert.ok(fadeInMs <= 150 && fadeOutMs <= 150);

    const routeFrames = cssBlock(chromeCss, '@keyframes route-chrome-fade');
    assert.doesNotMatch(routeFrames, /transform|translate/);
    assert.match(routeFrames, /opacity:\s*0\.8/);
    assert.match(routeFrames, /opacity:\s*1/);

    assert.match(reduced, /\.tab\.is-pressed[\s\S]*?transform:\s*none !important;/);
    assert.match(reduced, /\.tab\.is-popping \.icon\s*\{\s*animation:\s*none !important;/);
    assert.match(reduced, /\.tab\.is-pressed\s*\{\s*background:\s*var\(--fill-hover\);\s*\}/);
  });
});

describe('undo toast auto-dismiss', () => {
  it('dismisses after a 6000ms timer, fades out for 200ms, then clears undo', () => {
    assert.match(overlaysSource, /const UNDO_DISMISS_MS = 6000;/);
    assert.match(overlaysSource, /const UNDO_EXIT_MS = 200;/);
    const arm = cssBlock(overlaysSource, 'const armDismiss = () => {');
    assert.match(arm, /dismissTimer\.current = setTimeout\(\(\) => \{/);
    assert.match(arm, /leavingRef\.current = true;/);
    assert.match(arm, /setLeaving\(true\);/);
    assert.match(arm, /exitTimer\.current = setTimeout\(\(\) => \{/);
    assert.match(arm, /setUndo\(null\);/);
    assert.match(arm, /\}, UNDO_EXIT_MS\);/);
    assert.match(arm, /\}, remaining\.current\);/);
  });

  it('clears both timers on undo change and on unmount', () => {
    const effect = cssBlock(overlaysSource, '// A new undo replaces the old one');
    assert.match(effect, /^\s*clearDismissTimer\(\);\s*cancelExit\(\);/);
    assert.match(effect, /remaining\.current = UNDO_DISMISS_MS;/);
    assert.match(effect, /hovered\.current = false;\s*focusWithin\.current = false;/);
    assert.match(effect, /armDismiss\(\);/);
    assert.match(
      overlaysSource,
      /\/\/ A new undo replaces the old one[\s\S]*?\n  \}, \[undo\]\);/
    );
    assert.match(
      effect,
      /return \(\) => \{\s*clearDismissTimer\(\);\s*if \(exitTimer\.current !== null\) \{\s*clearTimeout\(exitTimer\.current\);\s*exitTimer\.current = null;\s*\}\s*\};/
    );
    assert.match(overlaysSource, /const clearDismissTimer = \(\) => \{\s*if \(dismissTimer\.current !== null\) \{\s*clearTimeout\(dismissTimer\.current\);/);
    assert.match(overlaysSource, /const cancelExit = \(\) => \{\s*if \(exitTimer\.current !== null\) \{\s*clearTimeout\(exitTimer\.current\);/);
  });

  it('pauses while hovered or focused and resumes on leave or blur', () => {
    assert.match(overlaysSource, /onPointerEnter=\{\(\) => \{\s*hovered\.current = true;\s*pauseDismiss\(\);\s*\}\}/);
    assert.match(overlaysSource, /onPointerLeave=\{\(\) => \{\s*hovered\.current = false;\s*armDismiss\(\);\s*\}\}/);
    assert.match(overlaysSource, /onFocus=\{\(\) => \{\s*focusWithin\.current = true;\s*pauseDismiss\(\);\s*\}\}/);
    assert.match(overlaysSource, /onBlur=\{\(event\) => \{[\s\S]*?focusWithin\.current = false;\s*armDismiss\(\);\s*\}\}/);
    const arm = cssBlock(overlaysSource, 'const armDismiss = () => {');
    assert.match(arm, /if \(hovered\.current \|\| focusWithin\.current\) return;/);
    assert.match(overlaysSource, /remaining\.current = Math\.max\(0, deadline\.current - Date\.now\(\)\);/);
  });

  it('never dismisses while restore is in progress', () => {
    const arm = cssBlock(overlaysSource, 'const armDismiss = () => {');
    assert.match(arm, /if \(!undo \|\| busyRef\.current \|\| leavingRef\.current\) return;/);
    assert.match(arm, /if \(busyRef\.current\) return;\s*leavingRef\.current = true;/);
    assert.match(overlaysSource, /useEffect\(\(\) => \{\s*busyRef\.current = busy;\s*if \(busy\) \{\s*pauseDismiss\(\);\s*cancelExit\(\);/);
    assert.match(overlaysSource, /onClick=\{\(\) => void restore\(\)\} disabled=\{busy\}/);
    assert.match(overlaysSource, /await undo\.restore\(\);/);
    assert.match(overlaysSource, /onClick=\{\(\) => setUndo\(null\)\} aria-label="關閉"/);
  });

  it('toggles the is-leaving class, keeps the popover status semantics and uses no transition: all', () => {
    assert.match(overlaysSource, /className=\{`toast glass\$\{leaving \? ' is-leaving' : ''\}`\}/);
    assert.match(overlaysSource, /role="status"/);
    assert.match(overlaysSource, /popover="manual"/);
    assert.match(overlaysSource, /bar\.showPopover\(\);/);
    assert.doesNotMatch(chromeCss, /transition:\s*all\b/);
  });
});
