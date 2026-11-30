/*
 * The panel on a server of one's own, run by workerd instead of Cloudflare.
 *
 * It is the same Worker and the same Hub. This entry stands in for one thing
 * Cloudflare's network does before a request reaches the Worker: naming the
 * client. Sign-in attempts are throttled by CF-Connecting-IP, which Cloudflare
 * sets. Here the reverse proxy in front (Caddy, in the compose file) appends
 * the address it accepted the connection from to X-Forwarded-For, so the last
 * entry is the one a client cannot forge. A CF-Connecting-IP sent by the
 * client itself is dropped.
 *
 * One thing has no counterpart: where an agent connects from. Cloudflare's
 * network knows it; here a server's country is the one picked in the panel.
 */
import panel from './index.ts';

export { Hub } from './hub.ts';

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const headers = new Headers(req.headers);
    const client = (headers.get('X-Forwarded-For') ?? '').split(',').at(-1)?.trim();
    if (client) headers.set('CF-Connecting-IP', client);
    else headers.delete('CF-Connecting-IP');
    return panel.fetch(new Request(req, { headers }), env);
  },
} satisfies ExportedHandler<Env>;
