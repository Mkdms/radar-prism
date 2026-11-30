// Cross-compiles the agent into dist/, and puts the Linux builds with their
// checksums into web/public/agent/ so the panel can hand them to install.sh.
// Go must be on PATH, or point GO at the binary:
//   GO=/path/to/go pnpm build:agent
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const go = process.env.GO || 'go';
const { version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));

const host = { win32: 'windows', darwin: 'darwin', linux: 'linux' }[process.platform];
const hostArch = { x64: 'amd64', arm64: 'arm64' }[process.arch];
const targets = [
  ['linux', 'amd64'],
  ['linux', 'arm64'],
];
if (host && hostArch && host !== 'linux') targets.push([host, hostArch]);

const served = join(root, 'web', 'public', 'agent');
const sums = [];
mkdirSync(join(root, 'dist'), { recursive: true });
mkdirSync(served, { recursive: true });
for (const [os, arch] of targets) {
  const out = join(root, 'dist', `prism-agent-${os}-${arch}${os === 'windows' ? '.exe' : ''}`);
  try {
    // Without the stamp of the commit it was built at, a build depends on the source and the version alone,
    // so the same source gives the same file whatever state the working copy is in.
    execFileSync(go, ['build', '-trimpath', '-buildvcs=false', '-ldflags', `-s -w -X main.version=${version}`, '-o', out, '.'], {
      cwd: join(root, 'agent'),
      env: { ...process.env, GOOS: os, GOARCH: arch, CGO_ENABLED: '0' },
      stdio: 'inherit',
    });
  } catch (e) {
    if (e.code === 'ENOENT') {
      console.error(`Could not run "${go}". Install Go, or set GO to the full path of the go binary.`);
      process.exit(1);
    }
    throw e;
  }
  console.log('built', out);
  if (os === 'linux') {
    const name = `prism-agent-${os}-${arch}`;
    copyFileSync(out, join(served, name));
    sums.push(`${createHash('sha256').update(readFileSync(out)).digest('hex')}  ${name}`);
  }
}
writeFileSync(join(served, 'SHA256SUMS'), sums.map((line) => line + '\n').join(''));
console.log('the panel will serve', sums.length, 'builds of version', version);
