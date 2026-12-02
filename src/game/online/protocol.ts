/** What the multiplayer server and its clients send each other, as JSON under ./api/. */
import type { Command, Difficulty, EmpireId, GameState, TurnEvent } from '../../sim';

/** Bumped when these messages change shape. */
export const PROTOCOL = 2;

export const MAX_NAME = 24;
/** The most turns one "keep going" may run. */
export const MAX_AUTO_TURNS = 10;

export interface Hello {
  accord: true;
  protocol: number;
  /** The build serving these pages; a page from another build must reload. */
  build: string;
  /** True if starting a game takes the server's key. */
  needsCreateKey: boolean;
  /** The public key a browser subscribes to notifications with. */
  pushKey: string;
}

export interface MatchSettings {
  preset: string;
  difficulty: Difficulty;
}

export interface CreateRequest extends MatchSettings {
  name: string;
  faction: string;
  createKey?: string;
}

export interface JoinRequest {
  name: string;
  faction: string;
}

/** The host starting the game, with the powers no player took that the computer plays. The rest sit out. */
export interface StartRequest {
  computers: string[];
}

/** The private key to a seat. Whoever holds it plays that empire. */
export interface SeatGrant {
  code: string;
  token: string;
}

/** What anyone with the code may know, before taking a seat. */
export interface LobbyInfo {
  code: string;
  started: boolean;
  full: boolean;
  settings: MatchSettings;
  players: { name: string; faction: string }[];
}

export interface PlayerInfo {
  name: string;
  faction: string;
  /** Null until the game starts. */
  empire: EmpireId | null;
  /** Has ended this turn. */
  ready: boolean;
  /** Turns left of "keep going", or 0. */
  autoTurns: number;
  eliminated: boolean;
  you: boolean;
}

/** A game as one seat sees it. */
export interface MatchView {
  code: string;
  /** Goes up on every change, so a client can tell whether it has seen this. */
  version: number;
  host: boolean;
  settings: MatchSettings;
  players: PlayerInfo[];
  /** Null while in the lobby; then the turn's starting state as this empire knows it. */
  state: GameState | null;
  /** The orders saved for this turn, to be replayed on `state`. */
  orders: Command[];
  /** What happened since this seat last gave orders, and over how many turns. */
  report: TurnEvent[];
  reportTurns: number;
  /** Why some of the last orders were not carried out. */
  rejected: string[];
}

export interface OrdersRequest {
  /** The turn these orders are for; they are refused once it has passed. */
  turn: number;
  commands: Command[];
  /** True to end the turn; false to save a draft, or to take an ended turn back. */
  ready: boolean;
  /** With `ready`, keep ending turns up to this many while nothing needs the player. 1 is a plain End Turn. */
  autoTurns: number;
}

/** A browser's address for push notifications. */
export interface PushTarget {
  endpoint: string;
}

export interface ApiError {
  code: string;
  message: string;
}
