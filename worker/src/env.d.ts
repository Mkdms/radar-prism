// Secrets are not listed in wrangler.jsonc, so `wrangler types` only knows
// them when a local .dev.vars exists. Declaring them here keeps a fresh
// checkout type-checking.
declare namespace Cloudflare {
  interface Env {
    SETUP_TOKEN: string;
    APP_SECRET: string;
  }
}

// Not a secret and not required, so neither wrangler.jsonc nor .dev.vars names it.
interface Env {
  /** Durable Object requests allowed per UTC day, when it is not the free plan's 100000. */
  QUOTA_REQUESTS?: string;
  /** "true" when the panel runs on a server of one's own instead of Cloudflare. Set by selfhost/config.capnp. */
  SELF_HOSTED?: string;
  /** The table of address ranges and their countries, on a server of one's own. See geoip.ts. */
  GEO_DB?: ArrayBuffer;
  /** Other addresses to read the CVE sources from, as JSON: {"radar": "...", "nvd": "...", "kev": "..."}. For a mirror, or a test. */
  CVE_FEEDS?: string;
}
