import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApi, type Api } from '../src/game/online/api';
import type { SeatGrant } from '../src/game/online/protocol';
import { forgetSeat, inviteLink, keepSeat, listSeats, parseInvite, parseSeatLink, seatLink } from '../src/game/online/seats';
import { createOnlineSession, type OnlineSession } from '../src/game/online/session';
import { createApp } from '../src/server/app';
import { Store } from '../src/server/store';
import type { Content, Governor } from '../src/sim';
import { fixtureContent } from './fixture';

describe('seat links', () => {
  it('reads back the links it makes', () => {
    const seat = { code: 'ABC234', token: 'aB_-9' };
    const link = seatLink('https://host.test/accord/#join=XYZ', seat);
    expect(link).toBe('https://host.test/accord/#seat=ABC234.aB_-9');
    expect(parseSeatLink(link)).toEqual(seat);
    expect(parseSeatLink('#seat=abc234.aB_-9')).toEqual(seat);
    expect(parseSeatLink('https://host.test/')).toBeNull();
    expect(parseInvite(new URL(inviteLink('https://host.test/', 'ABC234')).hash)).toBe('ABC234');
    expect(parseInvite('#battle')).toBeNull();
  });

  it('keeps seats in storage, newest first, and copes without it', () => {
    const items = new Map<string, string>();
    const storage = {
      getItem: (k: string) => items.get(k) ?? null,
      setItem: (k: string, v: string) => void items.set(k, v),
      removeItem: (k: string) => void items.delete(k),
    };
    const one = { code: 'AAAAAA', token: '1' };
    const two = { code: 'BBBBBB', token: '2' };
    keepSeat(one, storage);
    keepSeat(two, storage);
    keepSeat(one, storage);
    expect(listSeats(storage)).toEqual([one, two]);
    forgetSeat(one, storage);
    expect(listSeats(storage)).toEqual([two]);
    items.set('accord.online', 'not json');
    expect(listSeats(storage)).toEqual([]);
    expect(() => keepSeat(one, null)).not.toThrow();
  });
});

describe('an online session', () => {
  let server: Server;
  let dir: string;
  let api: Api;
  let content: Content;
  let offline = false;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'accord-'));
    mkdirSync(join(dir, 'pages'));
    content = fixtureContent();
    server = createApp({
      content,
      store: new Store(join(dir, 'data')),
      pages: join(dir, 'pages'),
      build: 'dev',
      maxGames: 50,
      pushSubject: 'mailto:a@example.com',
      push: async () => 'sent',
    });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    api = createApi((path, init) => (offline ? Promise.reject(new Error('down')) : fetch(`${origin}/${String(path)}`, init)));
  });

  afterAll(() => {
    server.closeAllConnections();
    server.close();
    rmSync(dir, { recursive: true, force: true });
  });

  /** A started game with a session for each of its two players. */
  async function game() {
    const ann = await api.create({ name: 'Ann', faction: 'alpha', preset: 'tiny', difficulty: 'normal' });
    const bo = await api.join(ann.code, { name: 'Bo', faction: 'beta' });
    await api.start(ann, { computers: [] });
    const open = async (seat: SeatGrant) => createOnlineSession(content, api, seat, (await api.view(seat))!);
    return { ann: await open(ann), bo: await open(bo), open, seats: { ann, bo } };
  }

  const govern = (session: OnlineSession, governor: Governor) => {
    const { state, player } = session.getSnapshot();
    return session.dispatch({ type: 'setGovernor', empire: player, system: state.empires[player].homeSystem, governor });
  };
  const governorOf = (session: OnlineSession) => {
    const { state, player } = session.getSnapshot();
    return state.systems[state.empires[player].homeSystem].colony!.governor;
  };
  /** Waits for every request the session has queued. */
  const settle = async (session: OnlineSession) => {
    await session.flush();
    await session.flush();
  };

  it('is offered only by a multiplayer server', async () => {
    expect(await api.hello()).toMatchObject({ accord: true });
    expect(await createApi(async () => new Response('<!doctype html>')).hello()).toBeNull();
    expect(await createApi(async () => new Response('Not found', { status: 404 })).hello()).toBeNull();
  });

  it('shows orders at once and keeps them on the server until the turn is ended', async () => {
    const { ann, open, seats } = await game();
    expect(govern(ann, 'industry')).toBe(true);
    expect(governorOf(ann)).toBe('industry');
    await settle(ann);
    // Another device opening the same seat sees the same plans.
    expect(governorOf(await open(seats.ann))).toBe('industry');
    expect(ann.getSnapshot().online!.waiting).toBe(false);
  });

  it('plays the turn once both have ended it', async () => {
    const { ann, bo } = await game();
    govern(ann, 'research');
    ann.endTurn();
    expect(ann.getSnapshot().online!.waiting).toBe(true);
    expect(govern(ann, 'growth')).toBe(false);
    expect(ann.getSnapshot().lastError!.message).toContain('take it back');
    await settle(ann);
    expect(ann.getSnapshot().state.turn).toBe(1);

    bo.endTurn();
    await settle(bo);
    expect(bo.getSnapshot().state.turn).toBe(2);
    await ann.refresh();
    const after = ann.getSnapshot();
    expect(after.state.turn).toBe(2);
    expect(after.online).toMatchObject({ waiting: false, rejected: [], problem: null });
    expect(after.turnsPlayed).toBe(1);
    expect(governorOf(ann)).toBe('research');
  });

  it('can take an ended turn back', async () => {
    const { ann, bo } = await game();
    ann.endTurn();
    ann.takeBack();
    expect(govern(ann, 'growth')).toBe(true);
    await settle(ann);
    bo.endTurn();
    await settle(bo);
    expect(bo.getSnapshot().state.turn).toBe(1);
  });

  it('catches up when its orders arrive after the turn was played', async () => {
    const { ann, bo, open, seats } = await game();
    const elsewhere = await open(seats.ann);
    elsewhere.endTurn();
    await settle(elsewhere);
    bo.endTurn();
    await settle(bo);
    govern(ann, 'industry');
    await settle(ann);
    expect(ann.getSnapshot().state.turn).toBe(2);
    expect(ann.getSnapshot().online!.problem).toBeNull();
  });

  it('says when the server cannot be reached, and lets the player end the turn again', async () => {
    const { ann } = await game();
    offline = true;
    try {
      govern(ann, 'industry');
      ann.endTurn();
      await settle(ann);
      expect(ann.getSnapshot().online).toMatchObject({ waiting: false, problem: 'Cannot reach the server' });
    } finally {
      offline = false;
    }
    ann.endTurn();
    await settle(ann);
    expect(ann.getSnapshot().online).toMatchObject({ waiting: true, problem: null });
    expect(governorOf(ann)).toBe('industry');
  });
});
