/**
 * Phone remote — a Cloudflare Worker that joins a laptop and a phone.
 *
 * Two browsers cannot reach each other directly, so both connect here. The
 * room code, made on the laptop and carried in the QR code, picks a Durable
 * Object that passes commands one way and the shown state the other.
 *
 * Nothing is stored and nothing is logged. The code is the access control.
 */

import { PROTOCOL, ROOM_PATH, readSubprotocols } from '../../src/remote/protocol';
import type { RateLimiter, RoomNamespace } from './runtime';

export { Room } from './room';

export interface Env {
  ROOMS: RoomNamespace;
  CONNECT_LIMITER: RateLimiter;
  /** Comma-separated origins allowed to connect. */
  APP_ORIGINS: string;
}

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    // Not access control — anyone can forge Origin — but it keeps other sites'
    // pages from using the remote through a visitor's browser.
    const origin = req.headers.get('Origin') ?? '';
    const allowed = env.APP_ORIGINS.split(',').map((o) => o.trim());
    if (!allowed.includes(origin)) return new Response('forbidden', { status: 403 });

    if (new URL(req.url).pathname !== ROOM_PATH) return new Response('not found', { status: 404 });
    if (req.headers.get('Upgrade')?.toLowerCase() !== 'websocket') {
      return new Response('expected a websocket', { status: 426, headers: { Upgrade: 'websocket' } });
    }
    const who = readSubprotocols(req.headers.get('Sec-WebSocket-Protocol'));
    if (!who) return new Response(`expected ${PROTOCOL} and a room code`, { status: 400 });

    const { success } = await env.CONNECT_LIMITER.limit({ key: req.headers.get('CF-Connecting-IP') ?? 'unknown' });
    if (!success) return new Response('too many requests', { status: 429 });

    return env.ROOMS.get(env.ROOMS.idFromName(who.code)).fetch(req);
  },
};
