// Publishes the panel to Cloudflare: the first time and every time after.
//
//   pnpm cf:deploy                     checks, builds, publishes
//   pnpm cf:deploy --new-setup-key     also replaces the first-run setup key (if it was lost before setup was finished)
//   pnpm cf:deploy --skip-checks       leaves out "pnpm check:security"
//   pnpm cf:deploy --dry-run           does everything except upload
//
// The panel needs two secrets on the Worker. Nobody hands them out: whoever
// deploys makes them. This script makes whichever is missing, sends it along
// with the upload, and prints the setup key once, because that one has to be
// typed into the panel on first run. Neither is kept on this machine.
//
//   SETUP_TOKEN  opens first-run setup, once. Useless after the admin account exists.
//   APP_SECRET   encrypts the authenticator secret and the bot token at rest. Never replaced
//                by this script: a new one would lock the admin out.
//
// Before the first run: "pnpm --filter radar-prism-worker exec wrangler login",
// and your own domain in worker/wrangler.jsonc.
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const workerDir = join(root, 'worker');
const wranglerBin = join(workerDir, 'node_modules', 'wrangler', 'bin', 'wrangler.js');
const flags = new Set(process.argv.slice(2));
const known = ['--new-setup-key', '--skip-checks', '--dry-run'];
for (const f of flags) {
  if (!known.includes(f)) {
    console.error(`Unknown option ${f}. Known: ${known.join(', ')}`);
    process.exit(2);
  }
}
const dryRun = flags.has('--dry-run');

const say = (text) => console.log(text);
function fail(text) {
  console.error('\n' + text);
  process.exit(1);
}

/** Runs a package script in the repository and stops everything if it fails. */
function step(title, script) {
  say(`\n== ${title}`);
  // One fixed string for the shell: pnpm is a script on Windows, and the names passed here are written in this file.
  const done = spawnSync(`pnpm ${script}`, { cwd: root, stdio: 'inherit', shell: true });
  if (done.status !== 0) fail(`"pnpm ${script}" failed, so nothing was published.`);
}

/** Runs wrangler and gives back what it printed. CI=1 keeps it from waiting for an answer nobody will type. */
function wrangler(args, { show = false } = {}) {
  const done = spawnSync(process.execPath, [wranglerBin, ...args], {
    cwd: workerDir,
    env: { ...process.env, CI: '1', WRANGLER_SEND_METRICS: 'false' },
    encoding: 'utf8',
    stdio: show ? ['ignore', 'inherit', 'inherit'] : ['ignore', 'pipe', 'pipe'],
  });
  return { code: done.status ?? 1, text: (done.stdout ?? '') + (done.stderr ?? '') };
}

/** The names of the secrets the Worker already has, or null when the Worker does not exist yet. */
function secretsOnWorker() {
  const listed = wrangler(['secret', 'list', '--format', 'json']);
  if (listed.code === 0) {
    const start = listed.text.indexOf('[');
    try {
      return JSON.parse(listed.text.slice(start, listed.text.lastIndexOf(']') + 1)).map((s) => s.name);
    } catch {
      fail('Could not read the list of secrets from wrangler:\n' + listed.text);
    }
  }
  // wrangler words a missing Worker as: Worker "name" not found.
  if (/10007|does not exist|Worker "[^"]*" not found/i.test(listed.text)) return null;
  if (/not authenticated|wrangler login/i.test(listed.text)) {
    fail('Not signed in to Cloudflare. Run:  pnpm --filter radar-prism-worker exec wrangler login');
  }
  fail('Could not ask Cloudflare about the Worker:\n' + listed.text);
}

const config = readFileSync(join(workerDir, 'wrangler.jsonc'), 'utf8');
if (/^\s*"routes"[^\n]*example\.com/m.test(config)) fail('worker/wrangler.jsonc still names prism.example.com. Put your own domain there first.');
if (!/^\s*"routes"/m.test(config)) {
  say('Note: worker/wrangler.jsonc names no domain of yours, so the panel will be published at a *.workers.dev address.');
}

if (!flags.has('--skip-checks')) step('Security checks', 'check:security');
step('Build', 'build');

say('\n== Secrets');
const have = secretsOnWorker();
say(have === null ? 'The Worker does not exist yet: this is a first deploy.' : `The Worker has: ${have.join(', ') || 'no secrets'}`);
const fresh = {};
if (!have?.includes('APP_SECRET')) fresh.APP_SECRET = randomBytes(32).toString('base64');
if (!have?.includes('SETUP_TOKEN') || flags.has('--new-setup-key')) fresh.SETUP_TOKEN = randomBytes(24).toString('base64url');
say(Object.keys(fresh).length ? `Making: ${Object.keys(fresh).join(', ')}` : 'Nothing to make: both are there and stay as they are.');

say(`\n== ${dryRun ? 'Publish (dry run: nothing is uploaded)' : 'Publish'}`);
const scratch = mkdtempSync(join(tmpdir(), 'radar-prism-deploy-'));
let published;
try {
  const args = ['deploy'];
  if (dryRun) args.push('--dry-run');
  if (Object.keys(fresh).length) {
    // JSON, not .env: a .env file would expand a "$" inside a value.
    const file = join(scratch, 'secrets.json');
    writeFileSync(file, JSON.stringify(fresh), { mode: 0o600 });
    args.push('--secrets-file', file);
  }
  published = wrangler(args, { show: true });
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
if (published.code !== 0) fail('wrangler could not publish. Nothing above this line should be taken as done.');

if (dryRun) {
  say('\nDry run finished. Nothing was uploaded, and the secrets made for it were thrown away.');
} else if (fresh.SETUP_TOKEN) {
  say('\nPublished. Open the panel and finish first-run setup with this key:');
  say(`\n    ${fresh.SETUP_TOKEN}\n`);
  say('It is shown only here: it is not saved on this machine, and Cloudflare will not show it again.');
  say('Until setup is finished, anyone holding it can make themselves the admin, so do that now.');
  say('Lost it before finishing? Run:  pnpm cf:deploy --new-setup-key');
} else {
  say('\nPublished. The secrets on the Worker were left as they are.');
}
