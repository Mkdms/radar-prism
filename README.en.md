<div align="center">

<img src="web/public/favicon.svg" width="72" height="72" alt="Radar Prism">

# Radar Prism

**Self-hosted server monitoring. The agent reports and takes no commands.**

Run the panel for free on Cloudflare, or with Docker on a server of your own.

[简体中文](README.md) · **English**

[![Version](https://img.shields.io/github/v/tag/Mkdms/radar-prism?label=version&color=3b6cf6)](https://github.com/Mkdms/radar-prism/tags)
[![License](https://img.shields.io/github/license/Mkdms/radar-prism?color=3b6cf6)](LICENSE)
![Cloudflare Workers](https://img.shields.io/badge/Cloudflare-Workers-f38020?logo=cloudflare&logoColor=white)
![Docker](https://img.shields.io/badge/Docker-amd64%20%7C%20arm64-2496ed?logo=docker&logoColor=white)
![Agent](https://img.shields.io/badge/Agent-Go-00add8?logo=go&logoColor=white)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/en/overview-dark.png">
  <img src="docs/images/en/overview-light.png" width="880" alt="Overview: servers online, total bandwidth and a card for each server">
</picture>

</div>

## Features

- **Live**: CPU, memory, disk, network speed, load, processes and connections for every server, every 2 seconds by default. Cards or a table, filtered by category and country.
- **History**: live, 1 hour, 6 hours, 24 hours, 7 days and 30 days.
- **Traffic and renewal**: a monthly allowance, a reset day and four ways of counting (down plus up, the larger of the two, down only, up only). Shows what is left and when the server is due, in red when the date is near.
- **Alerts**: offline, CPU / memory / disk over a threshold for a while, traffic running out, renewal coming up. Sent by Telegram or a webhook, with an optional message on recovery.
- **Node map, wall display and public status page**: the status page is off by default. Turned on, it needs no sign-in and shows only names, online state and load.
- **Account security**: password plus an authenticator code (TOTP), recovery codes, throttled sign-in, a list of signed-in devices, and an audit log.
- **An agent that only reports**: no listening port, no commands, no self-update. It runs as an unprivileged account inside a systemd sandbox. See [Security](#security).
- **Four languages** (中文, English, 한국어, 日本語), light and dark.
- **Two ways to deploy**, with the same features: Cloudflare's free plan, or your own server.

Left out on purpose: a web terminal, remote commands, remote file management, plugins, a theme market. The panel has no channel for sending anything to a server.

## Screenshots

| Light | Dark |
|---|---|
| <img src="docs/images/en/overview-light.png" alt="Overview, light"> | <img src="docs/images/en/overview-dark.png" alt="Overview, dark"> |
| <img src="docs/images/en/server-light.png" alt="A server, light"> | <img src="docs/images/en/server-dark.png" alt="A server, dark"> |
| <img src="docs/images/en/nodes-light.png" alt="Node map, light"> | <img src="docs/images/en/nodes-dark.png" alt="Node map, dark"> |
| <img src="docs/images/en/wall-light.png" alt="Wall display, light"> | <img src="docs/images/en/wall-dark.png" alt="Wall display, dark"> |
| <img src="docs/images/en/login-light.png" alt="Sign-in, light"> | <img src="docs/images/en/login-dark.png" alt="Sign-in, dark"> |

The screenshots show sample data.

## Deploy the panel

Pick one. Both need a domain name.

| | [Option 1: Cloudflare](#option-1-cloudflare) | [Option 2: your own server](#option-2-your-own-server) |
|---|---|---|
| For | Not running a machine just for the panel | Not using Cloudflare, or many servers |
| Needs | A Cloudflare account with the domain's DNS on it; Node, pnpm and Go on your computer | A Linux server with Docker, and the domain pointing at it |
| Cost | The free plan is enough: about 40 servers reporting every 2 seconds, about 100 at every 5 | The server itself |
| A server's region | Found from its IP, or picked by hand | Picked by hand when the server is added |
| Updating | `pnpm cf:deploy` | `docker compose pull && docker compose up -d` |

### Option 1: Cloudflare

On your own computer, with Node 24+, pnpm and Go 1.27+.

1. Get the code and its dependencies:

   ```sh
   git clone https://github.com/Mkdms/radar-prism.git
   cd radar-prism
   pnpm install
   ```

2. Open `worker/wrangler.jsonc` and replace `prism.example.com` with the domain you want to use.

3. Sign in to Cloudflare (a browser window opens to ask for access):

   ```sh
   pnpm --filter radar-prism-worker exec wrangler login
   ```

4. Deploy:

   ```sh
   pnpm cf:deploy
   ```

   It ends by printing the **setup key**. It is shown this once, so write it down.

5. Open your domain, enter the setup key, and set a password and two-step sign-in.

The deploy command makes the panel's two secrets on the first run and stores them at Cloudflare. If you lose the setup key before using it, `pnpm cf:deploy --new-setup-key` makes another. Run `pnpm cf:deploy` again to update. To remove the panel and all its data: `pnpm --filter radar-prism-worker exec wrangler delete`.

### Option 2: your own server

On the server. First point the domain's A record at it, open ports 80 and 443, and install Docker (`curl -fsSL https://get.docker.com | sudo sh`). Run the commands below as root.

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

3. Start it. The HTTPS certificate is obtained and renewed automatically:

   ```sh
   docker compose up -d
   ```

4. Read the **setup key**:

   ```sh
   docker compose exec panel setup-key
   ```

5. Open `https://your-domain`, enter the setup key, and set a password and two-step sign-in.

Two containers run: the panel, and Caddy in front of it for HTTPS. The panel is the same code that runs on Cloudflare, served by [workerd](https://github.com/cloudflare/workerd), Cloudflare's open-source runtime. Its database and secrets are in the Docker volume `radar-prism_data`, which is the thing to back up.

- **Update**: `docker compose pull && docker compose up -d`.
- **Back up**: `docker compose stop panel`, then `docker run --rm -v radar-prism_data:/data -v "$PWD":/backup debian:12-slim tar czf /backup/prism-data.tar.gz -C /data .`, then `docker compose start panel`.
- **Remove**: `docker compose down --volumes` deletes the panel and all its data.
- **Your own reverse proxy**: publish the panel's port 8787 on `127.0.0.1` only and proxy to it. The proxy must terminate HTTPS, pass `Host` unchanged, set `X-Forwarded-Proto`, append the address it sees to `X-Forwarded-For`, and allow WebSocket upgrades. Never expose port 8787 itself.
- **Build the image yourself**: clone the repository, `docker build -t radar-prism .`, and add `PRISM_IMAGE=radar-prism` to `.env`.

## Add a server

A monitored server needs Linux with systemd, on amd64 or arm64.

1. Click **Add server** at the top right of the panel. Pick a region and give it a name.
2. The panel shows an install command and a token. Run the command on that server:

   ```sh
   curl -fsSL https://your-panel/install.sh | sudo sh -s -- https://your-panel
   ```

3. Paste the token when asked (it is not echoed). The server appears on the panel within seconds.

- **Update the agent**: run the same command again. The panel says when a newer version exists; nothing updates by itself.
- **Remove the agent**: `curl -fsSL https://your-panel/install.sh | sudo sh -s -- uninstall`. It leaves nothing behind.

The install script downloads the agent for the server's CPU from your panel, checks its SHA-256, creates a system account with no login, stores the token readable only by root and that account, and starts a systemd service. The agent is never run as root. It uses about 12 MB of memory and 0.07% of one core at the default interval (measured on Debian 12).

## Security

What a server gains in attack surface by running the agent:

- **No listening port.** It only connects out to the panel.
- **No commands.** If the panel sends anything after the connection is made, the agent disconnects. The code has nothing that runs a command or writes a file. The one thing the panel can tell an agent is how often to report (1 to 60 seconds), and a server can fix that itself.
- **One destination.** It connects to the panel's address only and refuses redirects.
- **A dedicated account**: no shell, no privileges, no way to gain any, a read-only file system and a limited set of system calls. Older systems get a weaker sandbox.
- **A leaked token** only lets someone report false readings for that one server.

The risk that remains is **the moment of installing or updating**. The install command runs as root, and both the script and the agent come from your panel. Whoever controls the panel's deployment (the Cloudflare account, or root on the panel's server) could take over a server the next time you run the install command on it. The panel's sign-in password alone does not allow that.

This project has had no third-party security audit.

## More documentation

The detailed guides are in Chinese for now:

- [Deploying to Cloudflare](docs/cloudflare.md): allowances, secrets, Cloudflare Access, removing the deployment
- [Deploying to your own server](docs/self-hosting.md): updating, backup and moving, your own reverse proxy, building from source, what was and was not tested
- [The agent](docs/agent.md): the install script, tested systems, the security boundary, resource use, report interval
- [Development](docs/development.md): layout, running and testing

## Built with

The agent is Go (gopsutil, coder/websocket). The panel's back end is a Cloudflare Worker with one SQLite-backed Durable Object, run by workerd when self-hosted. The front end is React, Tailwind CSS and uPlot.

## License

[MIT](LICENSE)
