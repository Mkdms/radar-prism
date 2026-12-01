# 本机开发

## 目录

| 目录 | 内容 |
|---|---|
| `agent/` | Go 写的 Agent。采集并通过 WebSocket 上报，只上报，不接收任何命令 |
| `worker/` | 面板后端：一个 Worker 加一个 Durable Object。登录（密码 + TOTP）、服务器管理、实时转发、历史存储、告警通知、流量周期、公开页面（`public.ts` 决定发给访客什么）、操作日志、备份、漏洞订阅（`cve.ts` 解析和合并，`cve-batch.ts` 成批折叠的规则，`cve-store.ts` 读取和存储） |
| `web/` | 面板前端：React + Tailwind，图表用 uPlot。构建产物由面板当静态文件发出 |
| `selfhost/` | 在自己的服务器上运行面板用的文件：workerd 的配置、容器入口脚本、`compose.yaml` 和 `Caddyfile`、`compose.tunnel.yaml` |
| `scripts/` | 构建和发布脚本、本机演示数据、安装脚本的测试 |
| `docs/` | 文档和截图 |

## 准备

需要 Node 24+、pnpm、Go 1.27+。跑安装测试和自建版测试还需要 Docker。

```sh
pnpm install
pnpm build           # 构建 Agent 和页面。Go 不在 PATH 上时：GO=<go 可执行文件的完整路径> pnpm build
```

`worker/.dev.vars` 存放本机用的两个密钥（不进版本库）：

```
SETUP_TOKEN=<随机字符串，至少 24 位；首次初始化时用一次>
APP_SECRET=<32 个随机字节的 base64；用来加密存储 TOTP 种子>
```

生成方式：

```sh
node -e "const c=require('crypto');console.log('SETUP_TOKEN='+c.randomBytes(32).toString('base64url')+'\nAPP_SECRET='+c.randomBytes(32).toString('base64'))"
```

## 运行

```sh
pnpm dev             # 构建页面并在本机启动面板，地址 http://127.0.0.1:8787
pnpm dev:web         # 另开一个终端：Vite 带热更新，接口请求转给 8787 端口的面板
```

用模拟数据看界面：

```sh
pnpm dev             # 终端一
pnpm demo            # 终端二：自动初始化面板，并让 6 台模拟服务器持续上报
pnpm demo code       # 打印演示账号的密码和当前验证码，用来登录
```

`node scripts/preview.mjs` 起一个用完即弃的面板：自带账号、三台服务器和两个本机 Agent，打印出登录用的 Cookie。

## 测试

```sh
pnpm check           # 类型检查
pnpm test            # 构建页面，然后跑单元测试和端到端测试（本机启动面板，接入真实 Agent）
pnpm check:security  # 依赖的已知漏洞、Agent 的测试和漏洞扫描、安装包校验值（需要联网和 Go）
```

自建版：

```sh
pnpm build && pnpm build:selfhost   # 生成 dist/selfhost/，workerd 直接运行的那一套
pnpm test:selfhost   # 同一套端到端测试，对着 workerd 跑
pnpm test:compose    # 构建镜像，用 selfhost/ 里的 compose.yaml 和 Caddyfile 起一套，
                     # 经 HTTPS 走完初始化、登录、Agent 接入、重启、备份恢复（需要 Docker）
pnpm test:port       # 同样的检查，用 compose.port.yaml 和 Caddyfile.port：换一个端口，证书由外面提供
pnpm test:tunnel     # 用 compose.tunnel.yaml 起一套，经 Cloudflare 的临时隧道走一遍（需要 Docker 和外网）。
                     # 测试期间有一个全新的空面板可以从公网访问，地址是随机的，测完即撤
```

安装脚本：

```sh
pnpm test:install    # 在一次性的容器里把安装脚本从头到尾跑一遍（需要 Docker）
pnpm test:systems    # 在各个常见 Linux 系统的容器里，用真实的 systemd 安装、更新、卸载一遍。
                     # 首次要下载各系统镜像，很慢；后面可以跟系统名只跑其中几个，如 pnpm test:systems rocky9
pnpm test:systems rocky9-vm centos7-vm
                     # 同样的流程，但跑在完整的虚拟机里：系统自己的内核、SELinux 强制模式。
                     # 只有点名才会跑。首次下载两个官方镜像约 1 GB，存在 Docker 卷 prism-test-vm 里
```

测试用的面板开着的时候，不要改 `worker/src`、`worker/wrangler.jsonc`，也不要跑 `pnpm build`：面板会重载并断开所有连接，表现为不相关的测试失败。

## 生成的数据

下面几个文件是脚本生成后提交进仓库的，不要手改：

| 文件 | 由谁生成 | 来源 |
|---|---|---|
| `worker/src/region-names.ts` | `node scripts/gen-regions.mjs` | Node 自带的 CLDR：各国在四种语言里的名称 |
| `worker/src/country-points.ts` | `node scripts/gen-country-points.mjs` | 每个国家在地图上的代表位置：面板自己列出的国家用 `web/src/lib/place-data.ts` 里的点，其余取该国最大一块陆地的中心（Natural Earth） |
| `web/src/lib/land.ts` | `node scripts/gen-land.mjs` | 点阵地图的陆地轮廓（Natural Earth） |

自建版内置的地址库不提交进仓库，`pnpm build:selfhost` 每次从开发依赖 `@ip-location-db/geo-whois-asn-country` 打包成 `dist/selfhost/geo.bin`。它的版本由 `pnpm-lock.yaml` 固定；要更新数据，升级这个依赖再重新构建镜像。打包格式和查询代码在 `worker/src/geoip.ts`。

## 约定

- 界面有中、英、韩、日四种语言，新增文案要在 `web/src/lib/i18n.ts` 的四个字典里都加。
- 红色只用于告警。
- Agent 不接受面板的任何指令。唯一的例外是连接时读取的上报间隔，见 [Agent 的安全边界](agent.md#安全边界)。
- 不做的功能：网页终端、远程执行命令、远程文件管理、插件、主题市场、Agent 自动更新。
