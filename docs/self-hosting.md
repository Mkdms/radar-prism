# 部署到自己的 VPS

面板也可以不用 Cloudflare，整个跑在你自己的一台服务器上。用的是同一份面板代码：Cloudflare 把运行 Worker 的程序开源了（[workerd](https://github.com/cloudflare/workerd)），镜像里装的就是它。数据存在服务器本地的 SQLite 文件里。

- [需要什么](#需要什么)
- [步骤](#步骤)
- [两个容器各做什么](#两个容器各做什么)
- [更新](#更新)
- [备份和搬家](#备份和搬家)
- [卸载](#卸载)
- [和 Cloudflare 版的区别](#和-cloudflare-版的区别)
- [用自己的反向代理](#用自己的反向代理)
- [从源码构建镜像](#从源码构建镜像)
- [测过什么，没测过什么](#测过什么没测过什么)

## 需要什么

- 一台 Linux 服务器，amd64 或 arm64。最低配置的 VPS 就够：面板容器空载时实测占用 18 MB 内存（没有测过接入很多台服务器时的占用）。
- 一个域名，A 记录（有 IPv6 的话加 AAAA）指向这台服务器。**必须有域名**：Agent 拒绝通过未加密的连接发送 Token，而证书要靠域名签发。
- 防火墙和云厂商的安全组放行 80 和 443 端口。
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

## 两个容器各做什么

| 容器 | 镜像 | 做什么 |
|---|---|---|
| `panel` | `ghcr.io/mkdms/radar-prism` | 面板本身。以普通账号（uid 10001）运行，只说 HTTP，不对外开放端口 |
| `caddy` | `caddy:2` | 对外的 80 和 443 端口。自动申请和续期证书，压缩，把请求转给面板，并告诉面板访问者的地址 |

数据在两个 Docker 卷里：

- `radar-prism_data`：面板的数据库，和它的两个密钥（`secrets.env`，只有面板账号可读）。**要备份的就是它。**
- `radar-prism_caddy`：证书。丢了会自动重新申请。

卷名的前缀是目录名。目录不叫 `radar-prism` 的话，用 `docker volume ls` 看实际的名字。

面板对外只能连公网地址（发 Telegram 和 Webhook 通知用），连不到服务器自己的内网，所以 Webhook 不能指向 `127.0.0.1` 或内网地址。

## 更新

```sh
cd /opt/radar-prism
docker compose pull
docker compose up -d
```

数据和密钥都在卷里，不受影响。Agent 有新版本时，面板会在服务器页面提示，到那台服务器上再运行一次安装命令即可。

想固定在某个版本，在 `.env` 里加一行，例如 `PRISM_IMAGE=ghcr.io/mkdms/radar-prism:0.2.3`。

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
| 服务器的地区 | 不选的话按 IP 自动识别 | 不识别，添加服务器时自己选国家 |
| 额度 | 受 Cloudflare 每日额度限制，面板里有读数和预警 | 没有这项限制，面板里不显示 |
| 登录限速按什么地址算 | Cloudflare 报告的访问者地址 | Caddy 报告的访问者地址 |

地区的自动识别靠的是 Cloudflare 网络对来源地址的了解，自己的服务器上没有对应的东西，面板也不会把你服务器的 IP 发给第三方去查。

## 用自己的反向代理

已经有 Nginx、Traefik 等在用 80 和 443 端口时，可以不要 Caddy，只跑面板。把 `compose.yaml` 换成：

```yaml
services:
  panel:
    image: ghcr.io/mkdms/radar-prism:latest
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

面板前面再套一层 CDN（包括 Cloudflare 的代理）也能用，但登录限速会按 CDN 节点的地址算，而不是访问者的真实地址。

## 从源码构建镜像

不想用现成的镜像，可以自己构建，大约几分钟。构建比运行吃内存得多，小内存的 VPS 上可能构建不动（下限没有测过），可以在自己的电脑上构建：

```sh
git clone https://github.com/Mkdms/radar-prism.git
cd radar-prism
docker build -t radar-prism .
```

然后在 `/opt/radar-prism/.env` 里加一行 `PRISM_IMAGE=radar-prism`，再 `docker compose up -d`。

镜像里的所有东西都是这一步从源码构建的：Agent（Go）、页面（Vite）、面板代码。workerd 的版本由 `pnpm-lock.yaml` 固定。

## 测过什么，没测过什么

测过（`pnpm test:selfhost` 和 `pnpm test:compose`，后者就是按本页的步骤起一套）：

- 面板的全部端到端检查在 workerd 上跑通，和 Cloudflare 版用的是同一套检查。
- 用本页的 `compose.yaml` 和 `Caddyfile` 启动，经 Caddy 的 HTTPS 完成初始化、登录、添加服务器；真实的 Agent 经 HTTPS 接入并实时上报。
- 重启后数据和密钥都在；按上面的命令备份、删卷、恢复后账号和服务器都在。
- amd64 镜像的完整流程；arm64 镜像在模拟器里能启动并应答。

没测过：

- 向 Let's Encrypt 申请真实证书。测试里 Caddy 用的是它给 `localhost` 自签的证书，其余和真实部署一样。
- 真实的 arm64 服务器。
- 长时间运行（几周以上）的内存和硬盘增长。
- 上面的 Nginx 配置，以及 Caddy 以外的任何反向代理。
