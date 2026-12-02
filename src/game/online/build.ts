/** Set by the build (see vite.config.ts); the page and the server it came with share it. */
declare const __ACCORD_BUILD__: string | undefined;

export const BUILD: string = typeof __ACCORD_BUILD__ === 'string' ? __ACCORD_BUILD__ : 'dev';
