import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { ApiFailure, type Api } from '../../game/online/api';
import { MAX_NAME, type Hello, type LobbyInfo, type MatchView, type SeatGrant } from '../../game/online/protocol';
import { forgetSeat, inviteLink, keepSeat, listSeats, parseSeatLink, seatLink } from '../../game/online/seats';
import { createOnlineSession, type OnlineSession } from '../../game/online/session';
import { DIFFICULTIES, sortedKeys, type Content, type Difficulty, type FactionId } from '../../sim';
import { factionText } from '../format';
import { GameScreen } from '../screens/GameScreen';
import { enableNotifications, notificationsSupported } from './notifications';

/** How often an open page asks the server for news. */
const POLL_MS = 5000;

interface Props {
  content: Content;
  api: Api;
  hello: Hello;
  /** A code from an invite link. */
  invite: string | null;
  /** A seat from a private link. */
  opened: SeatGrant | null;
  onClose: () => void;
}

type Place = { at: 'menu' } | { at: 'join'; code: string } | { at: 'game'; seat: SeatGrant };

export function OnlineScreen({ content, api, hello, invite, opened, onClose }: Props) {
  const [place, setPlace] = useState<Place>(() => {
    if (opened) return { at: 'game', seat: opened };
    return invite ? { at: 'join', code: invite } : { at: 'menu' };
  });
  const enter = useCallback((seat: SeatGrant) => {
    keepSeat(seat);
    setPlace({ at: 'game', seat });
  }, []);
  const menu = useCallback(() => setPlace({ at: 'menu' }), []);

  useEffect(() => {
    if (opened) keepSeat(opened);
  }, [opened]);

  if (place.at === 'game') {
    return <OnlineGame key={place.seat.token} content={content} api={api} hello={hello} seat={place.seat} onLeave={menu} />;
  }
  if (place.at === 'join') {
    return <Join content={content} api={api} code={place.code} onJoined={enter} onBack={menu} />;
  }
  return <Menu content={content} api={api} hello={hello} onOpen={enter} onJoin={(code) => setPlace({ at: 'join', code })} onClose={onClose} />;
}

const message = (e: unknown): string => (e instanceof ApiFailure ? e.message : 'Something went wrong');

function PowerPicker({ content, value, taken, onChange }: { content: Content; value: string; taken: string[]; onChange: (id: string) => void }) {
  return (
    <fieldset>
      <legend>Power</legend>
      <div className="faction-list">
        {sortedKeys(content.factions)
          .filter((id) => !taken.includes(id))
          .map((id) => {
            const def = content.factions[id];
            return (
              <label key={id} className={`faction-card${value === id ? ' selected' : ''}`}>
                <input type="radio" name="faction" value={id} checked={value === id} onChange={() => onChange(id)} />
                <span className="dot" style={{ background: def.color }} />
                <span className="faction-name">{def.name}</span>
                <span className="muted">{factionText(def)}</span>
              </label>
            );
          })}
      </div>
    </fieldset>
  );
}

function NameField({ value, onChange }: { value: string; onChange: (name: string) => void }) {
  return (
    <label className="field">
      <span>Your name</span>
      <input value={value} maxLength={MAX_NAME} onChange={(e) => onChange(e.target.value)} />
    </label>
  );
}

function Menu({
  content,
  api,
  hello,
  onOpen,
  onJoin,
  onClose,
}: {
  content: Content;
  api: Api;
  hello: Hello;
  onOpen: (seat: SeatGrant) => void;
  onJoin: (code: string) => void;
  onClose: () => void;
}) {
  const presets = Object.values(content.galaxyPresets).sort((a, b) => a.systems - b.systems);
  const [seats, setSeats] = useState(() => listSeats());
  const [status, setStatus] = useState<Record<string, string>>({});
  const [forgetting, setForgetting] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [faction, setFaction] = useState<string>(sortedKeys(content.factions)[0]);
  const [preset, setPreset] = useState(presets[0].id);
  const [difficulty, setDifficulty] = useState<Difficulty>('normal');
  const [createKey, setCreateKey] = useState('');
  const [code, setCode] = useState('');
  const [link, setLink] = useState('');
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    for (const seat of seats) {
      void api
        .view(seat)
        .then((view) => describe(content, view!))
        .catch((e) => message(e))
        .then((text) => live && setStatus((all) => ({ ...all, [seat.token]: text })));
    }
    return () => {
      live = false;
    };
  }, [api, content, seats]);

  const create = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      onOpen(await api.create({ name, faction, preset, difficulty, createKey }));
    } catch (failure) {
      setError(message(failure));
    }
  };

  const restore = (e: FormEvent) => {
    e.preventDefault();
    const seat = parseSeatLink(link);
    if (seat) onOpen(seat);
    else setError('That is not a private game link.');
  };

  return (
    <main className="setup">
      <header className="setup-head">
        <h1>Play online</h1>
        <p>
          Up to {sortedKeys(content.factions).length} players, one power each. Everyone plans their own turn; it is played when all have ended
          theirs.
        </p>
      </header>

      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}

      {seats.length > 0 && (
        <section className="card">
          <h2>Your games</h2>
          <ul className="building-list" aria-label="Your games">
            {seats.map((seat) => (
              <li key={seat.token}>
                <div className="building-info">
                  <span>Game {seat.code}</span>
                  <span className="muted">{status[seat.token] ?? 'Checking…'}</span>
                </div>
                <button type="button" className="btn small primary" onClick={() => onOpen(seat)}>
                  Open
                </button>
                {forgetting === seat.token ? (
                  <>
                    <button
                      type="button"
                      className="btn small danger"
                      onClick={() => {
                        forgetSeat(seat);
                        setSeats(listSeats());
                      }}
                    >
                      Forget for good
                    </button>
                    <button type="button" className="btn small" onClick={() => setForgetting(null)}>
                      Keep
                    </button>
                  </>
                ) : (
                  <button type="button" className="btn small" onClick={() => setForgetting(seat.token)}>
                    Forget
                  </button>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}

      <form
        className="card setup-form"
        onSubmit={(e) => {
          e.preventDefault();
          if (/^[A-Za-z0-9]{6}$/.test(code.trim())) onJoin(code.trim().toUpperCase());
          else setError('A game code is six letters and numbers.');
        }}
      >
        <h2>Join a game</h2>
        <label className="field">
          <span>Game code</span>
          <input value={code} onChange={(e) => setCode(e.target.value)} autoCapitalize="characters" />
        </label>
        <div className="setup-actions">
          <button type="submit" className="btn primary">
            Join
          </button>
        </div>
      </form>

      <form className="card setup-form" onSubmit={create}>
        <h2>New online game</h2>
        <NameField value={name} onChange={setName} />
        <PowerPicker content={content} value={faction} taken={[]} onChange={setFaction} />
        <div className="setup-row">
          <label className="field">
            <span>Galaxy</span>
            <select value={preset} onChange={(e) => setPreset(e.target.value)}>
              {presets.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.id[0].toUpperCase() + p.id.slice(1)} ({p.systems} systems)
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span>Difficulty</span>
            <select value={difficulty} onChange={(e) => setDifficulty(e.target.value as Difficulty)}>
              {DIFFICULTIES.map((d) => (
                <option key={d} value={d}>
                  {d[0].toUpperCase() + d.slice(1)}
                </option>
              ))}
            </select>
          </label>
        </div>
        {hello.needsCreateKey && (
          <label className="field">
            <span>Server key</span>
            <input type="password" value={createKey} onChange={(e) => setCreateKey(e.target.value)} autoComplete="off" />
          </label>
        )}
        <div className="setup-actions">
          <button type="submit" className="btn primary">
            Make game
          </button>
        </div>
      </form>

      <form className="card setup-form" onSubmit={restore}>
        <h2>Continue on this device</h2>
        <label className="field">
          <span>Private link from your other device</span>
          <input value={link} onChange={(e) => setLink(e.target.value)} />
        </label>
        <div className="setup-actions">
          <button type="button" className="btn" onClick={onClose}>
            Main menu
          </button>
          <button type="submit" className="btn">
            Open game
          </button>
        </div>
      </form>
    </main>
  );
}

/** One line on where a game stands, for the list. */
function describe(content: Content, view: MatchView): string {
  const you = view.players.find((p) => p.you)!;
  const who = `${you.name}, ${content.factions[you.faction as FactionId]?.name ?? you.faction}`;
  if (!view.state) return `${who} · not started`;
  const move = view.state.winner !== null ? 'over' : you.eliminated ? 'your empire has fallen' : you.ready ? 'waiting' : 'your move';
  return `${who} · turn ${view.state.turn}, ${move}`;
}

function Join({ content, api, code, onJoined, onBack }: { content: Content; api: Api; code: string; onJoined: (seat: SeatGrant) => void; onBack: () => void }) {
  const [lobby, setLobby] = useState<LobbyInfo | null>(null);
  const [name, setName] = useState('');
  const [faction, setFaction] = useState('');
  const [error, setError] = useState<string | null>(null);
  const taken = useMemo(() => lobby?.players.map((p) => p.faction) ?? [], [lobby]);
  const chosen = faction && !taken.includes(faction) ? faction : (sortedKeys(content.factions).find((id) => !taken.includes(id)) ?? '');

  useEffect(() => {
    api.lobby(code).then(setLobby, (e) => setError(message(e)));
  }, [api, code]);

  const join = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      onJoined(await api.join(code, { name, faction: chosen }));
    } catch (failure) {
      setError(message(failure));
      api.lobby(code).then(setLobby, () => {});
    }
  };

  const closed = lobby && (lobby.started || lobby.full);
  return (
    <main className="setup">
      <header className="setup-head">
        <h1>Join game {code}</h1>
        {lobby && <p>With {lobby.players.map((p) => `${p.name} (${content.factions[p.faction as FactionId]?.name ?? p.faction})`).join(', ')}.</p>}
      </header>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <form className="card setup-form" onSubmit={join}>
        {closed ? (
          <p>{lobby.started ? 'This game has already started.' : 'This game is full.'}</p>
        ) : (
          <>
            <NameField value={name} onChange={setName} />
            <PowerPicker content={content} value={chosen} taken={taken} onChange={setFaction} />
          </>
        )}
        <div className="setup-actions">
          <button type="button" className="btn" onClick={onBack}>
            Back
          </button>
          <button type="submit" className="btn primary" disabled={!lobby || !!closed}>
            Join game
          </button>
        </div>
      </form>
    </main>
  );
}

/** One seat's game: the lobby until it starts, then the game screen. */
function OnlineGame({ content, api, hello, seat, onLeave }: { content: Content; api: Api; hello: Hello; seat: SeatGrant; onLeave: () => void }) {
  const [view, setView] = useState<MatchView | null>(null);
  const [session, setSession] = useState<OnlineSession | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  /** Powers without a player that the host has chosen to leave out rather than give to the computer. */
  const [sitOut, setSitOut] = useState<string[]>([]);
  const current = useRef<OnlineSession | null>(null);

  const accept = useCallback(
    (next: MatchView) => {
      setView(next);
      setError(null);
      if (next.state && !current.current) {
        current.current = createOnlineSession(content, api, seat, next);
        setSession(current.current);
      }
    },
    [api, content, seat],
  );

  useEffect(() => {
    let live = true;
    const look = () => {
      if (current.current) void current.current.refresh();
      else
        void api.view(seat).then(
          (next) => live && accept(next!),
          (e) => live && setError(message(e)),
        );
    };
    look();
    const timer = setInterval(() => document.visibilityState === 'visible' && look(), POLL_MS);
    const shown = () => {
      if (document.visibilityState === 'visible') look();
      else void current.current?.flush(true);
    };
    const leaving = () => void current.current?.flush(true);
    document.addEventListener('visibilitychange', shown);
    window.addEventListener('pagehide', leaving);
    return () => {
      live = false;
      clearInterval(timer);
      document.removeEventListener('visibilitychange', shown);
      window.removeEventListener('pagehide', leaving);
    };
  }, [api, seat, accept]);

  const notify = notificationsSupported()
    ? () => void enableNotifications(api, seat, hello.pushKey).then((problem) => setNotice(problem ?? 'Notifications are on.'))
    : undefined;

  const free = view ? sortedKeys(content.factions).filter((id) => !view.players.some((p) => p.faction === id)) : [];
  const computers = free.filter((id) => !sitOut.includes(id));

  if (session) {
    return (
      <GameScreen
        session={session}
        onQuit={() => {
          void session.flush();
          onLeave();
        }}
        onNotify={notify}
        notice={notice}
      />
    );
  }

  return (
    <main className="setup">
      <header className="setup-head">
        <h1>Game {seat.code}</h1>
        <p>{view ? 'Waiting to start.' : (error ?? 'Opening…')}</p>
      </header>
      {view && (
        <section className="card setup-form">
          {error && (
            <p className="error" role="alert">
              {error}
            </p>
          )}
          <h2>Players</h2>
          <ul className="building-list" aria-label="Players">
            {view.players.map((p, i) => (
              <li key={i}>
                <div className="building-info">
                  <span>{p.you ? `${p.name} (you)` : p.name}</span>
                  <span className="muted">{content.factions[p.faction as FactionId]?.name ?? p.faction}</span>
                </div>
              </li>
            ))}
          </ul>
          {free.length > 0 && (
            <fieldset>
              <legend>Powers without a player</legend>
              {view.host ? (
                <p className="muted">More players can join until you start. Then the computer plays the ticked powers; the rest are left out.</p>
              ) : (
                <p className="muted">More players can join until the host starts the game.</p>
              )}
              {view.host && (
                <ul className="building-list" aria-label="Powers without a player">
                  {free.map((id) => (
                    <li key={id}>
                      <label className="building-info">
                        <span>
                          <input
                            type="checkbox"
                            aria-label={`Computer plays ${content.factions[id].name}`}
                            checked={!sitOut.includes(id)}
                            onChange={(e) => setSitOut((out) => (e.target.checked ? out.filter((x) => x !== id) : [...out, id]))}
                          />{' '}
                          <span className="dot" style={{ background: content.factions[id].color }} /> {content.factions[id].name}
                        </span>
                        <span className="muted">{sitOut.includes(id) ? 'Left out' : 'Computer'}</span>
                      </label>
                    </li>
                  ))}
                </ul>
              )}
            </fieldset>
          )}
          <CopyLine label="Invite link, to send to the other players" text={inviteLink(location.href, seat.code)} />
          <CopyLine label="Your private link, to carry on from another device. Do not share it." text={seatLink(location.href, seat)} />
          {notice && <p className="muted">{notice}</p>}
          <div className="setup-actions">
            {notify && (
              <button type="button" className="btn" onClick={notify}>
                Notify me
              </button>
            )}
            {view.host && (
              <button
                type="button"
                className="btn primary"
                disabled={view.players.length < 2}
                title={view.players.length < 2 ? 'Wait for someone to join first' : undefined}
                onClick={() => void api.start(seat, { computers }).then(accept, (e) => setError(message(e)))}
              >
                {view.players.length < 2
                  ? 'Start game'
                  : computers.length > 0
                  ? `Start with ${view.players.length} players and ${computers.length} computer${computers.length === 1 ? '' : 's'}`
                  : `Start with ${view.players.length} players`}
              </button>
            )}
          </div>
        </section>
      )}
      <button type="button" className="btn" onClick={onLeave}>
        Your games
      </button>
    </main>
  );
}

function CopyLine({ label, text }: { label: string; text: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <label className="field">
      <span>{label}</span>
      <span className="seed-input">
        <input readOnly value={text} onFocus={(e) => e.target.select()} />
        <button type="button" className="btn" onClick={() => void navigator.clipboard?.writeText(text).then(() => setCopied(true))}>
          {copied ? 'Copied' : 'Copy'}
        </button>
      </span>
    </label>
  );
}
