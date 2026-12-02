// How the agent and its installer are built, in one place, because two things depend on it
// being the same everywhere: the check that what the panel serves was built from this
// source, and the release's signatures, which are made on one machine and have to fit the
// files every other machine builds.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { root } from './signing.mjs';

export const go = process.env.GO || 'go';
export const { version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
/** The builds the panel hands out. */
export const ARCHES = ['amd64', 'arm64'];

/** The Go release agent/go.mod names. The build is made with exactly that one, fetched by the go command if it is another. */
const toolchain = /^go (\d+\.\d+(?:\.\d+)?)$/m.exec(readFileSync(join(root, 'agent', 'go.mod'), 'utf8'))?.[1];
if (!toolchain) throw new Error('agent/go.mod does not name a Go version');

/**
 * Builds the agent for one system into `out`.
 *
 * The same source gives the same file, byte for byte, on any machine: the Go release is
 * fixed, paths and the commit are left out of the build (-trimpath, -buildvcs=false), there
 * is no C code, and the settings a machine could hold that change what the compiler writes
 * (in the environment or set with "go env -w") are given here instead.
 */
export function buildAgent(os, arch, out, { stdio = 'inherit' } = {}) {
  return execFileSync(go, ['build', '-trimpath', '-buildvcs=false', '-ldflags', `-s -w -X main.version=${version}`, '-o', out, '.'], {
    cwd: join(root, 'agent'),
    env: {
      ...process.env,
      GOOS: os,
      GOARCH: arch,
      CGO_ENABLED: '0',
      GOTOOLCHAIN: `go${toolchain}`,
      GOFLAGS: '',
      GOEXPERIMENT: '',
      GOAMD64: 'v1',
      GOARM64: 'v8.0',
      GOFIPS140: 'off',
      GOWORK: 'off',
    },
    stdio,
    encoding: 'utf8',
  });
}

/**
 * The installer as the panel serves it: agent/install.sh with the version and the SHA-256
 * of each build written in. Signing this one file therefore signs the agent as well.
 */
export function installerFor(sums) {
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error(`the version in package.json, ${version}, is not three numbers: the installer compares versions that way`);
  let text = readFileSync(join(root, 'agent', 'install.sh'), 'utf8').replaceAll('\r\n', '\n');
  const put = (mark, value) => {
    const parts = text.split(mark);
    if (parts.length !== 2) throw new Error(`agent/install.sh should hold ${mark} once, and holds it ${parts.length - 1} times`);
    text = parts.join(value);
  };
  put("'@VERSION@'", `'${version}'`);
  for (const arch of ARCHES) {
    if (!/^[0-9a-f]{64}$/.test(sums[arch] ?? '')) throw new Error(`no SHA-256 for the ${arch} build`);
    put(`'@SHA256_${arch}@'`, `'${sums[arch]}'`);
  }
  return text;
}
