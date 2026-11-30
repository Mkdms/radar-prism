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
function startSelfHosted(state) {
  const wranglerPackage = createRequire(join(workerDir, 'package.json')).resolve('wrangler/package.json');
  const workerd = createRequire(wranglerPackage)('workerd').default;
  // As shipped, the panel may only connect to public addresses. The webhook these checks listen on is on this machine.
  const shipped = readFileSync(join(selfhostDir, 'config.capnp'), 'utf8');
  const allowed = shipped.replace('allow = ["public"]', 'allow = ["public", "local"]');
  if (allowed === shipped) throw new Error('config.capnp no longer limits the panel to public addresses the way this test expects');
  writeFileSync(join(selfhostDir, 'config.e2e.capnp'), allowed);
  return spawn(workerd, ['serve', '--experimental', 'config.e2e.capnp', '-s', `http=127.0.0.1:${PORT}`, '-d', `data=${state}`], {
    cwd: selfhostDir,
    env: { ...process.env, SETUP_TOKEN: setupToken, APP_SECRET: randomBytes(32).toString('base64') },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

async function main() {
  const state = mkdtempSync(join(tmpdir(), 'radar-prism-e2e-'));
  const wrangler = SELFHOST
    ? startSelfHosted(state)
    : spawn(
        process.execPath,
        [join(workerDir, 'node_modules', 'wrangler', 'bin', 'wrangler.js'), 'dev', '--port', String(PORT), '--ip', '127.0.0.1', '--persist-to', state, ...(QUOTA ? ['--var', `QUOTA_REQUESTS:${QUOTA}`] : [])],
        { cwd: workerDir, env: { ...process.env, WRANGLER_SEND_METRICS: 'false', CI: '1' }, stdio: ['ignore', 'pipe', 'pipe'] },
      );
  children.push(wrangler);
  let workerLog = '';
  wrangler.stdout.on('data', (d) => (workerLog += d));
  wrangler.stderr.on('data', (d) => (workerLog += d));

  const hooked = [];
  const hook = http.createServer((req, res) => {
    let body = '';
    req.on('data', (d) => (body += d));
    req.on('end', () => {
      hooked.push(JSON.parse(body));
      res.end('ok');
    });
  });
  await new Promise((done) => hook.listen(0, '127.0.0.1', done));
  const hookUrl = `http://127.0.0.1:${hook.address().port}/hook`;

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
      'sample carries the latency of the targets set on the agent',
      s.ping?.length === 2 && s.ping[0][0] === 'panel' && s.ping[0][1] >= 0 && s.ping[0][1] < 3000 && s.ping[1][0] === 'dead' && s.ping[1][1] === -1,
      s.ping,
    );

    r = await api('GET', '/api/recent');
    const rows = r.data?.[id] ?? [];
    check(
      'recent readings are kept for new dashboards',
      rows.length >= 3 && rows.every((row) => row.length === 5 && row.every(Number.isFinite)) && Math.abs(rows.at(-1)[0] - Date.now()) < 5000,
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
    check('settings start from the defaults', r.status === 200 && r.data.publicPage === false && r.data.rules.offlineAfter === 120 && r.data.telegram === null, r.data);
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

    r = await api('GET', '/api/state', undefined, { auth: false });
    check('the state says the status page is on', r.data?.public === true, r.data);
    check('the status page socket needs no session', (await handshake('/ws/public', { Origin: ORIGIN })) === 101);
    check('the status page socket refuses another origin', (await handshake('/ws/public', { Origin: 'https://evil.example' })) === 403);
    const publicSocket = new WebSocket(`ws://127.0.0.1:${PORT}/ws/public`, { headers: { Origin: ORIGIN } });
    const publicMessages = [];
    publicSocket.addEventListener('message', (e) => publicMessages.push(JSON.parse(e.data)));
    await sleep(2500);
    const shownServer = publicMessages.find((m) => m.type === 'init')?.servers?.[0] ?? {};
    const shownSample = publicMessages.find((m) => m.type === 'sample')?.s ?? {};
    check(
      'the status page gets names and load, and nothing that identifies a machine',
      shownServer.name === 'renamed box' && shownServer.online === true && !('host' in shownServer) && !('geo' in shownServer) && !('plan' in shownServer) && shownServer.country === 'JP',
      shownServer,
    );
    check('its readings carry shares and rates only', shownSample.cpu >= 0 && shownSample.mem > 0 && !('rxTotal' in shownSample) && !('procs' in shownSample) && !('ping' in shownSample), shownSample);
    publicSocket.close();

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
    // The restore dropped the agent, so any reading from here on comes from its new connection.
    const back = await dash.waitFor((m) => m.type === 'sample' && m.id === id, 15_000, dash.messages.length);
    r = await api('GET', '/api/servers');
    check('after a restore the agent reconnects with its old token', back !== null && r.data.servers[0].name === 'restored box' && r.data.servers[0].online === true && r.data.servers[0].plan?.note === 'yearly', r.data.servers[0]);

    r = await api('GET', '/api/audit');
    const kinds = new Set(r.data?.entries?.map((e) => e.kind));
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

    console.log('sign-out and sign-in');
    r = await api('POST', '/api/logout');
    const bye = await dash.waitFor((m) => m.type === 'bye', 2000);
    check('sign-out tells the open dashboard to leave', r.status === 200 && bye?.reason === 'signed out', bye);
    r = await api('GET', '/api/servers');
    check('the old session is dead', r.status === 401, r.status);
    r = await api('GET', '/api/quota');
    check('and cannot read what the panel costs', r.status === 401, r.status);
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
