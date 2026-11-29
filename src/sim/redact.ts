import type { Content } from './content';
import { sectorKey } from './geometry';
import { sortedKeys, type EmpireId, type SystemId } from './ids';
import { newResearchState } from './research';
import type { GameState } from './types';
import { getEmpireView } from './view';

/**
 * The game as one empire knows it: a copy of the state with everything fog of
 * war hides taken out. AI players are only ever given this, so they cannot
 * cheat, and every sim query works on it unchanged.
 *
 * - Systems never scanned keep their position (stars are visible from afar)
 *   but lose their name and planets.
 * - A rival colony in sight keeps its owner and population only; one out of
 *   sight is removed (the last owner seen stays in the empire's knownSystems).
 * - Rival fleets out of sight are removed; those in sight keep their ships but
 *   not their destination, order or stance.
 * - Rival empires keep their faction but lose research, pools, knowledge, and
 *   their home system unless this empire has found it.
 * - The seed, the RNG state and other players' AI memory are blanked.
 *
 * Commands that are legal on the redacted state are legal on the real one.
 */
export function redactFor(state: GameState, empireId: EmpireId, content: Content): GameState {
  const view = getEmpireView(state, empireId, content);
  const known = structuredClone(state);

  known.seed = 0;
  known.rng = [0, 0, 0, 0];
  known.agentMemory = empireId in state.agentMemory ? ({ [empireId]: known.agentMemory[empireId] } as GameState['agentMemory']) : {};

  for (const id of sortedKeys(known.systems)) {
    const system = known.systems[id];
    const sight = view.systems[id];
    if (!sight.known) {
      system.name = '';
      system.planets = [];
      system.colony = null;
      system.minor = null;
    } else if (!sight.visible) {
      system.colony = null;
    } else if (system.colony && system.colony.owner !== empireId) {
      system.colony = {
        owner: system.colony.owner,
        population: system.colony.population,
        growthProgress: 0,
        foodStock: 0,
        allocation: { food: 0, industry: 0, energy: 0, intel: 0, research: 0 },
        governor: 'manual',
        buildings: {},
        buildQueue: [],
        morale: 100,
        moraleEffects: [],
        unrestTurns: 0,
      pinned: { food: 0, industry: 0, energy: 0, intel: 0, research: 0 },
      capped: { food: null, industry: null, energy: null, intel: null, research: null },
        minorRace: system.colony.minorRace,
      };
    }
    // An empire knows how a minor race feels about itself, not about its rivals.
    if (system.minor) {
      const own = system.minor.attitude[empireId];
      system.minor.attitude = (own === undefined ? {} : { [empireId]: own }) as typeof system.minor.attitude;
      if (system.minor.leader !== empireId) {
        system.minor.leader = null;
        system.minor.leadTurns = 0;
      }
    }
  }

  const shown = new Set(view.fleets.map((f) => f.id));
  for (const id of sortedKeys(known.fleets)) {
    const fleet = known.fleets[id];
    // Out of sight, or cloaked: either way this empire does not know it is there.
    if (fleet.owner === empireId) continue;
    if (!shown.has(id)) {
      delete known.fleets[id];
      continue;
    }
    // Ships can be seen; what they have been told to do cannot.
    fleet.destination = null;
    fleet.order = 'none';
    fleet.stance = 'engage';
  }

  const mine = state.empires[empireId].knownSystems;
  for (const id of sortedKeys(known.empires)) {
    if (id === empireId) continue;
    const rival = known.empires[id];
    rival.research = newResearchState();
    rival.intelPool = 0;
    rival.credits = 0;
    rival.knownSystems = {};
    rival.lastWarTurn = 0;
    rival.intelSplit = 0;
    rival.revealedUntil = {};
    // A rival's counter-intel is known only while it is under surveillance.
    if ((state.empires[empireId].revealedUntil[id] ?? -1) < state.turn) rival.counterIntel = 0;
    if (mine[rival.homeSystem] !== id) rival.homeSystem = '' as SystemId;
  }

  // Treaties are public. Offers, orders and memories are not, except the ones this empire is part of:
  // it knows what it thinks of others and what they think of it, but not what they think of each other.
  known.offers = known.offers.filter((o) => o.from === empireId || o.to === empireId);
  known.operations = known.operations.filter((o) => o.by === empireId);
  known.pendingEvents = [];
  known.pledges = known.pledges.filter((p) => p.empire === empireId || p.system in mine);
  known.cessions = known.cessions.filter((c) => c.from === empireId || c.to === empireId);
  const opinions = {} as GameState['opinions'];
  for (const of of sortedKeys(known.opinions)) {
    for (const about of sortedKeys(known.opinions[of])) {
      if (of === empireId || about === empireId) (opinions[of] ??= {})[about] = known.opinions[of][about];
    }
  }
  known.opinions = opinions;

  return known;
}

/**
 * Where the id counter of a player's own copy of the game starts. Fleets, ships
 * and offers they create while planning get ids from here up, which never match
 * a real one; the server translates them when the orders are resolved.
 */
export const PROVISIONAL_ID = 1_000_000_000;

/**
 * The state sent to a human player in a multiplayer game, to plan their turn on:
 * `redactFor`, with two differences.
 * - The id counter starts at PROVISIONAL_ID, so it says nothing about what
 *   rivals have built.
 * - A rival that has found one of this empire's systems keeps a record of one,
 *   so the two count as having met (`hasMet`) here as they do on the real state
 *   and an offer from that rival can be answered.
 */
export function clientStateFor(state: GameState, empireId: EmpireId, content: Content): GameState {
  const view = redactFor(state, empireId, content);
  view.nextId = PROVISIONAL_ID;
  for (const id of sortedKeys(state.empires)) {
    if (id === empireId) continue;
    const theirs = state.empires[id].knownSystems;
    const found = sortedKeys(theirs).find((system) => theirs[system] === empireId);
    if (found) view.empires[id].knownSystems = { [found]: empireId } as Record<SystemId, EmpireId>;
  }
  return view;
}
