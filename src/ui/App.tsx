import { useEffect, useMemo, useState } from 'react';
import { loadContent } from '../data';
import { createApi } from '../game/online/api';
import type { Hello } from '../game/online/protocol';
import { parseInvite, parseSeatLink } from '../game/online/seats';
import { browserStorage, readAutosave, writeAutosave } from '../game/persistence';
import { createSession, humanEmpire, type GameSession } from '../game/session';
import type { GameState } from '../sim';
import { PracticeScreen } from './battle/PracticeScreen';
import { OnlineScreen } from './online/OnlineScreen';
import { GameScreen } from './screens/GameScreen';
import { NewGameScreen } from './screens/NewGameScreen';

export function App() {
  const content = useMemo(loadContent, []);
  const [session, setSession] = useState<GameSession | null>(null);
  // `#battle` in the address opens the practice battle straight away.
  const [practice, setPractice] = useState(() => typeof location !== 'undefined' && location.hash === '#battle');

  // Multiplayer is offered only when the page came from a multiplayer server.
  const api = useMemo(() => createApi(), []);
  const [hello, setHello] = useState<Hello | null>(null);
  /** What an invite or private link asked for; the link is cleared from the address bar once read. */
  const [link, setLink] = useState(() => {
    const hash = typeof location === 'undefined' ? '' : location.hash;
    return { invite: parseInvite(hash), seat: parseSeatLink(hash) };
  });
  const [online, setOnline] = useState(link.invite !== null || link.seat !== null);
  useEffect(() => {
    if (link.invite || link.seat) history.replaceState(null, '', location.pathname + location.search);
    let live = true;
    void api.hello().then((h) => live && h && setHello(h));
    return () => {
      live = false;
    };
  }, [api, link]);

  // Autosave on every change, including the first state of a new game.
  useEffect(() => {
    if (!session) return;
    const storage = browserStorage();
    const save = () => writeAutosave(storage, session.getSnapshot().state);
    save();
    return session.subscribe(save);
  }, [session]);

  if (practice) {
    return (
      <PracticeScreen
        content={content}
        onClose={() => {
          setPractice(false);
          if (location.hash === '#battle') history.replaceState(null, '', location.pathname + location.search);
        }}
      />
    );
  }
  if (online && hello) {
    return <OnlineScreen content={content} api={api} hello={hello} invite={link.invite} opened={link.seat} onClose={() => {
      setOnline(false);
      // Followed once: coming back later starts at the list of games.
      setLink({ invite: null, seat: null });
    }} />;
  }
  if (!session) {
    const saved = readAutosave(browserStorage());
    const resumable = saved?.ok && humanEmpire(saved.value) ? saved.value : null;
    return (
      <NewGameScreen
        content={content}
        saved={resumable}
        onStart={(state: GameState) => setSession(createSession(content, state))}
        onPractice={() => setPractice(true)}
        onOnline={hello ? () => setOnline(true) : undefined}
      />
    );
  }
  return <GameScreen session={session} onQuit={() => setSession(null)} />;
}
