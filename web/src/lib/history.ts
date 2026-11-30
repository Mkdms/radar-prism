import { useEffect, useState } from 'react';
import { type History, type Range, api } from './api.ts';
import { dataPath } from './viewer.ts';

export const RANGE_SECONDS: Record<Range, number> = {
  '1h': 3600,
  '6h': 6 * 3600,
  '24h': 86400,
  '7d': 7 * 86400,
  '30d': 30 * 86400,
};

/** One server's stored history on an even time grid. Missing slots are null, so charts show a gap. */
export interface Series {
  t: number[];
  rx: (number | null)[];
  tx: (number | null)[];
  cpu: (number | null)[];
  peak: (number | null)[];
  mem: (number | null)[];
  /** Latency per target, in ms. Null where no probe was answered. */
  ping: { name: string; ms: (number | null)[] }[];
  /** Bytes moved over the whole range. */
  rxBytes: number;
  txBytes: number;
}

export function seriesFor(history: History, id: string, range: Range, memTotal: number): Series {
  const step = history.step;
  const byTime = new Map(history.points.map((p) => [p.t, p.d[id]]));
  const end = Math.floor(Date.now() / 1000 / step) * step;
  const start = end - RANGE_SECONDS[range];
  // The targets are the ones in the newest stored point, so a renamed target starts a new line.
  let names: string[] = [];
  for (let i = history.points.length - 1; i >= 0 && names.length === 0; i--) {
    names = history.points[i]!.d[id]?.pg?.map((e) => e[0]) ?? [];
  }
  const out: Series = { t: [], rx: [], tx: [], cpu: [], peak: [], mem: [], ping: names.map((name) => ({ name, ms: [] })), rxBytes: 0, txBytes: 0 };
  for (let t = start; t <= end; t += step) {
    const p = byTime.get(t);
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
  return out;
}

const cache = new Map<Range, { at: number; data: History }>();
const loading = new Map<Range, Promise<void>>();
// Reading a long range costs the hub a lot of rows, so the longer the range, the longer a copy is kept.
const MAX_AGE: Record<Range, number> = { '1h': 55_000, '6h': 55_000, '24h': 55_000, '7d': 1_790_000, '30d': 1_790_000 };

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
