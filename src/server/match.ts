/**
 * One multiplayer game: its seats, and how turns are taken. Nothing here
 * touches the network, the disk or the clock, so all of it can be tested.
 * Matches are plain JSON and are changed in place.
 */
import { MAX_ORDERS, resolveOrders } from '../game/orders';
import { MAX_AUTO_TURNS, MAX_NAME, type ApiError, type LobbyInfo, type MatchSettings, type MatchView, type OrdersRequest, type StartRequest } from '../game/online/protocol';
import { eventsFor } from '../game/report';
import { idleKeys, turnNeedsPlayer } from '../game/skip';
import {
  DIFFICULTIES,
  allies,
  clientStateFor,
  createGame,
  getEmpireView,
  parseCommand,
  processTurn,
  sortedKeys,
  submitCommand,
  type Command,
  type Content,
  type EmpireId,
  type FactionId,
  type GameState,
  type TurnEvent,
} from '../sim';

export interface Seat {
  name: string;
  faction: string;
  /** A hash of the seat's private key; the key itself is never kept. */
  keyHash: string;
  empire: EmpireId | null;
  orders: Command[];
  ready: boolean;
  /** Set while the seat is ending turns by itself. */
  auto: { left: number; idle: string[] | null } | null;
  report: TurnEvent[];
  reportTurns: number;
  rejected: string[];
  /** True once the player has ended a turn since the report was written, so the next report starts afresh. */
  seen: boolean;
  /** Push notification addresses, one per device. */
  push: string[];
}

export interface Match {
  format: 1;
  code: string;
  version: number;
  settings: MatchSettings;
  /** The first seat is the host's. */
  seats: Seat[];
  /** Null until the host starts the game. */
  state: GameState | null;
}

export class MatchError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    /** The HTTP status that fits. */
    public readonly status = 400,
  ) {
    super(message);
  }
  toJSON(): ApiError {
    return { code: this.code, message: this.message };
  }
}

const newSeat = (name: string, faction: string, keyHash: string): Seat => ({
  name,
  faction,
  keyHash,
  empire: null,
  orders: [],
  ready: false,
  auto: null,
  report: [],
  reportTurns: 0,
  rejected: [],
  seen: false,
  push: [],
});

function checkPlayer(content: Content, name: unknown, faction: unknown): { name: string; faction: string } {
  const trimmed = typeof name === 'string' ? name.trim().slice(0, MAX_NAME) : '';
  if (!trimmed) throw new MatchError('badName', 'Enter your name');
  if (typeof faction !== 'string' || !Object.hasOwn(content.factions, faction)) throw new MatchError('badFaction', 'Choose a power');
  return { name: trimmed, faction };
}

export function createMatch(
  content: Content,
  code: string,
  host: { name: unknown; faction: unknown; keyHash: string },
  settings: { preset: unknown; difficulty: unknown },
): Match {
  const player = checkPlayer(content, host.name, host.faction);
  const { preset, difficulty } = settings;
  if (typeof preset !== 'string' || !Object.hasOwn(content.galaxyPresets, preset)) throw new MatchError('badSettings', 'Choose a galaxy');
  if (!DIFFICULTIES.includes(difficulty as (typeof DIFFICULTIES)[number])) throw new MatchError('badSettings', 'Choose a difficulty');
  return {
    format: 1,
    code,
    version: 1,
    settings: { preset, difficulty: difficulty as MatchSettings['difficulty'] },
    seats: [newSeat(player.name, player.faction, host.keyHash)],
    state: null,
  };
}

/** Every power can be a player's; the computer only takes what is left when the game starts. */
const isFull = (match: Match, content: Content): boolean => match.seats.length >= sortedKeys(content.factions).length;

export function joinMatch(match: Match, content: Content, player: { name: unknown; faction: unknown; keyHash: string }): number {
  if (match.state) throw new MatchError('started', 'That game has already started', 409);
  if (isFull(match, content)) throw new MatchError('full', 'That game is full', 409);
  const { name, faction } = checkPlayer(content, player.name, player.faction);
  if (match.seats.some((s) => s.faction === faction)) throw new MatchError('taken', `${content.factions[faction as FactionId].name} is already taken`, 409);
  match.seats.push(newSeat(name, faction, player.keyHash));
  match.version += 1;
  return match.seats.length - 1;
}

/**
 * Creates the galaxy. Only the host may, once someone else has joined. The
 * computer plays the powers listed in `request.computers`; any other power no
 * player took is left out of the game.
 */
export function startMatch(match: Match, content: Content, seat: number, seed: number, request: StartRequest): void {
  if (match.state) throw new MatchError('started', 'The game has already started', 409);
  if (seat !== 0) throw new MatchError('notHost', 'Only the player who made the game can start it', 403);
  if (match.seats.length < 2) throw new MatchError('alone', 'Wait for someone to join first', 409);

  const taken = new Set(match.seats.map((s) => s.faction));
  const asked = Array.isArray(request?.computers) ? request.computers : null;
  const free = sortedKeys(content.factions).filter((id) => !taken.has(id));
  if (!asked || asked.some((id) => typeof id !== 'string') || new Set(asked).size !== asked.length) {
    throw new MatchError('badStart', 'Choose which powers the computer plays');
  }
  const stray = asked.find((id) => !free.includes(id as FactionId));
  if (stray !== undefined) {
    const name = content.factions[stray as FactionId]?.name;
    throw new MatchError('badStart', name ? `${name} has a player now` : 'Choose which powers the computer plays', 409);
  }
  const computers = free.filter((id) => asked.includes(id));
  let state = createGame(
    {
      seed,
      galaxyPreset: match.settings.preset,
      empires: [
        ...match.seats.map((s) => ({ faction: s.faction, controller: 'human' as const })),
        ...computers.map((faction) => ({ faction, controller: 'ai' as const })),
      ],
      difficulty: match.settings.difficulty,
    },
    content,
  );
  for (const s of match.seats) {
    const empire = sortedKeys(state.empires).find((id) => state.empires[id].faction === s.faction)!;
    s.empire = empire;
    // As in single player, each home starts under the balanced governor.
    const result = submitCommand(state, { type: 'setGovernor', empire, system: state.empires[empire].homeSystem, governor: 'balanced' }, content);
    if (!result.ok) throw new Error(result.error.message);
    state = result.value;
  }
  match.state = state;
  match.version += 1;
}

const isPlaying = (match: Match, seat: Seat): boolean => match.state !== null && seat.empire !== null && !match.state.empires[seat.empire].eliminated;

/** Foreign, non-allied fleets an empire can see. */
function strangers(state: GameState, empire: EmpireId, content: Content): string[] {
  const friends = new Set<EmpireId>([empire, ...allies(state, empire)]);
  return getEmpireView(state, empire, content)
    .fleets.filter((f) => !friends.has(f.owner))
    .map((f) => f.id);
}

/**
 * Saves a seat's orders, ends or takes back its turn, and resolves turns while
 * every player still in the game is ready. Returns the seats to notify: those
 * now wanted, other than the one that sent this.
 */
export function submitOrders(match: Match, content: Content, seatIndex: number, request: OrdersRequest): number[] {
  const seat = match.seats[seatIndex];
  const state = match.state;
  if (!state) throw new MatchError('notStarted', 'The game has not started', 409);
  if (state.winner !== null) throw new MatchError('over', 'The game is over', 409);
  if (!isPlaying(match, seat)) throw new MatchError('eliminated', 'Your empire has been eliminated', 409);
  if (request.turn !== state.turn) throw new MatchError('turnMoved', 'That turn has already been played', 409);
  if (!Array.isArray(request.commands) || request.commands.length > MAX_ORDERS) throw new MatchError('badOrders', 'Those are not orders');
  const commands = request.commands.map(parseCommand);
  if (commands.includes(null)) throw new MatchError('badOrders', 'Those are not orders');

  const autoTurns = Number.isInteger(request.autoTurns) ? Math.max(1, Math.min(MAX_AUTO_TURNS, request.autoTurns)) : 1;
  seat.orders = commands as Command[];
  seat.ready = request.ready === true;
  seat.auto = seat.ready && autoTurns > 1 ? { left: autoTurns, idle: null } : null;
  if (seat.ready) seat.seen = true;
  match.version += 1;
  return seat.ready ? advance(match, content, seatIndex) : [];
}

/** Resolves turns for as long as nobody has to be waited for. */
function advance(match: Match, content: Content, caller: number): number[] {
  const wanted = new Set<number>();
  // Each pass uses up a turn of every automatic seat, so this ends; the limit is a backstop.
  for (let pass = 0; pass <= MAX_AUTO_TURNS; pass++) {
    const start = match.state!;
    const playing = match.seats.filter((s) => isPlaying(match, s));
    if (start.winner !== null || playing.length === 0 || !playing.every((s) => s.ready)) break;

    const orders = Object.fromEntries(playing.map((s) => [s.empire!, s.orders])) as Record<EmpireId, Command[]>;
    const { prepared, rejected } = resolveOrders(start, content, orders);
    const { state, events } = processTurn(prepared, content);
    match.state = state;
    match.version += 1;

    match.seats.forEach((seat, index) => {
      if (!playing.includes(seat)) return;
      const empire = seat.empire!;
      const mine = eventsFor(prepared, state, events, empire);
      const refused = rejected.filter((r) => r.empire === empire).map((r) => r.error.message);
      if (seat.seen) {
        seat.report = [];
        seat.reportTurns = 0;
        seat.rejected = [];
        seat.seen = false;
      }
      seat.report.push(...mine);
      seat.reportTurns += 1;
      seat.rejected.push(...refused);
      seat.orders = [];

      let goOn = false;
      if (seat.auto && state.winner === null && !state.empires[empire].eliminated) {
        // What was already idle when the player chose to keep going is theirs to ignore.
        seat.auto.idle ??= [...idleKeys(prepared, empire, content)];
        seat.auto.left -= 1;
        const before = new Set(strangers(start, empire, content));
        goOn =
          seat.auto.left > 0 &&
          refused.length === 0 &&
          !turnNeedsPlayer(state, empire, mine, content, new Set(seat.auto.idle)) &&
          strangers(state, empire, content).every((id) => before.has(id));
      }
      seat.ready = goOn;
      if (!goOn) {
        seat.auto = null;
        if (index !== caller) wanted.add(index);
      }
    });
  }
  return [...wanted];
}

export function lobbyInfo(match: Match, content: Content): LobbyInfo {
  return {
    code: match.code,
    started: match.state !== null,
    full: isFull(match, content),
    settings: match.settings,
    players: match.seats.map((s) => ({ name: s.name, faction: s.faction })),
  };
}

/** Everything one seat is sent. Nothing of another seat's but its name, power and whether it is ready. */
export function viewFor(match: Match, content: Content, seatIndex: number): MatchView {
  const seat = match.seats[seatIndex];
  return {
    code: match.code,
    version: match.version,
    host: seatIndex === 0,
    settings: match.settings,
    players: match.seats.map((s, i) => ({
      name: s.name,
      faction: s.faction,
      empire: s.empire,
      ready: s.ready,
      autoTurns: s.auto?.left ?? 0,
      eliminated: match.state !== null && !isPlaying(match, s),
      you: i === seatIndex,
    })),
    state: match.state && seat.empire ? clientStateFor(match.state, seat.empire, content) : null,
    orders: seat.orders,
    report: seat.report,
    reportTurns: seat.reportTurns,
    rejected: seat.rejected,
  };
}
