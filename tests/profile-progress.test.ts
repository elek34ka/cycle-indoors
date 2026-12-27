import { setupDom } from './dom-setup';
const dom = setupDom();

const { check, near, report, suite } = await import('./harness');
const { recentLoad, trainingLoad } = await import('../src/profile/load');
const { personalRecords } = await import('../src/profile/history');
const { cleanHistory, recordChange } = await import('../src/profile/rider-history');
const { addDays, dayOf } = await import('../src/profile/days');
const { restoreSettings, seedHistory, settings } = await import('../src/core/settings');
const { axisTicks } = await import('../src/ui/time-chart');
const { loadPanel } = await import('../src/ui/progress-panels');
const { buildRiderData } = await import('../src/ui/rider-data');
type Ride = import('../src/library/db').RideLogEntry;

const NOW = new Date(2026, 6, 1, 18).getTime();
const daysAgo = (n: number, hour = 9) => new Date(2026, 6, 1 - n, hour).getTime();
const ride = (startedAt: number, extra: Partial<Ride> = {}): Ride => ({
  startedAt, duration: 3600, distance: 30_000, avgPower: 200, normalisedPower: 210, tss: 84, ascent: 0, ...extra,
});

suite('fitness, fatigue and form', () => {
  const [day] = trainingLoad([ride(daysAgo(0))], NOW);
  check('one 84 TSS ride today: 2, 12 and 0', day.fitness === 2 && day.fatigue === 12 && day.form === 0, JSON.stringify(day));
  const next = trainingLoad([ride(daysAgo(1))], NOW)[1];
  check('the day after, form is −10', next.form === -10);
  near('and fitness fades by 1/42', next.fitness, 2 * 41 / 42, 1e-9);
  check('two rides in a day add up', trainingLoad([ride(daysAgo(0, 7)), ride(daysAgo(0, 17))], NOW)[0].fitness === 4);
  const old = trainingLoad([ride(daysAgo(200)), ride(daysAgo(0))], NOW);
  const shown = recentLoad(old, NOW);
  check('the last 6 months are shown, with earlier rides still in them', old.length === 201 && shown[0].day === '2026-01-01'
    && shown[0].fitness > 0, `${old.length} ${shown[0].day}`);
  check('no rides: nothing', trainingLoad([], NOW).length === 0);
  const text = (n: number) => loadPanel([ride(daysAgo(n))], NOW).map((x) => x.textContent).join(' ');
  check('14 days in, the page says fitness is still building up', /still building up/.test(text(14)) && /only rides logged in this app/.test(text(14)));
  check('60 days in, it does not', !/still building up/.test(text(60)));
  check('with no rides it says when it starts', /starts with your first ride/.test(loadPanel([], NOW)[0].textContent ?? ''));
});

suite('personal records', () => {
  const first = ride(daysAgo(9), { duration: 7200, best5: 300 });
  const tie = ride(daysAgo(3), { duration: 7200 });
  const rides = [ride(daysAgo(1)), tie, first];
  const held = (list: Ride[], key: string) => personalRecords(list).find((r) => r.key === key)?.ride;
  check('the earliest keeps a tie', held(rides, 'duration') === first);
  check('what no ride has is left out', held(rides, 'ascent') === undefined && held(rides, 'best20') === undefined && held(rides, 'best5') === first);
  check('the next one takes over when it is removed', held(rides.slice(0, 2), 'duration') === tie);
});

suite('FTP and weight history', () => {
  const base = [{ day: '2026-03-01', value: 250 }];
  const typo = recordChange(recordChange(base, '2026-05-01', 360), '2026-05-01', 260);
  check('one entry a day, the last', JSON.stringify(typo) === JSON.stringify([...base, { day: '2026-05-01', value: 260 }]));
  check('changed and changed back is no change', recordChange(recordChange(base, '2026-05-01', 260), '2026-05-01', 250).length === 1);
  const clean = cleanHistory([{ day: '2026-05-01', value: 260 }, { day: '2026-02-30', value: 1 }, null, { day: '2026-04-01', value: '9' },
    { day: '2026-03-01', value: 250 }]);
  check('malformed entries are dropped, the rest in order', clean.map((e) => e.day).join() === '2026-03-01,2026-05-01' && cleanHistory('x').length === 0);
  const fresh = restoreSettings({});
  check('a new rider is not given the defaults as history', Object.keys(seedHistory(fresh, '2026-06-01')).length === 0);
  const seeded = { ...fresh, ftp: 250, ...seedHistory({ ...fresh, ftp: 250 }, '2026-06-01') };
  check('a saved FTP starts the history', JSON.stringify(seeded.ftpHistory) === '[{"day":"2026-06-01","value":250}]' && seeded.weightHistory.length === 0);
  check('once', Object.keys(seedHistory(seeded, '2026-06-09')).length === 0);
});

suite('the axis', () => {
  check('round values that cover the data', axisTicks(-13, 48).join() === '-20,0,20,40,60' && axisTicks(250, 260).join() === '250,255,260', axisTicks(-13, 48).join());
  check('a flat line still has one', axisTicks(0, 0).length > 1 && axisTicks(75, 75).length > 1);
});

const before = { ...settings.current };
const today = dayOf(Date.now());
settings.patch({ ftp: 250, ftpHistory: [{ day: addDays(today, -40), value: 250 }], weightHistory: [] });
const host = dom.window.document.querySelector<HTMLElement>('#profile-root')!;
buildRiderData(host);
const chart = (name: string) => host.querySelector<HTMLElement>(`[data-history="${name}"]`)!;
const oneEntry = chart('FTP').textContent ?? '';
const enter = (key: string, value: string) => {
  const input = host.querySelector<HTMLInputElement>(`input[data-setting="${key}"]`)!;
  input.value = value;
  input.dispatchEvent(new dom.window.Event('change'));
};
enter('ftp', '260');
enter('hrMax', '190');
suite('the history on the page', () => {
  check('below two entries it says so', /recorded from now on/.test(oneEntry) && /recorded from now on/.test(chart('weight').textContent ?? ''));
  check('an edited FTP is recorded today', settings.current.ftpHistory.map((e) => `${e.day}=${e.value}`).join() === `${addDays(today, -40)}=250,${today}=260`);
  check('and drawn', chart('FTP').querySelectorAll('.chart path').length === 1);
  check('nothing else is', settings.current.weightHistory.length === 0);
});
settings.patch(before);
report();
