// The self-hosted setup, started the way the README says: the image, the
// compose file and the Caddyfile from selfhost/, with HTTPS through Caddy and
// a real agent connecting over it. Needs Docker.
//
//   pnpm test:compose               builds the image first
//   pnpm test:compose --no-build    uses the image radar-prism:test as it is
//   pnpm test:port                  the same checks on compose.port.yaml and Caddyfile.port
//
// Caddy is given the name "localhost", for which it makes a certificate of its
// own instead of asking Let's Encrypt. That is the one difference from a real
// server: getting a public certificate cannot be tried on a developer's machine.
//
// With --port it is the setup for a server that cannot use ports 80 and 443:
// HTTPS on another port, with a certificate handed to Caddy. The certificate is
// one made here for "localhost", where a real server has one from an authority.
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { X509Certificate, createHash } from 'node:crypto';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { connect } from 'node:tls';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as OTPAuth from 'otpauth';
import { SIGNED, readRelease, sha256, verify } from '../../scripts/signing.mjs';

const self = fileURLToPath(import.meta.url);
const root = resolve(dirname(self), '..', '..');
const IMAGE = 'radar-prism:test';
const PROJECT = 'prism-compose-test';
const HTTPS = Number(process.env.PRISM_COMPOSE_HTTPS ?? 8443);
const HTTP = Number(process.env.PRISM_COMPOSE_HTTP ?? 8480);
/** On a port of its own, with a certificate that is supplied: no port 80, and Caddy listens on the port itself. */
const OWN_PORT = process.argv.includes('--port') || process.env.PRISM_COMPOSE_PORT === '1';
const ORIGIN = `https://localhost:${HTTPS}`;
const PASSWORD = 'correct horse battery staple';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Whether the agent last built here is byte for byte the one the release's signatures were made for. */
function isRelease() {
  try {
    const kept = readRelease();
    return !!kept && SIGNED.every((name) => kept.files[name]?.sha256 === sha256(readFileSync(join(root, 'web', 'public', 'agent', name))));
  } catch {
    return false;
  }
}

// Git Bash on Windows rewrites arguments that look like paths; Docker needs them as they are.
const env = { ...process.env, MSYS_NO_PATHCONV: '1' };
const docker = (args, options = {}) => execFileSync('docker', args, { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], ...options });

if (process.env.PRISM_COMPOSE_DIR) {
  await checks(process.env.PRISM_COMPOSE_DIR);
} else {
  await run();
}

/** Starts the stack, runs the checks in a second process that trusts Caddy's certificate, and takes the stack down. */
async function run() {
  if (!process.argv.includes('--no-build')) {
    // When this working copy is the release that release/signatures.json signs, the image is built the way a
    // release is: the build inside it, on Linux, has to come out as the same files, or it stops. Otherwise the
    // image signs with a key of its own, thrown away with the build.
    const strict = isRelease();
    console.log(strict ? 'building the image as a release: its agent must be the one that was signed' : 'building the image, signed with a key made for this build');
    execFileSync('docker', ['build', '--build-arg', `PRISM_RELEASE=${strict ? 1 : 0}`, '--tag', IMAGE, root], { env, stdio: ['ignore', 'ignore', 'inherit'] });
  }
  const dir = mkdtempSync(join(tmpdir(), 'radar-prism-compose-'));
  const ca = join(dir, 'caddy-root.crt');
  if (OWN_PORT) {
    cpSync(join(root, 'selfhost', 'compose.port.yaml'), join(dir, 'compose.yaml'));
    cpSync(join(root, 'selfhost', 'Caddyfile.port'), join(dir, 'Caddyfile'));
    writeFileSync(join(dir, '.env'), `PRISM_DOMAIN=localhost\nPRISM_PORT=${HTTPS}\nPRISM_IMAGE=${IMAGE}\n`);
    // The files as shipped, answering on this machine only.
    writeFileSync(
      join(dir, 'compose.override.yaml'),
      `services:\n  caddy:\n    ports: !override\n      - "127.0.0.1:${HTTPS}:${HTTPS}"\n      - "127.0.0.1:${HTTPS}:${HTTPS}/udp"\n`,
    );
    // A certificate that signs itself, so that trusting it is trusting the server that has it.
    mkdirSync(join(dir, 'certs'));
    const subject = ['-subj', '/CN=localhost', '-addext', 'subjectAltName=DNS:localhost', '-addext', 'basicConstraints=critical,CA:TRUE'];
    docker(['run', '--rm', '--volume', `${join(dir, 'certs')}:/certs`, 'alpine/openssl', 'req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes', '-days', '2', ...subject, '-keyout', '/certs/privkey.pem', '-out', '/certs/fullchain.pem']);
    cpSync(join(dir, 'certs', 'fullchain.pem'), ca);
  } else {
    cpSync(join(root, 'selfhost', 'compose.yaml'), join(dir, 'compose.yaml'));
    cpSync(join(root, 'selfhost', 'Caddyfile'), join(dir, 'Caddyfile'));
    writeFileSync(join(dir, '.env'), `PRISM_DOMAIN=localhost\nPRISM_IMAGE=${IMAGE}\n`);
    // Ports 80 and 443 may be taken on this machine. Nothing else differs from the files as shipped.
    writeFileSync(
      join(dir, 'compose.override.yaml'),
      `services:\n  caddy:\n    ports: !override\n      - "127.0.0.1:${HTTPS}:443"\n      - "127.0.0.1:${HTTP}:80"\n`,
    );
  }
  const compose = (...args) => docker(['compose', '--project-name', PROJECT, '--project-directory', dir, ...args]);
  let status = 1;
  try {
    compose('down', '--volumes');
    console.log('starting the panel and Caddy');
    compose('up', '--detach');
    for (let i = 0; i < 60 && !OWN_PORT; i++) {
      try {
        writeFileSync(ca, compose('exec', 'caddy', 'cat', '/data/caddy/pki/authorities/local/root.crt'));
        break;
      } catch {
        await sleep(1000);
      }
    }
    status =
      spawnSync(process.execPath, [self], { env: { ...env, NODE_EXTRA_CA_CERTS: ca, PRISM_COMPOSE_DIR: dir, PRISM_COMPOSE_PORT: OWN_PORT ? '1' : '' }, stdio: 'inherit' }).status ?? 1;
    if (status) console.log('\n--- panel log ---\n' + compose('logs', '--tail', '40', 'panel'));
  } finally {
    try {
      compose('down', '--volumes');
    } catch (e) {
      console.error('could not take the stack down:', e.message);
    }
    rmSync(dir, { recursive: true, force: true });
  }
  process.exit(status);
}

async function checks(dir) {
  const compose = (...args) => docker(['compose', '--project-name', PROJECT, '--project-directory', dir, ...args]);
  let passes = 0;
  let failures = 0;
  const check = (name, ok, detail) => {
    if (ok) passes++;
    else failures++;
    console.log(ok ? `  ok    ${name}` : `  FAIL  ${name}${detail === undefined ? '' : '  ->  ' + JSON.stringify(detail)}`);
  };
  let cookie = '';
  const api = async (method, path, body) => {
    const headers = { Origin: ORIGIN };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (cookie) headers.Cookie = cookie;
    const res = await fetch(ORIGIN + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    let data = null;
    try {
      data = await res.json();
    } catch {
      // not JSON
    }
    return { status: res.status, data, setCookie: res.headers.getSetCookie()[0] ?? '' };
  };
  const totp = (secret, offsetMs = 0) => new OTPAuth.TOTP({ secret: OTPAuth.Secret.fromBase32(secret) }).generate({ timestamp: Date.now() + offsetMs });
  const ready = async () => {
    for (let i = 0; i < 60; i++) {
      try {
        if ((await fetch(ORIGIN + '/api/state')).ok) return true;
      } catch {
        // Caddy or the panel is not up yet
      }
      await sleep(1000);
    }
    return false;
  };

  console.log('over HTTPS, through Caddy');
  check('the panel answers on the HTTPS port', await ready());
  let r = await api('GET', '/api/state');
  check('it is a fresh panel, and knows it is on a server of its own', r.data?.setup === true && r.data.selfHosted === true, r.data);
  const page = await fetch(ORIGIN + '/');
  const html = await page.text();
  check(
    'the page comes with its security headers',
    page.status === 200 && page.headers.get('Content-Security-Policy')?.includes("default-src 'self'") && page.headers.get('Strict-Transport-Security'),
    [page.status, page.headers.get('Content-Security-Policy')],
  );
  const script = /src="(\/assets\/[^"]+\.js)"/.exec(html)?.[1];
  const asset = await fetch(ORIGIN + script);
  await asset.arrayBuffer();
  check(
    'scripts are compressed on the way and cached for good',
    ['zstd', 'gzip', 'br'].includes(asset.headers.get('Content-Encoding')) && asset.headers.get('Cache-Control')?.includes('immutable'),
    [script, asset.headers.get('Content-Encoding'), asset.headers.get('Cache-Control')],
  );
  if (OWN_PORT) {
    // There is no plain HTTP to send on. What there is to get right is the port browsers are told to find HTTP/3 on.
    check('HTTP/3 is offered on the same port', page.headers.get('Alt-Svc')?.includes(`h3=":${HTTPS}"`), page.headers.get('Alt-Svc'));
    const served = await new Promise((done, fail) => {
      const socket = connect({ host: 'localhost', port: HTTPS, servername: 'localhost' }, () => {
        done(socket.getPeerX509Certificate().fingerprint256);
        socket.end();
      });
      socket.on('error', fail);
    });
    const supplied = new X509Certificate(readFileSync(join(dir, 'certs', 'fullchain.pem'))).fingerprint256;
    check('the certificate served is the one supplied', served === supplied, [served, supplied]);
  } else {
    const plain = await fetch(`http://localhost:${HTTP}/`, { redirect: 'manual' });
    check('plain HTTP is sent to HTTPS', plain.status === 308 && plain.headers.get('Location')?.startsWith('https://localhost'), [plain.status, plain.headers.get('Location')]);
  }

  console.log('first start');
  const key = compose('exec', 'panel', 'setup-key').trim();
  const log = compose('logs', 'panel');
  check('the setup key is printed on the first start, and setup-key shows it again', /^[\w-]{43}$/.test(key) && log.includes(key), key.length);
  check('the secrets are kept where only the panel can read them', compose('exec', 'panel', 'stat', '-c', '%a %U', '/data/secrets.env').trim() === '600 prism');
  check('the panel does not run as root', compose('exec', 'panel', 'id', '-u').trim() === '10001');
  r = await api('POST', '/api/setup/begin', { token: 'x'.repeat(43), password: PASSWORD });
  check('a wrong setup key is refused', r.status === 403, r.status);
  r = await api('POST', '/api/setup/begin', { token: key, password: PASSWORD });
  const secret = r.data?.secret;
  check('the real one opens setup', r.status === 200 && /^[A-Z2-7]{32}$/.test(secret ?? ''), r.status);
  r = await api('POST', '/api/setup/finish', { token: key, code: totp(secret) });
  const recovery = r.data?.recoveryCodes ?? [];
  check(
    'setup signs in with a Secure, host-bound cookie, which only HTTPS allows',
    r.status === 200 && /^__Host-prism=[\w-]{43}; Path=\/; HttpOnly; Secure; SameSite=Strict/.test(r.setCookie),
    [r.status, r.setCookie.replace(/=[\w-]{43}/, '=...')],
  );
  cookie = r.setCookie.split(';')[0];
  const evil = await fetch(ORIGIN + '/api/login', { method: 'POST', headers: { Origin: 'https://evil.example', 'Content-Type': 'application/json' }, body: '{}' });
  check('a request from another site is refused', evil.status === 403, evil.status);

  console.log('an agent, over the same HTTPS');
  r = await api('POST', '/api/servers', { name: 'compose box', place: { lat: 35.69, lon: 139.69, country: 'JP', city: '' } });
  const id = r.data?.id;
  const token = r.data?.token;
  check('a server can be added', r.status === 201 && /^[0-9a-f]{12}\.[\w-]{43}$/.test(token ?? ''), r.status);
  r = await api('GET', '/api/quota');
  check('there is no Cloudflare allowance to count here', r.status === 404, r.status);

  const arch = docker(['version', '--format', '{{.Server.Arch}}']).trim() === 'arm64' ? 'arm64' : 'amd64';
  const name = `prism-agent-linux-${arch}`;
  const binary = Buffer.from(await (await fetch(`${ORIGIN}/agent/${name}`)).arrayBuffer());
  const sums = await (await fetch(ORIGIN + '/agent/SHA256SUMS')).text();
  const sum = createHash('sha256').update(binary).digest('hex');
  check('the panel hands out the agent, and its checksum matches', binary.length > 1_000_000 && sums.includes(`${sum}  ${name}`), [binary.length, sums]);
  const bytes = async (path) => Buffer.from(await (await fetch(ORIGIN + path)).arrayBuffer());
  const installer = await bytes('/agent/install.sh');
  const signer = (await bytes('/agent/release.pub')).toString().trim();
  check(
    'and the installer, with a signature that the key served beside it checks',
    installer.toString().startsWith('#!/bin/sh') && verify(installer, await bytes('/agent/install.sh.sig'), signer) && verify(Buffer.from(sums), await bytes('/agent/SHA256SUMS.sig'), signer),
    [installer.toString().slice(0, 20), signer],
  );
  check('the installer names the checksum of the agent, so its signature covers the agent too', installer.toString().includes(`SUM_${arch}='${sum}'`), sum);
  const kept = readRelease();
  if (kept && SIGNED.every((name) => kept.files[name]?.sha256 === sha256(name === 'install.sh' ? installer : Buffer.from(sums)))) {
    check('built inside the image, they are the files the release signed, under the release key', signer === kept.key, signer);
  } else {
    console.log('  note  this image is not the signed release: its installer is signed with a key made for the build');
  }
  const old = await (await fetch(ORIGIN + '/install.sh')).text();
  check('the address the installer used to be at now only says where it went', old.includes('nothing was changed on this machine') && !old.includes('systemctl'), old.slice(0, 80));

  // The agent runs in Caddy's network namespace, where "localhost" is Caddy itself, and is told to trust Caddy's certificate.
  const caddy = compose('ps', '--quiet', 'caddy').trim();
  writeFileSync(join(dir, 'agent'), binary);
  writeFileSync(join(dir, 'token'), token);
  const agentBox = docker(['create', '--network', `container:${caddy}`, '--env', 'SSL_CERT_FILE=/ca.crt', '--env', `PRISM_SERVER=https://localhost${OWN_PORT ? ':' + HTTPS : ''}`, 'debian:12-slim', '/agent', '-token-file', '/token', '-interval', '1s']).trim();
  let agentLog = '';
  try {
    for (const [from, to] of [['agent', '/agent'], ['token', '/token'], ['caddy-root.crt', '/ca.crt']]) docker(['cp', join(dir, from), `${agentBox}:${to}`]);
    const started = spawnSync('docker', ['start', agentBox], { env, encoding: 'utf8' });
    if (started.status) agentLog = started.stderr;

    const ws = new WebSocket(`wss://localhost:${HTTPS}/ws`, { headers: { Cookie: cookie, Origin: ORIGIN } });
    const messages = [];
    ws.addEventListener('message', (e) => messages.push(JSON.parse(e.data)));
    await sleep(6000);
    agentLog += docker(['logs', agentBox], { stdio: ['ignore', 'pipe', 'pipe'] }) + spawnSync('docker', ['logs', agentBox], { env, encoding: 'utf8' }).stderr;
    const listed = messages.find((m) => m.type === 'init')?.servers?.find((s) => s.id === id);
    check('the dashboard socket opens through Caddy and lists the server', listed !== undefined, messages.map((m) => m.type));
    const samples = messages.filter((m) => m.type === 'sample' && m.id === id);
    check('the agent connects over HTTPS and its readings arrive live', samples.length >= 3, { samples: samples.length, agentLog: agentLog.slice(-400) });
    r = await api('GET', '/api/servers');
    const seen = r.data?.servers?.find((s) => s.id === id);
    check('the server is online, on Linux, in the country picked for it', seen?.online === true && seen.host?.os === 'linux' && seen.geo?.country === 'JP', seen);
    ws.close();
  } finally {
    spawnSync('docker', ['rm', '--force', agentBox], { env });
  }

  r = await api('GET', '/api/audit');
  const who = r.data?.entries?.map((e) => e.who).filter(Boolean) ?? [];
  check('the panel is told each client\'s address by Caddy', who.length > 0 && who.every((w) => /^(\d{1,3}\.){3}\d{1,3}$|^[0-9a-f:]+::\/64$/.test(w)), who.slice(0, 3));

  console.log('restart');
  compose('restart', 'panel');
  check('the panel comes back', await ready());
  r = await api('GET', '/api/state');
  check('still set up and still signed in: the database and the secrets were kept', r.data?.setup === false && r.data.authed === true, r.data);
  check('the setup key did not change', compose('exec', 'panel', 'setup-key').trim() === key);
  cookie = '';
  r = await api('POST', '/api/login', { password: PASSWORD, code: totp(secret, 30_000) });
  check('the authenticator still works, so its sealed secret can still be opened', r.status === 200, r.status);

  // The steps the self-hosting guide gives for moving the panel: pack the volume, and unpack it into an empty one.
  console.log('backup and restore');
  const volume = `${PROJECT}_data`;
  const mounts = ['--volume', `${volume}:/data`, '--volume', `${dir}:/backup`];
  const stopped = Date.now();
  compose('stop', 'panel');
  check('the panel stops promptly when asked', Date.now() - stopped < 8000, Date.now() - stopped);
  docker(['run', '--rm', ...mounts, 'debian:12-slim', 'tar', 'czf', '/backup/prism-data.tar.gz', '-C', '/data', '.']);
  compose('down');
  docker(['volume', 'rm', volume]);
  compose('create');
  docker(['run', '--rm', ...mounts, 'debian:12-slim', 'tar', 'xzf', '/backup/prism-data.tar.gz', '-C', '/data']);
  compose('up', '--detach');
  check('the panel starts on the restored volume', await ready());
  check('with the same secrets', compose('exec', 'panel', 'setup-key').trim() === key);
  cookie = '';
  r = await api('POST', '/api/login', { password: PASSWORD, code: recovery[0]?.toLowerCase() });
  check('and the same account', r.status === 200, r.status);
  cookie = r.setCookie.split(';')[0];
  r = await api('GET', '/api/servers');
  check('and the same servers', r.data?.servers?.length === 1 && r.data.servers[0].id === id, r.data?.servers?.length);

  console.log(`\n${passes} passed, ${failures} failed`);
  process.exit(failures ? 1 : 0);
}
