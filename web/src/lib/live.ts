import { useSyncExternalStore } from 'react';
import { type Host, type Sample, type Server, api } from './api.ts';
import { dataPath, isVisitor } from './viewer.ts';

/**
 * The live picture of every server, fed by one WebSocket to the hub.
 * Components read it through `useLive`; charts subscribe directly and redraw
 * without going through React.
 */

export type Status = 'connecting' | 'live' | 'reconnecting';

/** Recent readings of one server, oldest first. Times are seconds. */
export interface Ring {
  t: number[];
  rx: number[];
  tx: number[];
  cpu: number[];
  mem: number[];
  /** Memory in use as an amount, beside `mem`, its share. 0 where the amount is not known. */
  used: number[];
  /**
   * Disk and packet rates a second, a series each: bytes read, bytes written,
   * reads, writes, packets in, packets out. 0 where the agent reports none.
   */
  more: number[][];
}

/** Where the two series of each of those charts are among `more`. */
export const MORE = { diskBytes: 0, diskOps: 2, packets: 4 } as const;
const MORE_COUNT = 6;

/** How much live history is kept and shown: five minutes. */
export const LIVE_WINDOW = 300;
const RING_MAX = 400;
const TOTAL_TICK = 2000;
const FRESH_MS = 10_000;

const emptyRing = (): Ring => ({ t: [], rx: [], tx: [], cpu: [], mem: [], used: [], more: Array.from({ length: MORE_COUNT }, () => []) });

/** Recent latency of one server: one series per target, in the order the agent lists them. */
export interface PingRing {
  t: number[];
  names: string[];
  ms: (number | null)[][];
}
const NO_PINGS: PingRing = { t: [], names: [], ms: [] };

let status: Status = 'connecting';
let servers: Server[] = [];
let latest: Record<string, Sample> = {};
let skew = 0;
const rings = new Map<string, Ring>();
const pings = new Map<string, PingRing>();
let total = emptyRing();
const listeners = new Set<() => void>();

function emit(): void {
  for (const l of listeners) l();
}

export function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Reads from the store. `select` must return the same reference until its data changes. */
export function useLive<T>(select: () => T): T {
  return useSyncExternalStore(subscribe, select);
}

export const getStatus = (): Status => status;
export const getServers = (): Server[] => servers;
export const getLatest = (): Record<string, Sample> => latest;
export const getRing = (id: string): Ring => rings.get(id) ?? emptyRing();
export const getPingRing = (id: string): PingRing => pings.get(id) ?? NO_PINGS;
export const getTotalRing = (): Ring => total;

/**
 * Puts the servers in an order at once, ahead of the panel saying so: the
 * admin has just dragged one, and the list should not jump back while the
 * request is on its way. Servers the order does not name stay after the rest.
 */
export function setServerOrder(ids: string[]): void {
  const byId = new Map(servers.map((s) => [s.id, s]));
  const named = ids.map((id) => byId.get(id)).filter((s): s is Server => s !== undefined);
  servers = [...named, ...servers.filter((s) => !ids.includes(s.id))];
  emit();
}
/** The hub's clock in ms, so "seconds ago" does not depend on this device's clock. */
export const hubNow = (): number => Date.now() + skew;
/** Sets the clock from a time the hub sent. The status page uses it too. */
export const syncClock = (hubMs: number): void => void (skew = hubMs - Date.now());

/**
 * Where the stretch the live charts draw begins in a ring: the index of its
 * first reading inside the window. A ring keeps a little more than is drawn,
 * and all of it for a server that has stopped reporting.
 */
export function liveFrom(times: readonly number[]): number {
  const start = hubNow() / 1000 - LIVE_WINDOW;
  let i = times.length;
  while (i > 0 && times[i - 1]! >= start) i--;
  return i;
}

function push(ring: Ring, t: number, rx: number, tx: number, cpu: number, mem: number, used = 0, more: readonly number[] = []): void {
  ring.t.push(t);
  ring.rx.push(rx);
  ring.tx.push(tx);
  ring.cpu.push(cpu);
  ring.mem.push(mem);
  ring.used.push(used);
  ring.more.forEach((series, i) => series.push(more[i] ?? 0));
  if (ring.t.length > RING_MAX) {
    for (const k of ['t', 'rx', 'tx', 'cpu', 'mem', 'used'] as const) ring[k].shift();
    for (const series of ring.more) series.shift();
  }
}

function pushPing(id: string, t: number, ping: [string, number][]): void {
  let ring = pings.get(id);
  // The agent lists its targets in a fixed order; a different list means its settings changed.
  if (!ring || ring.names.length !== ping.length || ring.names.some((name, i) => name !== ping[i]![0])) {
    pings.set(id, (ring = { t: [], names: ping.map(([name]) => name), ms: ping.map(() => []) }));
  }
  ring.t.push(t);
  ping.forEach(([, ms], i) => ring.ms[i]!.push(ms >= 0 ? ms : null));
  if (ring.t.length > RING_MAX) {
    ring.t.shift();
    for (const series of ring.ms) series.shift();
  }
}

function patchServer(id: string, patch: Partial<Server>): void {
  servers = servers.map((s) => (s.id === id ? { ...s, ...patch } : s));
}

/** Index of the last time at or before `t`, or -1. `times` is ascending. */
function lastAtOrBefore(times: number[], t: number): number {
  let lo = 0;
  let hi = times.length - 1;
  let found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (times[mid]! <= t) {
      found = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return found;
}

/**
 * Fills the charts with the last few minutes the hub remembers, so they do not
 * start empty. Readings that arrived over the socket in the meantime are kept.
 */
async function prefill(): Promise<void> {
  let recent: Record<string, number[][]>;
  try {
    recent = await api<Record<string, number[][]>>('GET', dataPath('/api/recent'));
  } catch {
    return; // the charts simply fill as readings arrive
  }
  for (const [id, rows] of Object.entries(recent)) {
    const ring = emptyRing();
    for (const [t = 0, cpu = 0, mem = 0, rx = 0, tx = 0, used = 0, ...more] of rows) push(ring, t / 1000, rx, tx, cpu, mem, used, more);
    const lastT = ring.t[ring.t.length - 1] ?? 0;
    const live = rings.get(id);
    live?.t.forEach((t, i) => t > lastT && push(ring, t, live.rx[i]!, live.tx[i]!, live.cpu[i]!, live.mem[i]!, live.used[i]!, live.more.map((series) => series[i]!)));
    rings.set(id, ring);
  }

  // Rebuild the all-servers series on the same grid the ticker uses.
  const now = hubNow() / 1000;
  const rebuilt = emptyRing();
  for (let t = now - LIVE_WINDOW; t <= now; t += TOTAL_TICK / 1000) {
    let rx = 0;
    let tx = 0;
    let cpu = 0;
    let n = 0;
    for (const ring of rings.values()) {
      const i = lastAtOrBefore(ring.t, t);
      if (i < 0 || t - ring.t[i]! > FRESH_MS / 1000) continue;
      rx += ring.rx[i]!;
      tx += ring.tx[i]!;
      cpu += ring.cpu[i]!;
      n++;
    }
    if (n) push(rebuilt, t, rx, tx, cpu / n, 0);
  }
  total = rebuilt;
  emit();
}

type Message =
  | { type: 'init'; now: number; servers: Server[]; latest: Record<string, Sample> }
  | { type: 'sample'; id: string; s: Sample }
  | { type: 'host'; id: string; host: Host }
  | { type: 'online'; id: string }
  | { type: 'offline'; id: string; lastSeen: number }
  | { type: 'servers'; servers: Server[] }
  | { type: 'bye'; reason: string };

function handle(msg: Message, signedOut: () => void): void {
  switch (msg.type) {
    case 'init':
      syncClock(msg.now);
      servers = msg.servers;
      latest = msg.latest;
      status = 'live';
      void prefill();
      break;
    case 'sample': {
      const s = msg.s;
      latest = { ...latest, [msg.id]: s };
      let ring = rings.get(msg.id);
      if (!ring) rings.set(msg.id, (ring = emptyRing()));
      push(ring, s.t / 1000, s.rxRate, s.txRate, s.cpu, s.memTotal > 0 ? (s.memUsed / s.memTotal) * 100 : 0, s.memUsed, [...(s.io ?? [0, 0, 0, 0]), ...(s.pk ?? [0, 0])]);
      if (s.ping?.length) pushPing(msg.id, s.t / 1000, s.ping);
      if (!servers.find((x) => x.id === msg.id)?.online) patchServer(msg.id, { online: true });
      break;
    }
    case 'host':
      patchServer(msg.id, { host: msg.host });
      break;
    case 'online':
      patchServer(msg.id, { online: true });
      break;
    case 'offline':
      patchServer(msg.id, { online: false, lastSeen: msg.lastSeen });
      break;
    case 'servers': {
      servers = msg.servers;
      const ids = new Set(servers.map((s) => s.id));
      latest = Object.fromEntries(Object.entries(latest).filter(([id]) => ids.has(id)));
      for (const id of rings.keys()) if (!ids.has(id)) rings.delete(id);
      for (const id of pings.keys()) if (!ids.has(id)) pings.delete(id);
      break;
    }
    case 'bye':
      signedOut();
      return;
  }
  emit();
}

/** Adds one point to the all-servers series from each online server's newest reading. */
function tickTotal(): void {
  const now = hubNow();
  let rx = 0;
  let tx = 0;
  let cpu = 0;
  let n = 0;
  for (const s of servers) {
    const sample = latest[s.id];
    if (!s.online || !sample || now - sample.t > FRESH_MS) continue;
    rx += sample.rxRate;
    tx += sample.txRate;
    cpu += sample.cpu;
    n++;
  }
  push(total, now / 1000, rx, tx, n ? cpu / n : 0, 0);
  emit();
}

/**
 * Opens the connection and keeps it open. Returns a function that closes it
 * for good. A visitor's connection is the public one: the same messages, with
 * less in them. `signedOut` is called when the hub will not have this viewer
 * any more: the session ended, or what visitors may see was changed.
 */
export function connect(signedOut: () => void): () => void {
  const visitor = isVisitor();
  let ws: WebSocket | null = null;
  let stopped = false;
  let attempts = 0;
  let retryTimer = 0;

  const open = (): void => {
    ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}${visitor ? '/ws/public' : '/ws'}`);
    ws.onopen = () => {
      attempts = 0;
    };
    ws.onmessage = (e) => {
      if (typeof e.data !== 'string' || e.data === 'pong') return;
      try {
        handle(JSON.parse(e.data) as Message, signedOut);
      } catch (err) {
        console.error('bad message from the hub', err);
      }
    };
    ws.onclose = () => {
      if (stopped) return;
      status = 'reconnecting';
      emit();
      void retry();
    };
  };

  const retry = async (): Promise<void> => {
    attempts++;
    // The hub hangs up on visitors when the admin changes what they may see. The app asks what that is now.
    if (visitor) signedOut();
    // A refused handshake looks like any other close, so ask whether the session still stands.
    else if (attempts >= 2) {
      try {
        const state = await api<{ authed: boolean }>('GET', '/api/state');
        if (!state.authed) return signedOut();
      } catch {
        // offline: keep trying
      }
    }
    if (!stopped) retryTimer = window.setTimeout(open, Math.min(1000 * 2 ** (attempts - 1), 15_000));
  };

  status = 'connecting';
  total = emptyRing();
  open();
  // An idle connection is dropped by the network after a while; the hub answers "ping" without waking up.
  const pingTimer = window.setInterval(() => ws?.readyState === WebSocket.OPEN && ws.send('ping'), 30_000);
  const totalTimer = window.setInterval(tickTotal, TOTAL_TICK);

  return () => {
    stopped = true;
    window.clearTimeout(retryTimer);
    window.clearInterval(pingTimer);
    window.clearInterval(totalTimer);
    ws?.close();
    servers = [];
    latest = {};
    rings.clear();
    pings.clear();
  };
}
