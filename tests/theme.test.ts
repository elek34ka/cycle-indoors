import { setupDom } from './dom-setup';
const dom = setupDom();

const { check, report, suite } = await import('./harness');
const { settings, restoreSettings } = await import('../src/core/settings');
const { resolveTheme, startTheme, currentTheme, themeEvents, LIGHT_QUERY } = await import('../src/core/theme');
const { readFileSync } = await import('node:fs');

/** A stand-in for `window.matchMedia` whose answer a test can flip. */
function fakeMedia(prefersLight: boolean) {
  const handlers = new Set<() => void>();
  const list = {
    matches: prefersLight,
    addEventListener: (_: string, h: () => void) => { handlers.add(h); },
    removeEventListener: (_: string, h: () => void) => { handlers.delete(h); },
  };
  return {
    match: (query: string) => {
      if (query !== LIGHT_QUERY) throw new Error(`unexpected query ${query}`);
      return list as unknown as MediaQueryList;
    },
    flip(light: boolean) { list.matches = light; for (const h of handlers) h(); },
  };
}

const root = dom.window.document.documentElement;

suite('theme: resolving the choice', () => {
  check('Light is light', resolveTheme('light', false) === 'light');
  check('Dark is dark, whatever the OS', resolveTheme('dark', true) === 'dark');
  check('System follows an OS set to light', resolveTheme('system', true) === 'light');
  check('System follows an OS set to dark', resolveTheme('system', false) === 'dark');
  check('System with no preference is dark', resolveTheme('system', undefined) === 'dark');
});

suite('theme: applying and following', () => {
  check('the default choice is Dark', settings.current.theme === 'dark');

  const media = fakeMedia(true);
  const seen: string[] = [];
  const off = themeEvents.on('change', (t) => seen.push(t));
  const stop = startTheme(dom.window.document, settings, media.match);
  check('a rider who never chose stays dark on an OS set to light', root.dataset.theme === 'dark' && currentTheme() === 'dark');

  settings.patch({ theme: 'light' });
  check('choosing Light applies at once', root.dataset.theme === 'light');

  settings.patch({ theme: 'system' });
  check('System on an OS set to light is light', root.dataset.theme === 'light');
  media.flip(false);
  check('the OS switching to dark switches the app', root.dataset.theme === 'dark');
  media.flip(true);
  check('and back to light', root.dataset.theme === 'light');

  settings.reset();
  check('Reset to defaults gives Dark', settings.current.theme === 'dark' && root.dataset.theme === 'dark');
  check('a change is announced once per switch', seen.join() === 'dark,light,dark,light,dark', seen.join());

  stop();
  off();
  settings.patch({ theme: 'light' });
  check('a stopped theme follows nothing', root.dataset.theme === 'dark');
  settings.reset();

  const noMedia = startTheme(dom.window.document, settings);
  settings.patch({ theme: 'system' });
  check('System with no matchMedia is dark', root.dataset.theme === 'dark');
  noMedia();
  settings.reset();
});

suite('theme: a stored choice', () => {
  check('an unknown stored theme loads as Dark', restoreSettings({ theme: 'sepia' as never }).theme === 'dark');
  check('a stored Light is kept', restoreSettings({ theme: 'light' }).theme === 'light');
  const html = readFileSync('index.html', 'utf8');
  const source = readFileSync('src/core/settings.ts', 'utf8');
  const key = /const KEY = '([^']+)'/.exec(source)?.[1];
  check('settings.ts names its storage key', key !== undefined);
  check('index.html reads the same storage key before the first paint', key !== undefined && html.includes(`localStorage.getItem('${key}')`));
  check('index.html asks the same OS query', html.includes(`matchMedia('${LIGHT_QUERY}')`));
});

// ---------------------------------------------------------------------------
// Contrast of the ride tiles' averages, read from the stylesheet itself.

const css = readFileSync('src/styles.css', 'utf8');
const tokenSet = (selector: string) => {
  const start = css.indexOf(`${selector} {`);
  const block = css.slice(start, css.indexOf('\n}', start));
  return Object.fromEntries([...block.matchAll(/(--[\w-]+):\s*([^;]+);/g)].map((m) => [m[1], m[2].trim()]));
};
const DARK = tokenSet(':root, .scene-dialog');
const LIGHT = { ...DARK, ...tokenSet(':root[data-theme="light"]') };

/** The token a rule's property reads, e.g. `.tile` background → `--bg-raised`. */
function ruleToken(selector: string, property: string): string | undefined {
  const at = css.indexOf(`\n${selector} {`);
  const block = css.slice(at, css.indexOf('}', at));
  return new RegExp(`[{;\\s]${property}:\\s*var\\((--[\\w-]+)\\)`).exec(block)?.[1];
}

function luminance(hex: string): number {
  const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
}
function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

suite('theme: tile averages are readable from the saddle', () => {
  const background = ruleToken('.tile', 'background');
  const numbers = ruleToken('.tile .tile-sub b', 'color');
  const labels = ruleToken('.tile .tile-sub.has-parts', 'color');
  check('the tile rules name their colour tokens', Boolean(background && numbers && labels), `${background} ${numbers} ${labels}`);
  for (const [name, set] of [['dark', DARK], ['light', LIGHT]] as const) {
    const bg = set[background!];
    const n = contrast(set[numbers!], bg);
    const l = contrast(set[labels!], bg);
    check(`${name}: numbers at least 7:1`, n >= 7, n.toFixed(2));
    check(`${name}: labels at least 4.5:1`, l >= 4.5, l.toFixed(2));
  }
});

// ---------------------------------------------------------------------------
// Canvases: a switch repaints each graph once, and the saved image stays dark.

/** Every colour each canvas is painted with, and how many times it was cleared. */
const painted = new Map<HTMLCanvasElement, { clears: number; colours: Set<string> }>();
const baseContext = dom.window.HTMLCanvasElement.prototype.getContext;
dom.window.HTMLCanvasElement.prototype.getContext = function getContext(this: HTMLCanvasElement, ...args: unknown[]) {
  const ctx = (baseContext as (...a: unknown[]) => Record<string, unknown>).apply(this, args);
  const log = { clears: 0, colours: new Set<string>() };
  painted.set(this, log);
  ctx.clearRect = () => { log.clears++; };
  for (const prop of ['fillStyle', 'strokeStyle']) {
    let value = '';
    Object.defineProperty(ctx, prop, { get: () => value, set: (v: string) => { value = v; log.colours.add(v); } });
  }
  return ctx;
} as never;

const { ProfileGraph } = await import('../src/ui/profile-graph');
const { ElevationGraph } = await import('../src/ui/elevation-graph');
const { DARK_GRAPH, LIGHT_GRAPH } = await import('../src/ui/graph-palette');
const { paintGraphImage } = await import('../src/ui/summary-image');
const { session } = await import('../src/session/session');
const { Course } = await import('../src/activity/course');
const { parseGpx } = await import('../src/activity/gpx');
const { riderZones } = await import('../src/core/zones');
const settingsView = await import('../src/ui/settings-view');

function canvasIn(): HTMLCanvasElement {
  const host = dom.window.document.createElement('div');
  const canvas = dom.window.document.createElement('canvas');
  host.append(canvas);
  dom.window.document.body.append(host);
  return canvas;
}

const course = new Course(parseGpx(readFileSync('samples/sample-hilly-loop.gpx', 'utf8'), 'Theme loop'));
const stopTheme = startTheme(dom.window.document, settings);

suite('theme: graphs repaint once on a switch', () => {
  const profileCanvas = canvasIn();
  const elevationCanvas = canvasIn();
  const profile = new ProfileGraph(profileCanvas);
  const elevation = new ElevationGraph(elevationCanvas);
  elevation.setCourse(course);
  const snapshot = session.snapshot;
  profile.render(snapshot);
  elevation.render(snapshot);
  const p = painted.get(profileCanvas)!;
  const e = painted.get(elevationCanvas)!;
  const before = [p.clears, e.clears];
  profile.render(snapshot);
  elevation.render(snapshot);
  check('an unchanged theme repaints nothing', p.clears === before[0] && e.clears === before[1]);
  check('dark draws the dark palette', p.colours.has(DARK_GRAPH.grid) && !p.colours.has(LIGHT_GRAPH.grid));

  settings.patch({ theme: 'light' });
  check('a switch repaints the workout graph once', p.clears === before[0] + 1, `${p.clears - before[0]}`);
  check('and the elevation profile once', e.clears === before[1] + 1, `${e.clears - before[1]}`);
  profile.render(snapshot);
  elevation.render(snapshot);
  check('the next frames repaint nothing more', p.clears === before[0] + 1 && e.clears === before[1] + 1);
  check('light draws the light palette', p.colours.has(LIGHT_GRAPH.grid) && e.colours.has(LIGHT_GRAPH.axisLabel));

  profile.dispose();
  elevation.dispose();
  settings.reset();
  check('a disposed graph no longer repaints on a switch', p.clears === before[0] + 1 && e.clears === before[1] + 1);
});

suite('theme: saved images stay dark', () => {
  settings.patch({ theme: 'light' });
  const canvas = paintGraphImage({
    header: { title: 'Theme ride', subtitle: 'today' },
    graph: {
      workout: undefined, samples: [], elapsed: 60, ftp: 200, hrMax: 185,
      powerZones: riderZones(settings.current).power, smoothWindow: 3,
    },
    profile: { course, ridden: 1000, header: 'Theme loop' },
  });
  const colours = canvas ? painted.get(canvas)?.colours : undefined;
  check('the graph image is painted', colours !== undefined);
  check('in the dark palette while the page is light', colours !== undefined
    && colours.has(DARK_GRAPH.grid) && colours.has(DARK_GRAPH.axisLabel)
    && ![...colours].some((c) => Object.values(LIGHT_GRAPH).includes(c) && !Object.values(DARK_GRAPH).includes(c)));
  settings.reset();
});
suite('theme: the Settings control', () => {
  const { buildSettingsView } = settingsView;
  buildSettingsView();
  const doc = dom.window.document;
  const button = (theme: string) => doc.querySelector<HTMLButtonElement>(`#settings-form .theme-field button[data-theme="${theme}"]`)!;
  const pressed = () => ['system', 'light', 'dark'].filter((t) => button(t)?.getAttribute('aria-pressed') === 'true').join();
  check('offers System, Light and Dark', Boolean(button('system') && button('light') && button('dark')));
  check('Dark is shown selected by default', pressed() === 'dark', pressed());
  button('light').click();
  check('pressing Light turns the page light', root.dataset.theme === 'light' && settings.current.theme === 'light');
  check('and shows Light selected', pressed() === 'light', pressed());
  const reset = [...doc.querySelectorAll<HTMLButtonElement>('#settings-form button')].find((b) => b.textContent === 'Reset to defaults')!;
  reset.click();
  check('Reset to defaults puts Dark back', root.dataset.theme === 'dark' && pressed() === 'dark', pressed());
});
stopTheme();

report();
