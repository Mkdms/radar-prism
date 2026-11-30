// Development only: fills a locally running panel with made-up servers so the
// interface can be looked at without real machines.
//
//   1. pnpm dev                      (in another terminal; serves http://127.0.0.1:8787)
//   2. node scripts/demo.mjs         (sets the panel up on first run, then keeps fake agents reporting)
//   3. node scripts/demo.mjs code    (prints the password and the current sign-in code)
//
// The demo admin's password and authenticator secret are kept in worker/.wrangler/demo.json.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
// A pretend agent says it is the current version, unless its server is set up as one that is behind.
const { version: CURRENT_AGENT } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const OTPAuth = createRequire(join(root, 'worker', 'package.json'))('otpauth');
const ORIGIN = process.env.PANEL ?? 'http://127.0.0.1:8787';
const stateFile = join(root, 'worker', '.wrangler', 'demo.json');
const PASSWORD = 'demo password for local use';

const GB = 2 ** 30;
const FLEET = [
  { name: '应用', was: '东京 · 应用', group: '生产环境', place: { lat: 35.68, lon: 139.69, country: 'JP', city: 'Tokyo' }, platform: 'debian 12.8', kernel: '6.1.0-28-amd64', virt: 'kvm', cpu: 'AMD EPYC 7543 32-Core Processor', cores: 4, mem: 8, disk: 160, load: 0.34, net: 2.4e6, ping: { 上海电信: 48, 广州移动: 71, Cloudflare: 3 }, plan: { cycleDay: 15, quota: 1024 * GB, mode: 'sum', expires: '2027-03-15', note: '年付，三月续费' } },
  { name: '数据库', was: '新加坡 · 数据库', group: '生产环境', place: { lat: 1.35, lon: 103.82, country: 'SG', city: 'Singapore' }, platform: 'ubuntu 24.04', kernel: '6.8.0-49-generic', virt: 'kvm', cpu: 'Intel Xeon Platinum 8375C', cores: 8, mem: 32, disk: 480, load: 0.52, net: 6.5e5, ping: { 东京应用: 68, Cloudflare: 2 } },
  { name: '边缘', was: '法兰克福 · 边缘', group: '网关', place: { lat: 50.11, lon: 8.68, country: 'DE', city: 'Frankfurt' }, platform: 'debian 12.8', kernel: '6.1.0-28-amd64', virt: 'kvm', cpu: 'AMD EPYC 9354P 32-Core Processor', cores: 2, mem: 4, disk: 80, load: 0.18, net: 9.8e6, ping: { 上海电信: 236, 法兰克福交换: 1, Cloudflare: 2 }, plan: { cycleDay: 1, quota: 2048 * GB, mode: 'max', expires: '', note: '' } },
  { name: '构建机', was: '洛杉矶 · 构建机', group: '测试环境', place: { lat: 34.05, lon: -118.24, country: 'US', city: 'Los Angeles' }, platform: 'ubuntu 24.04', kernel: '6.8.0-49-generic', virt: 'kvm', cpu: 'AMD Ryzen 9 7950X 16-Core Processor', cores: 16, mem: 64, disk: 960, load: 0.93, net: 3.1e5 },
  { name: '中转', was: '香港 · 中转', group: '网关', place: { lat: 22.32, lon: 114.17, country: 'HK', city: 'Hong Kong' }, platform: 'alpine 3.21', kernel: '6.12.3-0-virt', virt: 'kvm', cpu: 'Intel Xeon Gold 6348', cores: 1, mem: 1, disk: 25, load: 0.22, net: 1.4e6, agent: '0.1.0', ping: { 上海电信: 34, 广州移动: 12, 北京联通: 46, Cloudflare: 4 }, flaky: '北京联通', plan: { cycleDay: 1, quota: 500 * GB, mode: 'sum', expires: '2026-12-04', note: '' } },
  { name: '备份', was: '首尔 · 备份', group: '生产环境', place: { lat: 37.57, lon: 126.98, country: 'KR', city: 'Seoul' }, platform: 'debian 11.11', kernel: '5.10.0-33-amd64', virt: 'xen', cpu: 'Intel Xeon E5-2680 v4', cores: 2, mem: 4, disk: 2000, load: 0.08, net: 4e4, offline: true },
];

const totp = (secret) => new OTPAuth.TOTP({ secret: OTPAuth.Secret.fromBase32(secret) }).generate();
const load = () => (existsSync(stateFile) ? JSON.parse(readFileSync(stateFile, 'utf8')) : {});
const save = (s) => {
  mkdirSync(dirname(stateFile), { recursive: true });
  writeFileSync(stateFile, JSON.stringify(s, null, 2));
};

let cookie = '';
async function api(method, path, body) {
  const headers = { Origin: ORIGIN };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (cookie) headers.Cookie = cookie;
  const res = await fetch(ORIGIN + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${data?.error ?? ''}`);
  const set = res.headers.getSetCookie()[0];
  if (set) cookie = set.split(';')[0];
  return data;
}

if (process.argv[2] === 'code') {
  const s = load();
  if (!s.secret) throw new Error('run "node scripts/demo.mjs" first');
  console.log(`password: ${PASSWORD}\ncode:     ${totp(s.secret)}`);
  process.exit(0);
}

const state = load();
const { setup } = await api('GET', '/api/state');
if (setup) {
  const token = /^SETUP_TOKEN=(.+)$/m.exec(readFileSync(join(root, 'worker', '.dev.vars'), 'utf8'))[1].trim();
  const { secret } = await api('POST', '/api/setup/begin', { token, password: PASSWORD });
  await api('POST', '/api/setup/finish', { token, code: totp(secret) });
  state.secret = secret;
  state.servers = [];
  save(state);
  console.log('panel set up');
} else if (!state.secret) {
  throw new Error('this panel was set up by someone else; start one with a fresh --persist-to directory');
} else {
  // A code from the next time step, in case the current one was already used.
  const code = new OTPAuth.TOTP({ secret: OTPAuth.Secret.fromBase32(state.secret) }).generate({ timestamp: Date.now() + 30_000 });
  await api('POST', '/api/login', { password: PASSWORD, code });
}

if (!state.servers?.length) {
  state.servers = [];
  for (const spec of FLEET) {
    const { id, token } = await api('POST', '/api/servers', { name: spec.name, group: spec.group });
    state.servers.push({ id, token, name: spec.name });
  }
  save(state);
  console.log(`created ${state.servers.length} servers`);
}

/** One pretend agent: a random walk around the server's usual load. */
function run(spec, token, boot) {
  let cpu = spec.load * 60;
  let mem = spec.mem * GB * (0.35 + Math.random() * 0.4);
  let rxRate = spec.net;
  let txRate = spec.net * 0.3;
  // Totals follow from the uptime, so they carry on where they were when this script is restarted.
  let rxTotal = Math.floor(spec.net * (Date.now() / 1000 - boot));
  let txTotal = Math.floor(spec.net * 0.3 * (Date.now() / 1000 - boot));
  const ping = Object.entries(spec.ping ?? {}).map(([n, base]) => ({ n, base, ms: base }));
  let tick = 0;
  const walk = (v, around, swing, lo, hi) => Math.min(hi, Math.max(lo, v + (around - v) * 0.15 + (Math.random() - 0.5) * swing));

  const ws = new WebSocket(ORIGIN.replace('http', 'ws') + '/agent/ws', { headers: { Authorization: `Bearer ${token}` } });
  let timer;
  ws.addEventListener('open', async () => {
    // A real agent reads how often to report from the panel's answer to its connection. This script's WebSocket
    // does not show that answer, so it asks for the setting instead; the panel drops every agent when it changes.
    const every = await api('GET', '/api/settings').then((set) => set.interval ?? 2, () => 2);
    ws.send(JSON.stringify({ type: 'hello', agent: spec.agent ?? CURRENT_AGENT, os: 'linux', platform: spec.platform, kernel: spec.kernel, arch: 'amd64', virt: spec.virt, cpu: spec.cpu, cores: spec.cores, boot }));
    timer = setInterval(() => {
      const busy = spec.load > 0.9;
      cpu = walk(cpu, busy ? 94 : spec.load * 60, busy ? 6 : 14, 0.3, 100);
      mem = walk(mem, spec.mem * GB * (busy ? 0.93 : 0.55), spec.mem * GB * 0.01, spec.mem * GB * 0.1, spec.mem * GB * 0.98);
      const burst = Math.random() < 0.06 ? 4 : 1;
      rxRate = walk(rxRate, spec.net * burst, spec.net * 0.5, 800, spec.net * 8);
      txRate = walk(txRate, spec.net * 0.3 * burst, spec.net * 0.2, 400, spec.net * 4);
      // Like the real agent: a new probe every 15 seconds, repeated in between. One target drops now and then.
      if (tick++ % 7 === 0) {
        for (const p of ping) p.ms = p.n === spec.flaky && Math.random() < 0.2 ? -1 : Math.round((p.base + Math.random() * (2 + p.base * 0.12) + (Math.random() < 0.05 ? p.base * 0.6 : 0)) * 10) / 10;
      }
      rxTotal += Math.floor(rxRate * every);
      txTotal += Math.floor(txRate * every);
      ws.send(
        JSON.stringify({
          type: 'sample',
          cpu,
          load: [(cpu / 100) * spec.cores, (cpu / 110) * spec.cores, (cpu / 120) * spec.cores],
          memUsed: mem,
          memTotal: spec.mem * GB,
          swapUsed: spec.mem > 2 ? 0 : 0.2 * GB,
          swapTotal: spec.mem > 2 ? 0 : GB,
          diskUsed: spec.disk * GB * (busy ? 0.91 : 0.42),
          diskTotal: spec.disk * GB,
          rxRate,
          txRate,
          rxTotal,
          txTotal,
          boot,
          procs: 80 + spec.cores * 14,
          tcp: 20 + Math.floor(spec.net / 1e5),
          udp: 6,
          ...(ping.length ? { ping: ping.map(({ n, ms }) => ({ n, ms })) } : {}),
        }),
      );
    }, every * 1000);
    // The "offline" server reports for a few seconds, then goes quiet.
    if (spec.offline) setTimeout(() => ws.close(), 7000);
  });
  ws.addEventListener('close', () => {
    clearInterval(timer);
    if (!spec.offline) setTimeout(() => run(spec, token, boot), 3000);
  });
  ws.addEventListener('error', () => {});
}

// Every demo agent connects from this machine, so each server is filed and placed by hand.
const listed = (await api('GET', '/api/servers')).servers;
for (const [i, s] of state.servers.entries()) {
  const now = listed.find((x) => x.id === s.id);
  if (now && (now.group === '' || !now.geo?.manual)) {
    await api('PATCH', `/api/servers/${s.id}`, { group: now.group || FLEET[i].group, place: FLEET[i].place });
  }
  if (now && !now.plan && FLEET[i].plan) await api('PATCH', `/api/servers/${s.id}`, { plan: FLEET[i].plan });
  // A demo set up before the panel wrote the country in front of names still has the city typed into them.
  if (now && now.name === FLEET[i].was) await api('PATCH', `/api/servers/${s.id}`, { name: FLEET[i].name });
}

for (const s of state.servers) s.boot ??= Math.floor(Date.now() / 1000) - Math.floor(3600 * 24 * (2 + Math.random() * 40));
save(state);
state.servers.forEach((s, i) => {
  // The "offline" server only has to report once, ever, to have something to show.
  if (FLEET[i].offline && listed.find((x) => x.id === s.id)?.lastSeen) return;
  run(FLEET[i], s.token, s.boot);
});
console.log(`${state.servers.length} demo agents reporting to ${ORIGIN}\nsign in with:  node scripts/demo.mjs code`);
