/** Matches and the server's keys on disk, one JSON file each, so a restart or an update loses nothing. */
import { mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { deserialize } from '../sim';
import type { Match } from './match';
import { generateVapidKeys, type VapidKeys } from './push';

export const CODE_PATTERN = /^[A-Z2-9]{6}$/;

/** Writes beside the file and renames over it, so a crash never leaves half a file. */
function writeWhole(path: string, text: string): void {
  writeFileSync(`${path}.tmp`, text, { mode: 0o600 });
  renameSync(`${path}.tmp`, path);
}

export class Store {
  readonly matches = new Map<string, Match>();
  readonly keys: VapidKeys;
  private readonly folder: string;

  constructor(dir: string, log: (message: string) => void = () => {}) {
    this.folder = join(dir, 'matches');
    mkdirSync(this.folder, { recursive: true });

    const keyFile = join(dir, 'vapid.json');
    let keys: VapidKeys;
    try {
      keys = JSON.parse(readFileSync(keyFile, 'utf8')) as VapidKeys;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
      keys = generateVapidKeys();
      writeWhole(keyFile, JSON.stringify(keys));
    }
    this.keys = keys;

    for (const name of readdirSync(this.folder)) {
      if (!name.endsWith('.json')) continue;
      try {
        const match = JSON.parse(readFileSync(join(this.folder, name), 'utf8')) as Match;
        if (match.format !== 1 || !CODE_PATTERN.test(match.code)) throw new Error('not a match file');
        // Games made before the computer's powers were chosen at the start carried a count here.
        match.settings = { preset: match.settings.preset, difficulty: match.settings.difficulty };
        if (match.state) {
          // An update may have changed the shape of a game: bring it up to date like any save.
          const loaded = deserialize(JSON.stringify(match.state));
          if (!loaded.ok) throw new Error(loaded.error.message);
          match.state = loaded.value;
        }
        this.matches.set(match.code, match);
      } catch (e) {
        // Left on disk untouched, for a person to look at.
        log(`Could not load ${name}: ${(e as Error).message}`);
      }
    }
  }

  save(match: Match): void {
    this.matches.set(match.code, match);
    writeWhole(join(this.folder, `${match.code}.json`), JSON.stringify(match));
  }
}
