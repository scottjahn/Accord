import { useState, type ChangeEvent, type FormEvent } from 'react';
import { browserStorage, deleteSlot, listSlots } from '../../game/persistence';
import { humanEmpire, startNewGame } from '../../game/session';
import { DIFFICULTIES, deserialize, sortedKeys, type Content, type Difficulty, type FactionId, type GameState } from '../../sim';
import { factionText, signed } from '../format';
import { slotText } from './SaveScreen';

interface Props {
  content: Content;
  /** An autosaved game that can be continued, if there is one. */
  saved: GameState | null;
  onStart: (state: GameState) => void;
  /** Opens a practice battle outside any game. */
  onPractice?: () => void;
  /** Opens multiplayer; absent unless a multiplayer server served the page. */
  onOnline?: () => void;
}

const randomSeed = () => Math.floor(Math.random() * 1_000_000);

export function NewGameScreen({ content, saved, onStart, onPractice, onOnline }: Props) {
  const factions = sortedKeys(content.factions);
  const presets = Object.values(content.galaxyPresets).sort((a, b) => a.systems - b.systems);

  const [faction, setFaction] = useState<string>(factions[0]);
  /** Opponents ticked by hand; until then the default is the chosen power's rival. */
  const [picked, setPicked] = useState<string[] | null>(null);
  const opponents = (picked ?? [content.factions[faction as FactionId].rival]).filter((id) => id !== faction);
  const toggle = (id: string) => setPicked(opponents.includes(id) ? opponents.filter((o) => o !== id) : [...opponents, id]);
  const [preset, setPreset] = useState(presets[0].id);
  const [difficulty, setDifficulty] = useState<Difficulty>('normal');
  const [seed, setSeed] = useState(randomSeed);
  const [error, setError] = useState<string | null>(null);
  const [slots, setSlots] = useState(() => listSlots(browserStorage()));
  /** The slot whose Delete button has been pressed once and is waiting for a second press. */
  const [deleting, setDeleting] = useState<number | null>(null);
  const used = slots.filter((slot) => slot.game || slot.problem);
  const removeSlot = (slot: number) => {
    deleteSlot(browserStorage(), slot);
    setDeleting(null);
    setSlots(listSlots(browserStorage()));
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!Number.isInteger(seed) || seed < 0) {
      setError('Seed must be a whole number of 0 or more.');
      return;
    }
    if (opponents.length === 0) {
      setError('Choose at least one opponent.');
      return;
    }
    onStart(startNewGame(content, { seed, preset, faction, opponents, difficulty }));
  };

  const importFile = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    const loaded = deserialize(await file.text());
    if (!loaded.ok) setError(loaded.error.message);
    else if (!humanEmpire(loaded.value)) setError('That save has no human player.');
    else onStart(loaded.value);
  };

  const savedFaction = saved ? content.factions[saved.empires[humanEmpire(saved)!].faction]?.name : null;

  return (
    <main className="setup">
      <header className="setup-head">
        <h1>Accord of Stars</h1>
        <p>Union or conquest. Choose a power and take your first turn.</p>
      </header>

      {onOnline && (
        <section className="card setup-continue">
          <div>
            <h2>Play online</h2>
            <p className="muted">Against another person, a turn at a time.</p>
          </div>
          <button type="button" className="btn primary" onClick={onOnline}>
            Play online
          </button>
        </section>
      )}

      {saved && (
        <section className="card setup-continue">
          <div>
            <h2>Continue</h2>
            <p className="muted">
              {savedFaction}, turn {saved.turn}, {saved.difficulty}, seed {saved.seed}
            </p>
          </div>
          <button type="button" className="btn primary" onClick={() => onStart(saved)}>
            Continue game
          </button>
        </section>
      )}

      {used.length > 0 && (
        <section className="card">
          <h2>Saved games</h2>
          <ul className="building-list" aria-label="Saved games">
            {used.map((slot) => (
              <li key={slot.slot}>
                <div className="building-info">
                  <span>Slot {slot.slot}</span>
                  <span className="muted">{slotText(slot, content)}</span>
                </div>
                {slot.game && humanEmpire(slot.game) && (
                  <button type="button" className="btn small" aria-label={`Load slot ${slot.slot}`} onClick={() => onStart(slot.game!)}>
                    Load
                  </button>
                )}
                {deleting === slot.slot ? (
                  <>
                    <button type="button" className="btn small danger" aria-label={`Delete slot ${slot.slot} for good`} onClick={() => removeSlot(slot.slot)}>
                      Delete for good
                    </button>
                    <button type="button" className="btn small" onClick={() => setDeleting(null)}>
                      Keep
                    </button>
                  </>
                ) : (
                  <button type="button" className="btn small" aria-label={`Delete slot ${slot.slot}`} onClick={() => setDeleting(slot.slot)}>
                    Delete
                  </button>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}

      <form className="card setup-form" onSubmit={submit} noValidate>
        <h2>New game</h2>

        <fieldset>
          <legend>Power</legend>
          <div className="faction-list">
            {factions.map((id) => {
              const def = content.factions[id];
              return (
                <label key={id} className={`faction-card${faction === id ? ' selected' : ''}`}>
                  <input type="radio" name="faction" value={id} checked={faction === id} onChange={() => setFaction(id)} />
                  <span className="dot" style={{ background: def.color }} />
                  <span className="faction-name">{def.name}</span>
                  <span className="muted">{factionText(def)}</span>
                </label>
              );
            })}
          </div>
        </fieldset>

        <fieldset>
          <legend>Opponents</legend>
          <div className="opponent-list">
            {factions
              .filter((id) => id !== faction)
              .map((id) => (
                <label key={id} className="opponent">
                  <input type="checkbox" checked={opponents.includes(id)} onChange={() => toggle(id)} />
                  <span className="dot" style={{ background: content.factions[id].color }} />
                  {content.factions[id].name}
                </label>
              ))}
          </div>
          <p className="muted hint">More than two opponents play best on a medium or large galaxy.</p>
        </fieldset>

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
              {DIFFICULTIES.map((d) => {
                const bonus = content.rules.difficulty[d];
                return (
                  <option key={d} value={d}>
                    {d[0].toUpperCase() + d.slice(1)} ({bonus === 0 ? 'AI plays by your rules' : `AI output ${signed(bonus)}%`})
                  </option>
                );
              })}
            </select>
          </label>

          <label className="field">
            <span>Seed</span>
            <span className="seed-input">
              <input
                type="number"
                min={0}
                step={1}
                value={Number.isNaN(seed) ? '' : seed}
                onChange={(e) => setSeed(e.target.valueAsNumber)}
              />
              <button type="button" className="btn" onClick={() => setSeed(randomSeed())}>
                Random
              </button>
            </span>
          </label>
        </div>

        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}

        <div className="setup-actions">
          <label className="btn file-btn">
            Load save file
            <input type="file" accept="application/json,.json" onChange={importFile} />
          </label>
          {onPractice && (
            <button type="button" className="btn" onClick={onPractice}>
              Practice battle
            </button>
          )}
          <button type="submit" className="btn primary">
            Start game
          </button>
        </div>
      </form>
    </main>
  );
}
