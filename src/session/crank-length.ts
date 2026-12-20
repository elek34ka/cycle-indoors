import type { PowerMeterCrank } from '../devices/types';

/** The app's own sanity range, mm. The standard sets none; children's cranks
 *  start around 110 mm and common road and track cranks stay under 200. */
export const CRANK_MIN_MM = 100;
export const CRANK_MAX_MM = 220;
export const CRANK_RANGE_MESSAGE = `The crank length must be between ${CRANK_MIN_MM} and ${CRANK_MAX_MM} mm`;
export const NOT_CONFIRMED = 'the meter did not confirm the length';
/** For the Change button's title. */
export const CRANK_ADVICE = 'Set the crank length this power meter uses. It is stored in the meter itself, '
  + 'so every app and head unit reading the meter uses it too.';

/** The rider's entry as a length to send, rounded to the meter's 0.5 mm,
 *  or the reason it will not be sent. */
export function parseCrankLength(text: string): { mm: number } | { error: string } {
  const value = Number(text.trim().replace(',', '.'));
  if (text.trim() === '' || !Number.isFinite(value)) return { error: CRANK_RANGE_MESSAGE };
  const mm = Math.round(value * 2) / 2;
  if (mm < CRANK_MIN_MM || mm > CRANK_MAX_MM) return { error: CRANK_RANGE_MESSAGE };
  return { mm };
}

/** "170 mm", "172.5 mm". */
export function formatCrankLength(mm: number): string {
  return `${Number.isInteger(mm) ? mm : mm.toFixed(1)} mm`;
}

/** The crank length line on a meter's row. */
export function describeCrankLength(crank: Pick<PowerMeterCrank, 'lengthMm' | 'reading' | 'torqueBased'>): string {
  const length = crank.lengthMm !== undefined
    ? `Crank length ${formatCrankLength(crank.lengthMm)}`
    : crank.reading ? 'Reading crank length…' : 'Crank length not known';
  return crank.torqueBased
    ? `${length} · this meter measures torque, so its power does not depend on it`
    : length;
}

/** What to add after a change: nothing when the meter holds what was sent. */
export function describeCrankChange(sent: number, reported: number | undefined): string {
  if (reported === undefined) return NOT_CONFIRMED;
  if (reported === sent) return '';
  return `the meter kept ${formatCrankLength(reported)}, not ${formatCrankLength(sent)}`;
}
