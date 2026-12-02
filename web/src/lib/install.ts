/*
 * The commands the panel tells an admin to run on a server.
 *
 * The installer is never piped into a shell. It is fetched with its
 * signature and checked against the release key, which is written into the
 * command itself, before anything runs as root. The panel does not hold the
 * private half of that key, so a panel that was taken over cannot sign an
 * installer of its own; and updating and removing use what the first install
 * left on the server, and take nothing unchecked from the panel.
 *
 * The tests run these same lines on real systems (scripts/install-test), so
 * this file keeps to plain functions with nothing imported.
 */

/** A P-256 public key as one line: its DER form in base64. It is what the build serves at /agent/release.pub. */
export const KEY_LINE = /^MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAE[A-Za-z0-9+/]{86}==$/;

/** Where the installer leaves itself on a server, to update and to remove with. */
export const SETUP = '/usr/local/sbin/prism-agent-setup';
/** The first agent version whose installer does that. */
export const SETUP_SINCE = '0.2.8';

/**
 * The lines that fetch the installer, check it, and run it with `args`: by
 * default to install, from this panel, keeping the key for later updates.
 *
 * In brackets, so that it is one command: nothing runs unless every step
 * before it worked, and the shell it was pasted into stays where it was. The
 * files go into a directory made for them, which nobody else can write to.
 */
export function verifiedLines(origin: string, key: string, args = `${origin} install.key`): string {
  return [
    '(cd "$(mktemp -d)" &&',
    `  curl -fsSLO ${origin}/agent/install.sh -O ${origin}/agent/install.sh.sig &&`,
    `  echo ${key} | base64 -d > install.key &&`,
    '  openssl dgst -sha256 -verify install.key -keyform DER -signature install.sh.sig install.sh &&',
    `  sudo sh install.sh ${args})`,
  ].join('\n');
}

/**
 * The same command on one line, which is what "copy" hands over: a terminal
 * may do what it likes with the line ends of a paste, and with one line there
 * are none.
 */
export const oneLine = (lines: string): string =>
  lines
    .split('\n')
    .map((line) => line.trim())
    .join(' ');

export const updateLine = `sudo ${SETUP} update`;
export const uninstallLine = `sudo ${SETUP} uninstall`;

/** Whether one version is behind another. Unnumbered builds are left alone: they are never called older. */
export function olderThan(have: string, want: string): boolean {
  const parse = (v: string) => (/^\d+\.\d+\.\d+$/.test(v) ? v.split('.').map(Number) : null);
  const a = parse(have);
  const b = parse(want);
  if (!a || !b) return false;
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i]! < b[i]!;
  return false;
}

/** Whether a server's agent was put there by an installer that stayed on the server. */
export const hasSetup = (agent: string | undefined): boolean => !!agent && !olderThan(agent, SETUP_SINCE);
