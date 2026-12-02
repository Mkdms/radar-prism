// Signatures on what the panel hands to servers: the installer and the agent.
//
// A server checks them with openssl before anything runs as root, against a
// public key it was given once, by the person installing. The private key is
// never on the panel, so whoever takes a panel over cannot make a server run a
// program of theirs: they can only offer files the key did not sign.
//
// The key is ECDSA on the P-256 curve and the signature is over SHA-256, in
// DER, because that is what every openssl still in use can check, back to the
// 1.0.2 of CentOS 7:
//
//   openssl dgst -sha256 -verify key.der -keyform DER -signature file.sig file
//
// A public key is written as one line: its DER form in base64, 124 characters.
import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign as signWith, verify as verifyWith } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { KEY_LINE } from '../web/src/lib/install.ts';

export const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
/** Where the signatures of the release in this commit are kept, with the key that made them. */
export const RELEASE_FILE = join(root, 'release', 'signatures.json');
/** What is signed, as the panel serves it under /agent/. */
export const SIGNED = ['install.sh', 'SHA256SUMS'];
/** A P-256 public key in the one-line form. The panel's pages know it by the same pattern. */
export { KEY_LINE };

export const sha256 = (data) => createHash('sha256').update(data).digest('hex');

/** A new key pair: the private key as PEM, to be kept off the panel and out of the repository. */
export function newKey() {
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  return privateKey.export({ type: 'pkcs8', format: 'pem' });
}

/** Reads a private key file, and refuses one that is not a P-256 key. */
export function loadKey(path) {
  let key;
  try {
    key = createPrivateKey(readFileSync(path));
  } catch (e) {
    throw new Error(`${path} could not be read as a private key: ${e.message}`);
  }
  if (key.asymmetricKeyType !== 'ec' || key.asymmetricKeyDetails?.namedCurve !== 'prime256v1') {
    throw new Error(`${path} is not an ECDSA P-256 key. Make one with: pnpm release:key <file>`);
  }
  return key;
}

/** The public half of a private key, in the one-line form. */
export const publicLine = (privateKey) => createPublicKey(privateKey).export({ type: 'spki', format: 'der' }).toString('base64');

export const sign = (data, privateKey) => signWith('sha256', data, privateKey);

/** True when the signature over the data was made with the key. Anything malformed is simply not a signature. */
export function verify(data, signature, keyLine) {
  if (!KEY_LINE.test(keyLine)) return false;
  try {
    return verifyWith('sha256', data, createPublicKey({ key: Buffer.from(keyLine, 'base64'), format: 'der', type: 'spki' }), signature);
  } catch {
    return false;
  }
}

/** The signatures kept in the repository, or null when there are none. */
export function readRelease() {
  if (!existsSync(RELEASE_FILE)) return null;
  const kept = JSON.parse(readFileSync(RELEASE_FILE, 'utf8'));
  if (!KEY_LINE.test(kept.key ?? '')) throw new Error('release/signatures.json does not hold a P-256 public key');
  return kept;
}

/**
 * Signs the files in a served agent directory, and writes beside them the
 * signatures and the public key that checks them (release.pub).
 *
 * Which key signs, in this order:
 *   1. the private key in the file PRISM_SIGNING_KEY names;
 *   2. nobody: the files are byte for byte the ones release/signatures.json was
 *      made for, so the signatures kept there are theirs. The agent builds the
 *      same on every machine, so this holds for anyone building a released
 *      version, and it is how a build gets the release's signatures without
 *      holding its key;
 *   3. a key made for this machine's own builds (dist/dev-signing-key.pem), so
 *      that a working copy between releases can still be installed from and
 *      tested. With PRISM_RELEASE=1 this is refused instead: what is published
 *      must be a release, or be signed with a key of one's own.
 *
 * Returns { key, by } where "by" is 'own', 'release' or 'dev'.
 */
export function signServed(dir, version, { log = console.log } = {}) {
  const files = Object.fromEntries(SIGNED.map((name) => [name, readFileSync(join(dir, name))]));
  const write = (key, signatures, by) => {
    for (const name of SIGNED) {
      if (!verify(files[name], signatures[name], key)) throw new Error(`the signature made for ${name} does not check against its own key`);
      writeFileSync(join(dir, `${name}.sig`), signatures[name]);
    }
    writeFileSync(join(dir, 'release.pub'), key + '\n');
    return { key, by };
  };

  if (process.env.PRISM_SIGNING_KEY) {
    const key = loadKey(process.env.PRISM_SIGNING_KEY);
    log(`signed with the key in ${process.env.PRISM_SIGNING_KEY}`);
    return write(publicLine(key), Object.fromEntries(SIGNED.map((name) => [name, sign(files[name], key)])), 'own');
  }

  const kept = readRelease();
  const differs = !kept
    ? ['release/signatures.json is missing']
    : [
        ...(kept.version === version ? [] : [`it was signed as version ${kept.version}, and this is ${version}`]),
        ...SIGNED.filter((name) => kept.files?.[name]?.sha256 !== sha256(files[name])).map((name) => `${name} is not the file that was signed`),
      ];
  if (!differs.length) {
    log(`carries the signatures of release ${version} (release/signatures.json)`);
    return write(kept.key, Object.fromEntries(SIGNED.map((name) => [name, Buffer.from(kept.files[name].signature, 'base64')])), 'release');
  }

  if (process.env.PRISM_RELEASE === '1') {
    throw new Error(
      [
        'This build is not the release that release/signatures.json signs:',
        ...differs.map((line) => `  - ${line}`),
        'So the installer and the agent would go out without a valid signature, and no server would accept them.',
        '  - To publish a release as it is: check out its tag (git checkout v<version>) and build again.',
        '  - To publish a build of your own: make a key (pnpm release:key <file>), keep it off the panel,',
        '    and build with PRISM_SIGNING_KEY=<file>. Servers then trust your key, not the release one.',
        '    The steps are in docs/development.md, under "二次开发", and in docs/en/deploy.md, under "Deploying source you changed".',
      ].join('\n'),
    );
  }

  const devFile = join(root, 'dist', 'dev-signing-key.pem');
  if (!existsSync(devFile)) {
    mkdirSync(dirname(devFile), { recursive: true });
    writeFileSync(devFile, newKey(), { mode: 0o600 });
  }
  const key = loadKey(devFile);
  log('signed with a key made for this machine only (dist/dev-signing-key.pem): for development, not for a panel others install from');
  return write(publicLine(key), Object.fromEntries(SIGNED.map((name) => [name, sign(files[name], key)])), 'dev');
}
