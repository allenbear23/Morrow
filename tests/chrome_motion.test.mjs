import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { SHEET_EXIT_MS, sheetExitDelay } from '../web/src/lib/motion.ts';

const REPO_ROOT = resolve(import.meta.dirname, '..');
const read = (path) => readFileSync(resolve(REPO_ROOT, path), 'utf8');

const templateSource = read('web/src/app/template.tsx');
const sheetSource = read('web/src/components/Sheet.tsx');
const sceneCss = read('web/src/styles/scene.css');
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
  it('keeps the JS unmount wait equal to the CSS dismiss plus a frame of slack', () => {
    const dismiss = /--chrome-sheet-dismiss-duration:\s*(\d+)ms/.exec(chromeCss);
    assert.ok(dismiss);
    assert.equal(SHEET_EXIT_MS, Number(dismiss[1]) + 20);
    assert.equal(sheetExitDelay(), SHEET_EXIT_MS);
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
  it('moves the key and the icons by transform only, and not under reduced motion', () => {
    assert.match(tabBarSource, /part\.animate\(\[\{ transform: `translateX\(/);
    assert.match(tabBarSource, /!prefersReducedMotion\(\)/);
    assert.doesNotMatch(tabBarSource, /setTimeout|setInterval/);
  });

  it('names every tab, marks the current one and keeps the shared path helper', () => {
    assert.match(tabBarSource, /export function isTabCurrent\(pathname: string, href: string\): boolean/);
    assert.match(tabBarSource, /aria-label=\{tab\.label\}/);
    assert.match(tabBarSource, /aria-current=\{current \? 'page' : undefined\}/);
    assert.match(tabBarSource, /aria-label="主要分頁"/);
    assert.match(tabBarSource, /<Icon name=\{tab\.icon\} filled=\{current\} \/>/);
    assert.match(tabBarSource, /<Link/);
  });

  it('keeps a touch target of at least 44px', () => {
    const height = /height:\s*(\d+)px/.exec(cssBlock(sceneCss, '.dock-tab {'));
    assert.ok(Number(height[1]) >= 44);
    assert.match(cssBlock(sceneCss, '.dock-tab {'), /touch-action:\s*manipulation/);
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

  it('covers icon buttons and link buttons, and keys press by moving onto their edge', () => {
    assert.match(chromeCss, /\.icon-button,\s*\.link-button \{\s*touch-action:\s*manipulation;[^}]*transform var\(--chrome-press-out-duration\) var\(--spring-press\)/);
    assert.match(sceneCss, /\.key:active[^{]*\{[^}]*transform:\s*translateY\(/);
  });
});

describe('sheet CSS wiring', () => {
  it('grows the card in at its own place on every screen and never slides it', () => {
    assert.match(
      chromeCss,
      /\.sheet\[open\]\s*\{\s*animation:\s*sheet-in-chrome var\(--chrome-sheet-present-duration\) var\(--chrome-ease-out\) both;/
    );
    const enter = cssBlock(chromeCss, '@keyframes sheet-in-chrome');
    assert.match(enter, /scale\(0\.96\)/);
    assert.match(enter, /opacity:\s*0/);
    const exit = cssBlock(chromeCss, '@keyframes sheet-out-chrome');
    assert.match(exit, /scale\(0\.97\)/);
    assert.match(exit, /opacity:\s*0/);
    assert.doesNotMatch(enter + exit, /translate/);
  });

  it('dismisses faster than it presents and keeps swallowing taps while closing', () => {
    const present = /--chrome-sheet-present-duration:\s*(\d+)ms/.exec(chromeCss);
    const dismiss = /--chrome-sheet-dismiss-duration:\s*(\d+)ms/.exec(chromeCss);
    assert.ok(Number(dismiss[1]) < Number(present[1]));
    const closing = cssBlock(chromeCss, '.sheet.is-closing {');
    assert.match(closing, /animation:\s*sheet-out-chrome var\(--chrome-sheet-dismiss-duration\) var\(--chrome-ease-out\) both;/);
    assert.match(closing, /pointer-events:\s*auto;/);
  });

  it('fades the backdrop on its own cadence', () => {
    assert.match(chromeCss, /--chrome-sheet-backdrop-in-duration:\s*220ms/);
    assert.match(chromeCss, /--chrome-sheet-backdrop-out-duration:\s*180ms/);
    assert.match(chromeCss, /\.sheet\[open\]::backdrop\s*\{\s*animation:\s*sheet-backdrop-in/);
    assert.match(chromeCss, /\.sheet\.is-closing::backdrop\s*\{\s*animation:\s*sheet-backdrop-out/);
  });
});

describe('sheet component wiring', () => {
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

});

describe('alert CSS and Confirm wiring', () => {
  const confirmSource = read('web/src/components/Confirm.tsx');

  it('animates alert open/close and backdrop fades with GPU-composited properties only', () => {
    assert.match(chromeCss, /--chrome-ease-out:\s*var\(--ease-out\);/);
    assert.doesNotMatch(chromeCss, /cubic-bezier\(/, 'chrome-motion.css uses shared tokens instead of ad-hoc cubic-bezier');
    assert.match(chromeCss, /dialog\.alert\[open\]\s*\{\s*animation:\s*alert-in-chrome var\(--chrome-alert-present-duration\) var\(--chrome-ease-out\) both;/);
    assert.match(chromeCss, /dialog\.alert\.is-closing,\s*dialog\.alert\[open\]\.is-closing\s*\{[^}]*animation:\s*alert-out-chrome var\(--chrome-alert-dismiss-duration\) var\(--chrome-ease-out\) both;/);
    assert.match(chromeCss, /dialog\.alert\[open\]::backdrop\s*\{\s*animation:\s*sheet-backdrop-in var\(--chrome-alert-backdrop-in-duration\) var\(--ease-out\) both;/);
    assert.match(chromeCss, /dialog\.alert\.is-closing::backdrop\s*\{\s*animation:\s*sheet-backdrop-out var\(--chrome-alert-backdrop-out-duration\) var\(--ease-out\) both;/);

    const enter = cssBlock(chromeCss, '@keyframes alert-in-chrome');
    const exit = cssBlock(chromeCss, '@keyframes alert-out-chrome');
    assert.match(enter, /opacity:\s*0/);
    assert.match(enter, /scale\(0\.95\)/);
    assert.match(exit, /opacity:\s*0/);
    assert.match(exit, /scale\(0\.97\)/);

    const reduced = cssBlock(chromeCss, '@media (prefers-reduced-motion: reduce)');
    assert.match(reduced, /dialog\.alert\[open\],\s*dialog\.alert\[open\]::backdrop\s*\{\s*animation:\s*sheet-backdrop-in (\d+)ms linear both !important;/);
    assert.match(reduced, /dialog\.alert\.is-closing,\s*dialog\.alert\[open\]\.is-closing,\s*dialog\.alert\.is-closing::backdrop\s*\{\s*animation:\s*sheet-backdrop-out (\d+)ms linear both !important;/);
    const alertInMs = Number(/dialog\.alert\[open\][\s\S]*?sheet-backdrop-in (\d+)ms/.exec(reduced)[1]);
    const alertOutMs = Number(/dialog\.alert\.is-closing[\s\S]*?sheet-backdrop-out (\d+)ms/.exec(reduced)[1]);
    assert.ok(alertInMs <= 140 && alertOutMs <= 140);
  });

  it('keeps the alert mounted through its exit transition and guards duplicate taps', () => {
    const dismiss = /--chrome-alert-dismiss-duration:\s*(\d+)ms/.exec(chromeCss);
    assert.ok(dismiss);
    const exitMs = /const ALERT_EXIT_MS = (\d+);/.exec(confirmSource);
    const reducedExitMs = /const ALERT_REDUCED_EXIT_MS = (\d+);/.exec(confirmSource);
    assert.ok(exitMs && reducedExitMs);
    assert.equal(Number(exitMs[1]), Number(dismiss[1]) + 20);
    assert.equal(Number(reducedExitMs[1]), 120);
    assert.match(confirmSource, /import\s*\{[^}]*\bprefersReducedMotion\b[^}]*\}\s*from\s*'\.\.\/lib\/motion'/);
    assert.match(confirmSource, /if \(closeRequested\.current\) return;/);
    assert.match(confirmSource, /setClosing\(true\)/);
    assert.match(confirmSource, /className=\{`alert\$\{closing \? ' is-closing' : ''\}`\}/);
    assert.match(confirmSource, /onCancel=\{\(e\) => \{\s*e\.preventDefault\(\);\s*requestAnswer\(false\);\s*\}\}/);
    assert.match(confirmSource, /clearTimeout\(closeTimer\.current\)/);
  });
});

describe('toast and shared CSS guardrails', () => {
  it('refines the toast enter with the independent translate property only', () => {
    const frames = cssBlock(chromeCss, '@keyframes toast-in-chrome');
    assert.match(frames, /translate:\s*0 8px/);
    assert.match(frames, /translate:\s*0 0/);
    assert.doesNotMatch(frames, /transform:/);
    assert.match(chromeCss, /\.toast\s*\{\s*animation:\s*toast-in-chrome 320ms var\(--spring-smooth\) both;\s*\}/);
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
      /\.toast\.is-leaving\s*\{\s*animation:\s*toast-out-chrome 200ms var\(--ease-out\) both;\s*\}/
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

  it('replaces every sheet/route/alert transform with an opacity-only fade <=140ms under reduced motion', () => {
    const reduced = cssBlock(chromeCss, '@media (prefers-reduced-motion: reduce)');
    assert.match(reduced, /\.route-stage\s*\{\s*animation:\s*none !important;/);
    assert.match(reduced, /\.route-enter \.route-stage\s*\{[^}]*route-chrome-fade (\d+)ms linear backwards !important/);
    const routeMs = Number(/route-chrome-fade (\d+)ms/.exec(reduced)[1]);
    assert.ok(routeMs <= 140);

    assert.match(reduced, /\.sheet\[open\],\s*\.sheet\[open\]::backdrop\s*\{\s*animation:\s*sheet-backdrop-in (\d+)ms linear both !important;/);
    assert.match(reduced, /\.sheet\.is-closing,\s*\.sheet\[open\]\.is-closing,\s*\.sheet\.is-closing::backdrop\s*\{\s*animation:\s*sheet-backdrop-out (\d+)ms linear both !important;/);
    const fadeInMs = Number(/sheet-backdrop-in (\d+)ms/.exec(reduced)[1]);
    const fadeOutMs = Number(/sheet-backdrop-out (\d+)ms/.exec(reduced)[1]);
    assert.ok(fadeInMs <= 140 && fadeOutMs <= 140);

    const routeFrames = cssBlock(chromeCss, '@keyframes route-chrome-fade');
    assert.doesNotMatch(routeFrames, /transform|translate/);
    assert.match(routeFrames, /opacity:\s*0\.8/);
    assert.match(routeFrames, /opacity:\s*1/);

  });
});

describe('undo toast auto-dismiss and manual exit', () => {
  it('dismisses after a 6000ms timer, plays the 200ms (140ms reduced) exit, then clears undo', () => {
    assert.match(overlaysSource, /const UNDO_DISMISS_MS = 6000;/);
    assert.match(overlaysSource, /const UNDO_EXIT_MS = 200;/);
    assert.match(overlaysSource, /const UNDO_REDUCED_EXIT_MS = 140;/);
    const startExit = cssBlock(overlaysSource, 'const startExit = () => {');
    assert.match(startExit, /clearDismissTimer\(\);/);
    assert.match(startExit, /if \(busyRef\.current \|\| leavingRef\.current\) return;/);
    assert.match(startExit, /leavingRef\.current = true;/);
    assert.match(startExit, /setLeaving\(true\);/);
    assert.match(startExit, /const delay = prefersReducedMotion\(\) \? UNDO_REDUCED_EXIT_MS : UNDO_EXIT_MS;/);
    assert.match(startExit, /exitTimer\.current = setTimeout\(\(\) => \{/);
    assert.match(startExit, /setUndo\(null\);/);
    assert.match(startExit, /\}, delay\);/);

    const arm = cssBlock(overlaysSource, 'const armDismiss = () => {');
    assert.match(arm, /dismissTimer\.current = setTimeout\(\(\) => \{/);
    assert.match(arm, /startExit\(\);/);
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

  it('routes the manual close button through startExit and never dismisses while restore is in progress', () => {
    const arm = cssBlock(overlaysSource, 'const armDismiss = () => {');
    assert.match(arm, /if \(!undo \|\| busyRef\.current \|\| leavingRef\.current\) return;/);
    assert.match(overlaysSource, /useEffect\(\(\) => \{\s*busyRef\.current = busy;\s*if \(busy\) \{\s*pauseDismiss\(\);\s*cancelExit\(\);/);
    assert.match(overlaysSource, /onClick=\{\(\) => void restore\(\)\} disabled=\{busy\}/);
    assert.match(overlaysSource, /await undo\.restore\(\);/);
    assert.match(overlaysSource, /onClick=\{startExit\} disabled=\{busy\} aria-label="關閉"/);
  });

  it('toggles the is-leaving class, keeps the popover status semantics and uses no transition: all', () => {
    assert.match(overlaysSource, /className=\{`toast\$\{leaving \? ' is-leaving' : ''\}`\}/);
    assert.match(overlaysSource, /role="status"/);
    assert.match(overlaysSource, /popover="manual"/);
    assert.match(overlaysSource, /bar\.showPopover\(\);/);
    assert.doesNotMatch(chromeCss, /transition:\s*all\b/);
  });
});
