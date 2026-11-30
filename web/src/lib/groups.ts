import type { Server } from './api.ts';
import { type Dict, dict, everyDict, localeTag } from './i18n.ts';

export interface Group {
  /** What tells this category from the others: '' for servers without one. Not for display. */
  key: string;
  label: string;
  servers: Server[];
}

/*
 * A category is stored as the text someone typed. The built-in ones have a
 * name in each language, and a server filed under any of those names belongs
 * to the same category and is shown in the reader's language. Anything else is
 * a category of the owner's own and is shown as typed.
 */
const BUILT_IN = ['production', 'staging', 'testing', 'development', 'app', 'database', 'gateway', 'relay', 'storage', 'backup', 'monitoring', 'build', 'game'] as const;
type BuiltIn = (typeof BUILT_IN)[number];

// A dictionary that lacks a name falls back to the key, so a gap shows as English-like text and not as a blank.
const nameIn = (d: Dict, k: BuiltIn): string => d.groupNames[k] ?? k;

const fold = (text: string): string => text.trim().toLowerCase().replace(/\s+/g, ' ');

let names: Map<string, BuiltIn> | undefined;
function builtIn(text: string): BuiltIn | undefined {
  names ??= new Map(everyDict().flatMap((d) => BUILT_IN.map((k) => [fold(nameIn(d, k)), k] as const)));
  return names.get(fold(text));
}

/** A category as people read it: a built-in one in the current language, any other as it was typed. */
export function groupLabel(text: string): string {
  const known = builtIn(text);
  return known ? nameIn(dict(), known) : text;
}

/** Whether two stored texts name the same category. */
export function sameGroup(a: string, b: string): boolean {
  const x = builtIn(a);
  const y = builtIn(b);
  return x || y ? x === y : a.trim() === b.trim();
}

/** Servers by category: the built-in ones in their fixed order, then the owner's own in dictionary order, then the unfiled. */
export function groupServers(servers: Server[]): Group[] {
  const collator = new Intl.Collator(localeTag());
  // A built-in category is keyed by its name in this language; no other text can equal that, since it would be the same built-in.
  const byKey = new Map<string, { rank: number; label: string; servers: Server[] }>();
  for (const s of servers) {
    const known = builtIn(s.group);
    const label = known ? nameIn(dict(), known) : s.group;
    const entry = byKey.get(label);
    if (entry) entry.servers.push(s);
    else byKey.set(label, { rank: s.group === '' ? BUILT_IN.length + 1 : known ? BUILT_IN.indexOf(known) : BUILT_IN.length, label, servers: [s] });
  }
  return [...byKey.entries()]
    .sort(([a, x], [b, y]) => x.rank - y.rank || collator.compare(a, b))
    .map(([key, g]) => ({ key, label: key || dict().ungrouped, servers: g.servers }));
}

/** What the category field offers: the categories in use, then the built-in ones not yet used. */
export function groupChoices(servers: Server[]): string[] {
  const inUse = groupServers(servers)
    .filter((g) => g.key !== '')
    .map((g) => g.label);
  return [...new Set([...inUse, ...BUILT_IN.map((k) => nameIn(dict(), k))])];
}
