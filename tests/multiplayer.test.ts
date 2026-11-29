import { describe, expect, it } from 'vitest';
import { runAgent } from '../src/ai/agent';
import { standardAgent } from '../src/ai/standardAgent';
import { MAX_ORDERS, playerOrder, resolveOrders } from '../src/game/orders';
import { eventsFor } from '../src/game/report';
import { playTurn } from '../src/game/turn';
import { loadContent } from '../src/data';
import {
  PROVISIONAL_ID,
  checkInvariants,
  clientStateFor,
  createGame,
  creditIncome,
  empireSupport,
  getColonyEconomy,
  getEmpireView,
  hasMet,
  idleReport,
  parseCommand,
  processTurn,
  redactFor,
  sortedKeys,
  submitCommand,
  victoryPaths,
  type Command,
  type Content,
  type EmpireId,
  type GameState,
  type TurnEvent,
} from '../src/sim';
import { ALPHA, BETA, addFleet, fixtureContent, homeOf, introduce, newGame } from './fixture';

/** A fixture game where both empires are players. */
function versus(seed = 1) {
  const game = newGame(seed);
  game.state.empires[ALPHA].controller = 'human';
  game.state.empires[BETA].controller = 'human';
  return game;
}

/** Plans commands one by one on the player's own copy, as their browser would. */
function plan(state: GameState, content: Content, empire: EmpireId, build: (own: GameState) => Command): { own: GameState; commands: Command[]; add: (build: (own: GameState) => Command) => void } {
  const session = {
    own: clientStateFor(state, empire, content),
    commands: [] as Command[],
    add(next: (own: GameState) => Command) {
      const command = next(session.own);
      const result = submitCommand(session.own, command, content);
      if (!result.ok) throw new Error(result.error.message);
      session.own = result.value;
      session.commands.push(command);
    },
  };
  session.add(build);
  return session;
}

describe("a player's copy of the game", () => {
  it('shows rival ships in sight but not what they are doing', () => {
    const { state, content } = versus(5);
    const near = addFleet(state, content, BETA, homeOf(state, ALPHA).sector, ['frigate']);
    near.destination = { ...homeOf(state, BETA).sector };
    near.order = 'invade';
    near.stance = 'raid';
    const seen = redactFor(state, ALPHA, content).fleets[near.id];
    expect(seen).toEqual({ ...near, destination: null, order: 'none', stance: 'engage' });
  });

  it('starts ids where they cannot match real ones, and says nothing about the real counter', () => {
    const { state, content } = versus(5);
    state.nextId = 77;
    expect(clientStateFor(state, ALPHA, content).nextId).toBe(PROVISIONAL_ID);
  });

  it('knows of a rival that has found it, offer or not', () => {
    const { state, content } = versus(5);
    state.empires[BETA].knownSystems[homeOf(state, ALPHA).id] = ALPHA;
    expect(hasMet(clientStateFor(state, ALPHA, content), ALPHA, BETA)).toBe(true);
  });

  /** Everything a screen asks the sim about one's own empire must answer the same on the copy. */
  function expectSameAnswers(state: GameState, content: Content): void {
    for (const empire of sortedKeys(state.empires)) {
      if (state.empires[empire].eliminated) continue;
      const own = clientStateFor(state, empire, content);
      const real = getEmpireView(state, empire, content);
      const copy = getEmpireView(own, empire, content);
      expect(copy.visible).toEqual(real.visible);
      expect(copy.systems).toEqual(real.systems);
      expect(copy.territory).toEqual(real.territory);
      expect(copy.contested).toEqual(real.contested);
      expect(copy.fleets.map((f) => [f.id, f.ships])).toEqual(real.fleets.map((f) => [f.id, f.ships]));
      for (const system of Object.values(state.systems)) {
        if (system.colony?.owner === empire) expect(getColonyEconomy(own, system.id, content)).toEqual(getColonyEconomy(state, system.id, content));
      }
      expect(creditIncome(own, empire, content, 0)).toEqual(creditIncome(state, empire, content, 0));
      expect(empireSupport(own, empire, content)).toEqual(empireSupport(state, empire, content));
      expect(victoryPaths(own, empire, content)).toEqual(victoryPaths(state, empire, content));
      expect(idleReport(own, empire, content)).toEqual(idleReport(state, empire, content));
      for (const other of sortedKeys(state.empires)) expect(hasMet(own, empire, other)).toBe(hasMet(state, empire, other));
    }
  }

  it('answers the same as the real game about one’s own empire, all through a five-power game', () => {
    const gameContent = loadContent();
    const factions = sortedKeys(gameContent.factions);
    let state = createGame({ seed: 3, galaxyPreset: 'small', empires: factions.map((faction) => ({ faction, controller: 'ai' as const })) }, gameContent);
    for (let turn = 1; turn <= 120 && state.winner === null; turn++) {
      state = playTurn(state, gameContent).state;
      if (turn % 10 === 0) expectSameAnswers(state, gameContent);
    }
  });
});

describe('checking the shape of an order', () => {
  it('passes a good command through unchanged', () => {
    const commands: Command[] = [
      { type: 'moveFleet', empire: ALPHA, fleet: 'flt-00001' as never, to: { x: 1, y: 2 } },
      { type: 'answerOffer', empire: ALPHA, offer: 'off-00002', accept: false },
      { type: 'runOperation', empire: ALPHA, target: BETA, kind: 'stealResearch', system: null },
      { type: 'proposeTreaty', empire: ALPHA, to: BETA, treaty: 'peace', terms: { credits: 10, systems: [] } },
    ];
    for (const command of commands) expect(parseCommand(JSON.parse(JSON.stringify(command)))).toEqual(command);
  });

  it.each([
    ['nothing', null],
    ['a list', []],
    ['an unknown type', { type: 'winGame', empire: 'e1' }],
    ['a built-in name as the type', { type: 'constructor', empire: 'e1' }],
    ['a missing field', { type: 'moveFleet', empire: 'e1', fleet: 'flt-00001' }],
    ['an extra field', { type: 'stopFleet', empire: 'e1', fleet: 'flt-00001', cheat: true }],
    ['a built-in name as an id', { type: 'buyOut', empire: 'e1', system: '__proto__' }],
    ['another built-in name', { type: 'enqueueBuild', empire: 'e1', system: 's1', building: 'toString' }],
    ['a negative gift', { type: 'giftCredits', empire: 'e1', to: 'e2', amount: -5 }],
    ['a fraction', { type: 'courtMinor', empire: 'e1', system: 's1', points: 1.5 }],
    ['text for a number', { type: 'setIntelSplit', empire: 'e1', percent: '50' }],
    ['an unknown operation', { type: 'runOperation', empire: 'e1', target: 'e2', kind: 'assassinate', system: null }],
    ['a bad list entry', { type: 'splitFleet', empire: 'e1', fleet: 'flt-00001', ships: ['shp-00002', 7] }],
  ])('rejects %s', (_, value) => {
    expect(parseCommand(value)).toBeNull();
  });
});

describe('resolving everyone’s orders', () => {
  it('takes turns at going first', () => {
    const { state } = versus();
    expect(playerOrder(state)).toEqual([ALPHA, BETA]);
    expect(playerOrder({ ...state, turn: 2 })).toEqual([BETA, ALPHA]);
  });

  it('applies both players’ orders and leaves the starting state alone', () => {
    const { state, content } = versus();
    const before = JSON.stringify(state);
    const orders = {
      [ALPHA]: [{ type: 'setGovernor', empire: ALPHA, system: homeOf(state, ALPHA).id, governor: 'industry' }],
      [BETA]: [{ type: 'setGovernor', empire: BETA, system: homeOf(state, BETA).id, governor: 'research' }],
    };
    const { prepared, rejected } = resolveOrders(state, content, orders);
    expect(rejected).toEqual([]);
    expect(homeOf(prepared, ALPHA).colony!.governor).toBe('industry');
    expect(homeOf(prepared, BETA).colony!.governor).toBe('research');
    expect(JSON.stringify(state)).toBe(before);
  });

  it('refuses orders for another empire and things that are not orders, and carries out the rest', () => {
    const { state, content } = versus();
    const { prepared, rejected } = resolveOrders(state, content, {
      [ALPHA]: [
        { type: 'setGovernor', empire: BETA, system: homeOf(state, BETA).id, governor: 'growth' },
        'nonsense',
        { type: 'setGovernor', empire: ALPHA, system: homeOf(state, ALPHA).id, governor: 'growth' },
      ],
    });
    expect(rejected.map((r) => [r.index, r.error.code])).toEqual([
      [0, 'notOwner'],
      [1, 'malformed'],
    ]);
    expect(homeOf(prepared, ALPHA).colony!.governor).toBe('growth');
    expect(homeOf(prepared, BETA).colony!.governor).toBe(homeOf(state, BETA).colony!.governor);
  });

  it('ignores orders for an empire the computer plays', () => {
    const { state, content } = versus();
    state.empires[BETA].controller = 'ai';
    const { rejected } = resolveOrders(state, content, { [BETA]: ['nonsense'] });
    expect(rejected).toEqual([]);
  });

  it('reads no more than the most orders a turn may hold', () => {
    const { state, content } = versus();
    const { rejected } = resolveOrders(state, content, { [ALPHA]: Array(MAX_ORDERS + 5).fill(null) });
    expect(rejected).toHaveLength(MAX_ORDERS);
  });

  it('translates the ids of fleets split off while planning', () => {
    const { state, content } = versus();
    const sector = homeOf(state, ALPHA).sector;
    const fleet = addFleet(state, content, ALPHA, sector, ['frigate', 'frigate', 'frigate']);
    const rival = addFleet(state, content, BETA, homeOf(state, BETA).sector, ['frigate', 'frigate']);
    const [, second, third] = fleet.ships.map((s) => s.id);
    const newFleet = (own: GameState, ship: string) => Object.values(own.fleets).find((f) => f.id !== fleet.id && f.ships.some((s) => s.id === ship))!;

    const alpha = plan(state, content, ALPHA, () => ({ type: 'splitFleet', empire: ALPHA, fleet: fleet.id, ships: [second, third] }));
    alpha.add((own) => ({ type: 'splitFleet', empire: ALPHA, fleet: newFleet(own, third).id, ships: [third] }));
    alpha.add((own) => ({ type: 'setStance', empire: ALPHA, fleet: newFleet(own, third).id, stance: 'evade' }));
    // Turn 2: Beta goes first and takes a fleet id before Alpha's are made.
    state.turn = 2;
    const beta = plan(state, content, BETA, () => ({ type: 'splitFleet', empire: BETA, fleet: rival.id, ships: [rival.ships[0].id] }));

    const { prepared, rejected } = resolveOrders(state, content, { [ALPHA]: alpha.commands, [BETA]: beta.commands });
    expect(rejected).toEqual([]);
    expect(newFleet(prepared, third).stance).toBe('evade');
    expect(newFleet(prepared, second).stance).toBe('engage');
    expect(checkInvariants(prepared, content)).toEqual([]);
  });

  it('translates the id of a ship hired while planning', () => {
    const { state, content } = versus();
    content.factions[state.empires[ALPHA].faction].traits.hiresMercenaries = true;
    state.empires[ALPHA].credits = 10_000;
    const home = homeOf(state, ALPHA);
    home.colony!.buildings['shipyard' as never] = 1;
    // Beta's hidden ships have moved the real counter along.
    addFleet(state, content, BETA, homeOf(state, BETA).sector, ['frigate']);

    const alpha = plan(state, content, ALPHA, () => ({ type: 'hireMercenaries', empire: ALPHA, system: home.id, hull: 'frigate' as never }));
    alpha.add((own) => {
      const hired = Object.values(own.fleets).find((f) => f.owner === ALPHA)!;
      return { type: 'moveFleet', empire: ALPHA, fleet: hired.id, to: { x: home.sector.x > 0 ? home.sector.x - 1 : 1, y: home.sector.y } };
    });

    const { prepared, rejected } = resolveOrders(state, content, { [ALPHA]: alpha.commands });
    expect(rejected).toEqual([]);
    expect(Object.values(prepared.fleets).find((f) => f.owner === ALPHA)!.destination).not.toBeNull();
  });

  it('refuses an order the other player’s got in ahead of, and says why', () => {
    const { state, content } = versus();
    introduce(state, ALPHA, BETA);
    const offer = (empire: EmpireId, to: EmpireId) => [{ type: 'proposeTreaty', empire, to, treaty: 'openBorders' }];
    const { prepared, rejected } = resolveOrders(state, content, { [ALPHA]: offer(ALPHA, BETA), [BETA]: offer(BETA, ALPHA) });
    expect(prepared.offers).toHaveLength(1);
    expect(rejected).toMatchObject([{ empire: BETA, index: 0, error: { code: 'badTreaty' } }]);
  });

  it('refuses an order that relies on what the player cannot see', () => {
    const { state, content } = versus(5);
    const hidden = Object.values(state.systems).find((s) => !(s.id in state.empires[ALPHA].knownSystems))!;
    const fleet = addFleet(state, content, ALPHA, homeOf(state, ALPHA).sector, ['colony_ship']);
    const { rejected } = resolveOrders(state, content, {
      [ALPHA]: [{ type: 'coloniseSystem', empire: ALPHA, fleet: fleet.id, system: hidden.id }],
    });
    expect(rejected).toMatchObject([{ error: { code: 'unknownSystem' } }]);
  });

  it('carries out everything a player planned through a long game', () => {
    const content = fixtureContent();
    let { state } = newGame(4, 'peopled');
    state.empires[ALPHA].controller = 'human';
    let memory = null as ReturnType<typeof runAgent>['memory'] | null;
    let sent = 0;
    for (let turn = 0; turn < 80 && state.winner === null && !state.empires[ALPHA].eliminated; turn++) {
      // The standard AI stands in for the player, seeing only what their browser would.
      const result = standardAgent(clientStateFor(state, ALPHA, content), ALPHA, content, memory);
      memory = result.memory;
      sent += result.commands.length;
      const { prepared, rejected } = resolveOrders(state, content, { [ALPHA]: result.commands });
      expect(rejected).toEqual([]);
      state = processTurn(prepared, content).state;
    }
    expect(sent).toBeGreaterThan(20);
  });
});

describe('the turn report each player is sent', () => {
  it('holds their own news and the public news, and nothing else', () => {
    const { state } = versus();
    const mine = homeOf(state, ALPHA).id;
    const theirs = homeOf(state, BETA).id;
    const events: TurnEvent[] = [
      { type: 'populationGrew', system: mine, population: 11 },
      { type: 'populationGrew', system: theirs, population: 11 },
      { type: 'researchCompleted', empire: BETA, field: 'weapons', level: 1 },
      { type: 'covertAction', empire: ALPHA, kind: 'sabotage', system: mine },
      { type: 'operation', empires: [BETA], report: { by: BETA, target: ALPHA, kind: 'sabotage', system: mine, chance: 50, roll: 10, outcome: 'success', effect: 'x' } },
      { type: 'warDeclared', by: BETA, on: ALPHA },
    ];
    expect(eventsFor(state, state, events, ALPHA)).toEqual([events[0], events[3], events[5]]);
  });

  it('sends news of a colony given up for peace to its new owner', () => {
    const { state } = versus();
    const system = homeOf(state, BETA).id;
    state.cessions.push({ system, from: BETA, to: ALPHA });
    const events: TurnEvent[] = [{ type: 'populationGrew', system, population: 11 }];
    expect(eventsFor(state, state, events, ALPHA)).toEqual(events);
    expect(eventsFor(state, state, events, BETA)).toEqual([]);
  });
});
