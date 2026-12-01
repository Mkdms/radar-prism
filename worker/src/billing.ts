import { str } from './util.ts';

/** How a server's traffic allowance and renewal are set up. All of it is optional. */
export interface Plan {
  /** Day of the month the traffic count restarts, 1 to 31. 0 means no cycle. */
  cycleDay: number;
  /** Bytes allowed per cycle. 0 means no allowance. */
  quota: number;
  /** What counts against the allowance: both directions added, the larger one, or one direction only. */
  mode: 'sum' | 'max' | 'down' | 'up';
  /** Renewal date as YYYY-MM-DD, or '' when there is none. */
  expires: string;
  /**
   * How many months the last renewal paid for, which is what the next one is
   * taken to pay for until it is said otherwise. 0 when none is known. A plan
   * from before this was kept has none.
   */
  renew?: number;
  note: string;
}

/** The terms a server can be rented on, in months. */
/** The longest term a renewal can pay for, in months. Servers are rented by the month, the quarter, the year or several, and now and then for an odd number of months. */
export const RENEW_MAX = 120;

/** Whether this is a number of months a renewal can pay for. */
export const isTerm = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= RENEW_MAX;

/**
 * The date a plan is due next once it has been renewed: the same day of the
 * month, that many months on, or the last day of a month that is too short.
 */
export function renewedDate(expires: string, months: number): string {
  const [y = 0, m = 1, d = 1] = expires.split('-').map(Number);
  const first = new Date(Date.UTC(y, m - 1 + months, 1));
  const days = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  const two = (n: number): string => String(n).padStart(2, '0');
  return `${first.getUTCFullYear()}-${two(first.getUTCMonth() + 1)}-${two(Math.min(d, days))}`;
}

/**
 * The day of the month a plan's traffic count restarts, or 0 for a plan that counts nothing.
 * An allowance with no reset day counts from the 1st: an allowance is always for some period.
 */
export const cycleDayOf = (plan: Plan): number => plan.cycleDay || (plan.quota > 0 ? 1 : 0);

export const NO_PLAN: Plan = { cycleDay: 0, quota: 0, mode: 'sum', expires: '', renew: 0, note: '' };

const MODES = new Set(['sum', 'max', 'down', 'up']);

/** Checks a plan sent by the panel. Returns null when a field makes no sense. */
export function parsePlan(v: unknown): Plan | null {
  if (!v || typeof v !== 'object') return null;
  const m = v as Record<string, unknown>;
  const cycleDay = m.cycleDay === undefined ? 0 : m.cycleDay;
  const quota = m.quota === undefined ? 0 : m.quota;
  const mode = m.mode === undefined ? 'sum' : m.mode;
  const expires = m.expires === undefined ? '' : m.expires;
  const renew = m.renew === undefined ? 0 : m.renew;
  if (typeof cycleDay !== 'number' || !Number.isInteger(cycleDay) || cycleDay < 0 || cycleDay > 31) return null;
  if (typeof quota !== 'number' || !Number.isFinite(quota) || quota < 0 || quota > 2 ** 53) return null;
  if (typeof mode !== 'string' || !MODES.has(mode)) return null;
  if (typeof expires !== 'string' || (expires !== '' && !isDate(expires))) return null;
  if (renew !== 0 && !isTerm(renew)) return null;
  return { cycleDay, quota: Math.round(quota), mode: mode as Plan['mode'], expires, renew, note: str(m.note, 120).trim() };
}

function isDate(s: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!m) return false;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return d.getUTCMonth() === Number(m[2]) - 1 && d.getUTCDate() === Number(m[3]);
}

/** A time zone the runtime knows, or UTC. */
export function safeZone(tz: unknown): string {
  if (typeof tz !== 'string' || tz.length > 64) return 'UTC';
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return tz;
  } catch {
    return 'UTC';
  }
}

/** The calendar date at `ms` in a time zone. */
function localDate(ms: number, tz: string): { y: number; m: number; d: number } {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(ms);
  const get = (type: string): number => Number(parts.find((p) => p.type === type)?.value);
  return { y: get('year'), m: get('month'), d: get('day') };
}

/** The moment a calendar day starts in a time zone, in ms. */
function localMidnight(y: number, m: number, d: number, tz: string): number {
  const guess = Date.UTC(y, m - 1, d);
  // What the zone's clock reads at `guess` tells how far the zone is from UTC around that day.
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: tz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(guess);
  const get = (type: string): number => Number(parts.find((p) => p.type === type)?.value);
  const shown = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'));
  return guess - (shown - guess);
}

const daysIn = (y: number, m: number): number => new Date(Date.UTC(y, m, 0)).getUTCDate();

/**
 * When the current traffic cycle began, in seconds. A reset day past the end
 * of a short month falls on that month's last day.
 */
export function cycleStart(nowSec: number, cycleDay: number, tz: string): number {
  const { y, m, d } = localDate(nowSec * 1000, tz);
  let year = y;
  let month = m;
  if (d < Math.min(cycleDay, daysIn(y, m))) {
    month = m === 1 ? 12 : m - 1;
    year = m === 1 ? y - 1 : y;
  }
  return Math.floor(localMidnight(year, month, Math.min(cycleDay, daysIn(year, month)), tz) / 1000);
}

/** How much of the allowance some traffic uses up, under the plan's counting rule. */
export function counted(mode: Plan['mode'], rx: number, tx: number): number {
  return mode === 'down' ? rx : mode === 'up' ? tx : mode === 'max' ? Math.max(rx, tx) : rx + tx;
}

/** Whole days from today, in the zone, until a YYYY-MM-DD date. Negative once it has passed. */
export function daysUntil(date: string, nowSec: number, tz: string): number {
  const { y, m, d } = localDate(nowSec * 1000, tz);
  const [ey = 0, em = 1, ed = 1] = date.split('-').map(Number);
  return Math.round((Date.UTC(ey, em - 1, ed) - Date.UTC(y, m - 1, d)) / 86_400_000);
}
