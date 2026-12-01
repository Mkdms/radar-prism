// A throwaway panel for looking at the interface: its own port, its own empty
// state in a temp folder, an account made through the API, a few servers, and
// real agents on this machine reporting to two of them. Nothing here touches
// the long-lived demo panel or a deployed one.
//
//   pnpm build && node scripts/preview.mjs        (Ctrl+C stops it and deletes the state)
//
// It prints the session cookie, so a browser a script drives can be signed in
// without the password and the authenticator. A person signs in with the
// password and a code:
//
//   node scripts/preview.mjs code     prints the password, the code that is valid now, and the recovery codes
//   node scripts/preview.mjs fresh    starts the panel as it is before anyone has set it up, and prints its setup key:
//                                     for going through setup, the first sign-in and the first server by hand
//
// PRISM_PREVIEW_PORT changes the port.
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const workerDir = join(root, 'worker');
const OTPAuth = createRequire(join(workerDir, 'package.json'))('otpauth');
const PORT = Number(process.env.PRISM_PREVIEW_PORT ?? 8791);
const ORIGIN = `http://127.0.0.1:${PORT}`;
const PASSWORD = 'correct horse battery staple';
const os = { win32: 'windows', darwin: 'darwin', linux: 'linux' }[process.platform];
const arch = { x64: 'amd64', arm64: 'arm64' }[process.arch];
const agentBin = join(root, 'dist', `prism-agent-${os}-${arch}${os === 'windows' ? '.exe' : ''}`);
const setupToken = /^SETUP_TOKEN=(.+)$/m.exec(readFileSync(join(workerDir, '.dev.vars'), 'utf8'))?.[1]?.trim();
if (!existsSync(agentBin) || !setupToken) {
  console.error('Needs the agent build for this machine (pnpm build:agent) and a SETUP_TOKEN in worker/.dev.vars.');
  process.exit(1);
}

// What a person needs to sign in to the panel now running, kept where the other local state is and never in the repository.
const signIn = join(workerDir, '.wrangler', 'preview.json');
if (process.argv[2] === 'code') {
  if (!existsSync(signIn)) {
    console.error('No preview panel has been started: node scripts/preview.mjs');
    process.exit(1);
  }
  const kept = JSON.parse(readFileSync(signIn, 'utf8'));
  const left = 30 - (Math.floor(Date.now() / 1000) % 30);
  console.log(`${kept.url}\npassword   ${kept.password}\ncode       ${new OTPAuth.TOTP({ secret: OTPAuth.Secret.fromBase32(kept.secret), digits: 6, period: 30 }).generate()}  (for ${left} more seconds)`);
  if (kept.recovery.length) console.log(`recovery   ${kept.recovery.join('  ')}  (each works once, in place of the code)`);
  process.exit(0);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const children = [];
const state = mkdtempSync(join(tmpdir(), 'radar-prism-preview-'));
let cookie = '';

function stop() {
  for (const child of children) {
    if (child.exitCode !== null || child.pid === undefined) continue;
    try {
      if (process.platform === 'win32') execFileSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
      else child.kill('SIGTERM');
    } catch {
      // already gone
    }
  }
  try {
    rmSync(state, { recursive: true, force: true });
  } catch {
    // the Worker may still hold a file for a moment; the folder is in the temp directory either way
  }
}
process.on('SIGINT', () => (stop(), process.exit(0)));
process.on('SIGTERM', () => (stop(), process.exit(0)));

async function api(method, path, body) {
  const headers = { Origin: ORIGIN };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (cookie) headers.Cookie = cookie;
  const res = await fetch(ORIGIN + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new Error(`${method} ${path} -> ${res.status} ${JSON.stringify(data)}`);
  return { data, setCookie: res.headers.getSetCookie()[0] ?? '' };
}

/** Reports as an agent would, from a made-up Debian server. Enough traffic to use up a 1 MB allowance in a minute. */
function pretend(token) {
  const ws = new WebSocket(ORIGIN.replace('http', 'ws') + '/agent/ws', { headers: { Authorization: `Bearer ${token}` } });
  const boot = Math.floor(Date.now() / 1000) - 19 * 86400 - 10 * 3600;
  let rx = 5e9;
  let tx = 2e9;
  ws.addEventListener('open', () => {
    ws.send(
      JSON.stringify({
        type: 'hello',
        agent: '0.2.1',
        os: 'linux',
        platform: 'debian 13.2',
        kernel: '6.12.57+deb13-amd64',
        arch: 'amd64',
        virt: 'kvm',
        cpu: 'AMD EPYC 7K83 64-Core Processor',
        cores: 2,
        boot,
      }),
    );
    const timer = setInterval(() => {
      if (ws.readyState !== WebSocket.OPEN) return clearInterval(timer);
      const down = 20_000 + Math.random() * 8000;
      const up = 6000 + Math.random() * 3000;
      rx += down * 2;
      tx += up * 2;
      ws.send(
        JSON.stringify({
          type: 'sample',
          cpu: 2 + Math.random() * 3,
          load: [0.01, 0.02, 0],
          memUsed: 1.03e9,
          memTotal: 2.0e9,
          swapUsed: 0,
          swapTotal: 0,
          diskUsed: 21e9,
          diskTotal: 40e9,
          rxRate: down,
          txRate: up,
          rxTotal: Math.round(rx),
          txTotal: Math.round(tx),
          boot,
          procs: 96,
          tcp: 12,
          udp: 4,
        }),
      );
    }, 2000);
  });
}

try {
  const extra = process.env.PRISM_PREVIEW_QUOTA ? ['--var', `QUOTA_REQUESTS:${process.env.PRISM_PREVIEW_QUOTA}`] : [];
  const wrangler = spawn(
    process.execPath,
    [join(workerDir, 'node_modules', 'wrangler', 'bin', 'wrangler.js'), 'dev', '--port', String(PORT), '--ip', '127.0.0.1', '--persist-to', state, ...extra],
    { cwd: workerDir, env: { ...process.env, WRANGLER_SEND_METRICS: 'false', CI: '1' }, stdio: 'ignore' },
  );
  children.push(wrangler);
  let ready = false;
  for (let i = 0; i < 240 && !ready && wrangler.exitCode === null; i++) {
    try {
      ready = (await fetch(ORIGIN + '/api/state')).ok;
    } catch {
      await sleep(250);
    }
  }
  if (!ready) throw new Error('the local Worker did not start');

  // Left as a new panel is: no account, no servers. Whoever looks at it does the setting up.
  if (process.argv[2] === 'fresh') {
    rmSync(signIn, { force: true });
    console.log(JSON.stringify({ url: ORIGIN, setupKey: setupToken }));
    console.log('ready');
    await new Promise(() => {});
  }

  const begun = await api('POST', '/api/setup/begin', { token: setupToken, password: PASSWORD });
  const code = new OTPAuth.TOTP({ secret: OTPAuth.Secret.fromBase32(begun.data.secret), digits: 6, period: 30 }).generate();
  const done = await api('POST', '/api/setup/finish', { token: setupToken, code });
  cookie = done.setCookie.split(';')[0];
  const recovery = done.data?.recoveryCodes ?? [];
  writeFileSync(signIn, JSON.stringify({ url: ORIGIN, password: PASSWORD, secret: begun.data.secret, recovery }));

  // Two servers with an agent each, one that never connects, and one on a traffic plan with a cycle of its own.
  const day = (ahead) => new Date(Date.now() + ahead * 86_400_000).toISOString().slice(0, 10);
  const servers = [
    { name: '应用', group: '生产环境', place: { country: 'JP', city: '', lat: 35.68, lon: 139.69 }, agent: true, plan: { cycleDay: 0, quota: 0, mode: 'sum', expires: day(5), note: '' } },
    { name: '数据库', group: '生产环境', place: { country: 'HK', city: '', lat: 22.32, lon: 114.17 }, agent: true, plan: { cycleDay: 5, quota: 500 * 2 ** 30, mode: 'sum', expires: day(200), note: '' } },
    { name: '备份', group: '开发环境', place: { country: 'KR', city: '', lat: 37.57, lon: 126.98 }, agent: false },
    // A small rented Linux server on an agent one version behind, played by this script: it shows what a real one
    // looks like (the two above are this machine), the "update available" hint, and an allowance that is nearly used up.
    { name: '边缘', group: '开发环境', place: { country: 'SG', city: '', lat: 1.35, lon: 103.82 }, agent: false, old: true, plan: { cycleDay: 0, quota: 2 ** 20, mode: 'sum', expires: '', note: '' } },
  ];
  for (const s of servers) {
    const made = await api('POST', '/api/servers', { name: s.name, group: s.group, place: s.place });
    if (s.plan) await api('PATCH', `/api/servers/${made.data.id}`, { plan: s.plan });
    if (s.old) pretend(made.data.token);
    if (!s.agent) continue;
    children.push(
      spawn(agentBin, [], { env: { ...process.env, PRISM_SERVER: ORIGIN, PRISM_TOKEN: made.data.token, PRISM_PING: `panel=127.0.0.1:${PORT}` }, stdio: 'ignore' }),
    );
  }
  const [name, value] = cookie.split('=');
  console.log(JSON.stringify({ url: ORIGIN, cookie: { name, value }, password: PASSWORD, recovery }));
  console.log('ready');
  await new Promise(() => {});
} catch (e) {
  console.error(e);
  stop();
  process.exit(1);
}
