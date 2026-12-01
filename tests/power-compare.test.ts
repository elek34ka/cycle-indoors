import {
  addReading, alignSeconds, compareStats, compared, findDelay, liveFigures, toCsv, type Series,
} from '../src/devices/power-compare';
import { PowerComparison } from '../src/devices/power-recorder';
import { secondForX, xForSecond } from '../src/ui/power-compare-plot';
import { DeviceHub } from '../src/devices/hub';
import { Emitter } from '../src/core/pubsub';
import type { Device, DeviceRole, DeviceStatus, Telemetry } from '../src/devices/types';
import { check, near, report, suite } from './harness';

/** A series with one reading per second from `watts(t)`; undefined skips the second. */
function series(seconds: number, watts: (t: number) => number | undefined): Series {
  const out: Series = [];
  for (let t = 0; t < seconds; t++) {
    const w = watts(t);
    if (w !== undefined) addReading(out, t, w);
  }
  return out;
}

/** A ride that varies enough for a fit and a delay to mean something. */
const ride = (t: number) => 150 + 100 * Math.sin(t / 9) + (t % 7) * 6;

suite('readings are compared second by second', () => {
  const trainer: Series = [];
  for (let t = 0; t < 10; t++) for (const w of [200, 204, 196, 200]) addReading(trainer, t, w);
  const meter = series(10, () => 190);
  const rows = alignSeconds(trainer, meter, 10);
  check('four trainer readings a second average to one value', rows.every((r) => r.trainer === 200));
  check('one meter reading a second is its value', rows.every((r) => r.meter === 190));
  check('every second is compared', compared(rows).length === 10);
});

suite('a device dropping out', () => {
  const trainer = series(90, () => 200);
  const meter = series(90, (t) => (t >= 40 && t < 60 ? undefined : 200));
  const rows = alignSeconds(trainer, meter, 90);
  check('the first 2 s of the gap carry the meter\'s last value', rows[40].meter === 200 && rows[41].meter === 200);
  check('after that the seconds are left out', rows.slice(42, 60).every((r) => r.meter === undefined));
  check('comparison resumes with the meter', rows[60].meter === 200);
  check('compared seconds exclude the gap', compared(rows).length === 90 - 18, String(compared(rows).length));

  const csv = toCsv(trainer, meter, 90).trim().split('\n');
  check('the CSV has its header', csv[0] === 'time_s,trainer_w,meter_w');
  check('and one row per second', csv.length === 91, String(csv.length));
  check('a silent second is empty in the CSV, with no carry-over',
    csv.slice(41, 61).every((line) => line.endsWith(',')), csv[41]);
  check('a recorded second has both values', csv[1] === '0,200,200', csv[1]);
});

suite('coasting is not compared', () => {
  const trainer = series(60, (t) => (t < 30 ? 0 : 200));
  const meter = series(60, (t) => (t < 30 ? 0 : 210));
  const rows = alignSeconds(trainer, meter, 60);
  check('seconds at 0 W on both are left out', compared(rows).length === 30);
  const stats = compareStats(rows, 0);
  near('and do not dilute the mean difference', stats?.meanDiff ?? NaN, -10, 1e-9);
});

suite('the trainer\'s delay', () => {
  const meter = series(300, ride);
  const trainer = series(300, (t) => (t >= 2 ? ride(t - 2) : undefined));
  const rows = alignSeconds(trainer, meter, 300);
  const delay = findDelay(rows);
  check('a trainer 2 s behind the meter lags by 2', delay === 2, String(delay));
  const stats = compareStats(rows, delay);
  near('lined up, the mean absolute difference is near 0', stats?.meanAbsDiff ?? NaN, 0, 1e-9);

  const flat = alignSeconds(series(60, () => 200), series(60, () => 200), 60);
  check('with nothing to line up, there is no delay', findDelay(flat) === 0);
});

suite('a constant percentage and a constant offset', () => {
  const meter = series(600, ride);
  const scaled = compareStats(alignSeconds(series(600, (t) => ride(t) * 1.05), meter, 600), 0)!;
  near('5 % high: slope 1.05', scaled.slope ?? NaN, 1.05, 1e-6);
  near('and offset 0 W', scaled.offset, 0, 1e-6);
  near('and +5 % overall', scaled.meanDiffPct ?? NaN, 5, 1e-6);
  check('every band shows +5 %', scaled.bands.length > 2
    && scaled.bands.every((b) => Math.abs((b.meanDiffPct ?? NaN) - 5) < 1e-6), JSON.stringify(scaled.bands));
  check('bands are 50 W wide with at least 10 s each',
    scaled.bands.every((b) => b.to - b.from === 50 && b.seconds >= 10));

  const offset = compareStats(alignSeconds(series(600, (t) => ride(t) + 8), meter, 600), 0)!;
  near('8 W high: slope 1.00', offset.slope ?? NaN, 1, 1e-6);
  near('and offset +8 W', offset.offset, 8, 1e-6);
  near('mean difference +8 W', offset.meanDiff, 8, 1e-6);
  near('averages are each device\'s own', offset.avgTrainer - offset.avgMeter, 8, 1e-6);
});

suite('too short to say', () => {
  const rows = alignSeconds(series(20, () => 210), series(20, () => 200), 20);
  check('20 compared seconds give no stats', compareStats(rows, 0) === undefined);
});

suite('live figures', () => {
  const rows = alignSeconds(series(10, () => 210), series(10, () => 200), 10);
  const live = liveFigures(rows);
  check('both 3 s powers', live.trainer === 210 && live.meter === 200);
  check('the difference in watts', live.diff === 10);
  near('and as % of the meter', live.diffPct ?? NaN, 5, 1e-9);
  check('the running mean difference', live.meanDiff === 10);
  check('seconds compared', live.seconds === 10);
});

function fakeDevice(id: string, roles: DeviceRole[]) {
  const bus = new Emitter<{ data: Telemetry; status: DeviceStatus }>();
  const device: Device = {
    id, label: id, roles, transport: 'mock', status: 'connected',
    connect: async () => {}, disconnect: async () => {},
    onTelemetry: (h) => bus.on('data', h),
    onStatus: (h) => bus.on('status', h),
  };
  return { device, push: (t: Telemetry) => bus.emit('data', t) };
}

suite('the graph and its hover agree', () => {
  const plot = { x: 52, y: 10, w: 733, h: 200 };
  for (const seconds of [1, 2, 90, 3601]) {
    const all = Array.from({ length: seconds }, (_, t) => t);
    check(`every second maps back to itself (${seconds} s)`,
      all.every((t) => secondForX(xForSecond(t, plot, seconds), plot, seconds) === t));
  }
  check('outside the plot is no second', secondForX(plot.x - 1, plot, 90) === undefined
    && secondForX(plot.x + plot.w + 1, plot, 90) === undefined);
});

let forgotten: Promise<PowerComparison> | undefined;
suite('the recorder reads the devices, not the hub', () => {
  const localHub = new DeviceHub();
  const trainer = fakeDevice('trainer', ['trainer', 'power', 'cadence']);
  const meter = fakeDevice('meter', ['power', 'cadence']);
  localHub.register(trainer.device);
  localHub.register(meter.device);
  localHub.restrict(meter.device.id, ['cadence']);

  let ms = 0;
  const recorder = new PowerComparison(localHub, () => ms);
  recorder.start(trainer.device, meter.device);
  for (let t = 0; t < 40; t++) {
    ms = t * 1000 + 100;
    trainer.push({ power: 210, cadence: 90 });
    meter.push({ power: 200, cadence: 91 });
  }
  check('the hub still takes power from the trainer', localHub.snapshot().power === 210);
  const live = recorder.live()!;
  check('a Cadence only meter\'s power is still recorded', live.meter === 200, JSON.stringify(live));

  ms = 40_000;
  recorder.stop();
  const result = recorder.result!;
  check('the result covers the test', result.seconds === 40 && result.stats?.seconds === 40,
    JSON.stringify(result.stats));
  near('and its difference', result.stats?.meanDiff ?? NaN, 10, 1e-9);

  ms = 41_000;
  trainer.push({ power: 999 });
  meter.push({ power: 1 });
  check('stopping removes the listeners', recorder.result === result && result.rows.length === 40);
  check('stopping twice is harmless', (recorder.stop(), recorder.result === result));

  recorder.start(trainer.device, meter.device);
  check('a new start discards the old result', recorder.result === undefined && recorder.running);
  forgotten = localHub.unregister(meter.device.id).then(() => recorder);
});

const afterForget = await forgotten!;
check('forgetting a device ends the test', !afterForget.running && afterForget.result !== undefined);

report();

