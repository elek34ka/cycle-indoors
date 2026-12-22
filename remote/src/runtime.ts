/** The parts of the Workers runtime the remote uses, so the suite can stand
 *  in for them and nothing needs `cloudflare:workers`. */

export interface RateLimiter {
  limit(options: { key: string }): Promise<{ success: boolean }>;
}

export interface RoomNamespace {
  idFromName(name: string): unknown;
  get(id: unknown): { fetch(req: Request): Promise<Response> };
}

export interface RoomSocket {
  readonly readyState: number;
  send(text: string): void;
  close(code?: number, reason?: string): void;
}

/** The hibernation API of a Durable Object's state. */
export interface RoomContext {
  acceptWebSocket(ws: RoomSocket, tags: string[]): void;
  getWebSockets(tag: string): RoomSocket[];
  getTags(ws: RoomSocket): string[];
  setWebSocketAutoResponse(pair: unknown): void;
}
