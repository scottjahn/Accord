import type { Content } from '../../sim';
import type { SessionSnapshot } from '../../game/session';

interface Props {
  content: Content;
  online: NonNullable<SessionSnapshot['online']>;
  over: boolean;
  onTakeBack: () => void;
  /** Present when notifications can be asked for. */
  onNotify?: () => void;
  notice?: string | null;
}

/** Who is being waited for, and what went wrong with the last orders. */
export function OnlineBar({ content, online, over, onTakeBack, onNotify, notice }: Props) {
  const others = online.players.filter((p) => !p.you);
  const awaited = others.filter((p) => !p.ready && !p.eliminated).map((p) => p.name);
  const you = online.players.find((p) => p.you)!;

  const status = over
    ? 'The game is over.'
    : you.eliminated
      ? 'Your empire has fallen.'
      : online.waiting
        ? `${online.autoTurns > 0 ? `Keeping going for up to ${online.autoTurns} turns. ` : 'Turn ended. '}Waiting for ${awaited.join(' and ') || 'the server'}.`
        : `Your move.${others.filter((p) => p.ready && !p.eliminated).map((p) => ` ${p.name} has ended their turn.`).join('')}`;

  return (
    <div className="online-bar">
      <span role="status">{status}</span>
      {online.waiting && !over && (
        <button type="button" className="btn small" onClick={onTakeBack}>
          {online.autoTurns > 0 ? 'Stop' : 'Take back'}
        </button>
      )}
      <span className="muted">
        {others.map((p) => `${p.name}: ${content.factions[p.faction as keyof typeof content.factions]?.name ?? p.faction}`).join(' · ')}
      </span>
      {onNotify && (
        <button type="button" className="btn small" onClick={onNotify}>
          Notify me
        </button>
      )}
      {notice && <span className="muted">{notice}</span>}
      {online.problem && (
        <span className="error" role="alert">
          {online.problem}
        </span>
      )}
      {online.rejected.length > 0 && (
        <span className="error" role="alert">
          Not carried out: {online.rejected.join('; ')}
        </span>
      )}
    </div>
  );
}
