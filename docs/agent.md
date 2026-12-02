# Agent

Agent 是装在每台被监控服务器上的一个小程序（Go 写的，单个文件）。它采集 CPU、内存、Swap、硬盘、网速和流量、硬盘读写速度和 IOPS、网络收发包量、负载、进程数、连接数，通过 WebSocket 上报给面板。它只上报，不接受任何命令。

- [一键安装](#一键安装)
- [发布公钥](#发布公钥)
- [更新和卸载](#更新和卸载)
- [实测过的系统](#实测过的系统)
- [安全边界](#安全边界)
- [手动运行](#手动运行)
- [占用多少资源](#占用多少资源)
- [硬盘读写和包量](#硬盘读写和包量)
- [上报间隔](#上报间隔)
- [虚拟化类型](#虚拟化类型)
- [延迟探测](#延迟探测这个版本不开放)

## 一键安装

需要 Linux 和 systemd，amd64 或 arm64；还需要 `curl`（或 GNU wget）、`openssl`、`sha256sum`、`base64` 这几个命令。常见发行版正常安装后都有。精简过的系统（比如容器镜像）里可能没有 `openssl`，用 `apt install openssl` 或 `dnf install openssl` 装上。

在面板里点"添加服务器"，会给出安装命令和一个 Token。点命令框右上角的"复制"，粘贴到服务器上运行。命令长这样，面板上分成几行显示，复制出来的是连成一行的同一条命令：

```sh
(cd "$(mktemp -d)" &&
  curl -fsSLO https://你的面板域名/agent/install.sh -O https://你的面板域名/agent/install.sh.sig &&
  echo <发布公钥> | base64 -d > install.key &&
  openssl dgst -sha256 -verify install.key -keyform DER -signature install.sh.sig install.sh &&
  sudo sh install.sh https://你的面板域名 install.key)
```

每一行在做什么：

1. 新建一个只有你能写的临时目录，下面的事都在里面做。
2. 从面板下载安装脚本 `install.sh` 和它的签名 `install.sh.sig`。
3. 把命令里写着的[发布公钥](#发布公钥)存成文件。
4. 用 openssl 验签：这份脚本必须是持有发布私钥的人签过的。验不过就停在这里，什么都不运行。
5. 验过了，才以 root 运行脚本。

外面那对括号让这几行成为一条命令：前一步失败，后面的都不会运行。已经是 root 的话，可以去掉 `sudo`。

安装脚本做的事，没有别的：

1. 用拿到的公钥和签名再核对一次自己。
2. 从面板下载对应 CPU 架构的 Agent，核对 SHA-256。校验值写在安装脚本里，脚本的签名管着它，所以 Agent 也在签名之内。
3. 创建没有登录权限的系统账号 `prism-agent`。
4. 在终端上询问 Token（输入不回显，不进命令历史），存到 `/etc/radar-prism/token`，只有 root 和该账号可读。服务器上已经存有 Token 时也会问一次，直接回车就沿用原来的。
5. 把发布公钥存到 `/etc/radar-prism/release.pub`，把脚本自己存为 `/usr/local/sbin/prism-agent-setup`。以后更新和卸载用的就是它们。
6. 安装并启动 systemd 服务。服务以该账号运行，并关掉了它用不到的系统权限。

脚本自己不会运行下载来的 Agent：Agent 只由 systemd 启动，从不以 root 身份运行。

不想交互输入 Token 时，可以用环境变量传入：把最后一行的 `sudo sh` 改成 `sudo PRISM_TOKEN=<Token> sh`。这样 Token 会留在 shell 历史里，安装期间本机其他用户也能在进程列表里看到它。

## 发布公钥

面板发给服务器的安装脚本和 Agent 都带签名。签名用的私钥**不在面板上**：官方版本的私钥只在项目维护者手里，面板里只有签好的文件。所以控制了面板的人换不掉它们：他没有私钥，签不出服务器认可的签名。

官方版本的发布公钥：

```
MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEOJjODS3Tsi/Vtlocv0T7+/HK9qA63aWt6jZw7MivQyBkbm4fkcormEvbGpH48EMuFOB77JBFEs/ywP7fQxCq/Q==
```

- 面板"添加服务器"给出的命令里带着这把公钥。第一次往一台服务器上装的时候，可以和上面这一行对一下。
- 装好之后，公钥存在服务器的 `/etc/radar-prism/release.pub` 里。以后的更新都拿它验签，面板说公钥是什么不算数。
- 它是一把 ECDSA P-256 公钥，写成 DER 格式的 base64；签名针对的是文件的 SHA-256。选这种是因为各发行版的 openssl 都能验，包括 CentOS 7 的 1.0.2。
- 二次开发时改了 Agent 或安装脚本的，官方的签名对不上，要用你自己的密钥签名，不需要官方的私钥，做法见[二次开发](development.md#二次开发)。那样的面板给出的是你自己的公钥。

## 更新和卸载

**更新**：在被监控的服务器上运行

```sh
sudo /usr/local/sbin/prism-agent-setup update
```

它从面板取来新的安装脚本和签名，用安装时存在服务器上的发布公钥验签，通过了才运行。几种情况：

- 面板上的就是已装的版本：什么都不做，服务不重启。
- 面板给的版本比已装的旧：拒绝，免得被换回有问题的旧版。确实要退回去，加 `--downgrade`。
- 签名验不过：拒绝，服务器上什么都不变。面板确实换了签名密钥的话，按[一键安装](#一键安装)重新装一遍，装之前核对新的公钥。

已保存的 Token 和设置会保留，更新时不会询问任何东西。

0.2.8 之前装的 Agent 没有这个命令，服务器上也没有存公钥。第一次更新时按[一键安装](#一键安装)再装一遍（在面板的服务器页面点"可更新到某版本"，会给出那几行命令）。安装脚本会问一次 Token：直接按回车就是沿用服务器上已有的，不需要去找它（Token 只在添加服务器时显示一次，之后面板里看不到）。Token 和设置都会保留，以后就可以用上面这一条了。

**更换 Token**：在面板的服务器页面换一个新的 Token，然后在那台服务器上运行面板给出的安装命令，出现提示时粘贴新 Token。旧 Token 在面板上换掉的那一刻就失效了，所以换完要接着做这一步。

没有自动更新。自动更新意味着面板能让所有服务器执行新程序。面板改为在服务器页面的"Agent"一行提示"可更新到某版本"，点它会给出更新命令，由你决定何时更新。

**卸载**：

```sh
sudo /usr/local/sbin/prism-agent-setup uninstall
```

卸载不找面板要任何东西，面板不在了也能用。在面板里删除服务器时，对话框里会给出这条命令。它会停掉并删除服务（包括手工加的覆盖配置和开机启动项）、程序、`/etc/radar-prism`（含 Token 和公钥）、这个脚本自己、专用账号和组，并让 systemd 忘掉这个服务。有东西删不掉时它会列出来并以失败退出，不会谎报删干净。唯一留下的是 Agent 以前写进系统日志的内容，它们随日志轮转自然消失。

0.2.8 之前装的 Agent 没有这个命令，手动删：

```sh
sudo systemctl disable --now prism-agent
sudo rm -rf /etc/systemd/system/prism-agent.service /etc/systemd/system/prism-agent.service.d /usr/local/bin/prism-agent /etc/radar-prism
sudo systemctl daemon-reload
sudo systemctl reset-failed prism-agent 2>/dev/null
sudo userdel prism-agent
```

## 实测过的系统

`pnpm test:systems` 在每个系统上用面板给出的命令安装（包括验签），然后上报、更新、卸载，核对沙箱是否生效，并在同样的限制下做一次域名解析和连接。

| 系统 | 容器，amd64 | 容器，arm64（模拟运行） | 整机，SELinux 强制模式 |
|---|---|---|---|
| Debian 12 | 通过 | 通过 | 未测 |
| Ubuntu 24.04 | 通过 | 通过 | 未测 |
| Ubuntu 18.04 | 通过 | 未测 | 未测 |
| Rocky Linux 9 | 通过 | 通过 | 通过（内核 5.14） |
| Rocky Linux 8、AlmaLinux 9、AlmaLinux 8、CentOS Stream 9 | 通过 | 未测 | 未测 |
| CentOS 7 | 只测了安装脚本和 Agent 本身 | 未测 | 通过（内核 3.10、systemd 219） |

"容器"里跑的是各系统自己的 systemd，但内核是测试机的，也没有 SELinux。"整机"是该系统的官方云镜像，在 QEMU 里完整启动：自己的内核、自己的 systemd、SELinux 强制模式。

表里的结果是 0.2.8 重跑的。这一版改了安装方式，所以每个系统都是用面板给出的那几行命令安装的：用系统自己的 openssl 验签（遇到的版本从 CentOS 7 的 1.0.2k 到 3.5），并确认换一把公钥时脚本不会被运行，然后是更新和卸载。Rocky 8、AlmaLinux 8、CentOS 7 最精简的容器镜像里没有 `openssl` 命令，测试时先装上了；两台整机用的是官方云镜像，没有改动，自带 openssl。

0.2.7 装下的 Agent 用新命令升上来的过程另外测过（`pnpm test:install`）：Token 和手工改过的设置都保留，发布公钥和 `prism-agent-setup` 装上，之后可以用一条命令更新和卸载。这一项是在没有真实 systemd 的容器里测的。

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

**安装和更新那一刻**是这一侧唯一以 root 运行东西的时候，所以单独有一道防线：安装脚本和 Agent 必须带发布私钥的签名，服务器先验签，再运行。私钥不在面板上，所以下面这些人都换不掉服务器上要运行的东西，他们能做到的只是让安装和更新失败：

- 面板在 Cloudflare 上：拿到 Cloudflare 账号或部署令牌的人。
- 面板在自己的服务器上：拿到那台服务器 root 权限的人，或者能替换你拉取的镜像的人。

这道防线防不了的：

- **发布私钥本身泄露**。拿到私钥的人签得出服务器认可的安装脚本。官方版本的私钥不放在任何服务器和构建系统上。你自己签名构建的话，私钥放在哪里由你负责。
- **第一次安装的那几行命令，是从一个当时已经被控制的面板上复制的**。那样他可以直接给你另一段命令。所以第一次安装时把命令里的公钥和[发布公钥](#发布公钥)对一下。写进自动化脚本里的安装命令，公钥是固定的，不受面板之后的变化影响。
- 已经在那台服务器上有 root 权限的人。

想自己核对服务器上的 Agent：`sha256sum /usr/local/bin/prism-agent` 的结果，应当等于 `/usr/local/sbin/prism-agent-setup` 开头 `SUM_amd64`（或 `SUM_arm64`）那一行里的值，也等于你自己在同一个版本上用 `pnpm build:agent` 构建出的 `web/public/agent/SHA256SUMS` 里的值：Agent 的构建是可重现的。

这个项目没有经过第三方的安全审计。

## 手动运行

不用安装脚本，或者系统没有 systemd 时：

```sh
PRISM_SERVER=https://你的面板域名 PRISM_TOKEN=<面板里生成的 Token> ./prism-agent
./prism-agent -print   # 不连面板，只打印将要上报的内容，方便核对
```

程序可以从 `https://你的面板域名/agent/prism-agent-linux-amd64`（或 `-arm64`）下载。同目录的 `SHA256SUMS` 是校验值，`SHA256SUMS.sig` 是校验值的签名。三个文件下载到一起后这样核对：

```sh
echo <发布公钥> | base64 -d > release.key
openssl dgst -sha256 -verify release.key -keyform DER -signature SHA256SUMS.sig SHA256SUMS && grep amd64 SHA256SUMS | sha256sum -c -
```

- Token 只能通过环境变量 `PRISM_TOKEN` 或 `-token-file` 传入，不能写在命令行参数里。
- 除本机回环地址外，Agent 拒绝通过未加密的 `http://` 发送 Token。
- 面板一旦向 Agent 发送任何数据，Agent 会立即断开连接。

## 占用多少资源

在 Debian 12 容器里实测（默认每 2 秒上报，启动后运行 300 秒，`PRISM_SOAK=300 pnpm test:systems debian12`）：内存 12.4 MB，处理器时间 0.22 秒，相当于一个核心的 0.07%。硬盘上是一个约 7.5 MB 的程序、一个 16 KB 的安装脚本和三个小文件（设置、Token、发布公钥），运行中不写硬盘。

流量是估算的，没有在网线上实测：一次上报的内容约 370 字节（在 Debian 12 容器里用 `-print` 量到 373 字节），加上加密和 TCP 的开销约 460 字节，每 2 秒一次，一个月约 0.6 GB 上行；改成每 5 秒约 0.25 GB。这部分会计入服务器自己的流量额度。

## 硬盘读写和包量

- **硬盘读写速度和 IOPS** 来自系统自己的计数（Linux 上是 `/proc/diskstats`），只数整块硬盘（`sda`、`vda`、`xvda`、`nvme0n1`、`mmcblk0` 这类）。分区、LVM、软 RAID、加密卷的读写就是它们所在硬盘的读写，再数一遍会重复；loop、内存盘、光驱不算硬盘。
- 读不到任何硬盘计数的机器（多数容器，如 LXC、OpenVZ）不上报这一项，面板上不显示硬盘读写和 IOPS 两张图。
- **包量**是每秒收发的包数，和网速数的是同一批网卡（回环、容器和隧道网卡不计）。
- **带宽和包量是公网和内网的合计，分不开**。很多云主机只有一块网卡，上面是内网地址，公网 IP 不在机器上，公网流量和内网流量都走这块网卡。面板上的带宽和包量是这块网卡的全部流量：对外提供服务的机器上，其中大部分是公网流量。云厂商控制台里分开的"内网带宽""公网带宽"是在他们自己的网络设备上量的，机器里面读不到这样分开的数。要在机器里按内外网拆分，得逐包看对端地址，这需要 root 权限和内核里的过滤规则。Agent 不以 root 运行，这一条不会为任何功能让步，所以没有做。
- 这两项需要 0.2.7 及以后的 Agent。旧 Agent 照常工作，只是没有这三张图；更新方法见[更新和卸载](#更新和卸载)。

## 上报间隔

Agent 默认每 2 秒上报一次。间隔越长，服务器的流量（和面板在 Cloudflare 上的额度）用得越少，曲线也越粗，离线发现得越晚。范围是 1 秒到 1 分钟，有两个地方可以设：

- **面板里统一设**：设置 → 通知 → "Agent 上报间隔"。保存后几秒内生效，不用登录任何服务器：面板让所有 Agent 重连一次，它们在连上时读到新的间隔。需要 Agent 0.2.3 或更高，更旧的 Agent 不理会这个设置。
- **某台服务器自己设**，优先于面板：

  ```sh
  # 编辑 /etc/radar-prism/agent.env，然后 systemctl restart prism-agent
  PRISM_INTERVAL=5s
  ```

  更新 Agent 时，这一行会保留。

## 虚拟化类型

服务器页上的"虚拟化"由 Agent 读取 `/proc` 和 `/sys` 里任何账号都能读的文件判断，不执行任何命令。名称和 `systemd-detect-virt` 的输出一致（面板上显示为 KVM、Hyper-V、VMware、LXC、OpenVZ 等），可以在服务器上运行这条命令对照。有三种情况是它自己的说法：x86 上处理器没有报告虚拟化时显示"物理机"；处理器报告了虚拟化但判断不出是哪一种时显示"虚拟机"；ARM 上没有任何线索时留空。

实际见过真实结果的只有 Docker 容器和 QEMU 虚拟机。Hyper-V、VMware、LXC、OpenVZ 是按它们的已知特征写的，用样本文件测过，没有在真机上验证。

## 延迟探测（这个版本不开放）

Agent 里已经有对指定目标测 TCP 连接耗时的功能，面板也会存下这些数据，但延迟图表在这个版本里不显示，安装脚本也不提示这项设置。它会和路由追踪一起放在后面的版本里。要提前看图表，把 `web/src/lib/features.ts` 里的 `LATENCY` 改成 `true` 重新构建即可。
