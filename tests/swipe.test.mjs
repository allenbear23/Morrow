import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { SWIPE_MIN_DISTANCE, swipeWeekDelta } from '../web/src/lib/swipe.ts';

const REPO_ROOT = resolve(import.meta.dirname, '..');

describe('swipeWeekDelta', () => {
  it('exports the minimum swipe distance threshold', () => {
    assert.equal(SWIPE_MIN_DISTANCE, 56);
  });

  it('returns 1 (next week) for a left swipe', () => {
    assert.equal(swipeWeekDelta(-SWIPE_MIN_DISTANCE, 0), 1);
    assert.equal(swipeWeekDelta(-120, 10), 1);
    assert.equal(swipeWeekDelta(-80, -40), 1);
  });

  it('returns -1 (previous week) for a right swipe', () => {
    assert.equal(swipeWeekDelta(SWIPE_MIN_DISTANCE, 0), -1);
    assert.equal(swipeWeekDelta(120, 10), -1);
    assert.equal(swipeWeekDelta(80, -40), -1);
  });

  it('returns null below the distance threshold', () => {
    assert.equal(swipeWeekDelta(SWIPE_MIN_DISTANCE - 1, 0), null);
    assert.equal(swipeWeekDelta(-(SWIPE_MIN_DISTANCE - 1), 0), null);
    assert.equal(swipeWeekDelta(20, 0), null);
    assert.equal(swipeWeekDelta(-20, 0), null);
  });

  it('returns null when the gesture is predominantly vertical', () => {
    assert.equal(swipeWeekDelta(-60, 40), null);
    assert.equal(swipeWeekDelta(-80, 100), null);
    assert.equal(swipeWeekDelta(10, -200), null);
    assert.equal(swipeWeekDelta(0, 120), null);
    // Exactly at the 1.5x ratio boundary is not a horizontal swipe.
    assert.equal(swipeWeekDelta(-60, 40), null);
    assert.equal(swipeWeekDelta(-60, 39), 1);
  });

  it('accepts diagonal swipes that are clearly horizontal', () => {
    assert.equal(swipeWeekDelta(-90, 40), 1);
    assert.equal(swipeWeekDelta(90, -40), -1);
    assert.equal(swipeWeekDelta(-90, 61), null);
    assert.equal(swipeWeekDelta(90, 61), null);
  });

  it('returns null for zero travel or non-finite input', () => {
    assert.equal(swipeWeekDelta(0, 0), null);
    assert.equal(swipeWeekDelta(Number.NaN, 0), null);
    assert.equal(swipeWeekDelta(0, Number.POSITIVE_INFINITY), null);
    assert.equal(swipeWeekDelta(Number.NaN, 100), null);
  });
});

describe('WeekGrid pager wiring (source regression)', () => {
  const source = readFileSync(
    resolve(REPO_ROOT, 'web/src/components/WeekGrid.tsx'),
    'utf8'
  );

  it('drives the pager from pointer events on the viewport only', () => {
    assert.match(source, /className="week glass"/);
    assert.match(source, /onPointerDown=\{onPointerDown\}/);
    assert.match(source, /onPointerMove=\{onPointerMove\}/);
    assert.match(source, /onPointerUp=\{onPointerUp\}/);
    assert.match(source, /onPointerCancel=\{onPointerCancel\}/);
    assert.match(source, /touchAction:\s*'pan-y pinch-zoom'/);
    // Only one set of handlers, on the outer viewport.
    assert.equal(source.match(/onPointerDown=/g)?.length, 1);
    assert.equal(source.match(/onPointerMove=/g)?.length, 1);
    assert.equal(source.match(/onPointerUp=/g)?.length, 1);
    // Touch-event wiring is gone; the pure swipe helper tests stay in place.
    assert.ok(!source.includes('onTouchStart'));
  });

  it('declares the onSwipeWeek callback prop and commits through it once', () => {
    assert.match(source, /onSwipeWeek\??\s*:\s*\(delta:\s*-1 \| 1\)\s*=>\s*void/);
    assert.match(source, /onSwipeRef\.current = onSwipeWeek;/);
    assert.match(source, /callback\(direction\);/);
  });

  it('locks horizontal intent, captures the pointer and ignores extra pointers', () => {
    assert.match(source, /if \(!e\.isPrimary\) return;/);
    assert.match(source, /if \(pointerIdRef\.current !== null\) return;/);
    assert.match(source, /resolveGestureIntent\(dx, dy\)/);
    assert.match(source, /drag\.intent = 'horizontal'/);
    assert.match(source, /drag\.intent = 'vertical'/);
    assert.match(source, /setPointerCapture\(e\.pointerId\)/);
    assert.match(source, /releasePointerCapture\(pointerId\)/);

    const down = source.slice(source.indexOf('const onPointerDown'), source.indexOf('const onPointerMove'));
    assert.match(down, /const startOffset = offsetRef\.current;/, 'interruption grabs the live offset');
    assert.match(down, /const grabVelocity = velocityRef\.current;/, 'interruption grabs the live velocity');
    assert.match(down, /cancelSpring\(\);/, 'a new grab cancels the running spring');
  });

  it('abandons a vertical scroll on pointercancel without changing week', () => {
    const cancel = source.slice(
      source.indexOf('const onPointerCancel'),
      source.indexOf('const onLostPointerCapture')
    );
    assert.ok(cancel.length > 0);
    assert.match(cancel, /releasePointer\(drag, e\.pointerId\)/);
    assert.match(cancel, /startSpring\(0, 0\)/);
    assert.doesNotMatch(cancel, /onSwipe/, 'cancel never commits a week change');
    assert.doesNotMatch(cancel, /decideRelease/, 'cancel never runs release projection');
  });

  it('suppresses only the synthetic click after a drag and clears on the next pointerdown', () => {
    assert.match(source, /suppressClick\s*=\s*useRef\(false\)/);
    assert.match(source, /suppressClick\.current\s*=\s*true/);
    assert.match(source, /if \(suppressClick\.current\)/);
    assert.match(source, /suppressClick\.current\s*=\s*false/);
    assert.match(source, /clearClickSuppression\(\)/);
    assert.match(source, /onClick=\{\(\) => onOpen\(c\.day, period\)\}/);

    const down = source.slice(source.indexOf('const onPointerDown'), source.indexOf('const onPointerMove'));
    assert.ok(
      down.indexOf('clearClickSuppression()') >= 0,
      'a new gesture clears the previous swipe suppression so the next tap works'
    );

    // Normal tap path still calls onOpen.
    assert.match(source, /onOpen\(day, period\)/);
  });

  it('keeps the existing table, labels and a hidden swipe hint', () => {
    assert.match(source, /<table className="week-table">/);
    assert.match(source, /aria-label=\{label\}/);
    assert.match(source, /左右滑動可切換上一週或下一週/);
  });
});
