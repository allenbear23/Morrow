'use client';

import { useEffect, useRef, type CSSProperties, type ReactNode } from 'react';

/** Mo rises once, when the app opens; later pages find him already up. */
let hasRisen = false;

const MIDDLE_DAY = 3;

/** More letters than this do not fit on one line of a phone, so they are set smaller. */
const LONG_SAY = 11;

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
};

/** The top of a page: a sky that says one thing, and Mo on the horizon. */
export function Scene({ title, say, below, left, right, sky = 'after', day, thinking = false }: Props) {
  const rising = useRef(!hasRisen);
  const placed = day !== null;
  useEffect(() => {
    if (placed) hasRisen = true;
  }, [placed]);

  return (
    <header className={`scene is-${sky}${thinking ? ' is-thinking' : ''}`}>
      <div className="scene-bar">
        <span>{left}</span>
        <h1>{title}</h1>
        <span>{right}</span>
      </div>
      <div className={`scene-say${typeof say === 'string' && say.length > LONG_SAY ? ' is-long' : ''}`} role="status">
        <p>{say}</p>
        {below}
      </div>
      <div className="scene-horizon" aria-hidden="true">
        {placed && (
          <div
            className={`scene-mo-track${day === undefined ? ' is-centred' : ''}`}
            style={{ '--mo-day': (day ?? MIDDLE_DAY) - MIDDLE_DAY } as CSSProperties}
          >
            <Mo rising={rising.current} thinking={thinking} />
          </div>
        )}
      </div>
    </header>
  );
}

/** The sun itself, which also stands where there is no sky. */
export function Mo({ rising = false, thinking = false }: { rising?: boolean; thinking?: boolean }) {
  return (
    <svg className={`scene-mo${rising ? ' is-rising' : ''}${thinking ? ' is-thinking' : ''}`} viewBox="80 238 840 494">
      <path className="mo-sun" d="M218 732C218 562 352 442 506 442C664 442 792 562 792 732Z" />
      <path d="M200 732C200 545 340 420 500 420C660 420 800 545 800 732" />
      <path className="mo-rays" d="M500 260Q502 300 500 340M315 400Q293 366 275 330M685 400Q707 366 725 330M152 594Q113 582 92 574M848 594Q887 582 908 574" />
      <g className="mo-eyes">
        <path d="M430 545Q432 575 430 605M570 545Q568 575 570 605" />
      </g>
      <path d="M448 660Q500 694 552 660" />
    </svg>
  );
}
