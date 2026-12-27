import { IDBFactory } from 'fake-indexeddb';
import { setupDom } from './dom-setup';
const dom = setupDom();

const { check, report, suite, until } = await import('./harness');
const { addDays, addMonths, dayOf, isDay, mondayOf } = await import('../src/profile/days');
const { calendarWeeks, earlierYears, goalProgress, shadeOf, totals, weekStreak } = await import('../src/profile/history');
const { settings, restoreSettings } = await import('../src/core/settings');
const { openLibraryStore } = await import('../src/library/db');
const { PersonalLibrary } = await import('../src/library/personal');
const { LibrarySource } = await import('../src/library/source');
const { CatalogClient } = await import('../src/catalog/client');
const { ProfileView } = await import('../src/ui/profile-view');
type Ride = import('../src/library/db').RideLogEntry;

const at = (y: number, m: number, d: number, h = 12, min = 0) => new Date(y, m - 1, d, h, min).getTime();
const ride = (startedAt: number, minutes = 60, extra: Partial<Ride> = {}): Ride => ({
  startedAt, duration: minutes * 60, distance: 30_000, avgPower: 200, normalisedPower: 210, tss: 50, ascent: 100, ...extra,
});

// Berlin's clocks change on 29 March and 25 October 2026.
const zone = process.env.TZ;
process.env.TZ = 'Europe/Berlin';
suite('days step by the calendar', () => {
  check('this zone really changes its clocks', new Date(2026, 0, 1).getTimezoneOffset() !== new Date(2026, 6, 1).getTimezoneOffset());
  const days = calendarWeeks([], 2026, at(2027, 6, 1)).flat().filter((d) => d !== null).map((d) => d.day);
  check('every date of 2026 appears once, in order', days.length === 365 && new Set(days).size === 365
    && days.every((d, i) => i === 0 || d > days[i - 1]) && days[0] === '2026-01-01' && days[364] === '2026-12-31', String(days.length));
  check('a leap day exists', addDays('2028-02-28', 1) === '2028-02-29' && addMonths('2028-02-29', -12) === '2027-02-28');
  check('Monday across a year end', mondayOf('2027-01-01') === '2026-12-28' && mondayOf('2026-12-28') === '2026-12-28'
    && mondayOf('2027-01-03') === '2026-12-28');
  check('a ride at 23:40 stays on its day', dayOf(at(2026, 5, 3, 23, 40)) === '2026-05-03');
  check('only real dates count as days', isDay('2026-02-28') && !isDay('2026-02-30') && !isDay('today') && !isDay(5));
});
if (zone === undefined) delete process.env.TZ; else process.env.TZ = zone;

const NOW = at(2026, 7, 1, 18); // a Wednesday
suite('the calendar', () => {
  const cells = calendarWeeks([ride(at(2026, 5, 3, 7), 25), ride(at(2026, 5, 3, 19), 40)], 'recent', NOW).flat().filter((d) => d !== null);
  check('covers the last 12 months up to today', cells[0].day === '2025-07-02' && cells[cells.length - 1].day === '2026-07-01',
    `${cells[0].day} ${cells[cells.length - 1].day}`);
  const may3 = cells.find((d) => d.day === '2026-05-03')!;
  check('two rides add up', may3.rides === 2 && may3.seconds === 65 * 60 && may3.shade === 3);
  check('shades change at 30, 60 and 90 min', [0, 60, 29 * 60 + 59, 1800, 3599, 3600, 5399, 5400].map(shadeOf).join() === '0,1,1,2,2,3,3,4');
  check('earlier years with rides', earlierYears([ride(at(2024, 3, 1)), ride(at(2026, 1, 1)), ride(at(2025, 1, 1))], NOW).join() === '2025,2024');
});

suite('totals, streak and goal', () => {
  const t = totals([ride(at(2026, 6, 29)), ride(NOW), ride(at(2025, 12, 31))], NOW);
  check('a week reaches over a month end', t.week.duration === 7200 && t.month.duration === 3600 && t.year.duration === 7200 && t.week.rides === 2);
  const weeksAgo = (n: number) => ride(at(2026, 6, 30 - 7 * n));
  check('four full weeks and none yet this week: 4', weekStreak([1, 2, 3, 4].map(weeksAgo), NOW) === 4);
  check('this week counts once ridden', weekStreak([0, 1, 2].map(weeksAgo), NOW) === 3);
  check('a missed week ends it', weekStreak([0, 2, 3].map(weeksAgo), NOW) === 1);
  check('no rides: 0', weekStreak([], NOW) === 0 && weekStreak([2, 3].map(weeksAgo), NOW) === 0);
  check('3 h of 5 h is 60 %', goalProgress(3 * 3600, 300).percent === 60);
  check('never 100 % early', goalProgress(5 * 3600 - 1, 300).percent === 99 && goalProgress(5 * 3600, 300).reached);
  const goal = (weeklyGoalMinutes: unknown) => restoreSettings({ weeklyGoalMinutes } as Parameters<typeof restoreSettings>[0]).weeklyGoalMinutes;
  check('a saved goal that makes no sense is none', goal(300) === 300 && goal(5) === null && goal('300') === null && goal(NaN) === null);
});

// The tab itself, over a real store: rides today and on one past day.
const before = { ...settings.current };
settings.patch({ weeklyGoalMinutes: null });
const personal = new PersonalLibrary(openLibraryStore(new IDBFactory()));
const today = Date.now();
const lastYear = new Date(today).getFullYear() - 1;
const past = at(lastYear, 6, 15);
await personal.logRide(ride(today, 45));
await personal.logRide(ride(past, 100));
await personal.logRide(ride(past + 3_600_000, 5));
const source = new LibrarySource({ loadBuiltin: () => true, loadFile: async () => true, showRide: () => {} }, new CatalogClient('', fetch), personal);
const root = dom.window.document.querySelector<HTMLElement>('#profile-root')!;
new ProfileView(root, source);
const q = <T extends HTMLElement = HTMLElement>(sel: string) => root.querySelector<T>(sel)!;
const count = () => root.querySelectorAll('#profile-rides .lib-item').length;
const square = (ms: number) => q<HTMLButtonElement>(`.cal-grid [data-day="${dayOf(ms)}"]`);
await until(count, (n) => n === 3);

q<HTMLButtonElement>(`.cal-years [data-range="${lastYear}"]`).click();
const yearDays = root.querySelectorAll('.cal-grid .cal-day').length;
const pastLabel = square(past).getAttribute('aria-label') ?? '';
const emptyTag = q(`.cal-grid [data-day="${lastYear}-01-01"]`).tagName;
square(past).click();
const narrowed = count();
const marked = square(past).getAttribute('aria-pressed');
square(past).click();
const cleared = count();
square(past).click();
q<HTMLButtonElement>('.rides-all').click();
const shownAll = count();
const unmarked = square(past).getAttribute('aria-pressed');

suite('pressing a day', () => {
  check('an earlier year shows whole', yearDays >= 365);
  check('the square says what it holds', /2 rides, 1:45:00$/.test(pastLabel), pastLabel);
  check('a day without rides is not a button', emptyTag === 'SPAN');
  check('narrows My rides to it and marks it', narrowed === 2 && marked === 'true', `${narrowed} ${marked}`);
  check('pressed again, every ride is back', cleared === 3);
  check('as with Show all, which unmarks it', shownAll === 3 && unmarked === 'false');
});

const bestNoteBefore = root.querySelector('.records-note') !== null;
const goalField = q<HTMLInputElement>('.goal-field input');
const setGoal = (value: string) => { goalField.value = value; goalField.dispatchEvent(new dom.window.Event('change')); };
setGoal('1.5');
const half = q('.goal-text').textContent ?? '';
setGoal('90');
const refused = settings.current.weeklyGoalMinutes;
const week = () => q('.totals tbody tr td').textContent;
const oneRide = week();
await personal.logRide(ride(today - 1000, 45));
await until(week, (n) => n === '2');
const twoRides = week();
const reached = q('.goal-text').textContent ?? '';
await personal.removeRide(today - 1000);
await until(week, (n) => n === '1');
const removed = week();
setGoal('');
suite('the goal and totals keep up', () => {
  check('45 min of 1.5 h', half === '0.7 h of 1.5 h, 50 %', half);
  check('an impossible goal is refused', refused === 90);
  check('a new ride counts at once, and a removed one stops', oneRide === '1' && twoRides === '2' && removed === '1');
  check('and reaches the goal', /100 % — goal reached/.test(reached), reached);
  check('an empty field is no goal', settings.current.weeklyGoalMinutes === null && q('.goal-text').hidden && q('.goal-bar').hidden);
});

// Records and load on the page: 12 more rides, so the oldest is off the list.
const early = '.load-building';
const noteWhenOld = root.querySelector(early) !== null;
for (let i = 1; i <= 12; i++) await personal.logRide(ride(today - i * 86_400_000 * 3, 30, { best5: 250 }));
await until(() => root.querySelector('[data-record="best5"]'), (r) => r !== null);
const noteWithBest = root.querySelector('.records-note') !== null;
q('.record[data-record="duration"]').click();
const opened = q('#profile-rides .lib-item.selected')?.dataset.key;
suite('records on the page', () => {
  check('a record opens its ride, however old', opened === `ride:${past}`, opened);
  check('the best power note is there only until a ride has one', bestNoteBefore && !noteWithBest);
  check('no building-up note with rides from last year', !noteWhenOld);
  check('the graph has its three lines', root.querySelectorAll('#profile-load .chart path').length === 3);
});

settings.patch(before);
report();
