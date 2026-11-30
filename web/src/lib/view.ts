import { useSyncExternalStore } from 'react';

/*
 * How lists of servers are shown: as cards or as a table. Cards let a handful
 * of servers be taken in at a glance; a table stays readable with dozens. Until
 * someone chooses, the number of servers decides.
 */

export type View = 'cards' | 'list';

/** Above this many servers a table is the default. */
const MANY = 12;
const KEY = 'prism-view';

function stored(): View | null {
  try {
    const v = localStorage.getItem(KEY);
    return v === 'cards' || v === 'list' ? v : null;
  } catch {
    return null;
  }
}

let chosen: View | null = stored();
const listeners = new Set<() => void>();

export function setView(next: View): void {
  chosen = next;
  try {
    localStorage.setItem(KEY, next);
  } catch {
    // private browsing: the choice lasts until the tab closes
  }
  for (const l of listeners) l();
}

/** The view to use for a list of `count` servers: the saved choice, or one that suits the count. */
export function useView(count: number): View {
  const pick = useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => chosen,
  );
  return pick ?? (count > MANY ? 'list' : 'cards');
}
