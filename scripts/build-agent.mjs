// Cross-compiles the agent into dist/, and puts what the panel hands to servers into
// web/public/agent/: the Linux builds, their checksums, the installer with those checksums
// written into it, and the signatures on the installer and the checksums.
//
// Go must be on PATH, or point GO at the binary:
//   GO=/path/to/go pnpm build:agent
//
// Who signs is decided in scripts/signing.mjs. In short: a released version carries the
// release's signatures without anyone needing its key, because it builds to the same bytes
// everywhere; a build of your own is signed with PRISM_SIGNING_KEY=<your key file>.
import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ARCHES, buildAgent, go, installerFor, version } from './agent-build.mjs';
import { SIGNED, root, sha256, signServed } from './signing.mjs';

const host = { win32: 'windows', darwin: 'darwin', linux: 'linux' }[process.platform];
const hostArch = { x64: 'amd64', arm64: 'arm64' }[process.arch];
const targets = ARCHES.map((arch) => ['linux', arch]);
if (host && hostArch && host !== 'linux') targets.push([host, hostArch]);

const served = join(root, 'web', 'public', 'agent');
const sums = {};
mkdirSync(join(root, 'dist'), { recursive: true });
mkdirSync(served, { recursive: true });
for (const [os, arch] of targets) {
  const out = join(root, 'dist', `prism-agent-${os}-${arch}${os === 'windows' ? '.exe' : ''}`);
  try {
    buildAgent(os, arch, out);
  } catch (e) {
    if (e.code === 'ENOENT') {
      console.error(`Could not run "${go}". Install Go, or set GO to the full path of the go binary.`);
      process.exit(1);
    }
    throw e;
  }
  console.log('built', out);
  if (os === 'linux') {
    copyFileSync(out, join(served, `prism-agent-${os}-${arch}`));
    sums[arch] = sha256(readFileSync(out));
  }
}
writeFileSync(join(served, 'SHA256SUMS'), ARCHES.map((arch) => `${sums[arch]}  prism-agent-linux-${arch}\n`).join(''));
writeFileSync(join(served, 'install.sh'), installerFor(sums));
// What an earlier build left: should this one end unsigned, nothing here may still look signed.
for (const name of [...SIGNED.map((file) => `${file}.sig`), 'release.pub']) rmSync(join(served, name), { force: true });

try {
  const { key } = signServed(served, version);
  console.log('the panel will serve', ARCHES.length, 'builds of version', version, 'and their installer, to be checked with the key');
  console.log(' ', key);
} catch (e) {
  console.error('\n' + e.message);
  process.exit(1);
}
