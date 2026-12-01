/**
 * The arithmetic of comparing a trainer's power with a power meter's: pure,
 * so the suite checks it without a browser and the panel only shows what it
 * returns. Readings arrive as per-second buckets (see `PowerComparison`);
 * everything here works on whole seconds of the test.
 */

/** The readings one device sent during one second of the test. */
export interface Bucket { sum: number; count: number; }

/** Buckets by second of the test; a second with no reading is empty. */
export type Series = (Bucket | undefined)[];

/** One second of the test: each device's power, when it has one. */
export interface Row {
  /** seconds from the start of the test */
  t: number;
  trainer?: number;
  meter?: number;
}

/** A device's last value stands in for a silent second for this long. */
export const CARRY_SECONDS = 2;
/** The trainer's delay is searched for in whole seconds up to this far either way. */
export const MAX_DELAY = 5;
/** Fewer compared seconds than this give no stats. */
export const MIN_SECONDS = 30;
export const BAND_WATTS = 50;
/** A band needs this many compared seconds to be shown. */
export const MIN_BAND_SECONDS = 10;

export function addReading(series: Series, second: number, watts: number): void {
  const bucket = series[second];
  if (bucket) { bucket.sum += watts; bucket.count += 1; }
  else series[second] = { sum: watts, count: 1 };
}

/** Each device's mean for every second of `seconds`, a silent second taking
 *  that device's last value when it is at most `carry` seconds old. */
export function alignSeconds(trainer: Series, meter: Series, seconds: number, carry = CARRY_SECONDS): Row[] {
  const fill = (series: Series): (number | undefined)[] => {
    const out: (number | undefined)[] = [];
    let last: number | undefined;
    let lastAt = -Infinity;
    for (let t = 0; t < seconds; t++) {
      const bucket = series[t];
      if (bucket && bucket.count > 0) {
        last = bucket.sum / bucket.count;
        lastAt = t;
        out.push(last);
      } else {
        out.push(t - lastAt <= carry ? last : undefined);
      }
    }
    return out;
  };
  const tw = fill(trainer);
  const mw = fill(meter);
  const rows: Row[] = [];
  for (let t = 0; t < seconds; t++) {
    const row: Row = { t };
    if (tw[t] !== undefined) row.trainer = tw[t];
    if (mw[t] !== undefined) row.meter = mw[t];
    rows.push(row);
  }
  return rows;
}

/** A pair of values that counts: both present, and not both 0 (coasting). */
interface Pair { trainer: number; meter: number; }

function isCompared(trainer: number | undefined, meter: number | undefined): boolean {
  return trainer !== undefined && meter !== undefined && !(trainer === 0 && meter === 0);
}

/** The rows that count towards the comparison. */
export function compared(rows: readonly Row[]): Row[] {
  return rows.filter((r) => isCompared(r.trainer, r.meter));
}

/** The meter's second `t` paired with the trainer's second `t + delay`: a
 *  trainer that lags by `delay` seconds shows a change that much later. */
function pairs(rows: readonly Row[], delay: number): Pair[] {
  const out: Pair[] = [];
  for (const row of rows) {
    const trainer = rows[row.t + delay]?.trainer;
    if (isCompared(trainer, row.meter)) out.push({ trainer: trainer!, meter: row.meter! });
  }
  return out;
}

/**
 * How many whole seconds the trainer lags the meter (negative: leads): the
 * shift within ±`max` with the lowest mean squared difference. Squared
 * difference, not correlation, because correlation ignores offset and
 * scale, which are exactly what differ. Ties go to the smaller shift; a
 * shift that pairs up fewer than half as many seconds as none is ignored.
 */
export function findDelay(rows: readonly Row[], max = MAX_DELAY): number {
  const base = pairs(rows, 0).length;
  if (base === 0) return 0;
  let best = 0;
  let bestScore = Infinity;
  const order = [0];
  for (let k = 1; k <= max; k++) order.push(k, -k);
  for (const shift of order) {
    const list = pairs(rows, shift);
    if (list.length * 2 < base) continue;
    const score = list.reduce((s, p) => s + (p.trainer - p.meter) ** 2, 0) / list.length;
    if (score < bestScore) { best = shift; bestScore = score; }
  }
  return best;
}

export interface Band {
  /** meter power, from inclusive */
  from: number;
  /** meter power, to exclusive */
  to: number;
  seconds: number;
  /** trainer minus meter, W */
  meanDiff: number;
  /** of the meter's power in the band, %; undefined when that is 0 */
  meanDiffPct?: number;
}

export interface CompareStats {
  seconds: number;
  /** the shift the stats were computed at, as `findDelay` reports it */
  delay: number;
  avgTrainer: number;
  avgMeter: number;
  /** trainer minus meter, W */
  meanDiff: number;
  meanAbsDiff: number;
  /** Σdiff / Σmeter, %, so near-zero seconds cannot blow it up; undefined when Σmeter is 0 */
  meanDiffPct?: number;
  meanAbsDiffPct?: number;
  /** trainer ≈ slope × meter + offset; slope undefined when the meter never varied */
  slope?: number;
  offset: number;
  bands: Band[];
}

const pct = (part: number, whole: number) => (whole > 0 ? (part / whole) * 100 : undefined);

/** The comparison's figures with the trainer shifted by `delay`, or
 *  undefined with fewer than `MIN_SECONDS` compared seconds. */
export function compareStats(rows: readonly Row[], delay: number): CompareStats | undefined {
  const list = pairs(rows, delay);
  const n = list.length;
  if (n < MIN_SECONDS) return undefined;

  let sumT = 0, sumM = 0, sumDiff = 0, sumAbs = 0;
  for (const p of list) {
    sumT += p.trainer;
    sumM += p.meter;
    sumDiff += p.trainer - p.meter;
    sumAbs += Math.abs(p.trainer - p.meter);
  }
  const avgT = sumT / n;
  const avgM = sumM / n;

  let sxx = 0, sxy = 0;
  for (const p of list) {
    sxx += (p.meter - avgM) ** 2;
    sxy += (p.meter - avgM) * (p.trainer - avgT);
  }
  const slope = sxx > 1e-9 ? sxy / sxx : undefined;
  const offset = slope === undefined ? avgT - avgM : avgT - slope * avgM;

  const byBand = new Map<number, { seconds: number; diff: number; meter: number }>();
  for (const p of list) {
    const from = Math.floor(p.meter / BAND_WATTS) * BAND_WATTS;
    const band = byBand.get(from) ?? { seconds: 0, diff: 0, meter: 0 };
    band.seconds += 1;
    band.diff += p.trainer - p.meter;
    band.meter += p.meter;
    byBand.set(from, band);
  }
  const bands: Band[] = [...byBand.entries()]
    .filter(([, b]) => b.seconds >= MIN_BAND_SECONDS)
    .sort(([a], [b]) => a - b)
    .map(([from, b]) => ({
      from,
      to: from + BAND_WATTS,
      seconds: b.seconds,
      meanDiff: b.diff / b.seconds,
      meanDiffPct: pct(b.diff, b.meter),
    }));

  return {
    seconds: n,
    delay,
    avgTrainer: avgT,
    avgMeter: avgM,
    meanDiff: sumDiff / n,
    meanAbsDiff: sumAbs / n,
    meanDiffPct: pct(sumDiff, sumM),
    meanAbsDiffPct: pct(sumAbs, sumM),
    slope,
    offset,
    bands,
  };
}

export interface LiveFigures {
  /** 3 s averages over the last three completed seconds */
  trainer?: number;
  meter?: number;
  /** trainer minus meter of those averages */
  diff?: number;
  diffPct?: number;
  /** over every compared second so far, with no shift */
  meanDiff?: number;
  seconds: number;
}

/** What the panel shows while a test runs, from the rows of its completed seconds. */
export function liveFigures(rows: readonly Row[]): LiveFigures {
  const recent = rows.slice(-3);
  const mean = (values: (number | undefined)[]) => {
    const present = values.filter((v): v is number => v !== undefined);
    return present.length ? present.reduce((s, v) => s + v, 0) / present.length : undefined;
  };
  const trainer = mean(recent.map((r) => r.trainer));
  const meter = mean(recent.map((r) => r.meter));
  const diff = trainer !== undefined && meter !== undefined ? trainer - meter : undefined;
  const counted = compared(rows);
  return {
    trainer,
    meter,
    diff,
    diffPct: diff !== undefined && meter ? pct(diff, meter) : undefined,
    meanDiff: counted.length
      ? counted.reduce((s, r) => s + r.trainer! - r.meter!, 0) / counted.length
      : undefined,
    seconds: counted.length,
  };
}

const csvValue = (v: number | undefined) => (v === undefined ? '' : String(Math.round(v * 10) / 10));

/** Every second of the test as it was recorded: unshifted, and a second in
 *  which a device sent nothing left empty, with no carry-over. */
export function toCsv(trainer: Series, meter: Series, seconds: number): string {
  const lines = ['time_s,trainer_w,meter_w'];
  for (const r of alignSeconds(trainer, meter, seconds, 0)) lines.push(`${r.t},${csvValue(r.trainer)},${csvValue(r.meter)}`);
  return `${lines.join('\n')}\n`;
}
