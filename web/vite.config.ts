import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { readFileSync } from 'node:fs';
import { defineConfig } from 'vite';

// `pnpm dev` in worker/ serves the API on this address; Vite proxies to it so
// cookies and the same-origin checks behave as they do in production.
const worker = 'http://127.0.0.1:8787';

// The agent is built with the same version, so the panel can tell when a server runs an older one.
const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string };

export default defineConfig({
  plugins: [react(), tailwindcss()],
  define: { __AGENT_VERSION__: JSON.stringify(version) },
  server: {
    proxy: {
      '/api': worker,
      '/ws': { target: worker, ws: true },
    },
  },
  build: { target: 'es2022' },
});
