// The checks to repeat before every deploy and every agent update:
//
//   pnpm check:security
//
//   1. known vulnerabilities in the panel's dependencies (pnpm audit, needs the network)
//   2. the agent's own tests: it refuses redirects and never sends its token in clear text
//   3. known vulnerabilities in what the Linux builds of the agent actually use (govulncheck)
//   4. the agent builds the panel hands out match their checksums, and are built from the current source
//   5. the installer and the checksums carry a signature that the key served beside them checks,
//      and the installer names those same checksums
//   6. nothing is fetched by a name that can be moved to other contents: every image, in the compose
//      files and the Dockerfile, is named by its digest, and every action in the workflow by its commit
//
// Go must be on PATH, or point GO at the binary, as for "pnpm build:agent".
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { ARCHES, buildAgent, go, installerFor, version } from './agent-build.mjs';
import { SIGNED, readRelease, root, sha256, verify } from './signing.mjs';

const agent = join(root, 'agent');
const served = join(root, 'web', 'public', 'agent');
const win = process.platform === 'win32';
// The scanner is a program this check runs. A fixed version, which Go's checksum database vouches for, not whatever is newest today.
const GOVULNCHECK = 'golang.org/x/vuln/cmd/govulncheck@v1.10.0';

const results = [];
function step(what, run) {
  let ok = false;
  let detail = '';
  try {
    detail = run() ?? '';
    ok = true;
  } catch (err) {
    detail = [err.stdout, err.stderr].filter(Boolean).join('\n').trim() || err.message;
  }
  results.push({ what, ok });
  console.log(`${ok ? 'ok  ' : 'FAIL'}  ${what}`);
  const shown = detail.trim();
  if (shown && (!ok || shown.length < 400)) console.log(shown.replace(/^/gm, '        '));
}
const sh = (cmd, args, opts = {}) => execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], ...opts });

step('no known vulnerabilities in the panel dependencies', () => {
  // pnpm is a script on Windows, so it goes through the shell there.
  const r = spawnSync('pnpm', ['-r', 'audit'], { cwd: root, encoding: 'utf8', shell: win });
  if (r.status !== 0) throw Object.assign(new Error('pnpm audit failed'), { stdout: r.stdout, stderr: r.stderr });
  return r.stdout.trim().split('\n').at(-1);
});

step('the agent passes go vet and its own tests', () => {
  sh(go, ['vet', './...'], { cwd: agent });
  return sh(go, ['test', './...'], { cwd: agent }).trim();
});

// govulncheck is built for this machine, then asked about the Linux builds, which are the ones that get installed.
const bin = mkdtempSync(join(tmpdir(), 'radar-prism-vuln-'));
try {
  let tool = '';
  step('govulncheck is available', () => {
    sh(go, ['install', GOVULNCHECK], { cwd: agent, env: { ...process.env, GOBIN: bin } });
    tool = join(bin, win ? 'govulncheck.exe' : 'govulncheck');
    if (!existsSync(tool)) throw new Error('govulncheck was not built');
  });
  for (const arch of ARCHES) {
    step(`no known vulnerabilities reachable in the linux/${arch} agent`, () => {
      if (!tool) throw new Error('govulncheck is not available');
      // govulncheck calls "go" itself, so the Go in use has to be on its PATH.
      const goDir = go.includes('/') || go.includes('\\') ? dirname(go) : '';
      const PATH = goDir ? goDir + delimiter + process.env.PATH : process.env.PATH;
      return sh(tool, ['./...'], { cwd: agent, env: { ...process.env, PATH, GOOS: 'linux', GOARCH: arch, CGO_ENABLED: '0' } }).trim().split('\n').at(-1);
    });
  }
} finally {
  rmSync(bin, { recursive: true, force: true });
}

const sums = {};
step('the agent builds the panel serves match their checksums', () => {
  const lines = readFileSync(join(served, 'SHA256SUMS'), 'utf8').trim().split('\n');
  if (lines.length !== ARCHES.length) throw new Error(`SHA256SUMS lists ${lines.length} builds, and there should be ${ARCHES.length}`);
  for (const line of lines) {
    const [want, file] = line.trim().split(/\s+/);
    if (sha256(readFileSync(join(served, file))) !== want) throw new Error(`${file} does not match its checksum`);
    sums[file.replace('prism-agent-linux-', '')] = want;
  }
  return `${lines.length} builds checked`;
});

step('the installer and the checksums are signed, and the installer names those checksums', () => {
  const key = readFileSync(join(served, 'release.pub'), 'utf8').trim();
  for (const name of SIGNED) {
    if (!verify(readFileSync(join(served, name)), readFileSync(join(served, `${name}.sig`)), key)) throw new Error(`${name} does not check against the key served beside it: run "pnpm build:agent"`);
  }
  // The signature on the installer is what a server checks. It covers the agent only because the installer names the agent's checksums.
  if (readFileSync(join(served, 'install.sh'), 'utf8') !== installerFor(sums)) throw new Error('the installer is not agent/install.sh with the version and these checksums written in: run "pnpm build:agent"');
  const kept = readRelease();
  const whose = kept?.key === key ? (kept.version === version && SIGNED.every((name) => kept.files[name]?.sha256 === sha256(readFileSync(join(served, name)))) ? `release ${version}'s own signatures` : 'the release key') : 'a key that is not the release key: a build of your own';
  return `signed with ${whose}\n${key}`;
});

step('images and actions are named by what they contain, not by a tag that can be moved', () => {
  const loose = [];
  for (const file of readdirSync(join(root, 'selfhost')).filter((name) => /^compose.*\.ya?ml$/.test(name))) {
    for (const [, image] of readFileSync(join(root, 'selfhost', file), 'utf8').matchAll(/^\s*image:\s*(\S+)/gm)) {
      // "${PRISM_IMAGE:-name}" is the image a panel runs unless its owner names another.
      const named = /^\$\{\w+:-(.+)\}$/.exec(image)?.[1] ?? image;
      if (!/@sha256:[0-9a-f]{64}$/.test(named)) loose.push(`selfhost/${file}: ${named}`);
    }
  }
  const dockerfile = readFileSync(join(root, 'Dockerfile'), 'utf8');
  const stages = [...dockerfile.matchAll(/^FROM\s.*\sAS\s+(\S+)/gim)].map((m) => m[1]);
  for (const [, image] of dockerfile.matchAll(/^(?:FROM\s+(?:--platform=\S+\s+)?|#\s*syntax=)(\S+)/gim)) {
    if (!stages.includes(image) && !/@sha256:[0-9a-f]{64}$/.test(image)) loose.push(`Dockerfile: ${image}`);
  }
  const workflows = join(root, '.github', 'workflows');
  for (const file of existsSync(workflows) ? readdirSync(workflows) : []) {
    for (const [, action] of readFileSync(join(workflows, file), 'utf8').matchAll(/^\s*-?\s*uses:\s*(\S+)/gm)) {
      if (!/@[0-9a-f]{40}$/.test(action)) loose.push(`.github/workflows/${file}: ${action}`);
    }
  }
  if (loose.length) throw new Error('named by a tag alone:\n' + loose.join('\n'));
});

// A build of the same source with the same Go comes out byte for byte the same. So building again and
// comparing shows that what the panel hands out is this source, not a build left over from before a fix.
const again = mkdtempSync(join(tmpdir(), 'radar-prism-rebuild-'));
try {
  for (const arch of ARCHES) {
    step(`the linux/${arch} agent the panel serves is built from the current source`, () => {
      const file = `prism-agent-linux-${arch}`;
      const out = join(again, file);
      buildAgent('linux', arch, out, { stdio: ['ignore', 'pipe', 'pipe'] });
      if (sha256(readFileSync(out)) !== sha256(readFileSync(join(served, file)))) throw new Error(`${file} differs from a fresh build of version ${version}: run "pnpm build:agent"`);
    });
  }
} finally {
  rmSync(again, { recursive: true, force: true });
}

const failed = results.filter((r) => !r.ok);
console.log(failed.length ? `\n${failed.length} of ${results.length} checks failed` : `\nall ${results.length} checks passed`);
process.exit(failed.length ? 1 : 0);
