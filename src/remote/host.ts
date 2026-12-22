import { Emitter } from '../core/pubsub';
import type { Session, SessionSnapshot } from '../session/session';
import { Link, type LinkFactory, type LinkStatus } from './link';
import {
  CLOSE_DISCONNECTED, MAX_COMMAND_AGE_MS, commandAge, isCode, newCode, parseCommand, parsePresence,
  type CommandName, type PairControl, type RemoteState,
} from './protocol';

type RemoteSession = Pick<Session, 'snapshot' | 'shift' | 'nudgeBias' | 'setMode' | 'start' | 'pause' | 'markLap' | 'finish' | 'on'>;

/** What the − / + pair changes now. */
export function pairControl(s: SessionSnapshot): PairControl {
  if (s.effectiveMode === 'erg') {
    return s.blockOverride === undefined
      ? { kind: 'bias', percent: Math.round(s.ergBias * 100) }
      : { kind: 'none', why: 'override' };
  }
  if (s.gear) return { kind: 'gear', number: s.gear.number, count: s.gear.count };
  return { kind: 'none', why: s.controlMode === 'power' ? 'watts' : 'no-gears' };
}

/** The mode the phone may switch, as the laptop's toggle shows it: the rider's
 *  choice, not what a FreeRide block makes of it. */
function switchableMode(s: SessionSnapshot): RemoteState['mode'] {
  return s.workout && !s.workoutComplete && s.state !== 'finished' ? s.mode : null;
}

/**
 * The only place a phone's command becomes a call, the same one the ride
 * screen's own control makes. A command that does not fit the ride as it is
 * now does nothing: the block may have changed since the tap.
 */
export function applyCommand(session: RemoteSession, cmd: CommandName): void {
  const s = session.snapshot;
  const control = pairControl(s);
  const mode = switchableMode(s);
  switch (cmd) {
    case 'gear+': if (control.kind === 'gear') session.shift(1); break;
    case 'gear-': if (control.kind === 'gear') session.shift(-1); break;
    case 'bias+': if (control.kind === 'bias') session.nudgeBias(0.01); break;
    case 'bias-': if (control.kind === 'bias') session.nudgeBias(-0.01); break;
    case 'erg': if (mode === 'free') session.setMode('erg'); break;
    case 'free': if (mode === 'erg') session.setMode('free'); break;
    // Not over a finished ride: the laptop asks before discarding that.
    case 'start': if (s.state === 'idle' || s.state === 'paused') session.start(); break;
    case 'pause': if (s.state === 'running') session.pause(); break;
    case 'lap': if (s.state === 'running') session.markLap(); break;
    case 'finish': if (s.state === 'running' || s.state === 'paused') session.finish(); break;
  }
}

/** What the phone shows. No power, heart rate or position: they are not
 *  needed for the buttons, so they do not leave the laptop. */
export function remoteState(s: SessionSnapshot, at: number): RemoteState {
  const riding = s.state === 'running' || s.state === 'paused';
  return {
    at,
    state: s.state,
    control: pairControl(s),
    target: s.controlMode === 'grade'
      ? { grade: Math.round(s.effectiveGrade * 10) / 10 }
      : s.targetPower > 0 ? { watts: Math.round(s.targetPower) } : null,
    elapsed: Math.round(s.elapsed * 10) / 10,
    mode: switchableMode(s),
    blockEnd: riding && s.segment ? Math.round((s.segment.start + s.segment.duration) * 10) / 10 : null,
  };
}

const CODE_KEY = 'cycle-indoors.remote-code';
/** The shown state goes out at most this often, besides the answer to a tap. */
const SEND_EVERY_MS = 500;
/** The phone runs the timer itself; a jump past this is worth a message. */
const TIMER_SLACK_S = 1.5;

export interface RemoteHostOptions {
  session: RemoteSession;
  /** the Worker's address */
  url: string;
  /** the page's own address, which `remote.html` sits beside */
  page: string;
  /** per tab, so the link outlives a reload and not the tab */
  storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
  makeLink?: LinkFactory;
  now?: () => number;
}

/** The laptop's end of the phone remote. Idle until `start`. */
export class RemoteHost extends Emitter<{ change: undefined }> {
  status: LinkStatus = 'stopped';
  /** a phone is in the room */
  phone = false;
  private code: string | undefined;
  private connection: Link | undefined;
  private last: { state: RemoteState; signature: string } | undefined;
  private sendTimer: ReturnType<typeof setTimeout> | undefined;
  private readonly now: () => number;

  constructor(private readonly options: RemoteHostOptions) {
    super();
    this.now = options.now ?? (() => Date.now());
    options.session.on('tick', (s) => this.update(s));
    // Asked for in this tab before a reload: carry on with the same link.
    const saved = this.read();
    if (saved) this.connect(saved);
  }

  /** What the QR code holds. The code is in the fragment, which browsers do
   *  not send to the web host. */
  get address(): string | undefined {
    return this.code ? `${new URL('remote.html', this.options.page).href}#${this.code}` : undefined;
  }

  /** Open the room, or take it back from another tab. */
  start(): void {
    if (this.connection) this.connection.start();
    else this.connect(newCode());
  }

  /** Send the phone away and make the link useless. */
  disconnect(): void {
    this.connection?.stop(CLOSE_DISCONNECTED);
    this.connection = undefined;
    this.code = undefined;
    this.phone = false;
    this.forgetSent();
    try { this.options.storage.removeItem(CODE_KEY); } catch { /* storage refused */ }
    this.emit('change', undefined);
  }

  private connect(code: string): void {
    this.code = code;
    try { this.options.storage.setItem(CODE_KEY, code); } catch { /* lasts until a reload */ }
    const make = this.options.makeLink ?? ((o) => new Link(o));
    this.connection = make({
      url: this.options.url,
      role: 'host',
      code,
      onMessage: (text) => this.receive(text),
      onStatus: (status) => {
        this.status = status;
        if (status !== 'open') { this.phone = false; this.forgetSent(); }
        this.emit('change', undefined);
      },
    });
    this.connection.start();
  }

  private read(): string | undefined {
    try {
      const code = this.options.storage.getItem(CODE_KEY);
      return code && isCode(code) ? code : undefined;
    } catch { return undefined; }
  }

  private receive(text: string): void {
    const presence = parsePresence(text);
    if (presence) {
      this.phone = presence.peer;
      // Perhaps a different phone, which has seen nothing yet.
      this.forgetSent();
      this.update(this.options.session.snapshot);
      this.emit('change', undefined);
      return;
    }
    const command = parseCommand(text);
    if (!command) return;
    if (commandAge(this.now(), command) <= MAX_COMMAND_AGE_MS) applyCommand(this.options.session, command.cmd);
    // Answer every tap at once, not at the next slot: a background tab's timers
    // can be a second or more late. A dropped one is answered too, so if it was
    // this clock being set, not a slow network, the phone is put right.
    this.forgetSent();
    this.update(this.options.session.snapshot);
  }

  /** Runs on every tick, 60 times a second, so it returns early. */
  private update(s: SessionSnapshot): void {
    if (!this.phone || this.sendTimer !== undefined) return;
    const now = this.now();
    const state = remoteState(s, now);
    const signature = JSON.stringify([state.state, state.control, state.target, state.mode, state.blockEnd]);
    if (this.last) {
      const { state: sent } = this.last;
      const expected = sent.elapsed + (sent.state === 'running' ? (now - sent.at) / 1000 : 0);
      if (signature === this.last.signature && Math.abs(state.elapsed - expected) < TIMER_SLACK_S) return;
      const wait = SEND_EVERY_MS - (now - sent.at);
      if (wait > 0) {
        this.sendTimer = setTimeout(() => {
          this.sendTimer = undefined;
          this.update(this.options.session.snapshot);
        }, wait);
        return;
      }
    }
    if (this.connection?.send(JSON.stringify(state))) this.last = { state, signature };
  }

  private forgetSent(): void {
    this.last = undefined;
    clearTimeout(this.sendTimer);
    this.sendTimer = undefined;
  }
}
