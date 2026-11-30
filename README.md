<div align="center">

<img src="web/public/favicon.svg" width="72" height="72" alt="Radar Prism">

# Radar Prism

**自建的服务器监控探针。Agent 只上报数据，不接受任何命令。**

面板可以免费跑在 Cloudflare 上，也可以用 Docker 跑在自己的 VPS 上。

**简体中文** · [English](README.en.md)

[![许可](https://img.shields.io/badge/license-MIT-3b6cf6)](LICENSE)
![Cloudflare Workers](https://img.shields.io/badge/Cloudflare-Workers-3b6cf6?logo=cloudflare&logoColor=white)
![Docker](https://img.shields.io/badge/Docker-amd64%20%7C%20arm64-3b6cf6?logo=docker&logoColor=white)
![Agent](https://img.shields.io/badge/Agent-Go-3b6cf6?logo=go&logoColor=white)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/overview-dark.png">
  <img src="docs/images/overview-light.png" width="880" alt="概览：在线数量、总带宽和每台服务器的卡片">
</picture>

</div>

## 目录

- [简介](#简介)
- [特性](#特性)
- [截图](#截图)
- [工作原理](#工作原理)
- [部署面板](#部署面板)
  - [方式一：Cloudflare](#方式一cloudflare)
  - [方式二：自己的 VPS](#方式二自己的-vps)
- [添加服务器](#添加服务器)
- [服务器的地区是怎么确定的](#服务器的地区是怎么确定的)
- [漏洞订阅（CVE）](#漏洞订阅cve)
- [公开页面](#公开页面)
- [日常维护](#日常维护)
- [资源占用](#资源占用)
- [安全边界](#安全边界)
- [常见问题](#常见问题)
- [路线图](#路线图)
- [文档](#文档)
- [开发](#开发)
- [致谢](#致谢)
- [许可](#许可)

## 简介

Radar Prism 用来看自己手上那些服务器的状态：在不在线、CPU 和内存用了多少、流量还剩多少、哪天到期。它由两部分组成：

- **Agent**：装在每台被监控的服务器上的一个小程序，定时把读数上报给面板。
- **面板**：接收上报、保存历史、发告警，并提供网页界面。

设计上有三个取舍：

1. **Agent 只上报。** 它不监听端口，不执行面板发来的任何东西，也不会自己更新。面板被攻破不等于服务器被攻破。因此这里没有网页终端、远程命令和文件管理。
2. **面板不必占一台机器。** 它可以整个跑在 Cloudflare 的免费套餐上；不想用 Cloudflare 时，同一份代码用 Docker 跑在任何一台 VPS 上。
3. **数据只在你自己手里。** 没有第三方统计，页面不加载任何外部资源。面板向外的连接只有两类，都由你决定开不开：你配置的 Telegram 或 Webhook 通知，以及开启[漏洞订阅](#漏洞订阅cve)后对公开数据源的定时读取。

## 特性

| | |
|---|---|
| **实时读数** | CPU、内存、Swap、硬盘、上下行网速、负载、进程数、TCP/UDP 连接数。默认每 2 秒更新，间隔可在面板里统一调整（1 到 60 秒） |
| **历史曲线** | 实时、1 小时、6 小时、24 小时、7 天、30 天。分钟级数据保留 3 天，小时级保留 400 天 |
| **流量与到期** | 每月流量额度、重置日、四种计费方式（双向相加、取较大值、只算下行、只算上行）；显示剩余流量和到期日，临近到期变红 |
| **告警** | 离线、CPU / 内存 / 硬盘持续超阈值、流量快用完、即将到期；经 Telegram 或 Webhook 发出，恢复时可再通知一次 |
| **漏洞订阅** | 可选，默认关闭。汇集 Cloudflare Radar、NVD、CISA KEV 三个来源的 CVE：列表、筛选、搜索、每条的详情；同一产品同一批公开的折叠成一行；新漏洞按严重级汇总推送，已被实际利用的立即推送，每条标明来源 |
| **展示** | 卡片和表格两种视图，按分类和国家筛选；节点地图；适合投屏的大屏 |
| **公开页面** | 可选，默认关闭。不登录就能看的只读页面，版式和后台一样；放在首页还是 `/status`、公开哪些数据、访客能打开哪些页面，都由管理员勾选 |
| **账号安全** | 密码加两步验证（TOTP）、恢复码、登录限速、查看和退出其他登录设备、操作日志 |
| **系统信息** | 发行版、内核、处理器、虚拟化类型（KVM、Hyper-V、VMware、LXC、OpenVZ 等）、Agent 版本和可更新提示 |
| **备份** | 导出和恢复服务器列表与设置；自建版可以整卷备份和搬迁 |
| **界面** | 中文、English、한국어、日本語；亮色和暗色 |

有意不做的：网页终端、远程执行命令、远程文件管理、插件、主题市场、Agent 自动更新。

## 截图

| 亮色 | 暗色 |
|---|---|
| <img src="docs/images/overview-light.png" alt="概览，亮色"> | <img src="docs/images/overview-dark.png" alt="概览，暗色"> |
| <img src="docs/images/server-light.png" alt="服务器详情，亮色"> | <img src="docs/images/server-dark.png" alt="服务器详情，暗色"> |
| <img src="docs/images/nodes-light.png" alt="节点分布，亮色"> | <img src="docs/images/nodes-dark.png" alt="节点分布，暗色"> |
| <img src="docs/images/cves-light.png" alt="漏洞，亮色"> | <img src="docs/images/cves-dark.png" alt="漏洞，暗色"> |
| <img src="docs/images/wall-light.png" alt="大屏，亮色"> | <img src="docs/images/wall-dark.png" alt="大屏，暗色"> |
| <img src="docs/images/login-light.png" alt="登录，亮色"> | <img src="docs/images/login-dark.png" alt="登录，暗色"> |

截图里是演示数据。

## 工作原理

```mermaid
flowchart LR
  subgraph S["被监控的服务器"]
    A1["Agent"]
    A2["Agent"]
  end
  subgraph P["面板（Cloudflare 或自己的 VPS）"]
    W["入口<br/>校验与过滤"]
    H["Hub<br/>状态 + SQLite"]
    W --> H
  end
  B["浏览器"]
  N["通知"]
  A1 -->|"WebSocket，只上行"| W
  A2 -->|"WebSocket，只上行"| W
  B <-->|"HTTPS / WebSocket"| W
  H -->|"Telegram / Webhook"| N
```

- **Agent**（Go，单个文件）每隔几秒读一次系统状态，通过一条 WebSocket 连接发给面板。连接由 Agent 主动发起，只有上行；面板在这条连接上发来任何数据，Agent 就断开。
- **面板**是一个 Cloudflare Worker 加一个带 SQLite 的 Durable Object。入口只做校验和过滤，全部状态在那一个对象里：实时转发给打开着的页面，每分钟汇总一次写入数据库，每小时再合并一次。
- **在 Cloudflare 上**，这些由 Cloudflare 运行；**在自己的 VPS 上**，由 Cloudflare 开源的运行时 [workerd](https://github.com/cloudflare/workerd) 运行同一份代码，数据是服务器本地的一个 SQLite 文件。
- **前端**是 React 写的单页应用，构建后由面板当静态文件发出。

## 部署面板

两种方式功能相同，选一种。都需要一个域名。

| | [方式一：Cloudflare](#方式一cloudflare) | [方式二：自己的 VPS](#方式二自己的-vps) |
|---|---|---|
| 面板跑在哪 | Cloudflare 的网络上 | 你的一台 Linux 服务器上（Docker） |
| 适合 | 不想为面板单独开一台机器 | 不想用 Cloudflare，或者服务器很多 |
| 需要 | Cloudflare 账号，域名的 DNS 托管在 Cloudflare；自己电脑上有 Node、pnpm、Go | 一台装了 Docker 的服务器，一个域名 |
| 费用 | 免费套餐够用 | 只有服务器本身 |
| 规模 | 受 Cloudflare 每日额度限制：每 2 秒上报约 40 台，每 5 秒约 100 台 | 没有额度限制 |
| 数据在哪 | Cloudflare 的 Durable Object | 服务器上的 Docker 卷 |
| 更新 | `pnpm cf:deploy` | `docker compose pull && docker compose up -d` |

### 方式一：Cloudflare

在你自己的电脑上操作，需要 Node 24+、pnpm、Go 1.27+。

1. 取代码，装依赖：

   ```sh
   git clone https://github.com/Mkdms/radar-prism.git
   cd radar-prism
   pnpm install
   ```

2. 打开 `worker/wrangler.jsonc`，把 `prism.example.com` 换成你要用的域名。不用事先建 DNS 记录。

3. 登录 Cloudflare（会打开浏览器让你授权）：

   ```sh
   pnpm --filter radar-prism-worker exec wrangler login
   ```

4. 发布：

   ```sh
   pnpm cf:deploy
   ```

   它依次做安全检查、构建、上传，结束时打印一串**初始化口令**。口令只显示这一次，先记下来。

5. 打开你的域名，输入初始化口令，设置密码和两步验证。

6. 给 Cloudflare 账号本身也开两步验证：能改这个 Worker 的人，就能换掉安装脚本。

额度的算法、两个密钥的来历、Cloudflare Access、取消部署等见 [docs/cloudflare.md](docs/cloudflare.md)。

### 方式二：自己的 VPS

**服务器要求**：Linux，amd64 或 arm64，装有 Docker 和 Compose 插件（没有的话 `curl -fsSL https://get.docker.com | sudo sh`）。1 核、512 MB 内存、5 GB 硬盘就够，实测数字见[资源占用](#资源占用)。

HTTPS 有两种接法：

| | A. Caddy（默认） | B. Cloudflare Tunnel |
|---|---|---|
| 证书 | Caddy 自动向 Let's Encrypt 申请和续期 | 由 Cloudflare 提供，服务器上没有证书 |
| 服务器要开的端口 | 80、443 | 不用开 |
| 域名 | 任何 DNS 服务商，A 记录指向服务器 | DNS 必须托管在 Cloudflare |
| 服务器的 IP | 公开 | 隐藏 |

#### A. Caddy

先把域名的 A 记录指向这台服务器，放行 80 和 443 端口。以下命令用 root 运行。

1. 下载两个配置文件：

   ```sh
   mkdir -p /opt/radar-prism && cd /opt/radar-prism
   curl -fsSLO https://raw.githubusercontent.com/Mkdms/radar-prism/main/selfhost/compose.yaml
   curl -fsSLO https://raw.githubusercontent.com/Mkdms/radar-prism/main/selfhost/Caddyfile
   ```

2. 写上你的域名（换掉 `prism.example.com`）：

   ```sh
   echo "PRISM_DOMAIN=prism.example.com" > .env
   ```

3. 启动：

   ```sh
   docker compose up -d
   ```

4. 取**初始化口令**：

   ```sh
   docker compose exec panel setup-key
   ```

5. 打开 `https://你的域名`，输入初始化口令，设置密码和两步验证。

域名的 DNS 在 Cloudflare 上时，这条 A 记录设成"仅 DNS"（灰色云朵）最省事；想开代理（橙色云朵）也可以，注意事项见 [docs/self-hosting.md](docs/self-hosting.md#域名在-cloudflare-上)。

#### B. Cloudflare Tunnel

1. 在 Cloudflare 后台进入 **Networking → Tunnels**，点 **Create a tunnel**，起个名字并创建。系统选 Docker，页面给出的命令里 `--token` 后面那一长串是隧道令牌，复制下来（命令本身不用运行）。

2. 在服务器上（把 `eyJ...` 换成令牌）：

   ```sh
   mkdir -p /opt/radar-prism && cd /opt/radar-prism
   curl -fsSL -o compose.yaml https://raw.githubusercontent.com/Mkdms/radar-prism/main/selfhost/compose.tunnel.yaml
   echo "TUNNEL_TOKEN=eyJ..." > .env
   docker compose up -d
   ```

3. 回到后台，在这条隧道的 **Routes** 页点 **Add route → Published application**：填子域名、选域名，**Service URL** 填 `http://panel:8787`。

4. 取初始化口令，打开 `https://你的域名` 完成初始化：

   ```sh
   docker compose exec panel setup-key
   ```

两种接法启动的都是两个容器：面板本身，和它前面的 Caddy 或 cloudflared。初始化口令是面板第一次启动时自己生成的，只用一次；在完成初始化之前，拿到它的人可以抢先建立管理员账号，所以启动后尽快完成最后一步。

备份和搬家、换用自己的 Nginx、从源码构建镜像、哪些测过哪些没测，见 [docs/self-hosting.md](docs/self-hosting.md)。

## 添加服务器

被监控的服务器需要 Linux 和 systemd，amd64 或 arm64。

1. 在面板右上角点**添加服务器**，填名称。地区和分类可以不填，流量额度和到期日也可以以后再补。
2. 面板给出一条安装命令和一个 Token。在那台服务器上运行命令：

   ```sh
   curl -fsSL https://你的面板域名/install.sh | sudo sh -s -- https://你的面板域名
   ```

3. 按提示粘贴 Token（输入不回显，不进命令历史）。几秒后服务器出现在面板上。

安装脚本做四件事：从你的面板下载对应架构的 Agent 并核对 SHA-256；创建没有登录权限的专用账号；把 Token 存成只有 root 和该账号可读的文件；安装并启动 systemd 服务。Agent 从不以 root 身份运行。

实测过的系统：Debian 12、Ubuntu 18.04 和 24.04、Rocky Linux 8 和 9、AlmaLinux 8 和 9、CentOS Stream 9、CentOS 7。各系统上沙箱的差别、手动运行、上报间隔等见 [docs/agent.md](docs/agent.md)。

## 服务器的地区是怎么确定的

地区只到国家，用来在名称前显示国家、在地图上画点。手动选的永远优先；不选时自动识别，来源取决于面板怎么部署：

| 面板的部署方式 | 自动识别的来源 | 精度 |
|---|---|---|
| Cloudflare（方式一） | Cloudflare 随每个连接给出的位置 | 城市 |
| VPS，经 Cloudflare Tunnel 或开着 Cloudflare 代理 | Cloudflare 写在请求头里的来源国家 | 国家 |
| VPS，其他情况 | 镜像里内置的离线地址库，按 Agent 的来源地址查 | 国家 |

三种情况下，面板都不会把 Agent 的 IP 发给任何第三方去查，也不保存它。

内置的地址库是 [ip-location-db](https://github.com/sapics/ip-location-db) 的 `geo-whois-asn-country`，由各地区互联网注册机构的公开记录汇编而成，以 CC0 发布，打包后约 4 MB。它的版本随镜像固定，不会自己联网更新。这类数据对少数机房会判断错：抽查 17 个机房地址，对了 15 个。识别错了在服务器页面点"编辑"手选即可，手选之后不会再被自动识别覆盖。内网地址不查。

## 漏洞订阅（CVE）

顶部导航的"漏洞"页把新公开的 CVE 汇集到一处。默认关闭，在那一页勾选来源后开启。

| 来源 | 提供什么 | 许可 |
|---|---|---|
| [Cloudflare Radar](https://radar.cloudflare.com/zero-wire/cves) | 最新公开的 100 条，带标题和评分 | CC BY-NC 4.0：需署名，不可商用 |
| [NVD](https://nvd.nist.gov/) | 全部 CVE、之后补上的评分，以及每条的详情 | 公共领域 |
| [CISA KEV](https://www.cisa.gov/known-exploited-vulnerabilities-catalog) | 已被实际利用的漏洞清单，附处置要求 | 公共领域 |

- **列表**：同一条 CVE 合并成一条，写明来自哪些来源。按严重级、是否已被利用、来源筛选，按编号或文字搜索，分页显示。保留 60 天，已被利用的保留一年。
- **成批的折叠**：一次审计常常一口气公开同一产品的七八条 CVE。公开时间相差不到 30 分钟、标题里是同一个产品名的，折叠成一行，显示产品名、条数、各严重级的数量和其中最高的评分，点开就是原来的每一条。产品名是从标题里读出来的，标题没写产品的不会折叠。
- **详情**：点标题进入，有受影响的产品和版本、每个评分和它的向量、缺陷类型、参考资料。
- **推送**：已被利用的立即发；其余每小时汇总一条，按严重级分组，每条带来源和链接。还没评分的最多等一天，等到评分再归类。推哪些类别可以选。
- **边界**：面板不知道你的服务器装了什么软件，所以不会判断"哪台机器受影响"。商业用途不要勾选 Cloudflare Radar。
- **在 Cloudflare 免费套餐上的用量**：每天约 100 次请求、约一万行数据库写入（免费额度各 10 万），读取在额度（每天 500 万行）之内。这是按代码估算的，没有在真实账号上量过。

读取间隔、合并规则、折叠的判断规则和实测结果、Webhook 的数据格式、换用镜像地址等见 [docs/cve.md](docs/cve.md)。

## 公开页面

想让别人不登录也能看到服务器状态，在 **设置 → 站点 → 公开页面** 里开启。它就是后台那几个页面的只读版，默认关闭。

**放在哪里**，三选一：

| 选项 | 效果 |
|---|---|
| 不公开 | 没有公开页面 |
| 在 `/status` | 访客打开 `https://你的域名/status`；面板首页仍然要登录 |
| 作为首页 | 打开面板的地址就是公开页面，登录入口在右上角；`/status` 也能打开 |

**公开什么**。开启后总会显示：名称、分类、是否在线、所在国家、系统名称，CPU、内存、硬盘的占用百分比，网速、负载和运行时间。其余的逐项勾选，每一项旁边都写着它会让别人知道什么：

| 勾选项 | 多公开的内容 |
|---|---|
| 配置大小 | 核心数，内存、硬盘的容量和已用量 |
| 系统详情 | 系统版本、内核版本、处理器型号、虚拟化类型，进程数和连接数 |
| 流量用量 | 每台最近 24 小时、30 天、本月和开机以来的流量，以及合计 |
| 套餐 | 流量额度、已用和剩余、到期日 |
| 服务器详情（页面） | 每台一页，有最长 30 天的 CPU、内存和带宽曲线 |
| 节点分布（页面） | 服务器在哪些国家 |
| 大屏（页面） | 投屏用的轮播页 |

**任何时候都不公开**：服务器的 IP、Token、Agent 版本、套餐里的备注、所在城市和手动指定的位置（访客只看到国家）、面板的任何设置。

几点说明：

- 没勾选的数据不是在页面上藏起来，而是面板根本不发给访客。
- 访客没有添加、编辑、删除的入口；这些操作的接口本来就需要登录。
- 管理员想看访客看到的样子，登录后打开 `/status` 即可。
- 改动保存后，正在看的访客会立刻按新的设置重新取数据。
- 勾了"服务器详情"后，带宽曲线能看出流量大小，即使没有勾"流量用量"。
- 最多同时 64 个访客。面板在 Cloudflare 上时，访客打开页面也占每日请求额度。

## 日常维护

| | Cloudflare | 自己的 VPS |
|---|---|---|
| **更新面板** | `git pull && pnpm install && pnpm cf:deploy` | `docker compose pull && docker compose up -d` |
| **更新 Agent** | 在那台服务器上再运行一次安装命令。面板会在有新版本时提示，不会自动更新 | 同左 |
| **备份** | 设置 → 备份，导出服务器列表和设置（不含账号和历史曲线） | 同左；或者打包整个数据卷，连账号和历史一起，见[文档](docs/self-hosting.md#备份和搬家) |
| **卸载 Agent** | `curl -fsSL https://你的面板域名/install.sh \| sudo sh -s -- uninstall` | 同左 |
| **删除面板** | `pnpm --filter radar-prism-worker exec wrangler delete` | `docker compose down --volumes` |

卸载 Agent 的脚本会删掉服务、程序、配置（含 Token）、专用账号和组；有东西删不掉时会列出来并以失败退出。删除面板会连同全部数据一起删掉，无法恢复；删之前先卸载各台服务器上的 Agent，因为卸载脚本是从面板下载的。

## 资源占用

以下是实测，测法写在表后。

| 对象 | 内存 | CPU | 硬盘 |
|---|---|---|---|
| Agent | 12.4 MB | 一个核心的 0.07% | 约 7.5 MB 的程序，运行中不写盘 |
| 面板容器，空载 | 17 MB | 接近 0 | 镜像约 100 MB |
| 面板容器，30 台服务器 | 约 68 MB | 一个核心的 1% 以内 | 见下 |
| Caddy 容器，空载 | 14 MB | 接近 0 | 镜像约 25 MB |

- Agent：Debian 12 容器，每 2 秒上报，运行 300 秒。
- 面板：30 个真实 Agent 每 2 秒上报，开着一个仪表盘页面，运行 40 分钟。内存在前 10 分钟从 49 MB 升到 68 MB，之后稳定在 66 到 70 MB。更长时间（几天以上）没有测过。
- 数据库的大小是按一条记录的长度估算的，没有跑满保留期实测：每台服务器存满（分钟数据 3 天、小时数据 400 天）大约 3 到 4 MB。
- Agent 的流量也是估算：每次上报约 430 字节（含加密和 TCP 开销），每 2 秒一次，一个月约 0.6 GB 上行。

## 安全边界

装了 Agent 的服务器多出来的攻击面：

- **不监听端口**，只向外连面板，从外面扫不到它。
- **不接受命令**。连接建立后面板发来任何数据，Agent 就断开；代码里没有执行命令和写文件的功能。
- **面板能告诉 Agent 的只有一个数**：上报间隔。它只在连接建立的那一刻读一次，只认 1 到 60 之间的整数秒；服务器自己设了间隔的，以服务器为准。
- **只连面板这一个地址**，拒绝跳转，所以被攻破的面板不能借 Agent 去访问服务器的内网。
- **以专用账号运行**：没有 shell、没有特权、不能提权、文件系统只读、系统调用受限。旧系统上沙箱较弱，见[文档](docs/agent.md#实测过的系统)。
- **Token 泄露**只能冒充那一台服务器上报假数据，在面板里重置即可。

面板这一侧：

- 密码用 Argon2id 保存，两步验证的密钥和 Telegram 的 Token 加密后保存。
- 登录按来访地址限速，两步验证另有一道全局限速；会话 Cookie 是 `HttpOnly`、`Secure`、`SameSite=Strict` 并绑定主机名。
- 所有修改类请求和 WebSocket 都核对来源站点；页面带内容安全策略，不加载任何外部资源。
- 不登录能读到的只有[公开页面](#公开页面)里管理员勾选的那些数据，默认什么都读不到。

剩下的风险在**安装和更新那一刻**：安装命令以 root 运行，脚本和 Agent 来自你的面板。能控制面板部署的人（Cloudflare 账号，或面板所在服务器的 root）可以在你下次运行安装命令时拿到那台服务器。只拿到面板的登录密码做不到这一点，面板没有修改这些文件的接口。

这个项目没有经过第三方安全审计。

## 常见问题

**初始化口令没记下来。**
Cloudflare：运行 `pnpm cf:deploy --new-setup-key` 换一个。VPS：`docker compose exec panel setup-key` 可以随时再看。初始化完成后口令就作废了，不需要保管。

**服务器装了 Agent，面板上一直离线。**
在那台服务器上看 `systemctl status prism-agent` 和 `journalctl -u prism-agent -n 50`。常见原因：Token 贴错了（在面板里"更换 Token"后重装）；面板地址不是 `https://`；面板域名走 Cloudflare 而且开了会弹验证页的防护（Under Attack 模式、质询规则），Agent 不是浏览器，过不了验证页。

**地区识别错了。**
在服务器页面点"编辑"手选国家。手选之后不会再被自动识别覆盖。

**两步验证器丢了，或者密码忘了。**
验证器丢了，用初始化时给的恢复码代替验证码登录，然后在"设置 → 账号"里重新绑定。密码忘了目前没有找回的办法。

**一个面板能带多少台服务器？**
Cloudflare 免费套餐受每日请求额度限制：每 2 秒上报约 40 台，把间隔调到 5 秒约 100 台，面板里有用量读数和预警。自己的 VPS 没有这个限制，实测过 30 台，更多的没有测过。

**支持 Windows、macOS 或没有 systemd 的系统吗？**
安装脚本只支持 Linux 加 systemd。Agent 本身可以在其他环境[手动运行](docs/agent.md#手动运行)，但那不在测试范围内。

**为什么没有自动更新？**
自动更新意味着面板能让所有服务器执行新程序，面板一旦被攻破，所有服务器跟着沦陷。所以面板只提示有新版本，什么时候更新由你决定。

## 路线图

- 延迟探测和路由追踪（MTR）。Agent 里已有测量连接耗时的代码，图表在这个版本里没有开放。

## 文档

- [部署到 Cloudflare](docs/cloudflare.md)：额度、密钥、Cloudflare Access、取消部署
- [部署到自己的 VPS](docs/self-hosting.md)：Cloudflare 上的三种接法、更新、备份和搬家、自己的反向代理、从源码构建
- [Agent](docs/agent.md)：安装脚本、实测过的系统、安全边界、资源占用、上报间隔
- [漏洞订阅](docs/cve.md)：三个数据源、合并规则、成批折叠、推送、许可、对外连接和额度
- [本机开发](docs/development.md)：目录结构、运行和测试

## 开发

需要 Node 24+、pnpm、Go 1.27+；部分测试需要 Docker。

```sh
pnpm install
pnpm build          # 构建 Agent 和页面
pnpm dev            # 本机启动面板，http://127.0.0.1:8787
pnpm demo           # 另一个终端：填入模拟数据
pnpm test           # 单元测试和端到端测试
```

目录结构、全部测试命令和约定见 [docs/development.md](docs/development.md)。

## 致谢

- [workerd](https://github.com/cloudflare/workerd)：自建版用它运行面板。
- [gopsutil](https://github.com/shirou/gopsutil)、[coder/websocket](https://github.com/coder/websocket)：Agent 的采集和连接。
- [React](https://react.dev)、[Tailwind CSS](https://tailwindcss.com)、[uPlot](https://github.com/leeoniya/uPlot)、[Lucide](https://lucide.dev)、[Pretendard](https://github.com/orioncactus/pretendard)：界面。
- [Natural Earth](https://www.naturalearthdata.com)（经 [world-atlas](https://github.com/topojson/world-atlas)）：地图轮廓。
- [ip-location-db](https://github.com/sapics/ip-location-db)：自建版内置的地址库。
- [Cloudflare Radar](https://radar.cloudflare.com/zero-wire/cves)、[NVD](https://nvd.nist.gov/)、[CISA KEV](https://www.cisa.gov/known-exploited-vulnerabilities-catalog)：漏洞订阅的数据。本产品使用 NVD API，但未获得 NVD 的认可或认证。
- [Caddy](https://caddyserver.com)：自建版的 HTTPS。

## 许可

[MIT](LICENSE)
