// The phone's page, and the laptop's Phone button and dialog.
import { mock } from 'node:test';
import { setupDom } from './dom-setup';
const dom = setupDom();
dom.window.localStorage.setItem('cycle-indoors.settings.v1', '{}');

const { PhoneRemote, FINISH_HOLD_MS } = await import('../src/remote/phone');
const { RemoteHost } = await import('../src/remote/host');
const { newCode, parseCommand } = await import('../src/remote/protocol');
const { check, report, suite, until } = await import('./harness');
import type { Link, LinkOptions } from '../src/remote/link';

const doc = dom.window.document;
class FakeLink {
  status = 'stopped';
  sent: string[] = [];
  starts = 0;
  constructor(readonly options: LinkOptions) {}
  start(): void { this.starts++; this.set('connecting'); }
  stop(): void { this.set('stopped'); }
  send(text: string): boolean { if (this.status !== 'open') return false; this.sent.push(text); return true; }
  set(status: string): void { this.status = status; this.options.onStatus(status as 'open'); }
}
const made: FakeLink[] = [];
const makeLink = (o: LinkOptions) => { const link = new FakeLink(o); made.push(link); return link as unknown as Link; };

mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: 5_000_000 });
const root = doc.createElement('main');
doc.body.append(root);
new PhoneRemote(root, { url: 'https://remote.example', code: newCode(), makeLink });
const link = made[0];
const button = (name: string) => root.querySelector<HTMLButtonElement>(`[data-button="${name}"]`)!;
const names = ['minus', 'plus', 'erg', 'free', 'ride', 'lap', 'finish'];
const text = () => root.textContent ?? '';
const last = () => parseCommand(link.sent.at(-1));
const state = (over: object = {}) => link.options.onMessage(JSON.stringify({
  at: 42, state: 'running', control: { kind: 'gear', number: 12, count: 24 }, target: { grade: 4 }, elapsed: 60, mode: 'erg', blockEnd: 102, ...over,
}));
const pointer = (type: string) => button('finish').dispatchEvent(new dom.window.Event(type, { bubbles: true }));

suite('the phone, before it hears from the laptop', () => {
  check('every button is off', names.every((n) => button(n).disabled));
  link.set('open');
  link.options.onMessage('{"peer":false}');
  check('and it says what it waits for', /Waiting for the laptop/.test(text()) && names.every((n) => button(n).disabled));
});

suite('the big pair', () => {
  link.options.onMessage('{"peer":true}');
  state();
  check('shows the gear and the road', /Gear12\/24/.test(text()) && /4\.0%/.test(text()), text());
  mock.timers.tick(700);
  button('plus').click();
  check('+ shifts, with its wait', last()?.cmd === 'gear+' && last()?.at === 42 && last()?.waited === 700, link.sent.at(-1));
  check('the screen waits for the laptop\'s word', /12\/24/.test(text()));
  state({ control: { kind: 'bias', percent: 98 }, target: { watts: 200 } });
  button('minus').click();
  check('in ERG it is bias', last()?.cmd === 'bias-' && /98%/.test(text()));
  state({ control: { kind: 'none', why: 'override' } });
  check('or off, saying why', button('plus').disabled && button('minus').disabled && /set on the laptop/.test(text()));
  state({ control: { kind: 'gear', number: 24, count: 24 } });
  check('+ is off in the last gear', button('plus').disabled && !button('minus').disabled);
});

suite('the ride buttons', () => {
  state();
  button('ride').click();
  check('Pause', last()?.cmd === 'pause');
  state({ state: 'paused' });
  button('ride').click();
  check('Resume', last()?.cmd === 'start' && button('ride').textContent === 'Resume' && button('lap').disabled);
  state();
  button('lap').click();
  check('Lap', last()?.cmd === 'lap');
  mock.timers.tick(5000);
  check('the timer runs on by itself', /1:05/.test(text()), text());
});

suite('ERG and Free', () => {
  const on = () => ['erg', 'free'].filter((n) => button(n).getAttribute('aria-pressed') === 'true').join();
  state();
  button('free').click();
  check('Free is sent', last()?.cmd === 'free');
  check('ERG stays lit until the laptop says otherwise', on() === 'erg');
  state({ mode: 'free' });
  check('then Free is', on() === 'free');
  button('erg').click();
  check('ERG is sent', last()?.cmd === 'erg');
  state({ mode: null });
  check('nothing to switch: both off, neither lit', button('erg').disabled && button('free').disabled && on() === '');
  state({ mode: undefined, blockEnd: undefined });
  check('an older laptop page: the rest works', button('erg').disabled && !/Block/.test(text()) && !button('plus').disabled && !button('lap').disabled);
});

suite('the block countdown', () => {
  state();
  check('shows what is left', /Block ends in 0:42/.test(text()), text());
  mock.timers.tick(10_000);
  check('falls without a message', /Block ends in 0:32/.test(text()), text());
  mock.timers.tick(60_000);
  check('stops at zero', /Block ends in 0:00/.test(text()), text());
  state({ state: 'paused' });
  mock.timers.tick(5000);
  check('stands still while paused', /Block ends in 0:42/.test(text()), text());
  state({ blockEnd: null });
  check('is gone without a block', !/Block/.test(text()));
});

suite('Finish', () => {
  const count = link.sent.length;
  pointer('pointerdown'); mock.timers.tick(500); pointer('pointerup'); mock.timers.tick(5000);
  check('a brush does nothing', link.sent.length === count);
  pointer('pointerdown'); mock.timers.tick(1000); pointer('pointerleave'); mock.timers.tick(5000);
  check('nor does sliding off it', link.sent.length === count);
  pointer('pointerdown'); mock.timers.tick(FINISH_HOLD_MS - 1);
  check('not before 1.5 s', link.sent.length === count);
  mock.timers.tick(1);
  check('held, it finishes, once', link.sent.length === count + 1 && last()?.cmd === 'finish');
  pointer('pointerup');
  state({ state: 'finished', mode: null, blockEnd: null });
  check('then every ride button is off', names.every((n) => button(n).disabled) && /finished/.test(text()));
});

suite('a lost connection', () => {
  state();
  const count = link.sent.length;
  link.set('offline');
  for (let i = 0; i < 5; i++) button('plus').click();
  check('turns the buttons off', names.every((n) => button(n).disabled) && /No connection/.test(text()));
  link.set('open');
  link.options.onMessage('{"peer":true}');
  state();
  check('and the taps are not sent later', link.sent.length === count);
  link.set('replaced');
  const retake = Array.from(root.querySelectorAll('button')).find((b) => b.textContent === 'Use this phone')!;
  check('a replaced phone offers to take over again', !retake.hidden && link.starts === 1);
  retake.click();
  check('and does so when asked', link.starts === 2);
});
mock.timers.reset();
root.remove();

// ---- the laptop's button and dialog
const { bootApp } = await import('../src/ui/app');
const { session } = await import('../src/session/session');
const saved = new Map<string, string>();
const storage = {
  getItem: (k: string) => saved.get(k) ?? null, setItem: (k: string, v: string) => { saved.set(k, v); }, removeItem: (k: string) => { saved.delete(k); },
};
const count = made.length;
bootApp({ remote: new RemoteHost({ session, url: 'https://remote.example', page: 'http://localhost:5173/', storage, makeLink }) });
const phoneButton = doc.querySelector<HTMLButtonElement>('#controls [data-role="phone"]')!;
const silent = made.length === count;
phoneButton.click();
const drawn = await until(() => doc.querySelector('.phone-qr svg'), Boolean);
suite('on the laptop', () => {
  check('no connection before Phone is pressed', silent && made.length === count + 1);
  check('the dialog draws the code', drawn !== null);
  const field = doc.querySelector<HTMLInputElement>('.phone-link')!;
  const first = field.value;
  check('and gives the link', /remote\.html#[\w-]{22}$/.test(first), first);
  const host = made.at(-1)!;
  host.set('open');
  host.options.onMessage('{"peer":true}');
  check('it says when a phone joins', /Phone connected/.test(doc.querySelector('[data-role="phone-status"]')!.textContent!) && phoneButton.textContent === 'Phone ✓');
  closeButtonKey(' ');
  check('Space behind the dialog does not start the ride', session.snapshot.state === 'idle');
  doc.querySelector<HTMLButtonElement>('[data-role="phone-disconnect"]')!.click();
  check('Disconnect closes it', doc.querySelector('.phone-qr') === null && phoneButton.textContent === 'Phone');
  phoneButton.click();
  check('and the next link is new', doc.querySelector<HTMLInputElement>('.phone-link')!.value !== first);
  closeButtonKey('Escape');
  check('Esc closes the dialog', doc.querySelector('.phone-link') === null);
});
function closeButtonKey(key: string): void {
  (doc.activeElement ?? doc.body).dispatchEvent(new dom.window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
}
report();
