import { CLOSE_DISCONNECTED, CLOSE_REPLACED, PING, PONG, ROOM_PATH, subprotocols, type Role } from './protocol';

/** `offline` retries by itself; `replaced` and `disconnected` do not, or two
 *  phones would take the room from each other for ever. */
export type LinkStatus = 'stopped' | 'connecting' | 'open' | 'offline' | 'replaced' | 'disconnected';

export interface LinkOptions {
  /** the Worker's https address */
  url: string;
  role: Role;
  code: string;
  onMessage: (text: string) => void;
  onStatus: (status: LinkStatus) => void;
  /** tests pass a stand-in */
  open?: (url: string, protocols: string[]) => WebSocket;
}

export type LinkFactory = (options: LinkOptions) => Link;

const FIRST_RETRY_MS = 500;
const MAX_RETRY_MS = 10_000;
const PING_EVERY_MS = 10_000;
const PONG_WITHIN_MS = 5_000;
const OPEN = 1;

/** One side's connection to the room, kept up until it is stopped or sent
 *  away. Nothing is queued: what cannot be sent now is not sent. */
export class Link {
  status: LinkStatus = 'stopped';
  private socket: WebSocket | undefined;
  private retries = 0;
  private retryTimer: ReturnType<typeof setTimeout> | undefined;
  private pingTimer: ReturnType<typeof setInterval> | undefined;
  private pongTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(private readonly options: LinkOptions) {}

  start(): void {
    if (this.status !== 'stopped' && this.status !== 'replaced' && this.status !== 'disconnected') return;
    document.addEventListener('visibilitychange', this.wake);
    window.addEventListener('online', this.wake);
    this.retries = 0;
    this.connect();
  }

  /** `code` tells the room why, when the other side should know. */
  stop(code?: number): void {
    const socket = this.end('stopped');
    try { socket?.close(code); } catch { /* already gone */ }
  }

  send(text: string): boolean {
    if (this.status !== 'open' || this.socket?.readyState !== OPEN) return false;
    this.socket.send(text);
    return true;
  }

  private connect(): void {
    clearTimeout(this.retryTimer);
    this.retryTimer = undefined;
    this.setStatus('connecting');
    const { url, role, code } = this.options;
    const address = `${url.replace(/^http/, 'ws').replace(/\/+$/, '')}${ROOM_PATH}`;
    const socket = (this.options.open ?? ((u, p) => new WebSocket(u, p)))(address, subprotocols(role, code));
    this.socket = socket;
    // An abandoned socket can still report; only the current one counts.
    const mine = (handler: (event: never) => void) => (event: Event) => {
      if (this.socket === socket) handler(event as never);
    };
    socket.addEventListener('open', mine(() => {
      this.retries = 0;
      this.pingTimer = setInterval(() => this.ping(), PING_EVERY_MS);
      this.setStatus('open');
    }));
    socket.addEventListener('message', mine((event: MessageEvent) => {
      clearTimeout(this.pongTimer);
      this.pongTimer = undefined;
      if (event.data !== PONG) this.options.onMessage(String(event.data));
    }));
    socket.addEventListener('close', mine((event: CloseEvent) => {
      if (event.code === CLOSE_REPLACED) this.end('replaced');
      else if (event.code === CLOSE_DISCONNECTED) this.end('disconnected');
      else this.retry();
    }));
  }

  /** A dead connection can look open for minutes, on a phone just woken most
   *  of all; an unanswered ping gives it away. */
  private ping(): void {
    if (this.pongTimer !== undefined || !this.send(PING)) return;
    this.pongTimer = setTimeout(() => {
      const dead = this.socket;
      this.retry();
      try { dead?.close(); } catch { /* already gone */ }
    }, PONG_WITHIN_MS);
  }

  private retry(): void {
    this.drop();
    this.setStatus('offline');
    const wait = Math.min(MAX_RETRY_MS, FIRST_RETRY_MS * 2 ** this.retries++);
    this.retryTimer = setTimeout(() => this.connect(), wait);
  }

  /** Back in view or back online: do not sit out the wait, or trust the socket. */
  private readonly wake = (): void => {
    if (document.visibilityState === 'hidden') return;
    if (this.status === 'offline') this.connect();
    else if (this.status === 'open') this.ping();
  };

  private drop(): WebSocket | undefined {
    const socket = this.socket;
    this.socket = undefined;
    clearInterval(this.pingTimer);
    clearTimeout(this.pongTimer);
    clearTimeout(this.retryTimer);
    this.pingTimer = this.pongTimer = this.retryTimer = undefined;
    return socket;
  }

  private end(status: LinkStatus): WebSocket | undefined {
    const socket = this.drop();
    document.removeEventListener('visibilitychange', this.wake);
    window.removeEventListener('online', this.wake);
    this.setStatus(status);
    return socket;
  }

  private setStatus(status: LinkStatus): void {
    if (this.status === status) return;
    this.status = status;
    this.options.onStatus(status);
  }
}
