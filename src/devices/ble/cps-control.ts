import type { ControlPointIO } from './ftms-control';

/** Cycling Power Control Point (0x2A66) opcodes this app sends. CPS 1.1. */
export const CPS_OPCODE = {
  setCrankLength: 0x04,
  requestCrankLength: 0x05,
  startOffsetCompensation: 0x0c,
  startEnhancedOffsetCompensation: 0x10,
  responseCode: 0x20,
} as const;

export const CPS_RESULT = {
  success: 0x01,
  notSupported: 0x02,
  invalidParameter: 0x03,
  failed: 0x04,
} as const;

const RESULT_TEXT: Record<number, string> = {
  [CPS_RESULT.success]: 'success',
  [CPS_RESULT.notSupported]: 'not supported',
  [CPS_RESULT.invalidParameter]: 'invalid parameter',
  [CPS_RESULT.failed]: 'operation failed',
};

const OPCODE_TEXT: Record<number, string> = {
  [CPS_OPCODE.setCrankLength]: 'set crank length',
  [CPS_OPCODE.requestCrankLength]: 'request crank length',
  [CPS_OPCODE.startOffsetCompensation]: 'offset compensation',
  [CPS_OPCODE.startEnhancedOffsetCompensation]: 'enhanced offset compensation',
};

/** The offset a meter sends when it has none to report (CPS 3.4.2.12). */
export const OFFSET_NOT_AVAILABLE = 0xffff;

/** What an enhanced offset compensation's failure code means (CPS 3.4.2.16). */
export const WRONG_POSITION = 'the crank was in the wrong position';
export const MAKER_ERROR = 'the meter reported its own error';
export const NO_ANSWER = 'the meter did not answer';

export function cpsOpcodeName(opcode: number): string {
  return OPCODE_TEXT[opcode] ?? `opcode 0x${opcode.toString(16)}`;
}

/** Ask the meter to zero itself. The enhanced form reports why it failed. */
export function encodeOffsetCompensation(enhanced: boolean): Uint8Array {
  return Uint8Array.of(enhanced
    ? CPS_OPCODE.startEnhancedOffsetCompensation
    : CPS_OPCODE.startOffsetCompensation);
}

/** Ask for the crank length the meter uses. */
export function encodeRequestCrankLength(): Uint8Array {
  return Uint8Array.of(CPS_OPCODE.requestCrankLength);
}

/** Set the crank length: UINT16 in half-millimetres (CPS 3.4.2.4). */
export function encodeSetCrankLength(mm: number): Uint8Array {
  const half = Math.max(0, Math.min(0xffff, Math.round(mm * 2)));
  return Uint8Array.of(CPS_OPCODE.setCrankLength, half & 0xff, half >> 8);
}

export interface CpsResponse {
  requestOpcode: number;
  result: number;
  ok: boolean;
  text: string;
  /** whatever follows the result code */
  parameters: DataView;
}

/** Responses arrive as an indication: 0x20, request opcode, result code, then
 *  any response parameters. */
export function parseCpsResponse(view: DataView): CpsResponse | undefined {
  if (view.byteLength < 3) return undefined;
  if (view.getUint8(0) !== CPS_OPCODE.responseCode) return undefined;
  const requestOpcode = view.getUint8(1);
  const result = view.getUint8(2);
  return {
    requestOpcode,
    result,
    ok: result === CPS_RESULT.success,
    text: RESULT_TEXT[result] ?? `result 0x${result.toString(16)}`,
    parameters: new DataView(view.buffer, view.byteOffset + 3, view.byteLength - 3),
  };
}

/**
 * The offset in a successful zero's response, as the meter sent it. Signed for
 * the standard procedure, unsigned for the enhanced one (CPS 3.4.2.12 and
 * 3.4.2.16); 0xFFFF means "not available" in both. Undefined when absent.
 */
export function offsetOf(response: CpsResponse): number | undefined {
  const p = response.parameters;
  if (!response.ok || p.byteLength < 2) return undefined;
  const raw = p.getUint16(0, true);
  if (raw === OFFSET_NOT_AVAILABLE) return undefined;
  return response.requestOpcode === CPS_OPCODE.startEnhancedOffsetCompensation ? raw : p.getInt16(0, true);
}

/** The crank length in a successful Request Crank Length response, in mm
 *  (UINT16 at 1/2 mm, CPS 3.4.2.5). Undefined when absent. */
export function crankLengthOf(response: CpsResponse): number | undefined {
  if (!response.ok || response.parameters.byteLength < 2) return undefined;
  return response.parameters.getUint16(0, true) / 2;
}

/** Why a zero failed, in the rider's words. Only the enhanced procedure says
 *  more than "operation failed", and not every meter sends its code. */
export function failureReason(response: CpsResponse): string {
  if (response.requestOpcode === CPS_OPCODE.startEnhancedOffsetCompensation
    && response.result === CPS_RESULT.failed && response.parameters.byteLength >= 1) {
    const code = response.parameters.getUint8(0);
    if (code === 0x01) return WRONG_POSITION;
    if (code === 0xff) return MAKER_ERROR;
  }
  return response.text;
}

/** Long enough for any meter to finish zeroing: the ATT transaction timeout. */
const RESPONSE_TIMEOUT_MS = 30_000;

/**
 * Drives one power meter's control point. GATT allows a single outstanding
 * operation per device, so every exchange (a write and the indication that
 * answers it) is one slot in one chain. Unlike FTMS there is no control to
 * request: a write is answered or it is not.
 */
export class CyclingPowerControlPoint {
  private chain: Promise<unknown> = Promise.resolve();
  private pending: { opcode: number; settle: (r: CpsResponse | undefined) => void; timer: number } | undefined;

  constructor(private readonly io: ControlPointIO, private readonly timeoutMs = RESPONSE_TIMEOUT_MS) {}

  /** Called for every indication on the control point. */
  onIndication(view: DataView): void {
    const response = parseCpsResponse(view);
    const pending = this.pending;
    if (!response || !pending || pending.opcode !== response.requestOpcode) return;
    clearTimeout(pending.timer);
    this.pending = undefined;
    pending.settle(response);
  }

  /**
   * Send a command and wait for its answer. Resolves with `undefined` when the
   * meter never answers; rejects when the write itself fails. `timeoutMs`
   * overrides the default wait, so a quick exchange does not hold the queue
   * for as long as a zero may.
   */
  request(bytes: Uint8Array, timeoutMs = this.timeoutMs): Promise<CpsResponse | undefined> {
    const opcode = bytes[0];
    const task = () => this.transfer(bytes, opcode, timeoutMs);
    const result = this.chain.then(task, task);
    this.chain = result.then(() => undefined, () => undefined);
    return result;
  }

  /** Must only be called from inside the chain. */
  private async transfer(bytes: Uint8Array, opcode: number, timeoutMs: number): Promise<CpsResponse | undefined> {
    const waiter = new Promise<CpsResponse | undefined>((resolve) => {
      const timer = setTimeout(() => {
        if (this.pending?.opcode !== opcode) return;
        this.pending = undefined;
        resolve(undefined);
      }, timeoutMs) as unknown as number;
      this.pending = { opcode, settle: resolve, timer };
    });
    try {
      await this.io.write(bytes);
    } catch (err) {
      if (this.pending?.opcode === opcode) {
        clearTimeout(this.pending.timer);
        this.pending = undefined;
      }
      throw err;
    }
    return waiter;
  }
}
