'use client';

import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { prefersReducedMotion, sheetExitDelay } from '../lib/motion';
import {
  canDragSheet,
  clampSheetDrag,
  SHEET_DESKTOP_BREAKPOINT_PX,
  SHEET_DISMISS_MS,
  SHEET_DRAG_RETURN_MS,
  SHEET_DRAG_SLOP_PX,
  SHEET_PRESENT_MS,
  SHEET_DIALOG_PRESENT_MS,
  SHEET_REDUCED_FADE_IN_MS,
  sheetDismissDuration,
  sheetDragOutcome,
  sheetDragVelocity,
  sheetScrimForOffset,
  sheetSpringKeyframes,
} from '../lib/sheetMotion';
import { Icon } from './Icon';

type DragState = {
  pointerId: number;
  startX: number;
  startY: number;
  locked: boolean;
  baseOffset: number;
  offset: number;
  samples: { y: number; time: number }[];
};

/**
 * Lets sheet content dismiss itself through the same animated close path as
 * the close button, instead of unmounting the dialog from parent state.
 */
const SheetCloseContext = createContext<() => void>(() => {});

export function useSheetClose(): () => void {
  return useContext(SheetCloseContext);
}

/** Read the current translateY from a computed transform (WAAPI spring mid-flight). */
function translateYOf(dialog: HTMLDialogElement): number {
  const transform = window.getComputedStyle(dialog).transform;
  if (!transform || transform === 'none') return 0;
  try {
    const matrix = new DOMMatrixReadOnly(transform);
    return Number.isFinite(matrix.m42) ? matrix.m42 : 0;
  } catch {
    return 0;
  }
}

/** A card in the middle of the screen, built on the native dialog, so focus and Escape work without extra code. */
export function Sheet({ title, onClose, children, actions }: { title: ReactNode; onClose: () => void; children: ReactNode; actions?: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  const closeRequested = useRef(false);
  const closeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const settleTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const drag = useRef<DragState | null>(null);
  const dragAnimation = useRef<Animation | null>(null);
  const suppressClick = useRef<{ x: number; y: number; time: number } | null>(null);
  const dragDismiss = useRef(false);
  const closeRef = useRef<() => void>(() => {});
  const [closing, setClosing] = useState(false);

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;

    // Capture the opener before showModal() moves focus into the dialog, and
    // lock the page so the frosted sheet never scrolls the content behind it.
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const scrollY = window.scrollY;
    const startHref = window.location.href;
    const body = document.body;
    const previous = {
      position: body.style.position,
      top: body.style.top,
      width: body.style.width,
      overflow: body.style.overflow,
      paddingRight: body.style.paddingRight,
    };
    const scrollbar = Math.max(0, window.innerWidth - document.documentElement.clientWidth);
    body.style.position = 'fixed';
    body.style.top = `-${scrollY}px`;
    body.style.width = '100%';
    body.style.overflow = 'hidden';
    if (scrollbar > 0) body.style.paddingRight = `${scrollbar}px`;

    if (!dialog.open) dialog.showModal();

    const settleMs = prefersReducedMotion()
      ? SHEET_REDUCED_FADE_IN_MS + 20
      : window.innerWidth >= SHEET_DESKTOP_BREAKPOINT_PX
        ? SHEET_DIALOG_PRESENT_MS
        : SHEET_PRESENT_MS;
    settleTimer.current = setTimeout(() => {
      settleTimer.current = null;
      dialog.classList.add('is-settled');
    }, settleMs);

    const canStartFrom = (target: EventTarget | null) => {
      if (!(target instanceof Element)) return false;
      const inner = dialog.querySelector('.sheet-inner');
      if (!inner || !inner.contains(target)) return false;
      if (
        target.closest(
          'button, a, input, textarea, select, label, [role="button"], [contenteditable="true"]'
        )
      ) {
        return false;
      }
      const bodyEl = dialog.querySelector<HTMLElement>('.sheet-body');
      if (bodyEl && bodyEl.contains(target)) return bodyEl.scrollTop <= 0;
      return true;
    };

    const beginDrag = (pointerId: number, x: number, y: number, time: number) => {
      if (!canDragSheet(window.innerWidth, prefersReducedMotion())) return;
      if (closeRequested.current || !dialog.classList.contains('is-settled')) return;
      drag.current = {
        pointerId,
        startX: x,
        startY: y,
        locked: false,
        baseOffset: 0,
        offset: 0,
        samples: [{ y, time }],
      };
    };

    const lockDrag = (state: DragState, y: number, time: number) => {
      let baseOffset = 0;
      const running = dragAnimation.current;
      if (running) {
        // Re-grab during the spring-back: continue from the visible position.
        baseOffset = Math.max(0, translateYOf(dialog));
        dragAnimation.current = null;
        running.cancel();
      }
      state.locked = true;
      state.baseOffset = baseOffset;
      state.offset = baseOffset;
      state.startY = y;
      state.samples = [{ y, time }];
      dialog.classList.add('has-dragged', 'is-dragging');
      dialog.style.transform = `translateY(${baseOffset}px)`;
      const height = dialog.getBoundingClientRect().height;
      dialog.style.setProperty('--sheet-scrim', String(sheetScrimForOffset(baseOffset, height)));
    };

    const updateDrag = (state: DragState, y: number, time: number) => {
      const height = dialog.getBoundingClientRect().height;
      const offset = clampSheetDrag(state.baseOffset + (y - state.startY), height);
      state.offset = offset;
      state.samples.push({ y, time });
      if (state.samples.length > 12) state.samples.shift();
      dialog.style.transform = `translateY(${offset}px)`;
      dialog.style.setProperty('--sheet-scrim', String(sheetScrimForOffset(offset, height)));
    };

    const springBack = (state: DragState) => {
      dialog.classList.remove('is-dragging');
      dialog.classList.add('is-returning');
      dialog.style.setProperty('--sheet-scrim', '1');
      if (state.offset < 0.5) {
        dialog.classList.remove('is-returning');
        dialog.style.removeProperty('transform');
        return;
      }
      if (typeof dialog.animate !== 'function') {
        dialog.classList.remove('is-returning');
        dialog.style.removeProperty('transform');
        return;
      }
      const animation = dialog.animate(
        sheetSpringKeyframes({
          from: state.offset,
          velocity: sheetDragVelocity(state.samples),
          durationMs: SHEET_DRAG_RETURN_MS,
        }),
        { duration: SHEET_DRAG_RETURN_MS, easing: 'linear', fill: 'forwards' }
      );
      dragAnimation.current = animation;
      const clear = () => {
        if (dragAnimation.current !== animation) return;
        dragAnimation.current = null;
        dialog.style.removeProperty('transform');
        dialog.classList.remove('is-returning');
        animation.cancel();
      };
      animation.onfinish = clear;
      animation.oncancel = clear;
    };

    const releaseDrag = (state: DragState, x: number, y: number, time: number) => {
      const height = dialog.getBoundingClientRect().height;
      const offset = clampSheetDrag(state.baseOffset + (y - state.startY), height);
      state.offset = offset;
      state.samples = [...state.samples, { y, time }];
      suppressClick.current = { x, y, time };

      const velocity = sheetDragVelocity(state.samples);
      const outcome = sheetDragOutcome({ offset, velocity, height });
      if (outcome === 'dismiss') {
        const remaining = Math.max(0, height - offset);
        const duration = sheetDismissDuration(velocity, remaining);
        dragDismiss.current = true;
        dialog.style.setProperty('--sheet-dismiss-duration', `${duration}ms`);
        dialog.classList.add('is-dismissing');
        // Commit the transition ahead of the transform change so the live
        // drag offset animates to 100% instead of jumping there.
        void dialog.offsetHeight;
        dialog.style.transform = 'translateY(100%)';
        closeRef.current();
        return;
      }

      springBack(state);
    };

    const endDrag = (event: PointerEvent) => {
      const state = drag.current;
      if (!state || state.pointerId !== event.pointerId) return;
      drag.current = null;
      if (dialog.hasPointerCapture(event.pointerId)) {
        try {
          dialog.releasePointerCapture(event.pointerId);
        } catch {
          /* the pointer may already be gone */
        }
      }
      if (!state.locked) return;
      releaseDrag(state, event.clientX, event.clientY, event.timeStamp);
    };

    const cancelDrag = (event: PointerEvent) => {
      const state = drag.current;
      if (!state || state.pointerId !== event.pointerId) return;
      drag.current = null;
      if (dialog.hasPointerCapture(event.pointerId)) {
        try {
          dialog.releasePointerCapture(event.pointerId);
        } catch {
          /* the pointer may already be gone */
        }
      }
      if (!state.locked) return;
      const last = state.samples[state.samples.length - 1];
      state.samples = [...state.samples, { y: last.y, time: event.timeStamp }];
      springBack(state);
    };

    const onPointerDown = (event: PointerEvent) => {
      if (!event.isPrimary || event.button !== 0) return;
      if (!canStartFrom(event.target)) return;
      beginDrag(event.pointerId, event.clientX, event.clientY, event.timeStamp);
    };

    const onPointerMove = (event: PointerEvent) => {
      const state = drag.current;
      if (!state || state.pointerId !== event.pointerId) return;
      if (!state.locked) {
        const dx = event.clientX - state.startX;
        const dy = event.clientY - state.startY;
        if (Math.abs(dx) > SHEET_DRAG_SLOP_PX && Math.abs(dx) >= Math.abs(dy)) {
          drag.current = null;
          return;
        }
        if (dy < -SHEET_DRAG_SLOP_PX) {
          drag.current = null;
          return;
        }
        if (dy <= SHEET_DRAG_SLOP_PX) return;
        lockDrag(state, event.clientY, event.timeStamp);
        try {
          dialog.setPointerCapture(event.pointerId);
        } catch {
          /* capture is best-effort */
        }
      }
      updateDrag(state, event.clientY, event.timeStamp);
    };

    const onTouchStart = (event: TouchEvent) => {
      if (event.touches.length === 1) return;
      // A second finger turns the gesture into a pinch/scroll: let go and
      // spring back rather than leaving the sheet frozen mid-drag.
      const state = drag.current;
      drag.current = null;
      if (!state) return;
      if (dialog.hasPointerCapture(state.pointerId)) {
        try {
          dialog.releasePointerCapture(state.pointerId);
        } catch {
          /* the pointer may already be gone */
        }
      }
      if (state.locked) springBack(state);
    };

    const onTouchMove = (event: TouchEvent) => {
      const state = drag.current;
      if (!state || event.touches.length !== 1) return;
      const touch = event.touches[0];
      const dy = touch.clientY - state.startY;
      if (state.locked || (dy > SHEET_DRAG_SLOP_PX && canStartFrom(event.target))) {
        if (event.cancelable) event.preventDefault();
      }
    };

    const onClickCapture = (event: MouseEvent) => {
      const suppressed = suppressClick.current;
      if (!suppressed) return;
      suppressClick.current = null;
      if (event.timeStamp - suppressed.time > 600) return;
      if (Math.hypot(event.clientX - suppressed.x, event.clientY - suppressed.y) > 16) return;
      event.preventDefault();
      event.stopPropagation();
    };

    dialog.addEventListener('pointermove', onPointerMove);
    dialog.addEventListener('pointerup', endDrag);
    dialog.addEventListener('pointercancel', cancelDrag);
    dialog.addEventListener('touchmove', onTouchMove, { passive: false });
    dialog.addEventListener('click', onClickCapture, true);

    return () => {
      if (closeTimer.current !== null) {
        clearTimeout(closeTimer.current);
        closeTimer.current = null;
      }
      if (settleTimer.current !== null) {
        clearTimeout(settleTimer.current);
        settleTimer.current = null;
      }
      const animation = dragAnimation.current;
      dragAnimation.current = null;
      animation?.cancel();
      drag.current = null;
      dialog.removeEventListener('pointerdown', onPointerDown);
      dialog.removeEventListener('pointermove', onPointerMove);
      dialog.removeEventListener('pointerup', endDrag);
      dialog.removeEventListener('pointercancel', cancelDrag);
      dialog.removeEventListener('touchstart', onTouchStart);
      dialog.removeEventListener('touchmove', onTouchMove);
      dialog.removeEventListener('click', onClickCapture, true);
      dialog.classList.remove('is-settled', 'has-dragged', 'is-dragging', 'is-dismissing', 'is-returning');
      dialog.style.removeProperty('transform');
      dialog.style.removeProperty('--sheet-scrim');
      dialog.style.removeProperty('--sheet-dismiss-duration');

      body.style.position = previous.position;
      body.style.top = previous.top;
      body.style.width = previous.width;
      body.style.overflow = previous.overflow;
      body.style.paddingRight = previous.paddingRight;
      if (window.location.href === startHref) window.scrollTo(0, scrollY);

      if (dialog.open) dialog.close();
      if (opener?.isConnected) opener.focus({ preventScroll: true });
    };
  }, []);

  const requestClose = () => {
    if (closeRequested.current) return;
    closeRequested.current = true;
    if (!dragDismiss.current) {
      const dialog = ref.current;
      const activeDrag = drag.current;
      if (dialog && activeDrag?.locked) {
        // Escape or the close button mid-drag: keep the sheet's current
        // position and let it finish sliding out instead of snapping back up.
        drag.current = null;
        dragDismiss.current = true;
        dialog.style.setProperty('--sheet-dismiss-duration', `${SHEET_DISMISS_MS}ms`);
        dialog.classList.add('is-dismissing');
        dialog.classList.remove('is-returning');
        // Arm the live transform transition before moving to the exit offset.
        void dialog.offsetHeight;
        dialog.style.transform = 'translateY(100%)';
      } else {
        drag.current = null;
        const animation = dragAnimation.current;
        dragAnimation.current = null;
        animation?.cancel();
        if (dialog) {
          dialog.classList.remove('is-dragging', 'is-dismissing', 'is-returning');
          dialog.style.removeProperty('transform');
          dialog.style.removeProperty('--sheet-scrim');
        }
      }
    }
    const delay = sheetExitDelay();
    if (delay === 0) {
      onClose();
      return;
    }
    setClosing(true);
    closeTimer.current = setTimeout(() => {
      closeTimer.current = null;
      onClose();
    }, delay);
  };

  useEffect(() => {
    closeRef.current = requestClose;
  });

  // The card stays in the middle of what is left above the on-screen keyboard.
  useEffect(() => {
    const view = window.visualViewport;
    if (!view) return;
    const place = () => {
      ref.current?.style.setProperty('--keyboard', `${Math.max(0, window.innerHeight - view.height)}px`);
    };
    place();
    view.addEventListener('resize', place);
    return () => view.removeEventListener('resize', place);
  }, []);

  // `closing` re-renders the dialog, so React rewrites its className and drops
  // the imperative drag classes. Re-apply the ones a velocity drag-dismiss
  // still needs, otherwise the closing keyframes snap the sheet back to 0
  // before sliding it out.
  const dragDismissing = closing && dragDismiss.current;
  const sheetClass = [
    'sheet',
    closing && 'is-closing',
    dragDismissing && 'is-dragging',
    dragDismissing && 'is-dismissing',
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <dialog
      ref={ref}
      className={sheetClass}
      aria-labelledby="sheet-title"
      onCancel={(e) => { e.preventDefault(); requestClose(); }}
      onClick={(e) => { if (e.target === ref.current) requestClose(); }}
    >
      <SheetCloseContext.Provider value={requestClose}>
        <div className="sheet-inner">
          <header className="sheet-head">
            <h2 id="sheet-title">{title}</h2>
            <button type="button" className="icon-button" onClick={requestClose} aria-label="關閉">
              <Icon name="close" />
            </button>
          </header>
          <div className="sheet-body">{children}</div>
          {actions && <footer className="sheet-actions">{actions}</footer>}
        </div>
      </SheetCloseContext.Provider>
    </dialog>
  );
}
