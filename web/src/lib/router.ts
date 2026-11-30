import { useSyncExternalStore } from 'react';

// A handful of screens do not need a routing library: the path is the state.

const listeners = new Set<() => void>();
const notify = (): void => listeners.forEach((l) => l());
window.addEventListener('popstate', notify);

/*
 * The public pages can live under /status. They are the same screens with the
 * same links, so screens write and read paths without that prefix, and it is
 * added and taken off here.
 */
let base = '';

/** Set by the app before it draws anything. */
export function setBase(prefix: string): void {
  base = prefix;
}

/** A path as the address bar has it. */
export const hrefTo = (to: string): string => (base ? (to === '/' ? base : base + to) : to);

function here(): string {
  const path = location.pathname;
  if (!base) return path;
  if (path === base) return '/';
  return path.startsWith(base + '/') ? path.slice(base.length) : path;
}

export function navigate(to: string): void {
  if (to === here()) return;
  history.pushState(null, '', hrefTo(to));
  window.scrollTo(0, 0);
  notify();
}

const watch = (l: () => void): (() => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

/** The path the screens go by. */
export function usePath(): string {
  return useSyncExternalStore(watch, here);
}

/** The path as it is in the address bar, which is what decides who the pages are for. */
export function useAddress(): string {
  return useSyncExternalStore(watch, () => location.pathname);
}
