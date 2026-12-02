/** Calls to the multiplayer server that served this page. Addresses are relative, so it works at any URL. */
import { BUILD } from './build';
import {
  PROTOCOL,
  type CreateRequest,
  type Hello,
  type JoinRequest,
  type LobbyInfo,
  type MatchView,
  type OrdersRequest,
  type SeatGrant,
  type StartRequest,
} from './protocol';

/** A refusal from the server, or 'offline' if it could not be reached. */
export class ApiFailure extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

interface Options {
  body?: unknown;
  seat?: SeatGrant;
  /** Lets the request finish after the page is closed. */
  keepalive?: boolean;
}

export interface Api {
  /** Null if this page was not served by a multiplayer server. */
  hello(): Promise<Hello | null>;
  create(request: CreateRequest): Promise<SeatGrant>;
  lobby(code: string): Promise<LobbyInfo>;
  join(code: string, request: JoinRequest): Promise<SeatGrant>;
  /** Null if nothing has changed since `since`. */
  view(seat: SeatGrant, since?: number): Promise<MatchView | null>;
  start(seat: SeatGrant, request: StartRequest): Promise<MatchView>;
  orders(seat: SeatGrant, request: OrdersRequest, keepalive?: boolean): Promise<MatchView>;
  push(seat: SeatGrant, endpoint: string, on: boolean): Promise<void>;
}

export function createApi(send: typeof fetch = (input, init) => fetch(input, init)): Api {
  async function call<T>(method: string, path: string, options: Options = {}): Promise<T | null> {
    const headers: Record<string, string> = { 'X-Accord-Build': BUILD };
    if (options.body !== undefined) headers['Content-Type'] = 'application/json';
    if (options.seat) headers.Authorization = `Bearer ${options.seat.token}`;
    let response: Response;
    try {
      response = await send(path, {
        method,
        headers,
        body: options.body === undefined ? undefined : JSON.stringify(options.body),
        cache: 'no-store',
        // Browsers cap what may outlive a page; a larger request is sent the ordinary way.
        keepalive: options.keepalive && JSON.stringify(options.body).length < 60_000,
      });
    } catch {
      throw new ApiFailure('offline', 'Cannot reach the server');
    }
    if (response.status === 204) return null;
    const body = (await response.json().catch(() => null)) as { code?: string; message?: string } | null;
    if (!response.ok) throw new ApiFailure(body?.code ?? 'offline', body?.message ?? 'Cannot reach the server');
    if (body === null) throw new ApiFailure('offline', 'The server sent something unreadable');
    return body as T;
  }

  const game = (code: string) => `api/games/${encodeURIComponent(code)}`;
  return {
    async hello() {
      try {
        const hello = await call<Hello>('GET', 'api/hello');
        return hello?.accord === true && hello.protocol === PROTOCOL ? hello : null;
      } catch {
        return null;
      }
    },
    create: async (request) => (await call<SeatGrant>('POST', 'api/games', { body: request }))!,
    lobby: async (code) => (await call<LobbyInfo>('GET', game(code)))!,
    join: async (code, request) => (await call<SeatGrant>('POST', `${game(code)}/join`, { body: request }))!,
    view: (seat, since) => call<MatchView>('GET', `${game(seat.code)}${since === undefined ? '' : `?since=${since}`}`, { seat }),
    start: async (seat, request) => (await call<MatchView>('POST', `${game(seat.code)}/start`, { seat, body: request }))!,
    orders: async (seat, request, keepalive) => (await call<MatchView>('PUT', `${game(seat.code)}/orders`, { seat, body: request, keepalive }))!,
    push: async (seat, endpoint, on) => {
      await call(on ? 'PUT' : 'DELETE', `${game(seat.code)}/push`, { seat, body: { endpoint } });
    },
  };
}
