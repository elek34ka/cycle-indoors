import { IDBFactory } from 'fake-indexeddb';
import { setupDom } from './dom-setup';
const dom = setupDom();

const { check, report, suite } = await import('./harness');
const { bootApp } = await import('../src/ui/app');
const { session } = await import('../src/session/session');
const { settings } = await import('../src/core/settings');
const { buildCatalog } = await import('../src/catalog/build');
const { CatalogClient } = await import('../src/catalog/client');
const { openLibraryStore } = await import('../src/library/db');
const { PersonalLibrary } = await import('../src/library/personal');
const { NO_FILTERS } = await import('../src/library/filter');
const { LibraryView } = await import('../src/ui/library-view');
const { hideSummary } = await import('../src/ui/summary');

const doc = dom.window.document;
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const settle = () => wait(80);
const enc = (s: string) => new TextEncoder().encode(s);
const zwo = (name: string, seconds = 600) =>
  enc(`<workout_file><name>${name}</name><workout><SteadyState Duration="${seconds}" Power="0.7"/></workout></workout_file>`);

if (session.snapshot.state === 'running' || session.snapshot.state === 'paused') session.finish();
session.reset();
settings.patch({ libraryFilters: NO_FILTERS, librarySection: 'workouts' });

const build = await buildCatalog([
  { path: 'workouts/vo2/The_Famous_40_20_s.zwo', bytes: zwo("The Famous 40/20's") },
  { path: 'workouts/vo2/Short_40_20.zwo', bytes: zwo('Short 40/20') },
  // An author and a description with markup, for the plan's in-place preview.
  { path: 'plans/Base_Builder/Week_1/1_1_Easy.zwo', bytes: enc(`<workout_file><author>Coach K</author><name>Easy</name>
    <description>&lt;b&gt;Spin&lt;/b&gt; easy.
Keep it light.</description><workout><SteadyState Duration="600" Power="0.7"/></workout></workout_file>`) },
  { path: 'plans/Base_Builder/Week_1/1_2_Tempo.zwo', bytes: zwo('Tempo') },
  { path: 'plans/Base_Builder/Week_2/2_1_Long.zwo', bytes: zwo('Long') },
  { path: 'plans/Other_Plan/O_1.zwo', bytes: zwo('Other one') },
]);
const BASE = 'https://pub-test.r2.dev';
const objects = new Map<string, Uint8Array>([
  [`${BASE}/index.json`, enc(JSON.stringify(build.index))],
  ...build.files.map((f) => [`${BASE}/${f.key}`, f.bytes] as [string, Uint8Array]),
]);
let fetches = 0;
const fetchFn = async (url: string) => {
  fetches++;
  const body = objects.get(url);
  return body ? new Response(body as BlobPart) : new Response('missing', { status: 404 });
};

const factory = new IDBFactory();
bootApp({ catalog: new CatalogClient(BASE, fetchFn), store: openLibraryStore(factory) });

const K = {
  forty: 'catalog:workout:vo2/The_Famous_40_20_s',
  short: 'catalog:workout:vo2/Short_40_20',
  easy: 'catalog:workout:plans/Base_Builder/Week_1/1_1_Easy',
  tempo: 'catalog:workout:plans/Base_Builder/Week_1/1_2_Tempo',
  long: 'catalog:workout:plans/Base_Builder/Week_2/2_1_Long',
};
const lib = (sel: string) => doc.querySelector<HTMLElement>(`#library-root ${sel}`);
const row = (key: string) => lib(`.lib-list .lib-item[data-key="${key}"]`);
const rowKeys = () => Array.from(doc.querySelectorAll<HTMLElement>('#library-root .lib-list .lib-item')).map((r) => r.dataset.key ?? '');
const section = (name: string) => lib(`.lib-sections [data-section="${name}"]`)!.click();
const select = (name: string, value: string) => {
  const s = lib(`[data-filter="${name}"]`) as HTMLSelectElement;
  s.value = value;
  s.dispatchEvent(new dom.window.Event('change'));
};
const search = (text: string) => {
  const input = lib('[data-filter="search"]') as HTMLInputElement;
  input.value = text;
  input.dispatchEvent(new dom.window.Event('input'));
};
const marksInStorage = async () => (await (await openLibraryStore(factory)).doneMarks()).map((m) => m.key).sort();
const upNext = () => doc.querySelector<HTMLElement>('#up-next')!;
const upNextText = () => (upNext().hidden ? '' : upNext().textContent ?? '');

doc.querySelector<HTMLButtonElement>('#tabs [data-tab="library"]')!.click();
await settle();

// A followed plan with its first and last workouts done: Up next is the one between.
section('plans');
row('catalog:plan:Base_Builder')!.click();
lib(`.lib-plan-workouts li[data-key="${K.easy}"] .lib-done-toggle`)!.click();
await settle();
lib(`.lib-plan-workouts li[data-key="${K.long}"] .lib-done-toggle`)!.click();
await settle();
lib('.lib-detail .lib-follow')!.click();
await settle();

// Ride from Up next on the Workout panel, then finish and mark it done.
doc.querySelector<HTMLButtonElement>('#tabs [data-tab="ride"]')!.click();
upNext().querySelector<HTMLButtonElement>('.lib-ride')!.click();
await settle();
const loadedTitle = doc.querySelector('#workout-meta h3')?.textContent;
session.start();
await wait(30);
session.finish();
await settle();
const markButton = doc.querySelector<HTMLButtonElement>('#summary-overlay .summary-mark-done');
const markText = markButton?.textContent ?? '';
markButton?.click();
await settle();
const markedFromSummary = (await marksInStorage()).includes(K.tempo);
const afterSummary = upNextText();
hideSummary();
session.reset();

suite('marking after a ride', () => {
  check('Up next\'s Ride loads that workout', loadedTitle === 'Tempo', loadedTitle ?? '');
  check('the summary offers to mark it done, by name with its week', markText === 'Mark "Week 1 · Tempo" as done', markText);
  check('choosing it marks it', markedFromSummary);
  check('and Up next moves on', /complete/.test(afterSummary), afterSummary);
});

// Not chosen: a ride finished and the summary closed without marking.
doc.querySelector<HTMLButtonElement>('#tabs [data-tab="library"]')!.click();
await settle();
section('workouts');
row(K.short)!.querySelector<HTMLButtonElement>('.lib-ride')!.click();
await settle();
session.start();
await wait(30);
session.finish();
await settle();
const offeredShort = doc.querySelector('#summary-overlay .summary-mark-done')?.textContent ?? '';
doc.querySelector<HTMLButtonElement>('#summary-overlay .btn-ghost')!.click();
const shortNotMarked = !(await marksInStorage()).includes(K.short);

// A different workout loaded mid-ride replaces the one offered.
session.reset();
session.start();
const drop = new dom.window.Event('drop', { bubbles: true, cancelable: true });
Object.defineProperty(drop, 'dataTransfer', { value: { files: [new File([zwo('From disk')], 'from_disk.zwo')] } });
doc.querySelector('#workout-drop')!.dispatchEvent(drop);
await settle();
session.start();
await wait(30);
session.finish();
await settle();
const offeredAfterSwap = doc.querySelector('#summary-overlay .summary-mark-done')?.textContent ?? '';
doc.querySelector<HTMLButtonElement>('#summary-overlay .summary-mark-done')?.click();
await settle();
const mineMarks = (await marksInStorage()).filter((k) => k.startsWith('mine:'));
hideSummary();

// No workout loaded at all.
session.reset();
session.loadWorkout(undefined);
session.start();
await wait(30);
session.finish();
await settle();
const offeredFreeRide = doc.querySelector('#summary-overlay .summary-mark-done') !== null;
hideSummary();
session.reset();

suite('when the summary offers a mark', () => {
  check('a catalog workout is offered', offeredShort === 'Mark "Short 40/20" as done', offeredShort);
  check('closing the summary marks nothing', shortNotMarked);
  check('a file loaded mid-ride replaces the offer, once My library keeps it', offeredAfterSwap === 'Mark "From disk" as done',
    offeredAfterSwap);
  check('and marks the My library entry', mineMarks.length === 1);
  check('no workout loaded: nothing offered', !offeredFreeRide);
});

// A plan's workouts open in place. Easy, Tempo and Long are all done by now.
doc.querySelector<HTMLButtonElement>('#tabs [data-tab="library"]')!.click();
await settle();
section('plans');
row('catalog:plan:Base_Builder')!.click();
await settle();
const planLi = (key: string) => lib(`.lib-plan-workouts li[data-key="${key}"]`);
const planTitle = (key: string) => planLi(key)?.querySelector<HTMLButtonElement>('.lib-plan-title');
const openKeys = () => Array.from(doc.querySelectorAll<HTMLElement>('#library-root .lib-plan-preview'))
  .map((p) => p.closest('li')?.dataset.key);
const isOpen = (key: string) => planTitle(key)?.getAttribute('aria-expanded') === 'true'
  && planLi(key)?.querySelector('.lib-plan-preview') !== null;
const ftpBefore = settings.current.ftp;

const fetchesBefore = fetches;
planTitle(K.easy)!.click();
const easy = planLi(K.easy)!.querySelector('.lib-plan-preview');
const preview = {
  open: isOpen(K.easy) && planTitle(K.easy)!.tagName === 'BUTTON',
  profile: easy?.querySelector('svg') !== null && easy?.querySelectorAll('ol.lib-blocks li').length === 1,
  author: easy?.querySelector('.lib-author')?.textContent ?? '',
  desc: easy?.querySelector('.lib-desc')?.textContent ?? '',
  noMarkup: easy?.querySelector('.lib-desc b') === null,
  fetched: fetches - fetchesBefore,
};
// The rest of the line toggles too, and opening one folds the other.
planLi(K.tempo)!.querySelector<HTMLElement>('.lib-plan-row .lib-meta')!.click();
const afterSecond = openKeys();
const easyFolded = planTitle(K.easy)!.getAttribute('aria-expanded') === 'false';
// Done on the open one re-renders the pane; Done on a folded one opens nothing.
planLi(K.tempo)!.querySelector<HTMLButtonElement>('.lib-done-toggle')!.click();
await settle();
planLi(K.long)!.querySelector<HTMLButtonElement>('.lib-done-toggle')!.click();
await settle();
const afterDone = { open: openKeys(), tempoUndone: !planLi(K.tempo)!.classList.contains('done') };
settings.patch({ ftp: 300 });
const wattsAtNewFtp = planLi(K.tempo)!.querySelector('.lib-plan-preview .lib-blocks')?.textContent ?? '';
settings.patch({ ftp: ftpBefore });
// Ride on a folded line loads it and opens nothing.
planLi(K.easy)!.querySelector<HTMLButtonElement>('.lib-ride')!.click();
await settle();
const rodeEasy = doc.querySelector('#workout-meta h3')?.textContent;
doc.querySelector<HTMLButtonElement>('#tabs [data-tab="library"]')!.click();
await settle();
const afterRide = openKeys();
// Hidden by the done filter: it leaves the list and nothing stays open.
select('done', 'todo');
planLi(K.tempo)!.querySelector<HTMLButtonElement>('.lib-done-toggle')!.click();
await settle();
const hiddenOpen = openKeys();
select('done', 'any');
const backInList = { listed: planLi(K.tempo) !== null, open: openKeys() };
// Another plan, then back: nothing open.
planTitle(K.tempo)!.click();
row('catalog:plan:Other_Plan')!.click();
row('catalog:plan:Base_Builder')!.click();
const afterOtherPlan = openKeys();
// And clicking the open one again folds it.
planTitle(K.easy)!.click();
planTitle(K.easy)!.click();
const folded = openKeys();

suite('a plan\'s workouts open in place', () => {
  check('the title is a button that opens its workout', preview.open);
  check('the preview has the profile and the block list', preview.profile);
  check('and the author', preview.author === 'by Coach K', preview.author);
  check('the description is literal text, line breaks kept',
    preview.desc === '<b>Spin</b> easy.\nKeep it light.' && preview.noMarkup, JSON.stringify(preview.desc));
  check('opening it fetches nothing', preview.fetched === 0, String(preview.fetched));
  check('opening another folds the first', afterSecond.join() === K.tempo && easyFolded, afterSecond.join());
  check('Done on the open workout keeps it open; Done on another opens nothing',
    afterDone.open.join() === K.tempo && afterDone.tempoUndone, afterDone.open.join());
  check('a new FTP redraws its blocks in watts', wattsAtNewFtp.includes('210 W (70%)'), wattsAtNewFtp);
  check('Ride loads it and opens nothing', rodeEasy === 'Easy' && afterRide.join() === K.tempo, `${rodeEasy} / ${afterRide.join()}`);
  check('hidden by the done filter: nothing open, then or after',
    hiddenOpen.length === 0 && backInList.listed && backInList.open.length === 0, `${hiddenOpen.join()} / ${backInList.open.join()}`);
  check('another plan and back: nothing open', afterOtherPlan.length === 0, afterOtherPlan.join());
  check('clicking the open one folds it', folded.length === 0, folded.join());
});

settings.patch({ libraryFilters: NO_FILTERS, librarySection: 'workouts' });
report();
