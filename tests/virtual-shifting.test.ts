// Virtual shifting in the ride loop: what reaches the trainer, and when. On a
// fake clock, against a trainer that records its commands.
import { setupDom } from './dom-setup';
setupDom();

const { Emitter } = await import('../src/core/pubsub');
const { DeviceHub } = await import('../src/devices/hub');
const { Session } = await import('../src/session/session');
const { settings } = await import('../src/core/settings');
const { courseStore } = await import('../src/activity/course-store');
const { parseZwo } = await import('../src/workout/zwo');
const { check, near, report, suite } = await import('./harness');
import type { Device, DeviceStatus, Telemetry, TrainerControl } from '../src/devices/types';

const before = { ...settings.current };
courseStore.unload();
settings.patch({
  ftp: 200, riderWeight: 75, bikeWeight: 8, wheelCircumference: 2096,
  virtualShifting: false, chainringTeeth: null, sprocketTeeth: null,
});

type Command = { kind: 'power' | 'grade'; value: number };
const sent: Command[] = [];
const control: TrainerControl = {
  setTargetPower: async (value) => { sent.push({ kind: 'power', value }); },
  setSimulation: async (p) => { sent.push({ kind: 'grade', value: p.grade }); },
};
function rig(withControl: boolean) {
  const bus = new Emitter<{ data: Telemetry; status: DeviceStatus }>();
  const trainer: Device = {
    id: `t-${withControl}`, label: 'Recorder', roles: ['trainer', 'power', 'cadence', 'speed'], transport: 'mock',
    status: 'connected', connect: async () => {}, disconnect: async () => {},
    onTelemetry: (h) => bus.on('data', h), onStatus: (h) => bus.on('status', h),
    ...(withControl ? { control } : {}),
  };
  const hub = new DeviceHub();
  hub.register(trainer);
  let clock = 1_000_000;
  const session = new Session(hub, undefined, () => clock);
  /** Ride for `seconds`, the sensors reporting `t` throughout. */
  const ride = (seconds: number, t: Telemetry) => {
    for (let s = 0; s < seconds; s += 0.25) { clock += 250; bus.emit('data', t); session.advance(); }
  };
  return { session, ride };
}
const last = () => sent[sent.length - 1];
const at = (cadence: number | undefined, power = 200): Telemetry => ({ power, speed: 33.3, cadence });

const { session, ride } = rig(true);
session.setGrade(2);
session.start();
ride(5, at(90));

suite('off, or not set up, the trainer gets the plain gradient', () => {
  check('off', last().kind === 'grade' && last().value === 2 && session.snapshot.gear === undefined, JSON.stringify(last()));
  near('and speed is the trainer\'s', session.snapshot.speed!, 33.3, 0.01);
  settings.patch({ virtualShifting: true, chainringTeeth: 50 });
  ride(2, at(90));
  check('on without a sprocket', last().value === 2 && session.snapshot.gear === undefined, JSON.stringify(last()));
  session.shift(1);
  check('and shifting does nothing', session.snapshot.gear === undefined);
});

session.setGrade(0);
suite('set up mid-ride', () => {
  settings.patch({ sprocketTeeth: 17 });
  check('starts in the gear nearest 50/17', session.snapshot.gear?.number === 17, String(session.snapshot.gear?.number));
  near('speed does not jump', session.snapshot.speed!, 33.3, 0.5);
  ride(10, at(90));
  for (let i = 0; i < 3; i++) session.shift(1);
  ride(2, at(90));
  check('gear 20', session.snapshot.gear?.number === 20);
  near('gear 20 (3.89) on the flat', last().value, 3.7, 0.15);
  check('the screen keeps the road\'s gradient', session.snapshot.effectiveGrade === 0);
});

suite('quick shifts', () => {
  const mark = sent.length;
  for (let i = 0; i < 3; i++) session.shift(-1);
  ride(1, at(90));
  check('end on the last, in at most two commands', sent.length - mark <= 2 && session.snapshot.gear?.number === 17, String(sent.length - mark));
  near('which is gear 17\'s', last().value, 0.2, 0.15);
});

suite('cadence', () => {
  for (let i = 0; i < 3; i++) session.shift(1);
  ride(15, at(70));
  const slow = last().value;
  ride(15, at(95));
  const fast = last().value;
  check('a harder gear gets harder as cadence rises', fast > slow + 1, `${slow} → ${fast}`);
  const mark = sent.length;
  ride(10, at(0, 0));
  check('coasting sends nothing new', sent.length === mark, JSON.stringify(sent.slice(mark)));
});

suite('the ends and a new real gear', () => {
  for (let i = 0; i < 30; i++) session.shift(1);
  check('stops at 24', session.snapshot.gear?.number === 24);
  for (let i = 0; i < 30; i++) session.shift(-1);
  check('stops at 1', session.snapshot.gear?.number === 1);
  for (let i = 0; i < 11; i++) session.shift(1);
  ride(10, at(90));
  near('gear 12 on 50/17', last().value, -2.0, 0.15);
  settings.patch({ chainringTeeth: 34, sprocketTeeth: 34 });
  ride(10, at(90));
  check('mid-ride the gear stays', session.snapshot.gear?.number === 12);
  near('and the brake is worked out again', last().value, 2.3, 0.15);
});

suite('speed without a route', () => {
  ride(60, at(90, 120));
  const easy = session.snapshot.speed!;
  ride(60, at(90, 260));
  check('follows power, not the flywheel', session.snapshot.speed! > easy + 5, `${easy} → ${session.snapshot.speed}`);
});

suite('watts held', () => {
  session.setFreeTarget('power');
  session.setFreePower(180);
  ride(2, at(90));
  const mark = sent.length;
  session.shift(1);
  ride(2, at(90));
  check('free watts ignore a shift', sent.length === mark && last().kind === 'power' && last().value === 180, JSON.stringify(last()));
  session.setGrade(8);
  ride(90, at(90));
  check('and are ridden on the flat', session.snapshot.speed! > 30, String(session.snapshot.speed));
  session.setGrade(0);
  session.setFreeTarget('grade');
  check('the gear is kept', session.snapshot.gear?.number === 12);
});

suite('paused', () => {
  session.pause();
  const mark = sent.length;
  session.shift(1);
  check('a shift does not grip the brake', sent.length === mark && session.snapshot.gear?.number === 13);
  session.start();
  ride(1, at(90));
  check('resuming sends the gear\'s gradient', last().kind === 'grade', JSON.stringify(last()));
});

session.loadWorkout(parseZwo(
  `<workout_file><name>S</name><workout>
     <SteadyState Duration="60" Power="1.0"/><FreeRide Duration="60"/>
   </workout></workout_file>`, { ftp: 200 }));
suite('an ERG block', () => {
  session.finish();
  settings.patch({ sprocketTeeth: 17 });
  session.start();
  ride(5, at(90));
  const mark = sent.length;
  session.shift(1);
  ride(5, at(90));
  check('ignores a shift', session.snapshot.gear === undefined && sent.length === mark && last().value === 200, JSON.stringify(last()));
  ride(55, at(90));
  check('and a new real gear between rides started in the nearest', session.snapshot.gear?.number === 12, String(session.snapshot.gear?.number));
  check('the free block gets a gradient', last().kind === 'grade');
});
session.dispose();

{
  // 50/17 at 33.3 km/h is 90 rpm, which nothing here reports
  settings.patch({ chainringTeeth: 50 });
  const noCadence = rig(true);
  noCadence.session.start();
  for (let i = 0; i < 3; i++) noCadence.session.shift(1);
  noCadence.ride(5, { power: 200, speed: 33.3 });
  suite('no cadence sensor', () => near('the trainer\'s speed serves', last().value, 3.7, 0.15));
  noCadence.session.dispose();
}

{
  const readOnly = rig(false);
  readOnly.session.start();
  readOnly.ride(5, at(90));
  suite('a trainer that takes no commands', () => {
    readOnly.session.shift(1);
    check('has no gears', readOnly.session.snapshot.gear === undefined);
    near('and its own speed', readOnly.session.snapshot.speed!, 33.3, 0.01);
  });
  readOnly.session.dispose();
}

settings.patch(before);
report();
