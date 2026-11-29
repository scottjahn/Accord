import type { Agent } from '../ai/agent';
import {
  applyValidated,
  clientStateFor,
  parseCommand,
  sortedKeys,
  validateCommand,
  type Command,
  type CommandError,
  type Content,
  type EmpireId,
  type GameState,
} from '../sim';
import { prepareTurn, type AgentPicker } from './turn';

/** Most orders one player may send for a turn. */
export const MAX_ORDERS = 2000;

/** An order that was not carried out, and why. */
export interface RejectedOrder {
  empire: EmpireId;
  /** Its place in that player's list. */
  index: number;
  /** Null if what was sent was not a command at all. */
  command: Command | null;
  error: CommandError | { code: 'malformed'; message: string };
}

/** Human empires in the order their orders are applied: who goes first rotates each turn. */
export function playerOrder(state: GameState): EmpireId[] {
  const humans = sortedKeys(state.empires).filter((id) => state.empires[id].controller === 'human' && !state.empires[id].eliminated);
  if (humans.length === 0) return humans;
  const first = (state.turn - 1) % humans.length;
  return [...humans.slice(first), ...humans.slice(0, first)];
}

const COUNTED_ID = /^(flt|shp|off|out)-(\d+)$/;

/** Swaps any id made while planning for the one the real game gave the same thing. */
function translate(command: Command, ids: Map<number, number>): Command {
  const swap = (value: unknown): unknown => {
    const match = typeof value === 'string' ? COUNTED_ID.exec(value) : null;
    const real = match ? ids.get(Number(match[2])) : undefined;
    return real === undefined ? value : `${match![1]}-${String(real).padStart(5, '0')}`;
  };
  const entries = Object.entries(command).map(([key, value]) => [key, Array.isArray(value) ? value.map(swap) : swap(value)]);
  return Object.fromEntries(entries) as Command;
}

/**
 * Applies the orders every human player sent for one turn, then lets the AI
 * empires act, and returns the state ready for `processTurn`.
 *
 * `start` is the state the turn began with: each player planned on
 * `clientStateFor(start, empire)`, one command after another, and their list is
 * replayed the same way. An order must be legal both there, so it cannot probe
 * what fog hides, and on the real state, where another player's orders may have
 * got in first. Orders that fail are skipped and listed; the rest still apply.
 * Orders sent for an empire that is not a living human player are ignored.
 */
export function resolveOrders(
  start: GameState,
  content: Content,
  orders: Readonly<Record<EmpireId, readonly unknown[]>>,
  pick?: AgentPicker | ((state: GameState, empireId: EmpireId) => Agent),
): { prepared: GameState; rejected: RejectedOrder[] } {
  const current = structuredClone(start);
  const rejected: RejectedOrder[] = [];

  for (const empire of playerOrder(start)) {
    const sent = Object.hasOwn(orders, empire) ? orders[empire] : [];
    const planned = clientStateFor(start, empire, content);
    /** Id number used while planning, to the one used in the real game. */
    const ids = new Map<number, number>();

    sent.slice(0, MAX_ORDERS).forEach((raw, index) => {
      const command = parseCommand(raw);
      if (!command) {
        rejected.push({ empire, index, command: null, error: { code: 'malformed', message: 'That is not an order' } });
        return;
      }
      const refuse = (error: CommandError) => rejected.push({ empire, index, command, error });
      if (command.empire !== empire) return void refuse({ code: 'notOwner', message: 'You can only give orders for your own empire' });

      const asPlanned = validateCommand(planned, command, content);
      if (asPlanned) return void refuse(asPlanned);
      const real = translate(command, ids);
      const error = validateCommand(current, real, content);

      // The player's own copy moves on either way, so later orders are judged as they were planned.
      const plannedFrom = planned.nextId;
      applyValidated(planned, command, content);
      if (error) return void refuse(error);

      const realFrom = current.nextId;
      applyValidated(current, real, content);
      const made = Math.min(planned.nextId - plannedFrom, current.nextId - realFrom);
      for (let i = 0; i < made; i++) ids.set(plannedFrom + i, realFrom + i);
    });
  }

  return { prepared: prepareTurn(current, content, pick), rejected };
}
