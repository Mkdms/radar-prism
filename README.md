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

## 简介

Radar Prism 用来看自己手上那些服务器的状态：在不在线、CPU 和内存用了多少、流量还剩多少、哪天到期。它由两部分组成：

- **Agent**：装在每台被监控的服务器上的一个小程序，定时把读数上报给面板。
- **面板**：接收上报、保存历史、发告警，并提供网页界面。

设计上有三个取舍：

1. **Agent 只上报。** 它不监听端口，不执行面板发来的任何东西，也不会自己更新。面板被攻破不等于服务器被攻破。因此这里没有网页终端、远程命令和文件管理。
2. **面板不必占一台机器。** 它可以整个跑在 Cloudflare 的免费套餐上；不想用 Cloudflare 时，同一份代码用 Docker 跑在任何一台 VPS 上。
3. **数据只在你自己手里。** 没有第三方统计，页面不加载任何外部资源。面板向外的连接只有两类，都由你决定开不开：你配置的 Telegram 或 Webhook 通知，以及开启[漏洞订阅](docs/cve.md)后对公开数据源的定时读取。

<details>
<summary>工作原理</summary>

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

</details>

## 特性

| | |
|---|---|
| **实时读数** | CPU、内存、Swap、硬盘、网速、硬盘读写和 IOPS、包量、负载、进程数和连接数，默认每 2 秒更新 |
| **历史曲线** | 六张图，从实时到 1 年，每张图给出所看时间段的最高、最低和平均 |
| **流量与到期** | 每月流量额度、重置日、四种计费方式；到期清单，续费后选这次续了多久，到期日顺延 |
| **告警** | 离线、CPU / 内存 / 硬盘持续超阈值、流量快用完、即将到期；经 Telegram 或 Webhook 发出 |
| **漏洞订阅** | 可选。汇集 Cloudflare Radar、NVD、CISA KEV 三个来源的 CVE，已被实际利用的立即推送 |
| **展示** | 卡片和表格两种视图，可以拖动排序；节点地图；适合投屏的大屏 |
| **公开页面** | 可选。不登录就能看的只读页面，公开哪些数据由管理员逐项勾选 |
| **账号安全** | 密码加两步验证、恢复码、登录限速、登录设备管理、操作日志 |
| **备份** | 导出和恢复服务器列表与设置；自建版可以整卷备份和搬迁 |
| **界面** | 中文、English、한국어、日本語；亮色和暗色 |

有意不做的：网页终端、远程执行命令、远程文件管理、插件、主题市场、Agent 自动更新。

<details>
<summary>截图</summary>

| 亮色 | 暗色 |
|---|---|
| <img src="docs/images/overview-light.png" alt="概览，亮色"> | <img src="docs/images/overview-dark.png" alt="概览，暗色"> |
| <img src="docs/images/server-light.png" alt="服务器详情，亮色"> | <img src="docs/images/server-dark.png" alt="服务器详情，暗色"> |
| <img src="docs/images/nodes-light.png" alt="节点分布，亮色"> | <img src="docs/images/nodes-dark.png" alt="节点分布，暗色"> |
| <img src="docs/images/cves-light.png" alt="漏洞，亮色"> | <img src="docs/images/cves-dark.png" alt="漏洞，暗色"> |
| <img src="docs/images/wall-light.png" alt="大屏，亮色"> | <img src="docs/images/wall-dark.png" alt="大屏，暗色"> |
| <img src="docs/images/login-light.png" alt="登录，亮色"> | <img src="docs/images/login-dark.png" alt="登录，暗色"> |

截图里是演示数据。

</details>

## 部署面板

四种方式功能相同，按你的情况选一种，点"看步骤"照着做。每种都需要一个域名。被监控的服务器只装 Agent，不需要开任何端口。

| 你的情况 | 用哪种 | 面板服务器要开的端口 | |
|---|---|---|---|
| 不想为面板单独维护一台机器 | 放在 Cloudflare 上，免费套餐够用 | 没有面板服务器 | [看步骤](docs/cloudflare.md#步骤) |
| 有一台 VPS，80 和 443 端口能用 | VPS 加 Caddy | 80、443 | [看步骤](docs/self-hosting.md#步骤) |
| 有一台 VPS，不想开端口或不想暴露它的 IP；域名的 DNS 在 Cloudflare | VPS 加 Cloudflare Tunnel | 不用开 | [看步骤](docs/self-hosting.md#用-cloudflare-tunnel) |
| 有一台 VPS，80 和 443 用不了（当地有备案之类的要求，或已被占用） | VPS 换一个端口，自带证书 | 自选，如 8443 | [看步骤](docs/self-hosting.md#换一个端口自带证书) |
| VPS 上已有 Nginx、Traefik 等占着 80 和 443 | 只跑面板，接到现有的反向代理 | 沿用现有的 | [看步骤](docs/self-hosting.md#用自己的反向代理) |

放在 Cloudflare 上受每日免费额度限制：每 2 秒上报约 40 台，每 5 秒约 100 台。放在自己的 VPS 上没有这个限制，1 核、512 MB 内存就够。

最常见的一种是 VPS 加 Caddy。域名解析到服务器、放行 80 和 443 后，在服务器上用 root 运行（把 `prism.example.com` 换成你的域名）：

```sh
mkdir -p /opt/radar-prism && cd /opt/radar-prism
curl -fsSLO https://raw.githubusercontent.com/Mkdms/radar-prism/main/selfhost/compose.yaml
curl -fsSLO https://raw.githubusercontent.com/Mkdms/radar-prism/main/selfhost/Caddyfile
echo "PRISM_DOMAIN=prism.example.com" > .env
docker compose up -d
docker compose exec panel setup-key
```

最后一条命令打印**初始化口令**。打开 `https://你的域名`，输入口令，设置密码和两步验证。compose 文件里的镜像写的是版本号加 digest，运行的东西不会自己变，更新方法见[日常维护](#日常维护)。

## 添加服务器

被监控的服务器需要 Linux 和 systemd，amd64 或 arm64，以及 `curl` 和 `openssl` 两个命令（常见系统都自带）。

1. 在面板右上角点**添加服务器**，填名称。地区和分类可以不填，流量额度和到期日也可以以后再补。
2. 面板给出安装命令和一个 Token。点命令框右上角的"复制"，粘贴到那台服务器上运行。命令长这样（复制出来的是连成一行的同一条命令）：

   ```sh
   (cd "$(mktemp -d)" &&
     curl -fsSLO https://你的面板域名/agent/install.sh -O https://你的面板域名/agent/install.sh.sig &&
     echo <发布公钥> | base64 -d > install.key &&
     openssl dgst -sha256 -verify install.key -keyform DER -signature install.sh.sig install.sh &&
     sudo sh install.sh https://你的面板域名 install.key)
   ```

3. 按提示粘贴 Token（输入不回显，不进命令历史）。几秒后服务器出现在面板上。

这条命令先下载安装脚本和它的签名，用命令里的**发布公钥**验签，通过了才以 root 运行。签名用的私钥不在面板上，所以面板即使被人控制，也换不掉安装脚本和 Agent。官方版本的发布公钥是下面这一行，面板给出的命令里应当是同一串（改了代码自己部署的面板用的是自己的密钥，见[二次开发](docs/development.md#二次开发)）：

```
MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEOJjODS3Tsi/Vtlocv0T7+/HK9qA63aWt6jZw7MivQyBkbm4fkcormEvbGpH48EMuFOB77JBFEs/ywP7fQxCq/Q==
```

安装脚本做的事：核对 Agent 的 SHA-256（写在脚本里，受签名保护）；创建没有登录权限的专用账号；把 Token 存成只有 root 和该账号可读的文件；安装并启动 systemd 服务。Agent 从不以 root 身份运行。

实测过的系统：Debian 12、Ubuntu 18.04 和 24.04、Rocky Linux 8 和 9、AlmaLinux 8 和 9、CentOS Stream 9、CentOS 7。各系统上沙箱的差别、手动运行、上报间隔等见 [docs/agent.md](docs/agent.md)。

## 日常维护

每条命令在哪里运行，写在命令前面。

| | 面板在 Cloudflare 上 | 面板在自己的 VPS 上 |
|---|---|---|
| **更新面板** | 在你自己的电脑上，进入部署时克隆的 `radar-prism` 目录，运行 `git fetch --tags && git checkout v<新版本号> && pnpm install --frozen-lockfile && pnpm cf:deploy` | 在面板服务器上，进入 `/opt/radar-prism` 目录，重新下载部署时用的那个 compose 文件，再运行 `docker compose up -d`。见[更新](docs/self-hosting.md#更新) |
| **更新 Agent** | 在被监控的那台服务器上，运行 `sudo /usr/local/sbin/prism-agent-setup update`。面板会在有新版本时提示，不会自动更新。0.2.8 之前装的 Agent，第一次更新用面板给出的安装命令，出现 Token 提示时直接按回车，Token 和设置会保留 | 同左 |
| **备份** | 在面板里：设置 → 备份，导出服务器列表和设置（不含账号和历史曲线） | 同左；或者打包整个数据卷，连账号和历史一起，见[备份和搬家](docs/self-hosting.md#备份和搬家) |
| **卸载 Agent** | 在被监控的那台服务器上，运行 `sudo /usr/local/sbin/prism-agent-setup uninstall`。不需要面板还在 | 同左 |
| **删除面板** | 在你自己的电脑上，`radar-prism` 目录里，运行 `pnpm --filter radar-prism-worker exec wrangler delete` | 在面板服务器上，`/opt/radar-prism` 目录里，运行 `docker compose down --volumes` |

删除面板会连同全部数据一起删掉，无法恢复。各台服务器上的 Agent 不会跟着消失，要到每台服务器上卸载。

## 安全

- **Agent**：不监听端口，不接受命令，不以 root 运行，不自动更新。面板被攻破不等于服务器被攻破。
- **面板**：密码用 Argon2id 保存，登录要两步验证并且限速，修改类请求核对来源站点，页面不加载任何外部资源。不登录默认什么都读不到。
- **安装和更新**：安装脚本和 Agent 由一把不在面板上的发布私钥签名，服务器在以 root 运行它们之前先验签。更新和卸载是服务器上的本机命令。面板被人控制，也换不掉服务器上要运行的东西。
- **镜像和构建**：compose 文件里的镜像按 digest（内容的指纹）锁定，不用会变的 `latest`；构建镜像用的基础镜像和 GitHub 上的构建步骤同样按内容锁定。
- 这个项目没有经过第三方安全审计。

每一条的细节见[安全边界](docs/security.md)。

## 文档

- [部署到 Cloudflare](docs/cloudflare.md)：步骤、额度、密钥、Cloudflare Access、取消部署
- [部署到自己的 VPS](docs/self-hosting.md)：Caddy、Cloudflare Tunnel、换端口、自己的反向代理、更新、备份和搬家
- [Agent](docs/agent.md)：安装脚本、实测过的系统、硬盘读写和包量、上报间隔
- [公开页面](docs/public-page.md)：放在哪里、每个勾选项公开什么、什么永远不公开
- [漏洞订阅](docs/cve.md)：三个数据源、合并和折叠、推送、许可
- [安全边界](docs/security.md)：Agent 和面板各自的边界，剩下的风险
- [常见问题](docs/faq.md)：排错、资源占用、服务器的地区怎么确定
- [本机开发](docs/development.md)：目录结构、运行和测试、二次开发时怎么签名

## 路线图

- 延迟探测和路由追踪（MTR）。Agent 里已有测量连接耗时的代码，图表在这个版本里没有开放。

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
