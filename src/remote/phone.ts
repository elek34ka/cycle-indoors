import { hhmmss } from '../core/format';
import { el, setText } from '../ui/dom';
import { Link, type LinkFactory, type LinkStatus } from './link';
import { isCode, parsePresence, parseState, type CommandName, type NothingReason, type RemoteState } from './protocol';

/** How long Finish is held. The stylesheet's `.holding` fill takes as long. */
export const FINISH_HOLD_MS = 1500;

const NOTHING_TEXT: Record<NothingReason, string> = {
  watts: 'Holding fixed watts',
  override: 'This block\'s watts are set on the laptop',
  'no-gears': 'Virtual shifting is not on',
};

const LINK_TEXT: Record<Exclude<LinkStatus, 'open'>, string> = {
  stopped: 'Not connected',
  connecting: 'Connecting…',
  offline: 'No connection. Trying again…',
  replaced: 'Another phone took over',
  disconnected: 'Disconnected on the laptop. Scan a new code to connect again.',
};

export interface PhoneOptions {
  url: string;
  /** from the link's fragment */
  code: string;
  makeLink?: LinkFactory;
  now?: () => number;
}

/** The phone's page. It shows only what the laptop last said, never what a
 *  tap should have done, so it cannot disagree with the ride. */
export class PhoneRemote {
  private readonly now: () => number;
  private readonly connection: Link | undefined;
  private laptop = false;
  private state: RemoteState | undefined;
  private receivedAt = 0;
  private hold: ReturnType<typeof setTimeout> | undefined;

  private readonly banner = el('div', { class: 'banner', attrs: { role: 'status' } });
  private readonly retake = el('button', { class: 'plain', text: 'Use this phone', on: { click: () => this.connection?.start() } });
  private readonly timer = el('div', { class: 'timer' });
  private readonly target = el('div', { class: 'target' });
  private readonly block = el('div', { class: 'block' });
  private readonly pairName = el('div', { class: 'pair-name' });
  private readonly pairValue = el('div', { class: 'pair-value' });
  private readonly minus = el('button', { class: 'big', text: '−', dataset: { button: 'minus' } });
  private readonly plus = el('button', { class: 'big', text: '+', dataset: { button: 'plus' } });
  private readonly modes = (['erg', 'free'] as const).map((mode) => ({
    mode,
    button: el('button', { class: 'plain', text: mode === 'erg' ? 'ERG' : 'Free', dataset: { button: mode } }),
  }));
  private readonly ride = el('button', { class: 'plain', dataset: { button: 'ride' } });
  private readonly lap = el('button', { class: 'plain', text: 'Lap', dataset: { button: 'lap' } });
  private readonly finish = el('button', { class: 'plain finish', dataset: { button: 'finish' } }, [el('span', { text: 'Hold to finish' })]);

  constructor(host: HTMLElement, options: PhoneOptions) {
    this.now = options.now ?? (() => Date.now());
    host.append(
      el('header', {}, [this.banner, this.retake, el('div', { class: 'readouts' }, [this.timer, this.target]), this.block]),
      el('section', { class: 'pair' }, [el('div', { class: 'pair-read' }, [this.pairName, this.pairValue]), this.minus, this.plus]),
      el('section', { class: 'ride' }, [...this.modes.map((m) => m.button), this.ride, this.lap]),
      el('footer', {}, [this.finish]),
    );
    this.minus.addEventListener('click', () => this.step('-'));
    this.plus.addEventListener('click', () => this.step('+'));
    for (const { mode, button } of this.modes) button.addEventListener('click', () => this.send(mode, button));
    this.ride.addEventListener('click', () => {
      this.send(this.state?.state === 'running' ? 'pause' : 'start', this.ride);
    });
    this.lap.addEventListener('click', () => this.send('lap', this.lap));
    this.bindFinish();

    if (isCode(options.code) && options.url) {
      this.connection = (options.makeLink ?? ((o) => new Link(o)))({
        url: options.url,
        role: 'phone',
        code: options.code,
        onMessage: (text) => this.receive(text),
        onStatus: (status) => {
          if (status !== 'open') { this.laptop = false; this.state = undefined; }
          this.render();
        },
      });
      this.connection.start();
    }
    setInterval(() => this.renderTimer(), 250);
    this.render();
  }

  private receive(text: string): void {
    const presence = parsePresence(text);
    if (presence) {
      this.laptop = presence.peer;
      if (!presence.peer) this.state = undefined;
    } else {
      const state = parseState(text);
      if (!state) return;
      this.state = state;
      this.receivedAt = this.now();
    }
    this.render();
  }

  private step(sign: '+' | '-'): void {
    const kind = this.state?.control.kind;
    if (kind === 'gear' || kind === 'bias') this.send(`${kind}${sign}`, sign === '+' ? this.plus : this.minus);
  }

  private send(cmd: CommandName, button: HTMLElement): void {
    if (!this.state) return;
    const sent = this.connection?.send(JSON.stringify({ cmd, at: this.state.at, waited: Math.max(0, this.now() - this.receivedAt) }));
    if (!sent) return;
    // iPhones cannot vibrate from a page, so the button flashes as well
    navigator.vibrate?.(15);
    button.classList.add('sent');
    setTimeout(() => button.classList.remove('sent'), 180);
  }

  private bindFinish(): void {
    const cancel = () => {
      clearTimeout(this.hold);
      this.hold = undefined;
      this.finish.classList.remove('holding');
    };
    this.finish.addEventListener('pointerdown', (e) => {
      if (this.finish.disabled || this.hold !== undefined) return;
      // A touch is captured by the button it began on; let go, so that sliding
      // off it is noticed.
      this.finish.releasePointerCapture?.(e.pointerId);
      this.finish.classList.add('holding');
      this.hold = setTimeout(() => {
        cancel();
        if (!this.finish.disabled) this.send('finish', this.finish);
      }, FINISH_HOLD_MS);
    });
    for (const type of ['pointerup', 'pointerleave', 'pointercancel'] as const) this.finish.addEventListener(type, cancel);
    // a long press must not open a menu over the button
    this.finish.addEventListener('contextmenu', (e) => e.preventDefault());
  }

  private render(): void {
    const s = this.state;
    const status = this.connection?.status;
    const live = s !== undefined;
    setText(this.banner, !this.connection ? 'Open this page by scanning the code on the laptop: press Phone on the ride screen.'
      : status !== 'open' ? LINK_TEXT[status ?? 'stopped']
      : !this.laptop ? 'Waiting for the laptop…'
      : s?.state === 'finished' ? 'Ride finished. Start the next one on the laptop.'
      : s?.state === 'paused' ? 'Paused'
      : 'Connected');
    this.banner.classList.toggle('good', live && s.state !== 'finished');
    this.retake.hidden = status !== 'replaced';

    const riding = s?.state === 'running' || s?.state === 'paused';
    const control = s?.control;
    const usable = live && s.state !== 'finished' && control?.kind !== 'none';
    this.minus.disabled = !usable || (control?.kind === 'gear' && control.number <= 1);
    this.plus.disabled = !usable || (control?.kind === 'gear' && control.number >= control.count);
    setText(this.pairName, control?.kind === 'gear' ? 'Gear' : control?.kind === 'bias' ? 'ERG bias' : control ? NOTHING_TEXT[control.why] : '');
    setText(this.pairValue, control?.kind === 'gear' ? `${control.number}/${control.count}`
      : control?.kind === 'bias' ? `${control.percent}%` : '—');

    setText(this.target, !s?.target ? '' : 'watts' in s.target ? `${s.target.watts} W` : `${s.target.grade.toFixed(1)}%`);
    for (const { mode, button } of this.modes) {
      button.disabled = !s?.mode;
      button.setAttribute('aria-pressed', String(s?.mode === mode));
    }
    setText(this.ride, s?.state === 'running' ? 'Pause' : s?.state === 'paused' ? 'Resume' : 'Start');
    this.ride.disabled = !live || s.state === 'finished';
    this.lap.disabled = s?.state !== 'running';
    this.finish.disabled = !riding;
    this.renderTimer();
  }

  private renderTimer(): void {
    const s = this.state;
    const since = s?.state === 'running' ? (this.now() - this.receivedAt) / 1000 : 0;
    const timer = s ? s.elapsed + since : 0;
    setText(this.timer, s ? hhmmss(timer) : '--:--');
    setText(this.block, s && s.blockEnd !== null ? `Block ends in ${hhmmss(s.blockEnd - timer)}` : '');
  }
}
