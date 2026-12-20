import { NO_ANSWER } from '../devices/ble/cps-control';
import type { RememberedZero } from '../devices/ble/pair';

/** Where zeroing a power meter has got to. One at a time across all meters,
 *  so every state names the meter it is about. `previous` is the offset of
 *  the zero before this one, when both are known. */
export type ZeroState =
  | { phase: 'idle' }
  | { phase: 'zeroing'; deviceId: string }
  | { phase: 'succeeded'; deviceId: string; offset?: number; previous?: number }
  | { phase: 'failed'; deviceId: string; reason: string };

export type ZeroEvent =
  | { type: 'requested'; deviceId: string }
  | { type: 'answered'; offset?: number; previous?: number }
  | { type: 'refused'; reason: string }
  | { type: 'timeout' }
  | { type: 'disconnected' }
  | { type: 'dismissed' };

export const ZERO_IDLE: ZeroState = { phase: 'idle' };

export { NO_ANSWER };
export const METER_DISCONNECTED = 'the meter disconnected';
export const NOT_ZEROED_TODAY = 'Not zeroed today';
/** How to get ready, for the Zero button's title. */
export const ZERO_ADVICE = 'Zero the power meter: stop pedalling and unclip; most meters want the crank arm '
  + 'pointing straight down. Takes a few seconds.';

export function isZeroing(state: ZeroState): state is Extract<ZeroState, { phase: 'zeroing' }> {
  return state.phase === 'zeroing';
}

/**
 * One step of a zero. Events that make no sense in the current phase leave
 * it unchanged, so a late answer cannot overturn a zero that already ended.
 */
export function zeroReduce(state: ZeroState, event: ZeroEvent): ZeroState {
  if (!isZeroing(state)) {
    if (event.type === 'requested') return { phase: 'zeroing', deviceId: event.deviceId };
    if (event.type === 'dismissed') return ZERO_IDLE;
    return state;
  }
  const { deviceId } = state;
  switch (event.type) {
    case 'requested':
    case 'dismissed':
      return state;
    case 'answered': {
      const next: ZeroState = { phase: 'succeeded', deviceId };
      if (event.offset !== undefined) {
        next.offset = event.offset;
        if (event.previous !== undefined) next.previous = event.previous;
      }
      return next;
    }
    case 'refused':
      return { phase: 'failed', deviceId, reason: event.reason };
    case 'timeout':
      return { phase: 'failed', deviceId, reason: NO_ANSWER };
    case 'disconnected':
      return { phase: 'failed', deviceId, reason: METER_DISCONNECTED };
  }
}

const signed = (n: number) => (n > 0 ? `+${n}` : String(n));

/** What the meter's row says about a zero. */
export function describeZero(state: ZeroState): string {
  switch (state.phase) {
    case 'idle':
      return '';
    case 'zeroing':
      return 'Zeroing… stop pedalling and keep the cranks still';
    case 'succeeded': {
      if (state.offset === undefined) return 'Zeroed';
      const change = state.previous === undefined
        ? ''
        : ` (was ${state.previous}, ${signed(state.offset - state.previous)})`;
      return `Zeroed · offset ${state.offset}${change}`;
    }
    case 'failed':
      return `Zeroing failed: ${state.reason}. Try again.`;
  }
}

/** Whether the last zero was taken on the rider's current local day. */
export function zeroedToday(last: RememberedZero | undefined, now: Date): boolean {
  if (!last) return false;
  const then = new Date(last.at);
  return then.getFullYear() === now.getFullYear()
    && then.getMonth() === now.getMonth()
    && then.getDate() === now.getDate();
}
