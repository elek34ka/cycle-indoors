import {
  CLOSE_DISCONNECTED, CLOSE_REPLACED, PING, PONG, PROTOCOL, parseCommand, parseState, readSubprotocols, type Role,
} from '../../src/remote/protocol';
import type { RoomContext, RoomSocket } from './runtime';

declare const WebSocketPair: new () => { 0: RoomSocket; 1: RoomSocket };
declare const WebSocketRequestResponsePair: new (request: string, response: string) => unknown;

const OPEN = 1;
/** Far above what a rider can tap or the laptop sends. */
const MAX_PER_SECOND = 20;

/**
 * One laptop and one phone. The sockets hibernate: an idle room is evicted
 * from memory while they stay connected, so everything needed is read back
 * from the sockets themselves, and nothing goes to storage.
 */
export class Room {
  /** Messages in the current second. Lost on hibernation, which is harmless. */
  private readonly rate = new WeakMap<object, { second: number; count: number }>();

  constructor(private readonly ctx: RoomContext) {
    // Answered by the runtime without waking the room.
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair(PING, PONG));
  }

  async fetch(req: Request): Promise<Response> {
    const who = readSubprotocols(req.headers.get('Sec-WebSocket-Protocol'));
    if (!who) return new Response('bad request', { status: 400 });

    const pair = new WebSocketPair();
    for (const old of this.open(who.role)) old.close(CLOSE_REPLACED, 'replaced');
    this.ctx.acceptWebSocket(pair[1], [who.role]);

    // Both hear about each other, so a laptop sends its state to a phone that
    // took over as well as to a first one.
    const peers = this.open(other(who.role));
    this.tell(pair[1], peers.length > 0);
    for (const peer of peers) this.tell(peer, true);

    return new Response(null, {
      status: 101,
      headers: { 'Sec-WebSocket-Protocol': PROTOCOL },
      webSocket: pair[0],
    } as ResponseInit);
  }

  webSocketMessage(ws: RoomSocket, message: string | ArrayBuffer): void {
    // one that was replaced may still have messages on the way
    if (ws.readyState !== OPEN || this.tooFast(ws)) return;
    const role = this.roleOf(ws);
    const known = role === 'phone' ? parseCommand(message) : parseState(message);
    if (!known) return;
    const text = JSON.stringify(known);
    for (const peer of this.open(other(role))) peer.send(text);
  }

  webSocketClose(ws: RoomSocket, code: number): void {
    const role = this.roleOf(ws);
    const peers = this.open(other(role));
    if (role === 'host' && code === CLOSE_DISCONNECTED) {
      for (const phone of peers) phone.close(CLOSE_DISCONNECTED, 'disconnected');
      return;
    }
    // Replaced: its successor is already here.
    if (this.open(role).some((s) => s !== ws)) return;
    for (const peer of peers) this.tell(peer, false);
  }

  webSocketError(ws: RoomSocket): void {
    this.webSocketClose(ws, 1006);
  }

  private roleOf(ws: RoomSocket): Role {
    return this.ctx.getTags(ws)[0] as Role;
  }

  /** getWebSockets can still list one that is closing. */
  private open(role: Role): RoomSocket[] {
    return this.ctx.getWebSockets(role).filter((s) => s.readyState === OPEN);
  }

  private tell(ws: RoomSocket, peer: boolean): void {
    ws.send(JSON.stringify({ peer }));
  }

  private tooFast(ws: RoomSocket): boolean {
    const second = Math.floor(Date.now() / 1000);
    const seen = this.rate.get(ws);
    const count = seen?.second === second ? seen.count + 1 : 1;
    this.rate.set(ws, { second, count });
    return count > MAX_PER_SECOND;
  }
}

const other = (role: Role): Role => (role === 'host' ? 'phone' : 'host');
