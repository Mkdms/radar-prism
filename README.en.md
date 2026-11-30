<div align="center">

<img src="web/public/favicon.svg" width="72" height="72" alt="Radar Prism">

# Radar Prism

**Self-hosted server monitoring. The agent reports and takes no commands.**

Run the panel for free on Cloudflare, or with Docker on a server of your own.

[简体中文](README.md) · **English**

[![License](https://img.shields.io/badge/license-MIT-3b6cf6)](LICENSE)
![Cloudflare Workers](https://img.shields.io/badge/Cloudflare-Workers-3b6cf6?logo=cloudflare&logoColor=white)
![Docker](https://img.shields.io/badge/Docker-amd64%20%7C%20arm64-3b6cf6?logo=docker&logoColor=white)
![Agent](https://img.shields.io/badge/Agent-Go-3b6cf6?logo=go&logoColor=white)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/en/overview-dark.png">
  <img src="docs/images/en/overview-light.png" width="880" alt="Overview: servers online, total bandwidth and a card for each server">
</picture>

</div>

## Contents

- [About](#about)
- [Features](#features)
- [Screenshots](#screenshots)
- [How it works](#how-it-works)
- [Deploy the panel](#deploy-the-panel)
  - [Option 1: Cloudflare](#option-1-cloudflare)
  - [Option 2: your own server](#option-2-your-own-server)
- [Add a server](#add-a-server)
- [How a server's region is found](#how-a-servers-region-is-found)
- [The CVE page](#the-cve-page)
- [The public page](#the-public-page)
- [Maintenance](#maintenance)
- [Resource use](#resource-use)
- [Security](#security)
- [FAQ](#faq)
- [Roadmap](#roadmap)
- [More documentation](#more-documentation)
- [Development](#development)
- [Credits](#credits)
- [License](#license)

## About

Radar Prism shows the state of the servers you run: whether each is up, how much CPU and memory it uses, how much traffic is left, and when it is due for renewal. It has two parts:

- **The agent**, a small program on each monitored server that reports readings to the panel at a fixed interval.
- **The panel**, which receives the reports, keeps the history, sends alerts and serves the web interface.

Three decisions shape it:

1. **The agent only reports.** It listens on no port, runs nothing the panel sends, and never updates itself. A compromised panel is not a compromised fleet. That is why there is no web terminal, no remote command and no file manager here.
2. **The panel does not need a machine of its own.** It can run entirely on Cloudflare's free plan. Without Cloudflare, the same code runs with Docker on any server.
3. **The data stays with you.** No third-party analytics, and the pages load nothing from outside. The panel connects outward for two things only, both yours to turn on: the Telegram or webhook alerts you set up, and reading public sources at intervals once you turn on the [CVE page](#the-cve-page).

## Features

| | |
|---|---|
| **Live readings** | CPU, memory, swap, disk, network speed both ways, load, processes, TCP and UDP connections. Every 2 seconds by default; the interval is set for all agents from the panel (1 to 60 seconds) |
| **History** | Live, 1 hour, 6 hours, 24 hours, 7 days, 30 days. Per-minute data is kept 3 days, per-hour data 400 days |
| **Traffic and renewal** | A monthly allowance, a reset day and four ways of counting (down plus up, the larger of the two, down only, up only). Shows what is left and the renewal date, in red when it is near |
| **Alerts** | Offline; CPU, memory or disk over a threshold for a while; traffic running out; renewal coming up. Sent by Telegram or a webhook, with an optional message on recovery |
| **CVEs** | Optional and off by default. CVEs from three sources, Cloudflare Radar, the NVD and CISA KEV: a list to filter and search, a page for each CVE, one row for the CVEs that came out together for one product, a digest of new ones by severity, and a message at once for one that is being exploited. Every entry names its sources |
| **Views** | Cards or a table, filtered by category and country; a node map; a wall display for a big screen |
| **Public page** | Optional and off by default. Read-only pages anyone can open without signing in, laid out like the panel's own. Whether they are the front page or at `/status`, what data they carry and which pages visitors can open is the admin's to tick |
| **Account security** | Password plus an authenticator code (TOTP), recovery codes, throttled sign-in, a list of signed-in devices, an audit log |
| **System details** | Distribution, kernel, processor, virtualization (KVM, Hyper-V, VMware, LXC, OpenVZ and others), agent version and a note when a newer one exists |
| **Backup** | Export and restore the servers and settings; a self-hosted panel can also be backed up and moved as a whole volume |
| **Interface** | 中文, English, 한국어, 日本語; light and dark |

Left out on purpose: a web terminal, remote commands, remote file management, plugins, a theme market, agent self-update.

## Screenshots

| Light | Dark |
|---|---|
| <img src="docs/images/en/overview-light.png" alt="Overview, light"> | <img src="docs/images/en/overview-dark.png" alt="Overview, dark"> |
| <img src="docs/images/en/server-light.png" alt="A server, light"> | <img src="docs/images/en/server-dark.png" alt="A server, dark"> |
| <img src="docs/images/en/nodes-light.png" alt="Node map, light"> | <img src="docs/images/en/nodes-dark.png" alt="Node map, dark"> |
| <img src="docs/images/en/cves-light.png" alt="CVEs, light"> | <img src="docs/images/en/cves-dark.png" alt="CVEs, dark"> |
| <img src="docs/images/en/wall-light.png" alt="Wall display, light"> | <img src="docs/images/en/wall-dark.png" alt="Wall display, dark"> |
| <img src="docs/images/en/login-light.png" alt="Sign-in, light"> | <img src="docs/images/en/login-dark.png" alt="Sign-in, dark"> |

The screenshots show sample data.

## How it works

```mermaid
flowchart LR
  subgraph S["Monitored servers"]
    A1["Agent"]
    A2["Agent"]
  end
  subgraph P["Panel (Cloudflare or your own server)"]
    W["Entry<br/>checks and filters"]
    H["Hub<br/>state + SQLite"]
    W --> H
  end
  B["Browser"]
  N["Alerts"]
  A1 -->|"WebSocket, upstream only"| W
  A2 -->|"WebSocket, upstream only"| W
  B <-->|"HTTPS / WebSocket"| W
  H -->|"Telegram / webhook"| N
```

- **The agent** (Go, a single file) reads the system's state every few seconds and sends it to the panel over one WebSocket connection. The agent opens the connection and it carries data one way only: if the panel sends anything on it, the agent disconnects.
- **The panel** is a Cloudflare Worker with one SQLite-backed Durable Object. The entry only checks and filters. All state lives in that one object: it relays readings live to open pages, writes a summary to the database every minute, and merges those every hour.
- **On Cloudflare**, Cloudflare runs it. **On your own server**, [workerd](https://github.com/cloudflare/workerd), Cloudflare's open-source runtime, runs the same code, and the data is a SQLite file on the server's disk.
- **The front end** is a single-page React application, built once and served by the panel as static files.

## Deploy the panel

Both ways give the same features. Pick one. Both need a domain name.

| | [Option 1: Cloudflare](#option-1-cloudflare) | [Option 2: your own server](#option-2-your-own-server) |
|---|---|---|
| Where the panel runs | On Cloudflare's network | On a Linux server of yours (Docker) |
| For | Not running a machine just for the panel | Not using Cloudflare, or many servers |
| Needs | A Cloudflare account with the domain's DNS on it; Node, pnpm and Go on your computer | A server with Docker, and a domain |
| Cost | The free plan is enough | The server itself |
| Scale | Bound by Cloudflare's daily allowance: about 40 servers reporting every 2 seconds, about 100 at every 5 | No allowance to run out |
| Where the data is | Cloudflare's Durable Object | A Docker volume on the server |
| Updating | `pnpm cf:deploy` | `docker compose pull && docker compose up -d` |

### Option 1: Cloudflare

On your own computer, with Node 24+, pnpm and Go 1.27+.

1. Get the code and its dependencies:

   ```sh
   git clone https://github.com/Mkdms/radar-prism.git
   cd radar-prism
   pnpm install
   ```

2. Open `worker/wrangler.jsonc` and replace `prism.example.com` with the domain you want to use. No DNS record needs to exist yet.

3. Sign in to Cloudflare (a browser window opens to ask for access):

   ```sh
   pnpm --filter radar-prism-worker exec wrangler login
   ```

4. Deploy:

   ```sh
   pnpm cf:deploy
   ```

   It runs the security checks, builds, uploads, and ends by printing the **setup key**. The key is shown this once, so write it down.

5. Open your domain, enter the setup key, and set a password and two-step sign-in.

6. Turn on two-step sign-in for the Cloudflare account too: whoever can change this Worker can replace the install script.

The deploy command makes the panel's two secrets on the first run and stores them at Cloudflare. If you lose the setup key before using it, `pnpm cf:deploy --new-setup-key` makes another.

### Option 2: your own server

**Requirements**: Linux on amd64 or arm64, with Docker and its Compose plugin (`curl -fsSL https://get.docker.com | sudo sh` installs both). One core, 512 MB of memory and 5 GB of disk are enough; measurements are under [Resource use](#resource-use).

There are two ways to get HTTPS:

| | A. Caddy (the default) | B. Cloudflare Tunnel |
|---|---|---|
| Certificate | Caddy obtains and renews one from Let's Encrypt | Cloudflare's; none on the server |
| Ports to open on the server | 80 and 443 | None |
| Domain | Any DNS provider, with an A record pointing at the server | Its DNS must be at Cloudflare |
| The server's address | Public | Hidden |

#### A. Caddy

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

#### B. Cloudflare Tunnel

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

Either way two containers run: the panel, and Caddy or cloudflared in front of it. The panel makes the setup key itself on its first start, and the key is used once. Until setup is done, anyone holding it could create the administrator first, so finish the last step soon after starting.

Whichever way the panel is reached through Cloudflare, keep challenge pages (Under Attack mode, bot challenges) off `/agent/*` and `/install.sh`: the agent is not a browser and cannot pass them.

## Add a server

A monitored server needs Linux with systemd, on amd64 or arm64.

1. Click **Add server** at the top right of the panel and give it a name. Region and category are optional; so are the traffic allowance and renewal date, which can be filled in later.
2. The panel shows an install command and a token. Run the command on that server:

   ```sh
   curl -fsSL https://your-panel/install.sh | sudo sh -s -- https://your-panel
   ```

3. Paste the token when asked (it is not echoed and stays out of the shell history). The server appears on the panel within seconds.

The install script does four things: downloads the agent for the server's CPU from your panel and checks its SHA-256; creates a system account with no login; stores the token in a file only root and that account can read; installs and starts a systemd service. The agent is never run as root.

Tested on Debian 12, Ubuntu 18.04 and 24.04, Rocky Linux 8 and 9, AlmaLinux 8 and 9, CentOS Stream 9 and CentOS 7. Older systems get a weaker sandbox; the differences are listed in [the agent guide](docs/agent.md).

## How a server's region is found

A region is a country. It is shown in front of the server's name and gives the server its point on the map. A region picked by hand always wins. Without one, it is found automatically, from a source that depends on how the panel is deployed:

| How the panel is deployed | Where the region comes from | Precision |
|---|---|---|
| Cloudflare (option 1) | The location Cloudflare gives with each connection | City |
| Your own server, through a Cloudflare Tunnel or Cloudflare's proxy | The country Cloudflare writes in a request header | Country |
| Your own server, otherwise | A table of address ranges built into the image, looked up by the address the agent connects from | Country |

In none of these does the panel send an agent's address to a third party, and it does not store the address either.

The built-in table is `geo-whois-asn-country` from [ip-location-db](https://github.com/sapics/ip-location-db), compiled from the regional internet registries' public records and released under CC0. Packed, it is about 4 MB. Its edition is fixed with the image and it never updates itself over the network. Data of this kind is wrong for some data centres: of 17 data-centre addresses checked, it placed 15 correctly. When a region is wrong, pick the country by hand on the server's page under Edit; after that the lookup no longer overrides it. Addresses on private networks are not looked up.

## The CVE page

The CVEs page gathers vulnerabilities as they are published. It is off by default: open it, tick the sources and turn it on.

| Source | What it gives | License |
|---|---|---|
| [Cloudflare Radar](https://radar.cloudflare.com/zero-wire/cves) | The 100 newest CVEs, with a title and a score | CC BY-NC 4.0: credit required, no commercial use |
| [NVD](https://nvd.nist.gov/) | Every CVE, scores given later, and the details of each | Public domain |
| [CISA KEV](https://www.cisa.gov/known-exploited-vulnerabilities-catalog) | Vulnerabilities known to be exploited, with what CISA asks to be done | Public domain |

- **The list**: one entry per CVE, naming the sources it came from. Filter by severity, by being exploited, by source; search ids and text; in pages. CVEs are kept 60 days, exploited ones a year.
- **Batches**: an audit often ends in seven or eight CVEs for one product, published in the same minute. CVEs published within 30 minutes of each other whose titles name the same product are folded into one row: the product, how many, how many of each severity, and the highest score among them. It opens in place to the entries. The name is read from the titles, so CVEs whose titles do not name the product are left as they are.
- **A CVE's page**: affected products and versions, every score with its vector, weaknesses, references. These come from the NVD, asked when the page is opened.
- **Messages**: one at once for a CVE newly listed as exploited; for the rest a digest once an hour, grouped by severity, each entry with its sources and a link. A CVE with no score waits up to a day for one. Which kinds are sent is yours to pick.
- **Limits**: the panel does not know what software your servers run, so it cannot say which of them a CVE affects. For commercial use, leave Cloudflare Radar unticked.
- **On Cloudflare's free plan**: about 100 requests and about 10,000 database rows written a day (the plan allows 100,000 of each), and reads within the 5 million rows a day it allows. These are estimates from the code, not measured on a real account.

The sources are read every 15 minutes (Radar), 30 minutes (NVD) and 2 hours (CISA). Nothing of yours is sent to them. A webhook receives the CVEs as data as well as text, under `cves`, with `kind` set to `cve` or `cve_exploited`. How batches are told, and how that was checked against real CVEs, is in [docs/cve.md](docs/cve.md) (in Chinese).

## The public page

To let others see how the servers are doing without signing in, turn it on under **Settings → Site → Public page**. It is the panel's own pages, read-only, and off by default.

**Where it is**, one of three:

| Choice | What happens |
|---|---|
| Nowhere | There is no public page |
| At `/status` | Visitors open `https://your-domain/status`; the panel itself still asks for a sign-in |
| As the front page | The panel's address opens the public page, with sign-in at the top right; `/status` opens it too |

**What it shows**. Always, once it is on: each server's name and category, whether it is online, its country and the name of its system, CPU, memory and disk as percentages, network speed, load and uptime. The rest is ticked item by item, and each item says what it tells others:

| Tick | Adds |
|---|---|
| Sizes | Cores, and how much memory and disk each server has and uses |
| System details | System version, kernel version, processor model, kind of virtual machine, counts of processes and connections |
| Traffic used | What each server moved in the last 24 hours, 30 days, this month and since it started, and the totals |
| Plans | Traffic allowance, what is used and left, and the renewal date |
| Server pages | A page for each server with up to 30 days of CPU, memory and bandwidth |
| Node map (page) | Which countries the servers are in |
| Wall (page) | The rotating display for a big screen |

**Never shown, whatever is ticked**: a server's IP, its token, the agent's version, the note on a plan, the city or a place set by hand (visitors see the country), and anything of the panel's settings.

- What is not ticked is not hidden on the page: the panel does not send it to visitors at all.
- Visitors have nothing to add, edit or delete with, and the requests that do those need a session anyway.
- To see what visitors see, sign in and open `/status`.
- When a change is saved, visitors already watching are given the new set at once.
- With server pages on, the bandwidth chart shows how much traffic there is, with or without "Traffic used".
- At most 64 visitors at once. On Cloudflare, visitors count against the daily request allowance too.

## Maintenance

| | Cloudflare | Your own server |
|---|---|---|
| **Update the panel** | `git pull && pnpm install && pnpm cf:deploy` | `docker compose pull && docker compose up -d` |
| **Update an agent** | Run the install command again on that server. The panel says when a newer version exists; nothing updates by itself | The same |
| **Back up** | Settings → Backup exports the servers and settings (not the account or the history) | The same; or pack the whole data volume, account and history included (below) |
| **Remove an agent** | `curl -fsSL https://your-panel/install.sh \| sudo sh -s -- uninstall` | The same |
| **Remove the panel** | `pnpm --filter radar-prism-worker exec wrangler delete` | `docker compose down --volumes` |

Removing an agent deletes the service, the program, its configuration with the token, and the dedicated account and group. If something cannot be deleted, the script lists it and exits with an error. Removing the panel deletes all its data for good; remove the agents first, since the uninstall script is downloaded from the panel.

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

**Building the image yourself**: clone the repository, run `docker build -t radar-prism .`, and add `PRISM_IMAGE=radar-prism` to `.env`.

## Resource use

Measured, by the methods listed under the table.

| What | Memory | CPU | Disk |
|---|---|---|---|
| Agent | 12.4 MB | 0.07% of one core | A program of about 7.5 MB; writes nothing while running |
| Panel container, idle | 17 MB | Next to none | An image of about 100 MB |
| Panel container, 30 servers | About 68 MB | Under 1% of one core | See below |
| Caddy container, idle | 14 MB | Next to none | An image of about 25 MB |

- Agent: a Debian 12 container, reporting every 2 seconds, run for 300 seconds.
- Panel: 30 real agents reporting every 2 seconds with one dashboard open, run for 40 minutes. Memory rose from 49 MB to 68 MB over the first 10 minutes and then held between 66 and 70 MB. Longer runs, of days or more, were not tested.
- The database's size is an estimate from the length of one record, not a measurement over the full retention period: about 3 to 4 MB per server once full (3 days of minutes, 400 days of hours).
- The agent's traffic is an estimate too: about 430 bytes a report with encryption and TCP overhead, so about 0.6 GB a month upstream at one report every 2 seconds.

## Security

What a server gains in attack surface by running the agent:

- **No listening port.** It only connects out to the panel, so a scan from outside finds nothing.
- **No commands.** If the panel sends anything after the connection is made, the agent disconnects. The code has nothing that runs a command or writes a file.
- **One number from the panel**: how often to report. The agent reads it once, as the connection is made, and accepts only a whole number of seconds from 1 to 60. A server that sets its own interval keeps it.
- **One destination.** It connects to the panel's address only and refuses redirects, so a compromised panel cannot use it to reach the server's private network.
- **A dedicated account**: no shell, no privileges, no way to gain any, a read-only file system and a limited set of system calls. Older systems get a weaker sandbox.
- **A leaked token** only lets someone report false readings for that one server. It can be replaced from the panel.

On the panel's side:

- The password is stored with Argon2id. The authenticator secret and the Telegram token are stored encrypted.
- Sign-in is throttled by the visitor's address, with a second, global limit on the authenticator code. The session cookie is `HttpOnly`, `Secure`, `SameSite=Strict` and bound to the host name.
- Every request that changes something, and every WebSocket, is checked for the site it comes from. Pages carry a content security policy and load nothing from outside.
- Without a session, all that can be read is what the admin has ticked for [the public page](#the-public-page). By default that is nothing.

The risk that remains is **the moment of installing or updating**. The install command runs as root, and both the script and the agent come from your panel. Whoever controls the panel's deployment (the Cloudflare account, or root on the panel's server) could take over a server the next time you run the install command on it. The panel's sign-in password alone does not allow that: the panel has no interface for changing those files.

This project has had no third-party security audit.

## FAQ

**I did not write down the setup key.**
On Cloudflare, `pnpm cf:deploy --new-setup-key` makes another. On your own server, `docker compose exec panel setup-key` shows it again at any time. Once setup is done the key opens nothing and need not be kept.

**A server has the agent installed but stays offline on the panel.**
On that server, look at `systemctl status prism-agent` and `journalctl -u prism-agent -n 50`. The usual causes: a mistyped token (replace it from the panel and install again); a panel address that is not `https://`; or a panel reached through Cloudflare with a protection that shows a challenge page (Under Attack mode, challenge rules), which the agent, not being a browser, cannot pass.

**The region is wrong.**
Pick the country by hand on the server's page, under Edit. The lookup does not override a region picked by hand.

**I lost my authenticator, or forgot the password.**
Without the authenticator, sign in with one of the recovery codes given at setup in place of the code, then set up a new authenticator under Settings → Account. There is currently no way to recover a forgotten password.

**How many servers can one panel take?**
Cloudflare's free plan is bound by a daily request allowance: about 40 servers at one report every 2 seconds, about 100 at every 5. The panel shows the use and warns before it runs out. Your own server has no such limit; 30 servers were tested, more were not.

**Windows, macOS, or Linux without systemd?**
The install script supports Linux with systemd only. The agent itself can be run by hand elsewhere, but that is outside what is tested.

**Why no automatic updates?**
Automatic updates would mean the panel can make every server run a new program, so a compromised panel would compromise them all. The panel only says that a newer version exists; when to update is up to you.

## Roadmap

- Latency probes and route tracing (MTR). The agent already has the code that times connections; its chart is not shown in this version.

## More documentation

The detailed guides are in Chinese for now:

- [Deploying to Cloudflare](docs/cloudflare.md): allowances, secrets, Cloudflare Access, removing the deployment
- [Deploying to your own server](docs/self-hosting.md): the three ways with DNS at Cloudflare, updating, backup and moving, your own reverse proxy, building from source, what was and was not tested
- [The agent](docs/agent.md): the install script, tested systems, the security boundary, resource use, report interval
- [The CVE page](docs/cve.md): the three sources, how they are merged, how batches are folded, messages, licenses, what the panel connects to and what it uses
- [Development](docs/development.md): layout, running and testing

## Development

Needs Node 24+, pnpm and Go 1.27+; some tests need Docker.

```sh
pnpm install
pnpm build          # the agents and the pages
pnpm dev            # the panel on this machine, http://127.0.0.1:8787
pnpm demo           # in another terminal: fill it with sample data
pnpm test           # unit and end-to-end tests
```

## Credits

- [workerd](https://github.com/cloudflare/workerd) runs the panel when self-hosted.
- [gopsutil](https://github.com/shirou/gopsutil) and [coder/websocket](https://github.com/coder/websocket): the agent's readings and its connection.
- [React](https://react.dev), [Tailwind CSS](https://tailwindcss.com), [uPlot](https://github.com/leeoniya/uPlot), [Lucide](https://lucide.dev) and [Pretendard](https://github.com/orioncactus/pretendard): the interface.
- [Natural Earth](https://www.naturalearthdata.com), through [world-atlas](https://github.com/topojson/world-atlas): the map's outlines.
- [ip-location-db](https://github.com/sapics/ip-location-db): the table of addresses built into the self-hosted image.
- [Cloudflare Radar](https://radar.cloudflare.com/zero-wire/cves), the [NVD](https://nvd.nist.gov/) and [CISA KEV](https://www.cisa.gov/known-exploited-vulnerabilities-catalog): the data on the CVE page. This product uses the NVD API but is not endorsed or certified by the NVD.
- [Caddy](https://caddyserver.com): HTTPS for the self-hosted panel.

## License

[MIT](LICENSE)
