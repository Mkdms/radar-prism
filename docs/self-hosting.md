# 部署到自己的 VPS

面板也可以不用 Cloudflare，整个跑在你自己的一台服务器上。用的是同一份面板代码：Cloudflare 把运行 Worker 的程序开源了（[workerd](https://github.com/cloudflare/workerd)），镜像里装的就是它。数据存在服务器本地的 SQLite 文件里。

- [需要什么](#需要什么)
- [步骤](#步骤)
- [域名在 Cloudflare 上](#域名在-cloudflare-上)
- [用 Cloudflare Tunnel](#用-cloudflare-tunnel)
- [不用 80 和 443 端口](#不用-80-和-443-端口)
- [两个容器各做什么](#两个容器各做什么)
- [更新](#更新)
- [备份和搬家](#备份和搬家)
- [卸载](#卸载)
- [和 Cloudflare 版的区别](#和-cloudflare-版的区别)
- [服务器的地区](#服务器的地区)
- [用自己的反向代理](#用自己的反向代理)
- [从源码构建镜像](#从源码构建镜像)
- [测过什么，没测过什么](#测过什么没测过什么)

## 需要什么

- 一台 Linux 服务器，amd64 或 arm64。最低配置的 VPS 就够（1 核、512 MB 内存、5 GB 硬盘）：面板容器空载时实测占用 17 MB 内存，接入 30 台服务器时约 68 MB，Caddy 另占约 14 MB。
- 一个域名，A 记录（有 IPv6 的话加 AAAA）指向这台服务器。**必须有域名**：Agent 拒绝通过未加密的连接发送 Token，而证书要靠域名签发。
- 域名的 DNS 托管在 Cloudflare 的话，有三种接法，见[域名在 Cloudflare 上](#域名在-cloudflare-上)。下面的步骤对应其中的"仅 DNS"（灰色云朵）。
- 防火墙和云厂商的安全组放行 80 和 443 端口。这两个端口用不了的话，见[不用 80 和 443 端口](#不用-80-和-443-端口)。
- Docker 和 Compose 插件。没装的话：

  ```sh
  curl -fsSL https://get.docker.com | sudo sh
  ```

## 步骤

以下命令用 root 运行，或者在前面加 `sudo`。把 `prism.example.com` 换成你的域名。

1. 建一个目录，下载两个配置文件：

   ```sh
   mkdir -p /opt/radar-prism && cd /opt/radar-prism
   curl -fsSLO https://raw.githubusercontent.com/Mkdms/radar-prism/main/selfhost/compose.yaml
   curl -fsSLO https://raw.githubusercontent.com/Mkdms/radar-prism/main/selfhost/Caddyfile
   ```

2. 写上你的域名：

   ```sh
   echo "PRISM_DOMAIN=prism.example.com" > .env
   ```

3. 启动：

   ```sh
   docker compose up -d
   ```

   第一次会下载镜像（约 100 MB）。Caddy 会自动向 Let's Encrypt 申请证书，通常十几秒。

4. 取初始化口令：

   ```sh
   docker compose exec panel setup-key
   ```

5. 打开 `https://你的域名`，输入初始化口令，设置密码和两步验证。

初始化口令是面板第一次启动时自己生成的，只在第一次打开面板时用一次，管理员账号建好后就作废。在完成初始化之前，拿到它的人可以抢先建立管理员账号，所以启动后尽快完成第 5 步。

打不开时先看日志：`docker compose logs caddy`（证书申请失败多半是域名没解析到这台机器，或者 80 端口没放行）和 `docker compose logs panel`。

## 域名在 Cloudflare 上

DNS 托管在 Cloudflare 时有三种接法，都能用，自己选：

| | 仅 DNS（灰色云朵） | 已代理（橙色云朵） | Cloudflare Tunnel |
|---|---|---|---|
| 用哪些文件 | `compose.yaml`、`Caddyfile` | 同左 | `compose.tunnel.yaml` |
| 服务器要开的端口 | 80、443 | 80、443 | 不用开 |
| 证书 | Caddy 自动申请和续期 | 访问者看到 Cloudflare 的证书；Cloudflare 到服务器这一段用 Caddy 申请的那张 | 只有 Cloudflare 的，服务器上没有证书 |
| 服务器的 IP | 公开 | 隐藏 | 隐藏 |
| 登录限速按什么地址算 | 访问者的地址 | Cloudflare 节点的地址 | 访问者的地址 |
| 测试情况 | 测过，除了向 Let's Encrypt 申请真实证书那一步 | **没有测过** | 测过，用的是 Cloudflare 不需要账号的临时隧道 |

**仅 DNS**：按上面的[步骤](#步骤)做，在 Cloudflare 里把这条 A 记录的代理状态点成灰色云朵。Cloudflare 新建记录时默认是橙色的。

**已代理**：同样按上面的步骤做，另外注意三点。

- Cloudflare 后台 SSL/TLS 的加密模式选"完全（严格）"。不能选"灵活"：Caddy 会把 HTTP 请求转到 HTTPS，Cloudflare 再用 HTTP 回源，结果是无限跳转。
- Caddy 的证书要靠 Let's Encrypt 经过 Cloudflare 访问服务器的 80 端口来验证。这条路能不能稳定走通没有测过。稳妥的做法是先用灰色云朵启动，确认面板能打开（证书已签下来）再切成橙色，并留意两个月后的续期。
- 登录限速按 Cloudflare 节点的地址算，从同一个节点进来的人共用一个计数：别人连续输错几次密码，你也可能被暂时挡在登录页外。

**Cloudflare Tunnel**：见下一节。没有上面两点顾虑，因为隧道是进入面板的唯一通道，Cloudflare 报告的访问者地址无法伪造。

三种接法都要注意：**不要让 Cloudflare 的验证页挡住 Agent**。Agent 和安装命令不是浏览器，过不了验证。对面板域名开"Under Attack 模式"，或者有质询规则、机器人防护拦到 `/agent/*`（Agent 的上报入口、安装脚本和程序文件都在这下面），表现是服务器全部显示离线、安装命令在验签那一步失败。普通的代理和 DDoS 防护不影响。Bot Fight Mode 会不会拦 Agent 没有测过。

## 用 Cloudflare Tunnel

服务器不开任何端口，也不用证书：`cloudflared` 从服务器主动连到 Cloudflare，由 Cloudflare 在你的域名上提供 HTTPS。需要域名的 DNS 在 Cloudflare 上。

下面后台里的菜单名称来自 Cloudflare 2026 年 11 月的文档，以后可能变。

1. 打开 Cloudflare 后台，进入 **Networking → Tunnels**，点 **Create a tunnel**，起个名字，点 **Create Tunnel**。

2. 页面让你选系统并给出一条安装命令。选 Docker，命令里 `--token` 后面那一长串就是隧道令牌，复制下来。这条命令本身不用运行。

3. 在服务器上（把 `eyJ...` 换成刚才的令牌）：

   ```sh
   mkdir -p /opt/radar-prism && cd /opt/radar-prism
   curl -fsSL -o compose.yaml https://raw.githubusercontent.com/Mkdms/radar-prism/main/selfhost/compose.tunnel.yaml
   echo "TUNNEL_TOKEN=eyJ..." > .env
   docker compose up -d
   ```

4. 回到后台，等页面显示隧道已连接，点 **Continue**。然后在这条隧道的 **Routes** 页点 **Add route → Published application**：填子域名、选域名，**Service URL** 填 `http://panel:8787`，点 **Add route**。Cloudflare 会自己建好 DNS 记录。

5. 取初始化口令，打开 `https://你的域名` 完成初始化：

   ```sh
   docker compose exec panel setup-key
   ```

更新、备份、卸载和用 Caddy 时一样，见下面各节。隧道令牌等于这条隧道的钥匙，`.env` 不要外传；泄露了就在后台删掉这条隧道重建。

这套配置实测过的是：面板经 Cloudflare 的 HTTPS 完成初始化和登录，真实的 Agent 经隧道接入并实时上报，面板记录到的是访问者的真实地址（伪造的请求头不起作用），重启后数据还在。测试用的是 Cloudflare 的临时隧道（不需要账号，地址是随机的 `trycloudflare.com` 子域名）。在后台建隧道、绑定自己域名这几步是照 Cloudflare 的文档写的，没有实际点过。

## 不用 80 和 443 端口

面板本身不挑端口。默认要 80 和 443，只是因为 Caddy 向 Let's Encrypt 申请证书时，对方要从这两个端口之一访问你的域名来验证。这两个端口用不了的时候（服务器所在地对它们有备案之类的要求，或者已经被别的程序占用），有三条路：

| | Cloudflare Tunnel | 换一个端口，自带证书 | 面板放到 Cloudflare 上 |
|---|---|---|---|
| 服务器要开的端口 | 不用开 | 自选一个，如 8443 | 没有面板服务器 |
| 证书 | Cloudflare 提供 | 自己准备，到期自己换 | Cloudflare 提供 |
| 面板的地址 | `https://你的域名` | `https://你的域名:8443` | `https://你的域名` |
| 需要 | 域名的 DNS 在 Cloudflare | 一张受信任机构签发的证书 | Cloudflare 账号 |
| 怎么做 | [用 Cloudflare Tunnel](#用-cloudflare-tunnel) | 见下 | [部署到 Cloudflare](cloudflare.md#步骤) |

被监控的服务器不受这些影响：Agent 只主动向外连接面板，自己不开任何端口。

### 换一个端口，自带证书

用的是 `compose.port.yaml` 和 `Caddyfile.port`：Caddy 监听你指定的端口，证书由你提供，它不再向任何机构申请。以下命令用 root 运行。

1. 准备域名的证书（要带完整的证书链）和私钥。证书机构都支持"DNS 验证"：在域名的 DNS 里加一条 TXT 记录来证明域名是你的，不经过任何端口。常见的做法是用 acme.sh 的 DNS 方式（可以自动续期），或者在云厂商、DNS 服务商的控制台申请后下载。**自签的证书不行**：Agent 和浏览器只认受信任机构签发的证书。

2. 下载两个配置文件，建好放证书的目录：

   ```sh
   mkdir -p /opt/radar-prism/certs && cd /opt/radar-prism
   curl -fsSL -o compose.yaml https://raw.githubusercontent.com/Mkdms/radar-prism/main/selfhost/compose.port.yaml
   curl -fsSL -o Caddyfile https://raw.githubusercontent.com/Mkdms/radar-prism/main/selfhost/Caddyfile.port
   ```

3. 把证书放进去，文件名是固定的：

   - `certs/fullchain.pem`：证书和证书链
   - `certs/privkey.pem`：私钥，`chmod 600 certs/privkey.pem`

4. 写上域名和端口（换掉 `prism.example.com` 和 `8443`）：

   ```sh
   printf 'PRISM_DOMAIN=prism.example.com\nPRISM_PORT=8443\n' > .env
   ```

5. 在防火墙和云厂商的安全组里放行这个端口的 TCP。UDP 可选，放行后浏览器能用 HTTP/3。

6. 启动，取初始化口令：

   ```sh
   docker compose up -d
   docker compose exec panel setup-key
   ```

7. 打开 `https://你的域名:8443`，输入初始化口令，设置密码和两步验证。

和默认方式不同的地方：

- **地址要写全**。没有 80 端口，输入 `http://` 或者漏掉端口都不会自动跳转。面板里生成的安装命令会自己带上端口，Agent 连的也是这个地址。
- **证书到期要自己换**。覆盖 `certs` 里的两个文件，然后 `docker compose restart caddy`，Caddy 重启时才会重新读取证书。证书过期后浏览器会报警，Agent 会连不上，面板上的服务器全部显示离线。用 acme.sh 的话，可以让它在续期后把文件装到 `certs` 并执行这条重启命令。
- 也可以给 Caddy 装上 DNS 服务商的插件，让它自己用 DNS 验证申请和续期证书。这需要自己构建 Caddy 镜像，这里没有提供，也没有测过。

需要知道的限制：

- 这套配置测过的是：用临时生成的 `localhost` 证书在 8443 端口上跑通全部容器检查（`pnpm test:port`），包括真实的 Agent 经这个端口接入。真实域名加真实证书、任何云厂商的实际环境，都没有测过。
- 域名没有备案时，解析到当地服务器的其他端口上能不能正常访问，取决于云厂商和当地的规定。本项目没有测过，也无法保证。
- 服务器访问不了 Docker Hub（`caddy`、`cloudflared` 镜像在那里）或 ghcr.io（面板镜像在那里）时，要自己解决镜像的来源。
- Tunnel 是服务器主动连接 Cloudflare。服务器所在网络到 Cloudflare 的连通情况没有测过。

## 两个容器各做什么

| 容器 | 镜像 | 做什么 |
|---|---|---|
| `panel` | `ghcr.io/mkdms/radar-prism` | 面板本身。以普通账号（uid 10001）运行，只说 HTTP，不对外开放端口 |
| `caddy` | `caddy` | 对外的 80 和 443 端口。自动申请和续期证书，压缩，把请求转给面板，并告诉面板访问者的地址 |

两个镜像在 compose 文件里都写成"版本号加 digest"。digest 是镜像内容的指纹：标签可以被改指到别的内容上，指纹不能，所以服务器上运行的东西不会自己变。

数据在两个 Docker 卷里：

- `radar-prism_data`：面板的数据库，和它的两个密钥（`secrets.env`，只有面板账号可读）。**要备份的就是它。**
- `radar-prism_caddy`：证书。丢了会自动重新申请。

卷名的前缀是目录名。目录不叫 `radar-prism` 的话，用 `docker volume ls` 看实际的名字。

面板对外只能连公网地址（发 Telegram 和 Webhook 通知用），连不到服务器自己的内网，所以 Webhook 不能指向 `127.0.0.1` 或内网地址。

## 更新

镜像是按 digest 锁定的，所以 `docker compose pull` 拉不到新东西：更新就是把 compose 文件里的那一行换成新版本的。每次发布后，仓库里的 compose 文件会改成新版本的那一行，重新下载部署时用的那个文件，再启动：

```sh
cd /opt/radar-prism
curl -fsSLO https://raw.githubusercontent.com/Mkdms/radar-prism/main/selfhost/compose.yaml
docker compose up -d
```

用的是 Tunnel 或换端口那两种的，下载的是 `compose.tunnel.yaml` 或 `compose.port.yaml`，命令在各自的步骤里。自己改过 compose 文件、不想被覆盖的话，把新版本的那一行写进 `.env`，它优先于文件里的：

```
PRISM_IMAGE=ghcr.io/mkdms/radar-prism:0.2.8@sha256:f54ddb5a40c80e51f978a58e50b76f0d9b4e5ef8163947630c66422c1748e245
```

上面是当前版本的那一行，仓库里 `selfhost/compose.yaml` 写的也是它。数据和密钥都在卷里，不受影响。Agent 有新版本时，面板会在服务器页面提示，到那台服务器上运行 `sudo /usr/local/sbin/prism-agent-setup update`，见 [Agent 文档](agent.md#更新和卸载)。

**从 0.2.7 及更早的版本升级**：那时的 compose 文件写的是 `latest`。按上面的方法重新下载一次，之后镜像就是锁定的了。

0.2.8 起的镜像带一份 GitHub 签发的来源证明，想核对镜像出自这个仓库的哪次提交：

```sh
gh attestation verify oci://ghcr.io/mkdms/radar-prism@sha256:<digest> --repo Mkdms/radar-prism
```

## 备份和搬家

面板"设置 → 备份"可以导出服务器列表和设置，不含管理员账号和历史曲线。要完整备份（或者搬到另一台服务器），打包整个数据卷：

```sh
cd /opt/radar-prism
docker compose stop panel
docker run --rm -v radar-prism_data:/data -v "$PWD":/backup debian:12-slim \
  tar czf /backup/prism-data.tar.gz -C /data .
docker compose start panel
```

`prism-data.tar.gz` 里有密钥，按密码的标准保管。

恢复到一个空的卷里（新服务器上先做完上面"步骤"的 1、2 两步，把备份文件放进同一个目录；在原服务器上恢复的话，先 `docker compose down` 再 `docker volume rm radar-prism_data`）：

```sh
cd /opt/radar-prism
docker compose create
docker run --rm -v radar-prism_data:/data -v "$PWD":/backup debian:12-slim \
  tar xzf /backup/prism-data.tar.gz -C /data
docker compose up -d
```

账号、两步验证、服务器和历史数据都和原来一样。换了域名的话，各台服务器上的 Agent 要重新运行安装命令指向新地址。

## 卸载

先在每台服务器上运行 Agent 的卸载命令（它是从面板下载的，面板没了就只能[手动删](agent.md#更新和卸载)），然后：

```sh
cd /opt/radar-prism
docker compose down --volumes   # 连数据一起删，无法恢复
cd / && rm -r /opt/radar-prism
```

## 和 Cloudflare 版的区别

功能相同，只有三处不一样：

| | Cloudflare | 自己的 VPS |
|---|---|---|
| 服务器的地区 | 不选的话自动识别，到城市 | 不选的话自动识别，只到国家，见[下一节](#服务器的地区) |
| 额度 | 受 Cloudflare 每日额度限制，面板里有读数和预警 | 没有这项限制，面板里不显示 |
| 登录限速按什么地址算 | Cloudflare 报告的访问者地址 | Caddy 报告的访问者地址 |

## 服务器的地区

添加服务器时不选地区，面板会在 Agent 连上来的那一刻自己判断它在哪个国家。来源有两个，按顺序用：

1. **Cloudflare 报告的国家**。面板经 Cloudflare Tunnel 或开着 Cloudflare 代理（橙色云朵）时，Cloudflare 在每个请求里带一个 `CF-IPCountry` 请求头，写着来源国家。有它就用它。
2. **镜像里内置的地址库**。没有那个请求头时，按 Agent 的来源地址在库里查。库是打包进镜像的一个约 4 MB 的文件，查询在面板内部完成，**不会把任何地址发给第三方**。

查到国家后，地图上的点画在那个国家的代表位置（和手选时一样）。手选过地区的服务器不会被自动识别覆盖。内网地址、本机地址不查，这样的服务器地区留空，需要的话手选。

关于内置的地址库：

- 数据是 [ip-location-db](https://github.com/sapics/ip-location-db) 的 `geo-whois-asn-country`，由各地区互联网注册机构（RIR）的公开记录汇编而成，以 CC0 发布，没有署名要求。
- 版本随镜像固定（当前是 2026 年 6 月的那一版），面板不会自己联网更新它。更新面板镜像时，库跟着镜像里的版本走。
- 这类数据登记的是地址段归谁、登记在哪，对把地址段拿到别国使用的机房会判断错。抽查 17 个机房地址（Vultr、Linode、AWS、Hetzner、DigitalOcean、阿里云等），对了 15 个；错的两个是阿里云东京（判成美国）和日本 WIDE 的一段 IPv6（判成澳大利亚）。
- 想要更准，可以换成同一个项目里的 `dbip-country`（DB-IP 的数据，同一批抽查只错 1 个）自己构建镜像：安装 `@ip-location-db/dbip-country` 后用 `GEO_SOURCE=@ip-location-db/dbip-country pnpm build:selfhost`。但它的许可（CC BY 4.0）要求在显示结果的页面上放一个指向 DB-IP 的链接，这一点要你自己负责，所以没有作为默认。

开着橙色云朵而又关掉了 Cloudflare 的"IP 地理位置"功能时，没有那个请求头，面板查到的会是 Cloudflare 节点的国家而不是服务器的。这种情况手选地区。

如果面板前面没有 Cloudflare，Agent 可以自己在请求里写一个 `CF-IPCountry` 来指定国家。它能改变的只是自己那台服务器在地图上画在哪。

## 用自己的反向代理

已经有 Nginx、Traefik 等在用 80 和 443 端口时，可以不要 Caddy，只跑面板。把 `compose.yaml` 换成：

```yaml
services:
  panel:
    image: ghcr.io/mkdms/radar-prism:0.2.8@sha256:f54ddb5a40c80e51f978a58e50b76f0d9b4e5ef8163947630c66422c1748e245
    restart: unless-stopped
    init: true
    ports:
      - "127.0.0.1:8787:8787"
    volumes:
      - data:/data

volumes:
  data:
```

你的反向代理必须做到五件事，缺一不可：

1. 终止 HTTPS，把请求转给 `127.0.0.1:8787`。
2. 原样传递 `Host`。
3. 设置 `X-Forwarded-Proto: https`。面板靠它知道自己的地址是 https，否则登录请求会被当成跨站请求拒绝。
4. 设置 `X-Forwarded-For`，并且**最后一项必须是代理自己看到的来访地址**（Nginx 的 `$proxy_add_x_forwarded_for` 就是这样）。面板取最后一项作为访问者地址来做登录限速，访问者自己伪造的内容只会排在前面。
5. 支持 WebSocket 升级（`/ws`、`/ws/public`、`/agent/ws` 三个路径）。

Nginx 的写法大致如下。**这段配置没有实测过**，实测过的只有自带的 Caddy：

```nginx
location / {
    proxy_pass http://127.0.0.1:8787;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection "upgrade";
    proxy_read_timeout 300s;
}
```

不要把 8787 端口直接对公网开放：它是明文 HTTP，而且面板会相信连接方自报的访问者地址。

面板前面再套一层 CDN 也能用，但登录限速会按 CDN 节点的地址算，而不是访问者的真实地址。用 Cloudflare 的话见[域名在 Cloudflare 上](#域名在-cloudflare-上)。

## 从源码构建镜像

不想用现成的镜像，可以自己构建，大约几分钟。构建比运行吃内存得多，小内存的 VPS 上可能构建不动（下限没有测过），可以在自己的电脑上构建：

```sh
git clone --branch v0.2.9 https://github.com/Mkdms/radar-prism.git
cd radar-prism
docker build -t radar-prism .
```

`v0.2.8` 是发布标签，[标签页](https://github.com/Mkdms/radar-prism/tags)能看到有没有更新的。然后在 `/opt/radar-prism/.env` 里加一行 `PRISM_IMAGE=radar-prism`，再 `docker compose up -d`。

镜像里的所有东西都是这一步从源码构建的：Agent（Go）、页面（Vite）、面板代码。workerd 的版本由 `pnpm-lock.yaml` 固定，基础镜像按 digest 固定。构建时会核对：构建出的 Agent 和安装脚本必须和这个版本的发布签名对得上，对不上就停下。在发布标签上构建一定对得上，因为 Agent 的构建是可重现的；改过代码自己构建的，见[二次开发](development.md#二次开发)。

## 测过什么，没测过什么

测过（`pnpm test:selfhost`、`pnpm test:compose`、`pnpm test:port` 和 `pnpm test:tunnel`，后三个就是按本页的步骤各起一套）：

- 面板的全部端到端检查在 workerd 上跑通，和 Cloudflare 版用的是同一套检查。
- 用本页的 `compose.yaml` 和 `Caddyfile` 启动，经 Caddy 的 HTTPS 完成初始化、登录、添加服务器；真实的 Agent 经 HTTPS 接入并实时上报。
- 重启后数据和密钥都在；按上面的命令备份、删卷、恢复后账号和服务器都在。
- 用 `compose.port.yaml` 和 `Caddyfile.port` 启动，在 8443 端口上用提供给 Caddy 的证书走完同一套检查：Caddy 用的确实是那张证书，HTTP/3 指向同一个端口，Agent 经这个端口接入。
- 用 `compose.tunnel.yaml` 启动，经 Cloudflare 的临时隧道完成初始化、登录、Agent 接入和重启；Agent 的国家在没有手选的情况下被识别出来。
- 按来源地址识别国家（IPv4 和 IPv6）、Cloudflare 报告的国家优先、内网地址不查、伪造在前面的地址不起作用。
- amd64 镜像的完整流程；arm64 镜像在模拟器里能启动并应答。
- 镜像按发布的方式构建：容器里重新构建出的 Agent 和安装脚本，与在另一台机器（Windows）上签名的文件逐字节相同，面板发出的安装脚本带着发布签名，用发布公钥能验过。

没测过：

- 向 Let's Encrypt 申请真实证书。测试里 Caddy 用的是它给 `localhost` 自签的证书，其余和真实部署一样。
- 开着 Cloudflare 代理（橙色云朵）时配合自带的 Caddy。
- 换端口那套配置配合真实域名和证书机构签发的证书（测试里的证书是临时生成的），以及证书到期后更换。
- 用自己的 Cloudflare 账号和域名建隧道（测的是不需要账号的临时隧道）。
- 真实的 arm64 服务器。
- 长时间运行（几周以上）的内存和硬盘增长。测过的最长一次是 40 分钟：30 台服务器每 2 秒上报，面板容器的内存在前 10 分钟升到约 68 MB，之后持平。
- 上面的 Nginx 配置，以及 Caddy 以外的任何反向代理。
