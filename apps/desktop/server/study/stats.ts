// The shapes every study number comes in: a distribution as a Spread, a histogram as Buckets, a rate over time in windows.

/** A distribution, in the unit of what it measures. p10 is the value a tenth of them are under, and so on. */
export interface Spread {
  min: number;
  p10: number;
  p25: number;
  median: number;
  p75: number;
  p90: number;
  max: number;
  mean: number;
}

/** How many values are at least `from` and under `to`. The last bucket has no upper end: `to` is null. */
export interface Bucket {
  from: number;
  to: number | null;
  count: number;
}

export const round = (value: number, digits = 2) => Math.round(value * 10 ** digits) / 10 ** digits;

/** Null when there are no values. */
export function spread(values: number[]): Spread | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const at = (share: number) => round(sorted[Math.round(share * (sorted.length - 1))]!);
  return {
    min: at(0),
    p10: at(0.1),
    p25: at(0.25),
    median: at(0.5),
    p75: at(0.75),
    p90: at(0.9),
    max: at(1),
    mean: round(sorted.reduce((sum, value) => sum + value, 0) / sorted.length),
  };
}

export const median = (values: number[]) => spread(values)?.median ?? null;

/** Counts values into buckets split at `edges`, which start at the lowest value expected and go up. */
export function histogram(values: number[], edges: number[]): Bucket[] {
  return edges.map((from, i) => {
    const to = edges[i + 1] ?? null;
    return { from, to, count: values.filter((value) => value >= from && (to === null || value < to)).length };
  });
}

/** Windows for a rate over time: 10 seconds, longer for long videos so there are at most 30. */
export function windowSeconds(duration: number): number {
  return Math.max(10, Math.ceil(duration / 30 / 10) * 10);
}

/**
 * How many of `times` fall in each window from the start, per minute. A last window shorter than half a window
 * is counted with the one before it.
 */
export function perMinute(times: number[], duration: number, window: number): number[] {
  const starts: number[] = [];
  for (let start = 0; start < duration; start += window) starts.push(start);
  if (starts.length > 1 && duration - starts.at(-1)! < window / 2) starts.pop();
  return starts.map((start, i) => {
    const end = starts[i + 1] ?? duration;
    const count = times.filter((time) => time >= start && time < end).length;
    return round((count / (end - start)) * 60, 1);
  });
}
