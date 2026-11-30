/*
 * Newly published vulnerabilities (CVEs), for the panel's CVE page and its
 * alerts. Three public sources are read, each saying something the others do
 * not, and what they say about one CVE is folded into one record that keeps
 * track of who said it:
 *
 *   radar  Cloudflare Radar's feed of the 100 newest CVEs: a title, a summary
 *          and the CVSS score as soon as anyone has given one. CC BY-NC 4.0.
 *   nvd    The U.S. National Vulnerability Database: every CVE, asked for by
 *          when it last changed, so nothing is missed on a busy day and scores
 *          given later are picked up. Public domain.
 *   kev    CISA's catalogue of vulnerabilities known to be exploited: a few
 *          additions a week, and the ones that matter most. Public domain.
 *
 * This file is the part that needs no database and no network: reading each
 * source's format, folding accounts together, and wording the messages.
 */
import { str } from './util.ts';

export type Severity = 'critical' | 'high' | 'medium' | 'low' | '';
export type Source = 'radar' | 'nvd' | 'kev';
export const SOURCES: Source[] = ['radar', 'nvd', 'kev'];
/** How a record's sources are stored: one bit each. */
export const SOURCE_BIT: Record<Source, number> = { radar: 1, nvd: 2, kev: 4 };
export const SOURCE_NAME: Record<Source, string> = { radar: 'Cloudflare Radar', nvd: 'NVD', kev: 'CISA KEV' };

/** What a message can be about: a CVE now known to be exploited, or new CVEs of one severity. */
export type PushKind = 'exploited' | 'critical' | 'high' | 'medium' | 'low' | 'unscored';
export const PUSH_KINDS: PushKind[] = ['exploited', 'critical', 'high', 'medium', 'low', 'unscored'];

export interface CveSettings {
  /** Off until the admin turns it on: reading the sources means connecting to them. */
  on: boolean;
  sources: Source[];
  push: PushKind[];
}

export const CVE_DEFAULTS: CveSettings = { on: false, sources: [...SOURCES], push: [...PUSH_KINDS] };

/** Applies a change to the CVE settings. Throws with a message when a value is not valid. */
export function mergeCveSettings(current: CveSettings, patch: unknown): CveSettings {
  if (!patch || typeof patch !== 'object') throw new Error('cve must be an object');
  const p = patch as Record<string, unknown>;
  const next: CveSettings = { on: current.on, sources: [...current.sources], push: [...current.push] };
  if (p.on !== undefined) {
    if (typeof p.on !== 'boolean') throw new Error('cve.on must be true or false');
    next.on = p.on;
  }
  const picked = <T extends string>(value: unknown, all: T[], name: string): T[] => {
    if (!Array.isArray(value) || value.some((v) => !all.includes(v as T))) throw new Error(`${name} must be a list of: ${all.join(', ')}`);
    return all.filter((v) => value.includes(v));
  };
  if (p.sources !== undefined) next.sources = picked(p.sources, SOURCES, 'cve.sources');
  if (p.push !== undefined) next.push = picked(p.push, PUSH_KINDS, 'cve.push');
  if (next.on && next.sources.length === 0) throw new Error('pick at least one source');
  return next;
}

/** What CISA's catalogue says about an exploited vulnerability. */
export interface KevNote {
  vendor: string;
  product: string;
  /** What CISA tells agencies to do about it. */
  action: string;
  /** The date it tells them to have done it by. */
  due: string;
  /** Known to be used in ransomware campaigns. */
  ransomware: boolean;
}

/** One source's account of one CVE. Whatever the source does not say is left out. */
export interface Found {
  id: string;
  source: Source;
  /** Seconds. */
  published?: number;
  title?: string;
  summary?: string;
  /** Set only together with a score. */
  severity?: Severity;
  score?: number;
  /** The CVSS version of the score, such as "4.0". Scores of different versions do not compare. */
  cvss?: string;
  /** When CISA listed it as exploited, in seconds. */
  exploited?: number;
  kev?: KevNote;
  /** Withdrawn: not a vulnerability after all. */
  rejected?: boolean;
}

/** A CVE as the panel keeps it. */
export interface Cve {
  id: string;
  published: number;
  /** When the panel first heard of it. */
  seen: number;
  title: string;
  /** Who the title is from, so a better one can replace it: 3 the CVE record, 2 CISA's name, 1 cut from the description. */
  titleRank: number;
  summary: string;
  severity: Severity;
  score: number | null;
  cvss: string;
  exploited: number;
  kev: KevNote | null;
  /** Bits of SOURCE_BIT. */
  sources: number;
  /** Bit 1: counted as told in a digest (or held back for good). Bit 2: told as exploited. */
  told: number;
}

const CVE_ID = /^CVE-\d{4}-\d{4,}$/;
/** Text on one line. Line breaks become spaces before str() drops what is left of the control characters. */
const text = (v: unknown, max: number): string => (typeof v === 'string' ? str(v.replace(/\s+/g, ' '), max).trim() : '');
const seconds = (v: unknown): number | undefined => {
  if (typeof v !== 'string' || !v) return undefined;
  // The NVD writes UTC times without saying so.
  const ms = Date.parse(/[zZ]|[+-]\d\d:?\d\d$/.test(v) || !v.includes('T') ? v : v + 'Z');
  return Number.isFinite(ms) && ms > 0 ? Math.floor(ms / 1000) : undefined;
};

/** CVSS's own words. A score of 0, "none", is filed with the low ones. */
function severityOf(word: unknown): Severity | undefined {
  const w = typeof word === 'string' ? word.toLowerCase() : '';
  if (w === 'critical' || w === 'high' || w === 'medium' || w === 'low') return w;
  return w === 'none' ? 'low' : undefined;
}

/** CVSS 2 has no word for a score. These are the bands the NVD used for it. */
const bandOf = (score: number): Severity => (score >= 7 ? 'high' : score >= 4 ? 'medium' : 'low');

function scored(score: unknown, word: unknown, version: unknown): Pick<Found, 'severity' | 'score' | 'cvss'> {
  if (typeof score !== 'number' || !(score >= 0 && score <= 10)) return {};
  const severity = severityOf(word) ?? (String(version).startsWith('2') ? bandOf(score) : undefined);
  return severity === undefined ? {} : { severity, score, cvss: text(version, 8) };
}

/** Cloudflare Radar's JSON feed. Each item carries a "_cve" object made to be read by programs. */
export function parseRadar(feed: unknown): Found[] {
  const items = (feed as { items?: unknown })?.items;
  if (!Array.isArray(items)) throw new Error('not a JSON feed');
  const out: Found[] = [];
  for (const raw of items) {
    const item = raw as Record<string, unknown>;
    const cve = item?._cve as Record<string, unknown> | undefined;
    const id = typeof cve?.id === 'string' ? cve.id : '';
    if (!CVE_ID.test(id)) continue;
    // The feed's titles read "CVE-2026-1234: what it is". A CVE nobody has titled is just its id.
    const title = text(item.title, 300).replace(new RegExp(`^${id}:?\\s*`), '');
    const found: Found = { id, source: 'radar', ...scored(cve!.score, cve!.severity, cve!.cvss_version) };
    const published = seconds(item.date_published);
    if (published) found.published = published;
    if (title) found.title = title.slice(0, 200);
    const summary = text(item.summary ?? item.content_text, 1000);
    if (summary) found.summary = summary;
    const exploited = seconds(cve!.kev_added);
    if (exploited) found.exploited = exploited;
    out.push(found);
  }
  return out;
}

/** A description's first sentence, for a CVE that has no title. */
export function headline(summary: string): string {
  const first = /^(.{20,}?[.!?])(\s|$)/.exec(summary)?.[1] ?? summary;
  return first.length > 110 ? first.slice(0, 107).replace(/\s+\S*$/, '') + '…' : first;
}

const METRICS = ['cvssMetricV40', 'cvssMetricV31', 'cvssMetricV30', 'cvssMetricV2'];

interface Score {
  version: string;
  score: number;
  severity: Severity;
  vector: string;
  /** Who gave it, and whether the NVD counts it as the main one. */
  source: string;
  primary: boolean;
}

/**
 * The NVD keeps several scores per CVE: of different CVSS versions, and from
 * different hands. They come back with the one that stands for the CVE first:
 * a primary score before a secondary one, and among those the newest version.
 * That is the one Cloudflare Radar shows too.
 */
function scoresOf(metrics: unknown): Score[] {
  const all: Score[] = [];
  const m = (metrics ?? {}) as Record<string, unknown>;
  for (const key of METRICS) {
    for (const one of Array.isArray(m[key]) ? (m[key] as Record<string, unknown>[]) : []) {
      const data = one?.cvssData as Record<string, unknown> | undefined;
      // CVSS 2 keeps its word beside the data, not in it.
      const got = data ? scored(data.baseScore, data.baseSeverity ?? one.baseSeverity, data.version) : {};
      if (got.severity === undefined) continue;
      all.push({ version: got.cvss!, score: got.score!, severity: got.severity, vector: text(data!.vectorString, 300), source: text(one.source, 80), primary: one.type === 'Primary' });
    }
  }
  // A stable sort: within primary and within secondary the order above, newest version first, is kept.
  return all.sort((a, b) => Number(b.primary) - Number(a.primary));
}

/** A page of the NVD's CVE API, with how many results there are in all and where this page starts. */
export function parseNvd(page: unknown): { found: Found[]; total: number; start: number; count: number } {
  const p = page as Record<string, unknown>;
  if (!p || !Array.isArray(p.vulnerabilities)) throw new Error('not an NVD response');
  const found: Found[] = [];
  for (const raw of p.vulnerabilities) {
    const cve = (raw as { cve?: Record<string, unknown> })?.cve;
    const id = typeof cve?.id === 'string' ? cve.id : '';
    if (!cve || !CVE_ID.test(id)) continue;
    const one: Found = { id, source: 'nvd' };
    if (cve.vulnStatus === 'Rejected') one.rejected = true;
    const published = seconds(cve.published);
    if (published) one.published = published;
    const english = (Array.isArray(cve.descriptions) ? cve.descriptions : []).find((d) => (d as { lang?: string })?.lang === 'en') as { value?: unknown } | undefined;
    const summary = text(english?.value, 1000);
    if (summary) {
      one.summary = summary;
      one.title = headline(summary);
    }
    const best = scoresOf(cve.metrics)[0];
    if (best) Object.assign(one, { severity: best.severity, score: best.score, cvss: best.version });
    const exploited = seconds(cve.cisaExploitAdd);
    if (exploited) {
      one.exploited = exploited;
      const name = text(cve.cisaVulnerabilityName, 200);
      if (name) one.title = name;
    }
    found.push(one);
  }
  return { found, total: Number(p.totalResults) || 0, start: Number(p.startIndex) || 0, count: p.vulnerabilities.length };
}

/** CISA's Known Exploited Vulnerabilities catalogue, whole. */
export function parseKev(catalogue: unknown): Found[] {
  const list = (catalogue as { vulnerabilities?: unknown })?.vulnerabilities;
  if (!Array.isArray(list)) throw new Error('not the KEV catalogue');
  const out: Found[] = [];
  for (const raw of list) {
    const v = raw as Record<string, unknown>;
    const id = typeof v?.cveID === 'string' ? v.cveID : '';
    const exploited = seconds(v?.dateAdded);
    if (!CVE_ID.test(id) || !exploited) continue;
    const found: Found = {
      id,
      source: 'kev',
      exploited,
      kev: { vendor: text(v.vendorProject, 80), product: text(v.product, 120), action: text(v.requiredAction, 400), due: text(v.dueDate, 10), ransomware: v.knownRansomwareCampaignUse === 'Known' },
    };
    const title = text(v.vulnerabilityName, 200);
    if (title) found.title = title;
    const summary = text(v.shortDescription, 1000);
    if (summary) found.summary = summary;
    out.push(found);
  }
  return out;
}

/** Whose title is best: the CVE record's own (which Radar carries), then CISA's name, then one cut from the description. */
const titleRank = (f: Found): number => (f.source === 'radar' ? 3 : f.exploited && f.source === 'nvd' ? 2 : f.source === 'kev' ? 2 : 1);

/**
 * Folds one source's account into the record. Returns the record as it now
 * stands, whether anything changed, and whether this is the first word of the
 * CVE being exploited.
 */
export function fold(stored: Cve | null, found: Found, now: number): { cve: Cve; changed: boolean; exploitedNow: boolean } {
  const cve: Cve = stored
    ? { ...stored }
    : { id: found.id, published: found.published ?? found.exploited ?? now, seen: now, title: '', titleRank: 0, summary: '', severity: '', score: null, cvss: '', exploited: 0, kev: null, sources: 0, told: 0 };
  const before = JSON.stringify(cve);

  cve.sources |= SOURCE_BIT[found.source];
  if (found.published && (found.published < cve.published || !stored)) cve.published = found.published;
  if (found.title && titleRank(found) >= cve.titleRank) {
    cve.title = found.title;
    cve.titleRank = titleRank(found);
  }
  // CISA's description is a line or two; the full one replaces it, never the other way round.
  if (found.summary && (!cve.summary || found.source !== 'kev')) cve.summary = found.summary;
  if (found.severity !== undefined && found.score !== undefined) {
    cve.severity = found.severity;
    cve.score = found.score;
    cve.cvss = found.cvss ?? '';
  }
  let exploitedNow = false;
  if (found.exploited) {
    exploitedNow = cve.exploited === 0;
    if (exploitedNow || found.exploited < cve.exploited) cve.exploited = found.exploited;
  }
  if (found.kev) cve.kev = found.kev;

  return { cve, changed: !stored || JSON.stringify(cve) !== before, exploitedNow };
}

/** Where a message files a CVE: under "exploited" if it is, else under its severity. */
export const kindOf = (c: Pick<Cve, 'exploited' | 'severity'>): PushKind => (c.exploited ? 'exploited' : c.severity || 'unscored');

export const sourcesOf = (bits: number): Source[] => SOURCES.filter((s) => bits & SOURCE_BIT[s]);

/** A page about the CVE at one of the sources that named it. */
export function pageAt(source: Source, id: string): string {
  if (source === 'radar') return `https://radar.cloudflare.com/zero-wire/cves/${id}`;
  if (source === 'nvd') return `https://nvd.nist.gov/vuln/detail/${id}`;
  return `https://www.cisa.gov/known-exploited-vulnerabilities-catalog?search_api_fulltext=${id}`;
}

/**
 * How long a CVE nobody has scored yet is held back from the digest. Most are
 * scored within hours, and can then be filed under their severity instead of
 * under "not scored".
 */
export const HOLD_UNSCORED = 24 * 3600;

/** Whether a CVE is ready for the next digest. */
export const ripe = (c: Pick<Cve, 'told' | 'severity' | 'exploited' | 'seen'>, now: number): boolean =>
  (c.told & 1) === 0 && (c.severity !== '' || c.exploited > 0 || now - c.seen >= HOLD_UNSCORED);

export interface CveWording {
  /** The digest's first line: how many new CVEs. */
  digest: (count: number) => string;
  kinds: Record<PushKind, string>;
  /** The line for one newly exploited CVE: the date CISA listed it. */
  exploited: (date: string) => string;
  ransomware: string;
  action: string;
  due: string;
  source: string;
  /** What is said in place of the CVEs that did not fit. */
  more: (count: number) => string;
  /** How a list of sources is joined. */
  list: (names: string[]) => string;
}

const scoreText = (c: Cve): string => (c.score === null ? '' : `${c.score.toFixed(1)}${c.cvss ? ` (CVSS ${c.cvss})` : ''}`);
const from = (w: CveWording, c: Cve): string => `${w.source} ${w.list(sourcesOf(c.sources).map((s) => SOURCE_NAME[s]))}`;
const link = (c: Cve): string => pageAt(sourcesOf(c.sources)[0] ?? 'nvd', c.id);

/** Telegram takes 4096 characters a message. */
const MESSAGE = 3800;

/**
 * The digest: new CVEs under their headings, worst first, each with its
 * sources and a link. Long ones are cut into several messages, and past a few
 * of those the rest are counted instead of listed.
 */
export function digestMessages(w: CveWording, cves: Cve[], maxMessages = 3): string[] {
  const head = w.digest(cves.length);
  const messages: string[] = [];
  let current = head;
  let listed = 0;
  const groups = PUSH_KINDS.map((kind) => [kind, cves.filter((c) => kindOf(c) === kind)] as const).filter(([, list]) => list.length);
  outer: for (const [kind, list] of groups) {
    let heading = `\n\n${w.kinds[kind]} · ${list.length}`;
    for (const c of list) {
      const entry = `\n${[c.id, scoreText(c), c.title].filter(Boolean).join('  ')}\n${from(w, c)}  ${link(c)}`;
      if (current.length + heading.length + entry.length > MESSAGE) {
        messages.push(current);
        if (messages.length === maxMessages) {
          current = '';
          break outer;
        }
        current = head;
        heading = `\n\n${w.kinds[kind]}`;
      }
      current += heading + entry;
      heading = '';
      listed++;
    }
  }
  if (current) messages.push(current);
  if (listed < cves.length) messages[messages.length - 1] += `\n\n${w.more(cves.length - listed)}`;
  return messages;
}

/** The message for one CVE that has just been listed as exploited. */
export function exploitedMessage(w: CveWording, c: Cve): string {
  const date = new Date(c.exploited * 1000).toISOString().slice(0, 10);
  const lines = [w.exploited(date), [c.id, scoreText(c), c.title].filter(Boolean).join('  ')];
  if (c.kev?.ransomware) lines.push(w.ransomware);
  if (c.kev?.action) lines.push(`${w.action} ${c.kev.action}`);
  if (c.kev?.due) lines.push(`${w.due} ${c.kev.due}`);
  lines.push(`${from(w, c)}  ${pageAt(c.sources & SOURCE_BIT.kev ? 'kev' : (sourcesOf(c.sources)[0] ?? 'nvd'), c.id)}`);
  return lines.join('\n');
}

/** A CVE as a webhook carries it, for programs. */
export const forWebhook = (c: Cve): Record<string, unknown> => ({
  id: c.id,
  title: c.title,
  severity: c.severity || null,
  score: c.score,
  cvss: c.cvss || null,
  published: c.published,
  exploited: c.exploited || null,
  sources: sourcesOf(c.sources),
  url: link(c),
});

/** Everything the NVD has on one CVE, for the CVE's own page. The list keeps only a title, a summary and a score. */
export interface CveDetail {
  /** Where the NVD is with it: "Received", "Awaiting Analysis", "Analyzed" and so on. */
  status: string;
  /** Who assigned the CVE, as the NVD names them. */
  assigner: string;
  published: number;
  modified: number;
  description: string;
  /** Every score it has been given, the newest kind first. */
  scores: Score[];
  /** Kinds of weakness, as CWE ids. */
  weaknesses: string[];
  affected: { vendor: string; product: string; versions: string[]; more: number }[];
  references: { url: string; tags: string[] }[];
}

const VERSIONS_SHOWN = 12;

/** One affected version, or a range of them, the way the CVE record gives it. */
function versionText(v: Record<string, unknown>): string {
  const from = text(v.version, 40);
  const below = text(v.lessThan, 40);
  const upTo = text(v.lessThanOrEqual, 40);
  const start = from && from !== '0' && from !== '*' ? from : '';
  if (below) return start ? `${start} – < ${below}` : `< ${below}`;
  if (upTo) return start ? `${start} – ≤ ${upTo}` : `≤ ${upTo}`;
  return from;
}

/** The same from one line of the NVD's own product list, which names a product as a CPE and its versions as bounds. */
function cpeVersions(m: Record<string, unknown>, own: string): string {
  const lo = m.versionStartIncluding ? `≥ ${text(m.versionStartIncluding, 40)}` : m.versionStartExcluding ? `> ${text(m.versionStartExcluding, 40)}` : '';
  const hi = m.versionEndExcluding ? `< ${text(m.versionEndExcluding, 40)}` : m.versionEndIncluding ? `≤ ${text(m.versionEndIncluding, 40)}` : '';
  if (lo || hi) return [lo, hi].filter(Boolean).join(', ');
  return own === '*' || own === '-' ? '' : own;
}

/** The NVD's answer about one CVE, asked for by name. Null when it does not know the CVE. */
export function parseNvdDetail(page: unknown, id: string): CveDetail | null {
  const list = (page as { vulnerabilities?: unknown })?.vulnerabilities;
  if (!Array.isArray(list)) throw new Error('not an NVD response');
  const cve = list.map((v) => (v as { cve?: Record<string, unknown> })?.cve).find((c) => c?.id === id);
  if (!cve) return null;

  const scores = scoresOf(cve.metrics).slice(0, 8);

  const weaknesses = new Set<string>();
  for (const w of Array.isArray(cve.weaknesses) ? (cve.weaknesses as Record<string, unknown>[]) : []) {
    for (const d of Array.isArray(w?.description) ? (w.description as { value?: unknown }[]) : []) {
      if (typeof d?.value === 'string' && /^CWE-\d{1,6}$/.test(d.value) && weaknesses.size < 10) weaknesses.add(d.value);
    }
  }

  // Who is affected: the list the CVE's publisher gave, or failing that the NVD's own, which comes after its analysis.
  const products = new Map<string, { vendor: string; product: string; versions: Set<string> }>();
  const product = (vendor: string, name: string): Set<string> | null => {
    const key = `${vendor}\n${name}`;
    if (!products.has(key)) {
      if (products.size === 20 || !name) return null;
      products.set(key, { vendor, product: name, versions: new Set() });
    }
    return products.get(key)!.versions;
  };
  for (const a of Array.isArray(cve.affected) ? (cve.affected as Record<string, unknown>[]) : []) {
    for (const d of Array.isArray(a?.affectedData) ? (a.affectedData as Record<string, unknown>[]) : []) {
      const versions = product(text(d?.vendor, 80), text(d?.product, 120));
      if (!versions) continue;
      for (const v of Array.isArray(d.versions) ? (d.versions as Record<string, unknown>[]) : []) {
        const said = v?.status === 'affected' ? versionText(v) : '';
        if (said) versions.add(said);
      }
    }
  }
  if (products.size === 0) {
    for (const c of Array.isArray(cve.configurations) ? (cve.configurations as Record<string, unknown>[]) : []) {
      for (const node of Array.isArray(c?.nodes) ? (c.nodes as Record<string, unknown>[]) : []) {
        for (const m of Array.isArray(node?.cpeMatch) ? (node.cpeMatch as Record<string, unknown>[]) : []) {
          const [, , , vendor = '', name = '', own = ''] = typeof m?.criteria === 'string' ? m.criteria.split(':') : [];
          if (m?.vulnerable !== true) continue;
          const versions = product(text(vendor.replaceAll('_', ' '), 80), text(name.replaceAll('_', ' '), 120));
          const said = versions ? cpeVersions(m, text(own, 40)) : '';
          if (said) versions!.add(said);
        }
      }
    }
  }

  const references = new Map<string, string[]>();
  for (const r of Array.isArray(cve.references) ? (cve.references as Record<string, unknown>[]) : []) {
    const url = typeof r?.url === 'string' && /^https?:\/\/\S+$/.test(r.url) ? r.url.slice(0, 500) : '';
    if (!url || references.has(url) || references.size === 30) continue;
    references.set(url, Array.isArray(r.tags) ? r.tags.filter((t): t is string => typeof t === 'string').map((t) => text(t, 40)).slice(0, 6) : []);
  }

  const english = (Array.isArray(cve.descriptions) ? cve.descriptions : []).find((d) => (d as { lang?: string })?.lang === 'en') as { value?: unknown } | undefined;
  return {
    status: text(cve.vulnStatus, 40),
    assigner: text(cve.sourceIdentifier, 80),
    published: seconds(cve.published) ?? 0,
    modified: seconds(cve.lastModified) ?? 0,
    description: text(english?.value, 4000),
    scores,
    weaknesses: [...weaknesses],
    affected: [...products.values()].map((p) => ({ vendor: p.vendor, product: p.product, versions: [...p.versions].slice(0, VERSIONS_SHOWN), more: Math.max(0, p.versions.size - VERSIONS_SHOWN) })),
    references: [...references].map(([url, tags]) => ({ url, tags })),
  };
}

/** Where the three sources are read from. */
export const FEEDS: Record<Source, string> = {
  radar: 'https://radar.cloudflare.com/zero-wire/cves/feed',
  nvd: 'https://services.nvd.nist.gov/rest/json/cves/2.0',
  kev: 'https://www.cisa.gov/sites/default/files/feeds/known_exploited_vulnerabilities.json',
};

/** The addresses in force: the public ones, unless the panel was given others (a mirror, or a test). */
export function feedsFrom(configured: unknown): Record<Source, string> {
  const out = { ...FEEDS };
  if (typeof configured !== 'string' || !configured) return out;
  try {
    const given = JSON.parse(configured) as Record<string, unknown>;
    for (const s of SOURCES) if (typeof given[s] === 'string' && /^https?:\/\//.test(given[s] as string)) out[s] = given[s] as string;
  } catch {
    // not JSON: the public addresses stand
  }
  return out;
}

/** A time the way the NVD's API wants it. */
export const nvdTime = (sec: number): string => new Date(sec * 1000).toISOString();
