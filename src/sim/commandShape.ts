/**
 * Checks that something received from outside (another player's browser) is
 * shaped like a command. `validateCommand` decides whether a command is legal
 * and trusts its types; this is what makes that trust safe.
 */
import type { Command } from './commands';
import {
  FIELDS,
  GOVERNORS,
  OPERATION_KINDS,
  OUTPUT_KINDS,
  STANCES,
  TREATY_TYPES,
} from './types';

/** Returns a clean copy of the value, or undefined if it does not fit. */
type Check = (value: unknown) => unknown;

/** Longest list (of ships or colonies) a command may carry. */
const MAX_LIST = 500;
const MAX_NOTE = 200;

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** An id is a short plain word that is not a built-in property name, so it cannot reach a prototype. */
const id: Check = (v) => (typeof v === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(v) && !(v in Object.prototype) ? v : undefined);
const integer: Check = (v) => (Number.isSafeInteger(v) ? v : undefined);
const count: Check = (v) => (Number.isSafeInteger(v) && (v as number) >= 0 ? v : undefined);
const boolean: Check = (v) => (typeof v === 'boolean' ? v : undefined);
const text: Check = (v) => (typeof v === 'string' ? v.slice(0, MAX_NOTE) : undefined);
const oneOf =
  (options: readonly string[]): Check =>
  (v) =>
    typeof v === 'string' && options.includes(v) ? v : undefined;
const nullable =
  (check: Check): Check =>
  (v) =>
    v === null ? null : check(v);
const optional = (check: Check): Check & { optional: true } => Object.assign((v: unknown) => check(v), { optional: true as const });

const listOf =
  (check: Check): Check =>
  (v) => {
    if (!Array.isArray(v) || v.length > MAX_LIST) return undefined;
    const out = v.map(check);
    return out.includes(undefined) ? undefined : out;
  };

/** An object with exactly these keys (optional ones may be missing) and nothing else. */
const shape =
  (fields: Record<string, Check>): Check =>
  (v) => {
    if (!isObject(v) || Object.keys(v).some((key) => !Object.hasOwn(fields, key))) return undefined;
    const out: Record<string, unknown> = {};
    for (const [key, check] of Object.entries(fields)) {
      if (!Object.hasOwn(v, key) || v[key] === undefined) {
        if ('optional' in check) continue;
        return undefined;
      }
      const value = check(v[key]);
      if (value === undefined) return undefined;
      out[key] = value;
    }
    return out;
  };

const each = (keys: readonly string[], check: Check): Check => shape(Object.fromEntries(keys.map((key) => [key, check])));
const sector = shape({ x: integer, y: integer });

type Fields<T extends Command['type']> = Record<Exclude<keyof Extract<Command, { type: T }>, 'type'>, Check>;

/** The fields of every command. A new command does not compile until it is listed here. */
const SHAPES: { [T in Command['type']]: Fields<T> } = {
  setAllocation: { empire: id, system: id, allocation: each(OUTPUT_KINDS, count) },
  setGovernor: { empire: id, system: id, governor: oneOf(GOVERNORS) },
  adjustWorkers: { empire: id, system: id, pinned: each(OUTPUT_KINDS, count) },
  capWorkers: { empire: id, system: id, capped: each(OUTPUT_KINDS, nullable(count)) },
  placeWorkers: { empire: id, system: id, output: oneOf(OUTPUT_KINDS), workers: count },
  enqueueBuild: { empire: id, system: id, building: id },
  enqueueShip: { empire: id, system: id, hull: id },
  enqueueRefit: { empire: id, system: id, ship: id, hull: id },
  dequeueBuild: { empire: id, system: id, index: count },
  moveBuild: { empire: id, system: id, from: count, to: count },
  setResearchAllocation: { empire: id, allocation: each(FIELDS, count) },
  moveFleet: { empire: id, fleet: id, to: sector },
  stopFleet: { empire: id, fleet: id },
  coloniseSystem: { empire: id, fleet: id, system: id },
  buildOutpost: { empire: id, fleet: id },
  invadeSystem: { empire: id, fleet: id, system: id },
  setStance: { empire: id, fleet: id, stance: oneOf(STANCES) },
  declareWar: { empire: id, on: id },
  proposeTreaty: { empire: id, to: id, treaty: oneOf(TREATY_TYPES), terms: optional(shape({ credits: count, systems: listOf(id) })) },
  answerOffer: { empire: id, offer: id, accept: boolean, note: optional(text) },
  breakTreaty: { empire: id, with: id, treaty: oneOf(TREATY_TYPES) },
  buyOut: { empire: id, system: id },
  giftCredits: { empire: id, to: id, amount: count },
  buyMembership: { empire: id, system: id },
  hireMercenaries: { empire: id, system: id, hull: id },
  setIntelSplit: { empire: id, percent: count },
  runOperation: { empire: id, target: id, kind: oneOf(OPERATION_KINDS), system: nullable(id) },
  courtMinor: { empire: id, system: id, points: count },
  mergeFleets: { empire: id, from: id, into: id },
  splitFleet: { empire: id, fleet: id, ships: listOf(id) },
};

/** A clean copy of a well-formed command, or null. It says nothing about whether the command is legal. */
export function parseCommand(value: unknown): Command | null {
  if (!isObject(value) || typeof value.type !== 'string' || !Object.hasOwn(SHAPES, value.type)) return null;
  const { type, ...rest } = value;
  const fields = shape(SHAPES[type as Command['type']])(rest);
  return fields === undefined ? null : ({ type, ...(fields as object) } as Command);
}
