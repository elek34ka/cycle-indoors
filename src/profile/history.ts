import type { RideLogEntry } from '../library/db';
import { addDays, addMonths, dayOf, mondayOf, type Day } from './days';

/** What the ride log adds up to. Pure: rides and `now` in, numbers out. */

/** A day's square gets darker at each of these, in seconds ridden. Fixed, not
 *  relative to the longest day, so one huge ride never fades all the others. */
export const SHADE_STEPS = [1, 30 * 60, 60 * 60, 90 * 60] as const;

/** 0 for no riding, up to 4 for 90 minutes or more. */
export const shadeOf = (seconds: number): number => SHADE_STEPS.filter((step) => seconds >= step).length;

export interface CalendarDay {
  day: Day;
  rides: number;
  /** s */
  seconds: number;
  shade: number;
}

export type CalendarRange = 'recent' | number;

/** The calendar's columns, Monday first: the last 12 months up to today, or
 *  one whole year. Null where a week reaches outside the range. */
export function calendarWeeks(rides: readonly RideLogEntry[], range: CalendarRange, now: number): (CalendarDay | null)[][] {
  const today = dayOf(now);
  const from = range === 'recent' ? addDays(addMonths(today, -12), 1) : `${range}-01-01`;
  const to = range === 'recent' ? today : `${range}-12-31`;
  const byDay = new Map<Day, { rides: number; seconds: number }>();
  for (const r of rides) {
    const day = dayOf(r.startedAt);
    const sum = byDay.get(day) ?? { rides: 0, seconds: 0 };
    byDay.set(day, { rides: sum.rides + 1, seconds: sum.seconds + r.duration });
  }
  const weeks: (CalendarDay | null)[][] = [];
  for (let monday = mondayOf(from); monday <= to; monday = addDays(monday, 7)) {
    weeks.push(Array.from({ length: 7 }, (_, i) => {
      const day = addDays(monday, i);
      if (day < from || day > to) return null;
      const sum = byDay.get(day) ?? { rides: 0, seconds: 0 };
      return { day, ...sum, shade: shadeOf(sum.seconds) };
    }));
  }
  return weeks;
}

/** Calendar years before this one that have rides, newest first. */
export function earlierYears(rides: readonly RideLogEntry[], now: number): number[] {
  const year = (ms: number) => new Date(ms).getFullYear();
  return [...new Set(rides.map((r) => year(r.startedAt)))].filter((y) => y < year(now)).sort((a, b) => b - a);
}

export interface Totals { rides: number; duration: number; distance: number; ascent: number; tss: number; }

/** This week from Monday, this month and this year, up to now. */
export function totals(rides: readonly RideLogEntry[], now: number): { week: Totals; month: Totals; year: Totals } {
  const today = dayOf(now);
  const since = (from: Day): Totals => rides.reduce<Totals>((sum, r) => {
    const day = dayOf(r.startedAt);
    if (day < from || day > today) return sum;
    return {
      rides: sum.rides + 1,
      duration: sum.duration + r.duration,
      distance: sum.distance + r.distance,
      ascent: sum.ascent + r.ascent,
      tss: sum.tss + r.tss,
    };
  }, { rides: 0, duration: 0, distance: 0, ascent: 0, tss: 0 });
  return { week: since(mondayOf(today)), month: since(`${today.slice(0, 7)}-01`), year: since(`${today.slice(0, 4)}-01-01`) };
}

/** Weeks in a row with a ride. This week counts once it has one, and does not
 *  break the streak before it is over. */
export function weekStreak(rides: readonly RideLogEntry[], now: number): number {
  const ridden = new Set(rides.map((r) => mondayOf(dayOf(r.startedAt))));
  let week = mondayOf(dayOf(now));
  if (!ridden.has(week)) week = addDays(week, -7);
  let count = 0;
  for (; ridden.has(week); week = addDays(week, -7)) count++;
  return count;
}

/** Percent is rounded down, so it says 100 only once the goal is reached. */
export function goalProgress(seconds: number, goalMinutes: number): { percent: number; reached: boolean } {
  const ratio = seconds / (goalMinutes * 60);
  return { percent: Math.floor(ratio * 100), reached: ratio >= 1 };
}

export type RecordKey = 'duration' | 'distance' | 'ascent' | 'tss' | 'best5' | 'best20';
export interface PersonalRecord { key: RecordKey; value: number; ride: RideLogEntry; }

const RECORD_KEYS: readonly RecordKey[] = ['duration', 'distance', 'ascent', 'tss', 'best5', 'best20'];

/** The best ride for each number; the first to reach it keeps it on a tie. A
 *  number no ride has is left out. */
export function personalRecords(rides: readonly RideLogEntry[]): PersonalRecord[] {
  const oldestFirst = [...rides].sort((a, b) => a.startedAt - b.startedAt);
  return RECORD_KEYS.flatMap((key) => {
    let best: PersonalRecord | undefined;
    for (const ride of oldestFirst) {
      const value = ride[key] ?? 0;
      if (value > (best?.value ?? 0)) best = { key, value, ride };
    }
    return best ? [best] : [];
  });
}
