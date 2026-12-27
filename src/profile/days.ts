/**
 * Local calendar days as `YYYY-MM-DD`, which sort and compare as text. Every
 * step goes through the calendar (`new Date(y, m, d + n)`), never by adding
 * 86 400 000 ms: a day the clocks change is 23 or 25 hours long, and adding
 * milliseconds then repeats a date or skips one.
 */
export type Day = string;

const pad = (n: number) => String(n).padStart(2, '0');
const keyOf = (d: Date): Day => `${String(d.getFullYear()).padStart(4, '0')}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const parts = (day: Day) => day.split('-').map(Number) as [number, number, number];

/** The local day an instant (unix ms) falls on. */
export const dayOf = (ms: number): Day => keyOf(new Date(ms));

/** Local midnight, or the first instant after it where midnight was skipped. */
export function dateOf(day: Day): Date {
  const [y, m, d] = parts(day);
  return new Date(y, m - 1, d);
}

export function addDays(day: Day, n: number): Day {
  const [y, m, d] = parts(day);
  return keyOf(new Date(y, m - 1, d + n));
}

/** The same date `n` months on, or the month's last day where it has none. */
export function addMonths(day: Day, n: number): Day {
  const [y, m, d] = parts(day);
  const last = new Date(y, m + n, 0).getDate();
  return keyOf(new Date(y, m - 1 + n, Math.min(d, last)));
}

/** The Monday of a day's week. Weeks start on Monday throughout Profile. */
export const mondayOf = (day: Day): Day => addDays(day, -((dateOf(day).getDay() + 6) % 7));

/** Whether text is a real date in this form. */
export function isDay(value: unknown): value is Day {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && keyOf(dateOf(value)) === value;
}

/** "3 May 2026" in the rider's own language. */
export const dayText = (day: Day): string =>
  dateOf(day).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
