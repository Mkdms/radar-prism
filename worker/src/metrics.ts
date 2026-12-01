import { num, str } from './util.ts';

/** One reading from an agent. Sizes in bytes, rates in bytes per second, t in ms. */
export interface Sample {
  t: number;
  cpu: number;
  load: [number, number, number];
  memUsed: number;
  memTotal: number;
  swapUsed: number;
  swapTotal: number;
  diskUsed: number;
  diskTotal: number;
  rxRate: number;
  txRate: number;
  rxTotal: number;
  txTotal: number;
  boot: number;
  procs: number;
  tcp: number;
  udp: number;
  /**
   * What the disks did in a second: bytes read, bytes written, reads, writes.
   * Left out when the agent reports none: an older agent, or a machine with
   * no disk of its own to read counters from, as most containers are.
   */
  io?: [number, number, number, number];
  /** Packets a second, in and out. Left out for an agent from before they were counted. */
  pk?: [number, number];
  /**
   * Latency to the targets set up on the agent, as [name, ms]. A probe that
   * got no answer is -1. Left out when the agent has no targets.
   */
  ping?: [string, number][];
}

/** How many latency targets one server may report. */
export const MAX_PING = 4;

/** One latency target over a period: name, average ms of the answered probes, answered, unanswered. */
export type PingStat = [string, number, number, number];

export interface Host {
  agent: string;
  os: string;
  platform: string;
  kernel: string;
  arch: string;
  virt: string;
  cpu: string;
  cores: number;
  boot: number;
}

/** Roughly where a server is: good to a city, never an address. */
export interface Geo {
  lat: number;
  lon: number;
  /** ISO 3166 two-letter code, or '' when unknown. */
  country: string;
  city: string;
  /** Set by the admin rather than looked up from the agent's connection. */
  manual: boolean;
}

/** Checks a location from either source. Coordinates are kept to two decimals, about a kilometre. */
export function parseGeo(v: unknown, manual: boolean): Geo | null {
  if (!v || typeof v !== 'object') return null;
  const m = v as Record<string, unknown>;
  if (typeof m.lat !== 'number' || typeof m.lon !== 'number') return null;
  const { lat, lon } = m;
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
  // Exactly (0, 0) is what a failed lookup looks like, not a place with servers.
  if (lat === 0 && lon === 0) return null;
  const country = typeof m.country === 'string' && /^[A-Za-z]{2}$/.test(m.country) ? m.country.toUpperCase() : '';
  return { lat: Math.round(lat * 100) / 100, lon: Math.round(lon * 100) / 100, country, city: str(m.city, 48), manual };
}

/**
 * One server's summary of a minute (or an hour), as stored. All servers share
 * one row per minute, which keeps daily row writes far below the free quota.
 * n samples; c/cx CPU average and peak; m/s/d memory, swap and disk used;
 * l load; rx/tx bytes moved in the period; p/tcp/udp counts;
 * rt/tt/b the agent's running totals and boot time, used to resume counting;
 * pg latency per target, when the agent probes any.
 */
export interface Point {
  n: number;
  c: number;
  cx: number;
  m: number;
  s: number;
  d: number;
  l: number;
  rx: number;
  tx: number;
  p: number;
  tcp: number;
  udp: number;
  rt: number;
  tt: number;
  b: number;
  /**
   * The range inside the period: the lowest CPU reading (its highest is `cx`),
   * the least and most memory in use, and the fastest moment in each direction
   * in bytes a second. Rows written before these were kept have none of them.
   */
  cn?: number;
  mn?: number;
  mx?: number;
  rxx?: number;
  txx?: number;
  /**
   * Disk and packet rates over the period, each as its average followed by
   * its fastest moment. io: bytes read, bytes written, reads and writes a
   * second (eight numbers). pk: packets in and out a second (four). Left out
   * where the agent reported none.
   */
  io?: number[];
  pk?: number[];
  pg?: PingStat[];
}

/** Rates being averaged: their sums, their fastest moments, and how many readings or periods had them. */
type Running = { sum: number[]; top: number[]; n: number };

/** A Point still being built: the sums are kept so the averages stay exact. */
export type Acc = Point & { cpuSum: number; memSum: number; ioRun?: Running; pkRun?: Running };
export type Totals = { rx: number; tx: number; boot: number };
export type Moved = { rx: number; tx: number };
export type DataRow = { t: number; data: string };

const round1 = (v: number): number => Math.round(v * 10) / 10;
const round2 = (v: number): number => Math.round(v * 100) / 100;

// Agents are only half trusted: a compromised server can send anything, so
// every field is coerced to a bounded number or a short printable string.

function parsePing(v: unknown): [string, number][] {
  if (!Array.isArray(v)) return [];
  const out: [string, number][] = [];
  for (const item of v.slice(0, MAX_PING) as unknown[]) {
    if (!item || typeof item !== 'object') continue;
    const { n, ms } = item as Record<string, unknown>;
    const name = str(n, 24).trim();
    if (!name || out.some(([taken]) => taken === name)) continue;
    out.push([name, typeof ms === 'number' && Number.isFinite(ms) && ms >= 0 ? round1(Math.min(ms, 60_000)) : -1]);
  }
  return out;
}

/** The most anything is believed to happen in a second. */
const RATE_MAX = 1e9;

export function parseSample(m: Record<string, unknown>, now: number): Sample {
  const ping = parsePing(m.ping);
  const disk = m.disk && typeof m.disk === 'object' && !Array.isArray(m.disk) ? (m.disk as Record<string, unknown>) : null;
  const load = Array.isArray(m.load) ? (m.load as unknown[]) : [];
  const memTotal = Math.round(num(m.memTotal));
  const swapTotal = Math.round(num(m.swapTotal));
  const diskTotal = Math.round(num(m.diskTotal));
  return {
    t: now, // the hub's clock, not the agent's
    cpu: round1(num(m.cpu, 100)),
    load: [round2(num(load[0], 1e6)), round2(num(load[1], 1e6)), round2(num(load[2], 1e6))],
    memUsed: Math.round(num(m.memUsed, memTotal)),
    memTotal,
    swapUsed: Math.round(num(m.swapUsed, swapTotal)),
    swapTotal,
    diskUsed: Math.round(num(m.diskUsed, diskTotal)),
    diskTotal,
    rxRate: Math.round(num(m.rxRate)),
    txRate: Math.round(num(m.txRate)),
    rxTotal: Math.round(num(m.rxTotal)),
    txTotal: Math.round(num(m.txTotal)),
    boot: Math.round(num(m.boot)),
    procs: Math.round(num(m.procs, 1e7)),
    tcp: Math.round(num(m.tcp, 1e7)),
    udp: Math.round(num(m.udp, 1e7)),
    ...(disk ? { io: [Math.round(num(disk.read)), Math.round(num(disk.write)), round1(num(disk.readOps, RATE_MAX)), round1(num(disk.writeOps, RATE_MAX))] as Sample['io'] } : {}),
    ...(typeof m.rxPackets === 'number' ? { pk: [round1(num(m.rxPackets, RATE_MAX)), round1(num(m.txPackets, RATE_MAX))] as Sample['pk'] } : {}),
    ...(ping.length ? { ping } : {}),
  };
}

/** Adds one reading's rates, or one period's averages and fastest moments, to the running ones. */
function foldRates(r: Running | undefined, rates: readonly number[] | undefined, tops: readonly number[] | undefined = rates): Running | undefined {
  if (!rates || !tops) return r;
  if (!r) return { sum: [...rates], top: [...tops], n: 1 };
  return { sum: rates.map((v, i) => (r.sum[i] ?? 0) + v), top: tops.map((v, i) => Math.max(r.top[i] ?? 0, v)), n: r.n + 1 };
}

/** As stored: each rate's average, then its fastest moment. The first `whole` rates are amounts of bytes, kept whole. */
function storedRates(r: Running, whole: number): number[] {
  return r.sum.flatMap((sum, i) => (i < whole ? [Math.round(sum / r.n), Math.round(r.top[i]!)] : [round1(sum / r.n), round1(r.top[i]!)]));
}

const averages = (stored: number[]): number[] => stored.filter((_, i) => i % 2 === 0);
const fastest = (stored: number[]): number[] => stored.filter((_, i) => i % 2 === 1);

export function parseHost(m: Record<string, unknown>): Host {
  return {
    agent: str(m.agent, 32),
    os: str(m.os, 32),
    platform: str(m.platform, 64),
    kernel: str(m.kernel, 64),
    arch: str(m.arch, 16),
    virt: str(m.virt, 32),
    cpu: str(m.cpu, 96),
    cores: Math.round(num(m.cores, 4096)),
    boot: Math.round(num(m.boot)),
  };
}

/**
 * Bytes moved since the previous reading, worked out from the agent's running
 * totals, so readings lost to a reconnect are not lost from the count.
 *
 * A reboot is recognised by both signs together: the boot time moved and a
 * counter went backwards. The boot time alone is not enough. It is worked out
 * from the system clock, so a clock correction moves it, and counting the
 * whole total again would then add days of traffic that never happened. The
 * price is a small undercount when a server reboots and has already moved
 * more than its old totals before it reports again.
 */
export function trafficDelta(prev: Totals | undefined, s: Sample): Moved {
  if (!prev) return { rx: 0, tx: 0 };
  if (s.rxTotal >= prev.rx && s.txTotal >= prev.tx) return { rx: s.rxTotal - prev.rx, tx: s.txTotal - prev.tx };
  // A counter went backwards. After a reboot the counters restarted from zero, so all of it is new.
  if (Math.abs(prev.boot - s.boot) > 10) return { rx: s.rxTotal, tx: s.txTotal };
  // Same boot (an interface went away): skip this interval.
  return { rx: 0, tx: 0 };
}

/** Adds a reading's probes to the running latency of each target. The average is kept unrounded until stored. */
function foldPing(prev: PingStat[] | undefined, ping: [string, number][] | undefined): PingStat[] | undefined {
  if (!ping?.length) return prev;
  const out: PingStat[] = (prev ?? []).map((e) => [...e]);
  for (const [name, ms] of ping) {
    let e = out.find((x) => x[0] === name);
    if (!e) {
      if (out.length >= MAX_PING) continue; // a server that keeps renaming its targets does not grow the row
      out.push((e = [name, 0, 0, 0]));
    }
    if (ms < 0) e[3]++;
    else {
      e[1] = (e[1] * e[2] + ms) / (e[2] + 1);
      e[2]++;
    }
  }
  return out;
}

/** Folds one reading into a server's running summary of the current minute. */
export function addSample(a: Acc | undefined, s: Sample, moved: Moved): Acc {
  const pg = foldPing(a?.pg, s.ping);
  const live = {
    m: s.memUsed,
    s: s.swapUsed,
    d: s.diskUsed,
    l: s.load[0],
    p: s.procs,
    tcp: s.tcp,
    udp: s.udp,
    rt: s.rxTotal,
    tt: s.txTotal,
    b: s.boot,
    ...(pg ? { pg } : {}),
    ioRun: foldRates(a?.ioRun, s.io),
    pkRun: foldRates(a?.pkRun, s.pk),
  };
  if (!a) {
    return { ...live, n: 1, c: s.cpu, cpuSum: s.cpu, cx: s.cpu, cn: s.cpu, memSum: s.memUsed, mn: s.memUsed, mx: s.memUsed, rxx: s.rxRate, txx: s.txRate, rx: moved.rx, tx: moved.tx };
  }
  return {
    ...live,
    n: a.n + 1,
    c: a.c,
    cpuSum: a.cpuSum + s.cpu,
    cx: Math.max(a.cx, s.cpu),
    cn: Math.min(a.cn ?? a.c, s.cpu),
    memSum: a.memSum + s.memUsed,
    mn: Math.min(a.mn ?? a.m, s.memUsed),
    mx: Math.max(a.mx ?? a.m, s.memUsed),
    rxx: Math.max(a.rxx ?? 0, s.rxRate),
    txx: Math.max(a.txx ?? 0, s.txRate),
    rx: a.rx + moved.rx,
    tx: a.tx + moved.tx,
  };
}

/** The summary as it is stored: CPU and memory are the averages of the period's readings. */
export function toPoint({ cpuSum, memSum, ioRun, pkRun, io: _io, pk: _pk, ...p }: Acc): Point {
  const point: Point = { ...p, c: round1(cpuSum / p.n), m: Math.round(memSum / p.n) };
  if (ioRun) point.io = storedRates(ioRun, 2);
  if (pkRun) point.pk = storedRates(pkRun, 0);
  if (p.pg) point.pg = p.pg.map(([name, ms, ok, lost]) => [name, round1(ms), ok, lost]);
  return point;
}

export function toAcc(p: Point): Acc {
  // The readings behind a stored average are taken to have all had the rates: it is so unless the agent changed within the minute.
  const running = (stored: number[] | undefined): Running | undefined =>
    stored ? { sum: averages(stored).map((avg) => avg * p.n), top: fastest(stored), n: p.n } : undefined;
  return { ...p, cpuSum: p.c * p.n, memSum: p.m * p.n, ioRun: running(p.io), pkRun: running(p.pk) };
}

type HourAcc = {
  last: Point;
  minutes: number;
  n: number;
  cpuSum: number;
  cx: number;
  cn: number;
  m: number;
  mn: number;
  mx: number;
  s: number;
  l: number;
  rx: number;
  tx: number;
  rxx: number;
  txx: number;
  /** Over the minutes that had them. */
  io?: Running;
  pk?: Running;
  /** Per target: name, sum of ms over answered probes, answered, unanswered. */
  pg: PingStat[];
};

/** Summarises minute rows into one summary per hour and server. */
export const mergeHours = (rows: Iterable<DataRow>): Map<number, Record<string, Point>> => mergeRows(rows, 3600);

/**
 * Summarises rows into one summary per period of `seconds` and server: minute
 * rows into hours for keeping, and hour rows into longer periods for the
 * charts that look back a season or a year. CPU is averaged over samples;
 * memory, swap and load over the rows; the CPU peak is the highest seen and
 * traffic adds up; the lows, highs and fastest moments are those of the whole
 * period; disk and packet rates are averaged over the rows that had them;
 * latency is averaged over answered probes; everything else takes the
 * period's last value. Rows must be in time order, and may come one at a
 * time: a year of hours is never held all at once. The key of each summary is
 * its period's number, the time it starts at divided by `seconds`.
 */
export function mergeRows(rows: Iterable<DataRow>, seconds: number): Map<number, Record<string, Point>> {
  const hours = new Map<number, Map<string, HourAcc>>();
  for (const row of rows) {
    const hour = Math.floor(row.t / seconds);
    let servers = hours.get(hour);
    if (!servers) hours.set(hour, (servers = new Map()));
    for (const [id, p] of Object.entries(JSON.parse(row.data) as Record<string, Point>)) {
      let h = servers.get(id);
      if (!h) {
        servers.set(id, (h = { last: p, minutes: 0, n: 0, cpuSum: 0, cx: 0, cn: Infinity, m: 0, mn: Infinity, mx: 0, s: 0, l: 0, rx: 0, tx: 0, rxx: 0, txx: 0, pg: [] }));
      }
      for (const [name, ms, ok, lost] of p.pg ?? []) {
        let e = h.pg.find((x) => x[0] === name);
        if (!e) {
          if (h.pg.length >= MAX_PING) continue;
          h.pg.push((e = [name, 0, 0, 0]));
        }
        e[1] += ms * ok;
        e[2] += ok;
        e[3] += lost;
      }
      if (p.io) h.io = foldRates(h.io, averages(p.io), fastest(p.io));
      if (p.pk) h.pk = foldRates(h.pk, averages(p.pk), fastest(p.pk));
      h.last = p;
      h.minutes++;
      h.n += p.n;
      h.cpuSum += p.c * p.n;
      h.cx = Math.max(h.cx, p.cx);
      // A row from before the range was kept stands for itself: its average is all that is known of it.
      // Such rows are minutes, or hours made of them, and of an hour's traffic only the average is left.
      const span = seconds > 3600 ? 3600 : 60;
      h.cn = Math.min(h.cn, p.cn ?? p.c);
      h.mn = Math.min(h.mn, p.mn ?? p.m);
      h.mx = Math.max(h.mx, p.mx ?? p.m);
      h.rxx = Math.max(h.rxx, p.rxx ?? p.rx / span);
      h.txx = Math.max(h.txx, p.txx ?? p.tx / span);
      h.m += p.m;
      h.s += p.s;
      h.l += p.l;
      h.rx += p.rx;
      h.tx += p.tx;
    }
  }
  const out = new Map<number, Record<string, Point>>();
  for (const [hour, servers] of hours) {
    const data: Record<string, Point> = {};
    for (const [id, h] of servers) {
      const { pg: _lastMinute, io: _io, pk: _pk, ...last } = h.last;
      data[id] = {
        ...last,
        n: h.n,
        c: round1(h.cpuSum / h.n),
        cx: h.cx,
        cn: h.cn,
        m: Math.round(h.m / h.minutes),
        mn: h.mn,
        mx: h.mx,
        rxx: Math.round(h.rxx),
        txx: Math.round(h.txx),
        s: Math.round(h.s / h.minutes),
        l: round2(h.l / h.minutes),
        rx: h.rx,
        tx: h.tx,
        ...(h.io ? { io: storedRates(h.io, 2) } : {}),
        ...(h.pk ? { pk: storedRates(h.pk, 0) } : {}),
        ...(h.pg.length ? { pg: h.pg.map(([name, sum, ok, lost]): PingStat => [name, ok ? round1(sum / ok) : 0, ok, lost]) } : {}),
      };
    }
    out.set(hour, data);
  }
  return out;
}
