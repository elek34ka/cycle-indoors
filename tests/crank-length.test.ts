import { setupDom } from './dom-setup';
setupDom();

const {
  CyclingPowerControlPoint, crankLengthOf, encodeRequestCrankLength, encodeSetCrankLength, parseCpsResponse,
} = await import('../src/devices/ble/cps-control');
const { BlePowerMeter } = await import('../src/devices/ble/sensors');
const { CHARACTERISTIC, SERVICE } = await import('../src/devices/ble/uuids');
const { FakeBluetoothDevice, u16le, u32le } = await import('./fake-gatt');
const { DeviceHub } = await import('../src/devices/hub');
const { Session } = await import('../src/session/session');
const { FtmsTrainer } = await import('../src/devices/ble/ftms');
const { createMockRig } = await import('../src/devices/mock');
const {
  CRANK_RANGE_MESSAGE, NOT_CONFIRMED, describeCrankChange, describeCrankLength, formatCrankLength, parseCrankLength,
} = await import('../src/session/crank-length');
const { check, report, suite, until } = await import('./harness');

const dv = (...bytes: number[]) => new DataView(Uint8Array.from(bytes).buffer);
const hex = (b: Uint8Array) => [...b].map((x) => x.toString(16).padStart(2, '0')).join(' ');
const u16 = (v: number) => [v & 0xff, (v >> 8) & 0xff];

// ---- the rules --------------------------------------------------------------

suite('crank length rules', () => {
  const mm = (text: string) => { const r = parseCrankLength(text); return 'mm' in r ? r.mm : r.error; };
  check('rounded to the nearest 0.5 mm', mm('172.4') === 172.5, String(mm('172.4')));
  check('a comma works as the decimal point', mm('172,5') === 172.5);
  check('the range ends are allowed', mm('100') === 100 && mm('220') === 220);
  check('below 100 is refused', mm('99.7') === CRANK_RANGE_MESSAGE, String(mm('99.7')));
  check('above 220 is refused', mm('220.5') === CRANK_RANGE_MESSAGE);
  check('so are 17.25 and 1725', mm('17.25') === CRANK_RANGE_MESSAGE && mm('1725') === CRANK_RANGE_MESSAGE);
  check('and words, and nothing', mm('abc') === CRANK_RANGE_MESSAGE && mm('  ') === CRANK_RANGE_MESSAGE);
  check('whole millimetres print without a decimal', formatCrankLength(170) === '170 mm');
  check('half millimetres print one', formatCrankLength(172.5) === '172.5 mm');

  const known = { lengthMm: 172.5, reading: false, torqueBased: false };
  check('the line', describeCrankLength(known) === 'Crank length 172.5 mm', describeCrankLength(known));
  check('while reading', describeCrankLength({ ...known, lengthMm: undefined, reading: true }) === 'Reading crank length…');
  check('not known', describeCrankLength({ ...known, lengthMm: undefined }) === 'Crank length not known');
  check('the torque note only on torque meters',
    /does not depend on it$/.test(describeCrankLength({ ...known, torqueBased: true }))
    && !describeCrankLength(known).includes('torque'));

  check('a confirmed change adds nothing', describeCrankChange(170, 170) === '');
  check('a kept value says so', describeCrankChange(170, 172.5) === 'the meter kept 172.5 mm, not 170 mm',
    describeCrankChange(170, 172.5));
  check('no read-back', describeCrankChange(170, undefined) === NOT_CONFIRMED);
});

// ---- the Cycling Power Control Point --------------------------------------

suite('crank length over the Cycling Power Control Point', () => {
  check('request is 0x05', hex(encodeRequestCrankLength()) === '05');
  check('170 mm is 340 half-millimetres', hex(encodeSetCrankLength(170)) === '04 54 01', hex(encodeSetCrankLength(170)));
  check('172.5 mm is 345', hex(encodeSetCrankLength(172.5)) === '04 59 01', hex(encodeSetCrankLength(172.5)));
  const reply = parseCpsResponse(dv(0x20, 0x05, 0x01, ...u16(345)))!;
  check('a 345 answer is 172.5 mm', crankLengthOf(reply) === 172.5, String(crankLengthOf(reply)));
  check('a short answer has no length', crankLengthOf(parseCpsResponse(dv(0x20, 0x05, 0x01, 0x59))!) === undefined);
  check('a refusal has no length', crankLengthOf(parseCpsResponse(dv(0x20, 0x05, 0x04, ...u16(345)))!) === undefined);
});

/** A control point that never answers. */
const silentPoint = new CyclingPowerControlPoint({ write: async () => {} }, 200);
let at = performance.now();
const quick = await silentPoint.request(encodeRequestCrankLength(), 30);
const quickMs = performance.now() - at;
at = performance.now();
const slow = await silentPoint.request(encodeRequestCrankLength());
const slowMs = performance.now() - at;

suite('a crank length exchange waits only as long as asked', () => {
  check('its own short wait', quick === undefined && quickMs < 150, `${Math.round(quickMs)} ms`);
  check('the default wait is unchanged', slow === undefined && slowMs >= 190, `${Math.round(slowMs)} ms`);
});

// ---- a Bluetooth power meter ----------------------------------------------

/** A meter on fake GATT that keeps a crank length, as a real one would. */
function fakeMeter(id: string, options: {
  features?: number;
  controlPoint?: boolean;
  /** answer control-point writes; the default keeps `held` like a real meter */
  reply?: (written: Uint8Array) => DataView | undefined;
}) {
  const bt = new FakeBluetoothDevice(id, `Meter ${id}`);
  const cps = bt.service(SERVICE.cyclingPower);
  cps.add(CHARACTERISTIC.cyclingPowerMeasurement);
  if (options.features !== undefined) cps.add(CHARACTERISTIC.cyclingPowerFeature, dv(...u32le(options.features)));
  const state = { held: 345 };
  if (options.controlPoint !== false) {
    cps.add(CHARACTERISTIC.cyclingPowerControlPoint).onWrite = options.reply ?? ((w) => {
      if (w[0] === 0x04) { state.held = w[1] | (w[2] << 8); return dv(0x20, 0x04, 0x01); }
      if (w[0] === 0x05) return dv(0x20, 0x05, 0x01, ...u16(state.held));
      return dv(0x20, w[0], 0x02);
    });
  }
  const meter = new BlePowerMeter(bt as unknown as BluetoothDevice);
  meter.crankTimeoutMs = 80;
  const writes = () => (bt.characteristic(SERVICE.cyclingPower, CHARACTERISTIC.cyclingPowerControlPoint)?.writes ?? []).map(hex);
  return { bt, meter, state, writes };
}

const pedal = fakeMeter('pedal', { features: 1 << 12 });
await pedal.meter.connect();
const readAtConnect = await until(() => pedal.meter.crank?.lengthMm, (v) => v !== undefined);
const reportedAfterSet = await pedal.meter.crank!.set(170);
const writesAfterSet = pedal.writes();

const spider = fakeMeter('spider', { features: (1 << 12) | (1 << 16) });
await spider.meter.connect();
const plain = fakeMeter('plain', { features: 1 << 9 });
await plain.meter.connect();
const noPoint = fakeMeter('nopoint', { features: 1 << 12, controlPoint: false });
await noPoint.meter.connect();

const silent = fakeMeter('silent', { features: 1 << 12, reply: () => undefined });
// A wait well beyond the connection's own time, so "at once" is unmistakable.
silent.meter.crankTimeoutMs = 400;
const connectStart = performance.now();
await silent.meter.connect();
const connectMs = performance.now() - connectStart;
const readingAtFirst = silent.meter.crank!.reading;
await until(() => silent.meter.crank!.reading, (r) => !r, 2000);

const refusing = fakeMeter('refusing', {
  features: 1 << 12,
  reply: (w) => (w[0] === 0x05 ? dv(0x20, 0x05, 0x01, ...u16(345)) : dv(0x20, 0x04, 0x03)),
});
await refusing.meter.connect();
await until(() => refusing.meter.crank?.lengthMm, (v) => v !== undefined);
let refusal = '';
try { await refusing.meter.crank!.set(170); } catch (err) { refusal = (err as Error).message; }

suite('a Bluetooth power meter\'s crank length', () => {
  check('read on connect', readAtConnect === 172.5 && pedal.writes()[0] === '05', `${readAtConnect} ${pedal.writes().join(' | ')}`);
  check('a set writes, then reads back', writesAfterSet.slice(1).join(' | ') === '04 54 01 | 05', writesAfterSet.join(' | '));
  check('and returns what the meter holds', reportedAfterSet === 170 && pedal.meter.crank!.lengthMm === 170,
    String(reportedAfterSet));
  check('force-based by default', pedal.meter.crank!.torqueBased === false);
  check('bit 16 makes it torque-based', spider.meter.crank!.torqueBased === true);
  check('no bit 12, no crank length', plain.meter.crank === undefined);
  check('no control point, no crank length', noPoint.meter.crank === undefined && noPoint.meter.status === 'connected');
  check('a silent meter still connects at once', silent.meter.status === 'connected' && connectMs < 300,
    `${silent.meter.status} after ${Math.round(connectMs)} ms`);
  check('reading while the first read is out', readingAtFirst);
  check('then not known', silent.meter.crank!.lengthMm === undefined && !silent.meter.crank!.reading);
  check('a refusal rejects with the meter\'s reason', refusal === 'invalid parameter', refusal);
  check('and the previous length stays', refusing.meter.crank!.lengthMm === 172.5);
});

// A dropped link reads the length again.
pedal.state.held = 350;
pedal.bt.drop();
await until(() => pedal.meter.status, (st) => st === 'connected', 4000);
const reread = await until(() => pedal.meter.crank?.lengthMm, (v) => v === 175);

suite('a reconnect reads the crank length again', () => {
  check('it shows what the meter now holds', reread === 175, String(reread));
});

// ---- the session's rule -------------------------------------------------------

const trainerBt = new FakeBluetoothDevice('crank-trainer', 'Spin Trainer');
const ftms = trainerBt.service(SERVICE.fitnessMachine);
ftms.add(CHARACTERISTIC.indoorBikeData);
ftms.add(CHARACTERISTIC.fitnessMachineStatus);
ftms.add(CHARACTERISTIC.fitnessMachineControlPoint).onWrite = (written) => dv(
  0x80, written[0], 0x01, ...(written[0] === 0x13 && written[1] === 0x01 ? [...u16le(2000), ...u16le(3500)] : []),
);
ftms.add(CHARACTERISTIC.fitnessMachineFeature, dv(...u32le((1 << 1) | (1 << 14)), ...u32le((1 << 3) | (1 << 15))));
const hub = new DeviceHub();
const trainer = new FtmsTrainer(trainerBt as unknown as BluetoothDevice);
hub.register(trainer);
await trainer.connect();

/** Keeps a crank length, and never answers a zero, so one stays running. */
const both = fakeMeter('both', {
  features: (1 << 9) | (1 << 12),
  reply: (w) => {
    if (w[0] === 0x04) { both.state.held = w[1] | (w[2] << 8); return dv(0x20, 0x04, 0x01); }
    if (w[0] === 0x05) return dv(0x20, 0x05, 0x01, ...u16(both.state.held));
    return undefined;
  },
});
both.meter.zeroTimeoutMs = 400; // a little longer than the session's own 300
hub.register(both.meter);
await both.meter.connect();
await until(() => both.meter.crank?.lengthMm, (v) => v !== undefined);

const session = new Session(hub, undefined, undefined, { get: () => undefined, set: () => {} }, 300);
async function rejection(promise: Promise<unknown>): Promise<string> {
  try { await promise; return ''; } catch (err) { return (err as Error).message; }
}

const changed = await session.changeCrankLength(both.meter.id, '170');
const writesBeforeBad = both.writes().length;
const tooShort = await rejection(session.changeCrankLength(both.meter.id, '17.25'));
const badReachedMeter = both.writes().length !== writesBeforeBad;

session.start();
const whileRunning = await rejection(session.changeCrankLength(both.meter.id, '172.5'));
const runningReason = session.whyNoCrankChange;
session.pause();
const whilePaused = await rejection(session.changeCrankLength(both.meter.id, '172.5'));
session.finish();

const zeroing = session.zero(both.meter.id);
const zeroingReason = session.whyNoCrankChange;
const whileZeroing = await rejection(session.changeCrankLength(both.meter.id, '172.5'));
await zeroing;
await until(() => session.zeroing.phase, (p) => p !== 'zeroing', 2000);

await session.calibrate();
const spinDownReason = session.whyNoCrankChange;
const whileSpinning = await rejection(session.changeCrankLength(both.meter.id, '172.5'));
session.cancelCalibration();
const allowedAgain = session.whyNoCrankChange;

suite('the session changes a crank length only when the bike is still', () => {
  check('a change while idle', changed.sent === 170 && changed.reported === 170, JSON.stringify(changed));
  check('an out-of-range entry is refused', tooShort === CRANK_RANGE_MESSAGE, tooShort);
  check('and never reaches the meter', !badReachedMeter);
  check('refused while running', /Finish the ride first/.test(whileRunning) && runningReason === whileRunning,
    whileRunning || 'resolved');
  check('refused while paused', /Finish the ride first/.test(whilePaused), whilePaused || 'resolved');
  check('refused while a meter zeroes', /finish zeroing/.test(whileZeroing) && zeroingReason === whileZeroing,
    whileZeroing || 'resolved');
  check('refused during a spin-down', /trainer calibration/.test(whileSpinning) && spinDownReason === whileSpinning,
    whileSpinning || 'resolved');
  check('allowed again afterwards', allowedAgain === undefined, String(allowedAgain));
});

await trainer.disconnect();
await both.meter.disconnect();

// ---- the simulated meter ----------------------------------------------------

const sim = createMockRig().meter;
sim.crankDelayMs = 5;
/** What the meter reports for four ticks of a steady 200 W (one report),
 *  with its noise pinned to zero. */
const reportFor200W = () => {
  const realRandom = Math.random;
  Math.random = () => 0.5;
  try {
    const map = (sim as unknown as { map: (t: object) => { power?: number } | undefined }).map.bind(sim);
    let out: { power?: number } | undefined;
    for (let i = 0; i < 4; i++) out = map({ power: 200, cadence: 90, heartRate: 120, speed: 30, distance: 0 }) ?? out;
    return out?.power;
  } finally {
    Math.random = realRandom;
  }
};
const startLength = sim.crank.lengthMm;
const powerBefore = reportFor200W();
const simReported = await sim.crank.set(165);
const powerAfter = reportFor200W();

suite('the simulated meter has a crank length', () => {
  check('172.5 mm to start', startLength === 172.5, String(startLength));
  check('a change is reported back', simReported === 165 && sim.crank.lengthMm === 165, String(simReported));
  check('force-based, so no torque note', sim.crank.torqueBased === false);
  check('its power is unchanged by it', powerBefore !== undefined && powerBefore === powerAfter,
    `${powerBefore} → ${powerAfter}`);
});

// ---- the Devices row -------------------------------------------------------------

const { DevicesView } = await import('../src/ui/devices-view');
const { hub: appHub } = await import('../src/devices/hub');
const { mock } = await import('../src/devices/setup');
const { session: appSession } = await import('../src/session/session');
new DevicesView();
mock.meter.crankDelayMs = 20;
appHub.register(mock.meter);
const meterRow = () => [...document.querySelectorAll<HTMLElement>('.device-row')]
  .find((r) => r.querySelector('.name')?.textContent === 'Simulated power meter')!;
const crankLine = () => {
  const root = meterRow().querySelector<HTMLElement>('.crank')!;
  const [change, save] = [...root.querySelectorAll<HTMLButtonElement>('button')];
  const input = root.querySelector<HTMLInputElement>('input')!;
  return {
    hidden: root.hidden,
    text: root.querySelector('.calibration-text')!.textContent ?? '',
    editing: !input.hidden,
    changeDisabled: change.disabled,
    failed: root.classList.contains('calibration-error'),
    change: () => change.click(),
    save: (value: string) => { input.value = value; save.click(); },
  };
};
const beforeConnect = crankLine();
await mock.meter.connect();
const shown = await until(crankLine, (c) => !c.hidden);
crankLine().change();
const editing = crankLine();
crankLine().save('1725');
const outOfRange = await until(crankLine, (c) => c.failed);
const lengthAfterBad = mock.meter.crank.lengthMm;
crankLine().save('170');
const saved = await until(crankLine, (c) => !c.editing);
appSession.start();
const riding = await until(crankLine, (c) => c.changeDisabled);
appSession.finish();
await mock.meter.disconnect();
const gone = await until(crankLine, (c) => c.hidden);

suite('the simulated meter\'s row shows its crank length', () => {
  check('hidden before it connects', beforeConnect.hidden);
  check('shown once connected', !shown.hidden && shown.text === 'Crank length 172.5 mm', shown.text);
  check('Change opens the field', editing.editing);
  check('out of range: refused, field still open, length unchanged',
    outOfRange.editing && outOfRange.text === `Crank length 172.5 mm · ${CRANK_RANGE_MESSAGE}`, outOfRange.text);
  check('nothing was sent for it', lengthAfterBad === 172.5, String(lengthAfterBad));
  check('saving 170 shows 170 mm', saved.text === 'Crank length 170 mm' && !saved.failed, saved.text);
  check('Change is disabled while a ride runs', riding.changeDisabled
    && riding.text === 'Crank length 170 mm · Finish the ride first to change it', riding.text);
  check('hidden again when disconnected', gone.hidden);
});

for (const m of [pedal, spider, plain, noPoint, silent, refusing]) await m.meter.disconnect();
report();
