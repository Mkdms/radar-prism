// The checks to repeat before every deploy and every agent update:
//
//   pnpm check:security
//
//   1. known vulnerabilities in the panel's dependencies (pnpm audit, needs the network)
//   2. the agent's own tests: it refuses redirects and never sends its token in clear text
//   3. known vulnerabilities in what the Linux builds of the agent actually use (govulncheck)
//   4. the agent builds the panel hands out match their checksums, and are built from the current source
//
// Go must be on PATH, or point GO at the binary, as for "pnpm build:agent".
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const agent = join(root, 'agent');
const go = process.env.GO || 'go';
const win = process.platform === 'win32';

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
    sh(go, ['install', 'golang.org/x/vuln/cmd/govulncheck@latest'], { cwd: agent, env: { ...process.env, GOBIN: bin } });
    tool = join(bin, win ? 'govulncheck.exe' : 'govulncheck');
    if (!existsSync(tool)) throw new Error('govulncheck was not built');
  });
  for (const arch of ['amd64', 'arm64']) {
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

step('the agent builds the panel serves match their checksums', () => {
  const dir = join(root, 'web', 'public', 'agent');
  const lines = readFileSync(join(dir, 'SHA256SUMS'), 'utf8').trim().split('\n');
  if (lines.length === 0) throw new Error('SHA256SUMS is empty');
  for (const line of lines) {
    const [want, file] = line.trim().split(/\s+/);
    const got = createHash('sha256').update(readFileSync(join(dir, file))).digest('hex');
    if (got !== want) throw new Error(`${file} does not match its checksum`);
  }
  return `${lines.length} builds checked`;
});

// A build of the same source with the same Go comes out byte for byte the same. So building again and
// comparing shows that what the panel hands out is this source, not a build left over from before a fix.
const again = mkdtempSync(join(tmpdir(), 'radar-prism-rebuild-'));
try {
  const { version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  for (const arch of ['amd64', 'arm64']) {
    step(`the linux/${arch} agent the panel serves is built from the current source`, () => {
      const file = `prism-agent-linux-${arch}`;
      const out = join(again, file);
      // Without the stamp of the commit it was built at, a build depends on the source and the version alone,
      // so the same source gives the same file whatever state the working copy is in.
      sh(go, ['build', '-trimpath', '-buildvcs=false', '-ldflags', `-s -w -X main.version=${version}`, '-o', out, '.'], { cwd: agent, env: { ...process.env, GOOS: 'linux', GOARCH: arch, CGO_ENABLED: '0' } });
      const hash = (path) => createHash('sha256').update(readFileSync(path)).digest('hex');
      if (hash(out) !== hash(join(root, 'web', 'public', 'agent', file))) throw new Error(`${file} differs from a fresh build of version ${version}: run "pnpm build:agent"`);
    });
  }
} finally {
  rmSync(again, { recursive: true, force: true });
}

const failed = results.filter((r) => !r.ok);
console.log(failed.length ? `\n${failed.length} of ${results.length} checks failed` : `\nall ${results.length} checks passed`);
process.exit(failed.length ? 1 : 0);
