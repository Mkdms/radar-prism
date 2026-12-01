/*
 * What visitors see when the panel has a public page.
 *
 * The public page is the panel's own pages, read-only, for anyone without a
 * session. What it is given is cut down here, on the panel's side, before it
 * is sent: the page cannot show what it was never told. The admin chooses
 * where the page is and how much of each kind of thing it carries.
 *
 * Always, once it is on: each server's name and category, whether it is
 * online, its country, the name of its system, and its live shares and
 * speeds. Never, whatever is switched on: a whole address, tokens, the
 * agent's version, the note on a plan and how long it is rented for, the city
 * or a place set by hand, and anything of the panel's settings. An address is
 * shown only if the admin asks for it, and then only its first half.
 */
import type { Plan } from './billing.ts';
import { COUNTRY_POINTS } from './country-points.ts';
import type { Geo, Host, Point, Sample } from './metrics.ts';

/** Nowhere, at /status only, or as the panel's front page as well. */
export type PublicAt = 'off' | 'status' | 'root';

export interface PublicPage {
  at: PublicAt;
  /** How large each machine is: cores, and memory, swap and disk as amounts and not only as shares. */
  sizes: boolean;
  /** What each machine runs: the system's version, kernel, processor and kind of virtual machine, and its counts of processes and connections. */
  system: boolean;
  /** How much traffic each server has moved: the last day, the last thirty, this month, since it started. */
  traffic: boolean;
  /** What each server is rented on: its allowance, what is used and left of it, and when it is due. */
  plan: boolean;
  /** The first half of the address each server connects from. */
  ip: boolean;
  /** A page for each server, with its history. */
  server: boolean;
  /** The map of where the servers are. */
  nodes: boolean;
  /** The wall display. */
  wall: boolean;
}

const SHOWN = ['sizes', 'system', 'traffic', 'plan', 'ip', 'server', 'nodes', 'wall'] as const;
export const PUBLIC_OFF: PublicPage = { at: 'off', sizes: false, system: false, traffic: false, plan: false, ip: false, server: false, nodes: false, wall: false };

/**
 * The setting as it is kept. Before the page could be the front page and
 * before it could show more, the setting was a single yes or no for /status.
 */
export function publicFrom(stored: unknown): PublicPage {
  if (stored === true) return { ...PUBLIC_OFF, at: 'status' };
  if (!stored || typeof stored !== 'object') return { ...PUBLIC_OFF };
  const s = stored as Record<string, unknown>;
  const out: PublicPage = { ...PUBLIC_OFF, at: s.at === 'status' || s.at === 'root' ? s.at : 'off' };
  for (const key of SHOWN) out[key] = s[key] === true;
  return out;
}

/** Applies a change from the panel. Fields left out stay as they are. Throws when a value is not valid. */
export function mergePublic(current: PublicPage, patch: unknown): PublicPage {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw new Error('publicPage must be an object');
  const p = patch as Record<string, unknown>;
  const next = { ...current };
  if (p.at !== undefined) {
    if (p.at !== 'off' && p.at !== 'status' && p.at !== 'root') throw new Error('publicPage.at must be off, status or root');
    next.at = p.at;
  }
  for (const key of SHOWN) {
    if (p[key] === undefined) continue;
    if (typeof p[key] !== 'boolean') throw new Error(`publicPage.${key} must be true or false`);
    next[key] = p[key];
  }
  return next;
}

const share = (used: number, total: number): number => (total > 0 ? Math.round((used / total) * 1000) / 10 : 0);

/**
 * An address with its second half left out: enough to tell which network a
 * server is on, not enough to reach it. "203.0.113.45" is "203.0.*.*", and
 * "2001:db8:12:34::1" is "2001:db8:*".
 */
export function maskAddress(address: string): string {
  if (address.includes(':')) {
    const groups = address.split(':').filter(Boolean).slice(0, 2);
    return groups.length === 2 ? groups.join(':') + ':*' : '';
  }
  const parts = address.split('.');
  return parts.length === 4 ? `${parts[0]}.${parts[1]}.*.*` : '';
}

/** A server as the list keeps it, with what the admin's own pages are given. */
export interface Listed {
  id: string;
  name: string;
  group: string;
  lastSeen: number | null;
  online: boolean;
  host: Host | null;
  geo: Geo | null;
  plan: Plan | null;
  usage: { rx: number; tx: number; since: number } | null;
  /** The address the agent last connected from, or ''. */
  addr: string;
}

/**
 * A server for visitors, in the shape the admin's pages take, so the same
 * pages draw it. What is not shown is empty, not absent.
 */
export function serverForVisitors(s: Listed, p: PublicPage): unknown {
  const h = s.host;
  // The country, at the one point the map has for it. A city, or the spot the admin picked, would say more.
  const point = s.geo?.country ? COUNTRY_POINTS[s.geo.country] : undefined;
  return {
    id: s.id,
    name: s.name,
    group: s.group,
    createdAt: 0,
    lastSeen: s.lastSeen,
    online: s.online,
    host: h
      ? {
          agent: '',
          os: h.os,
          // Without the details, the system's name alone: enough for its mark.
          platform: p.system ? h.platform : (h.platform.split(' ')[0] ?? ''),
          kernel: p.system ? h.kernel : '',
          arch: p.system ? h.arch : '',
          virt: p.system ? h.virt : '',
          cpu: p.system ? h.cpu : '',
          cores: p.sizes ? h.cores : 0,
          boot: h.boot,
        }
      : null,
    geo: s.geo?.country && point ? { lat: point[0], lon: point[1], country: s.geo.country, city: '', manual: false } : null,
    plan: p.plan && s.plan ? { cycleDay: s.plan.cycleDay, quota: s.plan.quota, mode: s.plan.mode, expires: s.plan.expires, renew: 0, note: '' } : null,
    usage: p.plan ? s.usage : null,
    addr: p.ip ? maskAddress(s.addr) : '',
  };
}

/**
 * A reading for visitors, in the shape of a full one. Without sizes, memory,
 * swap and disk are sent as a share out of 100, which the pages draw the same
 * way and cannot turn back into amounts.
 */
export function sampleForVisitors(s: Sample, p: PublicPage): Sample {
  const amounts = p.sizes;
  return {
    t: s.t,
    cpu: s.cpu,
    load: s.load,
    memUsed: amounts ? s.memUsed : share(s.memUsed, s.memTotal),
    memTotal: amounts ? s.memTotal : 100,
    swapUsed: amounts ? s.swapUsed : share(s.swapUsed, s.swapTotal),
    swapTotal: amounts ? s.swapTotal : s.swapTotal > 0 ? 100 : 0,
    diskUsed: amounts ? s.diskUsed : share(s.diskUsed, s.diskTotal),
    diskTotal: amounts ? s.diskTotal : 100,
    rxRate: s.rxRate,
    txRate: s.txRate,
    rxTotal: p.traffic ? s.rxTotal : 0,
    txTotal: p.traffic ? s.txTotal : 0,
    boot: s.boot,
    procs: p.system ? s.procs : 0,
    tcp: p.system ? s.tcp : 0,
    udp: p.system ? s.udp : 0,
    // Speeds, like those of the network above.
    ...(s.io ? { io: s.io } : {}),
    ...(s.pk ? { pk: s.pk } : {}),
  };
}

/**
 * A stored minute or hour of one server, for the charts on its public page:
 * processor, memory, what it moved and how fast its disks and packets went,
 * each with its range where one was kept. Memory follows the same rule as a
 * reading: an amount, or a share of the memory the server has now.
 */
export function pointForVisitors(point: Point, memTotal: number, p: PublicPage): unknown {
  const memory = (bytes: number): number => (p.sizes ? bytes : share(bytes, memTotal));
  return {
    n: point.n,
    c: point.c,
    cx: point.cx,
    ...(point.cn === undefined ? {} : { cn: point.cn }),
    m: memory(point.m),
    ...(point.mn === undefined || point.mx === undefined ? {} : { mn: memory(point.mn), mx: memory(point.mx) }),
    rx: point.rx,
    tx: point.tx,
    ...(point.rxx === undefined || point.txx === undefined ? {} : { rxx: point.rxx, txx: point.txx }),
    ...(point.io ? { io: point.io } : {}),
    ...(point.pk ? { pk: point.pk } : {}),
  };
}
