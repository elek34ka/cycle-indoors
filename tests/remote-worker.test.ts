// The room Worker against stand-ins for the runtime's sockets.
type Room = import('../remote/src/room').Room;
type RoomSocket = import('../remote/src/runtime').RoomSocket;

class Socket implements RoomSocket {
  readyState = 1;
  sent: string[] = [];
  closed: number | undefined;
  send(text: string): void { this.sent.push(text); }
  close(code?: number): void { this.closed = code; this.readyState = 2; }
}
const globals = globalThis as Record<string, unknown>;
const realResponse = globalThis.Response;
let made: Socket[] = [];
globals.WebSocketPair = class { 0 = new Socket(); 1 = new Socket(); constructor() { made.push(this[1]); } };
globals.WebSocketRequestResponsePair = class { constructor(readonly request: string, readonly response: string) {} };
// Node's Response refuses 101, which is how Workers accept a socket.
globals.Response = class extends realResponse {
  constructor(body: BodyInit | null, init: ResponseInit = {}) {
    super(body, init.status === 101 ? { ...init, status: 200 } : init);
    if (init.status === 101) Object.defineProperty(this, 'status', { value: 101 });
  }
};

const { default: worker, Room } = await import('../remote/src/index');
const { CLOSE_DISCONNECTED, CLOSE_REPLACED, PROTOCOL, ROOM_PATH, newCode, subprotocols } = await import('../src/remote/protocol');
const { check, report, suite } = await import('./harness');

const rooms = new Map<unknown, Room>();
const touched: string[] = [];
let allow = true;
function makeRoom(): Room {
  const tags = new Map<RoomSocket, string[]>();
  const ctx = {
    acceptWebSocket: (ws: RoomSocket, t: string[]) => { tags.set(ws, t); },
    getWebSockets: (tag: string) => [...tags].filter(([, t]) => t.includes(tag)).map(([ws]) => ws),
    getTags: (ws: RoomSocket) => tags.get(ws)!,
    setWebSocketAutoResponse: (pair: unknown) => { touched.push(`auto ${(pair as { request: string }).request}`); },
    get storage(): never { throw new Error('the room must not use storage'); },
  };
  return new Room(ctx);
}
const env = {
  ROOMS: {
    idFromName: (name: string) => name,
    get: (id: unknown) => {
      if (!rooms.has(id)) rooms.set(id, makeRoom());
      return rooms.get(id)!;
    },
  },
  CONNECT_LIMITER: { limit: async () => ({ success: allow }) },
  APP_ORIGINS: 'https://elek34ka.github.io, http://127.0.0.1:5173',
};
const code = newCode();
const connect = async (role: 'host' | 'phone', headers: Record<string, string> = {}, path = ROOM_PATH) => {
  made = [];
  const response = await worker.fetch(new Request(`https://remote.example${path}`, {
    headers: { Origin: 'https://elek34ka.github.io', Upgrade: 'websocket', 'Sec-WebSocket-Protocol': subprotocols(role, code).join(', '), ...headers },
  }), env);
  return { response, socket: made[0] };
};
const status = async (...args: Parameters<typeof connect>) => (await connect(...args)).response.status;

{
  const foreign = await status('phone', { Origin: 'https://evil.example' });
  const noCode = await status('phone', { 'Sec-WebSocket-Protocol': PROTOCOL });
  const plain = await status('phone', { Upgrade: '' });
  const path = await status('phone', {}, '/');
  allow = false;
  const busy = await status('phone');
  allow = true;
  suite('who gets in', () => {
    check('not another site', foreign === 403);
    check('not without a code', noCode === 400);
    check('only a websocket', plain === 426);
    check('only at the room path', path === 404);
    check('not too often', busy === 429);
    check('and none of those made a room', rooms.size === 0);
  });
}

const { response, socket: host } = await connect('host');
const { socket: phone } = await connect('phone');
const room = rooms.get(code)!;
const command = JSON.stringify({ cmd: 'gear+', at: 1, waited: 2 });
const state = JSON.stringify({ at: 1, state: 'running', control: { kind: 'bias', percent: 100 }, target: { watts: 200 }, elapsed: 3, mode: 'erg', blockEnd: 60 });

suite('one laptop, one phone', () => {
  check('the upgrade names the protocol', response.status === 101 && response.headers.get('Sec-WebSocket-Protocol') === PROTOCOL);
  check('the laptop is alone, then not', host.sent.join() === '{"peer":false},{"peer":true}', host.sent.join());
  check('the phone finds the laptop', phone.sent.join() === '{"peer":true}');
  room.webSocketMessage(phone, command);
  check('a command reaches the laptop', host.sent.at(-1) === command);
  for (const cmd of ['free', 'erg']) {
    const text = JSON.stringify({ cmd, at: 1, waited: 2 });
    room.webSocketMessage(phone, text);
    check(`so does ${cmd}`, host.sent.at(-1) === text);
  }
  room.webSocketMessage(host, state);
  check('the state reaches the phone', phone.sent.at(-1) === state);
  const before = host.sent.length;
  for (const junk of ['hello', '{"cmd":"reset","at":1,"waited":1}', state, new ArrayBuffer(8)]) room.webSocketMessage(phone, junk);
  check('nothing else from a phone does', host.sent.length === before);
  for (let i = 0; i < 100; i++) room.webSocketMessage(phone, command);
  check('nor a flood', host.sent.length - before <= 40, String(host.sent.length - before));
  check('pings are left to the runtime', touched.join() === 'auto ping');
});

const { socket: second } = await connect('phone');
suite('a second phone', () => {
  check('replaces the first', phone.closed === CLOSE_REPLACED && second.sent.at(-1) === '{"peer":true}');
  const before = host.sent.length;
  room.webSocketClose(phone, CLOSE_REPLACED);
  check('whose leaving is not reported', host.sent.length === before);
  room.webSocketMessage(phone, command);
  check('nor its last taps passed on', host.sent.length === before);
  room.webSocketMessage(second, command);
  check('while the new one works', host.sent.at(-1) === command);
});

suite('leaving', () => {
  second.readyState = 3;
  room.webSocketClose(second, 1006);
  check('the laptop hears the phone went', host.sent.at(-1) === '{"peer":false}');
});
const { socket: third } = await connect('phone');
suite('Disconnect on the laptop', () => {
  host.readyState = 3;
  room.webSocketClose(host, CLOSE_DISCONNECTED);
  check('sends the phone away for good', third.closed === CLOSE_DISCONNECTED);
});
const { socket: late } = await connect('phone');
suite('an old link', () => check('finds nobody', late.sent.join() === '{"peer":false}'));

globals.Response = realResponse;
delete globals.WebSocketPair;
delete globals.WebSocketRequestResponsePair;
report();
