import { createPublicKey, verify } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { MatchView, OrdersRequest, SeatGrant } from '../src/game/online/protocol';
import { createApp, type AppOptions } from '../src/server/app';
import { createMatch, joinMatch, lobbyInfo, startMatch, submitOrders, viewFor, type Match } from '../src/server/match';
import { generateVapidKeys, isPushEndpoint, vapidHeader } from '../src/server/push';
import { Store } from '../src/server/store';
import { PROVISIONAL_ID, checkInvariants, validateContent, type Command, type Content, type EmpireId } from '../src/sim';
import { addFleet, fixtureContent, homeOf, rawFixture } from './fixture';

const SETTINGS = { preset: 'tiny', difficulty: 'normal' };
const NO_COMPUTERS = { computers: [] };

/** The fixture with four powers instead of two. */
function fourPowers(): Content {
  const raw = structuredClone(rawFixture);
  raw.factions.push(
    { ...raw.factions[0], id: 'gamma', name: 'Gamma', color: '#44cc66' },
    { ...raw.factions[0], id: 'delta', name: 'Delta', color: '#cc44cc' },
  );
  const personalities = raw.ai.personalities as Record<string, unknown>;
  personalities.gamma = personalities.delta = personalities.alpha;
  const result = validateContent(raw);
  if (!result.ok) throw new Error(result.error.join('\n'));
  return result.value;
}

/** A started game between two players. */
function versus(content: Content = fixtureContent()) {
  const match = createMatch(content, 'ABCDEF', { name: 'Ann', faction: 'alpha', keyHash: 'a' }, SETTINGS);
  joinMatch(match, content, { name: 'Bo', faction: 'beta', keyHash: 'b' });
  startMatch(match, content, 0, 5, NO_COMPUTERS);
  const empire = (seat: number): EmpireId => match.seats[seat].empire!;
  const end = (seat: number, commands: Command[] = [], autoTurns = 1) =>
    submitOrders(match, content, seat, { turn: match.state!.turn, commands, ready: true, autoTurns });
  return { match, content, empire, end };
}

const governor = (match: Match, empire: EmpireId, to: 'growth' | 'industry'): Command => ({
  type: 'setGovernor',
  empire,
  system: homeOf(match.state!, empire).id,
  governor: to,
});

describe('a multiplayer match', () => {
  it('starts when the host says so, with each player in their own empire', () => {
    const content = fixtureContent();
    const match = createMatch(content, 'ABCDEF', { name: '  Ann  ', faction: 'alpha', keyHash: 'a' }, SETTINGS);
    expect(match.seats[0].name).toBe('Ann');
    expect(() => startMatch(match, content, 0, 1, NO_COMPUTERS)).toThrow('join');
    expect(() => joinMatch(match, content, { name: 'Bo', faction: 'alpha', keyHash: 'b' })).toThrow('taken');
    joinMatch(match, content, { name: 'Bo', faction: 'beta', keyHash: 'b' });
    expect(() => joinMatch(match, content, { name: 'Cy', faction: 'beta', keyHash: 'c' })).toThrow('full');
    expect(() => startMatch(match, content, 1, 1, NO_COMPUTERS)).toThrow('Only');
    startMatch(match, content, 0, 1, NO_COMPUTERS);
    expect(match.seats.map((s) => match.state!.empires[s.empire!].faction)).toEqual(['alpha', 'beta']);
    expect(match.seats.every((s) => match.state!.empires[s.empire!].controller === 'human')).toBe(true);
    expect(checkInvariants(match.state!, content)).toEqual([]);
  });

  it('takes a player for every power, then the host gives the computer the ones it chooses', () => {
    const content = fourPowers();
    const match = createMatch(content, 'ABCDEF', { name: 'Ann', faction: 'alpha', keyHash: 'a' }, SETTINGS);
    joinMatch(match, content, { name: 'Bo', faction: 'beta', keyHash: 'b' });
    joinMatch(match, content, { name: 'Cy', faction: 'gamma', keyHash: 'c' });
    // Asking for a power a player holds, or one twice, is refused.
    expect(() => startMatch(match, content, 0, 1, { computers: ['beta'] })).toThrow('Beta has a player now');
    expect(() => startMatch(match, content, 0, 1, { computers: ['delta', 'delta'] })).toThrow('Choose');
    expect(() => startMatch(match, content, 0, 1, { computers: 'delta' } as never)).toThrow('Choose');
    expect(match.state).toBeNull();

    startMatch(match, content, 0, 1, { computers: ['delta'] });
    const empires = Object.values(match.state!.empires);
    expect(empires.map((e) => [e.faction, e.controller]).sort()).toEqual([
      ['alpha', 'human'],
      ['beta', 'human'],
      ['delta', 'ai'],
      ['gamma', 'human'],
    ]);
    expect(checkInvariants(match.state!, content)).toEqual([]);
  });

  it('leaves out the powers no one took when the host does not give them to the computer', () => {
    const content = fourPowers();
    const match = createMatch(content, 'ABCDEF', { name: 'Ann', faction: 'alpha', keyHash: 'a' }, SETTINGS);
    joinMatch(match, content, { name: 'Bo', faction: 'delta', keyHash: 'b' });
    startMatch(match, content, 0, 1, { computers: ['gamma'] });
    expect(Object.values(match.state!.empires).map((e) => e.faction).sort()).toEqual(['alpha', 'delta', 'gamma']);
  });

  it('is full only once every power has a player', () => {
    const content = fourPowers();
    const match = createMatch(content, 'ABCDEF', { name: 'Ann', faction: 'alpha', keyHash: 'a' }, SETTINGS);
    for (const [name, faction] of [['Bo', 'beta'], ['Cy', 'gamma'], ['Di', 'delta']]) {
      expect(lobbyInfo(match, content).full).toBe(false);
      joinMatch(match, content, { name, faction, keyHash: name });
    }
    expect(lobbyInfo(match, content).full).toBe(true);
    expect(() => joinMatch(match, content, { name: 'Ed', faction: 'alpha', keyHash: 'e' })).toThrow('full');
    startMatch(match, content, 0, 1, NO_COMPUTERS);
    expect(Object.values(match.state!.empires).every((e) => e.controller === 'human')).toBe(true);
  });

  it.each([
    ['no name', { name: ' ', faction: 'alpha' }, SETTINGS],
    ['an unknown power', { name: 'Ann', faction: 'constructor' }, SETTINGS],
    ['an unknown galaxy', { name: 'Ann', faction: 'alpha' }, { ...SETTINGS, preset: 'toString' }],
    ['an unknown difficulty', { name: 'Ann', faction: 'alpha' }, { ...SETTINGS, difficulty: 'nightmare' }],
  ])('refuses %s', (_, player, settings) => {
    expect(() => createMatch(fixtureContent(), 'ABCDEF', { ...player, keyHash: 'a' }, settings)).toThrow();
  });

  it('waits for everyone, then plays the turn', () => {
    const { match, empire, end } = versus();
    expect(end(0, [governor(match, empire(0), 'growth')])).toEqual([]);
    expect(match.state!.turn).toBe(1);
    expect(match.seats[0].ready).toBe(true);
    // The other player is the one to tell: the one who moved last is looking at it.
    expect(end(1)).toEqual([0]);
    expect(match.state!.turn).toBe(2);
    expect(homeOf(match.state!, empire(0)).colony!.governor).toBe('growth');
    expect(match.seats.map((s) => [s.ready, s.reportTurns])).toEqual([
      [false, 1],
      [false, 1],
    ]);
  });

  it('lets a player take an ended turn back while the others are still planning', () => {
    const { match, content, empire, end } = versus();
    const orders = [governor(match, empire(0), 'growth')];
    end(0, orders);
    submitOrders(match, content, 0, { turn: 1, commands: orders, ready: false, autoTurns: 1 });
    end(1);
    expect(match.state!.turn).toBe(1);
    expect(match.seats[0]).toMatchObject({ ready: false, orders });
  });

  it('refuses orders for a turn already played, and things that are not orders', () => {
    const { match, content, end } = versus();
    end(0);
    end(1);
    const send = (request: Partial<OrdersRequest>) => () =>
      submitOrders(match, content, 0, { turn: 2, commands: [], ready: true, autoTurns: 1, ...request });
    expect(send({ turn: 1 })).toThrow('already been played');
    expect(send({ commands: [{ type: 'winGame' } as never] })).toThrow('not orders');
    expect(send({ commands: 'all' as never })).toThrow('not orders');
    expect(match.state!.turn).toBe(2);
  });

  it('shows a seat only its own side', () => {
    const { match, content, empire, end } = versus();
    end(1, [governor(match, empire(1), 'industry')]);
    const view = viewFor(match, content, 0);
    expect(view.orders).toEqual([]);
    expect(view.state!.nextId).toBe(PROVISIONAL_ID);
    expect(view.state!.seed).toBe(0);
    expect(view.state!.empires[empire(1)].credits).toBe(0);
    expect(view.state!.empires[empire(1)].knownSystems).toEqual({});
    expect(view.players.map((p) => [p.name, p.ready, p.you])).toEqual([
      ['Ann', false, true],
      ['Bo', true, false],
    ]);
    expect(JSON.stringify(view)).not.toContain('keyHash');
  });

  /** Gives both homes something to build, so nothing is newly idle and turns can run on. */
  function busy(match: Match, empire: (seat: number) => EmpireId): void {
    for (const seat of [0, 1]) {
      const colony = homeOf(match.state!, empire(seat)).colony!;
      colony.buildQueue = Array.from({ length: 3 }, () => ({ kind: 'building', building: 'factory' as never, progress: 0 }));
    }
  }

  it('ends turns for a player who chose to keep going, each time the other ends theirs', () => {
    const { match, empire, end } = versus();
    busy(match, empire);
    end(0, [], 3);
    for (let turn = 2; turn <= 3; turn++) {
      end(1);
      expect(match.state!.turn).toBe(turn);
      expect(match.seats[0]).toMatchObject({ ready: true, reportTurns: turn - 1 });
    }
    end(1);
    expect(match.state!.turn).toBe(4);
    expect(match.seats[0]).toMatchObject({ ready: false, auto: null, reportTurns: 3 });
  });

  it('runs on by itself when every player keeps going, and stops at the limit', () => {
    const { match, empire, end } = versus();
    busy(match, empire);
    end(0, [], 4);
    expect(end(1, [], 4)).toEqual([0]);
    expect(match.state!.turn).toBe(5);
    expect(match.seats.map((s) => s.reportTurns)).toEqual([4, 4]);
  });

  it('hands control back, and says so, when something needs the player', () => {
    const { match, empire, end } = versus();
    busy(match, empire);
    match.state!.empires[empire(0)].knownSystems[homeOf(match.state!, empire(1)).id] = empire(1);
    end(0, [], 10);
    expect(end(1, [{ type: 'proposeTreaty', empire: empire(1), to: empire(0), treaty: 'openBorders' }])).toEqual([0]);
    expect(match.state!.turn).toBe(2);
    expect(match.seats[0]).toMatchObject({ ready: false, auto: null });
  });

  it('hands control back when a rival fleet comes into view', () => {
    const { match, content, empire, end } = versus();
    busy(match, empire);
    const near = homeOf(match.state!, empire(0)).sector;
    // Beta's fleet starts out of sight and is ordered to Alpha's home, with the range to get there.
    match.state!.empires[empire(1)].research.levels.propulsion = 10;
    const from = { x: near.x > 3 ? near.x - 3 : near.x + 3, y: near.y };
    const fleet = addFleet(match.state!, content, empire(1), from, ['scout']);
    end(0, [], 10);
    end(1, [{ type: 'moveFleet', empire: empire(1), fleet: fleet.id, to: near }]);
    expect(match.seats[1].rejected).toEqual([]);
    expect(match.seats[0].report).toEqual([]);
    expect(match.seats[0].auto).toBeNull();
    expect(match.state!.turn).toBe(2);
  });

  it('does not wait for a player whose empire is gone', () => {
    const { match, empire, end } = versus();
    match.state!.empires[empire(1)].eliminated = true;
    expect(() => end(1)).toThrow('eliminated');
    end(0);
    expect(match.state!.turn).toBe(2);
  });

  it('tells a player why an order was not carried out', () => {
    const { match, empire, end } = versus();
    end(0, [{ type: 'setGovernor', empire: empire(1), system: homeOf(match.state!, empire(1)).id, governor: 'growth' }]);
    end(1);
    expect(match.seats[0].rejected).toEqual(['You can only give orders for your own empire']);
    expect(match.seats[1].rejected).toEqual([]);
  });
});

describe('notifications', () => {
  it('only ever posts to a browser maker’s push service', () => {
    expect(isPushEndpoint('https://fcm.googleapis.com/fcm/send/abc')).toBe(true);
    expect(isPushEndpoint('https://web.push.apple.com/abc')).toBe(true);
    expect(isPushEndpoint('https://updates.push.services.mozilla.com/wpush/v2/abc')).toBe(true);
    for (const bad of ['http://fcm.googleapis.com/x', 'https://192.168.1.1/x', 'https://localhost/x', 'https://fcm.googleapis.com.evil.test/x', 'https://fcm.googleapis.com:22/x', 'nonsense', 5]) {
      expect(isPushEndpoint(bad)).toBe(false);
    }
  });

  it('signs each request so the push service can check who sent it', () => {
    const keys = generateVapidKeys();
    const header = vapidHeader(keys, 'https://fcm.googleapis.com/fcm/send/abc', 'mailto:a@example.com', 1_000_000);
    const [, token, key] = /^vapid t=(\S+), k=(\S+)$/.exec(header)!;
    expect(key).toBe(keys.publicKey);
    const [head, claims, signature] = token.split('.');
    expect(JSON.parse(Buffer.from(claims, 'base64url').toString())).toEqual({ aud: 'https://fcm.googleapis.com', exp: 1000 + 43200, sub: 'mailto:a@example.com' });
    const point = Buffer.from(key, 'base64url');
    const publicKey = createPublicKey({
      key: { kty: 'EC', crv: 'P-256', x: point.subarray(1, 33).toString('base64url'), y: point.subarray(33).toString('base64url') },
      format: 'jwk',
    });
    expect(verify('sha256', Buffer.from(`${head}.${claims}`), { key: publicKey, dsaEncoding: 'ieee-p1363' }, Buffer.from(signature, 'base64url'))).toBe(true);
  });
});

describe('the server', () => {
  const cleanups: (() => void)[] = [];
  afterEach(() => {
    for (const cleanup of cleanups.splice(0)) cleanup();
  });

  it('loads a lobby saved when the number of computer powers was fixed up front, and starts it the new way', () => {
    const dir = mkdtempSync(join(tmpdir(), 'accord-'));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    const content = fixtureContent();
    const old = createMatch(content, 'ABCDEF', { name: 'Ann', faction: 'alpha', keyHash: 'a' }, SETTINGS);
    joinMatch(old, content, { name: 'Bo', faction: 'beta', keyHash: 'b' });
    mkdirSync(join(dir, 'matches'));
    writeFileSync(join(dir, 'matches', 'ABCDEF.json'), JSON.stringify({ ...old, settings: { ...old.settings, aiOpponents: 1 } }));

    const match = new Store(dir).matches.get('ABCDEF')!;
    expect(match.settings).toEqual(SETTINGS);
    startMatch(match, content, 0, 1, NO_COMPUTERS);
    expect(Object.keys(match.state!.empires)).toHaveLength(2);
  });

  async function serve(options: Partial<AppOptions> = {}) {
    const dir = mkdtempSync(join(tmpdir(), 'accord-'));
    const pages = join(dir, 'pages');
    mkdirSync(pages);
    writeFileSync(join(pages, 'index.html'), '<title>Accord</title>');
    const store = new Store(join(dir, 'data'));
    const pushed: string[] = [];
    const server: Server = createApp({
      content: fixtureContent(),
      store,
      pages,
      build: 'b1',
      maxGames: 3,
      pushSubject: 'mailto:a@example.com',
      push: async (_, endpoint) => (pushed.push(endpoint), 'sent'),
      ...options,
    });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    cleanups.push(() => {
      server.closeAllConnections();
      server.close();
      rmSync(dir, { recursive: true, force: true });
    });
    const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    async function call<T>(method: string, path: string, body?: unknown, token?: string, headers: Record<string, string> = {}) {
      const response = await fetch(origin + path, {
        method,
        headers: { ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...(token ? { Authorization: `Bearer ${token}` } : {}), ...headers },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const text = await response.text();
      return { status: response.status, body: (text.startsWith('{') ? JSON.parse(text) : text) as T };
    }
    return { dir, store, call, pushed };
  }

  const host = { name: 'Ann', faction: 'alpha', ...SETTINGS };

  it('takes two players from a new game through a turn, and keeps it on disk', async () => {
    const { dir, call, pushed } = await serve();
    const ann = (await call<SeatGrant>('POST', '/api/games', host)).body;
    expect(ann.code).toMatch(/^[A-Z2-9]{6}$/);
    const endpoint = 'https://fcm.googleapis.com/fcm/send/ann';
    await call('PUT', `/api/games/${ann.code}/push`, { endpoint }, ann.token);

    expect((await call('GET', `/api/games/${ann.code}`)).body).toMatchObject({ started: false, players: [{ name: 'Ann' }] });
    const bo = (await call<SeatGrant>('POST', `/api/games/${ann.code}/join`, { name: 'Bo', faction: 'beta' })).body;
    expect(pushed).toEqual([endpoint]);
    const started = (await call<MatchView>('POST', `/api/games/${ann.code}/start`, NO_COMPUTERS, ann.token)).body;
    expect(started.state!.turn).toBe(1);

    const orders = { turn: 1, commands: [], ready: true, autoTurns: 1 };
    await call('PUT', `/api/games/${ann.code}/orders`, orders, ann.token);
    const after = (await call<MatchView>('PUT', `/api/games/${ann.code}/orders`, orders, bo.token)).body;
    expect(after.state!.turn).toBe(2);
    expect(pushed).toEqual([endpoint, endpoint]);

    expect((await call('GET', `/api/games/${ann.code}?since=${after.version}`, undefined, ann.token)).status).toBe(204);
    const reopened = new Store(join(dir, 'data'));
    expect(reopened.matches.get(ann.code)!.state!.turn).toBe(2);
    expect(reopened.keys.publicKey).toBeTruthy();
  });

  it('forgets a device that has gone without undoing turns played meanwhile', async () => {
    const answers: ((result: 'gone') => void)[] = [];
    const { call, store } = await serve({ push: () => new Promise((resolve) => answers.push(resolve)) });
    const ann = (await call<SeatGrant>('POST', '/api/games', host)).body;
    const endpoint = 'https://fcm.googleapis.com/fcm/send/old';
    await call('PUT', `/api/games/${ann.code}/push`, { endpoint }, ann.token);
    const bo = (await call<SeatGrant>('POST', `/api/games/${ann.code}/join`, { name: 'Bo', faction: 'beta' })).body;
    await call('POST', `/api/games/${ann.code}/start`, NO_COMPUTERS, ann.token);
    const orders = { turn: 1, commands: [], ready: true, autoTurns: 1 };
    await call('PUT', `/api/games/${ann.code}/orders`, orders, ann.token);
    await call('PUT', `/api/games/${ann.code}/orders`, orders, bo.token);

    // The first notice, sent before the turn was played, only now comes back.
    answers[0]('gone');
    await new Promise((done) => setTimeout(done, 0));
    const match = store.matches.get(ann.code)!;
    expect(match.state!.turn).toBe(2);
    expect(match.seats[0].push).toEqual([]);
  });

  it('turns away a wrong key, a wrong code and an old page', async () => {
    const { call } = await serve();
    const ann = (await call<SeatGrant>('POST', '/api/games', host)).body;
    expect((await call('GET', `/api/games/${ann.code}`, undefined, 'guess')).status).toBe(401);
    expect((await call('GET', '/api/games/ZZZZZZ')).status).toBe(404);
    expect((await call('GET', '/api/games/..%2F..')).status).toBe(404);
    const old = await call('GET', `/api/games/${ann.code}`, undefined, ann.token, { 'X-Accord-Build': 'b0' });
    expect(old).toMatchObject({ status: 409, body: { code: 'reload' } });
  });

  it('takes only JSON, and only so much of it', async () => {
    const { call } = await serve();
    expect((await call('POST', '/api/games', host, undefined, { 'Content-Type': 'text/plain' })).status).toBe(415);
    expect((await call('POST', '/api/games', { ...host, name: 'x'.repeat(600_000) })).status).toBe(413);
  });

  it('asks for its key before making a game, when it has one', async () => {
    const { call } = await serve({ createKey: 'open sesame' });
    expect((await call('GET', '/api/hello')).body).toMatchObject({ accord: true, needsCreateKey: true });
    expect((await call('POST', '/api/games', host)).status).toBe(403);
    expect((await call('POST', '/api/games', { ...host, createKey: 'open sesame' })).status).toBe(201);
  });

  it('limits how many games it holds and how fast codes can be guessed', async () => {
    const { call } = await serve();
    for (let i = 0; i < 3; i++) expect((await call('POST', '/api/games', host)).status).toBe(201);
    expect((await call('POST', '/api/games', host)).status).toBe(503);
    let last = 0;
    for (let i = 0; i < 40; i++) last = (await call('GET', '/api/games/ZZZZZZ', undefined, i % 2 ? 'a-key' : undefined)).status;
    expect(last).toBe(429);
  });

  it('serves the game’s pages and nothing outside them', async () => {
    const { call } = await serve();
    expect((await call('GET', '/')).body).toContain('Accord');
    for (const path of ['/..%2fdata%2fvapid.json', '/%2e%2e%2fdata/vapid.json', '/data/vapid.json', '/missing.js']) {
      expect((await call('GET', path)).status).toBe(404);
    }
  });

});
