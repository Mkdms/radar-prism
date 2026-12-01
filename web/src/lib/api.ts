import { dict } from './i18n.ts';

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

/** Roughly where a server is, to city level. */
export interface Geo {
  lat: number;
  lon: number;
  /** ISO two-letter country code, or '' when unknown. */
  country: string;
  city: string;
  /** Set by hand rather than looked up from the agent's connection. */
  manual: boolean;
}

/** A server's traffic allowance and renewal. See worker/src/billing.ts. */
export interface Plan {
  /** Day of the month the count restarts, or 0 for no cycle. */
  cycleDay: number;
  /** Bytes allowed per cycle, or 0 for no allowance. */
  quota: number;
  mode: 'sum' | 'max' | 'down' | 'up';
  /** YYYY-MM-DD, or ''. */
  expires: string;
  /** How many months a renewal pays for, or 0 when that is not set. */
  renew?: number;
  note: string;
}

export interface Server {
  id: string;
  name: string;
  /** Category, such as "生产环境". Empty when the server has none. */
  group: string;
  createdAt: number;
  lastSeen: number | null;
  online: boolean;
  host: Host | null;
  geo: Geo | null;
  plan: Plan | null;
  /** Traffic moved since the current cycle began, when the plan has a cycle. */
  usage: { rx: number; tx: number; since: number } | null;
  /** The address the agent last connected from, or ''. A visitor is given at most its first half. */
  addr: string;
}

/** How much of the allowance some traffic uses up, under the plan's counting rule. */
export function counted(mode: Plan['mode'], rx: number, tx: number): number {
  return mode === 'down' ? rx : mode === 'up' ? tx : mode === 'max' ? Math.max(rx, tx) : rx + tx;
}

/** One live reading. Sizes in bytes, rates in bytes per second, t in ms. */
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
  /** What the disks did in a second: bytes read, bytes written, reads, writes. Left out when the agent reports none. */
  io?: [number, number, number, number];
  /** Packets a second, in and out. Left out for an agent from before they were counted. */
  pk?: [number, number];
  /** Latency to the targets set on the agent, as [name, ms]; -1 means no answer. */
  ping?: [string, number][];
}

/** One server's stored summary of a minute or an hour. See worker/src/metrics.ts. */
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
  /** The range inside the period: lowest CPU, least and most memory, fastest moment each way. Older points have none. */
  cn?: number;
  mn?: number;
  mx?: number;
  rxx?: number;
  txx?: number;
  /** Disk rates (bytes read, bytes written, reads, writes) and packet rates (in, out) a second, each as its average then its fastest moment. */
  io?: number[];
  pk?: number[];
  /** Latency per target: name, average ms of the answered probes, answered, unanswered. */
  pg?: [string, number, number, number][];
}

export interface History {
  step: number;
  points: { t: number; d: Record<string, Point> }[];
}

export type Range = '1h' | '6h' | '24h' | '7d' | '30d' | '90d' | '1y';

export class ApiError extends Error {
  readonly status: number;
  readonly retryAfter: number;

  constructor(status: number, message: string, retryAfter = 0) {
    super(message);
    this.status = status;
    this.retryAfter = retryAfter;
  }
}

let onSignedOut: (() => void) | null = null;

/** Registers what to do when the server says the session is gone. */
export function setSignedOutHandler(fn: (() => void) | null): void {
  onSignedOut = fn;
}

export async function api<T>(method: string, path: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, {
      method,
      credentials: 'same-origin',
      headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new ApiError(0, dict().networkError);
  }
  let data: unknown = null;
  try {
    data = await res.json();
  } catch {
    // an empty or non-JSON body is handled by the status check below
  }
  if (!res.ok) {
    const raw = (data as { error?: string } | null)?.error;
    // The API answers in English; show its message in the interface language when we know it.
    const message = (raw && dict().errors[raw]) ?? raw ?? dict().requestFailed(res.status);
    if (res.status === 401 && path !== '/api/login') onSignedOut?.();
    throw new ApiError(res.status, message, Number(res.headers.get('Retry-After') ?? 0));
  }
  return data as T;
}
