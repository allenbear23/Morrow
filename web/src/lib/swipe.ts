/** Minimum horizontal travel (px) before a drag counts as a week swipe. */
export const SWIPE_MIN_DISTANCE = 56;

/**
 * Maps a touch drag to a week change.
 *
 * Returns `1` for a left swipe (dx negative → next week), `-1` for a right
 * swipe (dx positive → previous week), and `null` when the gesture is too
 * short or too vertical to be a deliberate horizontal swipe.
 */
export function swipeWeekDelta(dx: number, dy: number): -1 | 1 | null {
  if (!Number.isFinite(dx) || !Number.isFinite(dy)) return null;
  if (Math.abs(dx) < SWIPE_MIN_DISTANCE) return null;
  if (Math.abs(dx) <= Math.abs(dy) * 1.5) return null;
  return dx < 0 ? 1 : -1;
}
