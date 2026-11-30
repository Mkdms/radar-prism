import { safeZone } from './billing.ts';
import { CVE_DEFAULTS, type CveSettings, mergeCveSettings } from './cve.ts';
import { type Lang, LANGS, webhookUrl } from './notify.ts';
import { PUBLIC_OFF, type PublicPage, mergePublic, publicFrom } from './public.ts';
import { str } from './util.ts';

/** When to raise an alert. A value of 0 turns that alert off. */
export interface Rules {
  /** Seconds a server may be silent before it is reported offline. */
  offlineAfter: number;
  /** Also say when a server or a gauge is back to normal. */
  recovered: boolean;
  /** Percent thresholds for CPU, memory and disk. */
  cpu: number;
  mem: number;
  disk: number;
  /** Minutes a gauge must stay above its threshold before it is reported. */
  sustain: number;
  /** Percent of the traffic allowance to warn at. Running out, at 100, is always reported with it. */
  traffic: number;
  /** Days before a renewal date to start warning. */
  expiry: number;
  /** Percent of Cloudflare's daily request allowance to warn at. See quota.ts. */
  quota: number;
}

export interface Settings {
  /** The read-only pages anyone may see without signing in: where they are and how much they show. See public.ts. */
  publicPage: PublicPage;
  /** IANA time zone, used for traffic cycles and renewal dates. */
  tz: string;
  /** Language of alert messages. */
  lang: Lang;
  /** The bot token is stored encrypted. */
  telegram: { chat: string; token: string } | null;
  webhook: string | null;
  /** Seconds between an agent's reports, unless the server sets its own. Told to agents as they connect. */
  interval: number;
  rules: Rules;
  /** The CVE page: whether it is on, what it reads and what it sends messages about. */
  cve: CveSettings;
}

export const DEFAULTS: Settings = {
  publicPage: PUBLIC_OFF,
  tz: 'UTC',
  lang: 'zh',
  telegram: null,
  webhook: null,
  interval: 2,
  rules: { offlineAfter: 120, recovered: true, cpu: 0, mem: 0, disk: 90, sustain: 5, traffic: 80, expiry: 7, quota: 80 },
  cve: CVE_DEFAULTS,
};

/** Stored settings with any field missing from an older version filled in. */
export function withDefaults(stored: Partial<Settings> | null): Settings {
  return {
    ...DEFAULTS,
    ...stored,
    publicPage: publicFrom(stored?.publicPage),
    rules: { ...DEFAULTS.rules, ...stored?.rules },
    cve: { ...DEFAULTS.cve, ...stored?.cve },
  };
}

/** What the panel is shown: everything except the bot token itself. */
export function visible(s: Settings): unknown {
  return { ...s, telegram: s.telegram ? { chat: s.telegram.chat, hasToken: true } : null };
}

/** A whole number that is 0 (off) or inside a range. */
function level(v: unknown, lo: number, hi: number, name: string): number {
  if (typeof v !== 'number' || !Number.isInteger(v) || (v !== 0 && (v < lo || v > hi))) {
    throw new Error(`${name} must be 0 or between ${lo} and ${hi}`);
  }
  return v;
}

/**
 * Applies a change from the panel. Fields left out stay as they are. Returns
 * the new settings and, when a new bot token was given, the token in clear so
 * the caller can encrypt it. Throws with a message when a value is not valid.
 */
export function mergeSettings(current: Settings, patch: Record<string, unknown>): { next: Settings; token?: string } {
  const next: Settings = { ...current, rules: { ...current.rules } };
  let token: string | undefined;

  if (patch.publicPage !== undefined) {
    // A backup from before the page had choices carries a plain yes or no.
    next.publicPage = typeof patch.publicPage === 'boolean' ? publicFrom(patch.publicPage) : mergePublic(current.publicPage, patch.publicPage);
  }
  if (patch.tz !== undefined) {
    if (typeof patch.tz !== 'string' || safeZone(patch.tz) !== patch.tz) throw new Error('unknown time zone');
    next.tz = patch.tz;
  }
  if (patch.lang !== undefined) {
    if (!LANGS.includes(patch.lang as Lang)) throw new Error('unknown language');
    next.lang = patch.lang as Lang;
  }
  if (patch.interval !== undefined) {
    if (typeof patch.interval !== 'number' || !Number.isInteger(patch.interval) || patch.interval < 1 || patch.interval > 60) {
      throw new Error('interval must be a whole number of seconds from 1 to 60');
    }
    next.interval = patch.interval;
  }
  if (patch.webhook !== undefined) {
    if (patch.webhook === null || patch.webhook === '') next.webhook = null;
    else {
      const url = webhookUrl(patch.webhook);
      if (!url) throw new Error('webhook must be an https address');
      next.webhook = url;
    }
  }
  if (patch.telegram !== undefined) {
    if (patch.telegram === null) next.telegram = null;
    else {
      const t = patch.telegram as Record<string, unknown>;
      const chat = str(t?.chat, 64).trim();
      if (!/^-?\d{1,20}$|^@[A-Za-z0-9_]{4,32}$/.test(chat)) throw new Error('telegram chat must be a chat id or @channel');
      if (t.token !== undefined && t.token !== '') {
        if (typeof t.token !== 'string' || !/^\d{5,12}:[A-Za-z0-9_-]{30,50}$/.test(t.token)) throw new Error('telegram token does not look right');
        token = t.token;
      } else if (!current.telegram) {
        throw new Error('telegram token is required');
      }
      next.telegram = { chat, token: current.telegram?.token ?? '' };
    }
  }
  if (patch.rules !== undefined) {
    if (!patch.rules || typeof patch.rules !== 'object') throw new Error('rules must be an object');
    const r = patch.rules as Record<string, unknown>;
    if (r.offlineAfter !== undefined) next.rules.offlineAfter = level(r.offlineAfter, 10, 86_400, 'offlineAfter');
    if (r.recovered !== undefined) {
      if (typeof r.recovered !== 'boolean') throw new Error('recovered must be true or false');
      next.rules.recovered = r.recovered;
    }
    if (r.cpu !== undefined) next.rules.cpu = level(r.cpu, 50, 100, 'cpu');
    if (r.mem !== undefined) next.rules.mem = level(r.mem, 50, 100, 'mem');
    if (r.disk !== undefined) next.rules.disk = level(r.disk, 50, 100, 'disk');
    if (r.sustain !== undefined) {
      const minutes = level(r.sustain, 1, 60, 'sustain');
      if (minutes === 0) throw new Error('sustain must be between 1 and 60');
      next.rules.sustain = minutes;
    }
    if (r.traffic !== undefined) next.rules.traffic = level(r.traffic, 10, 99, 'traffic');
    if (r.expiry !== undefined) next.rules.expiry = level(r.expiry, 1, 60, 'expiry');
    if (r.quota !== undefined) next.rules.quota = level(r.quota, 50, 99, 'quota');
  }
  if (patch.cve !== undefined) next.cve = mergeCveSettings(current.cve, patch.cve);
  return token === undefined ? { next } : { next, token };
}
