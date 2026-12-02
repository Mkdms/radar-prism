// Installs the agent on each popular Linux system, in Docker, against a throwaway panel:
//
//   pnpm build && pnpm test:systems            every container system below
//   pnpm test:systems rocky9 debian12-arm64    only the named ones
//   pnpm test:systems rocky9-vm centos7-vm     the whole machines, which run only when named
//
// The first run downloads each system's image, which takes a while.
//
// Containers: most systems boot their real systemd, so the service is started,
// sandboxed, updated and removed the way it would be on a server. CentOS 7's
// systemd is too old to boot in a container on a current host, so there the
// installer runs against a stand-in for systemctl and the agent is started by
// hand. Containers share this machine's kernel and run without SELinux.
// arm64 runs under emulation when this machine is not arm64, which is slow.
//
// Whole machines ("-vm"): the system's official cloud image under QEMU, inside
// a container. Its own kernel, its own systemd as the first process, SELinux
// enforcing. Emulated in software, so booting takes minutes.
//
// The agent is installed with the lines the panel gives to paste, as the panel writes them
// (web/src/lib/install.ts): each system checks the installer's signature with its own openssl
// before running it. The container images are the systems' smallest, and several come without
// the openssl command, so it is added to them here; the whole machines are the systems as they
// are installed, and are used as they come.
//
// What none of this shows: a panel reached over https.
import { spawn, spawnSync } from 'node:child_process';
import { createHmac, createPrivateKey } from 'node:crypto';
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { KEY_LINE, SETUP, verifiedLines } from '../../web/src/lib/install.ts';
import { newKey, publicLine } from '../signing.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '..', '..');
const workerDir = join(root, 'worker');
// Set PRISM_TEST_PORT to run several of these side by side, each on its own systems.
const PORT = Number(process.env.PRISM_TEST_PORT ?? 8797);
const SOAK = Number(process.env.PRISM_SOAK ?? 0);
const ORIGIN = `http://127.0.0.1:${PORT}`;
// The panel as the systems see it: a forwarder on their own loopback, since the agent refuses plain http anywhere else.
const INSIDE = 'http://127.0.0.1:8787';
const PASSWORD = 'correct horse battery staple';

const apt = (image) =>
  `FROM ${image}\nRUN apt-get update -qq && apt-get install -y -qq --no-install-recommends systemd systemd-sysv curl ca-certificates openssl procps >/dev/null && rm -rf /var/lib/apt/lists/*\nCMD ["/sbin/init"]\n`;
const dnf = (image) => `FROM ${image}\nRUN dnf -y -q install systemd procps-ng shadow-utils openssl >/dev/null && dnf clean all >/dev/null\nCMD ["/usr/sbin/init"]\n`;
// CentOS 7 is past its end of life, and its packages have moved to the archive.
const CENTOS7 =
  'FROM centos:7\nRUN sed -i -e "s|^mirrorlist=|#mirrorlist=|" -e "s|^#baseurl=http://mirror.centos.org|baseurl=http://vault.centos.org|" /etc/yum.repos.d/CentOS-Base.repo && yum -y -q install openssl >/dev/null && yum clean all >/dev/null\nCMD ["sleep", "infinity"]\n';
// Where the whole machines run: QEMU, the tool that writes first-boot settings, and ssh.
const VM_HOST =
  'FROM debian:12\nRUN apt-get update -qq && apt-get install -y -qq --no-install-recommends qemu-system-x86 qemu-utils cloud-image-utils genisoimage openssh-client curl ca-certificates >/dev/null && rm -rf /var/lib/apt/lists/*\nCMD ["sleep", "infinity"]\n';
// The downloaded machine images are kept in this Docker volume between runs. Remove it with: docker volume rm prism-test-vm
const VM_CACHE = 'prism-test-vm';

const SYSTEMS = [
  { key: 'rocky9', arch: 'amd64', file: dnf('rockylinux:9') },
  { key: 'rocky8', arch: 'amd64', file: dnf('rockylinux:8') },
  { key: 'alma9', arch: 'amd64', file: dnf('almalinux:9') },
  { key: 'alma8', arch: 'amd64', file: dnf('almalinux:8') },
  { key: 'centos-stream9', arch: 'amd64', file: dnf('quay.io/centos/centos:stream9') },
  { key: 'centos7', arch: 'amd64', file: CENTOS7, stub: true },
  { key: 'debian12', arch: 'amd64', file: apt('debian:12') },
  { key: 'ubuntu2404', arch: 'amd64', file: apt('ubuntu:24.04') },
  // systemd 237: older than the system call group the service file names on newer systems.
  { key: 'ubuntu1804', arch: 'amd64', file: apt('ubuntu:18.04') },
  { key: 'debian12-arm64', arch: 'arm64', file: apt('debian:12') },
  { key: 'ubuntu2404-arm64', arch: 'arm64', file: apt('ubuntu:24.04') },
  { key: 'rocky9-arm64', arch: 'arm64', file: dnf('rockylinux:9') },
  {
    key: 'rocky9-vm',
    arch: 'amd64',
    file: VM_HOST,
    vm: {
      image: 'rocky9',
      url: 'https://dl.rockylinux.org/pub/rocky/9/images/x86_64/Rocky-9-GenericCloud-Base.latest.x86_64.qcow2',
      sums: 'https://dl.rockylinux.org/pub/rocky/9/images/x86_64/CHECKSUM',
      listed: '(Rocky-9-GenericCloud-Base.latest.x86_64.qcow2)',
    },
  },
  {
    key: 'centos7-vm',
    arch: 'amd64',
    file: VM_HOST,
    vm: {
      image: 'centos7',
      url: 'https://cloud.centos.org/centos/7/images/CentOS-7-x86_64-GenericCloud-2211.qcow2c',
      sums: 'https://cloud.centos.org/centos/7/images/sha256sum.txt',
      listed: 'CentOS-7-x86_64-GenericCloud-2211.qcow2c',
    },
  },
];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const env = { ...process.env, MSYS_NO_PATHCONV: '1' };

function docker(args, { input, timeout = 120_000 } = {}) {
  const r = spawnSync('docker', args, { input, encoding: 'utf8', env, timeout, maxBuffer: 32 * 1024 * 1024 });
  // "out" is what the command printed; "all" adds its error stream, for showing when something fails.
  const out = (r.stdout ?? '').trim();
  return { code: r.status ?? 1, out, all: `${out}\n${r.stderr ?? ''}`.trim() };
}

// The containers that hold a whole machine: a shell line for them goes on to the machine over ssh.
const machines = new Set();
/**
 * Runs a shell line inside a system. In a container directly. Older systemd tools turn on debug
 * output when the kernel was started with "debug", as the one under Docker Desktop is, so that is
 * turned down. In a whole machine over ssh, with the line sent encoded so that no quoting is lost.
 */
const inside = (name, line, opts) =>
  machines.has(name)
    ? docker(['exec', name, 'ssh', '-n', '-F', '/vm/ssh.conf', 'vm', `sh -c "$(echo ${Buffer.from(line, 'utf8').toString('base64')} | base64 -d)"`], opts)
    : docker(['exec', '-e', 'SYSTEMD_LOG_LEVEL=notice', name, 'sh', '-c', line], opts);

// The authenticator code for the panel's sign-up, without a dependency.
function totp(secret) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = '';
  for (const c of secret.replace(/=+$/, '')) bits += alphabet.indexOf(c).toString(2).padStart(5, '0');
  const key = Buffer.from(bits.match(/.{8}/g).map((b) => parseInt(b, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30_000)));
  const mac = createHmac('sha1', key).update(counter).digest();
  const at = mac[19] & 15;
  return String((mac.readUInt32BE(at) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}

let cookie = '';
// The key the panel's installer is signed with, as the panel serves it. Read once the panel is up.
let releaseKey = '';
// The panel's own lines, for a system that is root already, with what the installer is to find in its environment.
const pasted = (key, env = '') => verifiedLines(INSIDE, key).replace('sudo sh', `${env}sh`);
async function api(method, path, body) {
  const headers = { Origin: ORIGIN };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (cookie) headers.Cookie = cookie;
  let res;
  for (let attempt = 1; ; attempt++) {
    try {
      res = await fetch(ORIGIN + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
      break;
    } catch (err) {
      if (attempt === 4) throw err;
      await sleep(1500);
    }
  }
  let data = null;
  try {
    data = await res.json();
  } catch {
    // not JSON
  }
  return { status: res.status, data, setCookie: res.headers.getSetCookie()[0] ?? '' };
}

async function until(probe, ms, every = 1000) {
  const deadline = Date.now() + ms;
  for (;;) {
    const got = await probe();
    if (got) return got;
    if (Date.now() > deadline) return null;
    await sleep(every);
  }
}

const serverState = async (id) => (await api('GET', '/api/servers')).data?.servers?.find((s) => s.id === id);

/** Fetches a machine image into the cache unless it is there, and compares it with the checksum its publisher lists. */
function fetchMachineImage(name, vm) {
  const script = `set -e
cd /cache
want="$(curl -fsSL --retry 3 '${vm.sums}' | grep -F '${vm.listed}' | grep -oE '[0-9a-f]{64}' | head -n 1)"
[ -n "$want" ] || { echo "no checksum is listed for ${vm.listed}"; exit 1; }
for attempt in 1 2; do
  [ -s ${vm.image}.qcow2 ] || { curl -fsSL --retry 3 -o ${vm.image}.part '${vm.url}' && mv ${vm.image}.part ${vm.image}.qcow2; }
  got="$(sha256sum ${vm.image}.qcow2 | cut -d' ' -f1)"
  [ "$want" = "$got" ] && { echo verified; exit 0; }
  # A newer image may have been published since this one was cached: fetch it once more.
  rm -f ${vm.image}.qcow2
done
echo "checksum mismatch: listed $want, downloaded $got"
exit 1`;
  return docker(['exec', '-i', name, 'sh', '-s'], { input: script, timeout: 3_600_000 });
}

async function runSystem(sys) {
  const name = `prism-it-${sys.key}`;
  const image = sys.vm ? 'prism-test:vm' : `prism-test:${sys.key}`;
  const checks = [];
  const notes = [];
  const check = (what, ok, detail) => {
    checks.push({ what, ok });
    console.log(`  ${ok ? 'ok  ' : 'FAIL'}  ${what}${ok || detail === undefined ? '' : '  ->  ' + String(detail).slice(0, 600)}`);
    return ok;
  };
  const done = (extra = {}) => ({ key: sys.key, arch: sys.arch, stub: !!sys.stub, vm: !!sys.vm, failed: checks.filter((c) => !c.ok).map((c) => c.what), count: checks.length, notes, ...extra });

  console.log(`\n== ${sys.key} (${sys.arch}${sys.stub ? ', without systemd' : ''}${sys.vm ? ', a whole machine' : ''})`);
  docker(['rm', '-f', name, name + '-fwd']);
  machines.delete(name);
  const built = docker(['build', '-q', '--platform', `linux/${sys.arch}`, '-t', image, '-'], { input: sys.file, timeout: 1_500_000 });
  if (!check('the system image builds', built.code === 0, built.all)) return done();

  const run = sys.vm
    ? ['run', '-d', '--name', name, '-v', `${VM_CACHE}:/cache`, image]
    : sys.stub
      ? ['run', '-d', '--name', name, '--platform', `linux/${sys.arch}`, image]
      : ['run', '-d', '--name', name, '--platform', `linux/${sys.arch}`, '--privileged', '--cgroupns=host', '-v', '/sys/fs/cgroup:/sys/fs/cgroup:rw', '--tmpfs', '/run', '--tmpfs', '/run/lock', image];
  const started = docker(run);
  if (!check('the container starts', started.code === 0, started.all)) return done();

  try {
    let version = '';
    if (sys.vm) {
      const fetched = fetchMachineImage(name, sys.vm);
      if (!check("the machine image matches its publisher's checksum", fetched.code === 0 && /verified$/.test(fetched.out), fetched.all)) return done();
      const boot = docker(['exec', '-i', name, 'sh', '-s', '--', sys.vm.image, String(PORT)], { input: readFileSync(join(here, 'vm-boot.sh'), 'utf8').replaceAll('\r', ''), timeout: 1_800_000 });
      if (!check('the machine boots and answers over ssh', boot.code === 0, boot.all)) return done();
      notes.push(`the machine ${boot.out.split('\n').at(-1)}`);
      machines.add(name);
    } else if (sys.stub) {
      // The stand-in records what the installer asks of systemd, and answers the version question as the real one would.
      inside(name, `printf '#!/bin/sh\\n[ "$1" = --version ] && exec /usr/bin/systemctl --version\\necho "systemctl $*" >> /tmp/systemctl.log\\n' > /usr/local/bin/systemctl && chmod +x /usr/local/bin/systemctl`);
      version = inside(name, '/usr/bin/systemctl --version 2>/dev/null | head -1').out;
    }
    if (!sys.stub) {
      const up = await until(async () => /^(running|degraded)$/m.test(inside(name, 'systemctl is-system-running').out), sys.vm ? 600_000 : 180_000, 2000);
      if (!check('systemd boots', !!up, inside(name, 'systemctl is-system-running; systemctl --failed --no-pager | head -5').out)) return done();
      version = inside(name, 'systemctl --version | head -1').out;
    }
    // Which settings the service file should carry depends on how old this systemd is.
    const sd = Number(/systemd (\d+)/.exec(version)?.[1] ?? 0);
    const machine = inside(name, 'uname -m').out;
    check(`the system is ${sys.arch}`, machine === (sys.arch === 'arm64' ? 'aarch64' : 'x86_64'), machine);
    if (sys.vm) {
      const mode = inside(name, 'getenforce').out;
      check('SELinux is enforcing', mode === 'Enforcing', mode);
    } else {
      const forward = docker(['run', '-d', '--name', name + '-fwd', '--network', `container:${name}`, 'alpine/socat', 'TCP-LISTEN:8787,bind=127.0.0.1,fork,reuseaddr', `TCP:host.docker.internal:${PORT}`]);
      check('the forwarder to the panel starts', forward.code === 0, forward.all);
    }
    const reach = await until(async () => inside(name, `curl -fsS -o /dev/null ${INSIDE}/agent/install.sh && echo ok`).out.endsWith('ok'), 30_000);
    if (!check('the system reaches the panel', !!reach, inside(name, `curl -fsS -o /dev/null ${INSIDE}/agent/install.sh 2>&1; true`).all)) return done({ version });
    const tool = inside(name, 'openssl version').out;
    if (!check('the system has the openssl command, which checks the installer', /SSL/.test(tool), tool)) return done({ version });
    notes.push(`checks signatures with ${tool.replace(/\s*\(.*/, '')}`);

    const made = await api('POST', '/api/servers', { name: sys.key, group: 'install test' });
    const { id, token } = made.data ?? {};
    if (!check('the panel issues a token', made.status === 201 && !!token, made.status)) return done({ version });

    // The same lines with a key that did not sign the installer: this system's openssl has to refuse it, and nothing may run.
    const forged = inside(name, pasted(publicLine(createPrivateKey(newKey())), `PRISM_TOKEN='${token}' `), { timeout: 300_000 });
    const untouched = inside(name, `ls -d /etc/radar-prism /usr/local/bin/prism-agent ${SETUP} 2>/dev/null; true`).out;
    check('an installer that the key in the pasted lines did not sign is not run', forged.code !== 0 && !/Downloading/.test(forged.all) && untouched === '', forged.all + untouched);

    // The lines the panel gives, with the token in the environment because there is no terminal here.
    const install = inside(name, pasted(releaseKey, `PRISM_TOKEN='${token}' `), { timeout: 300_000 });
    if (!check('the installer is checked against the release key, runs and finishes', install.code === 0 && /Verified OK/.test(install.all) && /installed and running/.test(install.out), install.all)) return done({ version });

    const files = inside(name, `stat -c '%a %U:%G' /etc/radar-prism /etc/radar-prism/token /etc/radar-prism/agent.env /usr/local/bin/prism-agent /etc/radar-prism/release.pub ${SETUP} | tr '\\n' ' '`).out;
    check('files have the intended owners and modes', files === '750 root:prism-agent 640 root:prism-agent 640 root:prism-agent 755 root:root 644 root:root 755 root:root', files);
    const trusted = inside(name, 'cat /etc/radar-prism/release.pub').out;
    check('the release key is kept on the system, for updates to be checked with', trusted === releaseKey, trusted);
    const account = inside(name, `getent passwd prism-agent | cut -d: -f7; su -s /bin/sh nobody -c 'cat /etc/radar-prism/token' >/dev/null 2>&1 && echo LEAK || echo closed`).out;
    check('the account has no login shell, and others cannot read the token', /(nologin|false)\s+closed$/.test(account), account);

    // A systemd that cannot read "strict" or the system call group must not be handed them:
    // the first would leave the file system open, the second would stop the agent from starting.
    const unit = inside(name, 'cat /etc/systemd/system/prism-agent.service').out;
    const wantProtect = sd >= 232 ? 'strict' : 'full';
    const hasFilter = /^SystemCallFilter=@system-service$/m.test(unit);
    check(
      `the service file fits systemd ${sd}: ProtectSystem=${wantProtect}, ${sd >= 239 ? 'with' : 'without'} the system call filter`,
      new RegExp(`^ProtectSystem=${wantProtect}$`, 'm').test(unit) && hasFilter === sd >= 239 && /^RestrictAddressFamilies=AF_INET AF_INET6$/m.test(unit) && /^NoNewPrivileges=yes$/m.test(unit),
      unit.split('\n').filter((l) => /^(ProtectSystem|SystemCall|RestrictAddress|NoNewPriv)/.test(l)).join(' | '),
    );

    if (sys.stub) {
      const calls = inside(name, 'cat /tmp/systemctl.log').out;
      check('the installer asks systemd to enable and start the service', /daemon-reload/.test(calls) && /enable prism-agent/.test(calls) && /restart prism-agent/.test(calls), calls);
      notes.push("NOT CHECKED: this system's systemd cannot run in a container here, so nothing read the service file or started the service. The whole machine (centos7-vm) checks that.");
      docker(['exec', '-d', name, 'su', '-s', '/bin/sh', 'prism-agent', '-c', 'set -a; . /etc/radar-prism/agent.env; set +a; exec /usr/local/bin/prism-agent']);
    } else {
      // Asked without "--value", which systemd before 230 does not have.
      const show = (prop) => inside(name, `systemctl show -p ${prop} prism-agent | cut -d= -f2`).out.trim();
      const active = await until(async () => inside(name, 'systemctl is-active prism-agent').out === 'active', 60_000);
      check('the service is active', !!active, inside(name, 'systemctl status prism-agent --no-pager -n 20').out);
      const pid = show('MainPID');
      const who = inside(name, `ps -o user= -p ${pid}`).out.trim();
      check('the agent runs as prism-agent, not root', who === 'prism-agent', who);
      const proc = inside(name, `grep -E '^(NoNewPrivs|CapEff|CapBnd|Seccomp):' /proc/${pid}/status | tr -s '\\t\\n' ' '`).out + ' ';
      // Kernels before 4.10 do not list NoNewPrivs; there the capabilities are what can be read.
      const listsNoNew = /NoNewPrivs:/.test(proc);
      check('the sandbox is in force: no capabilities, no new privileges', (!listsNoNew || /NoNewPrivs: 1/.test(proc)) && /CapEff: 0+ /.test(proc) && /CapBnd: 0+ /.test(proc), proc);
      if (!listsNoNew) notes.push('NOT CHECKED: this kernel does not report the no-new-privileges flag of a process');
      notes.push(`process limits: ${proc.trim()}`);
      const journal = inside(name, 'journalctl -b --no-pager 2>/dev/null | grep -F "prism-agent.service" | grep -iE "Unknown (lvalue|key)|ignoring" || true').out;
      const ignored = [...journal.matchAll(/Unknown (?:lvalue|key name) '(\w+)'|Failed to parse [^,]*, ignoring: (\S+)/g)].map((m) => m[1] ?? m[2]);
      if (ignored.length) notes.push(`systemd here ignores: ${[...new Set(ignored)].join(', ')}`);

      // To see what the limits of the installed service do, a second service is made from a copy of it,
      // limits and all, that runs one other command once. What that command printed is read from the journal:
      // found by what the lines say, not by unit, because an old journald cannot tell which unit a line came
      // from once the process that wrote it is gone, and then the last line of a short command is not filed under it.
      const under = (tag, command, read) => {
        const unitName = `prism-probe-${tag}`;
        const copy =
          `sed -e 's|^ExecStart=.*|ExecStart=${command}|' -e '/^Restart/d' -e '/^EnvironmentFile=/d' -e 's|^\\[Service\\]|[Service]\\nType=oneshot|' ` +
          `/etc/systemd/system/prism-agent.service >/etc/systemd/system/${unitName}.service`;
        const ran = inside(name, `${copy} && systemctl daemon-reload && systemctl start ${unitName} 2>&1; sleep 2; journalctl -b -o cat --no-pager ${read}`, { timeout: 300_000 });
        inside(name, `rm -f /etc/systemd/system/${unitName}.service; systemctl daemon-reload`);
        return ran;
      };

      // Writing: read-only is the answer for the system directories, and with "strict" for everything else too.
      const wrote = under('fs', '/bin/sh -c "touch /usr/prism-x; touch /etc/prism-x; touch /var/lib/prism-x; true"', "2>&1 | grep -F 'prism-x' | tail -n 6").all;
      const readOnly = (dir) => new RegExp(`${dir}/prism-x.*Read-only file system`).test(wrote);
      const closed = sd >= 232 ? ['/usr', '/etc', '/var/lib'] : ['/usr', '/etc'];
      check(`the file system is read-only to the service (${closed.join(', ')})`, closed.every(readOnly), wrote.slice(-500));
      const stray = inside(name, 'ls /usr/prism-x /etc/prism-x /var/lib/prism-x 2>/dev/null; true').out;
      check('and nothing was written', stray === '', stray);

      // The service reaches the test panel by address, so it never looks a name up. A real panel has a
      // name. So the agent is run once more under the same limits, only to print what it would send,
      // with a latency target given by name. The name has to resolve and connect.
      const probe = under('net', `/usr/local/bin/prism-agent -print -ping probe=host.docker.internal:${PORT}`, `-t prism-agent 2>&1 | grep -F '"type":"sample"' | tail -n 1`);
      let ms = -1;
      let sent = {};
      try {
        sent = JSON.parse(probe.out.split(/\r?\n/).findLast((l) => l.startsWith('{"type":"sample"')));
        ms = sent.ping?.[0]?.ms ?? -1;
      } catch {}
      check('under the same limits, the agent looks up a name and connects to it', ms >= 0, probe.all.slice(-400));
      // The same reading says what else the limits let the agent see: the disks' counters and the packet counters.
      const rates = [sent.disk?.read, sent.disk?.write, sent.disk?.readOps, sent.disk?.writeOps, sent.rxPackets, sent.txPackets];
      check("and it reads the disks' counters and the packet counters", rates.every((v) => typeof v === 'number' && v >= 0), { disk: sent.disk, rxPackets: sent.rxPackets, txPackets: sent.txPackets });
      const byFile = inside(name, 'grep -c host.docker.internal /etc/hosts || true').out.trim() !== '0';
      notes.push(byFile ? 'NOT CHECKED: the name came from /etc/hosts, so no DNS query was made under the limits' : `name lookup under the limits went to the DNS server in resolv.conf (${inside(name, "awk '/^nameserver/{print $2}' /etc/resolv.conf | tr '\\n' ' '").out.trim()})`);

      if (sys.vm) {
        // SELinux: which label the agent runs under, which the installed files got, and whether anything about them was refused.
        notes.push(`SELinux: agent runs as ${inside(name, `ps -o label= -p ${pid}`).out.trim()}`);
        notes.push(`SELinux: files ${inside(name, "ls -Z /usr/local/bin/prism-agent /etc/radar-prism/token /etc/systemd/system/prism-agent.service | awk '{print $(NF-1), $NF}' | tr '\\n' ' '").out.trim()}`);
        const denied = inside(name, "grep -h 'denied' /var/log/audit/audit.log 2>/dev/null | grep -i 'prism' ; true").out;
        check('SELinux refused nothing the agent or its installer did', denied === '', denied);
      }
    }

    const online = await until(async () => {
      const s = await serverState(id);
      return s?.online && s.host ? s : null;
    }, 90_000);
    check('the panel sees the server online', !!online);
    if (online) {
      check('it reports the right CPU type', online.host.arch === sys.arch, online.host.arch);
      // The containers are Docker's. The whole machines are emulated by QEMU in software, with no KVM under them.
      const runsOn = sys.vm ? 'qemu' : 'docker';
      check(`it names what it runs on (${runsOn})`, online.host.virt === runsOn, online.host.virt);
      notes.push(`reports "${online.host.platform}", kernel ${online.host.kernel}, virt "${online.host.virt}"`);
    }
    // A reading is [time, cpu %, memory %, bytes in per second, bytes out per second].
    const sample = await until(async () => (await api('GET', '/api/recent')).data?.[id]?.at(-1), 30_000);
    check('readings arrive', Array.isArray(sample) && sample[2] > 0, JSON.stringify(sample ?? null));

    if (!sys.stub) {
      await sleep(15_000);
      const steady = inside(name, 'systemctl is-active prism-agent; systemctl show -p NRestarts prism-agent | cut -d= -f2').out.split(/\s+/);
      // NRestarts is missing before systemd 235; an empty answer is not a restart.
      check('the service stays up without restarting', steady[0] === 'active' && (steady[1] ?? '0') === '0', steady.join(' '));
    }

    // The panel offers what is installed, so an update has nothing to put in place. It still fetches the
    // installer and checks it with the key kept on the system, which is the part that differs between systems.
    const update = inside(name, `${SETUP} update`, { timeout: 300_000 });
    check('an update checks what the panel offers with the key kept here, and finds nothing newer', update.code === 0 && /already at version/.test(update.out), update.all);
    // Installing over an agent that is there is what a newer installer does on an update, and what brings an agent from before 0.2.8 up.
    const again = inside(name, pasted(releaseKey), { timeout: 300_000 });
    const kept = inside(name, 'cat /etc/radar-prism/token').out === token;
    check('installing again keeps the token', again.code === 0 && /Keeping the token/.test(again.out) && kept, again.all);
    if (!sys.stub) {
      const back = await until(async () => inside(name, 'systemctl is-active prism-agent').out === 'active' && (await serverState(id))?.online, 60_000);
      check('the service is back after the update', !!back);
    }

    // What the agent costs the server it runs on. PRISM_SOAK=<seconds> lets it run that long first, for a steadier figure.
    if (!sys.stub) {
      if (SOAK > 0) await sleep(SOAK * 1000);
      // Read from /proc alone: the smaller systems have neither ps nor pgrep. Field 22 is when the process started, in ticks since boot.
      const cost = inside(
        name,
        "p=$(systemctl show -p MainPID prism-agent | cut -d= -f2); awk -v up=\"$(cut -d' ' -f1 /proc/uptime)\" '{ print $14 + $15, up - $22 / 100 }' /proc/$p/stat; awk '/VmRSS/ { print $2 }' /proc/$p/status",
      ).out.split(/\s+/).map(Number);
      const [ticks, seconds, rssKb] = cost;
      // Only after a soak: the first seconds of a process say nothing about what it costs to keep running.
      if (cost.length === 3 && seconds >= 60) {
        // Linux counts processor time in hundredths of a second.
        notes.push(`the agent, ${Math.round(seconds)} s after it started: ${(rssKb / 1024).toFixed(1)} MB of memory, ${(ticks / 100).toFixed(2)} s of processor time (${(ticks / seconds).toFixed(2)}% of one core)`);
      }
    }

    const removed = inside(name, `${SETUP} uninstall`, { timeout: 120_000 });
    if (sys.stub) inside(name, 'pkill -x prism-agent || true');
    const left = inside(name, 'ls -d /etc/radar-prism /usr/local/bin/prism-agent* /usr/local/sbin/prism-agent* /etc/systemd/system/prism-agent.service* /etc/systemd/system/*/prism-agent.service 2>/dev/null; id prism-agent 2>/dev/null; getent group prism-agent; pgrep -x prism-agent; true').out;
    check('uninstall removes the service, the files and the account', removed.code === 0 && left === '', left || removed.all);
    if (!sys.stub) {
      const known = inside(name, "systemctl list-unit-files --no-legend 'prism-agent*'; systemctl list-units --all --no-legend 'prism-agent*'; true").out;
      check('and systemd no longer knows the service', known === '', known);
    }
    const gone = await until(async () => (await serverState(id))?.online === false, 60_000);
    check('the panel sees the server go offline', !!gone);
    return done({ version, platform: online?.host.platform ?? '' });
  } finally {
    docker(['rm', '-f', name, name + '-fwd']);
    machines.delete(name);
  }
}

async function main() {
  if (!existsSync(join(root, 'web', 'dist', 'agent', 'install.sh.sig')) || !existsSync(join(root, 'web', 'dist', 'agent', 'release.pub'))) {
    console.error('web/dist has no installer or agent builds. Run "pnpm build" first.');
    process.exit(1);
  }
  if (docker(['version', '--format', '{{.Server.Version}}']).code !== 0) {
    console.error('Docker is not running.');
    process.exit(1);
  }
  const setupToken = /^SETUP_TOKEN=(.+)$/m.exec(readFileSync(join(workerDir, '.dev.vars'), 'utf8'))?.[1]?.trim();
  if (!setupToken) {
    console.error('worker/.dev.vars has no SETUP_TOKEN');
    process.exit(1);
  }
  const wanted = process.argv.slice(2);
  const unknown = wanted.filter((k) => !SYSTEMS.some((s) => s.key === k));
  if (unknown.length) {
    console.error(`Unknown system: ${unknown.join(', ')}. Known: ${SYSTEMS.map((s) => s.key).join(', ')}`);
    process.exit(1);
  }
  // The whole machines take long, so they run only when asked for by name.
  const systems = wanted.length ? SYSTEMS.filter((s) => wanted.includes(s.key)) : SYSTEMS.filter((s) => !s.vm);
  if (systems.some((s) => s.vm)) docker(['volume', 'create', VM_CACHE]);

  const state = mkdtempSync(join(tmpdir(), 'radar-prism-systems-'));
  // The panel serves a copy of the built files, so a rebuild during the run cannot pull them from under an installer.
  const assets = join(state, 'assets');
  cpSync(join(root, 'web', 'dist'), assets, { recursive: true });
  const wrangler = spawn(
    process.execPath,
    [join(workerDir, 'node_modules', 'wrangler', 'bin', 'wrangler.js'), 'dev', '--port', String(PORT), '--ip', '127.0.0.1', '--persist-to', join(state, 'data'), '--assets', assets],
    { cwd: workerDir, env: { ...process.env, WRANGLER_SEND_METRICS: 'false', CI: '1' }, stdio: ['ignore', 'pipe', 'pipe'] },
  );
  let log = '';
  wrangler.stdout.on('data', (d) => (log += d));
  wrangler.stderr.on('data', (d) => (log += d));
  const stop = () => {
    if (wrangler.exitCode !== null || wrangler.pid === undefined) return;
    if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(wrangler.pid), '/T', '/F'], { stdio: 'ignore' });
    else wrangler.kill('SIGTERM');
  };

  const results = [];
  try {
    const ready = await until(async () => {
      try {
        return (await fetch(ORIGIN + '/api/state')).ok;
      } catch {
        return false;
      }
    }, 60_000, 250);
    if (!ready) throw new Error('the throwaway panel did not start:\n' + log);
    let r = await api('POST', '/api/setup/begin', { token: setupToken, password: PASSWORD });
    if (r.status !== 200) throw new Error('panel setup failed: ' + r.status);
    r = await api('POST', '/api/setup/finish', { token: setupToken, code: totp(r.data.secret) });
    if (r.status !== 200) throw new Error('panel sign-up failed: ' + r.status);
    cookie = r.setCookie.split(';')[0];
    releaseKey = (await (await fetch(ORIGIN + '/agent/release.pub')).text()).trim();
    if (!KEY_LINE.test(releaseKey)) throw new Error('the panel does not serve the key its installer is signed with: ' + releaseKey.slice(0, 80));

    for (const sys of systems) {
      try {
        results.push(await runSystem(sys));
      } catch (err) {
        console.log(`  FAIL  the run broke: ${err?.message ?? err}`);
        results.push({ key: sys.key, arch: sys.arch, stub: !!sys.stub, vm: !!sys.vm, failed: ['the run broke: ' + (err?.message ?? err)], count: 0, notes: [] });
      }
    }
  } finally {
    stop();
    await sleep(500);
    rmSync(state, { recursive: true, force: true });
  }

  console.log('\n== summary');
  for (const r of results) {
    const how = r.stub ? 'no systemd run' : `${(r.version ?? '').replace(/\s*\(.*/, '')}${r.vm ? ', whole machine' : ''}`;
    console.log(`${r.failed.length ? 'FAIL' : 'pass'}  ${r.key.padEnd(18)} ${r.arch}  ${how}  ${r.count - r.failed.length}/${r.count}`);
    for (const f of r.failed) console.log(`        failed: ${f}`);
    for (const n of r.notes) console.log(`        ${n}`);
  }
  process.exit(results.some((r) => r.failed.length) ? 1 : 0);
}

await main();
