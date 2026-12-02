// The signatures on what the panel hands to servers, and the commands the panel tells an admin to run.
import assert from 'node:assert/strict';
import { createPrivateKey } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { ARCHES, installerFor, version } from '../../scripts/agent-build.mjs';
import { KEY_LINE, SIGNED, newKey, publicLine, sign, signServed, verify } from '../../scripts/signing.mjs';
import { SETUP, hasSetup, olderThan, oneLine, uninstallLine, updateLine, verifiedLines } from '../../web/src/lib/install.ts';

const key = createPrivateKey(newKey());
const line = publicLine(key);
const sums = Object.fromEntries(ARCHES.map((arch, i) => [arch, String(i + 1).repeat(64)]));

test('a signature checks against its key, and against nothing else', () => {
  const data = Buffer.from('#!/bin/sh\necho installed\n');
  const signature = sign(data, key);
  assert.match(line, KEY_LINE);
  assert.equal(verify(data, signature, line), true);
  assert.equal(verify(Buffer.concat([data, Buffer.from('\n')]), signature, line), false, 'one byte more');
  assert.equal(verify(data, signature, publicLine(createPrivateKey(newKey()))), false, 'another key');
  assert.equal(verify(data, Buffer.from('<html>'), line), false, 'something that is not a signature');
  assert.equal(verify(data, signature, '<html>'), false, 'something that is not a key');
  assert.equal(verify(data, signature, line.slice(0, -2)), false, 'a key cut short');
});

test('the installer is the script with the version and the checksums written in', () => {
  const made = installerFor(sums);
  assert.ok(made.startsWith('#!/bin/sh\n'));
  assert.ok(made.includes(`\nVERSION='${version}'\n`));
  for (const arch of ARCHES) assert.ok(made.includes(`\nSUM_${arch}='${sums[arch]}'\n`));
  assert.doesNotMatch(made, /@[A-Za-z0-9_]+@/, 'no mark left to fill in');
  assert.ok(!made.includes('\r'), 'Unix line ends, whatever machine built it');
  // Signing covers the agent only because a change of agent changes the installer.
  assert.notEqual(made, installerFor({ ...sums, amd64: 'f'.repeat(64) }));
  assert.throws(() => installerFor({ amd64: sums.amd64 }), /arm64/);
  assert.throws(() => installerFor({ ...sums, arm64: 'not a checksum' }), /arm64/);
});

test('the installer installs nothing when it is run in a way that cannot have been checked', () => {
  const script = readFileSync(new URL('../../agent/install.sh', import.meta.url), 'utf8');
  // Everything is inside functions, and the call is the last line: a file cut short runs nothing.
  assert.ok(script.trimEnd().endsWith('\nmain "$@"'));
  const body = script.slice(script.indexOf('\nset -eu\n'));
  const outside = body.split('\n').filter((l) => /^(curl|wget|sh|cp|mv|rm|systemctl|useradd)\b/.test(l));
  assert.deepEqual(outside, [], 'no command at the top level');
  // The old address serves a notice, not an installer.
  const moved = readFileSync(new URL('../../web/public/install.sh', import.meta.url), 'utf8');
  assert.ok(moved.includes('nothing was changed on this machine'));
  assert.doesNotMatch(moved, /curl|wget|systemctl|\brm\b|\bcp\b/);
});

test('a build is signed with the key it is given', () => {
  const dir = mkdtempSync(join(tmpdir(), 'radar-prism-sign-'));
  const file = join(dir, 'key.pem');
  const before = { key: process.env.PRISM_SIGNING_KEY, strict: process.env.PRISM_RELEASE };
  try {
    writeFileSync(file, newKey());
    writeFileSync(join(dir, 'install.sh'), installerFor(sums));
    writeFileSync(join(dir, 'SHA256SUMS'), ARCHES.map((arch) => `${sums[arch]}  prism-agent-linux-${arch}\n`).join(''));
    process.env.PRISM_SIGNING_KEY = file;
    const signed = signServed(dir, version, { log: () => {} });
    assert.equal(signed.by, 'own');
    assert.equal(signed.key, publicLine(createPrivateKey(readFileSync(file))));
    assert.equal(readFileSync(join(dir, 'release.pub'), 'utf8'), signed.key + '\n');
    for (const name of SIGNED) assert.equal(verify(readFileSync(join(dir, name)), readFileSync(join(dir, `${name}.sig`)), signed.key), true, name);

    // Without a key, a build that is not the release is refused where it would be published.
    delete process.env.PRISM_SIGNING_KEY;
    process.env.PRISM_RELEASE = '1';
    assert.throws(() => signServed(dir, version, { log: () => {} }), /not the release/);
  } finally {
    for (const [name, value] of [['PRISM_SIGNING_KEY', before.key], ['PRISM_RELEASE', before.strict]]) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the lines to paste check the installer before they run it', () => {
  const lines = verifiedLines('https://prism.example.com', line).split('\n');
  assert.equal(lines.length, 5);
  // One command: every step but the last ends in "&&", and the whole is in brackets.
  assert.ok(lines[0].startsWith('(cd "$(mktemp -d)"'));
  for (const l of lines.slice(0, -1)) assert.ok(l.endsWith(' &&'), l);
  assert.ok(lines.at(-1).endsWith(')'));
  const fetches = lines.findIndex((l) => l.includes('curl '));
  const checks = lines.findIndex((l) => l.includes('openssl dgst -sha256 -verify'));
  const runs = lines.findIndex((l) => l.includes('sudo sh install.sh'));
  assert.ok(fetches < checks && checks < runs, 'fetched, then checked, then run');
  assert.ok(lines.some((l) => l.includes(`echo ${line} | base64 -d > install.key`)), 'the key is in the lines themselves');
  assert.equal(lines.at(-1).trim(), 'sudo sh install.sh https://prism.example.com install.key)');
  // Nothing from the panel reaches a shell except through the check.
  assert.ok(!lines.join('\n').includes('| sh') && !lines.join('\n').includes('| sudo'));
  assert.equal(verifiedLines('https://prism.example.com', line, 'uninstall').split('\n').at(-1).trim(), 'sudo sh install.sh uninstall)');
  // What the copy button hands over is the same command with no line ends in it.
  const one = oneLine(lines.join('\n'));
  assert.ok(!one.includes('\n') && !one.includes('  '));
  assert.equal(one, lines.map((l) => l.trim()).join(' '));
  assert.ok(one.startsWith('(cd "$(mktemp -d)" && curl -fsSLO ') && one.endsWith(' && sudo sh install.sh https://prism.example.com install.key)'));
});

test('updating and removing take nothing from the panel into a shell', () => {
  assert.equal(updateLine, `sudo ${SETUP} update`);
  assert.equal(uninstallLine, `sudo ${SETUP} uninstall`);
  for (const l of [updateLine, uninstallLine]) assert.doesNotMatch(l, /curl|wget|http/);
});

test('which agents left their installer on the server', () => {
  assert.equal(hasSetup('0.2.8'), true);
  assert.equal(hasSetup('0.3.0'), true);
  assert.equal(hasSetup('0.10.0'), true, 'compared as numbers');
  assert.equal(hasSetup('0.2.7'), false);
  assert.equal(hasSetup('0.1.12'), false);
  assert.equal(hasSetup(undefined), false, 'an agent that never reported');
  assert.equal(hasSetup('dev'), true, 'a build without a number is this source');
  assert.equal(olderThan('0.2.9', '0.2.10'), true);
  assert.equal(olderThan('0.2.10', '0.2.9'), false);
  assert.equal(olderThan('0.2.8', '0.2.8'), false);
});
