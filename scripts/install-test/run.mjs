// Runs the installer check in Docker: `pnpm test:install`. Build the agent first (`pnpm build:agent`).
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const served = resolve(here, '..', '..', 'web', 'public');
if (!existsSync(join(served, 'agent', 'SHA256SUMS'))) {
  console.error('No agent builds in web/public/agent. Run "pnpm build:agent" first.');
  process.exit(1);
}
const result = spawnSync(
  'docker',
  ['run', '--rm', '-v', `${served}:/srv:ro`, '-v', `${here}:/t:ro`, 'alpine:latest', 'sh', '-c', 'cp /t/serve.sh /usr/local/bin/serve.sh && chmod +x /usr/local/bin/serve.sh && sh /t/run.sh'],
  { stdio: 'inherit', env: { ...process.env, MSYS_NO_PATHCONV: '1' } },
);
process.exit(result.status ?? 1);
