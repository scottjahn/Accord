/** The HTTP side: the game's pages and the multiplayer API, on one port. */
import { createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { createReadStream, statSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { extname, join, resolve, sep } from 'node:path';
import { PROTOCOL, type CreateRequest, type Hello, type JoinRequest, type OrdersRequest, type PushTarget, type SeatGrant, type StartRequest } from '../game/online/protocol';
import type { Content } from '../sim';
import { createMatch, joinMatch, lobbyInfo, MatchError, startMatch, submitOrders, viewFor, type Match } from './match';
import { isPushEndpoint, sendPush } from './push';
import { CODE_PATTERN, type Store } from './store';

export interface AppOptions {
  content: Content;
  store: Store;
  /** The folder holding the built web app. */
  pages: string;
  build: string;
  /** If set, making a game takes this key, so strangers cannot. */
  createKey?: string;
  /** The most games kept. */
  maxGames: number;
  /** Contact address given to push services, as `mailto:` or `https:`. */
  pushSubject: string;
  /** Replaced in tests. */
  push?: typeof sendPush;
}

const MAX_BODY = 512 * 1024;
const MAX_DEVICES = 5;
/** Letters and digits that cannot be mistaken for one another. */
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
};

const hashKey = (key: string): string => createHash('sha256').update(key).digest('hex');
const same = (a: string, b: string): boolean => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

/** Allows `limit` calls a minute from one address, to make guessing codes and keys hopeless. */
function limiter(limit: number): (address: string) => boolean {
  let counts = new Map<string, number>();
  let window = 0;
  return (address) => {
    const now = Math.floor(Date.now() / 60_000);
    if (now !== window) {
      window = now;
      counts = new Map();
    }
    const n = (counts.get(address) ?? 0) + 1;
    counts.set(address, n);
    return n <= limit;
  };
}

function send(response: ServerResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body);
  response.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  response.end(text);
}

async function readJson<T>(request: IncomingMessage): Promise<T> {
  // A JSON content type cannot be sent across sites without a preflight, which this server does not answer.
  if (!(request.headers['content-type'] ?? '').startsWith('application/json')) throw new MatchError('badRequest', 'Expected JSON', 415);
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    size += (chunk as Buffer).length;
    if (size > MAX_BODY) throw new MatchError('tooBig', 'That is too much to send', 413);
    chunks.push(chunk as Buffer);
  }
  try {
    const value = JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
    if (typeof value !== 'object' || value === null) throw new Error();
    return value as T;
  } catch {
    throw new MatchError('badRequest', 'Expected JSON');
  }
}

export function createApp(options: AppOptions): Server {
  const { content, store, build } = options;
  const root = resolve(options.pages);
  const push = options.push ?? sendPush;
  const guesses = limiter(30);
  const requests = limiter(600);

  const address = (request: IncomingMessage): string => {
    // Behind a reverse proxy the last entry is the address the proxy saw.
    const forwarded = String(request.headers['x-forwarded-for'] ?? '').split(',').pop()?.trim();
    return forwarded || request.socket.remoteAddress || '';
  };

  const newCode = (): string => {
    for (;;) {
      const code = Array.from({ length: 6 }, () => ALPHABET[randomInt(ALPHABET.length)]).join('');
      if (!store.matches.has(code)) return code;
    }
  };

  const grant = (code: string): { grant: SeatGrant; keyHash: string } => {
    const token = randomBytes(24).toString('base64url');
    return { grant: { code, token }, keyHash: hashKey(token) };
  };

  /** Counts a try at a code or a key, and stops an address that makes too many. */
  const guess = (request: IncomingMessage): void => {
    if (!guesses(address(request))) throw new MatchError('slowDown', 'Too many tries; wait a minute', 429);
  };

  const find = (request: IncomingMessage, code: string): Match => {
    const match = CODE_PATTERN.test(code) ? store.matches.get(code) : undefined;
    if (match) return match;
    guess(request);
    throw new MatchError('noGame', 'There is no game with that code', 404);
  };

  /** The seat whose key the request carries. */
  const seatOf = (request: IncomingMessage, match: Match): number => {
    const key = /^Bearer (\S+)$/.exec(request.headers.authorization ?? '')?.[1];
    const hash = key ? hashKey(key) : '';
    const seat = match.seats.findIndex((s) => same(s.keyHash, hash));
    if (seat < 0) {
      guess(request);
      throw new MatchError('noSeat', 'That key does not fit this game', 401);
    }
    return seat;
  };

  const forgetDevice = (code: string, seat: number, endpoint: string): void => {
    // The game as it is now: turns may have been played while the push service was answering.
    const match = store.matches.get(code);
    if (!match) return;
    match.seats[seat].push = match.seats[seat].push.filter((e) => e !== endpoint);
    store.save(match);
  };

  /** Tells seats it is their move. Not waited for: a slow push service must not hold up a turn. */
  const notify = (match: Match, seats: number[]): void => {
    for (const index of seats) {
      const seat = match.seats[index];
      for (const endpoint of seat.push) {
        void push(store.keys, endpoint, options.pushSubject).then((result) => {
          if (result === 'gone') forgetDevice(match.code, index, endpoint);
        });
      }
    }
  };

  async function api(request: IncomingMessage, response: ServerResponse, url: URL): Promise<void> {
    const [, , resource, code, action] = url.pathname.split('/');
    const method = request.method ?? 'GET';
    if (!requests(address(request))) throw new MatchError('slowDown', 'Too many requests; wait a minute', 429);

    if (resource === 'hello' && method === 'GET') {
      const hello: Hello = { accord: true, protocol: PROTOCOL, build, needsCreateKey: !!options.createKey, pushKey: store.keys.publicKey };
      return send(response, 200, hello);
    }
    if (resource !== 'games') throw new MatchError('notFound', 'Nothing here', 404);

    // A page left open across an update may not understand what this server sends.
    const client = request.headers['x-accord-build'];
    if (client && client !== build) throw new MatchError('reload', 'The game has been updated: reload the page', 409);

    if (!code && method === 'POST') {
      guess(request);
      const body = await readJson<CreateRequest>(request);
      if (options.createKey && !same(hashKey(String(body.createKey ?? '')), hashKey(options.createKey))) {
        throw new MatchError('badCreateKey', 'That is not the key for making games on this server', 403);
      }
      if (store.matches.size >= options.maxGames) throw new MatchError('serverFull', 'The server is holding as many games as it can', 503);
      const id = newCode();
      const seat = grant(id);
      store.save(createMatch(content, id, { name: body.name, faction: body.faction, keyHash: seat.keyHash }, body));
      return send(response, 201, seat.grant);
    }

    const match = find(request, (code ?? '').toUpperCase());
    // A request without a seat's key is someone new trying a code.
    if (!request.headers.authorization) guess(request);

    if (!action && method === 'GET') {
      if (!request.headers.authorization) return send(response, 200, lobbyInfo(match, content));
      const seat = seatOf(request, match);
      if (Number(url.searchParams.get('since')) === match.version) return void response.writeHead(204).end();
      return send(response, 200, viewFor(match, content, seat));
    }
    if (action === 'join' && method === 'POST') {
      const body = await readJson<JoinRequest>(request);
      const seat = grant(match.code);
      joinMatch(match, content, { name: body.name, faction: body.faction, keyHash: seat.keyHash });
      store.save(match);
      notify(match, [0]);
      return send(response, 201, seat.grant);
    }

    const seat = seatOf(request, match);
    if (action === 'start' && method === 'POST') {
      const body = await readJson<StartRequest>(request);
      startMatch(match, content, seat, randomInt(1_000_000), body);
      store.save(match);
      notify(match, match.seats.map((_, i) => i).filter((i) => i !== seat));
      return send(response, 200, viewFor(match, content, seat));
    }
    if (action === 'orders' && method === 'PUT') {
      const body = await readJson<OrdersRequest>(request);
      // Turns are resolved on a copy, so a bug that throws part way leaves the stored game as it was.
      const next = structuredClone(match);
      const wanted = submitOrders(next, content, seat, body);
      store.save(next);
      notify(next, wanted);
      return send(response, 200, viewFor(next, content, seat));
    }
    if (action === 'push' && (method === 'PUT' || method === 'DELETE')) {
      const body = await readJson<PushTarget>(request);
      if (!isPushEndpoint(body.endpoint)) throw new MatchError('badPush', 'This browser’s notification service is not supported');
      const others = match.seats[seat].push.filter((e) => e !== body.endpoint);
      match.seats[seat].push = method === 'PUT' ? [...others, body.endpoint].slice(-MAX_DEVICES) : others;
      store.save(match);
      return send(response, 200, {});
    }
    throw new MatchError('notFound', 'Nothing here', 404);
  }

  function page(request: IncomingMessage, response: ServerResponse, url: URL): void {
    if (request.method !== 'GET' && request.method !== 'HEAD') return void response.writeHead(405).end();
    let path: string;
    try {
      path = decodeURIComponent(url.pathname);
    } catch {
      return void response.writeHead(400).end();
    }
    const file = resolve(join(root, path === '/' ? 'index.html' : path));
    let found = false;
    try {
      found = file.startsWith(root + sep) && statSync(file).isFile();
    } catch {
      // Not there.
    }
    if (!found) return void response.writeHead(404).end('Not found');
    response.writeHead(200, {
      'Content-Type': TYPES[extname(file)] ?? 'application/octet-stream',
      // Built assets carry a hash in their names; everything else must be checked each time.
      'Cache-Control': path.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache',
      'X-Content-Type-Options': 'nosniff',
    });
    if (request.method === 'HEAD') return void response.end();
    createReadStream(file).pipe(response);
  }

  return createServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://server');
    if (!url.pathname.startsWith('/api/')) return page(request, response, url);
    api(request, response, url).catch((e) => {
      if (e instanceof MatchError) return send(response, e.status, e.toJSON());
      console.error(e);
      send(response, 500, { code: 'serverError', message: 'Something went wrong on the server' });
    });
  });
}
