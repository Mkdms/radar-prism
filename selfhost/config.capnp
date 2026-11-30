# The panel on a server of one's own: workerd runs the same Worker and Durable
# Object that Cloudflare would. "pnpm build:selfhost" puts this file next to
# the files it names, in dist/selfhost/, and workerd is started there:
#
#   workerd serve --experimental config.capnp
#
# --experimental is needed for the assets service. Paths are relative to the
# directory workerd is started in; "-d data=/somewhere" moves the database.

using Workerd = import "/workerd/workerd.capnp";

const config :Workerd.Config = (
  services = [
    # Every request arrives here. Pages come from site/, served the way Cloudflare serves a Worker's
    # static assets; the paths listed in assets.json go to the panel instead.
    (name = "site", assets = (path = "site", config = embed "assets.json", userWorker = "panel")),
    (name = "panel", worker = .panel),
    # The Durable Object's SQLite database.
    (name = "data", disk = (path = "data", writable = true)),
    # What the panel may connect to, for Telegram and webhooks: public addresses only,
    # so a webhook cannot be pointed at the server's own network.
    (name = "internet", network = (allow = ["public"], tlsOptions = (trustBrowserCas = true))),
  ],
  sockets = [
    # Plain HTTP, for a reverse proxy that terminates TLS and says so in X-Forwarded-Proto.
    (name = "http", address = "*:8787", http = (forwardedProtoHeader = "X-Forwarded-Proto"), service = "site"),
  ],
);

const panel :Workerd.Worker = (
  modules = [(name = "panel.js", esModule = embed "panel.js")],
  # Must match worker/wrangler.jsonc; the build checks.
  compatibilityDate = "2026-11-20",
  bindings = [
    (name = "HUB", durableObjectNamespace = "Hub"),
    (name = "SETUP_TOKEN", fromEnvironment = "SETUP_TOKEN"),
    (name = "APP_SECRET", fromEnvironment = "APP_SECRET"),
    (name = "SELF_HOSTED", text = "true"),
    # Which country an address is in. Read by worker/src/geoip.ts.
    (name = "GEO_DB", data = embed "geo.bin"),
    # Optional: other addresses to read the CVE sources from, as JSON. See worker/src/cve.ts.
    (name = "CVE_FEEDS", fromEnvironment = "CVE_FEEDS"),
  ],
  # The key names the database's directory under data/. Changing it starts an empty panel.
  durableObjectNamespaces = [(className = "Hub", uniqueKey = "hub", enableSql = true)],
  durableObjectStorage = (localDisk = "data"),
);
