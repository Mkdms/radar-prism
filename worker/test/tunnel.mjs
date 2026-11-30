// The self-hosted panel behind a Cloudflare Tunnel, for real: the image and
// selfhost/compose.tunnel.yaml, reached through Cloudflare's network over
// HTTPS, with a real agent connecting the same way. Needs Docker and the
// internet.
//
//   pnpm test:tunnel               builds the image first
//   pnpm test:tunnel --no-build    uses the image radar-prism:test as it is
//
// A tunnel of one's own needs a Cloudflare account and a domain. This uses
// what Cloudflare offers without either: cloudflared is started with --url
// instead of a token, and is given a random *.trycloudflare.com address for as
// long as it runs. The path a request takes is the same. For those minutes a
// fresh, empty panel is reachable from the internet at that address.
import { execFileSync, spawn } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as OTPAuth from 'otpauth';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const IMAGE = 'radar-prism:test';
const PROJECT = 'prism-tunnel-test';
const PASSWORD = 'correct horse battery staple';
const FORGED = '203.0.113.50';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Git Bash on Windows rewrites arguments that look like paths; Docker needs them as they are.
const env = { ...process.env, MSYS_NO_PATHCONV: '1' };
const docker = (args) => execFileSync('docker', args, { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

const os = { win32: 'windows', darwin: 'darwin', linux: 'linux' }[process.platform];
const arch = { x64: 'amd64', arm64: 'arm64' }[process.arch];
const agentBin = join(root, 'dist', `prism-agent-${os}-${arch}${os === 'windows' ? '.exe' : ''}`);
if (!existsSync(agentBin)) {
  console.error(`Missing ${agentBin}. Run "pnpm build:agent" first.`);
  process.exit(1);
}

let passes = 0;
let failures = 0;
function check(name, ok, detail) {
  if (ok) passes++;
  else failures++;
  console.log(ok ? `  ok    ${name}` : `  FAIL  ${name}${detail === undefined ? '' : '  ->  ' + JSON.stringify(detail)}`);
}

if (!process.argv.includes('--no-build')) {
  console.log('building the image');
  execFileSync('docker', ['build', '--tag', IMAGE, root], { env, stdio: ['ignore', 'ignore', 'inherit'] });
}
const dir = mkdtempSync(join(tmpdir(), 'radar-prism-tunnel-'));
cpSync(join(root, 'selfhost', 'compose.tunnel.yaml'), join(dir, 'compose.yaml'));
writeFileSync(join(dir, '.env'), `TUNNEL_TOKEN=unused\nPRISM_IMAGE=${IMAGE}\n`);
// The one change to the file as shipped: an address for the asking instead of a tunnel of one's own.
writeFileSync(
  join(dir, 'compose.override.yaml'),
  'services:\n  cloudflared:\n    command: tunnel --no-autoupdate --url http://panel:8787\n    environment: !override {}\n',
);
const compose = (...args) => docker(['compose', '--project-name', PROJECT, '--project-directory', dir, ...args]);
let agent;
try {
  compose('down', '--volumes');
  console.log('starting the panel and cloudflared');
  compose('up', '--detach');
  let origin;
  for (let i = 0; i < 60 && !origin; i++) {
    origin = /https:\/\/[a-z0-9-]+\.trycloudflare\.com/.exec(compose('logs', 'cloudflared'))?.[0];
    if (!origin) await sleep(1000);
  }
  if (!origin) throw new Error('cloudflared was not given an address:\n' + compose('logs', '--tail', '20', 'cloudflared'));

  let cookie = '';
  const api = async (method, path, body, extra = {}) => {
    const headers = { Origin: origin, ...extra };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (cookie) headers.Cookie = cookie;
    const res = await fetch(origin + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    let data = null;
    try {
      data = await res.json();
    } catch {
      // not JSON
    }
    return { status: res.status, data, setCookie: res.headers.getSetCookie()[0] ?? '' };
  };
  const totp = (secret, offsetMs = 0) => new OTPAuth.TOTP({ secret: OTPAuth.Secret.fromBase32(secret) }).generate({ timestamp: Date.now() + offsetMs });
  // The new address takes a moment to resolve and to reach the panel.
  const ready = async () => {
    for (let i = 0; i < 90; i++) {
      try {
        if ((await fetch(origin + '/api/state')).ok) return true;
      } catch {
        // not yet
      }
      await sleep(1000);
    }
    return false;
  };

  console.log('through Cloudflare');
  check("the panel answers over HTTPS on Cloudflare's certificate", await ready());
  let r = await api('GET', '/api/state');
  check('it is a fresh panel, and knows it is on a server of its own', r.data?.setup === true && r.data.selfHosted === true, r.data);
  const page = await fetch(origin + '/');
  await page.text();
  check(
    'the page comes with its security headers',
    page.status === 200 && page.headers.get('Content-Security-Policy')?.includes("default-src 'self'") && page.headers.get('Strict-Transport-Security'),
    [page.status, page.headers.get('Content-Security-Policy')],
  );
  check('and compressed, by Cloudflare', ['gzip', 'br', 'zstd'].includes(page.headers.get('Content-Encoding')), page.headers.get('Content-Encoding'));
  // A port a container merely declares is listed with 0 for the host's side.
  const published = compose('ps', '--format', '{{range .Publishers}}{{.PublishedPort}} {{end}}').split(/\s+/).filter(Boolean);
  check('the server publishes no port at all', published.every((port) => port === '0'), published);

  const key = compose('exec', 'panel', 'setup-key').trim();
  r = await api('POST', '/api/setup/begin', { token: key, password: PASSWORD });
  const secret = r.data?.secret;
  check('the setup key opens setup', r.status === 200 && /^[A-Z2-7]{32}$/.test(secret ?? ''), r.status);
  r = await api('POST', '/api/setup/finish', { token: key, code: totp(secret) });
  check(
    'setup signs in with a Secure, host-bound cookie: the panel knows its address is HTTPS',
    r.status === 200 && /^__Host-prism=[\w-]{43}; Path=\/; HttpOnly; Secure; SameSite=Strict/.test(r.setCookie),
    r.status,
  );
  cookie = r.setCookie.split(';')[0];
  const evil = await fetch(origin + '/api/login', { method: 'POST', headers: { Origin: 'https://evil.example', 'Content-Type': 'application/json' }, body: '{}' });
  check('a request from another site is refused', evil.status === 403, evil.status);

  console.log('who is connecting');
  // Cloudflare's own word for this machine's address, to compare with what the panel records. Neither is printed.
  const seen = /^ip=(.+)$/m.exec(await (await fetch(origin + '/cdn-cgi/trace')).text())?.[1] ?? '';
  r = await api('POST', '/api/servers', { name: 'tunnel box' }, { 'X-Forwarded-For': FORGED });
  const id = r.data?.id;
  const token = r.data?.token;
  check('a server can be added', r.status === 201 && /^[0-9a-f]{12}\.[\w-]{43}$/.test(token ?? ''), r.status);
  r = await api('GET', '/api/audit');
  const who = [...new Set((r.data?.entries ?? []).map((e) => e.who).filter(Boolean))];
  // An IPv4 address is recorded whole, an IPv6 one as its /64.
  const mine = seen.includes(':') ? who[0]?.endsWith('::/64') && seen.toLowerCase().startsWith(who[0].split(':')[0]) : who[0] === seen;
  check('the panel records the address Cloudflare saw the visitor at', seen !== '' && who.length === 1 && mine, { addresses: who.length, known: seen !== '' });
  check('and not one the visitor wrote into a header', !who.includes(FORGED));

  console.log('an agent, through the same tunnel');
  let agentLog = '';
  agent = spawn(agentBin, ['-interval', '1s'], { env: { ...process.env, PRISM_SERVER: origin, PRISM_TOKEN: token }, stdio: ['ignore', 'pipe', 'pipe'] });
  agent.stderr.on('data', (d) => (agentLog += d));
  agent.stdout.on('data', (d) => (agentLog += d));
  const ws = new WebSocket(origin.replace('https://', 'wss://') + '/ws', { headers: { Cookie: cookie, Origin: origin } });
  const messages = [];
  ws.addEventListener('message', (e) => messages.push(JSON.parse(e.data)));
  await sleep(10_000);
  check('the dashboard socket opens through the tunnel', messages.some((m) => m.type === 'init'), messages.map((m) => m.type).slice(0, 5));
  const samples = messages.filter((m) => m.type === 'sample' && m.id === id);
  check('the agent connects through it and its readings arrive live', samples.length >= 3, { samples: samples.length, agentLog: agentLog.slice(-300) });
  r = await api('GET', '/api/servers');
  const listed = r.data?.servers?.find((s) => s.id === id);
  // Which country is this machine's business, so it is checked but not printed.
  check(
    'the server is online, and was placed in a country without anyone picking one',
    listed?.online === true && /^[A-Z]{2}$/.test(listed.geo?.country ?? '') && listed.geo.manual === false,
    { online: listed?.online, placed: !!listed?.geo },
  );
  ws.close();

  console.log('restart');
  compose('restart', 'panel');
  check('the panel comes back at the same address', await ready());
  r = await api('GET', '/api/state');
  check('still set up and still signed in', r.data?.setup === false && r.data.authed === true, r.data);
} catch (e) {
  failures++;
  console.error(e);
  try {
    console.log('\n--- cloudflared log ---\n' + compose('logs', '--tail', '30', 'cloudflared'));
  } catch {
    // the stack never came up
  }
} finally {
  agent?.kill();
  try {
    compose('down', '--volumes');
  } catch (e) {
    console.error('could not take the stack down:', e.message);
  }
  rmSync(dir, { recursive: true, force: true });
}
console.log(`\n${passes} passed, ${failures} failed`);
process.exit(failures ? 1 : 0);
