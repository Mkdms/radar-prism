# Agent

Agent 是装在每台被监控服务器上的一个小程序（Go 写的，单个文件）。它采集 CPU、内存、Swap、硬盘、网速和流量、负载、进程数、连接数，通过 WebSocket 上报给面板。它只上报，不接受任何命令。

- [一键安装](#一键安装)
- [更新和卸载](#更新和卸载)
- [实测过的系统](#实测过的系统)
- [安全边界](#安全边界)
- [手动运行](#手动运行)
- [占用多少资源](#占用多少资源)
- [上报间隔](#上报间隔)
- [虚拟化类型](#虚拟化类型)
- [延迟探测](#延迟探测这个版本不开放)

## 一键安装

需要 Linux 和 systemd，amd64 或 arm64。

在面板里点"添加服务器"，会给出这条命令和一个 Token：

```sh
curl -fsSL https://你的面板域名/install.sh | sudo sh -s -- https://你的面板域名
```

脚本做四件事：

1. 从面板下载对应 CPU 架构的 Agent，并核对 SHA-256。
2. 创建没有登录权限的系统账号 `prism-agent`。
3. 在终端上询问 Token（输入不回显，不进命令历史），存到 `/etc/radar-prism/token`，只有 root 和该账号可读。
4. 安装并启动 systemd 服务。服务以该账号运行，并关掉了它用不到的系统权限。

脚本自己不会运行下载来的 Agent：Agent 只由 systemd 启动，从不以 root 身份运行。

不想交互输入 Token 时，可以用环境变量 `PRISM_TOKEN` 传入。这样 Token 会留在 shell 历史里，安装期间本机其他用户也能在进程列表里看到它。

校验值和 Agent 来自同一个面板，所以它只能发现下载损坏，防不了面板本身被攻破。只对你信任的面板运行这条命令。

## 更新和卸载

**更新**：再运行一次安装命令。已保存的 Token 和设置会保留。

没有自动更新。自动更新意味着面板能让所有服务器执行新程序，面板一旦被攻破，所有服务器跟着沦陷。面板改为在服务器页面的"Agent"一行提示"可更新到某版本"，点它会给出更新命令，由你决定何时更新。

**卸载**：

```sh
curl -fsSL https://你的面板域名/install.sh | sudo sh -s -- uninstall
```

在面板里删除服务器时，对话框里会给出这条命令。它会停掉并删除服务（包括手工加的覆盖配置和开机启动项）、程序、`/etc/radar-prism`（含 Token）、专用账号和组，并让 systemd 忘掉这个服务。有东西删不掉时它会列出来并以失败退出，不会谎报删干净。唯一留下的是 Agent 以前写进系统日志的内容，它们随日志轮转自然消失。

面板已经不在了，没法下载卸载脚本时，手动删：

```sh
sudo systemctl disable --now prism-agent
sudo rm -rf /etc/systemd/system/prism-agent.service /etc/systemd/system/prism-agent.service.d /usr/local/bin/prism-agent /etc/radar-prism
sudo systemctl daemon-reload
sudo systemctl reset-failed prism-agent 2>/dev/null
sudo userdel prism-agent
```

## 实测过的系统

`pnpm test:systems` 在每个系统上做安装、上报、更新、卸载，核对沙箱是否生效，并在同样的限制下做一次域名解析和连接。

| 系统 | 容器，amd64 | 容器，arm64（模拟运行） | 整机，SELinux 强制模式 |
|---|---|---|---|
| Debian 12 | 通过 | 通过 | 未测 |
| Ubuntu 24.04 | 通过 | 通过 | 未测 |
| Ubuntu 18.04 | 通过 | 未测 | 未测 |
| Rocky Linux 9 | 通过 | 通过 | 通过（内核 5.14） |
| Rocky Linux 8、AlmaLinux 9、AlmaLinux 8、CentOS Stream 9 | 通过 | 未测 | 未测 |
| CentOS 7 | 只测了安装脚本和 Agent 本身 | 未测 | 通过（内核 3.10、systemd 219） |

"容器"里跑的是各系统自己的 systemd，但内核是测试机的，也没有 SELinux。"整机"是该系统的官方云镜像，在 QEMU 里完整启动：自己的内核、自己的 systemd、SELinux 强制模式。

表里的结果是 Agent 0.2.2 时测的。之后的 0.2.3 改了虚拟化识别和上报间隔，没有改安装脚本的沙箱部分，这张表没有重跑。

越旧的系统，沙箱越弱。安装脚本会按 systemd 的版本写服务文件：

- **systemd 239 之前**（Ubuntu 18.04 等）：没有系统调用过滤。这些版本不认识过滤规则里用到的分组，硬写上去服务会启动失败。
- **CentOS 7**（systemd 219）：它的 systemd 编译时没有带 seccomp，所以系统调用过滤和"只允许 IPv4/IPv6 套接字"都不生效；文件系统保护是 `/usr`、`/etc` 只读，而不是整个文件系统只读。专用账号、没有特权、不能提权这几项照常生效。
- **Rocky 8、AlmaLinux 8**（systemd 239）：不认识 `ProtectKernelLogs`、`ProtectClock`、`ProtectHostname`，会忽略这三项。
- **SELinux** 不拦截也不约束 Agent：它以 `unconfined_service_t` 运行，约束它的是上面的 systemd 沙箱。

没测到的：真实的 arm64 硬件、表里"未测"的格子、安装脚本经 https 下载（测试里的面板是 http；Agent 本身经 https 上报是测过的）。

## 安全边界

装了 Agent 的服务器多出来的攻击面：

- **不监听端口**，只向外连面板，从外面扫不到它。
- **不接受命令**。连接建立后，面板发来任何数据，Agent 就断开；代码里没有执行命令、写文件的功能。
- **面板能告诉 Agent 的只有一个数：上报间隔**。它写在面板对连接请求的应答里（一个响应头），Agent 只在连上的那一刻读它，只认 1 到 60 之间的整数秒，别的一律忽略。被攻破的面板借它最多能让服务器每秒上报一次或每分钟上报一次。服务器自己设了 `PRISM_INTERVAL` 的，面板说什么都不算。
- **只连面板这一个地址**。面板回跳转（3xx）会被拒绝，所以被攻破的面板不能借 Agent 去访问服务器的内网地址。
- **以 `prism-agent` 账号运行**：没有 shell 和密码、没有任何特权、不能提权、文件系统只读、只能用 IPv4/IPv6 套接字（不能连 D-Bus 等本机套接字）、系统调用限制在 `@system-service` 范围内。后面几项在旧系统上不全，见上面"越旧的系统，沙箱越弱"。
- **Token 泄露**只能冒充那一台服务器上报假数据，在面板里重置即可。

剩下的风险只有一处：**安装和更新那一刻**。安装命令以 root 运行，脚本和 Agent 都来自你的面板。能替换它们的人可以在你下一次运行安装命令时拿到 root：

- 面板在 Cloudflare 上：拿到 Cloudflare 账号或部署令牌的人，或者控制了构建 Agent 的那台电脑的人。
- 面板在自己的服务器上：拿到那台服务器 root 权限的人，或者能替换你拉取的镜像的人。

只拿到面板的登录密码做不到这一点，面板没有修改这些文件的接口。所以：给 Cloudflare 账号开两步验证，管好面板所在的服务器；更新前想核对的话，先把脚本下载下来看一遍再运行，并把服务器上 `sha256sum /usr/local/bin/prism-agent` 的结果和你自己用 `pnpm build:agent` 构建出的 `web/public/agent/SHA256SUMS` 对一下。

这个项目没有经过第三方的安全审计。

## 手动运行

不用安装脚本，或者系统没有 systemd 时：

```sh
PRISM_SERVER=https://你的面板域名 PRISM_TOKEN=<面板里生成的 Token> ./prism-agent
./prism-agent -print   # 不连面板，只打印将要上报的内容，方便核对
```

程序可以从 `https://你的面板域名/agent/prism-agent-linux-amd64`（或 `-arm64`）下载，校验值在同目录的 `SHA256SUMS`。

- Token 只能通过环境变量 `PRISM_TOKEN` 或 `-token-file` 传入，不能写在命令行参数里。
- 除本机回环地址外，Agent 拒绝通过未加密的 `http://` 发送 Token。
- 面板一旦向 Agent 发送任何数据，Agent 会立即断开连接。

## 占用多少资源

在 Debian 12 容器里实测（默认每 2 秒上报，启动后运行 300 秒，`PRISM_SOAK=300 pnpm test:systems debian12`）：内存 12.4 MB，处理器时间 0.22 秒，相当于一个核心的 0.07%。硬盘上是一个约 7.5 MB 的程序和两个小配置文件，运行中不写硬盘。

流量是估算的，没有在网线上实测：一次上报的内容约 340 字节，加上加密和 TCP 的开销约 430 字节，每 2 秒一次，一个月约 0.6 GB 上行；改成每 5 秒约 0.25 GB。这部分会计入服务器自己的流量额度。

## 上报间隔

Agent 默认每 2 秒上报一次。间隔越长，服务器的流量（和面板在 Cloudflare 上的额度）用得越少，曲线也越粗，离线发现得越晚。范围是 1 秒到 1 分钟，有两个地方可以设：

- **面板里统一设**：设置 → 通知 → "Agent 上报间隔"。保存后几秒内生效，不用登录任何服务器：面板让所有 Agent 重连一次，它们在连上时读到新的间隔。需要 Agent 0.2.3 或更高，更旧的 Agent 不理会这个设置。
- **某台服务器自己设**，优先于面板：

  ```sh
  # 编辑 /etc/radar-prism/agent.env，然后 systemctl restart prism-agent
  PRISM_INTERVAL=5s
  ```

  重新运行安装命令更新 Agent 时，这一行会保留。

## 虚拟化类型

服务器页上的"虚拟化"由 Agent 读取 `/proc` 和 `/sys` 里任何账号都能读的文件判断，不执行任何命令。名称和 `systemd-detect-virt` 的输出一致（面板上显示为 KVM、Hyper-V、VMware、LXC、OpenVZ 等），可以在服务器上运行这条命令对照。有三种情况是它自己的说法：x86 上处理器没有报告虚拟化时显示"物理机"；处理器报告了虚拟化但判断不出是哪一种时显示"虚拟机"；ARM 上没有任何线索时留空。

实际见过真实结果的只有 Docker 容器和 QEMU 虚拟机。Hyper-V、VMware、LXC、OpenVZ 是按它们的已知特征写的，用样本文件测过，没有在真机上验证。

## 延迟探测（这个版本不开放）

Agent 里已经有对指定目标测 TCP 连接耗时的功能，面板也会存下这些数据，但延迟图表在这个版本里不显示，安装脚本也不提示这项设置。它会和路由追踪一起放在后面的版本里。要提前看图表，把 `web/src/lib/features.ts` 里的 `LATENCY` 改成 `true` 重新构建即可。
