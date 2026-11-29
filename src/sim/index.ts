/**
 * Public API of the simulation core. Clients (UI, AI, headless runner) import
 * from here and nowhere else inside sim/.
 */
import type { Content } from './content';
import { computeColonyEconomy, type ColonyEconomy } from './economy/outputs';
import type { SystemId } from './ids';
import type { GameState, OutputBreakdown, OutputKind } from './types';

export * from './ids';
export * from './types';
export type { RngState } from './rng';
export * from './content';
export * from './commands';
export * from './commandShape';
export { createGame } from './galaxy/generate';
export * from './geometry';
export * from './fleets';
export * from './research';
export * from './view';
export * from './combat';
export * from './tactical';
export * from './morale';
export * from './minors';
export * from './diplomacy';
export * from './intel';
export * from './credits';
export * from './victory';
export { clientStateFor, PROVISIONAL_ID, redactFor } from './redact';
export { itemCost, itemName } from './economy/build';
export { computeColonyEconomy, maxPopulationOf, systemSummary, totalOf, type ColonyEconomy } from './economy/outputs';
export * from './idle';
export * from './survey';
export * from './territory';
export * from './outposts';
export { growthCost } from './economy/growth';
export { effectivePins, governorAllocation } from './economy/governor';
export { forecastColony, type ColonyForecast } from './economy/forecast';
export { battlesAhead, processTurn, type TurnOptions } from './turn/processTurn';
export * from './save';
export { checkInvariants } from './invariants';

/** Outputs, power and food needs of a colonised system. */
export function getColonyEconomy(state: GameState, systemId: SystemId, content: Content): ColonyEconomy {
  const system = state.systems[systemId];
  if (!system) throw new Error(`getColonyEconomy: no system ${systemId}`);
  return computeColonyEconomy(state, system, content);
}

/** The five outputs of a colonised system, each with the causes behind its total. */
export function getOutputs(state: GameState, systemId: SystemId, content: Content): Record<OutputKind, OutputBreakdown> {
  return getColonyEconomy(state, systemId, content).outputs;
}
