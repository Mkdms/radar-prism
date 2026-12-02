# 部署到 Cloudflare

面板整个跑在 Cloudflare 上：一个 Worker、一个 Durable Object（带 SQLite）和静态页面。不需要另外的服务器，免费套餐就够用。

- [需要什么](#需要什么)
- [步骤](#步骤)
- [初始化口令从哪来](#初始化口令从哪来)
- [更新](#更新)
- [额度](#额度)
- [不要让验证页挡住 Agent](#不要让验证页挡住-agent)
- [可选：在登录页前再加一道门](#可选在登录页前再加一道门)
- [取消部署](#取消部署)
- [部署后不要改的东西](#部署后不要改的东西)

## 需要什么

- 一个 Cloudflare 账号，和一个 DNS 托管在 Cloudflare 上的域名。
- 你自己的电脑上：Node 24+、pnpm、Go 1.27+（构建 Agent 用）。Windows、macOS、Linux 都可以。

## 步骤

1. 取代码，装依赖：

   ```sh
   git clone --branch v0.2.8 https://github.com/Mkdms/radar-prism.git
   cd radar-prism
   pnpm install --frozen-lockfile
   ```

   `v0.2.8` 是发布标签：部署的是一个固定的版本，而不是还在变的开发分支。[标签页](https://github.com/Mkdms/radar-prism/tags)能看到有没有更新的。

2. 打开 `worker/wrangler.jsonc`，把 `prism.example.com` 换成你要用的域名（比如 `prism.你的域名.com`，不用事先建 DNS 记录）。

3. 登录 Cloudflare（会打开浏览器让你授权）：

   ```sh
   pnpm --filter radar-prism-worker exec wrangler login
   ```

4. 发布：

   ```sh
   pnpm cf:deploy
   ```

   它依次做构建、安全检查、上传。Go 不在 PATH 上时，前面加 `GO=<go 可执行文件的完整路径>`。结束时会打印一串**初始化口令**，只显示这一次。

   构建时会核对：构建出的 Agent 和安装脚本必须和这个版本的发布签名对得上，对不上就停下，不会上传。在发布标签上构建一定对得上（Agent 的构建是可重现的，用的 Go 版本由构建脚本固定）。改过代码自己部署的，见[二次开发](development.md#二次开发)。

5. 打开你的域名，输入初始化口令，设置密码和两步验证。

6. 给 Cloudflare 账号本身也开两步验证：能改这个 Worker 的人，能看到面板里的全部数据，也能换掉面板的页面。安装脚本和 Agent 带签名，他换不掉，见[安全边界](security.md)。

`pnpm cf:deploy --dry-run` 只演练不上传，`--skip-checks` 跳过安全检查。当前目录不在某个发布标签上时它会拒绝发布；确实要发布一个不是发布版本的提交，加 `--untagged`。

## 初始化口令从哪来

不是向谁领的，是第 4 步自己生成的。面板需要两个密钥，谁部署谁生成，`pnpm cf:deploy` 在第一次发布时替你生成，并随上传一起存进 Cloudflare：

- `SETUP_TOKEN`，就是初始化口令。只在第一次打开面板时用一次，管理员账号建好后就作废。它只在发布结束时显示一次，本机不保存，Cloudflare 也不会再显示。在完成初始化之前，拿到它的人可以抢先建立管理员账号，所以发布后尽快完成第 5 步。没记下来就运行 `pnpm cf:deploy --new-setup-key` 换一个。
- `APP_SECRET`，用来加密保存两步验证密钥和 Telegram 机器人 Token。不需要你记，也不要自己去改：换掉它，已有的管理员就登不进去了。

不想用这条命令的话，手动做是三步：

```sh
cd worker
pnpm exec wrangler secret put SETUP_TOKEN   # 自己定的随机字符，至少 24 位
pnpm exec wrangler secret put APP_SECRET    # 下面这条命令的输出
node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
cd .. && PRISM_RELEASE=1 pnpm build && pnpm check:security && pnpm --filter radar-prism-worker run deploy
```

## 更新

```sh
git fetch --tags
git checkout v<新版本号>
pnpm install --frozen-lockfile
pnpm cf:deploy
```

两个密钥保持不变，面板里的数据不受影响。Agent 有新版本时，面板会在服务器页面提示，到那台服务器上运行 `sudo /usr/local/sbin/prism-agent-setup update`，见 [Agent 文档](agent.md#更新和卸载)。

## 额度

免费套餐不扣费，超出每日额度后面板会报错，到 UTC 0 点（北京时间 8 点）恢复。下面的数字来自 Cloudflare 2026 年 11 月的定价页，以后可能变：

| 项目 | 免费额度（每天） | 面板的用量 |
|---|---|---|
| Durable Object 请求 | 100,000 | 每台服务器约 2,160（每 2 秒上报一次；每 20 次上报算 1 次请求） |
| 运行时长 | 13,000 GB·秒 | 最多 11,059，和服务器数量无关 |
| 数据库写入行数 | 100,000 | 约 3,000 到 4,500，和服务器数量无关 |
| 数据库容量 | 5 GB | 远小于 |

所以瓶颈是第一行：每 2 秒上报时大约 40 台服务器，改成每 5 秒大约 100 台。额度按账号算，账号里其他 Worker 也占同一份。

开启[漏洞订阅](cve.md)后会多用一些：每天约 100 次请求、约一万行数据库写入，以及数据库读取（免费额度每天 500 万行，不开这项功能时面板用得很少）。估算的依据见[那一页的说明](cve.md#对外连接和隐私)。

看 90 天和 1 年的图表也要读数据库：算一次得把这段时间里每小时的记录读一遍（90 天 2160 行，1 年 8760 行）。算好的结果在面板里留 30 分钟和 1 小时，这期间谁再看、多少人看，都不再读。所以即使整天开着 1 年的视图，一天也只读约 21 万行。

面板自己会数这一项：**设置 → 通知**里能看到今天已用多少、按现在的速度一天要用多少，下面就是上报间隔的设置；并在达到设定比例（默认 80%，填 0 关闭）并持续 5 分钟时通过通知渠道预警。这是面板的估算，以 Cloudflare 后台的用量为准。

用的是付费套餐、或者额度变了：在 `wrangler.jsonc` 里加上 `"vars": { "QUOTA_REQUESTS": "250000" }`（换成实际的每日请求数）再发布，或者把预警比例填 0 关掉。

`wrangler.jsonc` 里关掉了"每次调用记一条日志"：每次上报都是一次调用，开着的话几台服务器就会用完每天 20 万条的日志额度。报错和程序自己打印的内容照常记录。

## 不要让验证页挡住 Agent

面板的域名走的是 Cloudflare 的网络，域名上的安全设置对它同样生效。Agent 和安装命令不是浏览器，过不了 Cloudflare 的验证页。对这个域名开"Under Attack 模式"，或者有质询规则、机器人防护拦到 `/agent/*`（Agent 的上报入口、安装脚本和程序文件都在这下面），表现是服务器全部显示离线、安装命令在验签那一步失败。普通的 DDoS 防护不影响。Bot Fight Mode 会不会拦 Agent 没有测过。

## 可选：在登录页前再加一道门

用 Cloudflare Access 挡在面板前面，没通过 Access 验证的人连登录页都打不开。**这一节按 Cloudflare 的文档写成，没有在这个项目上实际配置过。**

在 Zero Trust 后台的 Access 里添加两个"自托管"应用：

| 应用 | 地址 | 策略 |
|---|---|---|
| 面板 | `你的面板域名` | Allow，只包含你自己的邮箱 |
| Agent 和安装脚本 | `你的面板域名/agent/*` | Bypass，Everyone |

第二个应用必须有：服务器上的 Agent 和安装命令没法通过 Access 登录。放行的只有 Agent 的上报入口（它自己校验 Token）、安装脚本和 Agent 程序文件。

如果开了公开页面并放在 `/status`，还要用同样的 Bypass 放行 `/status`、`/status/*`、`/ws/public`、`/api/state`、`/api/public/*`、`/assets/*`、`/theme.js`、`/favicon.svg`。把公开页面设成"作为首页"和用 Access 挡住整个域名是两回事，不要一起用：访客在首页就会被 Access 拦下。

## 取消部署

先在每台服务器上运行卸载命令（它是从面板下载的，面板没了就只能[手动删](agent.md#更新和卸载)），再运行：

```sh
pnpm --filter radar-prism-worker exec wrangler delete
```

这会把 Worker、域名绑定和面板里的全部数据一起删掉，无法恢复。

## 部署后不要改的东西

`worker/wrangler.jsonc` 里的 `name` 决定了 Durable Object 的存储归属。部署后改这个名字，等于换了一个空的面板，原来的账号和历史数据都读不到。
