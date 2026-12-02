# 本机开发

## 目录

| 目录 | 内容 |
|---|---|
| `agent/` | Go 写的 Agent。采集并通过 WebSocket 上报，只上报，不接收任何命令。`install.sh` 是它的安装脚本 |
| `worker/` | 面板后端：一个 Worker 加一个 Durable Object。登录（密码 + TOTP）、服务器管理、实时转发、历史存储、告警通知、流量周期、公开页面（`public.ts` 决定发给访客什么）、操作日志、备份、漏洞订阅（`cve.ts` 解析和合并，`cve-batch.ts` 成批折叠的规则，`cve-store.ts` 读取和存储） |
| `web/` | 面板前端：React + Tailwind，图表用 uPlot。构建产物由面板当静态文件发出 |
| `selfhost/` | 在自己的服务器上运行面板用的文件：workerd 的配置、容器入口脚本、`compose.yaml` 和 `Caddyfile`、`compose.tunnel.yaml` |
| `scripts/` | 构建和发布脚本、本机演示数据、安装脚本的测试 |
| `release/` | 当前版本的发布签名和发布公钥，见[二次开发](#二次开发)和[签名和发布](#签名和发布) |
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
pnpm check:security  # 依赖的已知漏洞、Agent 的测试和漏洞扫描、安装包的校验值和签名、
                     # 镜像和构建步骤是否都按内容锁定（需要联网和 Go）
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
pnpm test:install    # 在一次性的容器里把安装脚本从头到尾跑一遍：验签、被改过的脚本、换了密钥的脚本、
                     # 更新、降级、卸载、把 0.2.7 装下的 Agent 升上来（需要 Docker）
pnpm test:systems    # 在各个常见 Linux 系统的容器里，用真实的 systemd 安装、更新、卸载一遍。
                     # 首次要下载各系统镜像，很慢；后面可以跟系统名只跑其中几个，如 pnpm test:systems rocky9
pnpm test:systems rocky9-vm centos7-vm
                     # 同样的流程，但跑在完整的虚拟机里：系统自己的内核、SELinux 强制模式。
                     # 只有点名才会跑。首次下载两个官方镜像约 1 GB，存在 Docker 卷 prism-test-vm 里
```

测试用的面板开着的时候，不要改 `worker/src`、`worker/wrangler.jsonc`，也不要跑 `pnpm build`：面板会重载并断开所有连接，表现为不相关的测试失败。

## 二次开发

这个项目可以随便改了自己用。要多知道的只有一件事：签名。

面板发给服务器的安装脚本和 Agent 带签名，服务器验签通过才运行（为什么这样做见[安全边界](security.md)）。官方版本是项目维护者签的。你改过的版本不是官方发布的，由你自己签：你不需要官方的私钥，用你自己的就行。

按你改了什么，分三种情况：

| 你改了什么 | 要做什么 |
|---|---|
| 只在本机开发、调试 | 什么都不用做。`pnpm build` 会自动生成一把只在本机的开发密钥（`dist/dev-signing-key.pem`）来签名 |
| 改了面板（`web/`、`worker/`），没动 `agent/` 和版本号，要部署 | 不用自己签名。Agent 和安装脚本没变，构建出来和官方的逐字节相同，官方的签名仍然对得上 |
| 改了 `agent/`（Agent 或安装脚本）或版本号，要部署 | 生成一把自己的密钥，用它签名，见下面 |

**生成自己的密钥**，只做一次，放在仓库和面板之外：

```sh
pnpm release:key ~/prism-signing-key.pem     # 生成密钥，打印它的公钥
```

**部署到 Cloudflare**，带上密钥：

```sh
PRISM_SIGNING_KEY=~/prism-signing-key.pem pnpm cf:deploy
```

表里第二种情况（没动 `agent/`）不用密钥，但要加 `--untagged`：`pnpm cf:deploy --untagged`。不加它会拒绝，因为你的提交不在官方的发布标签上。

**构建自己的镜像**：密钥不能带进镜像的构建里，所以先在本机签好，把签名提交进你自己的仓库，再构建：

```sh
PRISM_SIGNING_KEY=~/prism-signing-key.pem pnpm release:sign   # 签名写进 release/signatures.json
git commit -am "Sign my build"
docker build -t radar-prism .
```

只是想试一下镜像、不打算长期用：`docker build --build-arg PRISM_RELEASE=0 -t radar-prism .`。它用一把随构建丢弃的密钥签名，所以每次重新构建之后，服务器上的 Agent 都要重新安装。

用了自己的密钥之后：

- 你的面板"添加服务器"给出的命令里是**你的公钥**，服务器信任的也是它。它和官方 README 里公布的那一串不一样，这是对的。
- 以后每次改了 `agent/` 或版本号，都要重新签名：部署到 Cloudflare 时带着 `PRISM_SIGNING_KEY` 就是在签，镜像则重新运行 `pnpm release:sign`。
- 密钥要备份。丢了的话，已经装好的服务器没法再验证你的新版本，只能到每台服务器上用新公钥重新装一遍。
- 从官方版本换到你自己的版本（或者换回去）时，公钥变了，服务器上的 `prism-agent-setup update` 会拒绝更新。到每台服务器上用面板给出的那几行命令重新装一遍，Token 和设置会保留。

## 签名和发布

面板发给服务器的安装脚本和 Agent 带签名，服务器验签后才运行（见 [Agent 文档](agent.md#发布公钥)）。和构建有关的几点：

- `agent/install.sh` 是安装脚本的源文件。`pnpm build:agent` 把版本号和两个 Agent 的 SHA-256 写进去，生成面板实际发出去的 `web/public/agent/install.sh`。所以给这一个文件签名，Agent 也就在签名之内。
- Agent 的构建是可重现的：同一份源码、同一个版本号，在任何机器上构建出的文件逐字节相同。用的 Go 版本由 `agent/go.mod` 固定（不是这个版本时 go 命令会自己去取），其余会影响结果的参数写在 `scripts/agent-build.mjs` 里。
- 发布签名存在 `release/signatures.json` 里，随代码一起提交。在发布标签上构建，产物和签名时的一模一样，构建脚本直接用这份签名，不需要私钥。
- 源码和签名对不上时（开发中的代码），构建脚本改用一把只在本机的开发密钥签名（`dist/dev-signing-key.pem`，自动生成），本机的测试照常进行。带 `PRISM_RELEASE=1` 时不这样做，而是直接失败：`pnpm cf:deploy` 和镜像的构建都带着它，所以发布出去的一定是签过名的版本。

改了代码自己部署时怎么签名，见上面的[二次开发](#二次开发)。下面是官方版本的发布过程。

发布一个版本的顺序：

1. 改 `package.json` 里的版本号。
2. `PRISM_SIGNING_KEY=<密钥文件> pnpm release:sign`：构建 Agent、签名、写入 `release/signatures.json`，并把文档里"从哪个标签构建"改成这个版本。
3. 跑测试，提交，打标签 `v<版本号>`，推送。GitHub 构建镜像时会重新构建 Agent，和签名对不上就失败。
4. 镜像发布后运行 `pnpm release:pin`：把新镜像的 digest 写进 `selfhost/` 下的 compose 文件和引用它的文档，再提交、推送。

第 4 步在最后，是因为镜像的 digest 要等镜像构建出来才知道，没法写进构建它的那次提交里。在这之前，compose 文件指向的还是上一个版本。

另外几处按内容锁定的，升级时手动改：

| 在哪里 | 锁定了什么 |
|---|---|
| `Dockerfile` | 基础镜像（Go、Node、Debian）和 Dockerfile 语法，按 digest |
| `selfhost/compose*.yaml` | Caddy 和 cloudflared，按版本和 digest |
| `.github/workflows/image.yml` | 每个 Action，按提交 |
| `scripts/security-check.mjs` | 漏洞扫描工具 govulncheck 的版本 |

前三处有没有只按标签引用的，`pnpm check:security` 会检查。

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
