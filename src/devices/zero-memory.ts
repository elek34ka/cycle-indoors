import { lastZero, rememberZero, type RememberedZero } from './ble/pair';

/** Where a power meter's last zero is kept. */
export interface ZeroMemory {
  get(id: string): RememberedZero | undefined;
  set(id: string, zero: RememberedZero): void;
}

/**
 * A Bluetooth meter's zero goes in its known-device record, so it outlives a
 * reload and goes with Forget. Anything else (the simulated meter) is kept in
 * memory only, like the simulated meter itself.
 */
export function createZeroMemory(): ZeroMemory {
  const inMemory = new Map<string, RememberedZero>();
  const isBle = (id: string) => id.startsWith('ble:');
  return {
    get: (id) => (isBle(id) ? lastZero(id) : inMemory.get(id)),
    set: (id, zero) => {
      if (isBle(id)) rememberZero(id, zero);
      else inMemory.set(id, zero);
    },
  };
}
