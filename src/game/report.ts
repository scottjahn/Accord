import type { EmpireId, GameState, TurnEvent } from '../sim';

/**
 * The part of a turn's events one player may be sent. `eventIsMine` (skip.ts)
 * picks what the single-player report lists from a state that holds everything;
 * this decides what may leave the server.
 *
 * `prepared` is the state handed to `processTurn` and `after` the one it
 * returned: news about a colony goes to whoever held it while it was producing.
 */
export function eventsFor(prepared: GameState, after: GameState, events: readonly TurnEvent[], empire: EmpireId): TurnEvent[] {
  return events.filter((event) => {
    // Everyone hears of wars, falls and victories.
    if (event.type === 'warDeclared' || event.type === 'empireEliminated' || event.type === 'gameWon') return true;
    if ('empires' in event) return event.empires.includes(empire);
    if ('empire' in event) return event.empire === empire;
    // What is left happens at a colony. One given up for peace changes hands before it produces.
    const ceded = prepared.cessions.find((c) => c.system === event.system)?.to;
    const owner = ceded ?? prepared.systems[event.system]?.colony?.owner ?? after.systems[event.system]?.colony?.owner;
    return owner === empire;
  });
}
