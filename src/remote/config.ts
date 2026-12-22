/**
 * Where the phone remote's Worker lives (docs/deploy.md: Phone remote). An
 * empty string means none is set up, and the ride screen has no Phone button.
 * `VITE_REMOTE_URL` overrides it, which is how a local `wrangler dev` one is
 * used.
 */
const DEFAULT_REMOTE_URL = 'https://cycle-indoors-remote.elek34ka-cycle-indoors.workers.dev';

// `?.`: outside Vite (the test suite) there is no import.meta.env.
export const REMOTE_URL: string = import.meta.env?.VITE_REMOTE_URL ?? DEFAULT_REMOTE_URL;
