import { useSyncExternalStore } from 'react';

/*
 * Two themes: black with light hairlines, and white with dark ones. The
 * surfaces and text are CSS variables in styles.css; this file keeps the
 * choice, and the same palette for the things drawn on a canvas, which cannot
 * read CSS variables.
 */

export type Theme = 'dark' | 'light';

const PALETTES = {
  dark: {
    ink: '#000000',
    hi: '#f5f5f7',
    mid: '#a1a1a6',
    low: '#7c7c84',
    grid: 'rgba(255,255,255,0.06)',
    accent: '#8fb0ff',
    accentFill: 'rgba(143,176,255,0.16)',
    up: 'rgba(245,245,247,0.62)',
    upFill: 'rgba(245,245,247,0.07)',
    hiFill: 'rgba(245,245,247,0.05)',
    alert: '#ff453a',
    /** The dots of the world map, as an RGB triple. */
    land: '245,245,247',
  },
  light: {
    ink: '#ffffff',
    hi: '#111113',
    mid: '#5a5a61',
    low: '#74747b',
    grid: 'rgba(0,0,0,0.07)',
    accent: '#2c5fd6',
    accentFill: 'rgba(44,95,214,0.14)',
    up: 'rgba(17,17,19,0.5)',
    upFill: 'rgba(17,17,19,0.06)',
    hiFill: 'rgba(17,17,19,0.05)',
    alert: '#d92b20',
    land: '17,17,19',
  },
} as const;

const KEY = 'prism-theme';

function stored(): Theme {
  // public/theme.js has already put a saved choice on the root element, before the first paint.
  if (document.documentElement.dataset.theme === 'light') return 'light';
  try {
    return localStorage.getItem(KEY) === 'light' ? 'light' : 'dark';
  } catch {
    return 'dark';
  }
}

let theme: Theme = stored();
const listeners = new Set<() => void>();

/** The colours of the current theme. The object stays the same; its values change with the theme. */
export const C: { -readonly [K in keyof (typeof PALETTES)['dark']]: string } = { ...PALETTES[theme] };

/** The colours of the other theme, for a panel that is set against the page. */
export const CI: typeof C = { ...PALETTES[theme === 'dark' ? 'light' : 'dark'] };

function apply(): void {
  document.documentElement.dataset.theme = theme;
  document.querySelector('meta[name="color-scheme"]')?.setAttribute('content', theme);
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', PALETTES[theme].ink);
  Object.assign(C, PALETTES[theme]);
  Object.assign(CI, PALETTES[theme === 'dark' ? 'light' : 'dark']);
}
apply();

export const getTheme = (): Theme => theme;

export function setTheme(next: Theme): void {
  if (next === theme) return;
  theme = next;
  try {
    localStorage.setItem(KEY, next);
  } catch {
    // private browsing: the choice lasts until the tab closes
  }
  apply();
  for (const l of listeners) l();
}

/** The current theme. Components that draw with `C` call this so they draw again when it changes. */
export function useTheme(): Theme {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    getTheme,
  );
}

export const CHART_FONT = '12px "Pretendard Variable", Pretendard, system-ui, sans-serif';

/** At or above this share of CPU, memory or disk, a figure is shown as an alert. */
export const ALERT_AT = 90;
