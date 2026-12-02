// End-to-end check against a local workerd with a fresh database:
// first-run setup, sign-in rules, server management, a real agent process,
// the live stream and stored history.
//
//   pnpm build:agent && pnpm test          (add -- --long to also wait for a minute rollover)
//
// With --selfhost the same checks run against the panel as it is on a server
// of one's own: workerd alone, serving dist/selfhost.
//   pnpm build && pnpm build:selfhost && pnpm test:selfhost
import { execFileSync, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as OTPAuth from 'otpauth';
import { KEY_LINE, verify } from '../../scripts/signing.mjs';

const workerDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const root = resolve(workerDir, '..');
// Set PRISM_E2E_PORT when something else, such as an install test, already has the usual port.
const PORT = Number(process.env.PRISM_E2E_PORT ?? 8799);
const ORIGIN = `http://127.0.0.1:${PORT}`;
const LONG = process.argv.includes('--long');
const SELFHOST = process.argv.includes('--selfhost');
const selfhostDir = join(root, 'dist', 'selfhost');
// A small daily allowance, so that the warning about it can be seen going out. Needs --long, and adds some six minutes:
//   PRISM_E2E_QUOTA=200 node test/e2e.mjs --long
const QUOTA = Number(process.env.PRISM_E2E_QUOTA ?? 0);
const PASSWORD = 'correct horse battery staple';

const os = { win32: 'windows', darwin: 'darwin', linux: 'linux' }[process.platform];
const arch = { x64: 'amd64', arm64: 'arm64' }[process.arch];
const agentBin = join(root, 'dist', `prism-agent-${os}-${arch}${os === 'windows' ? '.exe' : ''}`);
if (!existsSync(agentBin)) {
  console.error(`Missing ${agentBin}. Run "pnpm build:agent" first.`);
  process.exit(1);
}
if (SELFHOST && !existsSync(join(selfhostDir, 'panel.js'))) {
  console.error(`Missing ${selfhostDir}. Run "pnpm build && pnpm build:selfhost" first.`);
  process.exit(1);
}
// On a server of one's own the two secrets come from the environment; locally, wrangler reads them from .dev.vars.
const setupToken = SELFHOST
  ? randomBytes(32).toString('base64url')
  : existsSync(join(workerDir, '.dev.vars')) && /^SETUP_TOKEN=(.+)$/m.exec(readFileSync(join(workerDir, '.dev.vars'), 'utf8'))?.[1]?.trim();
if (!setupToken) {
  console.error('worker/.dev.vars has no SETUP_TOKEN');
  process.exit(1);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const children = [];
let failures = 0;
let passes = 0;

function check(name, ok, detail) {
  if (ok) {
    passes++;
    console.log(`  ok    ${name}`);
  } else {
    failures++;
    console.log(`  FAIL  ${name}${detail === undefined ? '' : '  ->  ' + JSON.stringify(detail)}`);
  }
}

function killTree(child) {
  if (child.exitCode !== null || child.pid === undefined) return;
  try {
    if (process.platform === 'win32') execFileSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
    else child.kill('SIGTERM');
  } catch {
    // already gone
  }
}

let cookie = '';
// The address the reverse proxy would report for this client, when the panel is on a server of one's own.
const PROXIED = '198.51.100.7';

async function api(method, path, body, { auth = true, origin = ORIGIN, from = PROXIED, claim } = {}) {
  const headers = { Origin: origin };
  if (SELFHOST) headers['X-Forwarded-For'] = from;
  if (claim) headers['CF-Connecting-IP'] = claim;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (auth && cookie) headers.Cookie = cookie;
  const res = await fetch(ORIGIN + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  let data = null;
  try {
    data = await res.json();
  } catch {
    // not JSON
  }
  return { status: res.status, data, setCookie: res.headers.getSetCookie()[0] ?? '', retryAfter: res.headers.get('Retry-After') };
}

/** Performs a WebSocket handshake by hand and reports the HTTP status. */
function handshake(path, headers) {
  return new Promise((resolvePromise, reject) => {
    const req = http.request(ORIGIN + path, {
      headers: {
        Connection: 'Upgrade',
        Upgrade: 'websocket',
        'Sec-WebSocket-Version': '13',
        'Sec-WebSocket-Key': Buffer.from('0123456789abcdef').toString('base64'),
        ...headers,
      },
    });
    req.on('response', (res) => {
      res.resume();
      resolvePromise(res.statusCode);
    });
    req.on('upgrade', (res, socket) => {
      socket.destroy();
      resolvePromise(res.statusCode);
    });
    req.on('error', reject);
    req.end();
  });
}

function openDashboard() {
  const ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws`, { headers: { Cookie: cookie, Origin: ORIGIN } });
  const messages = [];
  ws.addEventListener('message', (e) => messages.push(JSON.parse(e.data)));
  const waitFor = async (pred, ms, from = 0) => {
    const deadline = Date.now() + ms;
    while (Date.now() < deadline) {
      const hit = messages.slice(from).find(pred);
      if (hit) return hit;
      await sleep(50);
    }
    return null;
  };
  return { ws, messages, waitFor };
}

const totp = (secret, offsetMs = 0) =>
  new OTPAuth.TOTP({ secret: OTPAuth.Secret.fromBase32(secret) }).generate({ timestamp: Date.now() + offsetMs });
const wrongCode = (code) => String((Number(code) + 1) % 1_000_000).padStart(6, '0');

/** The panel as it runs on a server of one's own: workerd, the built dist/selfhost and two secrets in the environment. */
function startSelfHosted(state, feeds) {
  const wranglerPackage = createRequire(join(workerDir, 'package.json')).resolve('wrangler/package.json');
  const workerd = createRequire(wranglerPackage)('workerd').default;
  // As shipped, the panel may only connect to public addresses. The webhook these checks listen on is on this machine.
  const shipped = readFileSync(join(selfhostDir, 'config.capnp'), 'utf8');
  const allowed = shipped.replace('allow = ["public"]', 'allow = ["public", "local"]');
  if (allowed === shipped) throw new Error('config.capnp no longer limits the panel to public addresses the way this test expects');
  writeFileSync(join(selfhostDir, 'config.e2e.capnp'), allowed);
  return spawn(workerd, ['serve', '--experimental', 'config.e2e.capnp', '-s', `http=127.0.0.1:${PORT}`, '-d', `data=${state}`], {
    cwd: selfhostDir,
    env: { ...process.env, SETUP_TOKEN: setupToken, APP_SECRET: randomBytes(32).toString('base64'), CVE_FEEDS: feeds },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

async function main() {
  const state = mkdtempSync(join(tmpdir(), 'radar-prism-e2e-'));

  // One small server on this machine stands in for everything the panel reaches out to:
  // the webhook that alerts are sent to, and the three sources the CVE page reads.
  const hooked = [];
  const cveSources = { radar: { items: [] }, nvd: [], nvdById: [], kev: [], asked: { radar: 0, nvd: 0, kev: 0 }, nvdQueries: [], version: 1 };
  const hook = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const source = /^\/cve\/(radar|nvd|kev)$/.exec(url.pathname)?.[1];
    if (source) {
      cveSources.asked[source]++;
      const tag = `"v${cveSources.version}"`;
      if (source !== 'nvd' && req.headers['if-none-match'] === tag) return res.writeHead(304).end();
      // The NVD is asked two ways: for everything in a period, and for one CVE by name.
      const named = url.searchParams.get('cveId');
      if (source === 'nvd' && !named) cveSources.nvdQueries.push(url.search);
      const nvd = named ? cveSources.nvdById.filter((c) => c.id === named) : cveSources.nvd;
      const body =
        source === 'radar'
          ? cveSources.radar
          : source === 'nvd'
            ? { resultsPerPage: nvd.length, startIndex: 0, totalResults: nvd.length, vulnerabilities: nvd.map((cve) => ({ cve })) }
            : { title: 'CISA Catalog of Known Exploited Vulnerabilities', vulnerabilities: cveSources.kev };
      return res.writeHead(200, { 'Content-Type': 'application/json', ETag: tag }).end(JSON.stringify(body));
    }
    let body = '';
    req.on('data', (d) => (body += d));
    req.on('end', () => {
      hooked.push(JSON.parse(body));
      res.end('ok');
    });
  });
  await new Promise((done) => hook.listen(0, '127.0.0.1', done));
  const hookUrl = `http://127.0.0.1:${hook.address().port}/hook`;
  const feeds = JSON.stringify(Object.fromEntries(['radar', 'nvd', 'kev'].map((s) => [s, `http://127.0.0.1:${hook.address().port}/cve/${s}`])));

  const wrangler = SELFHOST
    ? startSelfHosted(state, feeds)
    : spawn(
        process.execPath,
        [join(workerDir, 'node_modules', 'wrangler', 'bin', 'wrangler.js'), 'dev', '--port', String(PORT), '--ip', '127.0.0.1', '--persist-to', state, '--var', `CVE_FEEDS:${feeds}`, ...(QUOTA ? ['--var', `QUOTA_REQUESTS:${QUOTA}`] : [])],
        { cwd: workerDir, env: { ...process.env, WRANGLER_SEND_METRICS: 'false', CI: '1' }, stdio: ['ignore', 'pipe', 'pipe'] },
      );
  children.push(wrangler);
  let workerLog = '';
  wrangler.stdout.on('data', (d) => (workerLog += d));
  wrangler.stderr.on('data', (d) => (workerLog += d));

  try {
    let ready = false;
    for (let i = 0; i < 240 && !ready && wrangler.exitCode === null; i++) {
      try {
        ready = (await fetch(ORIGIN + '/api/state')).ok;
      } catch {
        await sleep(250);
      }
    }
    if (!ready) throw new Error('the local Worker did not start:\n' + workerLog);

    console.log('first-run setup');
    let r = await api('GET', '/api/state');
    check('fresh install asks for setup', r.data?.setup === true && r.data?.authed === false, r.data);
    check('and says whether it runs on Cloudflare or on a server of its own', r.data?.selfHosted === SELFHOST, r.data);
    const page = await fetch(ORIGIN + '/');
    check(
      'the panel page is served with a content security policy',
      page.status === 200 && page.headers.get('Content-Type')?.startsWith('text/html') && page.headers.get('Content-Security-Policy')?.includes("default-src 'self'"),
      [page.status, page.headers.get('Content-Security-Policy')],
    );
    const deep = await fetch(ORIGIN + '/s/0123456789ab', { headers: { 'Sec-Fetch-Mode': 'navigate' } });
    check("the panel's own routes fall back to the page", deep.status === 200 && (await deep.text()).includes('<div id="root">'), deep.status);
    r = await api('GET', '/api/nothing-here');
    check('unknown API path needs a session', r.status === 401, r.status);
    r = await api('POST', '/api/login', { password: 'x', code: '000000' }, { origin: 'https://evil.example' });
    check('cross-origin POST is refused', r.status === 403, r.status);
    r = await api('POST', '/api/login', { password: PASSWORD, code: '000000' });
    check('login before setup is refused', r.status === 409, r.status);
    r = await api('POST', '/api/login', { password: 'x'.repeat(20_000), code: '000000' });
    check('oversized body is refused', r.status === 413, r.status);
    const stream = new ReadableStream({
      start(c) {
        for (let i = 0; i < 40; i++) c.enqueue(new TextEncoder().encode('x'.repeat(1024)));
        c.close();
      },
    });
    const streamed = await fetch(ORIGIN + '/api/login', {
      method: 'POST',
      headers: { Origin: ORIGIN, 'Content-Type': 'application/json' },
      body: stream,
      duplex: 'half',
    });
    check('oversized body without a declared length is refused', streamed.status === 413, streamed.status);
    r = await api('POST', '/api/setup/begin', { token: 'not-the-token', password: PASSWORD });
    check('wrong setup token is refused', r.status === 403, r.status);
    r = await api('POST', '/api/setup/begin', { token: setupToken, password: 'short' });
    check('short password is refused', r.status === 400, r.status);
    r = await api('POST', '/api/setup/begin', { token: setupToken, password: PASSWORD });
    let secret = r.data?.secret;
    check('setup returns an authenticator secret', r.status === 200 && /^[A-Z2-7]{32}$/.test(secret ?? '') && r.data.uri.startsWith('otpauth://totp/'), r);
    const setupCode = totp(secret);
    let usedCode = setupCode;
    r = await api('POST', '/api/setup/finish', { token: setupToken, code: wrongCode(setupCode) });
    check('wrong authenticator code is refused', r.status === 400, r.status);
    r = await api('POST', '/api/setup/finish', { token: setupToken, code: setupCode });
    const recovery = r.data?.recoveryCodes ?? [];
    check('setup completes and signs in', r.status === 200 && recovery.length === 10 && recovery.every((c) => /^([0-9A-Z]{4}-){3}[0-9A-Z]{4}$/.test(c)), r.data);
    check(
      'session cookie is HttpOnly, Secure, SameSite=Strict, host-bound',
      /^__Host-prism=[\w-]{43}; Path=\/; HttpOnly; Secure; SameSite=Strict; Max-Age=\d+$/.test(r.setCookie),
      r.setCookie,
    );
    cookie = r.setCookie.split(';')[0];
    r = await api('POST', '/api/setup/begin', { token: setupToken, password: PASSWORD });
    check('setup cannot run twice', r.status === 409, r.status);
    r = await api('GET', '/api/state');
    check('state reports signed in', r.data?.setup === false && r.data?.authed === true, r.data);

    console.log('servers and agent');
    r = await api('GET', '/api/servers', undefined, { auth: false });
    check('server list needs a session', r.status === 401, r.status);
    r = await api('GET', '/api/recent', undefined, { auth: false });
    check('recent readings need a session', r.status === 401, r.status);
    r = await api('GET', '/api/servers');
    check('server list starts empty', r.status === 200 && r.data.servers.length === 0, r.data);
    r = await api('POST', '/api/servers', { name: '   ' });
    check('blank server name is refused', r.status === 400, r.status);
    r = await api('POST', '/api/servers', { name: 'test box', group: '  staging  ' });
    const { id, token } = r.data ?? {};
    check('a new server keeps its category, trimmed', r.data?.group === 'staging', r.data);
    check('creating a server returns a token', r.status === 201 && /^[0-9a-f]{12}\.[\w-]{43}$/.test(token ?? ''), r.data);

    {
      // What a server is given to install the agent with. Asked for without a session, as a server asks.
      const got = async (path) => {
        const res = await fetch(ORIGIN + path);
        return { status: res.status, body: Buffer.from(await res.arrayBuffer()) };
      };
      const installer = await got('/agent/install.sh');
      const signature = await got('/agent/install.sh.sig');
      const releaseKey = (await got('/agent/release.pub')).body.toString().trim();
      check(
        'the installer is handed out with its signature, and the key the panel shows checks it',
        installer.status === 200 && signature.status === 200 && KEY_LINE.test(releaseKey) && verify(installer.body, signature.body, releaseKey),
        [installer.status, signature.status, releaseKey.slice(0, 40)],
      );
      check('an installer with one byte more does not pass', !verify(Buffer.concat([installer.body, Buffer.from('\n')]), signature.body, releaseKey));
      const moved = (await got('/install.sh')).body.toString();
      check('the address the installer used to be at only says where it went', moved.includes('nothing was changed on this machine') && !moved.includes('systemctl'), moved.slice(0, 60));
      const missing = (await got('/agent/release.key')).body.toString().trim();
      check('an address that holds no key does not read as one', !KEY_LINE.test(missing), missing.slice(0, 40));
    }

    check('agent socket refuses a malformed token', (await handshake('/agent/ws', { Authorization: 'Bearer nope' })) === 401);
    check('agent socket refuses a wrong token', (await handshake('/agent/ws', { Authorization: `Bearer ${id}.${'A'.repeat(43)}` })) === 401);
    const spoofed = await handshake('/agent/ws', { Authorization: `Bearer ${token}`, 'X-Prism-Geo': JSON.stringify({ lat: 12.34, lon: 56.78, country: 'ZZ', city: 'Nowhere' }) });
    r = await api('GET', '/api/servers');
    check('a location sent by the client itself is ignored', spoofed === 101 && r.data.servers[0].geo?.city !== 'Nowhere', r.data.servers[0].geo);
    if (SELFHOST) {
      // On a server of its own the panel finds an agent's country itself: from the table of addresses in its image,
      // or from Cloudflare's word when the panel sits behind Cloudflare's proxy or a tunnel.
      const placedFrom = async (headers) => {
        const status = await handshake('/agent/ws', { Authorization: `Bearer ${token}`, ...headers });
        return { status, geo: (await api('GET', '/api/servers')).data.servers[0].geo };
      };
      let at = await placedFrom({});
      check('an agent whose address is not known is given no country', at.status === 101 && at.geo === null, at.geo);
      at = await placedFrom({ 'X-Forwarded-For': '8.8.8.8' });
      check(
        'an agent is placed in the country its address is in, at the point that stands for that country',
        at.status === 101 && at.geo?.country === 'US' && at.geo.manual === false && at.geo.city === '' && at.geo.lat === 32.78 && at.geo.lon === -96.8,
        at.geo,
      );
      at = await placedFrom({ 'X-Forwarded-For': '2a01:4f8::1' });
      check('an IPv6 address is looked up too', at.geo?.country === 'DE', at.geo);
      at = await placedFrom({ 'X-Forwarded-For': '203.0.113.9, 8.8.8.8' });
      check('the address looked up is the one the proxy saw, not one written ahead of it', at.geo?.country === 'US', at.geo);
      at = await placedFrom({ 'X-Forwarded-For': '8.8.8.8', 'CF-IPCountry': 'JP' });
      check('the country Cloudflare names comes before the table', at.geo?.country === 'JP' && at.geo.lat === 35.68, at.geo);
      at = await placedFrom({ 'X-Forwarded-For': '8.8.8.8', 'CF-IPCountry': 'XX' });
      check('unless Cloudflare does not know it', at.geo?.country === 'US', at.geo);
      at = await placedFrom({ 'X-Forwarded-For': '192.168.1.20' });
      check('an address on a private network is not looked up, and the server keeps the place it had', at.status === 101 && at.geo?.country === 'US', at.geo);
    }
    check('dashboard socket needs a session', (await handshake('/ws', { Origin: ORIGIN })) === 401);
    check('dashboard socket refuses another origin', (await handshake('/ws', { Origin: 'https://evil.example', Cookie: cookie })) === 403);

    let agentLog = '';
    const agent = spawn(agentBin, ['-interval', '1s'], {
      // Two latency targets set on the agent's side: the panel itself, and a port nothing listens on.
      env: { ...process.env, PRISM_SERVER: ORIGIN, PRISM_TOKEN: token, PRISM_PING: `panel=127.0.0.1:${PORT},dead=127.0.0.1:9` },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    children.push(agent);
    agent.stderr.on('data', (d) => (agentLog += d));
    await sleep(2500);

    const dash = openDashboard();
    const init = await dash.waitFor((m) => m.type === 'init', 5000);
    const listed = init?.servers?.[0];
    check('dashboard receives the server, online, with host details', listed?.id === id && listed.online === true && listed.host?.cores > 0 && listed.host.os === os, init?.servers ?? agentLog);
    await sleep(3500);
    const samples = dash.messages.filter((m) => m.type === 'sample' && m.id === id);
    check('live samples arrive about once a second', samples.length >= 3 && samples.length <= 5, samples.length);
    const s = samples.at(-1)?.s ?? {};
    console.log('        latest sample:', JSON.stringify(s));
    check('sample has a sane CPU reading', s.cpu >= 0 && s.cpu <= 100, s.cpu);
    check('sample has sane memory figures', s.memTotal > 256 * 2 ** 20 && s.memUsed > 0 && s.memUsed <= s.memTotal, [s.memUsed, s.memTotal]);
    check('sample has sane disk figures', s.diskTotal > 2 ** 30 && s.diskUsed > 0 && s.diskUsed <= s.diskTotal, [s.diskUsed, s.diskTotal]);
    check('sample has network totals and a boot time', s.rxTotal > 0 && s.txTotal > 0 && s.boot > 1_500_000_000 && s.procs > 0, s);
    check('sample is stamped by the hub clock', Math.abs(s.t - Date.now()) < 5000, s.t);
    check(
      'sample says how fast packets went, and how fast the disks read and wrote where the agent can tell',
      Array.isArray(s.pk) && s.pk.length === 2 && s.pk.every((v) => Number.isFinite(v) && v >= 0) && (s.io === undefined || (s.io.length === 4 && s.io.every((v) => Number.isFinite(v) && v >= 0))),
      { pk: s.pk, io: s.io },
    );
    check(
      'sample carries the latency of the targets set on the agent',
      s.ping?.length === 2 && s.ping[0][0] === 'panel' && s.ping[0][1] >= 0 && s.ping[0][1] < 3000 && s.ping[1][0] === 'dead' && s.ping[1][1] === -1,
      s.ping,
    );

    r = await api('GET', '/api/recent');
    const rows = r.data?.[id] ?? [];
    check(
      'recent readings are kept for new dashboards',
      rows.length >= 3 && rows.every((row) => row.length === 12 && row.every(Number.isFinite)) && Math.abs(rows.at(-1)[0] - Date.now()) < 5000,
      rows.slice(-2),
    );
    r = await api('GET', '/api/nothing-here');
    check('unknown API path is 404 when signed in', r.status === 404, r.status);
    r = await api('PATCH', `/api/servers/${id}`, { name: 'renamed box' });
    const renamed = await dash.waitFor((m) => m.type === 'servers' && m.servers[0]?.name === 'renamed box', 3000);
    check('renaming a server reaches the dashboard and keeps its category', r.status === 200 && renamed?.servers[0].group === 'staging', renamed?.servers);
    r = await api('PATCH', `/api/servers/${id}`, { group: 'production' });
    const moved = await dash.waitFor((m) => m.type === 'servers' && m.servers[0]?.group === 'production', 3000);
    check('moving a server to another category keeps its name', r.status === 200 && moved?.servers[0].name === 'renamed box', moved?.servers);
    r = await api('PATCH', `/api/servers/${id}`, {});
    check('an empty change is refused', r.status === 400, r.status);
    r = await api('PATCH', `/api/servers/${id}`, { place: { lat: 35.6895, lon: 139.6917, country: 'jp', city: 'Tokyo' } });
    const placed = await dash.waitFor((m) => m.type === 'servers' && m.servers[0]?.geo?.manual === true, 3000);
    check(
      'a server can be placed by hand',
      r.status === 200 && placed?.servers[0].geo.lat === 35.69 && placed.servers[0].geo.country === 'JP' && placed.servers[0].geo.city === 'Tokyo',
      placed?.servers[0]?.geo,
    );
    r = await api('PATCH', `/api/servers/${id}`, { place: { lat: 123, lon: 0 } });
    check('an impossible place is refused', r.status === 400, r.status);

    const countBefore = (await api('GET', '/api/servers')).data.servers.length;
    r = await api('POST', '/api/servers', { name: 'placed at birth', place: { lat: 1.35, lon: 103.82, country: 'SG', city: 'Singapore' } });
    const born = (await api('GET', '/api/servers')).data.servers.find((s) => s.id === r.data?.id);
    check('a server can be given a place when it is added', r.status === 201 && born?.geo?.manual === true && born.geo.country === 'SG' && born.geo.city === 'Singapore', born?.geo);
    r = await api('POST', '/api/servers', { name: 'nowhere', place: { lat: 123, lon: 0 } });
    const countAfter = (await api('GET', '/api/servers')).data.servers.length;
    check('adding one with an impossible place is refused and adds nothing', r.status === 400 && countAfter === countBefore + 1, `${r.status}, ${countBefore} -> ${countAfter}`);
    if (born) await api('DELETE', `/api/servers/${born.id}`);
    r = await api('POST', '/api/servers', { name: 'on a plan', plan: { quota: 500 * 2 ** 30, note: 'yearly' } });
    const planned = (await api('GET', '/api/servers')).data.servers.find((s) => s.id === r.data?.id);
    check('a server can be given a traffic allowance when it is added', r.status === 201 && planned?.plan?.quota === 500 * 2 ** 30 && planned.plan.note === 'yearly', planned?.plan);
    check('an allowance with no reset day is counted from the 1st of the month', planned?.plan?.cycleDay === 0 && planned.usage?.since > 0 && planned.usage.rx === 0, planned?.usage);
    r = await api('POST', '/api/servers', { name: 'on an impossible plan', plan: { quota: -1 } });
    const countPlanned = (await api('GET', '/api/servers')).data.servers.length;
    check('adding one with an impossible plan is refused and adds nothing', r.status === 400 && countPlanned === countBefore + 1, `${r.status}, ${countBefore} -> ${countPlanned}`);
    if (planned) await api('DELETE', `/api/servers/${planned.id}`);


    console.log('admin area');
    r = await api('GET', '/api/settings');
    check('settings start from the defaults', r.status === 200 && r.data.publicPage.at === 'off' && r.data.rules.offlineAfter === 120 && r.data.telegram === null, r.data);
    r = await api('PUT', '/api/settings', { rules: { cpu: 5 } });
    check('a threshold outside its range is refused', r.status === 400, r.status);
    r = await api('PUT', '/api/settings', { telegram: { chat: '12345', token: '123456:' + 'A'.repeat(35) } });
    check('a bot token is stored but never sent back', r.status === 200 && r.data.telegram?.hasToken === true && !JSON.stringify(r.data).includes('AAAA'), r.data);
    r = await api('PUT', '/api/settings', { telegram: null, webhook: hookUrl, lang: 'en', tz: 'Asia/Shanghai', publicPage: true, rules: { offlineAfter: 10, disk: 0 } });
    check('settings are saved', r.status === 200 && r.data.webhook === hookUrl && r.data.rules.offlineAfter === 10 && r.data.telegram === null, r.data);
    r = await api('POST', '/api/notify/test');
    check('a test alert reaches the webhook', r.data?.results?.[0]?.ok === true && hooked.at(-1)?.kind === 'test' && hooked.at(-1).text.includes('Radar Prism'), [r.data, hooked.at(-1)]);

    r = await api('GET', '/api/settings');
    check('the warning about the Cloudflare allowance is on from the start, at 80%', r.data?.rules?.quota === 80, r.data?.rules);
    r = await api('PUT', '/api/settings', { rules: { quota: 30 } });
    check('a warning level outside 50 to 99 is refused', r.status === 400, r.status);
    if (SELFHOST) {
      r = await api('GET', '/api/quota');
      check('on a server of its own the panel has no Cloudflare allowance to count', r.status === 404, r.status);
    } else {
      const costBefore = (await api('GET', '/api/quota')).data;
      for (let i = 0; i < 20; i++) await api('GET', '/api/traffic');
      const costAfter = (await api('GET', '/api/quota')).data;
      check(
        'the panel counts its own cost against the daily allowance',
        costBefore?.limit === (QUOTA || 100_000) && costBefore.used > 0 && costBefore.since > 0 && costBefore.resets > Date.now() / 1000 && costBefore.resets % 86400 === 0,
        costBefore,
      );
      // Twenty requests and the second reading itself; the agent's reports in between only add to it.
      check('and every request adds to the count', costAfter.used - costBefore.used >= 21 && costAfter.used - costBefore.used < 40, [costBefore.used, costAfter.used]);
    }

    // How often agents report. The panel says so in its answer to an agent's connection and nowhere else,
    // so a change reaches agents by having them connect again.
    r = await api('PUT', '/api/settings', { interval: 0 });
    check('an interval outside 1 to 60 seconds is refused', r.status === 400, r.status);
    r = await api('POST', '/api/servers', { name: 'follows the panel' });
    const follower = r.data;
    let followerLog = '';
    const quiet = { ...process.env, PRISM_SERVER: ORIGIN, PRISM_TOKEN: follower.token };
    delete quiet.PRISM_INTERVAL;
    const second = spawn(agentBin, [], { env: quiet, stdio: ['ignore', 'pipe', 'pipe'] });
    children.push(second);
    second.stderr.on('data', (d) => (followerLog += d));
    const logged = async (log, pattern, ms) => {
      for (let i = 0; i < ms / 100 && !pattern.test(log()); i++) await sleep(100);
      return pattern.test(log());
    };
    check("an agent that names no interval takes the panel's", await logged(() => followerLog, /reporting every 2s \(set by the panel\)/, 10_000), followerLog);
    const connectionsBefore = agentLog.split('connected, reporting').length;
    r = await api('PUT', '/api/settings', { interval: 5 });
    check('a new interval reaches that agent within seconds, with nothing done on the server', r.status === 200 && r.data.interval === 5 && (await logged(() => followerLog, /reporting every 5s \(set by the panel\)/, 15_000)), followerLog);
    const reconnected = await logged(() => agentLog.split('connected, reporting').slice(connectionsBefore).join(''), /every 1s \(set on this server\)/, 15_000);
    check('an agent that names its own interval connects again and keeps it', reconnected, agentLog);
    r = await api('PUT', '/api/settings', { interval: 2 });
    killTree(second);
    await api('DELETE', `/api/servers/${follower.id}`);
    // The first agent was asked to connect again twice. Wait until it is back before going on.
    for (let i = 0; i < 100 && !(await api('GET', '/api/servers')).data.servers.find((x) => x.id === id)?.online; i++) await sleep(100);

    r = await api('PATCH', `/api/servers/${id}`, { plan: { cycleDay: 40 } });
    check('an impossible plan is refused', r.status === 400, r.status);
    r = await api('PATCH', `/api/servers/${id}`, { plan: { cycleDay: 1, quota: 5e11, mode: 'max', expires: '2099-01-31', note: 'yearly' } });
    r = await api('GET', '/api/servers');
    const billed = r.data.servers[0];
    check(
      'a server keeps its plan and reports traffic for the current cycle',
      billed.plan?.quota === 5e11 && billed.plan.mode === 'max' && billed.usage?.since > 0 && billed.usage.since <= Date.now() / 1000 && billed.usage.rx >= 0,
      [billed.plan, billed.usage],
    );

    console.log('the public page');
    const PARTS = ['sizes', 'system', 'traffic', 'plan', 'ip', 'server', 'nodes', 'wall'];
    const anyone = (path) => api('GET', path, undefined, { auth: false });
    // What a visitor is sent: the server from the first message, and a reading.
    const visit = async () => {
      const ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws/public`, { headers: { Origin: ORIGIN } });
      const messages = [];
      ws.addEventListener('message', (e) => messages.push(JSON.parse(e.data)));
      await sleep(2500);
      ws.close();
      const init = messages.find((m) => m.type === 'init');
      return { server: init?.servers?.find((s) => s.id === id) ?? {}, sample: messages.find((m) => m.type === 'sample' && m.id === id)?.s ?? init?.latest?.[id] ?? {}, all: JSON.stringify(messages) };
    };

    r = await anyone('/api/state');
    check('the old yes-or-no setting puts the page at /status and shows nothing more', r.data?.public?.at === 'status' && PARTS.every((k) => r.data.public[k] === false), r.data?.public);
    check('the public socket needs no session', (await handshake('/ws/public', { Origin: ORIGIN })) === 101);
    check('the public socket refuses another origin', (await handshake('/ws/public', { Origin: 'https://evil.example' })) === 403);
    let seen = await visit();
    let v = seen.server;
    check(
      'a visitor gets each server in the shape the admin does, without what would identify the machine',
      v.name === 'renamed box' && v.online === true && v.createdAt === 0 && v.plan === null && v.usage === null && v.host?.agent === '' && v.host.kernel === '' && v.host.cpu === '' && v.host.virt === '' && v.host.arch === '' && v.host.cores === 0 && v.host.platform !== '' && !v.host.platform.includes(' '),
      v,
    );
    check(
      'its place is the country and one point for the whole country, not where the admin put it',
      v.geo?.country === billed.geo.country && v.geo.city === '' && v.geo.manual === false && (v.geo.lat !== billed.geo.lat || v.geo.lon !== billed.geo.lon),
      [v.geo, billed.geo],
    );
    check('the admin sees the address each agent connects from, and a visitor none of it', /^[0-9a-f:.]{3,45}$/.test(billed.addr) && v.addr === '', [billed.addr, v.addr]);
    let reading = seen.sample;
    check(
      'its readings carry shares and speeds, with memory and disk as parts of a hundred',
      reading.cpu >= 0 && reading.memTotal === 100 && reading.memUsed > 0 && reading.memUsed <= 100 && reading.diskTotal === 100 && reading.rxTotal === 0 && reading.txTotal === 0 && reading.procs === 0 && reading.tcp === 0 && reading.udp === 0 && !('ping' in reading),
      reading,
    );
    check('nothing sent to a visitor holds the note on a plan, the agent version or a token', !seen.all.includes('yearly') && !seen.all.includes(billed.host.agent) && !seen.all.includes(token.split('.')[1]), seen.all.slice(0, 300));
    r = await anyone('/api/public/recent');
    check('a visitor can start the charts from the last few minutes, without the amount of memory in them', r.status === 200 && Array.isArray(r.data?.[id]) && r.data[id].length > 0 && r.data[id].every((row) => row.length === 12 && row[5] === 0), r.data?.[id]?.[0]);
    r = await api('GET', '/api/recent');
    check('the admin has the amount of memory in those rows', r.data?.[id]?.at(-1)?.length === 12 && r.data[id].at(-1)[5] > 1e6, r.data?.[id]?.at(-1));
    check('history and traffic totals are refused until the admin shows them', (await anyone('/api/public/history?range=1h')).status === 403 && (await anyone('/api/public/traffic')).status === 403);
    check("the admin's own data stays behind the session", (await anyone('/api/servers')).status === 401 && (await anyone('/api/history?range=1h')).status === 401 && (await anyone('/api/traffic')).status === 401 && (await anyone('/api/settings')).status === 401);
    r = await api('PUT', '/api/settings', { publicPage: { at: 'everywhere' } });
    const refusedPlace = r.status;
    r = await api('PUT', '/api/settings', { publicPage: { sizes: 'yes' } });
    check('a place or a choice the page does not have is refused', refusedPlace === 400 && r.status === 400, [refusedPlace, r.status]);

    // Everything on, as the front page. A visitor already watching is hung up on, so the page asks again.
    const watching = new WebSocket(`ws://127.0.0.1:${PORT}/ws/public`, { headers: { Origin: ORIGIN } });
    let hungUp = false;
    watching.addEventListener('message', (e) => (hungUp ||= JSON.parse(e.data).type === 'bye'));
    await sleep(500);
    r = await api('PUT', '/api/settings', { publicPage: { at: 'root', sizes: true, system: true, traffic: true, plan: true, ip: true, server: true, nodes: true, wall: true } });
    check('the admin can put the page at the front and choose what it shows', r.status === 200 && r.data.publicPage.at === 'root' && PARTS.every((k) => r.data.publicPage[k] === true), r.data?.publicPage);
    await sleep(800);
    check('a visitor already watching is told to ask again when what is shown changes', hungUp);
    watching.close();
    seen = await visit();
    v = seen.server;
    check(
      'with everything shown a visitor gets sizes, system details and the plan',
      v.host?.cores === billed.host.cores && v.host.kernel === billed.host.kernel && v.host.platform === billed.host.platform && v.plan?.quota === 5e11 && v.plan.expires === '2099-01-31' && v.usage?.since > 0,
      v,
    );
    check('and still not the note, the agent version, the city, the spot or when the server was added', v.plan?.note === '' && v.host?.agent === '' && v.geo?.city === '' && (v.geo.lat !== billed.geo.lat || v.geo.lon !== billed.geo.lon) && v.createdAt === 0 && !seen.all.includes('yearly'), v);
    check('the address, when shown, is its first half and never the whole of it', v.addr !== '' && v.addr.endsWith('*') && v.addr !== billed.addr && !seen.all.includes(billed.addr), [v.addr, billed.addr]);
    reading = seen.sample;
    check('readings then carry amounts and counts', reading.memTotal > 100 && reading.diskTotal > 100 && reading.procs > 0 && reading.rxTotal >= 0 && !('ping' in reading), reading);
    r = await anyone('/api/public/history?range=1h');
    const drawn = new Set((r.data?.points ?? []).flatMap((p) => Object.values(p.d).flatMap((d) => Object.keys(d))));
    check('stored history is given for the charts, and only what they draw', r.status === 200 && r.data.step === 60 && [...drawn].every((k) => ['n', 'c', 'cx', 'cn', 'm', 'mn', 'mx', 'rx', 'tx', 'rxx', 'txx', 'io', 'pk'].includes(k)), [r.status, [...drawn]]);
    r = await anyone('/api/public/recent');
    check('with sizes shown, the last few minutes carry the amount of memory too', r.data?.[id]?.at(-1)?.length === 12 && r.data[id].at(-1)[5] > 1e6, r.data?.[id]?.at(-1));
    check('an unknown range is refused', (await anyone('/api/public/history?range=forever')).status === 400);
    // The long ranges are made of hours, of which a panel this young has none or one: what is checked is their shape.
    const long = [];
    for (const [name, step] of [['90d', 21600], ['1y', 86400]]) {
      for (const path of ['/api/history', '/api/public/history']) {
        const got = path === '/api/history' ? await api('GET', `${path}?range=${name}`) : await anyone(`${path}?range=${name}`);
        long.push(got.status === 200 && got.data.step === step && Array.isArray(got.data.points) && got.data.points.every((p) => p.t % step === 0 && typeof p.d === 'object'));
      }
    }
    check('a season and a year are given in points of a quarter day and of a day, to the admin and to visitors', long.every(Boolean), long);
    r = await anyone('/api/public/traffic');
    check('traffic totals are given, with what the plan has used', r.status === 200 && 'day' in r.data && 'month' in r.data && 'calendar' in r.data && r.data.cycle?.[id]?.since > 0, r.data);
    r = await api('PUT', '/api/settings', { publicPage: { traffic: false } });
    r = await anyone('/api/public/traffic');
    check('with traffic hidden and plans shown, only the plan\'s own use is given', r.status === 200 && Object.keys(r.data.day).length === 0 && Object.keys(r.data.calendar).length === 0 && r.data.cycle?.[id]?.since > 0, r.data);

    r = await api('PUT', '/api/settings', { publicPage: { at: 'off' } });
    r = await anyone('/api/state');
    const off = r.data?.public?.at;
    console.log('renewals and storage');
    const refused = [];
    for (const body of [undefined, {}, { months: 0 }, { months: 1.5 }, { months: '12' }, { months: 121 }]) refused.push((await api('POST', `/api/servers/${id}/renew`, body)).status);
    check('a renewal has to say for how many months, as a whole number from 1 to 120', refused.every((status) => status === 400), refused);
    r = await api('PATCH', `/api/servers/${id}`, { plan: { ...billed.plan, renew: 121 } });
    check('and a plan cannot keep a term longer than that', r.status === 400, r.status);
    r = await api('PATCH', `/api/servers/${id}`, { plan: { ...billed.plan, expires: '' } });
    r = await api('POST', `/api/servers/${id}/renew`, { months: 12 });
    check('a server with no date has nothing to renew', r.status === 400, r.status);
    r = await api('PATCH', `/api/servers/${id}`, { plan: billed.plan });
    r = await api('POST', `/api/servers/${id}/renew`, { months: 12 });
    const renewedTo = r.data?.expires;
    r = await api('GET', '/api/servers');
    check('marking it as renewed moves the date on by the months given, keeps them as its term and leaves the rest of the plan alone', renewedTo === '2100-01-31' && r.data.servers[0].plan.expires === '2100-01-31' && r.data.servers[0].plan.renew === 12 && r.data.servers[0].plan.quota === 5e11 && r.data.servers[0].plan.note === 'yearly', r.data?.servers?.[0]?.plan);
    // The next time it is renewed for a term nobody would put on a list.
    r = await api('POST', `/api/servers/${id}/renew`, { months: 4 });
    const odd = (await api('GET', '/api/servers')).data.servers[0].plan;
    check('the next renewal can be for another time, an odd one too', r.data?.expires === '2100-05-31' && odd.expires === '2100-05-31' && odd.renew === 4, odd);
    r = await api('PATCH', `/api/servers/${id}`, { plan: odd });
    check('and a plan with such a term can be saved again', r.status === 200, r.status);
    r = await api('POST', `/api/servers/${id}/renew`, { months: 12 }, { auth: false });
    const unsigned = r.status;
    r = await api('POST', `/api/servers/${id}/renew`, { months: 12 }, { origin: 'https://evil.example' });
    check('a renewal needs a session and comes from the panel\'s own pages', unsigned === 401 && r.status === 403, [unsigned, r.status]);
    // In a block of their own: the names used here are plain ones, and some are taken further up.
    {
    const wholeLog = async () => {
      const all = [];
      for (let page = 1; ; page++) {
        const got = await api('GET', `/api/audit?page=${page}`);
        all.push(...(got.data?.entries ?? []));
        if (!got.data || page >= got.data.pages) return all;
      }
    };
    let logged = await wholeLog();
    check('a renewal is written in the log', logged.some((e) => e.kind === 'server_renew' && e.detail.includes('2100-01-31 (+12)')) && logged.some((e) => e.kind === 'server_renew' && e.detail.includes('2100-05-31 (+4)')), logged.slice(0, 3));
    r = await api('GET', '/api/audit');
    const second = await api('GET', '/api/audit?page=2');
    const past = await api('GET', '/api/audit?page=9999');
    const odd = await api('GET', '/api/audit?page=x');
    check(
      'the log is handed out twenty entries at a time, the newest first, and a page that is not there is the nearest that is',
      r.data.page === 1 && r.data.entries.length === Math.min(20, r.data.total) && r.data.pages === Math.max(1, Math.ceil(r.data.total / 20)) && r.data.total === logged.length &&
        r.data.entries.every((e, i, all) => i === 0 || all[i - 1].id > e.id) &&
        (r.data.pages < 2 || (second.data.page === 2 && second.data.entries[0].id < r.data.entries.at(-1).id)) &&
        past.data.page === past.data.pages && odd.data.page === 1,
      { total: r.data.total, pages: r.data.pages, first: r.data.entries.length, past: past.data.page, odd: odd.data.page },
    );

    console.log('the order of the servers');
    const before = (await api('GET', '/api/servers')).data.servers.map((s) => s.id);
    r = await api('POST', '/api/servers', { name: 'put last' });
    const extra = r.data?.id;
    const listed = async () => (await api('GET', '/api/servers')).data.servers.map((s) => s.id);
    check('a new server comes after the others', (await listed()).join() === [...before, extra].join(), await listed());
    const refusals = [];
    for (const body of [undefined, {}, { ids: 'all' }, { ids: [extra, extra] }, { ids: [extra, 'not-an-id'] }, { ids: [7] }]) refusals.push((await api('PUT', '/api/servers/order', body)).status);
    check('an order is a list of server ids, each once', refusals.every((status) => status === 400), refusals);
    r = await api('PUT', '/api/servers/order', { ids: [extra, ...before] });
    check('the admin can put the servers in another order', r.status === 200 && (await listed()).join() === [extra, ...before].join(), await listed());
    // The public page was turned off above. It is opened for this one look and closed again.
    await api('PUT', '/api/settings', { publicPage: { at: 'status' } });
    const shownTo = await new Promise((done) => {
      const ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws/public`, { headers: { Origin: ORIGIN } });
      const end = (ids) => {
        done(ids);
        ws.close();
      };
      ws.addEventListener('message', (e) => {
        const m = JSON.parse(e.data);
        if (m.type === 'init') end(m.servers.map((x) => x.id));
      });
      ws.addEventListener('error', () => end([]));
      setTimeout(() => end([]), 4000);
    });
    await api('PUT', '/api/settings', { publicPage: { at: 'off' } });
    check('visitors see them in the same order', shownTo.join() === [extra, ...before].join(), shownTo);
    // A list made before a server was added, or naming one that has gone, still says what it can.
    r = await api('PUT', '/api/servers/order', { ids: [...before.slice(0, 1), '0123456789ab'] });
    check('servers an order leaves out keep theirs after it, and ids of no server are passed over', r.status === 200 && (await listed()).join() === [before[0], extra, ...before.slice(1)].join(), await listed());
    const stays = await listed();
    const noSession = (await api('PUT', '/api/servers/order', { ids: before }, { auth: false })).status;
    const elsewhere = (await api('PUT', '/api/servers/order', { ids: before }, { origin: 'https://evil.example' })).status;
    check('the order is the admin\'s to set, from the panel\'s own pages', noSession === 401 && elsewhere === 403 && (await listed()).join() === stays.join(), [noSession, elsewhere]);
    logged = await wholeLog();
    check('putting servers in order is not something for the log', !logged.some((e) => e.kind.includes('order')), logged.slice(0, 2).map((e) => e.kind));
    await api('DELETE', `/api/servers/${extra}`);
    await api('PUT', '/api/servers/order', { ids: before });
    check('and the order is as it was', (await listed()).join() === before.join(), await listed());
    }
    r = await api('GET', '/api/storage');
    check('the panel says how much room its data takes and how long it keeps history', r.status === 200 && r.data.bytes > 0 && r.data.minuteDays === 3 && r.data.hourDays === 400, r.data);
    check('and says it to the admin only', (await anyone('/api/storage')).status === 401);
    // A minute row is written as each minute ends, so by now there is at least one with its range.
    r = await api('GET', '/api/history?range=1h');
    const ranged = (r.data?.points ?? []).map((p) => p.d[id]).filter((p) => p && 'cn' in p);
    check(
      'stored minutes keep the lowest and highest of their readings beside the average',
      ranged.length > 0 && ranged.every((p) => p.cn <= p.c && p.c <= p.cx && p.mn <= p.m && p.m <= p.mx && p.rxx >= 0 && p.txx >= 0),
      ranged[0],
    );
    // Each rate is stored as its average and then its fastest moment, which is never the smaller of the two.
    const paired = (rates, count) => Array.isArray(rates) && rates.length === 2 * count && rates.every((v, i) => Number.isFinite(v) && v >= 0 && (i % 2 === 0 || v >= rates[i - 1]));
    check(
      'and the rates of packets and disks, each as its average and its fastest moment',
      ranged.every((p) => paired(p.pk, 2) && (p.io === undefined || paired(p.io, 4))),
      { pk: ranged[0]?.pk, io: ranged[0]?.io },
    );

    check('turned off, visitors get nothing at all', off === 'off' && (await handshake('/ws/public', { Origin: ORIGIN })) === 403 && (await anyone('/api/public/recent')).status === 403 && (await anyone('/api/public/history?range=1h')).status === 403 && (await anyone('/api/public/traffic')).status === 403, off);

    r = await api('GET', '/api/account/sessions');
    check('the session list shows this session', r.data?.sessions?.length === 1 && r.data.sessions[0].current === true && r.data.sessions[0].id.length === 12, r.data);
    r = await api('POST', '/api/account/password', { password: 'not the password', code: '000000', next: 'a new long password' });
    check('changing the password needs the current one', r.status === 403, r.status);
    r = await api('POST', '/api/account/password', { password: PASSWORD, code: setupCode, next: 'a new long password' });
    check('and a code that has not been used', r.status === 403, r.status);
    r = await api('GET', '/api/servers');
    check('a refused change does not end the session', r.status === 200, r.status);
    r = await api('POST', '/api/account/totp/begin', { password: 'not the password' });
    check('moving the authenticator needs the password', r.status === 403, r.status);
    r = await api('POST', '/api/account/totp/begin', { password: PASSWORD });
    const movedSecret = r.data?.secret;
    r = await api('POST', '/api/account/totp/finish', { code: wrongCode(totp(movedSecret)) });
    check('the new authenticator must prove itself', r.status === 400, r.status);
    const movedCode = totp(movedSecret);
    r = await api('POST', '/api/account/totp/finish', { code: movedCode });
    check('the authenticator can be moved', r.status === 200 && /^[A-Z2-7]{32}$/.test(movedSecret) && movedSecret !== secret, r.status);
    secret = movedSecret;
    usedCode = movedCode;

    r = await api('GET', '/api/backup');
    const backup = r.data;
    check('a backup holds the servers and settings', backup?.format === 'radar-prism-backup' && backup.servers.length === 1 && /^[0-9a-f]{64}$/.test(backup.servers[0].token_hash) && backup.settings.webhook === hookUrl, backup);
    r = await api('POST', '/api/backup', { password: 'not the password', backup });
    check('restoring needs the password', r.status === 403, r.status);
    r = await api('POST', '/api/backup', { password: PASSWORD, backup: { ...backup, format: 'something else' } });
    check('a file that is not a backup is refused', r.status === 400, r.status);
    backup.servers[0].name = 'restored box';
    r = await api('POST', '/api/backup', { password: PASSWORD, backup });
    check('a backup can be restored', r.status === 200 && r.data.servers === 1, r.data);
    // The restore dropped the agent, so any reading from here on comes from its new connection. An agent that has been
    // dropped several times in a row waits longer each time before it tries again: seconds as a rule, now and then tens of them.
    const back = await dash.waitFor((m) => m.type === 'sample' && m.id === id, 45_000, dash.messages.length);
    r = await api('GET', '/api/servers');
    check('after a restore the agent reconnects with its old token', back !== null && r.data.servers[0].name === 'restored box' && r.data.servers[0].online === true && r.data.servers[0].plan?.note === 'yearly', r.data.servers[0]);

    const kinds = new Set();
    for (let page = 1, pages = 1; page <= pages; page++) {
      r = await api('GET', `/api/audit?page=${page}`);
      pages = r.data?.pages ?? 1;
      for (const e of r.data?.entries ?? []) kinds.add(e.kind);
    }
    check('the log records what was done', ['setup', 'server_add', 'server_update', 'settings', 'totp', 'backup_export', 'backup_import'].every((k) => kinds.has(k)), [...kinds]);

    if (LONG) {
      const wait = 60_000 - (Date.now() % 60_000) + 3000;
      console.log(`        waiting ${Math.round(wait / 1000)}s for the minute to roll over`);
      await sleep(wait);
      r = await api('GET', '/api/history?range=1h');
      const full = r.data?.points?.find((p) => p.t === Math.floor(Date.now() / 60_000) * 60 - 60)?.d?.[id];
      check('a finished minute is stored', full?.n >= 3 && full.c >= 0 && full.cx >= full.c && full.m > 0, r.data?.points);

      if (QUOTA) {
        // The count is checked once a minute, and must stay over the level for five checks in a row.
        r = await api('PUT', '/api/settings', { rules: { quota: 50 } });
        console.log('        waiting up to 8 minutes for the warning about the allowance');
        for (let i = 0; i < 480 && !hooked.some((h) => h.kind === 'quota'); i++) await sleep(1000);
        const warned = hooked.find((h) => h.kind === 'quota');
        const cost = (await api('GET', '/api/quota')).data;
        check('a warning goes out when the allowance is running short', !!warned && warned.text.includes('Cloudflare') && warned.server === null, hooked.map((h) => [h.kind, h.text]));
        check('the panel shows the same shortage', cost?.percent >= 50 && cost.used >= QUOTA / 2, cost);
        check('after a few minutes it also knows the pace', cost?.perDay > 0, cost);
        console.log(`        ${warned?.text}`);
        await sleep(125_000);
        check('and it is said once, not every minute', hooked.filter((h) => h.kind === 'quota').length === 1, hooked.map((h) => h.kind));
      }
    }

    const beforeRotation = dash.messages.length;
    r = await api('POST', `/api/servers/${id}/token`);
    const offline = await dash.waitFor((m) => m.type === 'offline' && m.id === id, 5000, beforeRotation);
    check('rotating the token disconnects the agent', r.status === 200 && r.data.token !== token && offline !== null, r.status);
    check('the old token no longer works', (await handshake('/agent/ws', { Authorization: `Bearer ${token}` })) === 401);
    killTree(agent);

    r = await api('GET', '/api/history?range=1h');
    const point = r.data?.points?.at(-1)?.d?.[id];
    console.log('        stored point:', JSON.stringify(point));
    check('history holds the partial minute after the agent left', r.status === 200 && r.data.step === 60 && point?.n >= 1 && point.c >= 0 && point.c <= 100 && point.rt > 0, r.data);
    const stats = r.data.points.flatMap((p) => p.d[id]?.pg ?? []);
    check(
      'history holds the latency per target, answered and unanswered',
      stats.some((e) => e[0] === 'panel' && e[2] >= 1 && e[1] >= 0) && stats.some((e) => e[0] === 'dead' && e[2] === 0 && e[3] >= 1),
      stats,
    );
    r = await api('GET', '/api/traffic');
    check('traffic totals are reported per server', r.status === 200 && r.data.day[id]?.length === 2 && r.data.day[id][0] >= 0 && r.data.month[id]?.[1] >= 0, r.data);
    check('and since the start of the billing cycle', r.data.cycle[id]?.since > 0 && r.data.cycle[id].rx >= 0, r.data.cycle);
    // Everything this run recorded is from the last few minutes, so the calendar month holds what the last 30 days hold,
    // unless the month began in the panel's time zone while the run was under way.
    const [monthDown, monthUp] = r.data.calendar?.[id] ?? [];
    check('and since the 1st of this month', monthDown >= 0 && monthUp >= 0 && monthDown <= r.data.month[id][0] && monthUp <= r.data.month[id][1], [r.data.calendar, r.data.month]);
    r = await api('GET', '/api/history?range=nonsense');
    check('unknown history range is refused', r.status === 400, r.status);
    r = await api('GET', '/api/servers');
    check('server shows offline with a last-seen time', r.data.servers[0].online === false && r.data.servers[0].lastSeen > 0, r.data.servers[0]);
    console.log('        waiting for the offline alert');
    for (let i = 0; i < 80 && !hooked.some((h) => h.kind === 'offline'); i++) await sleep(250);
    const offlineAlert = hooked.find((h) => h.kind === 'offline');
    // The server was placed in Japan by hand and alerts are in English, so that is how the alert names it.
    check(
      'an alert goes out when a server stays offline, naming it with its country',
      offlineAlert?.server === 'Japan · restored box' && offlineAlert.text.startsWith('Japan · restored box') && offlineAlert.text.includes('offline'),
      hooked.map((h) => [h.kind, h.server, h.text]),
    );
    check('and only once', hooked.filter((h) => h.kind === 'offline').length === 1, hooked.length);

    console.log('CVE page');
    const today = new Date().toISOString();
    const ymd = today.slice(0, 10);
    const radarItem = (id, title, cve = {}) => ({ id, title: `${id}: ${title}`, summary: `${title}, at length.`, date_published: today, _cve: { id, ...cve } });
    const nvdCve = (id, text, metrics = {}, more = {}) => ({ id, published: today.slice(0, 23), vulnStatus: 'Received', descriptions: [{ lang: 'en', value: text }], metrics, ...more });
    const v31 = (score, word) => ({ cvssMetricV31: [{ type: 'Primary', cvssData: { version: '3.1', baseScore: score, baseSeverity: word } }] });
    const kevEntry = (id, name) => ({ cveID: id, vendorProject: 'OSGeo', product: 'GeoServer', vulnerabilityName: name, dateAdded: ymd, shortDescription: `${name}.`, requiredAction: 'Apply the update.', dueDate: '2099-01-01', knownRansomwareCampaignUse: 'Unknown' });
    cveSources.radar.items = [radarItem('CVE-2026-900001', 'Router heap overflow', { severity: 'CRITICAL', score: 9.8, cvss_version: '3.1' }), radarItem('CVE-2026-900002', 'Nobody has scored this')];
    cveSources.nvd = [nvdCve('CVE-2026-900001', 'A heap overflow in a router. More words.', v31(9.8, 'CRITICAL')), nvdCve('CVE-2026-900003', 'GeoServer evaluates property names as code.', v31(8.8, 'HIGH'))];
    cveSources.kev = [kevEntry('CVE-2026-900003', 'OSGeo GeoServer Eval Injection Vulnerability'), { ...kevEntry('CVE-2021-900009', 'Something from years ago'), dateAdded: '2021-11-03' }];

    // The list comes as rows, each one CVE or a batch of them. Most checks are about the CVEs, whatever row they are in.
    const cvesIn = (data) => (data?.rows ?? []).flatMap((row) => row.items);
    r = await api('GET', '/api/cves');
    check('the CVE page is off from the start, and has read nothing', r.status === 200 && r.data.settings.on === false && r.data.rows.length === 0 && Object.values(cveSources.asked).every((n) => n === 0), [r.data?.settings, cveSources.asked]);
    r = await api('POST', '/api/cves/refresh');
    check('while it is off there is nothing to refresh', r.status === 409, r.status);
    r = await api('PUT', '/api/settings', { cve: { sources: ['radar', 'somewhere else'] } });
    check('an unknown CVE source is refused', r.status === 400, r.status);
    const hooksBefore = hooked.length;
    r = await api('PUT', '/api/settings', { cve: { on: true } });
    check('turning it on keeps all three sources and every kind of message', r.status === 200 && r.data.cve.on === true && r.data.cve.sources.join() === 'radar,nvd,kev' && r.data.cve.push.length === 6, r.data?.cve);
    let cves;
    for (let i = 0; i < 40; i++) {
      cves = (await api('GET', '/api/cves')).data;
      if (cvesIn(cves).length >= 3 && Object.values(cves.standing).every((s) => s.ok > 0)) break;
      await sleep(250);
    }
    const byId = Object.fromEntries(cvesIn(cves).map((c) => [c.id, c]));
    check('the sources are read at once, without being asked', cvesIn(cves).length === 3 && Object.values(cves.standing).every((s) => s.ok > 0 && s.error === ''), [cvesIn(cves).map((c) => c.id), cves?.standing]);
    check('CVEs that have nothing in common are a row each', cves?.rows.length === 3 && cves.rows.every((row) => row.name === '' && row.items.length === 1) && cves.first === 1, cves?.rows.map((row) => row.name));
    const one = byId['CVE-2026-900001'];
    check(
      'a CVE two sources name is one entry, with both as its sources',
      one?.sources.join() === 'radar,nvd' && one.title === 'Router heap overflow' && one.severity === 'critical' && one.score === 9.8 && one.cvss === '3.1' && one.summary.length > 10,
      one,
    );
    check('one nobody has scored is listed without a score', byId['CVE-2026-900002']?.severity === '' && byId['CVE-2026-900002'].score === null && byId['CVE-2026-900002'].sources.join() === 'radar', byId['CVE-2026-900002']);
    const three = byId['CVE-2026-900003'];
    check(
      "one in CISA's catalogue is marked as exploited, with what CISA asks",
      three?.exploited > 0 && three.sources.join() === 'nvd,kev' && three.kev?.action === 'Apply the update.' && three.title === 'OSGeo GeoServer Eval Injection Vulnerability' && three.summary.startsWith('GeoServer evaluates'),
      three,
    );
    check('an entry of the catalogue from years ago is left out', !byId['CVE-2021-900009'], Object.keys(byId));
    check('the page gets the counts for its filters', cves?.counts.all === 3 && cves.counts.critical === 1 && cves.counts.high === 1 && cves.counts.unscored === 1 && cves.counts.exploited === 1, cves?.counts);
    check('what was there when it was turned on is not announced', hooked.slice(hooksBefore).every((h) => !String(h.kind).startsWith('cve')), hooked.slice(hooksBefore).map((h) => h.kind));
    check(
      "the NVD is first asked for the last day's CVEs, and for the ones CISA listed lately",
      cveSources.nvdQueries.length === 2 && cveSources.nvdQueries[0].includes('pubStartDate=') && cveSources.nvdQueries[1].includes('kevStartDate='),
      cveSources.nvdQueries,
    );

    const ids = async (query) => cvesIn((await api('GET', '/api/cves' + query)).data).map((c) => c.id).join();
    check('the list filters by severity', (await ids('?kind=critical')) === 'CVE-2026-900001' && (await ids('?kind=unscored')) === 'CVE-2026-900002', await ids('?kind=critical'));
    check('by being exploited, and by source', (await ids('?kind=exploited')) === 'CVE-2026-900003' && (await ids('?source=kev')) === 'CVE-2026-900003' && (await ids('?source=radar'))?.split(',').length === 2, await ids('?source=radar'));
    check('and by words in the id, the title or the description', (await ids('?q=geoserver')) === 'CVE-2026-900003' && (await ids('?q=900002')) === 'CVE-2026-900002' && (await ids('?q=%25')) === '', await ids('?q=geoserver'));
    r = await api('GET', '/api/cves?kind=everything');
    check('an unknown filter is refused', r.status === 400, r.status);
    r = await api('GET', '/api/cves?size=2&page=2');
    check('the list comes in pages', cvesIn(r.data).length === 1 && r.data.total === 3 && r.data.first === 3 && r.data.page === 2 && r.data.pages === 2, [r.data?.total, r.data?.first, r.data?.page, r.data?.pages]);
    r = await api('GET', '/api/cves?size=2&page=9');
    check('a page past the end is the last one', r.data?.page === 2 && cvesIn(r.data).length === 1, r.data?.page);

    cveSources.nvdById = [
      {
        ...nvdCve('CVE-2026-900001', 'A heap overflow in a router. More words.', {
          cvssMetricV31: [{ source: 'nvd@nist.gov', type: 'Primary', cvssData: { version: '3.1', baseScore: 9.8, baseSeverity: 'CRITICAL', vectorString: 'CVSS:3.1/AV:N/AC:L/PR:N/UI:N/S:U/C:H/I:H/A:H' } }],
        }),
        sourceIdentifier: 'cna@example.com',
        lastModified: today.slice(0, 23),
        affected: [{ source: 'cna@example.com', affectedData: [{ vendor: 'Acme', product: 'Router', versions: [{ version: '1.0', status: 'affected' }, { version: '2.0', lessThan: '2.4', status: 'affected' }, { version: '3.0', status: 'unaffected' }] }] }],
        weaknesses: [{ source: 'cna@example.com', type: 'Primary', description: [{ lang: 'en', value: 'CWE-122' }, { lang: 'en', value: 'NVD-CWE-noinfo' }] }],
        references: [{ url: 'https://example.com/advisory/1', source: 'cna@example.com', tags: ['Vendor Advisory'] }, { url: 'javascript:alert(1)' }],
      },
    ];
    r = await api('GET', '/api/cves/CVE-2026-900001');
    const full = r.data?.detail;
    check(
      'a CVE opens onto everything the NVD has on it: who is affected, each score, its weaknesses and references',
      r.status === 200 && r.data.cve.id === 'CVE-2026-900001' && full?.assigner === 'cna@example.com' && full.status === 'Received' && full.affected[0].vendor === 'Acme' && full.affected[0].versions.join() === '1.0,2.0 – < 2.4' && full.scores[0].vector.startsWith('CVSS:3.1/AV:N') && full.scores[0].primary === true && full.weaknesses.join() === 'CWE-122',
      full,
    );
    check('only web addresses are kept among its references', full?.references.length === 1 && full.references[0].url === 'https://example.com/advisory/1' && full.references[0].tags[0] === 'Vendor Advisory', full?.references);
    r = await api('GET', '/api/cves/CVE-2026-900002');
    check('one the NVD does not know yet shows what the list has, and says so', r.status === 200 && r.data.cve.id === 'CVE-2026-900002' && r.data.detail === null && r.data.missing === 'unknown', r.data);
    r = await api('GET', '/api/cves/CVE-1999-0001');
    check('a CVE nobody knows is not found', r.status === 404, r.status);
    cveSources.nvdById = [];

    // Three more appear: one scored, one not, and one that CISA has just listed as exploited.
    cveSources.version++;
    cveSources.radar.items.unshift(radarItem('CVE-2026-900004', 'Template injection in a mail server', { severity: 'HIGH', score: 8.1, cvss_version: '3.1' }), radarItem('CVE-2026-900005', 'Too new to have a score'));
    cveSources.nvd = [nvdCve('CVE-2026-900004', 'Template injection in a mail server.', v31(8.1, 'HIGH')), nvdCve('CVE-2026-900006', 'A VPN gateway runs commands sent to it.', v31(10, 'CRITICAL'), { cisaExploitAdd: ymd, cisaVulnerabilityName: 'Acme VPN Gateway Command Injection Vulnerability' })];
    cveSources.kev.unshift(kevEntry('CVE-2026-900006', 'Acme VPN Gateway Command Injection Vulnerability'), kevEntry('CVE-2026-900007', 'Acme Camera Authentication Bypass Vulnerability'));
    // The last one was published before the period the NVD is asked about, so only the catalogue brings it.
    cveSources.nvdById = [nvdCve('CVE-2026-900007', 'A camera lets anyone in who asks twice.', v31(9.1, 'CRITICAL'))];
    const before = hooked.length;
    r = await api('POST', '/api/cves/refresh');
    check('the sources can be read again on request', r.status === 200 && r.data.ok === true, r.data);
    const told = hooked.slice(before);
    const alarm = told.find((h) => h.kind === 'cve_exploited' && h.cves?.[0]?.id === 'CVE-2026-900006');
    check(
      'a CVE that has just been listed as exploited is announced at once, on its own, with its sources',
      alarm?.cves?.[0].id === 'CVE-2026-900006' && alarm.cves[0].sources.join() === 'nvd,kev' && alarm.text.startsWith('Now known to be exploited') && alarm.text.includes('Source: NVD, CISA KEV') && alarm.text.includes('Required action: Apply the update.'),
      alarm,
    );
    const digest = told.find((h) => h.kind === 'cve');
    check(
      'the other new ones come in one message, under their severity, each with its sources and a link',
      digest?.text.startsWith('1 new CVE\n\nHigh · 1\nCVE-2026-900004  8.1 (CVSS 3.1)  Template injection in a mail server\nSource: Cloudflare Radar, NVD  https://radar.cloudflare.com/zero-wire/cves/CVE-2026-900004'),
      digest?.text,
    );
    check('a webhook gets them as data too', digest?.cves?.length === 1 && digest.cves[0].id === 'CVE-2026-900004' && digest.cves[0].severity === 'high' && digest.cves[0].sources.join() === 'radar,nvd', digest?.cves);
    check('one with no score yet is held back for one, and the exploited ones are not said twice', told.filter((h) => String(h.kind).startsWith('cve')).length === 3 && !digest?.text.includes('900005') && !digest?.text.includes('900006') && !digest?.text.includes('900007'), told.map((h) => h.kind));
    check('after the first time the NVD is asked what changed since', cveSources.nvdQueries.at(-1)?.includes('lastModStartDate='), cveSources.nvdQueries.at(-1));
    r = await api('GET', '/api/cves');
    check('the page now lists all seven', cvesIn(r.data).length === 7 && r.data.counts.exploited === 3, r.data?.counts);
    const seven = cvesIn(r.data).find((c) => c.id === 'CVE-2026-900007');
    check('a CVE only the catalogue brought is known by name alone at first', seven?.sources.join() === 'kev' && seven.score === null, seven);
    // Three come out together for one device. Two say so at the end of the title, one in the middle of it.
    cveSources.version++;
    cveSources.radar.items.unshift(
      radarItem('CVE-2026-900010', 'Hard-coded key in ACME-R200 web interface', { severity: 'MEDIUM', score: 6.5, cvss_version: '3.1' }),
      radarItem('CVE-2026-900009', 'Buffer overflow in the update handler in ACME-R200', { severity: 'CRITICAL', score: 9.8, cvss_version: '3.1' }),
      radarItem('CVE-2026-900008', 'Command injection in the diagnostics page in ACME-R200', { severity: 'HIGH', score: 8.8, cvss_version: '3.1' }),
    );
    // The NVD is asked about it by name the next time it is read, which here is the next refresh.
    await sleep(31_000);
    r = await api('POST', '/api/cves/refresh');
    r = await api('GET', '/api/cves?q=900007');
    check('and the NVD is then asked about it by name, for its score', cvesIn(r.data)[0]?.sources.join() === 'nvd,kev' && cvesIn(r.data)[0].score === 9.1 && cvesIn(r.data)[0].summary.startsWith('A camera'), cvesIn(r.data)[0]);

    r = await api('GET', '/api/cves');
    const batch = r.data?.rows.find((row) => row.name);
    check(
      'CVEs that came out together for one product are one row, under the name they share',
      r.data?.total === 10 && r.data.rows.length === 8 && batch?.name === 'ACME-R200' && batch.items.map((c) => c.id).join() === 'CVE-2026-900010,CVE-2026-900009,CVE-2026-900008',
      r.data?.rows.map((row) => [row.name, row.items.map((c) => c.id).join()]),
    );
    r = await api('GET', '/api/cves?size=1&page=2');
    check('a page holds rows, and a batch is whole on its page', r.data?.pages === 8 && r.data.first === 4 && r.data.rows.length === 1 && r.data.rows[0].name === '' && r.data.total === 10, [r.data?.pages, r.data?.first, r.data?.rows.map((row) => row.items.length)]);
    r = await api('GET', '/api/cves?source=radar&q=ACME-R200');
    check('a search finds the batch as a batch', r.data?.rows.length === 1 && r.data.rows[0].name === 'ACME-R200' && r.data.rows[0].items.length === 3 && r.data.total === 3, r.data?.rows);
    r = await api('GET', '/api/cves?kind=medium');
    check('a filter that leaves one CVE of a batch shows it as a CVE', cvesIn(r.data).some((c) => c.id === 'CVE-2026-900010') && r.data.rows.every((row) => row.name === ''), r.data?.rows.map((row) => [row.name, row.items.length]));
    r = await api('POST', '/api/cves/refresh');
    check('asking again right away is refused', r.status === 429, r.status);

    r = await api('PUT', '/api/settings', { cve: { on: false } });
    const asked = JSON.stringify(cveSources.asked);
    await sleep(2500);
    r = await api('GET', '/api/cves');
    check('turned off, the sources are left alone and the list stays', r.data?.settings.on === false && cvesIn(r.data).length === 10 && JSON.stringify(cveSources.asked) === asked, cveSources.asked);

    console.log('sign-out and sign-in');
    r = await api('POST', '/api/logout');
    const bye = await dash.waitFor((m) => m.type === 'bye', 2000);
    check('sign-out tells the open dashboard to leave', r.status === 200 && bye?.reason === 'signed out', bye);
    r = await api('GET', '/api/servers');
    check('the old session is dead', r.status === 401, r.status);
    r = await api('GET', '/api/quota');
    check('and cannot read what the panel costs', r.status === 401, r.status);
    r = await api('GET', '/api/cves');
    check('nor the CVE page', r.status === 401, r.status);
    r = await api('GET', '/api/cves/CVE-2026-900001');
    check('nor a single CVE', r.status === 401, r.status);
    cookie = '';
    r = await api('POST', '/api/login', { password: 'wrong password!', code: totp(secret, 30_000) });
    check('wrong password is refused', r.status === 401, r.status);
    r = await api('POST', '/api/login', { password: PASSWORD, code: wrongCode(totp(secret)) });
    check('wrong code is refused', r.status === 401, r.status);
    r = await api('POST', '/api/login', { password: PASSWORD, code: usedCode });
    check('a used code cannot be replayed', r.status === 401, r.status);
    r = await api('POST', '/api/login', { password: PASSWORD, code: totp(secret, 30_000) });
    check('password and a fresh code sign in', r.status === 200 && r.setCookie.startsWith('__Host-prism='), r.status);
    cookie = r.setCookie.split(';')[0];
    r = await api('DELETE', `/api/servers/${id}`);
    const after = await api('GET', '/api/servers');
    check('deleting a server works', r.status === 200 && after.data.servers.length === 0, r.status);
    await api('POST', '/api/logout');
    cookie = '';
    r = await api('POST', '/api/login', { password: PASSWORD, code: recovery[0].toLowerCase() });
    check('a recovery code signs in', r.status === 200, r.status);
    r = await api('POST', '/api/login', { password: PASSWORD, code: recovery[0] });
    check('a recovery code works only once', r.status === 401, r.status);

    let last;
    for (let i = 0; i < 4; i++) last = await api('POST', '/api/login', { password: 'guess number ' + i, code: '123456' });
    check('the fifth failure is still answered normally', last.status === 401, last.status);
    r = await api('POST', '/api/login', { password: PASSWORD, code: totp(secret, 60_000) });
    check('further attempts are locked out, even with the right password', r.status === 429 && Number(r.retryAfter) > 0, [r.status, r.retryAfter]);
    if (SELFHOST) {
      // The lock goes by the address the reverse proxy reports, never by one the client names itself.
      r = await api('POST', '/api/login', { password: 'another guess', code: '123456' }, { claim: '203.0.113.50' });
      check('naming another address in a header does not lift the lock', r.status === 429, r.status);
      r = await api('POST', '/api/login', { password: 'another guess', code: '123456' }, { from: '203.0.113.50, ' + PROXIED });
      check('nor does a forged entry ahead of the one the proxy adds', r.status === 429, r.status);
      r = await api('POST', '/api/login', { password: 'another guess', code: '123456' }, { from: '198.51.100.8' });
      check('a client at another address is answered normally', r.status === 401, r.status);
    }
  } finally {
    hook.close();
    for (const c of children) killTree(c);
    await sleep(500);
    rmSync(join(selfhostDir, 'config.e2e.capnp'), { force: true });
    try {
      rmSync(state, { recursive: true, force: true });
    } catch {
      // workerd may still hold the files for a moment on Windows
    }
  }

  console.log(`\n${passes} passed, ${failures} failed`);
  if (failures) {
    console.log('\n--- worker log ---\n' + workerLog.slice(-3000));
    process.exit(1);
  }
}

main().catch((e) => {
  for (const c of children) killTree(c);
  console.error(e);
  process.exit(1);
});
