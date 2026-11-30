// Puts together dist/selfhost/: everything workerd needs to run the panel on a
// server of one's own. Run "pnpm build" first, for the agents and the pages.
//
//   dist/selfhost/config.capnp   what to run (selfhost/config.capnp)
//   dist/selfhost/panel.js       the Worker and its Durable Object, bundled
//   dist/selfhost/assets.json    how pages are served: wrangler.jsonc's "assets" and the site's _headers
//   dist/selfhost/site/          the built pages, with the agents and install.sh
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const worker = join(root, 'worker');
const site = join(root, 'web', 'dist');
const out = join(root, 'dist', 'selfhost');

if (!existsSync(join(site, 'index.html')) || !existsSync(join(site, 'agent', 'SHA256SUMS'))) {
  console.error('web/dist is missing the pages or the agents. Run "pnpm build" first.');
  process.exit(1);
}

/** JSON with comments, as wrangler.jsonc is written. */
function parseJsonc(text) {
  let plain = '';
  let inString = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inString) {
      plain += c;
      if (c === '\\') plain += text[++i];
      else if (c === '"') inString = false;
    } else if (c === '"') {
      inString = true;
      plain += c;
    } else if (c === '/' && text[i + 1] === '/') {
      while (i < text.length && text[i] !== '\n') i++;
      plain += '\n';
    } else if (c === '/' && text[i + 1] === '*') {
      i = text.indexOf('*/', i + 2) + 1;
    } else {
      plain += c;
    }
  }
  return JSON.parse(plain);
}

const wrangler = parseJsonc(readFileSync(join(worker, 'wrangler.jsonc'), 'utf8'));
const config = readFileSync(join(root, 'selfhost', 'config.capnp'), 'utf8');
if (!config.includes(`compatibilityDate = "${wrangler.compatibility_date}"`)) {
  console.error(`selfhost/config.capnp must name the compatibility date in worker/wrangler.jsonc, ${wrangler.compatibility_date}.`);
  process.exit(1);
}

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

// The same bundler and settings a deploy to Cloudflare uses, from the self-hosting entry.
const bundle = mkdtempSync(join(tmpdir(), 'radar-prism-bundle-'));
try {
  execFileSync(
    process.execPath,
    [join(worker, 'node_modules', 'wrangler', 'bin', 'wrangler.js'), 'deploy', 'src/selfhost.ts', '--dry-run', '--outdir', bundle],
    { cwd: worker, env: { ...process.env, WRANGLER_SEND_METRICS: 'false', CI: '1' }, stdio: ['ignore', 'ignore', 'inherit'] },
  );
  cpSync(join(bundle, 'selfhost.js'), join(out, 'panel.js'));
} finally {
  rmSync(bundle, { recursive: true, force: true });
}

const { directory: _directory, ...assets } = wrangler.assets;
writeFileSync(join(out, 'assets.json'), JSON.stringify({ ...assets, headers: readFileSync(join(site, '_headers'), 'utf8') }, null, 2) + '\n');
cpSync(site, join(out, 'site'), { recursive: true });
writeFileSync(join(out, 'config.capnp'), config);
console.log('built', out);
