import type { RideLogEntry } from '../library/db';
import { addDays, addMonths, dayOf, type Day } from './days';

export const FITNESS_DAYS = 42;
export const FATIGUE_DAYS = 7;

export interface LoadDay {
  day: Day;
  tss: number;
  /** 42-day weighted average of daily TSS */
  fitness: number;
  /** the same over 7 days */
  fatigue: number;
  /** yesterday's fitness less yesterday's fatigue: how fresh the day starts */
  form: number;
}

/**
 * Every local day from the first logged ride to today. Both averages start
 * from zero, so the first weeks read low; the view says so.
 */
export function trainingLoad(rides: readonly RideLogEntry[], now: number): LoadDay[] {
  const today = dayOf(now);
  const tss = new Map<Day, number>();
  for (const r of rides) {
    const day = dayOf(r.startedAt);
    tss.set(day, (tss.get(day) ?? 0) + r.tss);
  }
  const first = [...tss.keys()].sort()[0];
  const out: LoadDay[] = [];
  let fitness = 0;
  let fatigue = 0;
  for (let day = first; day !== undefined && day <= today; day = addDays(day, 1)) {
    const load = tss.get(day) ?? 0;
    const form = fitness - fatigue;
    fitness += (load - fitness) / FITNESS_DAYS;
    fatigue += (load - fatigue) / FATIGUE_DAYS;
    out.push({ day, tss: load, fitness, fatigue, form });
  }
  return out;
}

/** The last 6 months of it: what the graph shows. */
export function recentLoad(load: readonly LoadDay[], now: number): LoadDay[] {
  const from = addMonths(dayOf(now), -6);
  return load.filter((d) => d.day >= from);
}
