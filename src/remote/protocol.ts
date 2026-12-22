/**
 * What the laptop, the phone and the room Worker (`remote/`) say to each
 * other. Shared by all three, so it imports nothing and touches no DOM.
 *
 * Commands name the result, not the button: `gear+` rather than `plus`,
 * `pause` rather than `toggle`. A tap that crosses a block change, or arrives
 * twice, then does nothing instead of the wrong thing.
 */

export type Role = 'host' | 'phone';

export const ROOM_PATH = '/v1/room';
/** Offered with `<role>.<code>` beside it; the room answers with this one. */
export const PROTOCOL = 'cycle-indoors-remote.v1';
export const PING = 'ping';
export const PONG = 'pong';
export const MAX_MESSAGE_CHARS = 512;
/** A command later than this after its tap is dropped. */
export const MAX_COMMAND_AGE_MS = 2000;

/** Close codes after which a page must not reconnect by itself. */
export const CLOSE_REPLACED = 4001;
export const CLOSE_DISCONNECTED = 4002;

/** 128 bits, base64url. */
const CODE = /^[A-Za-z0-9_-]{22}$/;
export const isCode = (text: string): boolean => CODE.test(text);

export function newCode(random: (bytes: Uint8Array) => Uint8Array = (b) => crypto.getRandomValues(b)): string {
  const bytes = random(new Uint8Array(16));
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** The WebSocket subprotocols that carry the role and code. Not in the URL,
 *  which ends up in request logs. */
export const subprotocols = (role: Role, code: string): string[] => [PROTOCOL, `${role}.${code}`];

export function readSubprotocols(header: string | null): { role: Role; code: string } | undefined {
  const offered = (header ?? '').split(',').map((p) => p.trim());
  if (offered.length !== 2 || offered[0] !== PROTOCOL) return undefined;
  const [role, code, ...rest] = offered[1].split('.');
  if ((role !== 'host' && role !== 'phone') || rest.length || !isCode(code ?? '')) return undefined;
  return { role, code };
}

export const COMMANDS = ['gear+', 'gear-', 'bias+', 'bias-', 'erg', 'free', 'start', 'pause', 'lap', 'finish'] as const;
export type CommandName = (typeof COMMANDS)[number];

export interface Command {
  cmd: CommandName;
  /** `at` of the last state the phone had, echoed back */
  at: number;
  /** ms on the phone's own clock since that state arrived */
  waited: number;
}

/** Why the − / + pair has nothing to change. */
const NOTHING = ['watts', 'override', 'no-gears'] as const;
export type NothingReason = (typeof NOTHING)[number];

export type PairControl =
  | { kind: 'gear'; number: number; count: number }
  | { kind: 'bias'; percent: number }
  | { kind: 'none'; why: NothingReason };

const MODES = ['erg', 'free'] as const;
const STATES = ['idle', 'running', 'paused', 'finished'] as const;

export interface RemoteState {
  /** the laptop's clock when this was sent, ms */
  at: number;
  state: (typeof STATES)[number];
  control: PairControl;
  target: { watts: number } | { grade: number } | null;
  /** ride timer, seconds; the phone runs it on between messages */
  elapsed: number;
  /** what the rider chose; null when there is no workout to switch */
  mode: (typeof MODES)[number] | null;
  /** when the current block ends, on the ride timer, seconds. The end and not
   *  the time left, so it is sent once a block and the phone counts down */
  blockEnd: number | null;
}

/** From the room: whether the other side is there. */
export interface Presence { peer: boolean; }

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isNumber = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const oneOf = <T extends string>(list: readonly T[], v: unknown): v is T => (list as readonly unknown[]).includes(v);

function readJson(text: unknown): Record<string, unknown> | undefined {
  if (typeof text !== 'string' || text.length > MAX_MESSAGE_CHARS) return undefined;
  try {
    const value: unknown = JSON.parse(text);
    return isObject(value) ? value : undefined;
  } catch { return undefined; }
}

// The parsers build a new object from the known fields, so nothing else a
// message carries is ever passed on.

export function parseCommand(text: unknown): Command | undefined {
  const m = readJson(text);
  if (!m || !oneOf(COMMANDS, m.cmd) || !isNumber(m.at) || !isNumber(m.waited) || m.waited < 0) return undefined;
  return { cmd: m.cmd, at: m.at, waited: m.waited };
}

function readControl(v: unknown): PairControl | undefined {
  if (!isObject(v)) return undefined;
  if (v.kind === 'gear' && isNumber(v.number) && isNumber(v.count)) return { kind: 'gear', number: v.number, count: v.count };
  if (v.kind === 'bias' && isNumber(v.percent)) return { kind: 'bias', percent: v.percent };
  if (v.kind === 'none' && oneOf(NOTHING, v.why)) return { kind: 'none', why: v.why };
  return undefined;
}

function readTarget(v: unknown): RemoteState['target'] | undefined {
  if (v === null) return null;
  if (!isObject(v)) return undefined;
  if (isNumber(v.watts)) return { watts: v.watts };
  if (isNumber(v.grade)) return { grade: v.grade };
  return undefined;
}

export function parseState(text: unknown): RemoteState | undefined {
  const m = readJson(text);
  if (!m || !isNumber(m.at) || !oneOf(STATES, m.state) || !isNumber(m.elapsed)) return undefined;
  const control = readControl(m.control);
  const target = readTarget(m.target);
  // Absent from a page older than these fields: the rest still works.
  const mode = m.mode ?? null;
  const blockEnd = m.blockEnd ?? null;
  if (!control || target === undefined) return undefined;
  if ((mode !== null && !oneOf(MODES, mode)) || (blockEnd !== null && !isNumber(blockEnd))) return undefined;
  return { at: m.at, state: m.state, control, target, elapsed: m.elapsed, mode, blockEnd };
}

export function parsePresence(text: unknown): Presence | undefined {
  const m = readJson(text);
  return m && typeof m.peer === 'boolean' ? { peer: m.peer } : undefined;
}

/**
 * How long ago a command was tapped, on the laptop's clock alone: the time
 * since it sent the echoed state, less what the phone says it waited. What is
 * left is the round trip, so the two clocks never need to agree.
 */
export function commandAge(now: number, command: Command): number {
  return now - command.at - command.waited;
}
