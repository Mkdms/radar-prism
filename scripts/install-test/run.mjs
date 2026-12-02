// Runs the installer check in Docker: `pnpm test:install`. Build the agent first (`pnpm build:agent`).
//
// The container is given what the build made (web/public), and beside it several stand-ins for
// a panel, each offering something else: a newer installer, one signed with another key, one
// changed after it was signed, an agent that is not the one the installer names. They are signed
// here with keys made for this run, because the tests need to sign installers of their own.
import { execFileSync, spawnSync } from 'node:child_process';
import { createPrivateKey } from 'node:crypto';
import { copyFileSync, existsSync, linkSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { oneLine, verifiedLines } from '../../web/src/lib/install.ts';
import { ARCHES, version } from '../agent-build.mjs';
import { newKey, publicLine, sign } from '../signing.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '..', '..');
const served = join(root, 'web', 'public');
const built = join(served, 'agent');
if (!existsSync(join(built, 'install.sh.sig'))) {
  console.error('No signed installer in web/public/agent. Run "pnpm build:agent" first.');
  process.exit(1);
}

const sites = join(root, 'dist', 'install-test');
rmSync(sites, { recursive: true, force: true });
mkdirSync(sites, { recursive: true });
const ours = createPrivateKey(newKey());
const theirs = createPrivateKey(newKey());
writeFileSync(join(sites, 'k1.b64'), publicLine(ours) + '\n');
writeFileSync(join(sites, 'k2.b64'), publicLine(theirs) + '\n');

const installer = readFileSync(join(built, 'install.sh'), 'utf8');
/** The same installer, saying it is another version. The agent it names stays the one that was built. */
const at = (v) => {
  const made = installer.replace(`VERSION='${version}'`, `VERSION='${v}'`);
  if (made === installer) throw new Error('the built installer does not name its version the way this test expects');
  return made;
};
// Two versions that only compare right as numbers: 90.10.0 is the newer one, and sorts first as text.
const A = '90.9.9';
const B = '90.10.0';
const C = '91.0.0';

/** One stand-in for a panel: an installer, a signature, and the agents. */
function site(name, text, { key = ours, signs = text, spoil = false } = {}) {
  const dir = join(sites, name, 'agent');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'install.sh'), text);
  writeFileSync(join(dir, 'install.sh.sig'), sign(Buffer.from(signs), key));
  for (const arch of ARCHES) {
    const file = `prism-agent-linux-${arch}`;
    if (spoil) writeFileSync(join(dir, file), Buffer.concat([readFileSync(join(built, file)), Buffer.from('x\n')]));
    else {
      // The same file under another name where the disk allows it: these are megabytes each.
      try {
        linkSync(join(built, file), join(dir, file));
      } catch {
        copyFileSync(join(built, file), join(dir, file));
      }
    }
  }
}
site('now', installer);
site('a', at(A));
site('b', at(B));
site('other', at(B), { key: theirs });
site('tampered', at(B) + '# one line more than was signed\n', { signs: at(B) });
site('badagent', at(C), { spoil: true });
// A panel as 0.2.7 was: its installer at the old address, with no signature anywhere, and the agents and their
// checksums beside it. It is what the servers already out there were installed from. The installer is taken from
// that release's tag, so a copy of the source without the tag leaves this part of the test out.
try {
  const before = execFileSync('git', ['show', 'v0.2.7:web/public/install.sh'], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  mkdirSync(join(sites, 'old', 'agent'), { recursive: true });
  writeFileSync(join(sites, 'old', 'install.sh'), before);
  for (const file of ['SHA256SUMS', ...ARCHES.map((arch) => `prism-agent-linux-${arch}`)]) copyFileSync(join(built, file), join(sites, 'old', 'agent', file));
} catch {
  console.log('note: the tag v0.2.7 is not here, so bringing up an agent that 0.2.7 installed is not tried');
}
// A panel built without the agent answers every address with its own page.
mkdirSync(join(sites, 'empty', 'agent'), { recursive: true });
for (const file of ['install.sh', 'install.sh.sig', ...ARCHES.map((arch) => `prism-agent-linux-${arch}`)]) writeFileSync(join(sites, 'empty', 'agent', file), '<html>\n');

// The command the panel's "copy" button hands over: its lines as one. There is no sudo in the container, and it is root already.
const PANEL = 'http://127.0.0.1:8000';
const lines = oneLine(verifiedLines(PANEL, publicLine(ours))).replace('sudo sh', 'sh');
if (lines.includes('sudo')) throw new Error('the pasted lines did not have "sudo sh" where this test expects it');
writeFileSync(join(sites, 'paste.sh'), lines + '\n');

const result = spawnSync(
  'docker',
  [
    'run', '--rm',
    '-v', `${served}:/srv:ro`,
    '-v', `${sites}:/sites:ro`,
    '-v', `${here}:/t:ro`,
    '-e', `NOW=${version}`, '-e', `A=${A}`, '-e', `B=${B}`,
    'alpine:3.24.2',
    'sh', '-c', 'cp /t/serve.sh /usr/local/bin/serve.sh && chmod +x /usr/local/bin/serve.sh && sh /t/run.sh',
  ],
  { stdio: 'inherit', env: { ...process.env, MSYS_NO_PATHCONV: '1' } },
);
rmSync(sites, { recursive: true, force: true });
process.exit(result.status ?? 1);
