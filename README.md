<div align="center">

<img src="web/public/favicon.svg" width="72" height="72" alt="Radar Prism">

# Radar Prism

**自建的服务器监控探针。Agent 只上报数据，不接受任何命令。**

面板可以免费跑在 Cloudflare 上，也可以用 Docker 跑在自己的 VPS 上。

**简体中文** · [English](README.en.md)

[![版本](https://img.shields.io/github/v/tag/Mkdms/radar-prism?label=version&color=3b6cf6)](https://github.com/Mkdms/radar-prism/tags)
[![许可](https://img.shields.io/github/license/Mkdms/radar-prism?color=3b6cf6)](LICENSE)
![Cloudflare Workers](https://img.shields.io/badge/Cloudflare-Workers-f38020?logo=cloudflare&logoColor=white)
![Docker](https://img.shields.io/badge/Docker-amd64%20%7C%20arm64-2496ed?logo=docker&logoColor=white)
![Agent](https://img.shields.io/badge/Agent-Go-00add8?logo=go&logoColor=white)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/overview-dark.png">
  <img src="docs/images/overview-light.png" width="880" alt="概览：在线数量、总带宽和每台服务器的卡片">
</picture>

</div>

## 特性

- **实时**：每台服务器的 CPU、内存、硬盘、网速、负载、进程和连接数，默认每 2 秒更新一次。卡片和表格两种视图，按分类和国家筛选。
- **历史曲线**：实时、1 小时、6 小时、24 小时、7 天、30 天。
- **流量与到期**：每月流量额度、重置日、四种计费方式（双向相加、取较大值、只算下行、只算上行），显示剩余流量和到期日，快到期时变红。
- **告警**：离线、CPU / 内存 / 硬盘持续超阈值、流量快用完、即将到期，通过 Telegram 或 Webhook 通知，恢复时也可以通知。
- **节点地图、大屏和公开状态页**：状态页默认关闭，打开后不用登录即可查看，只显示名称、在线状态和占用。
- **账号安全**：密码加两步验证（TOTP）、恢复码、登录限速、查看和退出其他登录设备、操作日志。
- **Agent 只上报**：不监听端口，不接受命令，没有自动更新；以无特权的专用账号运行在 systemd 沙箱里。详见[安全边界](#安全边界)。
- **四种语言**（中文、English、한국어、日本語），亮色和暗色。
- **两种部署方式**，功能相同：Cloudflare 免费套餐，或者自己的 VPS。

有意不做的：网页终端、远程执行命令、远程文件管理、插件、主题市场。面板没有向服务器下发任何东西的通道。

## 截图

| 亮色 | 暗色 |
|---|---|
| <img src="docs/images/overview-light.png" alt="概览，亮色"> | <img src="docs/images/overview-dark.png" alt="概览，暗色"> |
| <img src="docs/images/server-light.png" alt="服务器详情，亮色"> | <img src="docs/images/server-dark.png" alt="服务器详情，暗色"> |
| <img src="docs/images/nodes-light.png" alt="节点分布，亮色"> | <img src="docs/images/nodes-dark.png" alt="节点分布，暗色"> |
| <img src="docs/images/wall-light.png" alt="大屏，亮色"> | <img src="docs/images/wall-dark.png" alt="大屏，暗色"> |
| <img src="docs/images/login-light.png" alt="登录，亮色"> | <img src="docs/images/login-dark.png" alt="登录，暗色"> |

截图里是演示数据。

## 部署面板

两种方式选一种。都需要一个域名。

| | [方式一：Cloudflare](#方式一cloudflare) | [方式二：自己的 VPS](#方式二自己的-vps) |
|---|---|---|
| 适合 | 不想为面板单独开一台机器 | 不想用 Cloudflare，或者服务器很多 |
| 需要 | Cloudflare 账号，域名的 DNS 托管在 Cloudflare；自己电脑上有 Node、pnpm、Go | 一台装了 Docker 的 Linux 服务器，域名解析到它 |
| 费用 | 免费套餐够用：每 2 秒上报约 40 台，每 5 秒约 100 台 | 只有服务器本身 |
| 服务器的地区 | 按 IP 自动识别，也可以手选 | 添加服务器时手选 |
| 更新 | `pnpm cf:deploy` | `docker compose pull && docker compose up -d` |

### 方式一：Cloudflare

在你自己的电脑上操作，需要 Node 24+、pnpm、Go 1.27+。

1. 取代码，装依赖：

   ```sh
   git clone https://github.com/Mkdms/radar-prism.git
   cd radar-prism
   pnpm install
   ```

2. 打开 `worker/wrangler.jsonc`，把 `prism.example.com` 换成你要用的域名。

3. 登录 Cloudflare（会打开浏览器让你授权）：

   ```sh
   pnpm --filter radar-prism-worker exec wrangler login
   ```

4. 发布：

   ```sh
   pnpm cf:deploy
   ```

   结束时会打印一串**初始化口令**，只显示这一次，先记下来。

5. 打开你的域名，输入初始化口令，设置密码和两步验证。

额度、密钥、Cloudflare Access、取消部署等见 [docs/cloudflare.md](docs/cloudflare.md)。

### 方式二：自己的 VPS

在服务器上操作。先把域名的 A 记录指向这台服务器，放行 80 和 443 端口，装好 Docker（`curl -fsSL https://get.docker.com | sudo sh`）。以下命令用 root 运行。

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

3. 启动。HTTPS 证书会自动申请和续期：

   ```sh
   docker compose up -d
   ```

4. 取**初始化口令**：

   ```sh
   docker compose exec panel setup-key
   ```

5. 打开 `https://你的域名`，输入初始化口令，设置密码和两步验证。

启动的是两个容器：面板本身，和它前面负责 HTTPS 的 Caddy。数据在 Docker 卷里。更新、备份、搬家、换用自己的 Nginx、从源码构建镜像等见 [docs/self-hosting.md](docs/self-hosting.md)。

## 添加服务器

被监控的服务器需要 Linux 和 systemd，amd64 或 arm64。

1. 在面板右上角点**添加服务器**，选地区、填名称。
2. 面板给出一条安装命令和一个 Token。在那台服务器上运行命令：

   ```sh
   curl -fsSL https://你的面板域名/install.sh | sudo sh -s -- https://你的面板域名
   ```

3. 按提示粘贴 Token（输入不回显）。几秒后服务器出现在面板上。

- **更新 Agent**：再运行一次同样的命令。面板会在有新版本时提示，不会自动更新。
- **卸载 Agent**：`curl -fsSL https://你的面板域名/install.sh | sudo sh -s -- uninstall`，删得不留残余。

实测过的系统、手动运行、资源占用、上报间隔等见 [docs/agent.md](docs/agent.md)。

## 安全边界

装了 Agent 的服务器多出来的攻击面：

- **不监听端口**，只向外连面板。
- **不接受命令**。连接建立后面板发来任何数据，Agent 就断开；代码里没有执行命令和写文件的功能。面板能告诉 Agent 的只有一个数：上报间隔（1 到 60 秒），而且服务器可以自己定死。
- **只连面板这一个地址**，拒绝跳转。
- **以专用账号运行**：没有 shell、没有特权、不能提权、文件系统只读、系统调用受限。旧系统上沙箱较弱。
- **Token 泄露**只能冒充那一台服务器上报假数据。

剩下的风险在**安装和更新那一刻**：安装命令以 root 运行，脚本和 Agent 来自你的面板，所以能控制面板部署的人（Cloudflare 账号，或面板所在服务器的 root）可以在你下次运行安装命令时拿到那台服务器。只拿到面板登录密码做不到。

完整的说明和各系统上沙箱的差别见 [docs/agent.md](docs/agent.md#安全边界)。这个项目没有经过第三方安全审计。

## 文档

- [部署到 Cloudflare](docs/cloudflare.md)：额度、密钥、Cloudflare Access、取消部署
- [部署到自己的 VPS](docs/self-hosting.md)：更新、备份和搬家、自己的反向代理、从源码构建
- [Agent](docs/agent.md)：安装脚本、实测过的系统、安全边界、资源占用、上报间隔
- [本机开发](docs/development.md)：目录结构、运行和测试

## 技术栈

Agent 用 Go（gopsutil、coder/websocket）。面板后端是一个 Cloudflare Worker 加一个带 SQLite 的 Durable Object，自建时由 [workerd](https://github.com/cloudflare/workerd) 运行同一份代码。前端是 React、Tailwind CSS 和 uPlot。

## 许可

[MIT](LICENSE)
