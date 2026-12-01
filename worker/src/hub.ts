import { DurableObject } from 'cloudflare:workers';
import {
  checkTotp,
  hashPassword,
  newRecoveryCode,
  newTotpSecret,
  normalizeRecovery,
  seal,
  totpUri,
  unseal,
  verifyPassword,
} from './auth.ts';
import { type Plan, RENEW_MAX, counted, cycleDayOf, cycleStart, daysUntil, isTerm, parsePlan, renewedDate } from './billing.ts';
import { serverTitle } from './regions.ts';
import {
  type Acc,
  type DataRow,
  type Geo,
  type Host,
  type Point,
  type Sample,
  type Totals,
  addSample,
  mergeHours,
  mergeRows,
  parseGeo,
  parseHost,
  parseSample,
  toAcc,
  toPoint,
  trafficDelta,
} from './metrics.ts';
import { type Delivery, type Gauge, WORDING, bytesText, sendTelegram, sendWebhook } from './notify.ts';
import { type Cve, digestMessages, exploitedMessage, feedsFrom, forWebhook, kindOf } from './cve.ts';
import { CveStore } from './cve-store.ts';
import { type Meter, PACE_MINUTES, type Watch, allowance, judge, meterAt, perDay, share, used } from './quota.ts';
import { pointForVisitors, sampleForVisitors, serverForVisitors } from './public.ts';
import { type Settings, mergeSettings, visible, withDefaults } from './settings.ts';
import {
  HttpError,
  JSON_HEADERS,
  b64url,
  clientKey,
  cookie,
  hex,
  json,
  nowSec,
  randomBytes,
  readJson,
  safeEqual,
  secretsMatch,
  sha256hex,
  str,
} from './util.ts';

export const SESSION_COOKIE = '__Host-prism';
/**
 * Carries the agent's approximate location from the Worker entry to the Hub.
 * The entry always sets or removes it, so a client cannot supply its own.
 */
export const GEO_HEADER = 'X-Prism-Geo';
const SESSION_TTL = 14 * 86400;
const PENDING_SETUP_TTL = 15 * 60;
const MAX_SERVERS = 100;
const MAX_SESSIONS = 20;
const MAX_BROWSERS = 16;
const MAX_PUBLIC = 64;
const MINUTES_KEPT = 3 * 86400;
const HOURS_KEPT = 400 * 86400;
const RECOVERY_CODES = 10;
/** Live readings kept in memory per server, so a dashboard opens with full charts. */
const RECENT_SECONDS = 300;
const RECENT_MAX = 320;

/**
 * Schema changes, applied in order and never edited once deployed: a new change
 * is a new entry. The number of entries applied is kept in meta.schema.
 */
const MIGRATIONS = [
  `
CREATE TABLE IF NOT EXISTS admin (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  pw_hash TEXT NOT NULL, totp_enc TEXT NOT NULL, totp_step INTEGER NOT NULL, created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS recovery (hash TEXT PRIMARY KEY, used_at INTEGER) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS sessions (
  id_hash TEXT PRIMARY KEY, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS throttle (
  key TEXT PRIMARY KEY, fails INTEGER NOT NULL, until INTEGER NOT NULL, updated INTEGER NOT NULL) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS servers (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, token_hash TEXT NOT NULL, created_at INTEGER NOT NULL,
  last_seen INTEGER, last_rx INTEGER, last_tx INTEGER, last_boot INTEGER, info TEXT) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS minutes (t INTEGER PRIMARY KEY, data TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS hours (t INTEGER PRIMARY KEY, data TEXT NOT NULL);
`,
  // Servers can be filed under a category such as "production" or "gateway".
  `ALTER TABLE servers ADD COLUMN grp TEXT NOT NULL DEFAULT ''`,
  // Where a server is, as JSON: looked up when its agent connects, or set by the admin.
  `ALTER TABLE servers ADD COLUMN geo TEXT`,
  // The admin area: traffic plans, who holds each session, a log of what was done, and standing alerts.
  `
ALTER TABLE servers ADD COLUMN plan TEXT;
ALTER TABLE sessions ADD COLUMN ua TEXT;
ALTER TABLE sessions ADD COLUMN who TEXT;
CREATE TABLE IF NOT EXISTS audit (id INTEGER PRIMARY KEY, at INTEGER NOT NULL, kind TEXT NOT NULL, detail TEXT NOT NULL, who TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS alerts (key TEXT PRIMARY KEY, at INTEGER NOT NULL) WITHOUT ROWID;
`,
  // Vulnerabilities gathered from public sources, for the CVE page. See cve.ts for what the columns hold.
  `
CREATE TABLE IF NOT EXISTS cves (
  id TEXT PRIMARY KEY, published INTEGER NOT NULL, seen INTEGER NOT NULL,
  title TEXT NOT NULL, title_rank INTEGER NOT NULL, summary TEXT NOT NULL,
  severity TEXT NOT NULL, score REAL, cvss TEXT NOT NULL,
  exploited INTEGER NOT NULL, kev TEXT, sources INTEGER NOT NULL, told INTEGER NOT NULL) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS cves_published ON cves (published DESC, id DESC);
`,
  // What is looked for every hour and half hour, the CVEs not yet told and the exploited ones, is a small part
  // of the table. With an index of just those rows the looking reads them and not all the rows there are.
  `
CREATE INDEX IF NOT EXISTS cves_untold ON cves (published DESC, id DESC) WHERE told & 1 = 0;
CREATE INDEX IF NOT EXISTS cves_exploited ON cves (exploited) WHERE exploited > 0;
`,
  // The address each agent last connected from, for the admin to see which machine is which.
  `ALTER TABLE servers ADD COLUMN addr TEXT`,
  // Where each server stands in the list once the admin has put them in an order of their own. Until then, and for a server added since, there is none.
  `ALTER TABLE servers ADD COLUMN pos INTEGER`,
];

/** The servers in the admin's order, and after them those not placed yet, oldest first. */
const IN_ORDER = 'ORDER BY pos IS NULL, pos, created_at, id';
/** How many entries of the log one page of it holds. */
const LOG_PAGE = 20;

type Attachment = { k: 'agent'; id: string } | { k: 'browser'; sid: string; exp: number } | { k: 'public' };
/** Traffic moved since a cycle began at `since`. */
type Usage = { rx: number; tx: number; since: number };

interface ServerRow extends Record<string, SqlStorageValue> {
  id: string;
  name: string;
  grp: string;
  token_hash: string;
  created_at: number;
  last_seen: number | null;
  last_rx: number | null;
  last_tx: number | null;
  last_boot: number | null;
  info: string | null;
  geo: string | null;
  plan: string | null;
  addr: string | null;
}

interface AdminRow extends Record<string, SqlStorageValue> {
  pw_hash: string;
  totp_enc: string;
  totp_step: number;
}

const RANGES: Record<string, { table: 'minutes' | 'hours'; step: number; seconds: number }> = {
  '1h': { table: 'minutes', step: 60, seconds: 3600 },
  '6h': { table: 'minutes', step: 60, seconds: 6 * 3600 },
  '24h': { table: 'minutes', step: 60, seconds: 86400 },
  '7d': { table: 'hours', step: 3600, seconds: 7 * 86400 },
  '30d': { table: 'hours', step: 3600, seconds: 30 * 86400 },
  // Longer than the hours are worth drawing one by one: they are summarised again, into quarter days and into days.
  '90d': { table: 'hours', step: 6 * 3600, seconds: 90 * 86400 },
  '1y': { table: 'hours', step: 86400, seconds: 365 * 86400 },
};

/**
 * How long a summary of a long range is kept before it is worked out again:
 * half an hour for points of a quarter day, an hour for points of a day. The
 * hours under them change once an hour, and working one out reads every hour
 * of the range, which on Cloudflare counts against the day's allowance of rows
 * read. Kept this long, a page left open on the longest range all day reads
 * about 210,000 rows for it, whoever is looking and however many are.
 */
const longAge = (step: number): number => (step >= 86400 ? 3600 : 1800);

const utf8 = new TextEncoder();
/** Seconds between reports, in the answer to an agent's connection. */
const INTERVAL_HEADER = 'X-Prism-Interval';

/**
 * The single hub: every agent and every open dashboard holds a WebSocket to
 * this object. It keeps the latest reading of each server in memory, relays
 * readings to dashboards as they arrive, and stores per-minute history.
 *
 * It keeps no timers running, so it can hibernate between messages: minute
 * rows are written when the first reading of a new minute arrives. Its one
 * alarm is set only when there is something to wait for: a server that went
 * quiet, or, with the CVE page on, the next reading of its sources.
 */
export class Hub extends DurableObject<Env> {
  private readonly sql: SqlStorage;
  private latest = new Map<string, Sample>();
  /** Per server, recent readings as [t ms, cpu %, memory %, rx B/s, tx B/s], oldest first. */
  private recent = new Map<string, number[][]>();
  private acc = new Map<string, Acc>();
  private totals = new Map<string, Totals>();
  private minute = 0;
  private awake = false;
  private flood = new WeakMap<WebSocket, { n: number; since: number }>();
  private settingsCache: Settings | null = null;
  private usageCache: { at: number; byId: Map<string, Usage> } | null = null;
  private alertKeys: Set<string> | null = null;
  private trafficCache: { at: number; body: string } | null = null;
  /** What visitors were last given of the traffic totals and of each range of history. Anyone may ask, as often as they like. */
  private publicTraffic: { at: number; body: string } | null = null;
  private publicHistory = new Map<string, { at: number; body: string }>();
  /**
   * The long ranges, summarised, as the text that is sent: reading a year of
   * hours is not something to do for every look at a chart. Only the text is
   * kept. With many servers the points themselves would take several times
   * the room, and this object has little to spare.
   */
  private longHistory = new Map<string, { at: number; body: string }>();
  /** Minutes in a row each gauge has spent over its limit. */
  private over = new Map<string, number>();
  /** Minutes in a row a reported gauge has been back under its limit. */
  private under = new Map<string, number>();
  /** Today's count of what this object costs on Cloudflare. Kept in memory, written down once a minute. */
  private meterCache: Meter | null = null;
  /** Requests each of the last few minutes added, and where the count stood when the last one ended. */
  private pace: number[] = [];
  private paceMark: { minute: number; used: number } | null = null;
  private quotaWatch: Watch = { over: 0, under: 0 };
  private readonly cves: CveStore;
  /** When the CVE sources were last read because someone asked. */
  private cveAsked = 0;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.migrate();
    this.cves = new CveStore(this.sql, (k) => this.meta(k), (k, v) => this.setMeta(k, v), feedsFrom(env.CVE_FEEDS));
    // Dashboards keep idle connections open with "ping"; answering here does not wake the object.
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
  }

  private migrate(): void {
    this.sql.exec('CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT NOT NULL) WITHOUT ROWID');
    let version = Number(this.meta('schema') ?? 0);
    if (version >= MIGRATIONS.length) return;
    // A database from before versioning has the first schema but no version row.
    if (version === 0 && this.sql.exec("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'servers'").toArray().length) {
      version = 1;
    }
    this.ctx.storage.transactionSync(() => {
      for (; version < MIGRATIONS.length; version++) this.sql.exec(MIGRATIONS[version]!);
      this.setMeta('schema', String(version));
    });
  }

  // ---------------------------------------------------------------- routing

  async fetch(req: Request): Promise<Response> {
    this.meter().calls++;
    try {
      return await this.route(req);
    } catch (e) {
      if (e instanceof HttpError) return json({ error: e.message }, e.status, e.headers);
      console.error(e);
      return json({ error: 'internal error' }, 500);
    }
  }

  private async route(req: Request): Promise<Response> {
    const url = new URL(req.url);
    const path = url.pathname;
    const method = req.method;

    if (path === '/agent/ws') return this.agentConnect(req);
    if (path === '/ws') return this.browserConnect(req);
    if (path === '/ws/public') return this.publicConnect();
    if (path === '/api/state' && method === 'GET') {
      return json({ setup: !this.admin(), authed: !!(await this.session(req)), public: this.settings().publicPage, selfHosted: this.selfHosted });
    }
    if (path.startsWith('/api/public/') && method === 'GET') return this.publicRead(path.slice('/api/public/'.length), url);
    if (path === '/api/setup/begin' && method === 'POST') return this.setupBegin(req);
    if (path === '/api/setup/finish' && method === 'POST') return this.setupFinish(req);
    if (path === '/api/login' && method === 'POST') return this.login(req);

    const session = await this.session(req);
    if (!session) throw new HttpError(401, 'not signed in');

    if (path === '/api/logout' && method === 'POST') return this.logout(session.sid, req);
    if (path === '/api/settings' && method === 'GET') return json(visible(this.settings()));
    if (path === '/api/settings' && method === 'PUT') return this.saveSettings(req);
    if (path === '/api/notify/test' && method === 'POST') {
      return json({ results: await this.notify(WORDING[this.settings().lang].test, 'test', null) });
    }
    if (path === '/api/audit' && method === 'GET') return this.auditList(url);
    if (path === '/api/backup' && method === 'GET') return this.exportBackup(req);
    if (path === '/api/backup' && method === 'POST') return this.importBackup(req);
    if (path === '/api/account/password' && method === 'POST') return this.changePassword(req, session.sid);
    if (path === '/api/account/totp/begin' && method === 'POST') return this.totpBegin(req);
    if (path === '/api/account/totp/finish' && method === 'POST') return this.totpFinish(req);
    if (path === '/api/account/recovery' && method === 'POST') return this.newRecoveryCodes(req);
    if (path === '/api/account/sessions' && method === 'GET') return this.sessionList(session.sid);
    if (path === '/api/account/sessions' && method === 'DELETE') {
      this.revokeOthers(session.sid);
      this.log('sessions_revoked', '', req);
      return json({ ok: true });
    }
    if (path === '/api/servers' && method === 'GET') return json({ servers: this.serverList() });
    if (path === '/api/servers' && method === 'POST') return this.createServer(req);
    if (path === '/api/servers/order' && method === 'PUT') return this.orderServers(req);
    if (path === '/api/history' && method === 'GET') return this.history(url);
    if (path === '/api/recent' && method === 'GET') return json(Object.fromEntries(this.recent));
    if (path === '/api/traffic' && method === 'GET') return this.traffic();
    if (path === '/api/quota' && method === 'GET' && !this.selfHosted) return json(this.quota());
    if (path === '/api/storage' && method === 'GET') return json(this.storage());
    if (path === '/api/cves' && method === 'GET') return this.cveList(url);
    if (path === '/api/cves/refresh' && method === 'POST') return this.cveRefresh(req);
    const cve = /^\/api\/cves\/(CVE-\d{4}-\d{4,7})$/.exec(path);
    if (cve && method === 'GET') return this.cveDetail(cve[1]!);

    const m = /^\/api\/servers\/([0-9a-f]{12})(\/token|\/renew)?$/.exec(path);
    if (m) {
      const id = m[1]!;
      if (m[2] === '/renew') {
        if (method === 'POST') return this.renewServer(id, req);
        throw new HttpError(404, 'not found');
      }
      if (!m[2] && method === 'PATCH') return this.updateServer(id, req);
      if (!m[2] && method === 'DELETE') return this.deleteServer(id, req);
      if (m[2] && method === 'POST') return this.rotateToken(id, req);
    }
    throw new HttpError(404, 'not found');
  }

  // ------------------------------------------------------------------ setup

  private admin(): AdminRow | null {
    return this.sql.exec<AdminRow>('SELECT pw_hash, totp_enc, totp_step FROM admin WHERE id = 1').toArray()[0] ?? null;
  }

  /** Setup is only open while no admin exists, and only to whoever holds SETUP_TOKEN. */
  private async checkSetupToken(req: Request, given: unknown): Promise<string> {
    if (this.admin()) throw new HttpError(409, 'already set up');
    const expected = this.env.SETUP_TOKEN ?? '';
    if (expected.length < 24) throw new HttpError(503, 'SETUP_TOKEN is not configured on the Worker');
    const key = 'ip:' + clientKey(req);
    this.guard(key);
    if (typeof given !== 'string' || !(await secretsMatch(given, expected))) {
      this.recordFailure(key);
      throw new HttpError(403, 'wrong setup token');
    }
    return key;
  }

  /** Step 1: choose a password, receive the authenticator secret to enrol. */
  private async setupBegin(req: Request): Promise<Response> {
    const body = await readJson(req);
    await this.checkSetupToken(req, body.token);
    const password = typeof body.password === 'string' ? body.password : '';
    const length = [...password].length;
    if (length < 12 || length > 128) throw new HttpError(400, 'password must be 12 to 128 characters');

    const secret = newTotpSecret();
    const pending = {
      pw: hashPassword(password),
      totp: await seal(secret, this.env.APP_SECRET),
      at: nowSec(),
    };
    this.setMeta('pending_setup', JSON.stringify(pending));
    return json({ secret, uri: totpUri(secret) });
  }

  /** Step 2: prove the authenticator works. Creates the admin and signs in. */
  private async setupFinish(req: Request): Promise<Response> {
    const body = await readJson(req);
    const key = await this.checkSetupToken(req, body.token);
    const code = str(body.code, 16).trim();

    const raw = this.meta('pending_setup');
    const pending = raw ? (JSON.parse(raw) as { pw: string; totp: string; at: number }) : null;
    if (!pending || nowSec() - pending.at > PENDING_SETUP_TTL) throw new HttpError(409, 'start setup again');
    const secret = await unseal(pending.totp, this.env.APP_SECRET);

    // No awaits from here to the insert: two racing requests cannot both create the admin.
    if (this.admin()) throw new HttpError(409, 'already set up');
    const step = checkTotp(secret, code, 0);
    if (step === null) {
      this.recordFailure(key);
      throw new HttpError(400, 'wrong code');
    }
    const codes = Array.from({ length: RECOVERY_CODES }, newRecoveryCode);
    const hashes = await Promise.all(codes.map((c) => sha256hex(normalizeRecovery(c))));
    if (this.admin()) throw new HttpError(409, 'already set up');
    this.sql.exec(
      'INSERT INTO admin (id, pw_hash, totp_enc, totp_step, created_at) VALUES (1, ?, ?, ?, ?)',
      pending.pw,
      pending.totp,
      step,
      nowSec(),
    );
    for (const h of hashes) this.sql.exec('INSERT INTO recovery (hash) VALUES (?)', h);
    this.sql.exec("DELETE FROM meta WHERE k = 'pending_setup'");
    this.clearFailures(key);
    this.log('setup', '', req);
    return this.startSession({ recoveryCodes: codes }, req);
  }

  // --------------------------------------------------------------- sessions

  private async login(req: Request): Promise<Response> {
    const ipKey = 'ip:' + clientKey(req);
    // Both locks are checked before any credential, so a 429 says nothing about the password.
    this.guard(ipKey);
    this.guard('2fa');

    const body = await readJson(req);
    const password = typeof body.password === 'string' ? body.password.slice(0, 512) : '';
    const code = str(body.code, 32).trim();

    const admin = this.admin();
    if (!admin) throw new HttpError(409, 'setup required');
    if (!password || !verifyPassword(password, admin.pw_hash)) {
      this.recordFailure(ipKey);
      throw new HttpError(401, 'wrong password or code');
    }

    // The password is right. A wrong second factor now counts against a global
    // lock as well: someone who knows the password could otherwise rotate
    // addresses to guess six digits.
    let ok = false;
    if (/^\d{6}$/.test(code)) {
      const secret = await unseal(admin.totp_enc, this.env.APP_SECRET);
      // Re-read the last used step after the await, then check and store it without yielding.
      const step = checkTotp(secret, code, this.admin()?.totp_step ?? Number.MAX_SAFE_INTEGER);
      if (step !== null) {
        this.sql.exec('UPDATE admin SET totp_step = ? WHERE id = 1', step);
        ok = true;
      }
    } else if (code) {
      const hash = await sha256hex(normalizeRecovery(code));
      ok =
        this.sql
          .exec('UPDATE recovery SET used_at = ? WHERE hash = ? AND used_at IS NULL RETURNING hash', nowSec(), hash)
          .toArray().length > 0;
    }
    if (!ok) {
      this.recordFailure(ipKey);
      this.recordFailure('2fa');
      this.log('login_failed', 'second factor', req);
      throw new HttpError(401, 'wrong password or code');
    }
    this.clearFailures(ipKey);
    this.clearFailures('2fa');
    this.log('login', '', req);
    return this.startSession({}, req);
  }

  private async startSession(extra: Record<string, unknown>, req: Request): Promise<Response> {
    const token = b64url(randomBytes(32));
    const sid = await sha256hex(token);
    const now = nowSec();
    this.sql.exec('DELETE FROM sessions WHERE expires_at <= ?', now);
    this.sql.exec(
      'DELETE FROM sessions WHERE id_hash IN (SELECT id_hash FROM sessions ORDER BY created_at DESC LIMIT -1 OFFSET ?)',
      MAX_SESSIONS - 1,
    );
    this.sql.exec(
      'INSERT INTO sessions (id_hash, created_at, expires_at, ua, who) VALUES (?, ?, ?, ?, ?)',
      sid,
      now,
      now + SESSION_TTL,
      str(req.headers.get('User-Agent'), 200),
      clientKey(req),
    );
    return json({ ok: true, ...extra }, 200, {
      'Set-Cookie': `${SESSION_COOKIE}=${token}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${SESSION_TTL}`,
    });
  }

  private async session(req: Request): Promise<{ sid: string; exp: number } | null> {
    const token = cookie(req, SESSION_COOKIE);
    if (!token || token.length !== 43) return null;
    const sid = await sha256hex(token);
    const row = this.sql
      .exec<{ expires_at: number }>('SELECT expires_at FROM sessions WHERE id_hash = ?', sid)
      .toArray()[0];
    return row && row.expires_at > nowSec() ? { sid, exp: row.expires_at } : null;
  }

  private logout(sid: string, req: Request): Response {
    this.sql.exec('DELETE FROM sessions WHERE id_hash = ?', sid);
    this.log('logout', '', req);
    for (const ws of this.ctx.getWebSockets('browser')) {
      const meta = ws.deserializeAttachment() as Attachment | null;
      if (meta?.k === 'browser' && meta.sid === sid) dismiss(ws, 'signed out');
    }
    return json({ ok: true }, 200, {
      'Set-Cookie': `${SESSION_COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0`,
    });
  }

  // -------------------------------------------------------------- throttling

  /** Throws 429 while `key` is locked out. */
  private guard(key: string): void {
    const row = this.sql.exec<{ until: number }>('SELECT until FROM throttle WHERE key = ?', key).toArray()[0];
    const wait = row ? row.until - nowSec() : 0;
    if (wait > 0) {
      throw new HttpError(429, 'too many attempts, try again later', { 'Retry-After': String(wait) });
    }
  }

  /** Five free failures, then a lock that doubles from 30 seconds up to an hour. */
  private recordFailure(key: string): void {
    const now = nowSec();
    const row = this.sql
      .exec<{ fails: number; updated: number }>('SELECT fails, updated FROM throttle WHERE key = ?', key)
      .toArray()[0];
    const fails = (row && now - row.updated < 6 * 3600 ? row.fails : 0) + 1;
    const until = fails >= 5 ? now + Math.min(30 * 2 ** (fails - 5), 3600) : 0;
    this.sql.exec('INSERT OR REPLACE INTO throttle (key, fails, until, updated) VALUES (?, ?, ?, ?)', key, fails, until, now);
  }

  private clearFailures(key: string): void {
    this.sql.exec('DELETE FROM throttle WHERE key = ?', key);
  }

  // ---------------------------------------------------------------- servers

  private serverList(): unknown[] {
    return this.sql
      .exec<ServerRow>(`SELECT id, name, grp, created_at, last_seen, info, geo, plan, addr FROM servers ${IN_ORDER}`)
      .toArray()
      .map((r) => ({
        id: r.id,
        name: r.name,
        group: r.grp,
        createdAt: r.created_at,
        lastSeen: r.last_seen,
        online: this.online(r.id),
        host: r.info ? (JSON.parse(r.info) as Host) : null,
        geo: r.geo ? (JSON.parse(r.geo) as Geo) : null,
        plan: r.plan ? (JSON.parse(r.plan) as Plan) : null,
        usage: r.plan ? (this.usage().get(r.id) ?? null) : null,
        addr: r.addr ?? '',
      }));
  }

  /**
   * The order the admin puts the servers in. It is given as their ids, each
   * once; a server the list leaves out keeps its place after those it names,
   * so a list made before a server was added does not lose it. The order is a
   * matter of looks and says nothing about the servers: it is not written in
   * the log.
   */
  private async orderServers(req: Request): Promise<Response> {
    const { ids } = await readJson(req, 65536);
    if (!Array.isArray(ids) || ids.some((id) => typeof id !== 'string' || !/^[0-9a-f]{12}$/.test(id)) || new Set(ids).size !== ids.length) {
      throw new HttpError(400, 'ids must be a list of server ids, each once');
    }
    const now = this.sql.exec<{ id: string; pos: number | null }>(`SELECT id, pos FROM servers ${IN_ORDER}`).toArray();
    const known = new Set(now.map((r) => r.id));
    const named = (ids as string[]).filter((id) => known.has(id));
    const next = [...named, ...now.map((r) => r.id).filter((id) => !named.includes(id))];
    const had = new Map(now.map((r) => [r.id, r.pos]));
    // Only the rows whose place changed are written.
    next.forEach((id, i) => {
      if (had.get(id) !== i) this.sql.exec('UPDATE servers SET pos = ? WHERE id = ?', i, id);
    });
    this.broadcast({ type: 'servers', servers: this.serverList() });
    return json({ ok: true });
  }

  /**
   * The admin has paid for another term, and says for how many months: the
   * date the server is due moves on by that. The term is kept with the plan,
   * as the one to offer the next time. The warnings are kept per date, so the
   * new date gets its own when its time comes.
   */
  private async renewServer(id: string, req: Request): Promise<Response> {
    const { months } = await readJson(req);
    if (!isTerm(months)) throw new HttpError(400, `months must be a whole number from 1 to ${RENEW_MAX}`);
    const row = this.sql.exec<ServerRow>('SELECT name, plan FROM servers WHERE id = ?', id).toArray()[0];
    if (!row) throw new HttpError(404, 'no such server');
    const plan = row.plan ? (JSON.parse(row.plan) as Plan) : null;
    if (!plan?.expires) throw new HttpError(400, 'this server has no date it is due on');
    plan.expires = renewedDate(plan.expires, months);
    plan.renew = months;
    this.sql.exec('UPDATE servers SET plan = ? WHERE id = ?', JSON.stringify(plan), id);
    this.log('server_renew', `${row.name} ${plan.expires} (+${months})`, req);
    this.broadcast({ type: 'servers', servers: this.serverList() });
    return json({ ok: true, expires: plan.expires });
  }

  /** How much room the panel's data takes, and how long each kind of history is kept. */
  private storage(): unknown {
    return { bytes: this.sql.databaseSize, minuteDays: MINUTES_KEPT / 86400, hourDays: HOURS_KEPT / 86400 };
  }

  private async newToken(id: string): Promise<{ token: string; hash: string }> {
    const secret = b64url(randomBytes(32));
    return { token: `${id}.${secret}`, hash: await sha256hex(secret) };
  }

  private static serverName(body: Record<string, unknown>): string {
    const name = str(body.name, 64).trim();
    if (!name) throw new HttpError(400, 'name is required');
    return name;
  }

  /** The token is returned once and only its hash is stored. */
  private async createServer(req: Request): Promise<Response> {
    const body = await readJson(req);
    const name = Hub.serverName(body);
    const group = str(body.group, 32).trim();
    // A place given now is one set by hand. Without one, the server is placed when its agent first connects.
    const place = body.place === undefined || body.place === null ? null : parseGeo(body.place, true);
    if (body.place !== undefined && body.place !== null && !place) throw new HttpError(400, 'invalid place');
    // The traffic allowance and renewal date may be given now too, or later on the server's page, or never.
    const plan = body.plan === undefined || body.plan === null ? null : parsePlan(body.plan);
    if (body.plan !== undefined && body.plan !== null && !plan) throw new HttpError(400, 'invalid plan');
    const id = hex(randomBytes(6));
    const { token, hash } = await this.newToken(id);
    const count = this.sql.exec<{ n: number }>('SELECT COUNT(*) AS n FROM servers').one().n;
    if (count >= MAX_SERVERS) throw new HttpError(409, `limit of ${MAX_SERVERS} servers reached`);
    this.sql.exec(
      'INSERT INTO servers (id, name, grp, token_hash, created_at, geo, plan) VALUES (?, ?, ?, ?, ?, ?, ?)',
      id,
      name,
      group,
      hash,
      nowSec(),
      place ? JSON.stringify(place) : null,
      plan ? JSON.stringify(plan) : null,
    );
    this.usageCache = null;
    this.trafficCache = null;
    this.log('server_add', name, req);
    this.broadcast({ type: 'servers', servers: this.serverList() });
    return json({ id, name, group, token }, 201);
  }

  /**
   * Changes a server's name, category or place. An empty category files it
   * under none. A place of null goes back to the location looked up from the
   * agent's connection, which is filled in the next time the agent connects.
   */
  private async updateServer(id: string, req: Request): Promise<Response> {
    const body = await readJson(req);
    const name = body.name === undefined ? null : Hub.serverName(body);
    const group = body.group === undefined ? null : str(body.group, 32).trim();
    const place = body.place === undefined || body.place === null ? null : parseGeo(body.place, true);
    if (body.place !== undefined && body.place !== null && !place) throw new HttpError(400, 'invalid place');
    const plan = body.plan === undefined || body.plan === null ? null : parsePlan(body.plan);
    if (body.plan !== undefined && body.plan !== null && !plan) throw new HttpError(400, 'invalid plan');
    if (name === null && group === null && body.place === undefined && body.plan === undefined) throw new HttpError(400, 'nothing to change');
    const changed = this.sql
      .exec('UPDATE servers SET name = COALESCE(?, name), grp = COALESCE(?, grp) WHERE id = ? RETURNING id', name, group, id)
      .toArray().length;
    if (!changed) throw new HttpError(404, 'no such server');
    if (body.place !== undefined) {
      this.sql.exec('UPDATE servers SET geo = ? WHERE id = ?', place ? JSON.stringify(place) : null, id);
    }
    if (body.plan !== undefined) {
      this.sql.exec('UPDATE servers SET plan = ? WHERE id = ?', plan ? JSON.stringify(plan) : null, id);
      this.usageCache = null;
      this.trafficCache = null;
    }
    this.log('server_update', Object.keys(body).join(' '), req);
    this.broadcast({ type: 'servers', servers: this.serverList() });
    return json({ ok: true });
  }

  private deleteServer(id: string, req: Request): Response {
    const deleted = this.sql.exec<{ name: string }>('DELETE FROM servers WHERE id = ? RETURNING name', id).toArray();
    if (!deleted.length) throw new HttpError(404, 'no such server');
    this.log('server_delete', deleted[0]!.name, req);
    this.settle('offline:' + id);
    this.usageCache = null;
    this.trafficCache = null;
    this.dropAgent(id, 'server deleted');
    this.latest.delete(id);
    this.recent.delete(id);
    this.acc.delete(id);
    this.totals.delete(id);
    this.broadcast({ type: 'servers', servers: this.serverList() });
    return json({ ok: true });
  }

  /** Issues a new token. The old one stops working at once. */
  private async rotateToken(id: string, req: Request): Promise<Response> {
    const { token, hash } = await this.newToken(id);
    const changed = this.sql.exec('UPDATE servers SET token_hash = ? WHERE id = ? RETURNING id', hash, id).toArray().length;
    if (!changed) throw new HttpError(404, 'no such server');
    this.dropAgent(id, 'token rotated');
    this.log('server_token', id, req);
    return json({ id, token });
  }

  /**
   * Whether a server has a live agent connection. A socket that is closing is
   * still listed for a moment, so only open ones count, and `except` leaves
   * out the socket whose closing is being handled right now.
   */
  private online(id: string, except?: WebSocket): boolean {
    return this.ctx.getWebSockets('agent:' + id).some((s) => s !== except && s.readyState === 1);
  }

  private dropAgent(id: string, reason: string): void {
    for (const ws of this.ctx.getWebSockets('agent:' + id)) hangUp(ws, reason);
  }

  // ------------------------------------------------------------- websockets

  private async agentConnect(req: Request): Promise<Response> {
    const m = /^Bearer ([0-9a-f]{12})\.([A-Za-z0-9_-]{43})$/.exec(req.headers.get('Authorization') ?? '');
    if (!m) throw new HttpError(401, 'unauthorized');
    const id = m[1]!;
    const hash = await sha256hex(m[2]!);
    const row = this.sql
      .exec<ServerRow>('SELECT name, token_hash, last_rx, last_tx, last_boot, geo, addr FROM servers WHERE id = ?', id)
      .toArray()[0];
    if (!row || !safeEqual(utf8.encode(hash), utf8.encode(row.token_hash))) throw new HttpError(401, 'unauthorized');

    // Note where the agent connects from, unless the admin has placed this server by hand.
    let moved = false;
    // And the address itself: the agent does not report one, so this is the one the panel sees it come from.
    const from = (req.headers.get('CF-Connecting-IP') ?? '').toLowerCase();
    if (/^[0-9a-f:.]{3,45}$/.test(from) && from !== row.addr) {
      this.sql.exec('UPDATE servers SET addr = ? WHERE id = ?', from, id);
      moved = true;
    }
    try {
      const seen = parseGeo(JSON.parse(req.headers.get(GEO_HEADER) ?? 'null'), false);
      const stored = row.geo ? (JSON.parse(row.geo) as Geo) : null;
      if (seen && !stored?.manual && JSON.stringify(seen) !== row.geo) {
        this.sql.exec('UPDATE servers SET geo = ? WHERE id = ?', JSON.stringify(seen), id);
        moved = true;
      }
    } catch {
      // a malformed header is simply ignored
    }

    this.wake();
    if (!this.totals.has(id) && row.last_boot !== null) {
      this.totals.set(id, { rx: row.last_rx ?? 0, tx: row.last_tx ?? 0, boot: row.last_boot });
    }
    // One connection per server: a second agent with the same token replaces the first.
    this.dropAgent(id, 'replaced by a newer connection');

    const pair = new WebSocketPair();
    this.ctx.acceptWebSocket(pair[1], ['agent', 'agent:' + id]);
    pair[1].serializeAttachment({ k: 'agent', id } satisfies Attachment);
    this.broadcast(moved ? { type: 'servers', servers: this.serverList() } : { type: 'online', id });
    if (this.settle('offline:' + id) && this.settings().rules.recovered) {
      const title = this.serverTitles().get(id) ?? row.name;
      this.alert(WORDING[this.settings().lang].online(title), 'online', title);
    }
    // The one thing the panel tells an agent: how often to report, as a header of this answer. The agent
    // reads it while connecting and reads nothing the panel sends afterwards.
    return new Response(null, { status: 101, webSocket: pair[0], headers: { [INTERVAL_HEADER]: String(this.settings().interval) } });
  }

  private async browserConnect(req: Request): Promise<Response> {
    const session = await this.session(req);
    if (!session) throw new HttpError(401, 'not signed in');
    if (this.ctx.getWebSockets('browser').length >= MAX_BROWSERS) throw new HttpError(503, 'too many open dashboards');

    const pair = new WebSocketPair();
    this.ctx.acceptWebSocket(pair[1], ['browser']);
    pair[1].serializeAttachment({ k: 'browser', sid: session.sid, exp: session.exp } satisfies Attachment);
    pair[1].send(
      JSON.stringify({ type: 'init', now: Date.now(), servers: this.serverList(), latest: Object.fromEntries(this.latest) }),
    );
    return new Response(null, { status: 101, webSocket: pair[0] });
  }

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    this.meter().messages++; // counted whoever sent it and whatever becomes of it: that is how it is billed
    const meta = ws.deserializeAttachment() as Attachment | null;
    if (meta?.k !== 'agent') return; // dashboards have nothing to say

    const now = Date.now();
    const flood = this.flood.get(ws) ?? { n: 0, since: now };
    if (now - flood.since > 10_000) {
      flood.n = 0;
      flood.since = now;
    }
    this.flood.set(ws, flood);
    if (++flood.n > 30) return ws.close(1008, 'sending too fast');
    if (typeof message !== 'string' || message.length > 4096) return ws.close(1009, 'message too large');

    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(message) as Record<string, unknown>;
    } catch {
      return ws.close(1007, 'invalid JSON');
    }
    if (msg === null || typeof msg !== 'object') return ws.close(1007, 'invalid message');

    if (msg.type === 'sample') {
      this.ingest(meta.id, parseSample(msg, now));
    } else if (msg.type === 'hello') {
      const host = parseHost(msg);
      const info = JSON.stringify(host);
      this.sql.exec('UPDATE servers SET info = ? WHERE id = ? AND (info IS NULL OR info <> ?)', info, meta.id, info);
      this.broadcast({ type: 'host', id: meta.id, host });
    }
  }

  async webSocketClose(ws: WebSocket, code: number, reason: string): Promise<void> {
    try {
      // Complete the closing handshake, echoing the peer's code when it is one we may send.
      if (code >= 1000 && code < 5000 && ![1004, 1005, 1006, 1015].includes(code)) ws.close(code, reason);
      else ws.close();
    } catch {
      // already closed from our side
    }
    this.socketGone(ws);
  }

  async webSocketError(ws: WebSocket): Promise<void> {
    this.socketGone(ws);
  }

  private socketGone(ws: WebSocket): void {
    const meta = ws.deserializeAttachment() as Attachment | null;
    if (meta?.k !== 'agent') return;
    const id = meta.id;
    if (this.online(id, ws)) return; // replaced by a newer connection, still online

    const now = nowSec();
    const t = this.totals.get(id);
    this.sql.exec(
      'UPDATE servers SET last_seen = ?, last_rx = ?, last_tx = ?, last_boot = ? WHERE id = ?',
      now,
      t?.rx ?? null,
      t?.tx ?? null,
      t?.boot ?? null,
      id,
    );
    this.flush(); // nothing may arrive for a long time: keep what this minute has so far
    this.broadcast({ type: 'offline', id, lastSeen: now });
    this.arm(ws);
  }

  private broadcast(msg: { type: string; [field: string]: unknown }): void {
    // Anything that changes the list of servers reaches the status page as a fresh, trimmed list.
    if (msg.type !== 'sample') this.broadcastPublic(() => ({ type: 'servers', servers: this.publicList() }));
    const sockets = this.ctx.getWebSockets('browser');
    if (sockets.length === 0) return;
    const data = JSON.stringify(msg);
    const now = nowSec();
    for (const ws of sockets) {
      const meta = ws.deserializeAttachment() as Attachment | null;
      try {
        if (meta?.k === 'browser' && meta.exp > now) ws.send(data);
        else dismiss(ws, 'session expired');
      } catch {
        // the socket is already gone
      }
    }
  }

  // ---------------------------------------------------------------- history

  /**
   * Runs once after the object is loaded into memory. The newest stored minute
   * gives back each server's running totals, and the current minute's partial
   * sums if the object slept in the middle of it.
   */
  private wake(): void {
    if (this.awake) return;
    this.awake = true;
    const row = this.sql.exec<DataRow>('SELECT t, data FROM minutes ORDER BY t DESC LIMIT 1').toArray()[0];
    if (!row) return;
    const minute = Math.floor(Date.now() / 60_000);
    for (const [id, p] of Object.entries(JSON.parse(row.data) as Record<string, Point>)) {
      this.totals.set(id, { rx: p.rt, tx: p.tt, boot: p.b });
      if (row.t === minute * 60) {
        this.minute = minute;
        this.acc.set(id, toAcc(p));
      }
    }
  }

  private ingest(id: string, s: Sample): void {
    this.wake();
    const minute = Math.floor(s.t / 60_000);
    if (minute !== this.minute) this.rollover(minute);

    const moved = trafficDelta(this.totals.get(id), s);
    this.totals.set(id, { rx: s.rxTotal, tx: s.txTotal, boot: s.boot });
    this.acc.set(id, addSample(this.acc.get(id), s, moved));
    this.latest.set(id, s);
    this.remember(id, s);
    this.broadcast({ type: 'sample', id, s });
    this.broadcastPublic(() => ({ type: 'sample', id, s: sampleForVisitors(s, this.settings().publicPage) }));
  }

  private remember(id: string, s: Sample): void {
    let ring = this.recent.get(id);
    if (!ring) this.recent.set(id, (ring = []));
    const row = [s.t, s.cpu, s.memTotal > 0 ? Math.round((s.memUsed / s.memTotal) * 1000) / 10 : 0, s.rxRate, s.txRate, s.memUsed];
    // Then the disk and packet rates, where the agent reports either. One it does not report is 0.
    if (s.io || s.pk) row.push(...(s.io ?? [0, 0, 0, 0]), ...(s.pk ?? [0, 0]));
    ring.push(row);
    while (ring.length > RECENT_MAX || (ring.length > 0 && ring[0]![0]! < s.t - RECENT_SECONDS * 1000)) ring.shift();
  }

  /** Writes the current minute's row. Safe to repeat: it replaces the row. */
  private flush(): void {
    if (this.acc.size === 0 || this.minute === 0) return;
    const data: Record<string, Point> = {};
    for (const [id, a] of this.acc) data[id] = toPoint(a);
    this.sql.exec('INSERT OR REPLACE INTO minutes (t, data) VALUES (?, ?)', this.minute * 60, JSON.stringify(data));
  }

  private rollover(minute: number): void {
    this.flush();
    this.checkGauges();
    this.checkQuota(minute);
    this.acc.clear();
    const previous = this.minute;
    this.minute = minute;
    if (Math.floor(minute / 60) !== Math.floor(previous / 60)) {
      this.hourly(Math.floor(minute / 60));
      this.checkPlans();
    }
  }

  /**
   * The first second the hourly table does not cover. An hour is summarised when a reading arrives in a later
   * one, so with every server silent this stays behind the clock; totals read hours up to here and minutes
   * from here on, and so miss nothing while it does.
   */
  private hoursEnd(): number {
    return (Number(this.meta('rolled_hour') ?? 0) + 1) * 3600;
  }

  /** Summarises every finished hour not yet summarised, then drops expired rows. */
  private hourly(currentHour: number): void {
    const done = Number(this.meta('rolled_hour') ?? 0);
    if (done >= currentHour - 1) return;
    const from = Math.max(done + 1, currentHour - MINUTES_KEPT / 3600);
    const rows = this.sql
      .exec<DataRow>('SELECT t, data FROM minutes WHERE t >= ? AND t < ? ORDER BY t', from * 3600, currentHour * 3600)
      .toArray();

    for (const [hour, data] of mergeHours(rows)) {
      this.sql.exec('INSERT OR REPLACE INTO hours (t, data) VALUES (?, ?)', hour * 3600, JSON.stringify(data));
    }
    this.setMeta('rolled_hour', String(currentHour - 1));

    const now = nowSec();
    this.sql.exec('DELETE FROM minutes WHERE t < ?', now - MINUTES_KEPT);
    this.sql.exec('DELETE FROM hours WHERE t < ?', now - HOURS_KEPT);
    this.sql.exec('DELETE FROM sessions WHERE expires_at <= ?', now);
    this.sql.exec('DELETE FROM throttle WHERE updated < ?', now - 86400);
    this.sql.exec('DELETE FROM audit WHERE id <= (SELECT MAX(id) FROM audit) - 500');
  }

  /**
   * A range longer than a month, as points of a quarter day or a day made
   * from the hours. The hours are read one at a time and folded as they come.
   */
  private long(name: string, range: { step: number; seconds: number }): string {
    const now = nowSec();
    const kept = this.longHistory.get(name);
    if (kept && now - kept.at < longAge(range.step)) return kept.body;
    // From the start of a period, so that the first point is a whole one.
    const from = Math.floor((now - range.seconds) / range.step) * range.step;
    const rows = this.sql.exec<DataRow>('SELECT t, data FROM hours WHERE t >= ? ORDER BY t', from);
    const points = [...mergeRows(rows, range.step)].map(([period, d]) => ({ t: period * range.step, d }));
    const body = JSON.stringify({ step: range.step, points });
    this.longHistory.set(name, { at: now, body });
    return body;
  }

  private history(url: URL): Response {
    const name = url.searchParams.get('range') ?? '1h';
    const range = RANGES[name];
    if (!range) throw new HttpError(400, 'range must be one of ' + Object.keys(RANGES).join(', '));
    if (range.step > 3600) return new Response(this.long(name, range), { headers: JSON_HEADERS });
    const rows = this.sql
      .exec<DataRow>(`SELECT t, data FROM ${range.table} WHERE t >= ? ORDER BY t`, nowSec() - range.seconds)
      .toArray();
    // Each row's data is JSON this object wrote itself, so it is spliced in rather than re-parsed.
    const points = rows.map((r) => `{"t":${r.t},"d":${r.data}}`).join(',');
    return new Response(`{"step":${range.step},"points":[${points}]}`, { headers: JSON_HEADERS });
  }


  // --------------------------------------------------------------- settings

  private settings(): Settings {
    if (!this.settingsCache) {
      const raw = this.meta('settings');
      this.settingsCache = withDefaults(raw ? (JSON.parse(raw) as Partial<Settings>) : null);
    }
    return this.settingsCache;
  }

  private async saveSettings(req: Request): Promise<Response> {
    const body = await readJson(req);
    let merged: ReturnType<typeof mergeSettings>;
    try {
      merged = mergeSettings(this.settings(), body);
    } catch (e) {
      throw new HttpError(400, e instanceof Error ? e.message : 'invalid settings');
    }
    await this.storeSettings(merged.next, merged.token);
    this.log('settings', Object.keys(body).join(' '), req);
    return json(visible(merged.next));
  }

  private async storeSettings(next: Settings, token?: string): Promise<void> {
    if (token !== undefined && next.telegram) next.telegram.token = await seal(token, this.env.APP_SECRET);
    const paced = this.settings().interval !== next.interval;
    const reshown = JSON.stringify(this.settings().publicPage) !== JSON.stringify(next.publicPage);
    this.setMeta('settings', JSON.stringify(next));
    this.settingsCache = next;
    this.usageCache = null;
    this.trafficCache = null;
    // Visitors are told to go when what they may see changes. Their pages ask again and get the new answer, or none.
    // They are told in a message, as a session that ended is: the close alone can take seconds to arrive.
    if (reshown) {
      this.publicTraffic = null;
      this.publicHistory.clear();
      for (const ws of this.ctx.getWebSockets('public')) dismiss(ws, 'the public page changed');
    }
    // A new interval reaches an agent when it connects, so every agent is asked to connect again: back within seconds.
    if (paced) for (const ws of this.ctx.getWebSockets('agent')) hangUp(ws, 'the report interval changed');
    // A channel that was just added should hear about servers that are already gone,
    // and CVE sources that were just turned on should be read without waiting.
    this.arm();
  }

  // ----------------------------------------------------------------- alerts

  /** Sends a message through every channel that is set up. Failures go to the log, never to the caller. */
  private async notify(text: string, kind: string, server: string | null): Promise<Delivery[]> {
    return this.notifyParts([text], kind, server);
  }

  /**
   * A message that may run to several parts, as a long CVE digest does: Telegram
   * gets them one after another, a webhook gets them as one, with whatever the
   * message is about as data.
   */
  private async notifyParts(parts: string[], kind: string, server: string | null, more: Record<string, unknown> = {}): Promise<Delivery[]> {
    const s = this.settings();
    const jobs: Promise<Delivery>[] = [];
    if (s.telegram) {
      const { chat, token } = s.telegram;
      jobs.push(
        unseal(token, this.env.APP_SECRET).then(
          async (clear) => {
            let sent: Delivery = { channel: 'telegram', ok: true, detail: '' };
            for (const part of parts) {
              sent = await sendTelegram(clear, chat, part);
              if (!sent.ok) break;
            }
            return sent;
          },
          (): Delivery => ({ channel: 'telegram', ok: false, detail: 'token cannot be read' }),
        ),
      );
    }
    if (s.webhook) jobs.push(sendWebhook(s.webhook, parts.join('\n\n'), kind, server, more));
    const results = await Promise.all(jobs);
    for (const r of results) if (!r.ok) this.log('notify_failed', `${r.channel} ${r.detail}`);
    return results;
  }

  /**
   * Whether alerts can be delivered anywhere. With no channel set up nothing
   * is checked or marked as reported, so a condition that began earlier is
   * still reported once a channel exists.
   */
  private canAlert(): boolean {
    const s = this.settings();
    return s.telegram !== null || s.webhook !== null;
  }

  private alert(text: string, kind: string, server: string): void {
    this.ctx.waitUntil(this.notify(text, kind, server));
  }

  /** The alerts currently standing, so the same thing is not reported twice. */
  private standing(): Set<string> {
    if (!this.alertKeys) this.alertKeys = new Set(this.sql.exec<{ key: string }>('SELECT key FROM alerts').toArray().map((r) => r.key));
    return this.alertKeys;
  }

  /** Marks an alert as raised. False when it already was. */
  private raise(key: string): boolean {
    const keys = this.standing();
    if (keys.has(key)) return false;
    keys.add(key);
    this.sql.exec('INSERT OR REPLACE INTO alerts (key, at) VALUES (?, ?)', key, nowSec());
    return true;
  }

  /** Clears an alert. True when it had been raised. */
  private settle(key: string): boolean {
    if (!this.standing().delete(key)) return false;
    this.sql.exec('DELETE FROM alerts WHERE key = ?', key);
    return true;
  }

  /** The moment the next silent server will have been gone long enough to report, in seconds. Infinity when there is none to wait for. */
  private nextOfflineCheck(closing?: WebSocket): number {
    const after = this.settings().rules.offlineAfter;
    if (!after || !this.canAlert()) return Infinity;
    let next = Infinity;
    for (const r of this.sql.exec<{ id: string; last_seen: number }>('SELECT id, last_seen FROM servers WHERE last_seen IS NOT NULL').toArray()) {
      if (this.online(r.id, closing) || this.standing().has('offline:' + r.id)) continue;
      next = Math.min(next, r.last_seen + after);
    }
    return next;
  }

  /** Sets the alarm for whatever comes first: a silent server to check on, or a CVE source to read. */
  private arm(closing?: WebSocket): void {
    const next = Math.min(this.nextOfflineCheck(closing), this.cves.nextDue(this.settings().cve) ?? Infinity);
    if (next !== Infinity) this.ctx.waitUntil(this.ctx.storage.setAlarm(Math.max(Date.now() + 1000, next * 1000)));
  }

  /** The object's one alarm. It rings for either reason in arm(), and both are looked at each time. */
  async alarm(): Promise<void> {
    this.meter().calls++;
    this.checkOffline();
    try {
      await this.readCves(false);
    } catch (e) {
      // An alarm that throws is rung again at once. A source that fails is tried again at its own pace instead.
      console.error(e);
    }
    this.arm();
  }

  /** Reports each server that has been silent for long enough. */
  private checkOffline(): void {
    const s = this.settings();
    const after = s.rules.offlineAfter;
    if (!after || !this.canAlert()) return;
    const now = nowSec();
    const rows = this.sql.exec<{ id: string; last_seen: number }>('SELECT id, last_seen FROM servers WHERE last_seen IS NOT NULL').toArray();
    const titles = this.serverTitles();
    for (const r of rows) {
      if (this.online(r.id) || now - r.last_seen < after) continue;
      if (this.raise('offline:' + r.id)) {
        const title = titles.get(r.id) ?? r.id;
        this.alert(WORDING[s.lang].offline(title, Math.max(1, Math.round((now - r.last_seen) / 60))), 'offline', title);
      }
    }
  }

  // ------------------------------------------------------------------- CVEs

  /**
   * Reads the CVE sources that are due and sends what there is to send: a
   * message at once for each CVE newly known to be exploited, and at most once
   * an hour a digest of the new ones, for the kinds the admin asked to hear of.
   * When forced, by the page's refresh, the digest does not wait for its hour.
   */
  private async readCves(force: boolean): Promise<void> {
    const s = this.settings();
    if (!s.cve.on) return;
    const exploited = await this.cves.read(s.cve, nowSec(), force);
    const fresh = this.cves.takeDigest(nowSec(), force).filter((c) => s.cve.push.includes(kindOf(c)));
    if (!this.canAlert()) return;
    const w = WORDING[s.lang].cve;
    const data = (list: Cve[]): Record<string, unknown> => ({ cves: list.map(forWebhook) });
    if (s.cve.push.includes('exploited')) {
      for (const c of exploited) await this.notifyParts([exploitedMessage(w, c)], 'cve_exploited', null, data([c]));
    }
    if (fresh.length) await this.notifyParts(digestMessages(w, fresh), 'cve', null, data(fresh));
  }

  private cveList(url: URL): Response {
    const q = url.searchParams;
    const s = this.settings().cve;
    const kind = q.get('kind') ?? '';
    if (kind && !['exploited', 'critical', 'high', 'medium', 'low', 'unscored'].includes(kind)) throw new HttpError(400, 'unknown kind');
    const whole = (v: string | null, fallback: number, max: number): number => (v && /^\d{1,6}$/.test(v) ? Math.min(Math.max(1, Number(v)), max) : fallback);
    const page = this.cves.list({ kind, source: q.get('source') ?? '', search: str(q.get('q'), 64).trim(), page: whole(q.get('page'), 1, 1e6), size: whole(q.get('size'), 20, 50) });
    return json({ settings: s, ...page, counts: this.cves.counts(), standing: this.cves.standing(), canPush: this.canAlert() });
  }

  /**
   * One CVE in full: what the list keeps, and what the NVD has beyond that,
   * which is asked for now. Without the NVD among the sources only the first
   * is given, with the reason, for the panel connects to nothing it was not told to.
   */
  private async cveDetail(id: string): Promise<Response> {
    const s = this.settings().cve;
    const stored = this.cves.view(id);
    let detail = null;
    let missing = '';
    if (!s.on || !s.sources.includes('nvd')) missing = 'off';
    else {
      try {
        detail = await this.cves.detail(id, nowSec());
        if (!detail) missing = 'unknown';
      } catch (e) {
        missing = e instanceof Error ? e.message : 'failed';
      }
    }
    if (!stored && !detail) throw new HttpError(404, 'no such CVE');
    // After asking: the answer may have brought the list's record a score.
    return json({ cve: this.cves.view(id), detail, missing });
  }

  /** Reads every source now, for someone who has just turned the page on or wants it fresh. */
  private async cveRefresh(req: Request): Promise<Response> {
    if (!this.settings().cve.on) throw new HttpError(409, 'the CVE page is off');
    const now = nowSec();
    if (now - this.cveAsked < 30) throw new HttpError(429, 'the sources were read a moment ago');
    this.cveAsked = now;
    await this.readCves(true);
    this.arm();
    this.log('cve_refresh', '', req);
    return json({ ok: true, standing: this.cves.standing() });
  }

  /**
   * Each server as alerts name it: its country in front, in the alert language, the way the panel's
   * pages show it. Two servers called "数据库" in two countries are then told apart in a message.
   */
  private serverTitles(): Map<string, string> {
    const lang = this.settings().lang;
    return new Map(
      this.sql
        .exec<{ id: string; name: string; geo: string | null }>('SELECT id, name, geo FROM servers')
        .toArray()
        .map((r) => [r.id, serverTitle(r.name, r.geo ? (JSON.parse(r.geo) as Geo).country : '', lang)]),
    );
  }

  /** Once a minute: has a gauge been over its limit for long enough, or come back under it? */
  private checkGauges(): void {
    const s = this.settings();
    const { cpu, mem, disk, sustain, recovered } = s.rules;
    if ((!cpu && !mem && !disk) || !this.canAlert()) return;
    const w = WORDING[s.lang];
    let names: Map<string, string> | null = null;
    const nameOf = (id: string): string => (names ??= this.serverTitles()).get(id) ?? id;

    for (const [id, a] of this.acc) {
      const last = this.latest.get(id);
      if (!last) continue;
      const gauges: [Gauge, number, number][] = [
        ['cpu', a.cpuSum / a.n, cpu],
        ['mem', last.memTotal ? (a.m / last.memTotal) * 100 : 0, mem],
        ['disk', last.diskTotal ? (a.d / last.diskTotal) * 100 : 0, disk],
      ];
      for (const [gauge, value, limit] of gauges) {
        if (!limit) continue;
        const key = `${gauge}:${id}`;
        if (value >= limit) {
          this.under.delete(key);
          const minutes = (this.over.get(key) ?? 0) + 1;
          this.over.set(key, minutes);
          if (minutes >= sustain && this.raise(key)) this.alert(w.high(nameOf(id), w.gauge[gauge], limit, minutes), gauge, nameOf(id));
        } else {
          this.over.delete(key);
          if (!this.standing().has(key)) continue;
          // Back to normal takes as long to believe as the alert did, so a gauge
          // hovering at its limit does not send a message every other minute.
          const minutes = (this.under.get(key) ?? 0) + 1;
          if (minutes < sustain) {
            this.under.set(key, minutes);
            continue;
          }
          this.under.delete(key);
          if (this.settle(key) && recovered) this.alert(w.normal(nameOf(id), w.gauge[gauge]), gauge + '_ok', nameOf(id));
        }
      }
    }
  }

  // ------------------------------------------------------------------ quota

  /** Today's count, read back after a restart and started over when the UTC day changes. */
  private meter(): Meter {
    if (!this.meterCache) {
      const raw = this.meta('quota');
      this.meterCache = raw ? (JSON.parse(raw) as Meter) : null;
    }
    return (this.meterCache = meterAt(this.meterCache, nowSec()));
  }

  /**
   * True on a server of one's own (see selfhost.ts), where Cloudflare's daily allowance does not apply.
   */
  private get selfHosted(): boolean {
    return this.env.SELF_HOSTED === 'true';
  }

  /** What the panel shows: today's use, a day at the recent pace, and the allowance they are measured against. */
  private quota(): { used: number; perDay: number | null; limit: number; percent: number; since: number; resets: number } {
    const m = this.meter();
    const limit = allowance(this.env.QUOTA_REQUESTS);
    const daily = perDay(this.pace);
    return {
      used: Math.round(used(m)),
      perDay: daily === null ? null : Math.round(daily),
      limit,
      percent: Math.floor(share(used(m), daily, limit)),
      since: m.since,
      resets: (m.day + 1) * 86400,
    };
  }

  /** Once a minute: note the pace, write the count down, and warn when the allowance is running short. */
  private checkQuota(minute: number): void {
    if (this.selfHosted) return;
    const m = this.meter();
    const now = used(m);
    // After midnight the count is smaller than the mark: that minute is skipped, not counted as negative.
    if (this.paceMark && minute > this.paceMark.minute && now >= this.paceMark.used) {
      this.pace.push((now - this.paceMark.used) / (minute - this.paceMark.minute));
      if (this.pace.length > PACE_MINUTES) this.pace.shift();
    }
    this.paceMark = { minute, used: now };
    this.setMeta('quota', JSON.stringify(m));

    const s = this.settings();
    if (!s.rules.quota || !this.canAlert()) return;
    const q = this.quota();
    const verdict = judge(share(now, perDay(this.pace), q.limit), s.rules.quota, this.standing().has('quota'), this.quotaWatch);
    const w = WORDING[s.lang];
    const count = (n: number): string => n.toLocaleString('en-US');
    if (verdict === 'raise' && this.raise('quota')) {
      this.ctx.waitUntil(this.notify(w.quota(q.percent, count(q.used), count(q.limit)), 'quota', null));
    } else if (verdict === 'settle' && this.settle('quota') && s.rules.recovered) {
      this.ctx.waitUntil(this.notify(w.quotaOk(s.rules.quota), 'quota_ok', null));
    }
  }

  /** Once an hour: traffic allowances that are nearly or fully used, and renewal dates coming up. */
  private checkPlans(): void {
    const s = this.settings();
    if ((!s.rules.traffic && !s.rules.expiry) || !this.canAlert()) return;
    const w = WORDING[s.lang];
    const now = nowSec();
    const usage = this.usage(true);
    const titles = this.serverTitles();
    for (const row of this.sql.exec<{ id: string; plan: string }>('SELECT id, plan FROM servers WHERE plan IS NOT NULL').toArray()) {
      const r = { id: row.id, name: titles.get(row.id) ?? row.id };
      const plan = JSON.parse(row.plan) as Plan;
      const u = usage.get(r.id);
      if (s.rules.traffic && plan.quota > 0 && u) {
        const used = counted(plan.mode, u.rx, u.tx);
        const share = (used / plan.quota) * 100;
        // Two marks: the warning level and the full allowance. A server already past both gets one message, not two.
        let crossed = false;
        for (const mark of [s.rules.traffic, 100]) {
          if (share >= mark && this.raise(`traffic:${mark}:${r.id}:${u.since}`)) crossed = true;
        }
        if (crossed) this.alert(w.traffic(r.name, Math.floor(share), bytesText(used), bytesText(plan.quota)), 'traffic', r.name);
      }
      if (s.rules.expiry && plan.expires) {
        const days = daysUntil(plan.expires, now, s.tz);
        if (days === 0 && this.raise(`expired:${r.id}:${plan.expires}`)) this.alert(w.expired(r.name, plan.expires), 'expired', r.name);
        else if (days > 0 && days <= s.rules.expiry && this.raise(`expiring:${r.id}:${plan.expires}`)) {
          this.alert(w.expiring(r.name, days, plan.expires), 'expiring', r.name);
        }
      }
    }
    // Alerts about cycles and dates long past only take up room.
    const stale = this.sql.exec<{ key: string }>('DELETE FROM alerts WHERE at < ? RETURNING key', now - 120 * 86400).toArray();
    for (const r of stale) this.standing().delete(r.key);
  }

  /**
   * Traffic each server has moved since its current cycle began. Reading the
   * hourly rows costs up to a few hundred row reads, so the answer is kept for
   * five minutes.
   */
  private usage(fresh = false): Map<string, Usage> {
    const now = nowSec();
    if (!fresh && this.usageCache && now - this.usageCache.at < 300) return this.usageCache.byId;
    const tz = this.settings().tz;
    const byId = new Map<string, Usage>();
    for (const r of this.sql.exec<{ id: string; plan: string }>('SELECT id, plan FROM servers WHERE plan IS NOT NULL').toArray()) {
      const plan = JSON.parse(r.plan) as Plan;
      const day = cycleDayOf(plan);
      if (day) byId.set(r.id, { rx: 0, tx: 0, since: cycleStart(now, day, tz) });
    }
    if (byId.size > 0) {
      const earliest = Math.min(...[...byId.values()].map((u) => u.since));
      const hoursEnd = this.hoursEnd();
      const add = (rows: DataRow[]): void => {
        for (const row of rows) {
          const data = JSON.parse(row.data) as Record<string, Point>;
          for (const [id, u] of byId) {
            const p = data[id];
            if (p && row.t >= u.since) {
              u.rx += p.rx;
              u.tx += p.tx;
            }
          }
        }
      };
      // What the hourly table covers comes from it, everything after from the minute table.
      add(this.sql.exec<DataRow>('SELECT t, data FROM hours WHERE t >= ? AND t < ?', earliest, hoursEnd).toArray());
      add(this.sql.exec<DataRow>('SELECT t, data FROM minutes WHERE t >= ?', Math.max(earliest, hoursEnd)).toArray());
    }
    this.usageCache = { at: now, byId };
    return byId;
  }

  /**
   * Bytes each server has moved in the last 24 hours and the last 30 days, as
   * [down, up], and since its billing cycle began when it has one. It reads a
   * couple of thousand rows, so the answer is kept for five minutes however
   * many dashboards ask.
   */
  private traffic(): Response {
    const now = nowSec();
    if (!this.trafficCache || now - this.trafficCache.at > 300) {
      type Totals = Record<string, [number, number]>;
      const day: Totals = {};
      const month: Totals = {};
      const calendar: Totals = {};
      // Each row is read once and added to every total whose period it falls in.
      const add = (rows: DataRow[], into: [Totals, number][]): void => {
        for (const row of rows) {
          const wanted = into.filter(([, from]) => row.t >= from);
          if (wanted.length === 0) continue;
          for (const [id, p] of Object.entries(JSON.parse(row.data) as Record<string, Point>)) {
            for (const [totals] of wanted) {
              const sum = (totals[id] ??= [0, 0]);
              sum[0] += p.rx;
              sum[1] += p.tx;
            }
          }
        }
      };
      const hoursEnd = this.hoursEnd();
      const thirtyDays = now - 30 * 86400;
      // The calendar month begins on the 1st in the panel's time zone, the way a provider's bill does.
      const monthStart = cycleStart(now, 1, this.settings().tz);
      const long: [Totals, number][] = [
        [month, thirtyDays],
        [calendar, monthStart],
      ];
      add(this.sql.exec<DataRow>('SELECT t, data FROM minutes WHERE t >= ?', now - 86400).toArray(), [[day, now - 86400]]);
      // What the hourly table covers comes from it, everything after from the minute table.
      add(this.sql.exec<DataRow>('SELECT t, data FROM hours WHERE t >= ? AND t < ?', Math.min(thirtyDays, monthStart), hoursEnd).toArray(), long);
      add(this.sql.exec<DataRow>('SELECT t, data FROM minutes WHERE t >= ?', hoursEnd).toArray(), long);
      this.trafficCache = { at: now, body: JSON.stringify({ day, month, calendar, cycle: Object.fromEntries(this.usage()) }) };
    }
    return new Response(this.trafficCache.body, { headers: JSON_HEADERS });
  }

  // ---------------------------------------------------------------- account

  /**
   * Confirms it is really the admin before a sensitive change: the password,
   * and a fresh authenticator code when `withCode` is set. Answers 403 rather
   * than 401, so the panel does not take a mistyped password for a lost session.
   */
  private async confirm(req: Request, body: Record<string, unknown>, withCode: boolean): Promise<void> {
    const key = 'ip:' + clientKey(req);
    this.guard(key);
    if (withCode) this.guard('2fa');
    const admin = this.admin();
    const password = typeof body.password === 'string' ? body.password.slice(0, 512) : '';
    if (!admin || !password || !verifyPassword(password, admin.pw_hash)) {
      this.recordFailure(key);
      throw new HttpError(403, 'wrong password or code');
    }
    if (!withCode) return this.clearFailures(key);
    const secret = await unseal(admin.totp_enc, this.env.APP_SECRET);
    const step = checkTotp(secret, str(body.code, 16).trim(), this.admin()?.totp_step ?? Number.MAX_SAFE_INTEGER);
    if (step === null) {
      this.recordFailure(key);
      this.recordFailure('2fa');
      throw new HttpError(403, 'wrong password or code');
    }
    this.sql.exec('UPDATE admin SET totp_step = ? WHERE id = 1', step);
    // Proving who you are wipes the slate, as signing in does.
    this.clearFailures(key);
    this.clearFailures('2fa');
  }

  private async changePassword(req: Request, sid: string): Promise<Response> {
    const body = await readJson(req);
    await this.confirm(req, body, true);
    const next = typeof body.next === 'string' ? body.next : '';
    const length = [...next].length;
    if (length < 12 || length > 128) throw new HttpError(400, 'password must be 12 to 128 characters');
    this.sql.exec('UPDATE admin SET pw_hash = ? WHERE id = 1', hashPassword(next));
    this.revokeOthers(sid);
    this.log('password', '', req);
    return json({ ok: true });
  }

  /** Step 1 of moving to a new authenticator: the password, in return for a new secret to enrol. */
  private async totpBegin(req: Request): Promise<Response> {
    const body = await readJson(req);
    await this.confirm(req, body, false);
    const secret = newTotpSecret();
    this.setMeta('pending_totp', JSON.stringify({ totp: await seal(secret, this.env.APP_SECRET), at: nowSec() }));
    return json({ secret, uri: totpUri(secret) });
  }

  /** Step 2: a code from the new authenticator, which then replaces the old one. */
  private async totpFinish(req: Request): Promise<Response> {
    const body = await readJson(req);
    const raw = this.meta('pending_totp');
    const pending = raw ? (JSON.parse(raw) as { totp: string; at: number }) : null;
    if (!pending || nowSec() - pending.at > PENDING_SETUP_TTL) throw new HttpError(409, 'start again');
    const secret = await unseal(pending.totp, this.env.APP_SECRET);
    const step = checkTotp(secret, str(body.code, 16).trim(), 0);
    if (step === null) throw new HttpError(400, 'wrong code');
    this.sql.exec('UPDATE admin SET totp_enc = ?, totp_step = ? WHERE id = 1', pending.totp, step);
    this.sql.exec("DELETE FROM meta WHERE k = 'pending_totp'");
    this.log('totp', '', req);
    return json({ ok: true });
  }

  private async newRecoveryCodes(req: Request): Promise<Response> {
    const body = await readJson(req);
    await this.confirm(req, body, true);
    const codes = Array.from({ length: RECOVERY_CODES }, newRecoveryCode);
    const hashes = await Promise.all(codes.map((c) => sha256hex(normalizeRecovery(c))));
    this.ctx.storage.transactionSync(() => {
      this.sql.exec('DELETE FROM recovery');
      for (const h of hashes) this.sql.exec('INSERT INTO recovery (hash) VALUES (?)', h);
    });
    this.log('recovery', '', req);
    return json({ recoveryCodes: codes });
  }

  private sessionList(sid: string): Response {
    const rows = this.sql
      .exec<{ id_hash: string; created_at: number; expires_at: number; ua: string | null; who: string | null }>(
        'SELECT id_hash, created_at, expires_at, ua, who FROM sessions WHERE expires_at > ? ORDER BY created_at DESC',
        nowSec(),
      )
      .toArray();
    return json({
      sessions: rows.map((r) => ({
        id: r.id_hash.slice(0, 12),
        createdAt: r.created_at,
        expiresAt: r.expires_at,
        agent: r.ua ?? '',
        from: r.who ?? '',
        current: r.id_hash === sid,
      })),
    });
  }

  /** Signs out every session but the one making the request. */
  private revokeOthers(sid: string): void {
    this.sql.exec('DELETE FROM sessions WHERE id_hash <> ?', sid);
    for (const ws of this.ctx.getWebSockets('browser')) {
      const meta = ws.deserializeAttachment() as Attachment | null;
      if (meta?.k === 'browser' && meta.sid !== sid) dismiss(ws, 'signed out');
    }
  }

  // ------------------------------------------------------------------- log

  /** Notes something the admin, or the panel on the admin's behalf, has done. */
  private log(kind: string, detail = '', req?: Request): void {
    this.sql.exec('INSERT INTO audit (at, kind, detail, who) VALUES (?, ?, ?, ?)', nowSec(), kind, detail.slice(0, 200), req ? clientKey(req) : '');
  }

  /** The log a page at a time, the newest first. A page past the end is the last one. */
  private auditList(url: URL): Response {
    const total = this.sql.exec<{ n: number }>('SELECT COUNT(*) AS n FROM audit').one().n;
    const pages = Math.max(1, Math.ceil(total / LOG_PAGE));
    const asked = Number(url.searchParams.get('page') ?? 1);
    const page = Number.isInteger(asked) ? Math.min(Math.max(asked, 1), pages) : 1;
    const rows = this.sql.exec('SELECT id, at, kind, detail, who FROM audit ORDER BY id DESC LIMIT ? OFFSET ?', LOG_PAGE, (page - 1) * LOG_PAGE).toArray();
    return json({ entries: rows, total, page, pages });
  }

  // ----------------------------------------------------------------- backup

  /**
   * Everything needed to rebuild the panel elsewhere: the servers with their
   * token hashes, so agents keep working, and the settings. The admin account
   * and the history are left out. The file holds the bot token in clear.
   */
  private async exportBackup(req: Request): Promise<Response> {
    const s = this.settings();
    const telegram = s.telegram ? { chat: s.telegram.chat, token: await unseal(s.telegram.token, this.env.APP_SECRET) } : null;
    const servers = this.sql.exec(`SELECT id, name, grp, token_hash, created_at, info, geo, plan FROM servers ${IN_ORDER}`).toArray();
    this.log('backup_export', `${servers.length} servers`, req);
    return json({ format: 'radar-prism-backup', version: 1, exportedAt: nowSec(), settings: { ...s, telegram }, servers }, 200, {
      'Content-Disposition': 'attachment; filename="radar-prism-backup.json"',
    });
  }

  /** Replaces the servers and settings with a backup's. Needs the password, since it cannot be undone. */
  private async importBackup(req: Request): Promise<Response> {
    const body = await readJson(req, 2_000_000);
    await this.confirm(req, body, false);
    const backup = body.backup as Record<string, unknown> | undefined;
    if (!backup || backup.format !== 'radar-prism-backup' || backup.version !== 1 || !Array.isArray(backup.servers)) {
      throw new HttpError(400, 'not a backup file');
    }
    if (backup.servers.length > MAX_SERVERS) throw new HttpError(400, 'too many servers in the backup');

    const rows: (string | number | null)[][] = [];
    for (const raw of backup.servers as Record<string, unknown>[]) {
      const id = str(raw?.id, 12);
      const hash = str(raw?.token_hash, 64);
      const name = str(raw?.name, 64).trim();
      if (!/^[0-9a-f]{12}$/.test(id) || !/^[0-9a-f]{64}$/.test(hash) || !name) throw new HttpError(400, 'not a backup file');
      const parse = (v: unknown): unknown => {
        try {
          return typeof v === 'string' ? JSON.parse(v) : null;
        } catch {
          return null;
        }
      };
      const geo = parseGeo(parse(raw.geo), true);
      const storedGeo = parse(raw.geo) as { manual?: boolean } | null;
      const plan = parsePlan(parse(raw.plan));
      const info = parse(raw.info);
      rows.push([
        id,
        name,
        str(raw.grp, 32).trim(),
        hash,
        typeof raw.created_at === 'number' ? Math.round(raw.created_at) : nowSec(),
        info ? JSON.stringify(parseHost(info as Record<string, unknown>)) : null,
        geo ? JSON.stringify({ ...geo, manual: storedGeo?.manual === true }) : null,
        plan ? JSON.stringify(plan) : null,
      ]);
    }

    let merged: ReturnType<typeof mergeSettings>;
    try {
      merged = mergeSettings(withDefaults(null), (backup.settings ?? {}) as Record<string, unknown>);
    } catch (e) {
      throw new HttpError(400, e instanceof Error ? e.message : 'not a backup file');
    }

    this.ctx.storage.transactionSync(() => {
      this.sql.exec('DELETE FROM servers');
      // A backup lists the servers in the order they were shown in, and that order is put back with them.
      rows.forEach((r, i) => {
        this.sql.exec('INSERT INTO servers (id, name, grp, token_hash, created_at, info, geo, plan, pos) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)', ...r, i);
      });
      this.sql.exec('DELETE FROM alerts');
    });
    this.alertKeys = null;
    await this.storeSettings(merged.next, merged.token);
    // Every agent reconnects and is checked against the restored tokens.
    for (const ws of this.ctx.getWebSockets('agent')) hangUp(ws, 'the panel was restored from a backup');
    this.latest.clear();
    this.recent.clear();
    this.acc.clear();
    this.totals.clear();
    this.log('backup_import', `${rows.length} servers`, req);
    this.broadcast({ type: 'servers', servers: this.serverList() });
    return json({ ok: true, servers: rows.length });
  }

  // ------------------------------------------------------------ public page

  /**
   * The servers as visitors get them. Everything a visitor is sent goes
   * through public.ts, which leaves out what the admin has not chosen to show.
   */
  private publicList(): unknown[] {
    const shown = this.settings().publicPage;
    return this.sql
      .exec<ServerRow>(`SELECT id, name, grp, last_seen, info, geo, plan, addr FROM servers ${IN_ORDER}`)
      .toArray()
      .map((r) =>
        serverForVisitors(
          {
            id: r.id,
            name: r.name,
            group: r.grp,
            lastSeen: r.last_seen,
            online: this.online(r.id),
            host: r.info ? (JSON.parse(r.info) as Host) : null,
            geo: r.geo ? (JSON.parse(r.geo) as Geo) : null,
            plan: r.plan ? (JSON.parse(r.plan) as Plan) : null,
            usage: r.plan ? (this.usage().get(r.id) ?? null) : null,
            addr: r.addr ?? '',
          },
          shown,
        ),
      );
  }

  private publicConnect(): Response {
    const shown = this.settings().publicPage;
    if (shown.at === 'off') throw new HttpError(403, 'the public page is off');
    if (this.ctx.getWebSockets('public').length >= MAX_PUBLIC) throw new HttpError(503, 'too many open dashboards');
    const pair = new WebSocketPair();
    this.ctx.acceptWebSocket(pair[1], ['public']);
    pair[1].serializeAttachment({ k: 'public' } satisfies Attachment);
    const latest = Object.fromEntries([...this.latest].map(([id, s]) => [id, sampleForVisitors(s, shown)]));
    pair[1].send(JSON.stringify({ type: 'init', now: Date.now(), servers: this.publicList(), latest }));
    return new Response(null, { status: 101, webSocket: pair[0] });
  }

  /**
   * What the public pages ask for besides their live connection: the last few
   * minutes for the charts to start from, stored history for a server's page,
   * and traffic totals. The last two are given only when the admin shows them,
   * and each answer is kept for a while, because anyone may ask as often as
   * they like and the asking must not cost a pass over the tables each time.
   */
  private publicRead(what: string, url: URL): Response {
    const shown = this.settings().publicPage;
    if (shown.at === 'off') throw new HttpError(403, 'the public page is off');
    const now = nowSec();
    if (what === 'recent') {
      // The sixth figure of a row is the memory in use as an amount, which is a size.
      if (shown.sizes) return json(Object.fromEntries(this.recent));
      const sizeless = (row: number[]): number[] => (row.length > 6 ? [...row.slice(0, 5), 0, ...row.slice(6)] : row.slice(0, 5));
      return json(Object.fromEntries([...this.recent].map(([id, rows]) => [id, rows.map(sizeless)])));
    }

    if (what === 'history') {
      if (!shown.server) throw new HttpError(403, 'not shown');
      const name = url.searchParams.get('range') ?? '1h';
      const range = RANGES[name];
      if (!range) throw new HttpError(400, 'range must be one of ' + Object.keys(RANGES).join(', '));
      const kept = this.publicHistory.get(name);
      // A visitor cannot make the panel work a range out more often than the admin can: the cut-down copy lasts as long as what it is cut from.
      if (kept && now - kept.at < (range.table === 'minutes' ? 55 : range.step > 3600 ? longAge(range.step) : 600)) return new Response(kept.body, { headers: JSON_HEADERS });
      // Only the servers there are now: one that was deleted has no page to draw its past on.
      const listed = new Set(this.sql.exec<{ id: string }>('SELECT id FROM servers').toArray().map((r) => r.id));
      const cut = (t: number, all: Record<string, Point>): { t: number; d: Record<string, unknown> } => {
        const d: Record<string, unknown> = {};
        for (const [id, point] of Object.entries(all)) {
          if (listed.has(id)) d[id] = pointForVisitors(point, this.latest.get(id)?.memTotal ?? 0, shown);
        }
        return { t, d };
      };
      const points =
        range.step > 3600
          ? (JSON.parse(this.long(name, range)) as { points: { t: number; d: Record<string, Point> }[] }).points.map((p) => cut(p.t, p.d))
          : this.sql
              .exec<DataRow>(`SELECT t, data FROM ${range.table} WHERE t >= ? ORDER BY t`, now - range.seconds)
              .toArray()
              .map((row) => cut(row.t, JSON.parse(row.data) as Record<string, Point>));
      const body = JSON.stringify({ step: range.step, points });
      this.publicHistory.set(name, { at: now, body });
      return new Response(body, { headers: JSON_HEADERS });
    }

    if (what === 'traffic') {
      if (!shown.traffic && !shown.plan) throw new HttpError(403, 'not shown');
      this.traffic();
      const all = this.trafficCache!;
      if (!this.publicTraffic || this.publicTraffic.at !== all.at) {
        const full = JSON.parse(all.body) as Record<'day' | 'month' | 'calendar' | 'cycle', unknown>;
        // The totals go with "traffic"; what a server has used of its own billing cycle goes with its plan.
        const body = JSON.stringify({
          day: shown.traffic ? full.day : {},
          month: shown.traffic ? full.month : {},
          calendar: shown.traffic ? full.calendar : {},
          cycle: shown.plan ? full.cycle : {},
        });
        this.publicTraffic = { at: all.at, body };
      }
      return new Response(this.publicTraffic.body, { headers: JSON_HEADERS });
    }
    throw new HttpError(404, 'not found');
  }

  private broadcastPublic(build: () => unknown): void {
    const sockets = this.ctx.getWebSockets('public');
    if (sockets.length === 0) return;
    const data = JSON.stringify(build());
    for (const ws of sockets) {
      try {
        ws.send(data);
      } catch {
        // the socket is already gone
      }
    }
  }

  // ------------------------------------------------------------------- meta

  private meta(k: string): string | null {
    return this.sql.exec<{ v: string }>('SELECT v FROM meta WHERE k = ?', k).toArray()[0]?.v ?? null;
  }

  private setMeta(k: string, v: string): void {
    this.sql.exec('INSERT OR REPLACE INTO meta (k, v) VALUES (?, ?)', k, v);
  }
}

/** Closes a socket from this side. A socket that is already closing stays listed for a moment and is left alone. */
function hangUp(ws: WebSocket, reason: string): void {
  if (ws.readyState !== 1 /* open */) return;
  try {
    ws.close(4003, reason);
  } catch {
    // already closed
  }
}

/**
 * Ends a dashboard connection. The reason is sent as a message first: the
 * close handshake can take seconds to reach the page, a message is immediate.
 */
function dismiss(ws: WebSocket, reason: string): void {
  try {
    ws.send(JSON.stringify({ type: 'bye', reason }));
    ws.close(4001, reason);
  } catch {
    // the socket is already gone
  }
}
