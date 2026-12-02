// What making a release needs beyond building it.
//
//   pnpm release:key <file>   makes a signing key of your own in <file>, and prints its public half
//   pnpm release:sign         builds the agent, signs it with PRISM_SIGNING_KEY, and writes
//                             release/signatures.json; the commit that holds it is the release
//   pnpm release:pin [x.y.z]  once the image of that version is published: writes its digest
//                             into the compose files and the pages that quote them
//
// The order of a release: set the version in package.json, sign, test, commit, tag and
// push; when the image is built, pin, commit and push again. docs/development.md says why.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { RELEASE_FILE, SIGNED, loadKey, newKey, publicLine, root, sha256, verify } from './signing.mjs';

const [command, argument] = process.argv.slice(2);
const { version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
function fail(text) {
  console.error(text);
  process.exit(1);
}

/** Replaces every match in a file, and says whether the file changed. */
function rewrite(file, pattern, replacement) {
  const path = join(root, file);
  const before = readFileSync(path, 'utf8');
  const after = before.replace(pattern, replacement);
  if (after !== before) writeFileSync(path, after);
  return after !== before;
}

if (command === 'key') {
  if (!argument) fail('Name the file to keep the key in:  pnpm release:key <file>');
  const file = resolve(argument);
  if (existsSync(file)) fail(`${file} is already there, and a key is never written over: servers that trust it could not be updated any more.`);
  // On Windows a file on another drive has no relative path from here, and is given whole.
  const fromHere = relative(root, file);
  if (!fromHere.startsWith('..') && !isAbsolute(fromHere)) fail('Keep the key outside this directory: what is in here ends up in a commit or on the panel sooner or later.');
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, newKey(), { mode: 0o600 });
  console.log(`A signing key was written to ${file}`);
  console.log('Its public half, which servers are given when the agent is installed:');
  console.log(`\n  ${publicLine(loadKey(file))}\n`);
  console.log('Keep the file off the panel, and keep a copy somewhere safe. Whoever holds it can sign an');
  console.log('agent that servers will accept. If it is lost, servers have to be given a new key by hand,');
  console.log('by installing again.');
  console.log(`Build with it:  PRISM_SIGNING_KEY=${file} pnpm build`);
} else if (command === 'sign') {
  if (!process.env.PRISM_SIGNING_KEY) fail('Set PRISM_SIGNING_KEY to the file that holds the signing key.');
  const key = publicLine(loadKey(process.env.PRISM_SIGNING_KEY));
  const built = spawnSync(process.execPath, [join(root, 'scripts', 'build-agent.mjs')], { cwd: root, stdio: 'inherit' });
  if (built.status !== 0) fail('The agent could not be built, so nothing was signed.');

  const served = join(root, 'web', 'public', 'agent');
  const files = {};
  for (const name of SIGNED) {
    const data = readFileSync(join(served, name));
    const signature = readFileSync(join(served, `${name}.sig`));
    if (!verify(data, signature, key)) fail(`The signature on ${name} does not check against the key. Nothing was written.`);
    files[name] = { sha256: sha256(data), signature: signature.toString('base64') };
  }
  mkdirSync(dirname(RELEASE_FILE), { recursive: true });
  writeFileSync(RELEASE_FILE, JSON.stringify({ version, key, files }, null, 2) + '\n');
  console.log(`\nrelease/signatures.json now signs version ${version} with the key`);
  console.log(`  ${key}`);

  // The pages that tell people which tag to build from name this version.
  const named = ['README.md', 'README.en.md', 'docs/cloudflare.md', 'docs/self-hosting.md', 'docs/en/deploy.md'].filter((file) => rewrite(file, /(--branch v)\d+\.\d+\.\d+/g, `$1${version}`));
  if (named.length) console.log(`The tag to build from was set to v${version} in: ${named.join(', ')}`);
  console.log('Commit it with the rest of the release. A build of that commit, on any machine, carries these signatures.');
} else if (command === 'pin') {
  const want = argument ?? version;
  if (!/^\d+\.\d+\.\d+$/.test(want)) fail(`${want} is not a version.`);
  const composes = ['selfhost/compose.yaml', 'selfhost/compose.port.yaml', 'selfhost/compose.tunnel.yaml'];
  // The image is whichever one the compose file already names, so a fork pins its own.
  const image = /image: \$\{PRISM_IMAGE:-(ghcr\.io\/[a-z0-9._/-]+?)[:@]/.exec(readFileSync(join(root, composes[0]), 'utf8'))?.[1];
  if (!image) fail(`${composes[0]} does not name the panel's image on ghcr.io.`);
  const repository = image.slice('ghcr.io/'.length);

  // The registry's own protocol: a token anyone can have for a public image, then the manifest's digest.
  const auth = await fetch(`https://ghcr.io/token?service=ghcr.io&scope=repository:${repository}:pull`);
  const { token } = auth.ok ? await auth.json() : {};
  if (!token) fail(`ghcr.io gave no token to read ${repository} (${auth.status}). Is the image public?`);
  const manifest = await fetch(`https://ghcr.io/v2/${repository}/manifests/${want}`, {
    method: 'HEAD',
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/vnd.oci.image.index.v1+json, application/vnd.docker.distribution.manifest.list.v2+json, application/vnd.oci.image.manifest.v1+json, application/vnd.docker.distribution.manifest.v2+json',
    },
  });
  const digest = manifest.headers.get('docker-content-digest') ?? '';
  if (!manifest.ok || !/^sha256:[0-9a-f]{64}$/.test(digest)) fail(`${image}:${want} was not found on ghcr.io (${manifest.status}). Has its build finished?`);

  const pinned = `${image}:${want}@${digest}`;
  const escaped = image.replaceAll('.', '\\.');
  const anyPin = new RegExp(`${escaped}:\\d+\\.\\d+\\.\\d+@sha256:[0-9a-f]{64}`, 'g');
  const changed = [...composes, 'README.md', 'README.en.md', 'docs/self-hosting.md', 'docs/en/deploy.md'].filter((file) => rewrite(file, anyPin, pinned));
  console.log(pinned);
  console.log(changed.length ? `written into: ${changed.join(', ')}` : 'every file already named it.');
} else {
  fail('Usage:  pnpm release:key <file>  |  pnpm release:sign  |  pnpm release:pin [version]');
}
