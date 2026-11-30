import { GEO_HEADER, SESSION_COOKIE } from './hub.ts';
import { json } from './util.ts';

export { Hub } from './hub.ts';

const AGENT_TOKEN = /^Bearer [0-9a-f]{12}\.[A-Za-z0-9_-]{43}$/;
const MAX_BODY = 8192;
const MAX_BACKUP = 2_000_000;

/**
 * The Worker entry only filters. Everything dynamic is handled by the single
 * Hub object, so requests that are obviously junk are refused here, before
 * they can use up the Hub's daily request allowance.
 */
export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    const path = url.pathname;
    const wantsSocket = req.headers.get('Upgrade')?.toLowerCase() === 'websocket';
    const sameOrigin = req.headers.get('Origin') === url.origin;

    if (path === '/agent/ws') {
      if (!wantsSocket) return json({ error: 'websocket required' }, 426);
      if (!AGENT_TOKEN.test(req.headers.get('Authorization') ?? '')) return json({ error: 'unauthorized' }, 401);
    } else if (path === '/ws/public') {
      // The status page: no session, but still only from this site's own pages.
      if (!wantsSocket) return json({ error: 'websocket required' }, 426);
      if (!sameOrigin) return json({ error: 'cross-origin request refused' }, 403);
    } else if (path === '/ws') {
      if (!wantsSocket) return json({ error: 'websocket required' }, 426);
      // Browsers send cookies with cross-site WebSocket handshakes, so the origin must match.
      if (!sameOrigin) return json({ error: 'cross-origin request refused' }, 403);
      if (!req.headers.get('Cookie')?.includes(SESSION_COOKIE + '=')) return json({ error: 'not signed in' }, 401);
    } else if (path.startsWith('/api/')) {
      if (req.method !== 'GET') {
        if (!sameOrigin) return json({ error: 'cross-origin request refused' }, 403);
        const length = Number(req.headers.get('Content-Length') ?? '0');
        // Restoring a backup is the one request that carries a file.
        const limit = path === '/api/backup' ? MAX_BACKUP : MAX_BODY;
        if (!(length >= 0 && length <= limit)) return json({ error: 'body too large' }, 413);
        if (length > 0 && !req.headers.get('Content-Type')?.startsWith('application/json')) {
          return json({ error: 'JSON body required' }, 415);
        }
      }
    } else {
      return json({ error: 'not found' }, 404);
    }

    let forward = req;
    if (path === '/agent/ws') {
      // Cloudflare knows roughly where the connection comes from. Pass the city-level
      // position on and nothing else: the address itself is never stored.
      const headers = new Headers(req.headers);
      const cf = req.cf;
      const lat = Number(cf?.latitude);
      const lon = Number(cf?.longitude);
      if (cf && Number.isFinite(lat) && Number.isFinite(lon)) {
        headers.set(GEO_HEADER, JSON.stringify({ lat, lon, country: cf.country ?? '', city: cf.city ?? '' }));
      } else {
        headers.delete(GEO_HEADER);
      }
      forward = new Request(req, { headers });
    }

    try {
      return await env.HUB.get(env.HUB.idFromName('hub')).fetch(forward);
    } catch (e) {
      console.error(e);
      return json({ error: 'the panel is temporarily unavailable' }, 503);
    }
  },
} satisfies ExportedHandler<Env>;
