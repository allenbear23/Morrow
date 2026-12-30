'use client';

import { useCallback, useEffect, useId, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { prefersReducedMotion } from '../lib/motion';

/** Mo rises once, when the app opens; later pages find him already up. */
let hasRisen = false;

const MIDDLE_DAY = 3;

/** More letters than this do not fit on one line of a phone, so they are set smaller. */
const LONG_SAY = 11;

const BLINK_MIN_MS = 3200;
const BLINK_SPAN_MS = 3600;
const DOUBLE_BLINK_CHANCE = 0.18;
const PERK_MS = 650;
const LOOK_MAX_X = 8;
const LOOK_MAX_Y = 5;

export type MoMood = 'idle' | 'thinking' | 'celebrate' | 'cozy' | 'calm';

type Props = {
  title: string;
  /** The one sentence this page says. */
  say: ReactNode;
  /** One small key under the sentence. */
  below?: ReactNode;
  left?: ReactNode;
  right?: ReactNode;
  /** The sky of lessons is blue, the sky after school peach. */
  sky?: 'lessons' | 'after';
  /** The weekday column Mo stands above; the middle of the screen when there is none, and null while it is not known yet. */
  day?: number | null;
  /** Gently animates Mo's rays and expression while AI is thinking. */
  thinking?: boolean;
  /** Optional explicit mood override; otherwise auto-infers thinking or cozy on free days. */
  moMood?: MoMood;
};

function resolveSceneMood(say: ReactNode, thinking: boolean, explicit?: MoMood): MoMood {
  if (explicit) return explicit;
  if (thinking) return 'thinking';
  if (typeof say === 'string' && (say.includes('沒有事') || say.includes('放假'))) {
    return 'cozy';
  }
  return 'idle';
}

/** The top of a page: a sky that says one thing, and Mo on the horizon. */
export function Scene({ title, say, below, left, right, sky = 'after', day, thinking = false, moMood }: Props) {
  const rising = useRef(!hasRisen);
  const placed = day !== null;
  const mood = resolveSceneMood(say, thinking, moMood);

  useEffect(() => {
    if (placed) hasRisen = true;
  }, [placed]);

  return (
    <header className={`scene is-${sky}${mood === 'thinking' ? ' is-thinking' : ''}`}>
      <div className="scene-bar">
        <span>{left}</span>
        <h1>{title}</h1>
        <span>{right}</span>
      </div>
      <div className={`scene-say${typeof say === 'string' && say.length > LONG_SAY ? ' is-long' : ''}`}>
        <p role="status">{say}</p>
        {below && <div className="scene-actions">{below}</div>}
      </div>
      <div className="scene-horizon" aria-hidden="true">
        {placed && (
          <div
            className={`scene-mo-track${day === undefined ? ' is-centred' : ''}`}
            style={{ '--mo-day': (day ?? MIDDLE_DAY) - MIDDLE_DAY } as CSSProperties}
          >
            <Mo rising={rising.current} mood={mood} interactive />
          </div>
        )}
      </div>
    </header>
  );
}

/** The sun itself, which also stands where there is no sky. */
export function Mo({
  rising = false,
  thinking = false,
  mood,
  interactive = false,
}: {
  rising?: boolean;
  thinking?: boolean;
  mood?: MoMood;
  interactive?: boolean;
}) {
  const activeMood: MoMood = mood ?? (thinking ? 'thinking' : 'idle');
  const [perked, setPerked] = useState(false);
  const svgRef = useRef<SVGSVGElement>(null);
  const openEyesRef = useRef<SVGGElement>(null);
  const perkTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const uid = useId().replace(/:/g, '');
  const auraId = `mo-aura-${uid}`;
  const clipId = `mo-clip-${uid}`;

  // Organic WAAPI blink scheduler: random 3.2-6.8s intervals with ~18% double-blink,
  // paused when the tab is hidden or prefers-reduced-motion is active.
  useEffect(() => {
    const eyes = openEyesRef.current;
    if (!eyes || typeof eyes.animate !== 'function') return;
    if (activeMood === 'cozy' || activeMood === 'celebrate') return;

    let timer: ReturnType<typeof setTimeout> | null = null;
    let activeAnim: Animation | null = null;
    let disposed = false;

    const clearScheduled = () => {
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      if (activeAnim) {
        activeAnim.cancel();
        activeAnim = null;
      }
    };

    const runBlink = (doubleBlink: boolean) => {
      if (disposed || document.hidden || prefersReducedMotion()) return;
      const keyframes: Keyframe[] = doubleBlink
        ? [
            { transform: 'scaleY(1)' },
            { transform: 'scaleY(0.08)', offset: 0.22 },
            { transform: 'scaleY(1)', offset: 0.46 },
            { transform: 'scaleY(0.08)', offset: 0.74 },
            { transform: 'scaleY(1)' },
          ]
        : [
            { transform: 'scaleY(1)' },
            { transform: 'scaleY(0.08)', offset: 0.48 },
            { transform: 'scaleY(1)' },
          ];
      activeAnim = eyes.animate(keyframes, {
        duration: doubleBlink ? 360 : 170,
        easing: 'cubic-bezier(0.32, 0.72, 0, 1)',
      });
      activeAnim.onfinish = () => {
        activeAnim = null;
      };
    };

    const scheduleNext = () => {
      clearScheduled();
      if (disposed || document.hidden || prefersReducedMotion()) return;
      if (activeMood === 'calm') {
        timer = setTimeout(() => {
          timer = null;
          runBlink(false);
        }, 320);
        return;
      }
      const delay = BLINK_MIN_MS + Math.random() * BLINK_SPAN_MS;
      timer = setTimeout(() => {
        timer = null;
        runBlink(Math.random() < DOUBLE_BLINK_CHANCE);
        scheduleNext();
      }, delay);
    };

    const onVisibility = () => {
      if (document.hidden) clearScheduled();
      else scheduleNext();
    };

    const mq =
      typeof window !== 'undefined' && typeof window.matchMedia === 'function'
        ? window.matchMedia('(prefers-reduced-motion: reduce)')
        : null;
    const onMotionChange = () => {
      if (prefersReducedMotion()) clearScheduled();
      else scheduleNext();
    };

    scheduleNext();
    document.addEventListener('visibilitychange', onVisibility);
    mq?.addEventListener?.('change', onMotionChange);

    return () => {
      disposed = true;
      clearScheduled();
      document.removeEventListener('visibilitychange', onVisibility);
      mq?.removeEventListener?.('change', onMotionChange);
    };
  }, [activeMood]);

  // Quiet pointer eye-look on fine pointers inside the sky header (zero React re-renders, no idle rAF).
  useEffect(() => {
    if (!interactive) return;
    const svg = svgRef.current;
    if (!svg) return;
    const host = svg.closest('.scene') ?? svg;

    const resetLook = () => {
      svg.style.setProperty('--mo-look-x', '0px');
      svg.style.setProperty('--mo-look-y', '0px');
    };

    const onPointerMove = (event: Event) => {
      const e = event as PointerEvent;
      if (e.pointerType !== 'mouse' || document.hidden || prefersReducedMotion()) return;
      const rect = svg.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      const cx = rect.left + rect.width * 0.5;
      const cy = rect.top + rect.height * 0.68;
      const dx = Math.max(-1, Math.min(1, (e.clientX - cx) / 220));
      const dy = Math.max(-1, Math.min(1, (e.clientY - cy) / 140));
      svg.style.setProperty('--mo-look-x', `${(dx * LOOK_MAX_X).toFixed(2)}px`);
      svg.style.setProperty('--mo-look-y', `${(dy * LOOK_MAX_Y).toFixed(2)}px`);
    };

    host.addEventListener('pointermove', onPointerMove, { passive: true });
    host.addEventListener('pointerleave', resetLook, { passive: true });
    return () => {
      host.removeEventListener('pointermove', onPointerMove);
      host.removeEventListener('pointerleave', resetLook);
      resetLook();
    };
  }, [interactive]);

  useEffect(() => {
    return () => {
      if (perkTimerRef.current !== null) clearTimeout(perkTimerRef.current);
    };
  }, []);

  const handleTap = useCallback(() => {
    if (!interactive || perked || prefersReducedMotion()) return;
    setPerked(true);
    if (perkTimerRef.current !== null) clearTimeout(perkTimerRef.current);
    perkTimerRef.current = setTimeout(() => {
      perkTimerRef.current = null;
      setPerked(false);
    }, PERK_MS);
  }, [interactive, perked]);

  const className = [
    'scene-mo',
    `is-mood-${activeMood}`,
    rising ? 'is-rising' : '',
    activeMood === 'thinking' ? 'is-thinking' : '',
    interactive ? 'is-interactive' : '',
    perked ? 'is-perked' : '',
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <svg
      ref={svgRef}
      className={className}
      data-mood={activeMood}
      viewBox="80 238 840 494"
      onClick={interactive ? handleTap : undefined}
    >
      <defs>
        <radialGradient id={auraId} cx="50%" cy="62%" r="54%">
          <stop offset="0%" stopColor="var(--mo-body)" stopOpacity="0.46" />
          <stop offset="58%" stopColor="var(--mo-body)" stopOpacity="0.16" />
          <stop offset="100%" stopColor="var(--mo-body)" stopOpacity="0" />
        </radialGradient>
        <clipPath id={clipId}>
          <rect x="60" y="210" width="880" height="522" />
        </clipPath>
      </defs>
      <g clipPath={`url(#${clipId})`}>
        <ellipse className="mo-aura" cx="500" cy="605" rx="360" ry="230" fill={`url(#${auraId})`} />
      </g>
      <g className="mo-dome-group">
        <path className="mo-sun" d="M212 732C212 556 346 432 500 432C654 432 788 556 788 732Z" />
        <path className="mo-dome" d="M200 732C200 545 340 420 500 420C660 420 800 545 800 732" />
      </g>
      <g className="mo-rays">
        <path className="mo-ray" data-ray="1" d="M152 594Q113 582 92 574" />
        <path className="mo-ray" data-ray="2" d="M315 400Q293 366 275 330" />
        <path className="mo-ray" data-ray="3" d="M500 260Q502 300 500 340" />
        <path className="mo-ray" data-ray="4" d="M685 400Q707 366 725 330" />
        <path className="mo-ray" data-ray="5" d="M848 594Q887 582 908 574" />
      </g>
      <g className="mo-face">
        <g className="mo-eyes">
          <g className="mo-eyes-open" ref={openEyesRef}>
            <path className="mo-eye mo-eye-l" d="M430 545Q432 575 430 605" />
            <path className="mo-eye mo-eye-r" d="M570 545Q568 575 570 605" />
          </g>
          <g className="mo-eyes-happy">
            <path className="mo-squint mo-squint-l" d="M398 586Q430 544 462 586" />
            <path className="mo-squint mo-squint-r" d="M538 586Q570 544 602 586" />
          </g>
        </g>
        <g className="mo-mouth">
          <path className="mo-mouth-smile" d="M448 660Q500 694 552 660" />
          <path className="mo-mouth-cozy" d="M438 656Q500 704 562 656" />
          <path className="mo-mouth-think" d="M466 668Q500 680 534 668" />
        </g>
      </g>
    </svg>
  );
}
