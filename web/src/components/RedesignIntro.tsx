'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { MoFace } from './MoFace';
import { prefersReducedMotion } from '../lib/motion';
import {
  REDESIGN_INTRO_EVENT,
  REDESIGN_INTRO_STORAGE_KEY,
  timingForReducedMotion,
} from '../lib/redesignIntro';

type Phase = 'armed' | 'playing' | 'leaving' | 'off';

/** Keys the browser would otherwise use to scroll the page behind the overlay. */
const SCROLL_KEYS = new Set(['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End']);

/** Keys that dismiss the intro while it owns the screen. */
const DISMISS_KEYS = new Set(['Escape', 'Enter', ' ', 'Space', 'Spacebar']);

/** Body-level nodes that are never made inert while the overlay is open. */
const NON_INERT_TAGS = new Set(['SCRIPT', 'STYLE', 'LINK', 'TEMPLATE', 'NOSCRIPT']);

/** Input blocking only applies until the user (or timer) starts the exit. */
function isOpenPhase(phase: Phase): boolean {
  return phase === 'armed' || phase === 'playing';
}

/**
 * One-time "Morrow redesigned" opening overlay.
 *
 * The boot script arms `<html data-intro="armed">` before paint; CSS keeps
 * this SSR markup hidden unless that attribute (or React's phase) is active,
 * so server output and the first client render are identical. The phase
 * machine mirrors `data-intro`: armed -> playing -> leaving -> off, and
 * `data-intro` is removed only when the overlay unmounts.
 */
export function RedesignIntro() {
  // Always start 'armed' on server and client so hydration matches the markup;
  // the mount effect turns the phase off when the boot script did not arm us.
  const [phase, setPhase] = useState<Phase>('armed');
  const rootRef = useRef<HTMLDivElement | null>(null);
  const skipRef = useRef<HTMLButtonElement | null>(null);
  const phaseRef = useRef<Phase>('armed');
  const reducedMotionRef = useRef(false);
  const openerRef = useRef<HTMLElement | null>(null);
  const rafRef = useRef<number[]>([]);
  const autoTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const exitTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const finishedRef = useRef(false);
  const clearBlockersRef = useRef<(() => void) | null>(null);

  const finish = useCallback(() => {
    if (finishedRef.current) return;
    finishedRef.current = true;
    clearBlockersRef.current?.();
    if (autoTimerRef.current !== null) {
      clearTimeout(autoTimerRef.current);
      autoTimerRef.current = null;
    }
    if (exitTimerRef.current !== null) {
      clearTimeout(exitTimerRef.current);
      exitTimerRef.current = null;
    }
    for (const id of rafRef.current) cancelAnimationFrame(id);
    rafRef.current = [];

    delete document.documentElement.dataset.intro;
    phaseRef.current = 'off';
    setPhase('off');
    window.dispatchEvent(new Event(REDESIGN_INTRO_EVENT));
    const opener = openerRef.current;
    if (opener && opener.isConnected) opener.focus({ preventScroll: true });
  }, []);

  const dismiss = useCallback(() => {
    if (finishedRef.current) return;
    if (!isOpenPhase(phaseRef.current)) return;

    // Remember the visit immediately so a reload mid-exit never replays it.
    try {
      window.localStorage.setItem(REDESIGN_INTRO_STORAGE_KEY, '1');
    } catch {
      // Ignore storage write failures (private mode / blocked storage).
    }
    if (autoTimerRef.current !== null) {
      clearTimeout(autoTimerRef.current);
      autoTimerRef.current = null;
    }
    for (const id of rafRef.current) cancelAnimationFrame(id);
    rafRef.current = [];
    // Lift input blocking as the overlay starts leaving so the page is usable.
    clearBlockersRef.current?.();

    document.documentElement.dataset.intro = 'leaving';
    phaseRef.current = 'leaving';
    setPhase('leaving');
    const { exitMs } = timingForReducedMotion(reducedMotionRef.current);
    if (exitTimerRef.current !== null) clearTimeout(exitTimerRef.current);
    exitTimerRef.current = setTimeout(() => {
      exitTimerRef.current = null;
      finish();
    }, exitMs);
  }, [finish]);

  useEffect(() => {
    const root = rootRef.current;
    if (!root || document.documentElement.dataset.intro !== 'armed') {
      // Not armed by the boot script (already seen, suppressed, or storage
      // blocked): drop the SSR markup right away without timers or listeners.
      // A lingering playing/leaving value from an interrupted mount would keep
      // the store's prompts blocked, so release it explicitly.
      if (phaseRef.current === 'armed') {
        finishedRef.current = true;
        phaseRef.current = 'off';
        const lingering = document.documentElement.dataset.intro;
        if (lingering === 'playing' || lingering === 'leaving') {
          delete document.documentElement.dataset.intro;
          window.dispatchEvent(new Event(REDESIGN_INTRO_EVENT));
        }
        setPhase('off');
      }
      return;
    }

    reducedMotionRef.current = prefersReducedMotion();
    let cancelled = false;
    let advanced = false;

    // Remember the opener before moving focus into the overlay; never capture
    // the overlay itself (StrictMode may re-run this setup after focusing).
    const active = document.activeElement;
    if (
      openerRef.current === null &&
      active instanceof HTMLElement &&
      active !== document.body &&
      active !== document.documentElement &&
      !root.contains(active)
    ) {
      openerRef.current = active;
    }

    // Make the rest of the page inert so focus, typing and assistive tech can't
    // reach the app (or a late-mounting autoFocus field) behind the opaque
    // overlay. Restored the moment the exit starts.
    const inerted: Array<{ el: Element; hadInert: boolean }> = [];
    for (const el of Array.from(document.body.children)) {
      if (el === root || !(el instanceof HTMLElement) || NON_INERT_TAGS.has(el.tagName)) continue;
      const hadInert = el.hasAttribute('inert');
      inerted.push({ el, hadInert });
      if (!hadInert) el.setAttribute('inert', '');
    }
    const restoreInert = () => {
      for (const { el, hadInert } of inerted) {
        if (!hadInert) el.removeAttribute('inert');
      }
      inerted.length = 0;
    };
    root.focus({ preventScroll: true });

    // If a late-mounting autoFocus field or script tries to pull focus behind
    // the overlay, bring it straight back while the intro is open.
    const onFocusIn = (event: FocusEvent) => {
      if (!isOpenPhase(phaseRef.current)) return;
      const target = event.target;
      if (target instanceof Node && root.contains(target)) return;
      if (target instanceof Element && target.closest('dialog[open]')) return;
      root.focus({ preventScroll: true });
    };
    document.addEventListener('focusin', onFocusIn);

    const isEditable = (target: EventTarget | null) =>
      target instanceof HTMLElement &&
      (target.isContentEditable ||
        target.tagName === 'INPUT' ||
        target.tagName === 'TEXTAREA' ||
        target.tagName === 'SELECT');

    const onWindowKeyDown = (event: KeyboardEvent) => {
      if (!isOpenPhase(phaseRef.current)) return;
      // Never swallow typing or keys aimed at a field or another open dialog;
      // the intro itself has no form controls.
      if (isEditable(event.target)) return;
      if (event.target instanceof Element && event.target.closest('dialog[open]')) return;
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      // Stop the page behind the overlay from scrolling with the keyboard.
      if (SCROLL_KEYS.has(event.key)) {
        event.preventDefault();
        return;
      }
      if (DISMISS_KEYS.has(event.key)) {
        event.preventDefault();
        dismiss();
      }
    };
    const onBackgroundScroll = (event: Event) => {
      if (!isOpenPhase(phaseRef.current)) return;
      // Trackpad pinch (ctrl+wheel) and two-finger pinch stay available.
      if (event.type === 'wheel' && (event as WheelEvent).ctrlKey) return;
      if (event.type === 'touchmove' && (event as TouchEvent).touches.length > 1) return;
      event.preventDefault();
    };

    window.addEventListener('keydown', onWindowKeyDown);
    window.addEventListener('wheel', onBackgroundScroll, { passive: false });
    window.addEventListener('touchmove', onBackgroundScroll, { passive: false });

    const detachBlockers = () => {
      document.removeEventListener('focusin', onFocusIn);
      window.removeEventListener('keydown', onWindowKeyDown);
      window.removeEventListener('wheel', onBackgroundScroll);
      window.removeEventListener('touchmove', onBackgroundScroll);
      restoreInert();
      if (clearBlockersRef.current === detachBlockers) clearBlockersRef.current = null;
    };
    clearBlockersRef.current = detachBlockers;

    // Wait two frames so the boot-armed overlay has painted before playing.
    const firstFrame = requestAnimationFrame(() => {
      const secondFrame = requestAnimationFrame(() => {
        if (cancelled) return;
        if (phaseRef.current !== 'armed' || document.documentElement.dataset.intro !== 'armed') {
          // The boot failsafe (or a dismissal) cleared the armed attribute
          // before we could play; stand down quietly without re-showing.
          if (phaseRef.current === 'armed') {
            finishedRef.current = true;
            clearBlockersRef.current?.();
            const opener = openerRef.current;
            if (opener && opener.isConnected) opener.focus({ preventScroll: true });
            phaseRef.current = 'off';
            setPhase('off');
          }
          return;
        }
        advanced = true;
        document.documentElement.dataset.intro = 'playing';
        phaseRef.current = 'playing';
        setPhase('playing');
        const { autoDismissMs } = timingForReducedMotion(reducedMotionRef.current);
        autoTimerRef.current = setTimeout(() => {
          autoTimerRef.current = null;
          dismiss();
        }, autoDismissMs);
      });
      rafRef.current.push(secondFrame);
    });
    rafRef.current.push(firstFrame);

    return () => {
      cancelled = true;
      for (const id of rafRef.current) cancelAnimationFrame(id);
      rafRef.current = [];
      if (autoTimerRef.current !== null) {
        clearTimeout(autoTimerRef.current);
        autoTimerRef.current = null;
      }
      if (exitTimerRef.current !== null) {
        clearTimeout(exitTimerRef.current);
        exitTimerRef.current = null;
      }
      detachBlockers();
      // Unmounted mid-scene (root remount, Fast Refresh): release the prompts
      // waiting on the finished event and never leave data-intro stuck.
      if (advanced && !finishedRef.current) {
        finishedRef.current = true;
        const lingering = document.documentElement.dataset.intro;
        if (lingering === 'playing' || lingering === 'leaving') {
          delete document.documentElement.dataset.intro;
          window.dispatchEvent(new Event(REDESIGN_INTRO_EVENT));
        }
        const opener = openerRef.current;
        if (opener && opener.isConnected) opener.focus({ preventScroll: true });
      }
    };
  }, [dismiss]);

  if (phase === 'off') return null;

  return (
    <div
      ref={rootRef}
      className="redesign-intro"
      data-phase={phase}
      role="dialog"
      aria-modal="true"
      aria-labelledby="redesign-intro-title"
      aria-describedby="redesign-intro-desc"
      tabIndex={-1}
      onClick={(event) => {
        // Dismiss on click (not pointerdown) so the browser delivers the
        // synthetic tap click to the still-blocking overlay, never to a link
        // or button behind the leaving phase's pointer-events: none.
        if (event.button === 0) dismiss();
      }}
      onKeyDown={(event) => {
        if (event.key === 'Tab' && isOpenPhase(phase)) {
          // Only the skip button is focusable inside the overlay; keep Tab and
          // Shift+Tab parked on it while the intro still owns the screen.
          event.preventDefault();
          skipRef.current?.focus({ preventScroll: true });
        }
      }}
    >
      <div className="redesign-intro-field" aria-hidden="true">
        <span className="redesign-intro-orb redesign-intro-orb-clay" />
        <span className="redesign-intro-orb redesign-intro-orb-blue" />
        <span className="redesign-intro-orb redesign-intro-orb-oat" />
      </div>
      <div className="redesign-intro-content">
        <div className="redesign-intro-mark" data-intro-item="mark" aria-hidden="true">
          <span className="redesign-intro-halo" />
          <span className="redesign-intro-tile">
            <MoFace size={72} />
          </span>
        </div>
        <p className="redesign-intro-eyebrow" data-intro-item="eyebrow">
          <span className="redesign-intro-eyebrow-dot" aria-hidden="true" />
          {'Morrow 全新改版'}
        </p>
        <h2 id="redesign-intro-title" className="redesign-intro-title" aria-label="我們重新設計了 Morrow">
          <span className="redesign-intro-line" data-intro-item="line-1">{'我們重新設計了'}</span>
          <span className="redesign-intro-line redesign-intro-wordmark" data-intro-item="line-2">{'Morrow'}</span>
        </h2>
        <p id="redesign-intro-desc" className="redesign-intro-desc" data-intro-item="desc">
          {'更安靜、更清晰，也更順手。從課表到提醒，每一處都為班級的每一天重新琢磨。'}
        </p>
        <span className="redesign-intro-rule" data-intro-item="rule" aria-hidden="true" />
      </div>
      <div className="redesign-intro-foot" data-intro-item="foot">
        <span className="redesign-intro-hint" aria-hidden="true">{'點一下任意處繼續'}</span>
        <button
          ref={skipRef}
          type="button"
          className="redesign-intro-skip"
          onClick={(event) => {
            event.stopPropagation();
            dismiss();
          }}
        >
          {'跳過開場'}
        </button>
      </div>
    </div>
  );
}
