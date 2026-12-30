'use client';

import { useEffect, useRef, useState } from 'react';
import {
  CONTRIBUTION_EVENT,
  CONTRIBUTION_HOLD_MS,
  contributionCopy,
  type ContributionDetail,
} from '../lib/celebration';
import { Mo } from './Scene';

type Burst = ContributionDetail & { id: number };

function badgeFor(detail: ContributionDetail): string {
  const label = typeof detail.label === 'string' ? detail.label.trim() : '';
  if (label) return label;
  const points = Number.isFinite(detail.points) ? Math.max(0, Math.round(detail.points)) : 0;
  if (detail.kind === 'add') return `+${points}`;
  return points > 0 ? `−${points}` : '移除';
}

/**
 * One-shot "contribution earned" burst that plays above every sheet.
 *
 * The layer is a manual popover so it joins the top layer like UndoBar;
 * z-index alone cannot rise above an open modal dialog. It is purely
 * decorative (aria-hidden, pointer-events: none) and clears itself once the
 * CSS timeline has faded out.
 */
export function ContributionCelebration() {
  const [burst, setBurst] = useState<Burst | null>(null);
  const layerRef = useRef<HTMLDivElement>(null);
  const nextId = useRef(0);

  useEffect(() => {
    let clearTimer: ReturnType<typeof setTimeout> | null = null;

    const onContribution = (event: Event) => {
      const detail = (event as CustomEvent<ContributionDetail>).detail;
      if (!detail || (detail.kind !== 'add' && detail.kind !== 'remove')) return;
      // A numeric id lets a second event replace the visible burst and restart
      // the CSS timeline instead of queueing another card.
      nextId.current += 1;
      setBurst({ ...detail, id: nextId.current });
      if (clearTimer !== null) clearTimeout(clearTimer);
      clearTimer = setTimeout(() => {
        clearTimer = null;
        setBurst(null);
      }, CONTRIBUTION_HOLD_MS);
    };

    window.addEventListener(CONTRIBUTION_EVENT, onContribution);
    return () => {
      window.removeEventListener(CONTRIBUTION_EVENT, onContribution);
      if (clearTimer !== null) clearTimeout(clearTimer);
    };
  }, []);

  // A manual popover puts the burst in the top layer, above an open slot
  // sheet. Without popover support the layer stays a plain fixed overlay.
  useEffect(() => {
    const layer = layerRef.current;
    if (!burst || !layer || typeof layer.showPopover !== 'function') return;
    try {
      layer.showPopover();
    } catch {
      /* already showing or unsupported */
    }
  }, [burst]);

  if (!burst) return null;
  const copy = contributionCopy(burst);

  return (
    <div
      ref={layerRef}
      className="contribution-celebration"
      data-kind={burst.kind}
      aria-hidden="true"
      popover="manual"
    >
      <div key={burst.id} className="contribution-card glass">
        <span className="contribution-mo">
          <span className="contribution-halo" />
          <span className="contribution-mo-drift">
            <Mo mood={burst.kind === 'add' ? 'celebrate' : 'calm'} />
          </span>
          <span className="contribution-spark s1" />
          <span className="contribution-spark s2" />
          <span className="contribution-spark s3" />
          <span className="contribution-spark s4" />
          <span className="contribution-spark s5" />
        </span>
        <span className="contribution-copy">
          <span className="contribution-title">{copy.title}</span>
          <span className="contribution-subtitle">{copy.subtitle}</span>
        </span>
        <span className="contribution-badge">{badgeFor(burst)}</span>
      </div>
    </div>
  );
}
