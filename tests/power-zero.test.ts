import { setupDom } from './dom-setup';
setupDom();

const {
  CPS_OPCODE, CyclingPowerControlPoint, MAKER_ERROR, WRONG_POSITION, encodeOffsetCompensation,
  failureReason, offsetOf, parseCpsResponse,
} = await import('../src/devices/ble/cps-control');
const { BlePowerMeter } = await import('../src/devices/ble/sensors');
const { CHARACTERISTIC, SERVICE } = await import('../src/devices/ble/uuids');
const { FakeBluetoothDevice, u16le, u32le } = await import('./fake-gatt');
const { createMockRig } = await import('../src/devices/mock');
const { forgetDevice, lastZero, rememberZero } = await import('../src/devices/ble/pair');
const { createZeroMemory } = await import('../src/devices/zero-memory');
const { DeviceHub } = await import('../src/devices/hub');
const { Session } = await import('../src/session/session');
const { FtmsTrainer } = await import('../src/devices/ble/ftms');
const {
  METER_DISCONNECTED, NO_ANSWER, ZERO_IDLE, describeZero, zeroReduce, zeroedToday,
} = await import('../src/session/power-zero');
const { check, report, suite, until } = await import('./harness');
type ZeroEvent = import('../src/session/power-zero').ZeroEvent;
type ZeroState = import('../src/session/power-zero').ZeroState;

const dv = (...bytes: number[]) => new DataView(Uint8Array.from(bytes).buffer);
const hex = (b: Uint8Array) => [...b].map((x) => x.toString(16).padStart(2, '0')).join(' ');
const i16 = (v: number) => [v & 0xff, (v >> 8) & 0xff];
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// ---- the rules --------------------------------------------------------------

const play = (...events: ZeroEvent[]): ZeroState => events.reduce(zeroReduce, ZERO_IDLE);
const asked: ZeroEvent = { type: 'requested', deviceId: 'm' };

suite('zeroing rules', () => {
  check('a request starts it', play(asked).phase === 'zeroing');
  check('a second request while zeroing changes nothing',
    JSON.stringify(play(asked, { type: 'requested', deviceId: 'other' })) === '{"phase":"zeroing","deviceId":"m"}');
  const first = play(asked, { type: 'answered', offset: 412 });
  check('first zero: the offset, nothing to compare', describeZero(first) === 'Zeroed · offset 412', describeZero(first));
  const again = play(asked, { type: 'answered', offset: 412, previous: 405 });
  check('the change since last', describeZero(again) === 'Zeroed · offset 412 (was 405, +7)', describeZero(again));
  const down = play(asked, { type: 'answered', offset: -37, previous: -30 });
  check('a negative offset and change', describeZero(down) === 'Zeroed · offset -37 (was -30, -7)', describeZero(down));
  const bare = play(asked, { type: 'answered', previous: 405 });
  check('no offset: success without numbers', describeZero(bare) === 'Zeroed', describeZero(bare));
  check('a refusal gives its reason', describeZero(play(asked, { type: 'refused', reason: 'not supported' }))
    === 'Zeroing failed: not supported. Try again.');
  check('no answer', describeZero(play(asked, { type: 'timeout' })).includes(NO_ANSWER));
  check('a disconnect', describeZero(play(asked, { type: 'disconnected' })).includes(METER_DISCONNECTED));
  const late = play(asked, { type: 'timeout' }, { type: 'answered', offset: 1 });
  check('a late answer cannot overturn a failure', late.phase === 'failed', late.phase);
  check('dismiss clears a result', play(asked, { type: 'timeout' }, { type: 'dismissed' }).phase === 'idle');
  check('dismiss does not stop a zero', play(asked, { type: 'dismissed' }).phase === 'zeroing');

  // Local midnight, whatever the time zone the suite runs in.
  const evening = new Date(2026, 11, 20, 23, 50).getTime();
  const morning = new Date(2026, 11, 21, 0, 10);
  check('zeroed this evening counts today', zeroedToday({ at: evening }, new Date(2026, 11, 20, 23, 59)));
  check('but not after local midnight', !zeroedToday({ at: evening }, morning));
  check('never zeroed is not today', !zeroedToday(undefined, morning));
});

// ---- the Cycling Power Control Point --------------------------------------

suite('offset compensation over the Cycling Power Control Point', () => {
  check('standard request is 0x0C', hex(encodeOffsetCompensation(false)) === '0c');
  check('enhanced request is 0x10', hex(encodeOffsetCompensation(true)) === '10');

  const positive = parseCpsResponse(dv(0x20, 0x0c, 0x01, ...i16(412)))!;
  check('a success response', positive.ok && positive.requestOpcode === CPS_OPCODE.startOffsetCompensation);
  check('its offset', offsetOf(positive) === 412, String(offsetOf(positive)));
  const negative = parseCpsResponse(dv(0x20, 0x0c, 0x01, ...i16(-37)))!;
  check('the standard offset is signed', offsetOf(negative) === -37, String(offsetOf(negative)));
  const bare = parseCpsResponse(dv(0x20, 0x0c, 0x01))!;
  check('no parameters, no offset', bare.ok && offsetOf(bare) === undefined);
  const unavailable = parseCpsResponse(dv(0x20, 0x0c, 0x01, 0xff, 0xff))!;
  check('0xFFFF is "not available"', offsetOf(unavailable) === undefined);

  // Enhanced: UINT16 value, company id, length, data.
  const enhanced = parseCpsResponse(dv(0x20, 0x10, 0x01, ...i16(40000), 0x59, 0x00, 0x01, 0xaa))!;
  check('the enhanced offset is unsigned', offsetOf(enhanced) === 40000, String(offsetOf(enhanced)));

  const texts = [0x02, 0x03, 0x04].map((r) => parseCpsResponse(dv(0x20, 0x0c, r))!);
  check('result codes read in words', texts.map((t) => t.text).join(' | ')
    === 'not supported | invalid parameter | operation failed', texts.map((t) => t.text).join(' | '));
  check('a failure has no offset', offsetOf(texts[2]) === undefined);
  check('an unknown result names its code', parseCpsResponse(dv(0x20, 0x0c, 0x07))!.text === 'result 0x7');
  check('a standard failure gives the result', failureReason(texts[2]) === 'operation failed');

  const position = parseCpsResponse(dv(0x20, 0x10, 0x04, 0x01))!;
  check('enhanced 0x01: wrong crank position', failureReason(position) === WRONG_POSITION);
  const maker = parseCpsResponse(dv(0x20, 0x10, 0x04, 0xff, 0x59, 0x00, 0x00))!;
  check('enhanced 0xFF: the maker\'s own error', failureReason(maker) === MAKER_ERROR);
  const codeless = parseCpsResponse(dv(0x20, 0x10, 0x04))!;
  check('enhanced with no code: plain failure', failureReason(codeless) === 'operation failed');

  check('anything else is not a response', parseCpsResponse(dv(0x80, 0x0c, 0x01)) === undefined
    && parseCpsResponse(dv(0x20, 0x0c)) === undefined);
});

/** A meter's control point that answers each write after a delay, and counts
 *  how many writes are outstanding at once. */
class FakeMeterIo {
  writes: string[] = [];
  inflight = 0;
  maxInflight = 0;
  fail = false;
  answer: ((bytes: Uint8Array) => DataView | undefined) | undefined;
  point!: InstanceType<typeof CyclingPowerControlPoint>;
  async write(bytes: Uint8Array): Promise<void> {
    if (this.fail) throw new Error('GATT write failed');
    this.writes.push(hex(bytes));
    this.inflight++;
    this.maxInflight = Math.max(this.maxInflight, this.inflight);
    const reply = this.answer?.(bytes);
    setTimeout(() => {
      this.inflight--;
      if (reply) this.point.onIndication(reply);
    }, 15);
  }
}

const io = new FakeMeterIo();
io.answer = (bytes) => dv(0x20, bytes[0], 0x01, ...i16(bytes[0]));
const point = new CyclingPowerControlPoint(io, 200);
io.point = point;
const [first, second] = await Promise.all([
  point.request(encodeOffsetCompensation(false)),
  point.request(encodeOffsetCompensation(true)),
]);

const silentIo = new FakeMeterIo();
const silentPoint = new CyclingPowerControlPoint(silentIo, 40);
silentIo.point = silentPoint;
const unanswered = await silentPoint.request(encodeOffsetCompensation(false));

const brokenIo = new FakeMeterIo();
brokenIo.answer = (bytes) => dv(0x20, bytes[0], 0x01);
const brokenPoint = new CyclingPowerControlPoint(brokenIo, 200);
brokenIo.point = brokenPoint;
brokenIo.fail = true;
let writeError = '';
try { await brokenPoint.request(encodeOffsetCompensation(false)); } catch (err) { writeError = (err as Error).message; }
brokenIo.fail = false;
const afterFailure = await brokenPoint.request(encodeOffsetCompensation(false));

suite('the meter\'s control point takes one exchange at a time', () => {
  check('never two writes outstanding', io.maxInflight === 1, String(io.maxInflight));
  check('in the order asked for', io.writes.join(' | ') === '0c | 10', io.writes.join(' | '));
  check('each answer reaches its own request',
    first?.requestOpcode === 0x0c && second?.requestOpcode === 0x10);
  check('a meter that never answers resolves empty', unanswered === undefined);
  check('a failed write rejects', /write failed/.test(writeError), writeError);
  check('and does not jam the queue', afterFailure?.ok === true);
});

// ---- a Bluetooth power meter ----------------------------------------------

/** A meter on fake GATT. `features` is the Cycling Power Feature word, or
 *  undefined for none; `reply` answers control-point writes. */
function fakeMeter(id: string, options: {
  features?: number;
  controlPoint?: boolean;
  reply?: (written: Uint8Array) => DataView | undefined;
}) {
  const bt = new FakeBluetoothDevice(id, `Meter ${id}`);
  const cps = bt.service(SERVICE.cyclingPower);
  cps.add(CHARACTERISTIC.cyclingPowerMeasurement);
  if (options.features !== undefined) cps.add(CHARACTERISTIC.cyclingPowerFeature, dv(...u32le(options.features)));
  if (options.controlPoint !== false) {
    cps.add(CHARACTERISTIC.cyclingPowerControlPoint).onWrite = options.reply
      ?? ((written) => dv(0x20, written[0], 0x01, ...i16(412)));
  }
  const meter = new BlePowerMeter(bt as unknown as BluetoothDevice);
  const control = () => bt.characteristic(SERVICE.cyclingPower, CHARACTERISTIC.cyclingPowerControlPoint)!;
  return { bt, meter, control };
}

const standard = fakeMeter('standard', { features: 1 << 9 });
await standard.meter.connect();
const standardAnswer = await standard.meter.zero!.start();

const enhancedMeter = fakeMeter('enhanced', { features: 1 << 19 });
await enhancedMeter.meter.connect();
await enhancedMeter.meter.zero!.start();

const both = fakeMeter('both', { features: (1 << 9) | (1 << 19) });
await both.meter.connect();
await both.meter.zero!.start();

const unadvertised = fakeMeter('plain', { features: 0 });
await unadvertised.meter.connect();
const noFeature = fakeMeter('nofeature', {});
await noFeature.meter.connect();
const noPoint = fakeMeter('nopoint', { features: 1 << 9, controlPoint: false });
await noPoint.meter.connect();

const refusing = fakeMeter('refusing', {
  features: 1 << 19,
  reply: (written) => dv(0x20, written[0], 0x04, 0x01),
});
await refusing.meter.connect();
let refusal = '';
try { await refusing.meter.zero!.start(); } catch (err) { refusal = (err as Error).message; }

suite('a Bluetooth power meter offers zeroing only when it can', () => {
  check('a bit-9 meter writes 0x0C', standard.control().writes.map(hex).join(' | ') === '0c',
    standard.control().writes.map(hex).join(' | '));
  check('and hands back the offset', standardAnswer.offset === 412, JSON.stringify(standardAnswer));
  check('indications were on before the write', standard.control().notifying);
  check('a bit-19 meter writes 0x10', enhancedMeter.control().writes.map(hex).join(' | ') === '10');
  check('both bits: the enhanced form', both.control().writes.map(hex).join(' | ') === '10');
  check('no bit, no zero', unadvertised.meter.zero === undefined);
  check('no readable feature, no zero', noFeature.meter.zero === undefined);
  check('no control point, no zero', noPoint.meter.zero === undefined && noPoint.meter.status === 'connected');
  check('a refusal rejects with the meter\'s reason', refusal === WRONG_POSITION, refusal);
});

// A dropped link comes back on its own; the control point must not answer twice.
standard.bt.drop();
await until(() => standard.meter.status, (s) => s === 'connected', 4000);
const afterReconnect = await standard.meter.zero!.start();

suite('a reconnected meter still zeroes, once', () => {
  check('it reconnected', standard.meter.status === 'connected', standard.meter.status);
  check('one listener on the control point', standard.control().listenerCount === 1,
    String(standard.control().listenerCount));
  check('the zero still works', afterReconnect.offset === 412, JSON.stringify(afterReconnect));
});

// ---- the simulated meter ----------------------------------------------------

const sim = createMockRig().meter;
sim.zeroDelayMs = 5;
const simOffsets: (number | undefined)[] = [];
for (let i = 0; i < 20; i++) simOffsets.push((await sim.zero.start()).offset);

suite('the simulated meter zeroes with a made-up offset', () => {
  check('always near 512', simOffsets.every((o) => o !== undefined && o >= 508 && o <= 516), simOffsets.join(' '));
  check('and not always the same', new Set(simOffsets).size > 1, simOffsets.join(' '));
});

// ---- the remembered zero -----------------------------------------------------

const KNOWN_KEY = 'cycle-indoors.ble-known.v1';
localStorage.setItem(KNOWN_KEY, JSON.stringify([
  { id: 'meter-a', name: 'Meter A', kind: 'power' },
  { id: 'meter-b', name: 'Meter B', kind: 'power', zero: { at: 5, offset: 300 } },
]));
rememberZero('ble:meter-a', { at: 1000, offset: 405 });
const storedA = lastZero('ble:meter-a');
const storedB = lastZero('ble:meter-b');
rememberZero('mock-meter', { at: 1000, offset: 512 });
const storedAfterMock = localStorage.getItem(KNOWN_KEY)!;
forgetDevice('meter-a');
const memory = createZeroMemory();
memory.set('mock-meter', { at: 2000, offset: 510 });
memory.set('ble:meter-b', { at: 2000, offset: 301 });
const memoryStored = localStorage.getItem(KNOWN_KEY)!;

suite('a meter\'s last zero is kept in its known-device record', () => {
  check('read back by its hub id', storedA?.offset === 405 && storedA.at === 1000, JSON.stringify(storedA));
  check('another meter keeps its own', storedB?.offset === 300);
  check('the simulated meter never reaches localStorage', !storedAfterMock.includes('mock-meter'), storedAfterMock);
  check('Forget drops it', lastZero('ble:meter-a') === undefined);
  check('the default memory keeps a simulated zero in memory', memory.get('mock-meter')?.offset === 510
    && !memoryStored.includes('mock-meter'), memoryStored);
  check('and a Bluetooth one in the record', lastZero('ble:meter-b')?.offset === 301
    && memory.get('ble:meter-b')?.offset === 301);
});
localStorage.removeItem(KNOWN_KEY);

// ---- the session runs a zero -------------------------------------------------

type Remembered = { at: number; offset?: number };
const remembered = new Map<string, Remembered>();
const memoryStub = { get: (id: string) => remembered.get(id), set: (id: string, z: Remembered) => { remembered.set(id, z); } };
const ZERO_TIMEOUT = 120;

/** A trainer that can spin down, as in the calibration suite. */
const trainerBt = new FakeBluetoothDevice('zero-trainer', 'Spin Trainer');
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

const good = fakeMeter('good', { features: 1 << 9 });
let goodOffset = 405;
good.bt.service(SERVICE.cyclingPower).characteristics.get(good.control().uuid)!.onWrite =
  (written) => dv(0x20, written[0], 0x01, ...i16(goodOffset));
const wrong = fakeMeter('wrong', { features: 1 << 19, reply: (w) => dv(0x20, w[0], 0x04, 0x01) });
const mute = fakeMeter('mute', { features: 1 << 9, reply: () => undefined });
// Longer than the session waits, as on the bike, so a late answer still reaches the session.
mute.meter.zeroTimeoutMs = ZERO_TIMEOUT + 150;
for (const m of [good, wrong, mute]) { hub.register(m.meter); await m.meter.connect(); }

const session = new Session(hub, undefined, undefined, memoryStub, ZERO_TIMEOUT);
const settled = () => until(() => session.zeroing.phase, (p) => p !== 'zeroing', 2000);
async function rejection(promise: Promise<unknown>): Promise<string> {
  try { await promise; return ''; } catch (err) { return (err as Error).message; }
}

// success, twice: the second shows the change
await session.zero(good.meter.id);
await settled();
const firstZero = session.zeroing;
const firstRemembered = remembered.get(good.meter.id);
session.dismissZero();
goodOffset = 412;
await session.zero(good.meter.id);
await settled();
const secondZero = session.zeroing;

// the meter refuses
await session.zero(wrong.meter.id);
await settled();
const refusedZero = session.zeroing;
const refusedRemembered = remembered.has(wrong.meter.id);

// no answer; Start is refused meanwhile, and so is a spin-down
const messages: string[] = [];
session.on('message', (m) => messages.push(m));
const silentZero = session.zero(mute.meter.id);
const busyPhase = session.zeroing.phase;
const otherRow = session.whyNoZero;
session.start();
const stateMidZero = session.state;
const spinDownMidZero = await rejection(session.calibrate());
const calibrateReason = session.whyNoCalibration;
await silentZero;
await settled();
const timedOut = session.zeroing;
session.start();
const startsAfterwards = session.state;
session.pause();
const whilePaused = await rejection(session.zero(good.meter.id));
session.start();
const whileRunning = await rejection(session.zero(good.meter.id));
session.finish();

// a late answer after the timeout is ignored and not remembered
const lateCharacteristic = mute.control();
lateCharacteristic.onWrite = () => { setTimeout(() => lateCharacteristic.notify(dv(0x20, 0x0c, 0x01, ...i16(9))), ZERO_TIMEOUT + 80); return undefined; };
await session.zero(mute.meter.id);
await settled();
await wait(ZERO_TIMEOUT + 150);
const afterLate = session.zeroing;
const lateRemembered = remembered.has(mute.meter.id);

// the meter drops mid-zero
lateCharacteristic.onWrite = () => undefined;
const dropping = session.zero(mute.meter.id);
mute.bt.drop();
await dropping;
await settled();
const dropped = session.zeroing;
await until(() => mute.meter.status, (st) => st === 'connected', 4000);

// a spin-down blocks zeroing
await session.calibrate();
const duringSpinDown = session.whyNoZero;
const zeroDuringSpinDown = await rejection(session.zero(good.meter.id));
session.cancelCalibration();

suite('the session zeroes a meter', () => {
  check('first zero succeeds with the offset', firstZero.phase === 'succeeded'
    && firstZero.offset === 405 && firstZero.previous === undefined, JSON.stringify(firstZero));
  check('and is remembered', firstRemembered?.offset === 405 && typeof firstRemembered.at === 'number');
  check('the next one shows the change', describeZero(secondZero) === 'Zeroed · offset 412 (was 405, +7)',
    describeZero(secondZero));
  check('a refusal gives the meter\'s reason', describeZero(refusedZero).includes(WRONG_POSITION),
    describeZero(refusedZero));
  check('a refusal is not remembered', !refusedRemembered);
  check('a silent meter is zeroing until the timeout', busyPhase === 'zeroing');
  check('another meter cannot start meanwhile', otherRow === 'Another power meter is zeroing', otherRow);
  check('Start is refused mid-zero', stateMidZero === 'idle', stateMidZero);
  check('and says why', messages.some((m) => /power meter is zeroing/.test(m)), messages.join(' | '));
  check('a spin-down is refused mid-zero', /finish zeroing/.test(spinDownMidZero), spinDownMidZero || 'resolved');
  check('and the Calibrate button says why', calibrateReason === 'Wait for the power meter to finish zeroing');
  check('no answer ends it as failed', timedOut.phase === 'failed' && describeZero(timedOut).includes(NO_ANSWER),
    JSON.stringify(timedOut));
  check('Start works again afterwards', startsAfterwards === 'running', startsAfterwards);
  check('refused while paused', /Finish the ride first/.test(whilePaused), whilePaused || 'resolved');
  check('refused while running', /Finish the ride first/.test(whileRunning), whileRunning || 'resolved');
  check('a late answer leaves the failure', afterLate.phase === 'failed', JSON.stringify(afterLate));
  check('and remembers nothing', !lateRemembered);
  check('a disconnect ends it as failed', dropped.phase === 'failed'
    && describeZero(dropped).includes(METER_DISCONNECTED), JSON.stringify(dropped));
  check('a spin-down blocks zeroing', duringSpinDown === 'Wait for the trainer calibration to end', duringSpinDown);
  check('and the zero is refused', /trainer calibration/.test(zeroDuringSpinDown), zeroDuringSpinDown || 'resolved');
});

await trainer.disconnect();
for (const m of [good, wrong, mute]) await m.meter.disconnect();

// ---- the Devices row -------------------------------------------------------------

const { DevicesView } = await import('../src/ui/devices-view');
const { hub: appHub } = await import('../src/devices/hub');
const { mock } = await import('../src/devices/setup');
const { session: appSession } = await import('../src/session/session');
new DevicesView();
mock.meter.zeroDelayMs = 30;
appHub.register(mock.meter);
const meterRow = () => [...document.querySelectorAll<HTMLElement>('.device-row')]
  .find((r) => r.querySelector('.name')?.textContent === 'Simulated power meter')!;
const zeroLine = () => {
  const root = meterRow().querySelector<HTMLElement>('.zero')!;
  const button = root.querySelector<HTMLButtonElement>('button')!;
  return { hidden: root.hidden, button: button.textContent, disabled: button.disabled, text: root.querySelector('.calibration-text')!.textContent, click: () => button.click() };
};
const notConnected = zeroLine();
await mock.meter.connect();
const ready = await until(zeroLine, (z) => !z.hidden);
appSession.start();
const riding = await until(zeroLine, (z) => z.disabled);
appSession.finish();
const finished = await until(zeroLine, (z) => !z.disabled);
zeroLine().click();
const working = zeroLine();
const result = await until(zeroLine, (z) => z.button === 'Dismiss');
zeroLine().click();
const dismissed = await until(zeroLine, (z) => z.button === 'Zero');
await mock.meter.disconnect();
const gone = await until(zeroLine, (z) => z.hidden);

suite('the simulated meter\'s row offers Zero', () => {
  check('hidden while not connected', notConnected.hidden);
  check('shown once connected', !ready.hidden && ready.button === 'Zero', JSON.stringify(ready));
  check('with the hint before any zero', ready.text === 'Not zeroed today', ready.text ?? '');
  check('disabled while a ride runs', riding.disabled && riding.text === 'Finish the ride first to zero',
    JSON.stringify(riding));
  check('enabled again once finished', !finished.disabled, JSON.stringify(finished));
  check('busy while zeroing', working.button === 'Zeroing…' && working.disabled, JSON.stringify(working));
  check('then the result', /^Zeroed · offset \d+$/.test(result.text ?? ''), result.text ?? '');
  check('dismissed, no hint: zeroed today', dismissed.text === '', JSON.stringify(dismissed));
  check('hidden again when disconnected', gone.hidden);
});

for (const m of [standard, enhancedMeter, both, unadvertised, noFeature, noPoint, refusing]) await m.meter.disconnect();
await wait(0);
report();
