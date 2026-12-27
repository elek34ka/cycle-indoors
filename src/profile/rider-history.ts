import { isDay, type Day } from './days';

/** What FTP or weight was set to, and the local day it was. It holds until
 *  the next entry. */
export interface HistoryEntry { day: Day; value: number; }

/** The history with `value` set on `day`: one entry a day, the last one
 *  entered, and none for a day that ends on the value before it. */
export function recordChange(history: readonly HistoryEntry[], day: Day, value: number): HistoryEntry[] {
  // An entry after today (the clock was moved, or the rider flew west) is replaced too.
  const earlier = history.filter((e) => e.day < day);
  return earlier[earlier.length - 1]?.value === value ? earlier : [...earlier, { day, value }];
}

/** Saved history as read back: malformed entries dropped, oldest first. */
export function cleanHistory(saved: unknown): HistoryEntry[] {
  if (!Array.isArray(saved)) return [];
  const byDay = new Map<Day, number>();
  for (const e of saved as Partial<HistoryEntry>[]) {
    if (isDay(e?.day) && typeof e.value === 'number' && Number.isFinite(e.value) && e.value > 0) byDay.set(e.day, e.value);
  }
  return [...byDay].map(([day, value]) => ({ day, value })).sort((a, b) => (a.day < b.day ? -1 : 1));
}
