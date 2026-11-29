import { Emitter } from './pubsub';
import type { Settings, ThemeChoice } from './settings';

/**
 * The light or dark look of the 2D app. `<html data-theme>` always holds the
 * resolved theme, never `system`: the stylesheet keys off it, and canvases
 * read it through `currentTheme()`. The 3D window and the saved summary
 * images are not themed and stay dark (see `.scene-dialog` in styles.css and
 * the dark default in `graph-palette.ts`).
 *
 * `index.html` repeats `resolveTheme` in a few inline lines so a light page
 * never shows a dark first frame; `startTheme` re-applies it after boot.
 */
export type Theme = 'light' | 'dark';

export const LIGHT_QUERY = '(prefers-color-scheme: light)';

/** Light for Light, and for System when the OS prefers light. Anything else,
 *  including an OS that reports no preference, is dark. */
export function resolveTheme(choice: ThemeChoice, prefersLight: boolean | undefined): Theme {
  if (choice === 'light') return 'light';
  if (choice === 'system' && prefersLight === true) return 'light';
  return 'dark';
}

/** Emits the resolved theme whenever it changes. */
export const themeEvents = new Emitter<{ change: Theme }>();

/** The theme on the page now; dark where there is no page (Node). */
export function currentTheme(doc: Document | undefined = globalThis.document): Theme {
  return doc?.documentElement?.dataset.theme === 'light' ? 'light' : 'dark';
}

interface ThemeSettings {
  readonly current: Readonly<Pick<Settings, 'theme'>>;
  on(event: 'change', handler: (value: Settings) => void): () => void;
}

type MatchMedia = (query: string) => MediaQueryList;

/**
 * Applies the chosen theme to `doc` and keeps it applied as the setting and
 * the OS preference change. `matchMedia` is passed in (jsdom has none; a
 * missing one means no preference). Returns a function that stops following.
 */
export function startTheme(doc: Document, store: ThemeSettings, matchMedia?: MatchMedia): () => void {
  const query = matchMedia?.(LIGHT_QUERY);
  const apply = () => {
    const theme = resolveTheme(store.current.theme, query?.matches);
    const root = doc.documentElement;
    if (root.dataset.theme === theme) return;
    root.dataset.theme = theme;
    themeEvents.emit('change', theme);
  };
  apply();
  const offSettings = store.on('change', apply);
  query?.addEventListener?.('change', apply);
  return () => {
    offSettings();
    query?.removeEventListener?.('change', apply);
  };
}
