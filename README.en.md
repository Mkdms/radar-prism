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

## About

Radar Prism shows the state of the servers you run: whether each is up, how much CPU and memory it uses, how much traffic is left, and when it is due for renewal. It has two parts:

- **The agent**, a small program on each monitored server that reports readings to the panel at a fixed interval.
- **The panel**, which receives the reports, keeps the history, sends alerts and serves the web interface.

Three decisions shape it:

1. **The agent only reports.** It listens on no port, runs nothing the panel sends, and never updates itself. A compromised panel is not a compromised fleet. That is why there is no web terminal, no remote command and no file manager here.
2. **The panel does not need a machine of its own.** It can run entirely on Cloudflare's free plan. Without Cloudflare, the same code runs with Docker on any server.
3. **The data stays with you.** No third-party analytics, and the pages load nothing from outside. The panel connects outward for two things only, both yours to turn on: the Telegram or webhook alerts you set up, and reading public sources at intervals once you turn on the [CVE page](docs/en/cve.md).

<details>
<summary>How it works</summary>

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

</details>

## Features

| | |
|---|---|
| **Live readings** | CPU, memory, swap, disk, network speed, disk I/O and IOPS, packets, load, processes and connections, every 2 seconds by default |
| **History** | Six charts, from live to 1 year, each with the highest, lowest and average of the stretch on screen |
| **Traffic and renewal** | A monthly allowance, a reset day, four ways of counting; a list of what is due, and a renewal that moves the date on by the months you name |
| **Alerts** | Offline; CPU, memory or disk over a threshold; traffic running out; renewal coming up. By Telegram or a webhook |
| **CVEs** | Optional. CVEs from Cloudflare Radar, the NVD and CISA KEV in one list, with a message at once for one that is being exploited |
| **Views** | Cards or a table, in an order you drag them into; a node map; a wall display for a big screen |
| **Public page** | Optional. Read-only pages anyone can open without signing in, carrying only what the admin ticks |
| **Account security** | Password plus an authenticator code, recovery codes, throttled sign-in, signed-in devices, an audit log |
| **Backup** | Export and restore the servers and settings; a self-hosted panel can be backed up and moved as a whole volume |
| **Interface** | 中文, English, 한국어, 日本語; light and dark |

Left out on purpose: a web terminal, remote commands, remote file management, plugins, a theme market, agent self-update.

<details>
<summary>Screenshots</summary>

| Light | Dark |
|---|---|
| <img src="docs/images/en/overview-light.png" alt="Overview, light"> | <img src="docs/images/en/overview-dark.png" alt="Overview, dark"> |
| <img src="docs/images/en/server-light.png" alt="A server, light"> | <img src="docs/images/en/server-dark.png" alt="A server, dark"> |
| <img src="docs/images/en/nodes-light.png" alt="Node map, light"> | <img src="docs/images/en/nodes-dark.png" alt="Node map, dark"> |
| <img src="docs/images/en/cves-light.png" alt="CVEs, light"> | <img src="docs/images/en/cves-dark.png" alt="CVEs, dark"> |
| <img src="docs/images/en/wall-light.png" alt="Wall display, light"> | <img src="docs/images/en/wall-dark.png" alt="Wall display, dark"> |
| <img src="docs/images/en/login-light.png" alt="Sign-in, light"> | <img src="docs/images/en/login-dark.png" alt="Sign-in, dark"> |

The screenshots show sample data.

</details>

## Deploy the panel

Four ways, all with the same features. Pick the one that fits and follow its steps. Every way needs a domain name. The servers being watched only run the agent and never need a port opened.

| Your case | Use | Ports to open on the panel's server | |
|---|---|---|---|
| No machine to look after just for the panel | Cloudflare; the free plan is enough | There is no panel server | [Steps](docs/en/deploy.md#option-1-cloudflare) |
| A server where ports 80 and 443 can be used | A server with Caddy | 80 and 443 | [Steps](docs/en/deploy.md#option-2-a-server-with-caddy) |
| A server with no port open, or whose address should stay hidden; the domain's DNS is at Cloudflare | A server with a Cloudflare Tunnel | None | [Steps](docs/en/deploy.md#option-3-a-server-with-a-cloudflare-tunnel) |
| A server where 80 and 443 cannot be used (a local rule about them, or something else already listening) | A server on another port, with your own certificate | One of your choosing, such as 8443 | [Steps](docs/en/deploy.md#option-4-a-server-on-another-port) |
| A server where Nginx, Traefik or the like already holds 80 and 443 | The panel alone, behind the proxy you have | The ones you have | [Notes](docs/en/deploy.md#backing-up-a-servers-panel-and-a-proxy-of-your-own) |

On Cloudflare the panel is bound by the free plan's daily allowance: about 40 servers reporting every 2 seconds, about 100 at every 5. On a server of your own there is no such limit, and one core with 512 MB of memory is enough.

The usual way is a server with Caddy. With the domain pointing at the server and ports 80 and 443 open, run this on the server as root (with your domain in place of `prism.example.com`):

```sh
mkdir -p /opt/radar-prism && cd /opt/radar-prism
curl -fsSLO https://raw.githubusercontent.com/Mkdms/radar-prism/main/selfhost/compose.yaml
curl -fsSLO https://raw.githubusercontent.com/Mkdms/radar-prism/main/selfhost/Caddyfile
echo "PRISM_DOMAIN=prism.example.com" > .env
docker compose up -d
docker compose exec panel setup-key
```

The last command prints the **setup key**. Open `https://your-domain`, enter it, and set a password and two-step sign-in.

## Add a server

A monitored server needs Linux with systemd, on amd64 or arm64, and the `curl` and `openssl` commands, which the usual systems come with.

1. Click **Add server** at the top right of the panel and give it a name. Region and category are optional; so are the traffic allowance and renewal date, which can be filled in later.
2. The panel shows the install command and a token. Copy the command with the button in its corner and paste it on that server. It looks like this (the button hands it over as one line):

   ```sh
   (cd "$(mktemp -d)" &&
     curl -fsSLO https://your-panel/agent/install.sh -O https://your-panel/agent/install.sh.sig &&
     echo <release key> | base64 -d > install.key &&
     openssl dgst -sha256 -verify install.key -keyform DER -signature install.sh.sig install.sh &&
     sudo sh install.sh https://your-panel install.key)
   ```

3. Paste the token when asked (it is not echoed and stays out of the shell history). The server appears on the panel within seconds.

The command downloads the installer and its signature, checks the signature with the **release key** written in it, and only then runs the installer as root. The private half of that key is not on the panel, so someone who takes the panel over still cannot replace the installer or the agent. The release key of official builds is the line below, and the command your panel gives should carry the same one (a panel built from source you changed signs with a key of your own: see [the notes](docs/en/deploy.md#deploying-source-you-changed)):

```
MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEOJjODS3Tsi/Vtlocv0T7+/HK9qA63aWt6jZw7MivQyBkbm4fkcormEvbGpH48EMuFOB77JBFEs/ywP7fQxCq/Q==
```

What the installer does: checks the agent's SHA-256, which is written in the installer and so covered by its signature; creates a system account with no login; stores the token in a file only root and that account can read; installs and starts a systemd service. The agent is never run as root.

Tested on Debian 12, Ubuntu 18.04 and 24.04, Rocky Linux 8 and 9, AlmaLinux 8 and 9, CentOS Stream 9 and CentOS 7. Older systems get a weaker sandbox; the differences are listed in [the agent guide](docs/agent.md).

## Maintenance

Where each command is run is said in front of it.

| | Panel on Cloudflare | Panel on your own server |
|---|---|---|
| **Update the panel** | On your own computer, in the `radar-prism` directory you cloned to deploy: `git fetch --tags && git checkout v<new version> && pnpm install --frozen-lockfile && pnpm cf:deploy` | On the panel's server, in `/opt/radar-prism`: download the compose file you deployed with again, then `docker compose up -d`. See [the notes](docs/en/deploy.md#your-own-server-once-it-runs) |
| **Update an agent** | On the monitored server: `sudo /usr/local/sbin/prism-agent-setup update`. The panel says when a newer version exists; nothing updates by itself. An agent installed before 0.2.8 is updated the first time with the install command the panel gives: press Enter when it asks for a token, and the token and settings are kept | The same |
| **Back up** | In the panel: Settings → Backup exports the servers and settings (not the account or the history) | The same; or pack the whole data volume, account and history included: see [the notes](docs/en/deploy.md#backing-up-a-servers-panel-and-a-proxy-of-your-own) |
| **Remove an agent** | On the monitored server: `sudo /usr/local/sbin/prism-agent-setup uninstall`. The panel need not be there any more | The same |
| **Remove the panel** | On your own computer, in the `radar-prism` directory: `pnpm --filter radar-prism-worker exec wrangler delete` | On the panel's server, in `/opt/radar-prism`: `docker compose down --volumes` |

Removing the panel deletes all its data for good. The agents do not go with it: each is removed on its own server.

## Security

- **The agent** listens on no port, takes no commands, does not run as root and never updates itself. A compromised panel is not a compromised fleet.
- **The panel** keeps the password with Argon2id, asks for a second factor and throttles sign-in, checks where every changing request comes from, and loads nothing from outside. Without signing in, nothing can be read by default.
- **Installing and updating**: the installer and the agent are signed with a release key whose private half is not on the panel, and a server checks the signature before it runs them as root. Updating and removing are commands on the server itself. Whoever takes the panel over cannot change what a server runs.
- **Images and builds**: the compose files name each image by its digest, the fingerprint of its contents, not by `latest`, which can be pointed elsewhere. The images the build starts from, and the build steps on GitHub, are fixed the same way.
- This project has not had a third-party security audit.

The details of each are in [Security](docs/en/security.md).

## Documentation

- [Deploying the panel](docs/en/deploy.md): the steps for each of the four ways, backup, your own reverse proxy
- [The public page](docs/en/public-page.md): where it is, what each tick shows, what is never shown
- [The CVE page](docs/en/cve.md): the sources, the list, messages, what it uses
- [Security](docs/en/security.md): what the agent and the panel each allow, and what is left
- [FAQ](docs/en/faq.md): troubleshooting, resource use, how a server's region is found

The longer guides are in Chinese for now:

- [Deploying to Cloudflare](docs/cloudflare.md) and [to your own server](docs/self-hosting.md): allowances, secrets, Cloudflare Access, updating, moving, building from source, what was and was not tested
- [The agent](docs/agent.md): the install script, tested systems, disk and packet rates, report interval
- [The CVE page](docs/cve.md): how sources are merged and batches folded, licenses
- [Development](docs/development.md): layout, running and testing, signing a build of your own (in Chinese; the last is in English [here](docs/en/deploy.md#deploying-source-you-changed))

## Roadmap

- Latency probes and route tracing (MTR). The agent already has the code that times connections; its chart is not shown in this version.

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
