/**
 * A multiplayer game seen from one player's browser, behind the same interface
 * as a single-player one, so the game screen serves both. Commands are applied
 * to the player's own copy straight away and saved to the server as a draft;
 * the server plays the turn when everyone has ended theirs.
 */
import { submitCommand, type Command, type Content, type GameState } from '../../sim';
import type { GameSession, SessionSnapshot } from '../session';
import { ApiFailure, type Api } from './api';
import { MAX_AUTO_TURNS, type MatchView, type SeatGrant } from './protocol';

export interface OnlineSession extends GameSession {
  readonly seat: SeatGrant;
  /** Takes back an ended turn, or stops "keep going". */
  takeBack(): void;
  /** Looks for news. */
  refresh(): Promise<void>;
  /** Saves any orders not yet sent. */
  flush(keepalive?: boolean): Promise<void>;
}

const SAVE_AFTER_MS = 400;
const WAITING = { code: 'notAllowed' as const, message: 'You have ended your turn: take it back to change your orders' };

export function createOnlineSession(content: Content, api: Api, seat: SeatGrant, first: MatchView): OnlineSession {
  if (!first.state) throw new Error('createOnlineSession: the game has not started');
  let version = first.version;
  /** The turn's starting state as the server sent it, and the orders given on top of it. */
  let turn = first.state.turn;
  let commands: Command[] = [];
  /** True while there are orders the server does not have yet. */
  let unsaved = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  /** Requests go one at a time, so an older one can never overwrite a newer one. */
  let queue: Promise<unknown> = Promise.resolve();
  const listeners = new Set<() => void>();

  function fromView(view: MatchView): SessionSnapshot {
    let state: GameState = view.state!;
    commands = [];
    for (const command of view.orders) {
      const result = submitCommand(state, command, content);
      if (!result.ok) continue;
      state = result.value;
      commands.push(command);
    }
    const player = view.players.find((p) => p.you)!.empire!;
    return {
      state,
      player,
      lastEvents: view.report,
      turnsPlayed: view.reportTurns,
      lastError: null,
      battles: null,
      online: online(view, null),
    };
  }

  function online(view: MatchView, problem: string | null): NonNullable<SessionSnapshot['online']> {
    const you = view.players.find((p) => p.you)!;
    return { waiting: you.ready, autoTurns: you.autoTurns, players: view.players, rejected: view.rejected, problem };
  }

  let snapshot = fromView(first);
  const publish = (next: SessionSnapshot) => {
    snapshot = next;
    for (const listener of [...listeners]) listener();
  };
  const setOnline = (change: Partial<NonNullable<SessionSnapshot['online']>>) =>
    publish({ ...snapshot, online: { ...snapshot.online!, ...change } });

  /** Takes in what the server says, keeping orders it has not had yet. */
  function receive(view: MatchView): void {
    if (!view.state || view.version < version) return;
    version = view.version;
    if (view.state.turn !== turn || !unsaved) {
      turn = view.state.turn;
      unsaved = false;
      publish(fromView(view));
    } else {
      setOnline({ ...online(view, null) });
    }
  }

  const enqueue = (task: () => Promise<void>): Promise<void> => {
    const next = queue.then(task).catch(async (e) => {
      if (!(e instanceof ApiFailure)) throw e;
      if (e.code === 'turnMoved') {
        // The turn went on without these orders: show where things now stand.
        unsaved = false;
        const view = await api.view(seat).catch(() => null);
        if (view) receive(view);
      } else {
        setOnline({ problem: e.message, waiting: false, autoTurns: 0 });
      }
    });
    queue = next;
    return next;
  };

  function send(ready: boolean, autoTurns: number, keepalive = false): Promise<void> {
    if (timer) clearTimeout(timer);
    timer = null;
    return enqueue(async () => {
      const sent = [...commands];
      const view = await api.orders(seat, { turn, commands: sent, ready, autoTurns }, keepalive);
      // More may have been ordered while this was on its way.
      if (sent.length === commands.length) unsaved = false;
      receive(view);
    });
  }

  function end(autoTurns: number): void {
    if (snapshot.online!.waiting || snapshot.state.winner !== null) return;
    setOnline({ waiting: true, autoTurns: autoTurns > 1 ? autoTurns : 0, problem: null });
    void send(true, autoTurns);
  }

  return {
    content,
    seat,
    getSnapshot: () => snapshot,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    dispatch(command) {
      if (snapshot.online!.waiting) {
        publish({ ...snapshot, lastError: WAITING });
        return false;
      }
      const result = submitCommand(snapshot.state, command, content);
      if (!result.ok) {
        publish({ ...snapshot, lastError: result.error });
        return false;
      }
      commands.push(command);
      unsaved = true;
      publish({ ...snapshot, state: result.value, lastError: null });
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => void send(false, 1), SAVE_AFTER_MS);
      return true;
    },
    endTurn: () => end(1),
    skipAhead(maxTurns) {
      end(Math.min(maxTurns, MAX_AUTO_TURNS));
      // How many turns get played depends on the other players.
      return 0;
    },
    takeBack() {
      if (!snapshot.online!.waiting) return;
      setOnline({ waiting: false, autoTurns: 0, problem: null });
      void send(false, 1);
    },
    // Battles are auto-resolved in multiplayer, so none ever waits on a player.
    decideBattle: () => {},
    // The browser holds only a fogged copy, which is not a game that could be saved.
    exportSave: () => '',
    importSave: () => ({ ok: false, error: { code: 'badShape', message: 'An online game is kept by the server' } }),
    refresh: () =>
      enqueue(async () => {
        const view = await api.view(seat, version);
        if (view) receive(view);
        else if (snapshot.online!.problem) setOnline({ problem: null });
      }),
    flush(keepalive) {
      return unsaved && !snapshot.online!.waiting ? send(false, 1, keepalive) : queue.then(() => {});
    },
  };
}
