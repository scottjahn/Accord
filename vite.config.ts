import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  // Relative asset paths, so the build works at any URL: a domain root, a
  // sub-path such as GitHub Pages' /Accord/, or a folder on a home server.
  base: './',
  plugins: [react()],
  // The page and the server built with it share this, so a page left open across an update is told to reload.
  define: { __ACCORD_BUILD__: JSON.stringify(process.env.ACCORD_BUILD || 'dev') },
  // In development, run `npm run server` beside `npm run dev` to play online.
  server: { proxy: { '/api': 'http://localhost:8080' } },
  test: {
    include: ['tests/**/*.test.{ts,tsx}'],
    testTimeout: 60_000,
  },
});
