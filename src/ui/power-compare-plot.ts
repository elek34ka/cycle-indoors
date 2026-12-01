import type { Plot } from './elevation-graph';

/**
 * The one mapping between a second of a power comparison and a canvas x,
 * shared by the drawing and the hover readout so the cursor cannot drift
 * from what it points at (as `xForDistance`/`distanceForX` do for routes).
 */
export function xForSecond(second: number, plot: Plot, seconds: number): number {
  return plot.x + (seconds > 1 ? second / (seconds - 1) : 0) * plot.w;
}

/** The nearest second under canvas x, or undefined outside the plot. */
export function secondForX(x: number, plot: Plot, seconds: number): number | undefined {
  if (seconds < 1) return undefined;
  const ratio = (x - plot.x) / plot.w;
  if (ratio < 0 || ratio > 1) return undefined;
  return Math.round(ratio * (seconds - 1));
}
