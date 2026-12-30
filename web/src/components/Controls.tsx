'use client';

import { useEffect, useLayoutEffect, useRef, type ReactNode } from 'react';
import { CATEGORIES, CATEGORY_LABEL, type Category } from '../lib/items';
import { prefersReducedMotion } from '../lib/motion';
import { Icon } from './Icon';

const THUMB_SLIDE: KeyframeAnimationOptions = { duration: 240, easing: 'cubic-bezier(0.32, 0.72, 0, 1)' };
const useIsomorphicLayoutEffect = typeof window !== 'undefined' ? useLayoutEffect : useEffect;

export function Segmented<T extends string>({
  value,
  options,
  onChange,
  label,
  role = 'tablist',
}: {
  value: T;
  options: { value: T; label: ReactNode }[];
  onChange: (next: T) => void;
  label: string;
  role?: 'tablist' | 'radiogroup';
}) {
  const hostRef = useRef<HTMLDivElement>(null);
  const prevRect = useRef<DOMRect | null>(null);
  const itemRole = role === 'radiogroup' ? 'radio' : 'tab';

  useIsomorphicLayoutEffect(() => {
    const thumb = hostRef.current?.querySelector<HTMLElement>('.segmented-thumb');
    if (!thumb) return;
    const next = thumb.getBoundingClientRect();
    const from = prevRect.current;
    if (from && next.width > 0 && (from.x !== next.x || from.width !== next.width) && !prefersReducedMotion()) {
      for (const anim of thumb.getAnimations()) anim.cancel();
      const dx = from.x - next.x;
      const sx = from.width / next.width;
      thumb.animate(
        [{ transform: `translateX(${dx}px) scaleX(${sx})` }, { transform: 'none' }],
        THUMB_SLIDE
      );
    }
    prevRect.current = next;
  }, [value]);

  return (
    <div ref={hostRef} className="segmented is-sliding" role={role} aria-label={label}>
      {options.map((opt) => {
        const selected = opt.value === value;
        const selectedProp = role === 'radiogroup' ? { 'aria-checked': selected } : { 'aria-selected': selected };
        return (
          <button
            key={opt.value}
            type="button"
            role={itemRole}
            {...selectedProp}
            onClick={() => onChange(opt.value)}
          >
            {selected && <span className="segmented-thumb" aria-hidden="true" />}
            <span className="segmented-label">{opt.label}</span>
          </button>
        );
      })}
    </div>
  );
}

export function CategoryPicker({ value, onChange }: { value: Category; onChange: (c: Category) => void }) {
  return (
    <div className="categories" role="radiogroup" aria-label="種類">
      {CATEGORIES.map((c) => (
        <button key={c} type="button" role="radio" aria-checked={value === c} className={`key${value === c ? ` is-down cat-${c}` : ''}`} onClick={() => onChange(c)}>
          {CATEGORY_LABEL[c]}
        </button>
      ))}
    </div>
  );
}

export function InlineError({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <p className="inline-error" role="alert">
      <Icon name="warning" />
      <span>{message}</span>
      {onRetry && <button type="button" className="link-button" onClick={onRetry}>再試一次</button>}
    </p>
  );
}
