/**
 * The multiplayer server. `npm run build`, then `npm run serve`.
 * Settings come from the environment; see server/README.md.
 */
import { loadContent } from '../data';
import { BUILD } from '../game/online/build';
import { createApp } from './app';
import { Store } from './store';

const env = process.env;
const port = Number(env.PORT ?? 8080);
const store = new Store(env.DATA_DIR ?? 'data', console.log);

createApp({
  content: loadContent(),
  store,
  pages: env.PAGES_DIR ?? 'dist',
  build: BUILD,
  createKey: env.CREATE_KEY || undefined,
  maxGames: Number(env.MAX_GAMES ?? 20),
  pushSubject: env.PUSH_SUBJECT ?? 'mailto:accord@example.com',
}).listen(port, () => console.log(`Accord server (build ${BUILD}) on port ${port}, ${store.matches.size} games loaded`));

for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, () => process.exit(0));
