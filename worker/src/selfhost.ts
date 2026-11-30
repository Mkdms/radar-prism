/*
 * The panel on a server of one's own, run by workerd instead of Cloudflare.
 *
 * It is the same Worker and the same Hub. This entry stands in for the two
 * things Cloudflare's network tells the Worker about each request:
 *
 *   - Who is connecting. Sign-in attempts are throttled by CF-Connecting-IP,
 *     which Cloudflare sets. Here the proxy in front (Caddy, or cloudflared
 *     for a tunnel) passes on X-Forwarded-For with the address the connection
 *     came from as its last entry, which is the one a client cannot forge.
 *     A CF-Connecting-IP sent by the client itself is dropped.
 *   - Where an agent is. On Cloudflare that comes with the request, down to
 *     the city. Here it is the country only: the one Cloudflare names in
 *     CF-IPCountry when the panel sits behind its proxy or a tunnel, or else
 *     the one the agent's address is in according to the table in the image
 *     (geoip.ts). No address is sent anywhere to find out. The country is
 *     handed on the way Cloudflare would, so the rest of the panel does not
 *     know the difference. A region picked by hand in the panel still wins.
 *
 * An agent could name a country of its own choosing in that header when no
 * proxy of Cloudflare's is in front. All that changes is where its own server
 * is drawn on the map.
 */
import { COUNTRY_POINTS } from './country-points.ts';
import { countryOf } from './geoip.ts';
import panel from './index.ts';

export { Hub } from './hub.ts';

/** The country Cloudflare names. It writes XX when it does not know and T1 for Tor. */
function named(header: string | null): string | null {
  const code = header?.trim().toUpperCase() ?? '';
  return /^[A-Z]{2}$/.test(code) && code !== 'XX' ? code : null;
}

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const headers = new Headers(req.headers);
    const client = (headers.get('X-Forwarded-For') ?? '').split(',').at(-1)?.trim();
    if (client) headers.set('CF-Connecting-IP', client);
    else headers.delete('CF-Connecting-IP');

    if (new URL(req.url).pathname === '/agent/ws') {
      const country = named(headers.get('CF-IPCountry')) ?? (client ? countryOf(env.GEO_DB, client) : null);
      const point = country ? COUNTRY_POINTS[country] : undefined;
      if (country && point) {
        const cf = { country, latitude: String(point[0]), longitude: String(point[1]), city: '' };
        return panel.fetch(new Request(req, { headers, cf: cf as unknown as IncomingRequestCfProperties }), env);
      }
    }
    return panel.fetch(new Request(req, { headers }), env);
  },
} satisfies ExportedHandler<Env>;
