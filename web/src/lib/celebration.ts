/**
 * Contribution celebration events shared by the add/delete flows and the
 * layout-level overlay.
 *
 * Deliberately free of app aliases and runtime imports so node:test can load
 * this file directly (Node strips the erasable TypeScript types).
 */

/** Fired on `window` whenever an add or delete changes contribution points. */
export const CONTRIBUTION_EVENT = 'morrow:contribution';

/** How long the overlay stays mounted; its CSS timeline fades out by ~2s. */
export const CONTRIBUTION_HOLD_MS = 2100;

export type ContributionKind = 'add' | 'remove';

export interface ContributionDetail {
  kind: ContributionKind;
  points: number;
  /** Display label of the category, e.g. 考試. */
  label?: string;
  /** Number of items added in one go (Mo paste). */
  count?: number;
}

export interface ContributionCopy {
  title: string;
  subtitle: string;
}

function normalizedPoints(points: number): number {
  if (!Number.isFinite(points)) return 0;
  return Math.max(0, Math.round(points));
}

/** Pure copy for the overlay, unit-tested without a DOM. */
export function contributionCopy(detail: ContributionDetail): ContributionCopy {
  const points = normalizedPoints(detail.points);

  if (detail.kind === 'remove') {
    return {
      title: '已刪除',
      subtitle: points > 0 ? `貢獻 −${points}` : '已從課表移除',
    };
  }

  const count = typeof detail.count === 'number' && detail.count > 1 ? Math.floor(detail.count) : 0;
  const label = typeof detail.label === 'string' ? detail.label.trim() : '';
  return {
    title: `貢獻 +${points}`,
    subtitle: label || (count > 0 ? `已加入 ${count} 筆事項` : '已記錄你的貢獻'),
  };
}

/** Dispatches the celebration event; safe to call during SSR or in Node. */
export function celebrateContribution(detail: ContributionDetail): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent<ContributionDetail>(CONTRIBUTION_EVENT, { detail }));
}
