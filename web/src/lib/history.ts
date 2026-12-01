import { useEffect, useState } from 'react';
import { type History, type Range, api } from './api.ts';
import { dataPath } from './viewer.ts';

export const RANGE_SECONDS: Record<Range, number> = {
  '1h': 3600,
  '6h': 6 * 3600,
  '24h': 86400,
  '7d': 7 * 86400,
  '30d': 30 * 86400,
  '90d': 90 * 86400,
  '1y': 365 * 86400,
};

/** The highest, the lowest and the average of something over a stretch of time. */
export interface Spread {
  max: number;
  min: number;
  avg: number;
}

/** The spread of the readings there are. Null when there are none. */
export function spreadOf(values: readonly (number | null | undefined)[]): Spread | null {
  let max = -Infinity;
  let min = Infinity;
  let sum = 0;
  let n = 0;
  for (const v of values) {
    if (v == null) continue;
    if (v > max) max = v;
    if (v < min) min = v;
    sum += v;
    n++;
  }
  return n ? { max, min, avg: sum / n } : null;
}

/** One server's stored history on an even time grid. Missing slots are null, so charts show a gap. */
export interface Series {
  t: number[];
  rx: (number | null)[];
  tx: (number | null)[];
  cpu: (number | null)[];
  peak: (number | null)[];
  mem: (number | null)[];
  /** Memory in use as an amount, where the amounts are known. */
  used: (number | null)[];
  /** Disk and packet rates, a series each, in the order the live ring keeps them. Null where none was stored. */
  more: (number | null)[][];
  /**
   * The spread of each over the whole range. A stored point is the average of a minute or an hour;
   * the highs and lows are those of the readings inside it, where the point kept them.
   */
  stats: { cpu: Spread | null; mem: Spread | null; used: Spread | null; rx: Spread | null; tx: Spread | null; more: (Spread | null)[] };
  /** Latency per target, in ms. Null where no probe was answered. */
  ping: { name: string; ms: (number | null)[] }[];
  /** Bytes moved over the whole range. */
  rxBytes: number;
  txBytes: number;
}

/** One entry for each of the disk and packet rates. */
const MORE = [0, 1, 2, 3, 4, 5];
const NO_DISK: (number | undefined)[] = Array.from({ length: 8 }, () => undefined);
const NO_PACKETS: (number | undefined)[] = Array.from({ length: 4 }, () => undefined);

/** `sized` says whether memory comes as amounts, with `memTotal` the amount there is; without it memory is a share of a hundred. */
export function seriesFor(history: History, id: string, range: Range, memTotal: number, sized = true): Series {
  const step = history.step;
  const byTime = new Map(history.points.map((p) => [p.t, p.d[id]]));
  const end = Math.floor(Date.now() / 1000 / step) * step;
  const start = end - RANGE_SECONDS[range];
  // The targets are the ones in the newest stored point, so a renamed target starts a new line.
  let names: string[] = [];
  for (let i = history.points.length - 1; i >= 0 && names.length === 0; i--) {
    names = history.points[i]!.d[id]?.pg?.map((e) => e[0]) ?? [];
  }
  const none = { cpu: null, mem: null, used: null, rx: null, tx: null, more: MORE.map(() => null) };
  const out: Series = { t: [], rx: [], tx: [], cpu: [], peak: [], mem: [], used: [], more: MORE.map(() => []), stats: none, ping: names.map((name) => ({ name, ms: [] })), rxBytes: 0, txBytes: 0 };
  // Each of the disk and packet rates: the fastest moment, the slowest period, and the periods that had it.
  const more = MORE.map(() => ({ max: 0, min: Infinity, sum: 0, n: 0 }));
  // Readings behind the points, so that an hour of sixty readings weighs more than one of six.
  let readings = 0;
  let slots = 0;
  const cpu = { max: -Infinity, min: Infinity, sum: 0 };
  const memory = { max: -Infinity, min: Infinity, sum: 0 };
  const down = { max: 0, min: Infinity };
  const up = { max: 0, min: Infinity };
  for (let t = start; t <= end; t += step) {
    const p = byTime.get(t);
    if (p) {
      const n = p.n || 1;
      readings += n;
      slots++;
      cpu.max = Math.max(cpu.max, p.cx ?? p.c);
      cpu.min = Math.min(cpu.min, p.cn ?? p.c);
      cpu.sum += p.c * n;
      memory.max = Math.max(memory.max, p.mx ?? p.m);
      memory.min = Math.min(memory.min, p.mn ?? p.m);
      memory.sum += p.m * n;
      down.max = Math.max(down.max, p.rxx ?? p.rx / step);
      down.min = Math.min(down.min, p.rx / step);
      up.max = Math.max(up.max, p.txx ?? p.tx / step);
      up.min = Math.min(up.min, p.tx / step);
    }
    // Stored as each rate's average followed by its fastest moment: four rates of the disks, then two of packets.
    const rates = [...(p?.io ?? NO_DISK), ...(p?.pk ?? NO_PACKETS)];
    more.forEach((m, i) => {
      const avg = rates[2 * i];
      out.more[i]!.push(avg ?? null);
      if (avg == null) return;
      m.max = Math.max(m.max, rates[2 * i + 1] ?? avg);
      m.min = Math.min(m.min, avg);
      m.sum += avg;
      m.n++;
    });
    out.used.push(p && sized ? p.m : null);
    out.t.push(t);
    out.rx.push(p ? p.rx / step : null);
    out.tx.push(p ? p.tx / step : null);
    out.cpu.push(p ? p.c : null);
    out.peak.push(p ? p.cx : null);
    out.mem.push(p && memTotal > 0 ? Math.min(100, (p.m / memTotal) * 100) : null);
    for (const series of out.ping) {
      const stat = p?.pg?.find((e) => e[0] === series.name);
      series.ms.push(stat && stat[2] > 0 ? stat[1] : null);
    }
    if (p) {
      out.rxBytes += p.rx;
      out.txBytes += p.tx;
    }
  }
  if (slots) {
    const share = (v: number): number => (memTotal > 0 ? Math.min(100, (v / memTotal) * 100) : 0);
    const amounts = { max: memory.max, min: memory.min, avg: memory.sum / readings };
    out.stats = {
      cpu: { max: cpu.max, min: cpu.min, avg: cpu.sum / readings },
      mem: { max: share(amounts.max), min: share(amounts.min), avg: share(amounts.avg) },
      used: sized ? amounts : null,
      rx: { max: down.max, min: down.min, avg: out.rxBytes / (slots * step) },
      tx: { max: up.max, min: up.min, avg: out.txBytes / (slots * step) },
      more: more.map((m) => (m.n ? { max: m.max, min: m.min, avg: m.sum / m.n } : null)),
    };
  }
  return out;
}

const cache = new Map<Range, { at: number; data: History }>();
const loading = new Map<Range, Promise<void>>();
// Reading a long range costs the hub a lot of rows, so the longer the range, the longer a copy is kept.
const MAX_AGE: Record<Range, number> = { '1h': 55_000, '6h': 55_000, '24h': 55_000, '7d': 1_790_000, '30d': 1_790_000, '90d': 1_790_000, '1y': 1_790_000 };

/** Fetches a range unless a fresh copy is cached. Callers asking at the same time share one request. */
function refresh(range: Range): Promise<void> {
  const hit = cache.get(range);
  if (hit && Date.now() - hit.at < MAX_AGE[range]) return Promise.resolve();
  let job = loading.get(range);
  if (!job) {
    job = api<History>('GET', dataPath(`/api/history?range=${range}`))
      .then((data) => void cache.set(range, { at: Date.now(), data }))
      .finally(() => loading.delete(range));
    loading.set(range, job);
  }
  return job;
}

/** Stored history for a range, refreshed once a minute while it is on screen. */
export function useHistory(range: Range | null): History | null {
  const [, bump] = useState(0);

  useEffect(() => {
    if (!range) return;
    let alive = true;
    const load = async () => {
      try {
        await refresh(range);
        if (alive) bump((n) => n + 1);
      } catch {
        // keep showing what we have; the next tick tries again
      }
    };
    void load();
    const timer = window.setInterval(load, 60_000);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, [range]);

  return range ? (cache.get(range)?.data ?? null) : null;
}

/** Bytes each server moved in the last 24 hours and the last 30 days, as [down, up]. */
export interface Traffic {
  day: Record<string, [number, number]>;
  month: Record<string, [number, number]>;
  /** Since the 1st of this month in the panel's time zone. */
  calendar: Record<string, [number, number]>;
  /** Since the billing cycle began, for servers whose plan has one. */
  cycle: Record<string, { rx: number; tx: number; since: number }>;
}

let traffic: { at: number; data: Traffic } | null = null;
let trafficJob: Promise<void> | null = null;

/** Drops what was fetched. The admin and a visitor are given different copies of the same things. */
export function forgetData(): void {
  cache.clear();
  traffic = null;
}

/**
 * Traffic totals, refreshed every five minutes while something on screen
 * shows them. A page that will not show them says so and nothing is asked for.
 */
export function useTraffic(wanted = true): Traffic | null {
  const [, bump] = useState(0);
  useEffect(() => {
    if (!wanted) return;
    let alive = true;
    const load = async () => {
      if (!traffic || Date.now() - traffic.at > 290_000) {
        trafficJob ??= api<Traffic>('GET', dataPath('/api/traffic'))
          .then((data) => void (traffic = { at: Date.now(), data }))
          .catch(() => {})
          .finally(() => (trafficJob = null));
        await trafficJob;
      }
      if (alive) bump((n) => n + 1);
    };
    void load();
    const timer = window.setInterval(load, 300_000);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, [wanted]);
  return wanted ? (traffic?.data ?? null) : null;
}
