# Deploying the panel

[← Back to the README](../../README.en.md)

There are four ways to deploy the panel, all with the same features. Pick the one that fits. Whichever it is, the servers being watched only run the agent: it connects out to the panel and never needs a port opened.

## Pick one

| Your case | Use | Ports to open on the panel's server | Certificate |
|---|---|---|---|
| No machine to look after just for the panel | [Option 1: Cloudflare](#option-1-cloudflare) | There is no panel server | Cloudflare's |
| A server where ports 80 and 443 can be used | [Option 2: a server with Caddy](#option-2-a-server-with-caddy) | 80 and 443 | Obtained and renewed by itself |
| A server with no port open, or whose address should stay hidden; the domain's DNS is at Cloudflare | [Option 3: a server with a Cloudflare Tunnel](#option-3-a-server-with-a-cloudflare-tunnel) | None | Cloudflare's |
| A server where 80 and 443 cannot be used (a local rule about them, or something else already listening), without Cloudflare | [Option 4: a server on another port](#option-4-a-server-on-another-port) | One of your choosing, such as 8443 | Yours to supply and to replace |
| A server where Nginx, Traefik or the like already holds 80 and 443 | [The panel alone, behind the proxy you have](../self-hosting.md#用自己的反向代理) (in Chinese) | The ones you have | The one you have |

Every way needs a domain name: the agent refuses to send its token over a connection that is not encrypted, and a certificate is issued for a name.

What differs between Cloudflare and a server of your own:

| | Option 1: Cloudflare | Options 2 to 4: your own server |
|---|---|---|
| Where the panel runs | On Cloudflare's network | On a Linux server of yours (Docker) |
| Needs | A Cloudflare account with the domain's DNS on it; Node, pnpm and Go on your computer | A server with Docker |
| Cost | The free plan is enough | The server itself |
| Scale | Bound by Cloudflare's daily allowance: about 40 servers reporting every 2 seconds, about 100 at every 5 | No allowance to run out |
| Where the data is | Cloudflare's Durable Object | A Docker volume on the server |
| Updating | Check out the new tag, then `pnpm cf:deploy` | Download the compose file again, then `docker compose up -d` |

**Options 2 to 4 ask the same of the server**: Linux on amd64 or arm64, with Docker and its Compose plugin (`curl -fsSL https://get.docker.com | sudo sh` installs both). One core, 512 MB of memory and 5 GB of disk are enough; measurements are under [Resource use](faq.md#resource-use).

## Option 1: Cloudflare

For: not looking after a machine just for the panel. It runs on Cloudflare's network, and the free plan is enough.

On your own computer, with Node 24+, pnpm and Go 1.27+.

1. Get the code and its dependencies:

   ```sh
   git clone --branch v0.2.8 https://github.com/Mkdms/radar-prism.git
   cd radar-prism
   pnpm install --frozen-lockfile
   ```

   `v0.2.8` is a release tag: what is deployed is one fixed version, not a branch that keeps moving. [The tags](https://github.com/Mkdms/radar-prism/tags) show whether there is a newer one.

2. Open `worker/wrangler.jsonc` and replace `prism.example.com` with the domain you want to use. No DNS record needs to exist yet.

3. Sign in to Cloudflare (a browser window opens to ask for access):

   ```sh
   pnpm --filter radar-prism-worker exec wrangler login
   ```

4. Deploy:

   ```sh
   pnpm cf:deploy
   ```

   It builds, runs the security checks, uploads, and ends by printing the **setup key**. The key is shown this once, so write it down.

   The build stops, and nothing is uploaded, unless the agent and the installer it made are the ones this version's release signatures were made for. Built from a release tag they always are: the agent builds to the same bytes on every machine. A build of source you changed is signed with a key of your own instead: see [Deploying source you changed](#deploying-source-you-changed).

5. Open your domain, enter the setup key, and set a password and two-step sign-in.

6. Turn on two-step sign-in for the Cloudflare account too: whoever can change this Worker can read everything on the panel and replace its pages. The installer and the agent are signed, and those they cannot replace: see [Security](security.md).

The deploy command makes the panel's two secrets on the first run and stores them at Cloudflare. If you lose the setup key before using it, `pnpm cf:deploy --new-setup-key` makes another.

To update later: `git fetch --tags && git checkout v<new version> && pnpm install --frozen-lockfile && pnpm cf:deploy`.

## Option 2: a server with Caddy

For: a server where ports 80 and 443 can be used. Caddy obtains and renews a certificate from Let's Encrypt by itself, and the domain can be with any DNS provider.

Point the domain's A record at the server and open ports 80 and 443. Run the commands below as root.

1. Download the two configuration files:

   ```sh
   mkdir -p /opt/radar-prism && cd /opt/radar-prism
   curl -fsSLO https://raw.githubusercontent.com/Mkdms/radar-prism/main/selfhost/compose.yaml
   curl -fsSLO https://raw.githubusercontent.com/Mkdms/radar-prism/main/selfhost/Caddyfile
   ```

2. Name your domain (in place of `prism.example.com`):

   ```sh
   echo "PRISM_DOMAIN=prism.example.com" > .env
   ```

3. Start it:

   ```sh
   docker compose up -d
   ```

4. Read the **setup key**:

   ```sh
   docker compose exec panel setup-key
   ```

5. Open `https://your-domain`, enter the setup key, and set a password and two-step sign-in.

With the domain's DNS at Cloudflare, a "DNS only" record (grey cloud) is the simplest. The proxy (orange cloud) works too, with three things to mind: set the SSL/TLS mode to Full (strict), never Flexible, which loops on redirects; Caddy's certificate then has to be validated through Cloudflare, which was not tested; and sign-in throttling goes by the address of Cloudflare's node instead of the visitor's.

## Option 3: a server with a Cloudflare Tunnel

For: opening no port on the server, or keeping its address to yourself. `cloudflared` connects out from the server to Cloudflare, which serves the panel on your domain over HTTPS; the server holds no certificate. The domain's DNS must be at Cloudflare. The tunnel itself costs nothing. Run the commands below as root.

1. In the Cloudflare dashboard go to **Networking → Tunnels**, select **Create a tunnel**, name it and create it. Choose Docker as the system. In the command the page shows, the long string after `--token` is the tunnel's token: copy it. The command itself is not needed.

2. On the server (with the token in place of `eyJ...`):

   ```sh
   mkdir -p /opt/radar-prism && cd /opt/radar-prism
   curl -fsSL -o compose.yaml https://raw.githubusercontent.com/Mkdms/radar-prism/main/selfhost/compose.tunnel.yaml
   echo "TUNNEL_TOKEN=eyJ..." > .env
   docker compose up -d
   ```

3. Back in the dashboard, on the tunnel's **Routes** tab, select **Add route → Published application**. Enter a subdomain, pick the domain, and set **Service URL** to `http://panel:8787`.

4. Read the setup key and open `https://your-domain` to finish:

   ```sh
   docker compose exec panel setup-key
   ```

## Option 4: a server on another port

For: a server where 80 and 443 cannot be used, without Cloudflare. Caddy listens on a port you name (8443 below) with a certificate you supply: Let's Encrypt checks a domain through port 80 or 443, so here Caddy cannot ask for one itself. Run the commands below as root.

1. Get a certificate for the domain, with its full chain, and its key. Every authority offers DNS validation: a TXT record in the domain's DNS proves the domain is yours, and no port is involved. The usual ways are acme.sh in its DNS mode, which renews by itself, or the console of a cloud or DNS provider. **A self-signed certificate will not do**: the agent and browsers accept only certificates from an authority they trust.

2. Download the two configuration files and make the directory for the certificate:

   ```sh
   mkdir -p /opt/radar-prism/certs && cd /opt/radar-prism
   curl -fsSL -o compose.yaml https://raw.githubusercontent.com/Mkdms/radar-prism/main/selfhost/compose.port.yaml
   curl -fsSL -o Caddyfile https://raw.githubusercontent.com/Mkdms/radar-prism/main/selfhost/Caddyfile.port
   ```

3. Put the certificate in it, under these names: `certs/fullchain.pem` (the certificate and its chain) and `certs/privkey.pem` (the key).

4. Name your domain and port (in place of `prism.example.com` and `8443`):

   ```sh
   printf 'PRISM_DOMAIN=prism.example.com\nPRISM_PORT=8443\n' > .env
   ```

5. Open the port for TCP in the firewall and the provider's security group (UDP too if browsers are to use HTTP/3), and point the domain's A record at the server.

6. Start it and read the **setup key**:

   ```sh
   docker compose up -d
   docker compose exec panel setup-key
   ```

7. Open `https://your-domain:8443`, enter the setup key, and set a password and two-step sign-in.

What differs from option 2:

- The address has to be written in full. There is no port 80, so `http://` or a missing port is not sent on anywhere. The install command the panel makes carries the port by itself.
- Replacing the certificate is yours to do: overwrite the two files in `certs`, then `docker compose restart caddy`. Once a certificate has run out the agents cannot connect, and every server shows as offline.
- Whether a domain may be served from a server on another port, where a rule covers 80 and 443, is for the provider and the local rules to say. This project has not tested it and cannot promise it. If in doubt take option 1 or 3, which serve nothing to the public from that server.

What was and was not tested of this setup is in [docs/self-hosting.md](../self-hosting.md#不用-80-和-443-端口) (in Chinese).

## Your own server: once it runs

Options 2 to 4 each run two containers: the panel, and Caddy or cloudflared in front of it. The panel makes the setup key itself on its first start, and the key is used once. Until setup is done, anyone holding it could create the administrator first, so finish the last step soon after starting.

Whichever way the panel is reached through Cloudflare, keep challenge pages (Under Attack mode, bot challenges) off `/agent/*`, where the agent reports and the installer and the agent are downloaded from: neither the agent nor the install lines are a browser, and they cannot pass them.

**Updating.** The compose files name the panel's image by version and digest. A digest is the fingerprint of the image's contents, so what runs on the server never changes by itself, and `docker compose pull` finds nothing new. After each release the compose files in the repository name the new image: download the one you deployed with again, then `docker compose up -d`. If you changed your compose file and want to keep it, put the new line in `.env` instead, where it wins over the file:

```
PRISM_IMAGE=ghcr.io/mkdms/radar-prism:0.2.8@sha256:f54ddb5a40c80e51f978a58e50b76f0d9b4e5ef8163947630c66422c1748e245
```

That is the current one. A panel deployed with 0.2.7 or earlier has a compose file that says `latest`: download it again once, and from then on the image is fixed.

## Backing up a server's panel, and a proxy of your own

Packing a self-hosted panel's volume, for a full backup or a move to another server:

```sh
cd /opt/radar-prism
docker compose stop panel
docker run --rm -v radar-prism_data:/data -v "$PWD":/backup debian:12-slim \
  tar czf /backup/prism-data.tar.gz -C /data .
docker compose start panel
```

The archive holds the panel's secrets. To restore it into an empty volume: `docker compose create`, then the same `docker run` with `tar xzf /backup/prism-data.tar.gz -C /data`, then `docker compose up -d`.

**Your own reverse proxy**, in place of Caddy: publish the panel's port 8787 on `127.0.0.1` only and proxy to it. The proxy must terminate HTTPS, pass `Host` unchanged, set `X-Forwarded-Proto`, append the address it sees to `X-Forwarded-For`, and allow WebSocket upgrades. Never expose port 8787 itself.

**Building the image yourself**: `git clone --branch v0.2.8 https://github.com/Mkdms/radar-prism.git`, run `docker build -t radar-prism .` in it, and add `PRISM_IMAGE=radar-prism` to `.env`. The build stops unless the agent and installer it made are the ones the release signed, which they are when built from a release tag. For source you changed, see below.

## Deploying source you changed

The project is yours to change and run. The one thing to know about is signing: the installer and the agent that a panel hands to servers are signed, and a server runs them only if the signature checks ([why](security.md)). Official releases are signed by the maintainer. A build of source you changed is not an official release, and you sign it yourself. You do not need the official key, and nothing asks for it.

| What you changed | What to do |
|---|---|
| Nothing yet: developing on your own machine | Nothing. `pnpm build` signs with a key it makes for this machine only (`dist/dev-signing-key.pem`) |
| The panel (`web/`, `worker/`), but not `agent/` or the version | No signing. The agent and installer build to the same bytes as the official ones, so the official signatures still fit |
| `agent/` (the agent or the installer), or the version | Make a key of your own and sign with it, as below |

Make the key once, and keep it outside the repository and off the panel:

```sh
pnpm release:key ~/prism-signing-key.pem     # makes the key and prints its public half
```

To Cloudflare, with the key:

```sh
PRISM_SIGNING_KEY=~/prism-signing-key.pem pnpm cf:deploy
```

In the second case of the table no key is needed, but `--untagged` is: `pnpm cf:deploy --untagged`. Without it the deploy is refused, because your commit is not one of the official release tags.

An image of your own: the key cannot go into the image's build, so sign on your machine first, commit the signatures to your repository, then build:

```sh
PRISM_SIGNING_KEY=~/prism-signing-key.pem pnpm release:sign   # writes release/signatures.json
git commit -am "Sign my build"
docker build -t radar-prism .
```

To only try an image out: `docker build --build-arg PRISM_RELEASE=0 -t radar-prism .` signs with a key that is thrown away with the build, so after every rebuild the agents have to be installed again.

Once you sign with your own key:

- The lines your panel gives under "Add server" carry **your** public key, and that is the one your servers trust. It differs from the one published in the README, as it should.
- After every change to `agent/` or the version, sign again: a deploy to Cloudflare with `PRISM_SIGNING_KEY` set does, and for an image run `pnpm release:sign` again.
- Keep a copy of the key. Without it, servers that are already installed cannot check a newer build of yours, and each has to be installed again with a new key.
- Moving servers from the official build to yours, or back, changes the key, so `prism-agent-setup update` on a server refuses. Install again on each server with the lines the panel gives; the token and settings are kept.
