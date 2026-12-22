// The laptop's end of the phone remote, on a real session and a fake clock:
// what a command may do, what is dropped, and that the ride never depends on it.
import { mock } from 'node:test';
import { setupDom } from './dom-setup';
const dom = setupDom();

const { Emitter } = await import('../src/core/pubsub');
const { DeviceHub } = await import('../src/devices/hub');
const { Session } = await import('../src/session/session');
const { settings } = await import('../src/core/settings');
const { courseStore } = await import('../src/activity/course-store');
const { parseZwo } = await import('../src/workout/zwo');
const { Link } = await import('../src/remote/link');
const { RemoteHost, applyCommand, remoteState } = await import('../src/remote/host');
const { CLOSE_DISCONNECTED, CLOSE_REPLACED, MAX_COMMAND_AGE_MS, newCode, parseState } = await import('../src/remote/protocol');
const { check, report, suite } = await import('./harness');
import type { Device, DeviceStatus, Telemetry } from '../src/devices/types';
import type { LinkOptions } from '../src/remote/link';

const before = { ...settings.current };
courseStore.unload();
settings.patch({ ftp: 200, virtualShifting: true, chainringTeeth: 50, sprocketTeeth: 17 });

mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: 1_000_000 });

class Socket extends dom.window.EventTarget {
  readyState = 0;
  sent: string[] = [];
  closedWith: number | undefined;
  constructor(readonly url: string, readonly protocols: string[]) { super(); }
  /** the network died without a word */
  dead = false;
  send(text: string): void {
    this.sent.push(text);
    if (text === 'ping' && !this.dead) setTimeout(() => this.say('pong'), 40);
  }
  close(code?: number): void { this.closedWith = code; this.readyState = 2; }
  accept(): void { this.readyState = 1; this.dispatchEvent(new dom.window.Event('open')); }
  say(data: string): void { this.dispatchEvent(new dom.window.MessageEvent('message', { data })); }
  drop(code = 1006): void { this.readyState = 3; this.dispatchEvent(new dom.window.CloseEvent('close', { code })); }
}
const sockets: Socket[] = [];
const newest = () => sockets[sockets.length - 1];
const open = (url: string, protocols: string[]) => {
  const socket = new Socket(url, protocols);
  sockets.push(socket);
  return socket as unknown as WebSocket;
};

/** In small steps: node's mock starts a timer set mid-tick from the tick's end. */
const pass = (ms: number) => { for (let t = 0; t < ms; t += 250) mock.timers.tick(250); };

suite('a connection', () => {
  const heard: string[] = [];
  const link = new Link({ url: 'https://remote.example/', role: 'phone', code: newCode(), onMessage: (t) => heard.push(t), onStatus: () => {}, open });
  link.start();
  check('is a websocket to the room, the code not in its address',
    newest().url === 'wss://remote.example/v1/room' && newest().protocols[1].startsWith('phone.'), newest().url);
  check('nothing is sent or kept before it opens', !link.send('early'));
  newest().accept();
  check('and the early message never goes', newest().sent.length === 0 && link.send('now'));
  newest().drop();
  check('lost: offline', link.status === 'offline');
  mock.timers.tick(500);
  check('tries again after half a second', sockets.length === 2);
  newest().drop();
  mock.timers.tick(500);
  check('then waits longer', sockets.length === 2);
  dom.window.dispatchEvent(new dom.window.Event('online'));
  check('but not once the network is back', sockets.length === 3);
  newest().accept();
  pass(60_000);
  check('answered pings keep it, and are not messages', link.status === 'open' && newest().sent.at(-1) === 'ping' && heard.length === 0);
  newest().dead = true;
  pass(15_250);
  check('an unanswered one ends a dead connection', link.status !== 'open', link.status);
  pass(500);
  newest().accept();
  const count = sockets.length;
  newest().drop(CLOSE_REPLACED);
  mock.timers.tick(60_000);
  check('replaced: stays away', link.status === 'replaced' && sockets.length === count);
  link.start();
  newest().accept();
  newest().drop(CLOSE_DISCONNECTED);
  mock.timers.tick(60_000);
  check('disconnected: stays away', link.status === 'disconnected' && sockets.length === count + 1);
});

/** commands the trainer was given */
let orders = 0;
const bus = new Emitter<{ data: Telemetry; status: DeviceStatus }>();
const trainer: Device = {
  id: 'remote-trainer', label: 'T', roles: ['trainer', 'power', 'cadence', 'speed'], transport: 'mock',
  status: 'connected', connect: async () => {}, disconnect: async () => {},
  onTelemetry: (h) => bus.on('data', h), onStatus: (h) => bus.on('status', h),
  control: { setTargetPower: async () => { orders++; }, setSimulation: async () => { orders++; } },
};
const hub = new DeviceHub();
hub.register(trainer);
const session = new Session(hub, undefined, () => Date.now());
const ride = (seconds: number) => {
  for (let s = 0; s < seconds; s += 0.25) {
    mock.timers.tick(250);
    bus.emit('data', { power: 200, cadence: 90, speed: 30 });
    session.advance();
  }
};
const gear = () => session.snapshot.gear?.number;
const bias = () => Math.round(session.snapshot.ergBias * 100);

suite('commands that fit the ride', () => {
  applyCommand(session, 'pause'); applyCommand(session, 'lap'); applyCommand(session, 'finish');
  check('idle: pause, lap and finish do nothing', session.snapshot.state === 'idle');
  applyCommand(session, 'start');
  check('start', session.snapshot.state === 'running');
  ride(3);
  applyCommand(session, 'gear+'); applyCommand(session, 'gear+'); applyCommand(session, 'gear-');
  check('gears', gear() === 18, String(gear()));
  applyCommand(session, 'bias+');
  check('bias does nothing on a gradient', bias() === 100);
  applyCommand(session, 'lap');
  check('lap', session.snapshot.laps.length === 1);
  applyCommand(session, 'pause'); applyCommand(session, 'pause');
  check('pause twice is paused', session.snapshot.state === 'paused');
  applyCommand(session, 'start');
  session.setFreeTarget('power');
  applyCommand(session, 'gear+');
  session.setFreeTarget('grade');
  check('a shift while watts are held does nothing', gear() === 18);
  session.finish();
  session.loadWorkout(parseZwo('<workout_file><name>E</name><workout><SteadyState Duration="600" Power="1.0"/></workout></workout_file>', { ftp: 200 }));
  applyCommand(session, 'start');
  ride(1);
  applyCommand(session, 'gear+'); applyCommand(session, 'bias-');
  check('ERG: bias, not gears', bias() === 99, String(bias()));
  session.setBlockOverride(250);
  applyCommand(session, 'bias-');
  check('but not over typed watts', bias() === 99);
  session.setBlockOverride(undefined);
  applyCommand(session, 'finish');
  check('finish', session.snapshot.state === 'finished');
  applyCommand(session, 'start');
  check('start never replaces a finished ride', session.snapshot.state === 'finished');
});

const workout = (blocks: string) => parseZwo(`<workout_file><name>W</name><workout>${blocks}</workout></workout_file>`, { ftp: 200 });
const steady = (seconds: number, power: number) => `<SteadyState Duration="${seconds}" Power="${power}"/>`;
const shown = () => remoteState(session.snapshot, 0);

suite('ERG and Free', () => {
  check('finished: neither', shown().mode === null && shown().blockEnd === null);
  applyCommand(session, 'free');
  check('and a tap does nothing', session.snapshot.mode === 'erg');
  session.loadWorkout(undefined);
  session.reset();
  session.start();
  applyCommand(session, 'free');
  check('no workout: the same', shown().mode === null && shown().blockEnd === null && session.snapshot.mode === 'erg');
  session.finish();

  session.loadWorkout(workout(`${steady(20, 1)}${steady(20, 0.5)}<FreeRide Duration="20"/>`));
  session.reset();
  session.setErgBias(1);
  session.start();
  ride(5);
  check('in a block: its mode and end', shown().mode === 'erg' && shown().blockEnd === 20);
  applyCommand(session, 'free');
  check('Free', shown().mode === 'free' && session.snapshot.effectiveMode === 'free' && shown().blockEnd === 20);
  ride(2);
  let count = orders;
  applyCommand(session, 'free');
  ride(2);
  check('twice is no second order to the trainer', shown().mode === 'free' && orders === count, String(orders - count));
  ride(16);
  check('the clock ran on, and Free lasts into the next block', session.snapshot.elapsed > 20 && shown().mode === 'free' && shown().blockEnd === 40);
  applyCommand(session, 'erg');
  check('ERG holds the block the clock is in now', shown().mode === 'erg' && session.snapshot.targetPower === 100);
  ride(2);
  count = orders;
  applyCommand(session, 'erg');
  ride(2);
  check('nor is ERG twice', orders === count, String(orders - count));
  session.skipToNextBlock();
  check('a FreeRide block leaves the choice at ERG', shown().mode === 'erg' && session.snapshot.effectiveMode === 'free' && shown().blockEnd === 60);
  session.pause();
  check('paused, the block still has its end', shown().blockEnd === 60);
  session.start();
  ride(25);
  applyCommand(session, 'free');
  check('past the workout: neither', session.snapshot.workoutComplete && shown().mode === null && shown().blockEnd === null && session.snapshot.mode === 'erg');
  session.finish();
  session.loadWorkout(undefined);
});

const saved = new Map<string, string>();
const storage = {
  getItem: (k: string) => saved.get(k) ?? null,
  setItem: (k: string, v: string) => { saved.set(k, v); },
  removeItem: (k: string) => { saved.delete(k); },
};
const makeLink = (o: LinkOptions) => new Link({ ...o, open });
const options = { session, url: 'https://remote.example', page: 'https://app.example/cycle-indoors/', storage, makeLink };

suite('the laptop\'s end', () => {
  const none = sockets.length;
  const host = new RemoteHost(options);
  check('connects to nothing until asked', sockets.length === none && host.address === undefined);
  host.start();
  const link = host.address!;
  check('the link is beside the app, the code in its fragment', /^https:\/\/app\.example\/cycle-indoors\/remote\.html#[\w-]{22}$/.test(link), link);
  newest().accept();
  newest().say('{"peer":false}');
  session.reset();
  session.setMode('free');
  session.start();
  ride(2);
  check('alone, it sends nothing', newest().sent.every((t) => t === 'ping'));
  newest().say('{"peer":true}');
  const states = () => newest().sent.map(parseState).filter((s) => s !== undefined);
  check('a phone gets the state at once', host.phone && states().length === 1 && states()[0]!.state === 'running');
  ride(20);
  check('and no more while nothing it shows changes', states().length === 1, String(states().length));

  const was = gear()!;
  const tap = (cmd: string, late = 0) => {
    const { at } = states().at(-1)!;
    newest().say(JSON.stringify({ cmd, at, waited: Date.now() - at - late }));
  };
  tap('gear+'); tap('gear-'); tap('gear+');
  check('taps shift, and each is answered at once', gear() === was + 1 && JSON.stringify(states().at(-1)!.control).includes(`"number":${was + 1}`));
  tap('gear+', MAX_COMMAND_AGE_MS + 500);
  check('a late one is dropped', gear() === was + 1);
  const count = states().length;
  for (let i = 0; i < 8; i++) { session.shift(i % 2 ? 1 : -1); ride(0.25); }
  check('at most two states a second', states().length - count <= 5, String(states().length - count));
  check('nothing private in them', !/power|heart|lat|lon|cadence/i.test(newest().sent.join()));

  session.finish();
  // two blocks alike in all the phone shows but their ends
  session.loadWorkout(workout(steady(70, 0.75) + steady(70, 0.75)));
  session.reset();
  session.setMode('erg');
  session.start();
  ride(5);
  const settled = states().length;
  ride(60);
  check('a minute of a steady block sends nothing', states().length === settled, String(states().length - settled));
  ride(10);
  check('the next block sends one message', states().length === settled + 1 && states().at(-1)!.blockEnd === 140, String(states().length - settled));

  newest().drop();
  const elapsed = session.snapshot.elapsed;
  ride(5);
  check('the ride goes on without the connection', session.snapshot.elapsed > elapsed + 4 && !host.phone);

  const again = new RemoteHost(options);
  check('a reload keeps the link', again.address === link);
  newest().accept();
  again.disconnect();
  check('Disconnect tells the room and forgets it', newest().closedWith === CLOSE_DISCONNECTED && saved.size === 0 && again.address === undefined);
  again.start();
  check('the next link is a new one', again.address !== undefined && again.address !== link);
  again.disconnect();
  host.disconnect();
});

suite('a browser that blocks storage', () => {
  const refuse = () => { throw new Error('SecurityError'); };
  const host = new RemoteHost({ ...options, storage: { getItem: refuse, setItem: refuse, removeItem: refuse } });
  host.start();
  check('can still use the remote', host.address !== undefined);
  host.disconnect();
});

session.finish();
session.dispose();
mock.timers.reset();
settings.patch(before);
report();
