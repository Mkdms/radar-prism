/*
 * What the panel costs on Cloudflare's free plan, counted by the panel itself.
 *
 * The free plan allows a fixed number of Durable Object requests per UTC day.
 * Past it, requests fail until midnight UTC. Every request and alarm counts as
 * one, and incoming WebSocket messages count as one for every 20, which makes
 * the agents' reports nearly all of it.
 *
 * This is an estimate: Cloudflare's own count is the one that decides, and it
 * covers every Worker in the account, not just this panel. It is here so that
 * a warning can go out before the allowance runs out, not after.
 */

/** Durable Object requests the free plan allows per UTC day. */
export const FREE_REQUESTS = 100_000;
/** Incoming WebSocket messages that count as one request. */
export const MESSAGES_PER_REQUEST = 20;
/** Minutes the pace is averaged over, and how many of them must be known before it is believed. */
export const PACE_MINUTES = 10;
export const PACE_NEEDED = 3;
/** Checks in a row before a warning is raised or withdrawn, one check a minute. */
export const STEADY = 5;
/** How far under the warning level the use must fall before the warning is withdrawn, in percent points. */
export const SLACK = 5;

export interface Meter {
  /** Days since 1970 in UTC. The allowance starts over when this changes. */
  day: number;
  /** Requests and alarms. */
  calls: number;
  /** Incoming WebSocket messages. */
  messages: number;
  /** When this day's counting began, in seconds. Later than midnight only on the day counting was first switched on. */
  since: number;
}

export const dayOf = (sec: number): number => Math.floor(sec / 86400);

/** Requests used so far, the way Cloudflare counts them. */
export const used = (m: Meter): number => m.calls + m.messages / MESSAGES_PER_REQUEST;

/** The meter as it stands at `now`, started over if the day has changed. */
export function meterAt(m: Meter | null, now: number): Meter {
  const day = dayOf(now);
  if (m && m.day === day) return m;
  return { day, calls: 0, messages: 0, since: m ? day * 86400 : now };
}

/** Requests per day at the recent pace, or null while too few minutes are known. */
export function perDay(pace: number[]): number | null {
  if (pace.length < PACE_NEEDED) return null;
  return (pace.reduce((a, b) => a + b, 0) / pace.length) * 1440;
}

/**
 * How much of the allowance is spoken for, in percent: today's use so far or a
 * whole day at the recent pace, whichever is more. The first says the limit is
 * close today; the second says so the minute too many servers are added.
 */
export function share(usedToday: number, daily: number | null, limit: number): number {
  return (Math.max(usedToday, daily ?? 0) / limit) * 100;
}

/** Checks in a row spent over the warning level, and under it by the slack. */
export interface Watch {
  over: number;
  under: number;
}

/**
 * One minute's verdict. A warning is raised after the share has stayed at or
 * over the level for a few checks, and withdrawn after it has stayed clearly
 * under it for as many, so a share hovering at the level sends one message.
 */
export function judge(percent: number, level: number, standing: boolean, w: Watch): 'raise' | 'settle' | null {
  if (percent >= level) {
    w.under = 0;
    w.over++;
    return !standing && w.over >= STEADY ? 'raise' : null;
  }
  w.over = 0;
  if (!standing || percent >= level - SLACK) {
    w.under = 0;
    return null;
  }
  w.under++;
  return w.under >= STEADY ? 'settle' : null;
}

/** The allowance in force: the free plan's, unless the Worker was given another number. */
export function allowance(configured: unknown): number {
  const n = Number(configured);
  return Number.isInteger(n) && n > 0 ? n : FREE_REQUESTS;
}
