// Virtual shifting on the real screens: setting it up, and shifting by key and
// button. The keys share a handler with bias and fields that take arrows.
import { setupDom } from './dom-setup';
const dom = setupDom();
dom.window.localStorage.setItem('cycle-indoors.settings.v1', JSON.stringify({ ftp: 220, useMockDevices: true }));

const { check, report, suite, until } = await import('./harness');
const { bootApp } = await import('../src/ui/app');
const { session } = await import('../src/session/session');
const { settings } = await import('../src/core/settings');
const { courseStore } = await import('../src/activity/course-store');

const doc = dom.window.document;
settings.reset();
settings.patch({ useMockDevices: true });
courseStore.unload();
bootApp();
await until(() => session.canControlTrainer, Boolean);

const teeth = (key: string) => doc.querySelector<HTMLInputElement>(`input[data-teeth="${key}"]`)!;
const status = () => doc.querySelector('[data-role="gear-status"]')!.textContent ?? '';
const enter = (input: HTMLInputElement, text: string) => {
  input.value = text;
  input.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
};
const target = () => Array.from(doc.querySelectorAll<HTMLElement>('#metrics .tile'))
  .find((t) => t.querySelector('.tile-label')?.textContent === 'Target')!.querySelector('.tile-value')!.textContent;
const button = (which: string) => doc.querySelector<HTMLButtonElement>(`#controls button[data-gear="${which}"]`)!;
const gearsShown = () => button('harder').parentElement!.style.display !== 'none';
const press = (key: string, on: EventTarget = dom.window, init: KeyboardEventInit = {}) =>
  on.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init }));
const gear = () => session.snapshot.gear?.number;

session.setMode('free');

suite('setting it up', () => {
  check('off: no gears, and — on the Target tile', !gearsShown() && target() === '—W', String(target()));
  settings.patch({ virtualShifting: true });
  check('on with nothing entered asks for both', /chainring and sprocket/.test(status()) && !gearsShown(), status());
  enter(teeth('chainringTeeth'), '34');
  enter(teeth('sprocketTeeth'), '34');
  check('34 and 34 show the ratio and start gear', /= 1\.00, starts in gear 4 of 24/.test(status()), status());
  enter(teeth('sprocketTeeth'), '5');
  check('a 5-tooth sprocket is refused', settings.current.sprocketTeeth === 34 && teeth('sprocketTeeth').value === '34');
  check('the gear is on the controls and the Target tile', gearsShown() && target() === '4gear', String(target()));
});

suite('shifting', () => {
  button('harder').click();
  check('+ is harder', gear() === 5);
  button('easier').click();
  check('− is easier', gear() === 4);
  press('ArrowRight'); press('PageUp');
  check('→ and Page Up are harder', gear() === 6, String(gear()));
  press('ArrowLeft'); press('PageDown');
  check('← and Page Down are easier', gear() === 4, String(gear()));
  press('ArrowRight', dom.window, { repeat: true });
  check('a held key does not repeat', gear() === 4);
  press('ArrowRight', doc.querySelector('#controls input[data-role="free-watts"]')!);
  check('a key typed in a field does not shift', gear() === 4);
  const slider = doc.querySelector<HTMLInputElement>('#controls input[type="range"]')!;
  slider.focus();
  slider.dispatchEvent(new dom.window.Event('pointerup', { bubbles: true }));
  press('ArrowRight', doc.activeElement ?? dom.window);
  check('after the slider is let go the arrows shift', gear() === 5, String(gear()));
  session.setMode('erg');
  check('an ERG block hides the gears', !gearsShown());
});

settings.reset();
report();
