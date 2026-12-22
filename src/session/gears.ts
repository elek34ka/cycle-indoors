import { G } from '../devices/physics';

/**
 * Virtual gears, with the chain left on one real gear.
 *
 * Flywheel speed follows cadence and the real gear, so a virtual shift can
 * only change the brake. The trainer is told the gradient at which the real
 * gear takes the force the virtual gear would take on the road gradient.
 * Pure: the session owns the gear and does the sending.
 */

/** What the trainer is told about the road besides its gradient. brakeGrade
 *  undoes the trainer's own sum, so it must use the same numbers. */
export const SIM_CRR = 0.004;
/** FTMS wind resistance coefficient, kg/m, for a road bike at ~0.32 m^2 CdA */
export const SIM_CW = 0.51;

export const GEAR_COUNT = 24;
const EASIEST = 0.75;
const HARDEST = 5.5;

/** Every gear is harder than the last by the same proportion, about 9 %. */
export const GEAR_RATIOS: readonly number[] = Array.from({ length: GEAR_COUNT },
  (_, i) => EASIEST * (HARDEST / EASIEST) ** (i / (GEAR_COUNT - 1)));

export const CHAINRING_TEETH = { min: 20, max: 60 } as const;
export const SPROCKET_TEETH = { min: 9, max: 52 } as const;

/** The gradients a gear may ask the trainer for, percent. */
export const MIN_BRAKE_GRADE = -20;
export const MAX_BRAKE_GRADE = 25;

export function validTeeth(value: unknown, range: { min: number; max: number }): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= range.min && value <= range.max;
}

/** The ratio of the gear the chain stays on; undefined until both counts are entered. */
export function realRatio(chainring: number | null, sprocket: number | null): number | undefined {
  if (!validTeeth(chainring, CHAINRING_TEETH) || !validTeeth(sprocket, SPROCKET_TEETH)) return undefined;
  return chainring / sprocket;
}

/** The gear (from 1) closest to a ratio, by proportion. */
export function nearestGear(ratio: number): number {
  const steps = Math.log(ratio / EASIEST) / Math.log(HARDEST / EASIEST) * (GEAR_COUNT - 1);
  return Math.min(GEAR_COUNT, Math.max(1, Math.round(steps) + 1));
}

/** Flywheel speed in m/s for a cadence in the real gear. */
export function flywheelSpeed(cadence: number, real: number, circumferenceMm: number): number {
  return (cadence / 60) * real * (circumferenceMm / 1000);
}

/**
 * The gradient (percent) to send so that the real gear feels like the virtual
 * one. With k = virtual / real, the virtual bike moves k times faster than the
 * flywheel, and equal power needs k times its road force at the brake:
 *
 *   m·G·(g' + crr) + ½·cw·v² = k·(m·G·(g + crr) + ½·cw·(k·v)²)
 */
export function brakeGrade(road: number, virtual: number, real: number, flywheel: number, mass: number): number {
  const k = virtual / real;
  const slope = k * (road / 100 + SIM_CRR) - SIM_CRR;
  const drag = (0.5 * SIM_CW * flywheel * flywheel * (k ** 3 - 1)) / (mass * G);
  return Math.min(MAX_BRAKE_GRADE, Math.max(MIN_BRAKE_GRADE, 100 * (slope + drag)));
}
