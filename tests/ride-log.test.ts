const { rideLogEntry, MIN_LOGGED_SECONDS } = await import('../src/ride-log/entry');
const { bestAverage, computeMetrics } = await import('../src/session/metrics');
const { check, report, suite } = await import('./harness');
type Sample = import('../src/session/metrics').Sample;

/** A steady ride of `seconds`, with GPS positions climbing gently. */
function ride(seconds: number, gps = true): Sample[] {
  const samples: Sample[] = [];
  for (let t = 1; t <= seconds; t++) {
    samples.push({
      t, power: 200, targetPower: 200, heartRate: 140, cadence: 90, speed: 30, distance: t * 8.33,
      ...(gps ? { lat: 51 + t * 1e-5, lon: 0.1, altitude: 100 + t * 0.01 } : {}),
    });
  }
  return samples;
}

const startedAt = new Date(Date.UTC(2026, 4, 1, 7, 30));
const threeHours = computeMetrics(ride(3 * 3600), 250);
const entry = rideLogEntry({
  startedAt,
  metrics: threeHours,
  workout: { title: 'Sweet Spot 2x20', entry: { key: 'catalog:workout:sweetspot/2x20.zwo', title: 'Sweet Spot 2x20', sha256: 'f00d' } },
  route: { name: 'Hilly loop', entry: { key: 'mine:abc123', title: 'Hilly loop' } },
});

suite('a finished ride is logged as numbers', () => {
  check('logged', entry !== undefined);
  check('keyed by its start time', entry?.startedAt === startedAt.getTime());
  check('with duration, distance, power, NP, TSS, HR and ascent',
    entry?.duration === 3 * 3600 && entry.distance === Math.round(threeHours.distance)
      && entry.avgPower === 200 && entry.normalisedPower === Math.round(threeHours.normalisedPower)
      && entry.tss === Math.round(threeHours.tss * 10) / 10 && entry.avgHr === 140
      && entry.ascent === Math.round(threeHours.ascent), JSON.stringify(entry));
  check('names the catalog workout by its entry key and title',
    entry?.workout?.key === 'catalog:workout:sweetspot/2x20.zwo' && entry.workout.title === 'Sweet Spot 2x20');
  check('and the My library route by its entry key and name',
    entry?.route?.key === 'mine:abc123' && entry.route.name === 'Hilly loop');
  check('with the file\'s hash when the entry has one, so it can be found again',
    entry?.workout?.sha256 === 'f00d' && entry.route?.sha256 === undefined);
  const json = JSON.stringify(entry);
  check('a three-hour GPS ride stays under 1 KB', json.length < 1024, `${json.length} bytes`);
  check('no samples, track or positions in it', !/samples|lat|lon|points|bytes/.test(json), json);
});

suite('best 5 and 20 min power', () => {
  const logged = (samples: Sample[]) => rideLogEntry({ startedAt, metrics: computeMetrics(samples, 250) })!;
  const effort = ride(3600, false).map((s) => ({ ...s, power: s.t > 1000 && s.t <= 1300 ? 320 : 150 }));
  check('a 5 min effort inside an hour is found exactly', logged(effort).best5 === 320, String(logged(effort).best5));
  check('and counts into the best 20', logged(effort).best20 === Math.round((300 * 320 + 900 * 150) / 1200));
  const twelve = logged(ride(12 * 60, false));
  check('a 12 min ride has a best 5 and no best 20', twelve.best5 === 200 && !('best20' in twelve));
  const none = logged(ride(1800, false).map((s) => ({ ...s, power: 0 })));
  check('a ride without power has neither', !('best5' in none) && !('best20' in none));
  check('exactly the window counts, one second less does not', bestAverage([1, 2, 3], 3) === 2 && bestAverage([1, 2], 3) === undefined);
});

report();
