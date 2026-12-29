# 部署与运行

管理服务、媒体串流和网络中继是三个独立部分。这里的 Compose 部署管理服务及其 HTTPS 入口；Windows 控制端由 Open Remote 随包提供 Moonlight，主机端仍使用已有 Apollo/Sunshine。默认复用现有 EasyTier/Tailscale，不改变本机组网、DNS、Apollo 或虚拟显示驱动。

本部署范围为单租户或受信任的小规模设备。应用内分享授权不能代替媒体引擎配对和网络 ACL；撤销账户分享后，如需彻底撤销上游访问，仍应在 Apollo/Sunshine 取消配对并限制网络访问。

## 开发机启动管理服务

需要 Node.js 24.14.1 和仓库锁定的 npm 依赖。SQLite 使用 Node 内置 `node:sqlite`，无需另外安装数据库服务器。以下是用户主动执行的命令，不是自动配置步骤。

在仓库根目录的 PowerShell 中：

```powershell
npm ci
New-Item -ItemType Directory -Force local | Out-Null
$env:HOST = '127.0.0.1'
$env:PORT = '8787'
$env:DATABASE_PATH = Join-Path $PWD 'local/open-remote.sqlite'
$env:REGISTRATION_CODE = '<替换为仅自己知道的随机注册码>'
npm run server
```

然后检查 `http://127.0.0.1:8787/health`。未设置 `TRUST_PROXY` 时，直连开发默认不信任代理头（`false`）；开发环境应保持该变量未设置。本机开发可用 loopback HTTP；另一台电脑连接管理服务应使用下面的 HTTPS 部署。注册码是服务端的账户注册门槛，不是账户密码，也不是 EasyTier 网络密钥。

## 生产管理服务与 TLS

准备一台受自己管理、两端可以访问的 Linux 服务器，安装 Docker Engine 和 Docker Compose。域名 A 记录指向该服务器，云防火墙及宿主防火墙仅开放这里需要的 TCP 80/443。没有可用 IPv6 时不要留下指向错误主机的 AAAA 记录。

1. 复制 `deploy/.env.example` 为 `deploy/.env`，设置自己的 `DOMAIN` 与随机 `REGISTRATION_CODE`。域名只填主机名，不含协议和路径。可用 `openssl rand -hex 32` 生成一个注册码；不要将实际值放入截图、工单或仓库。
2. 在仓库根目录检查配置：

   ```bash
   docker compose --env-file deploy/.env -f deploy/compose.yaml config --quiet
   ```

   `${VAR:?message}` 会拒绝空注册码或空域名。`config --quiet` 不会创建服务，也不会把展开的秘密打印出来。
3. 确认 DNS、端口与注册策略后，由部署者明确启动：

   ```bash
   docker compose --env-file deploy/.env -f deploy/compose.yaml up -d --build
   docker compose --env-file deploy/.env -f deploy/compose.yaml ps
   curl --fail https://你的域名/health
   ```

Caddy 自动申请并续期域名证书，证书与配置分别放在 `caddy-data`、`caddy-config` 卷。Caddy 和管理服务使用专用 `backend` bridge 网络 `172.30.69.0/24`，静态地址分别为 `172.30.69.2` 与 `172.30.69.3`；该 bridge 保留 Caddy 申请和续期证书所需的外网出口。服务端仅信任 `TRUST_PROXY=172.30.69.2` 这一 Caddy 来源的代理头，以区分客户端限流。管理服务仅在容器网络开放 8787，宿主机没有映射该端口；不要另加公网 8787、扩大可信代理范围或直接暴露数据库。

部署前检查 `172.30.69.0/24` 是否与宿主、VPN、局域网或其他 Docker 网络冲突；发生冲突时，必须同时修改 Compose 的 `networks.backend.ipam` 子网、Caddy 与服务端的两个静态 `ipv4_address`，以及服务端 `TRUST_PROXY`，使其仍精确等于新的 Caddy 地址。不要只改其中一项，也不要给其他容器复用 Caddy 地址。

Dockerfile 从仓库根构建上下文执行 `npm ci --ignore-scripts`、`npm run build:server` 和生产依赖裁剪，运行 `apps/server/dist/main.js`。Electron 仅属于桌面构建，服务镜像不下载 Electron 二进制；运行阶段使用非 root 用户，数据库写入 `server-data` 卷的 `/data/open-remote.sqlite`。若改用宿主目录绑定挂载，需事先让容器 UID/GID 1000 能写入该目录。

公开账户服务前应验证注册频率限制、凭据撤销、数据库权限和备份恢复。非空注册码校验只拒绝空值，不能判断用户填入的值是否足够随机。源码、镜像版本或数据库结构升级前先备份；不要直接用浮动 `latest` 替换已固定版本。

## 可选：自有 EasyTier 私有转发节点

单文件传输另提供独立的 [croc 私有 IPv4 relay 部署](file-transfer.md)。它使用 `compose.files.yaml`、TCP 9009/9010 和独立密码；不修改 EasyTier/Tailscale。仅部署管理服务时文件能力默认关闭。

家庭两端不需要公网 IPv4/IPv6，但中继服务器必须有两端可达的公网入口。先用现有网络验证直连；不能稳定直连时，再选择公网转发节点并测量主机到服务器、服务器到客户端两段线路。

`compose.relay.yaml` 是显式附加文件，服务还有 `relay` profile。中继节点只使用 `EASYTIER_NETWORK_NAME` 和 `EASYTIER_NETWORK_SECRET`。管理服务的自有网络加入材料使用独立的 `OPEN_REMOTE_NETWORK_NAME`、`OPEN_REMOTE_NETWORK_SECRET` 和 `OPEN_REMOTE_NETWORK_BOOTSTRAP_PEERS`；peer 用逗号分隔，最多两个可由客户端访问的 TCP/UDP URI，例如 `tcp://<中继公网主机名>:11010`。若同时运行 relay，加入材料的 name/secret 必须与 relay 相同：

旧版 `EASYTIER_NETWORK_NAME` / `EASYTIER_NETWORK_SECRET` 只用于 relay；升级后无需把它们复制给管理服务，relay-only 配置不会再导致管理服务启动失败。仅部署管理服务时三项 `OPEN_REMOTE_NETWORK_*` 应留空；启用自有网络加入时应完整填写后再更新服务。更新 Compose 文件本身不会更改已经运行的 relay；重建 relay 会应用本文件中的 `--secure-mode`，应先确认客户端兼容性并安排维护窗口。

```bash
docker compose --env-file deploy/.env -f deploy/compose.yaml -f deploy/compose.relay.yaml --profile relay config --quiet
# 下行命令仅在部署者明确决定启用中继时执行。
docker compose --env-file deploy/.env -f deploy/compose.yaml -f deploy/compose.relay.yaml --profile relay up -d --build
```

仅该 profile 需要额外开放 TCP/UDP 11010。镜像固定为 `easytier/easytier:v2.6.4`；只启用这两个监听，不开放 WebSocket、WireGuard 或本地 RPC 端口。RPC 绑定容器内 `127.0.0.1:15888`，没有宿主映射。

此节点使用 `--no-tun`，只提供 EasyTier 通道/转发，不创建宿主虚拟网卡，不配置宿主子网路由，因此未给予 `privileged`、`NET_ADMIN`、`NET_RAW` 或 `/dev/net/tun`。依据是上游的无 TUN 模式和公网节点支持；这与创建虚拟 IP 网卡的普通 EasyTier 容器不同，后者的官方示例使用 TUN、`NET_ADMIN`/`NET_RAW`，并常用 host 网络。本仓库没有把普通节点的额外权限加给中继。

`--private-mode true` 以共享网络密钥作为接入边界；固定上游也允许网络名不同但密钥相同的节点进入，并可能接受已建立信任的 foreign credential。当前 Compose 只配置一个静态 relay 身份，不设置该信任引导流程，因此每个会话使用互不相同的随机密钥时不能接入这个 relay。它是一个**单一信任圈的私有中继**，不能把所有互不信任用户放在同一密钥下，再宣称已经实现网络租户隔离。若以后使用不同随机会话身份，须另行验证 `private-mode=false` 等方案，并限制 relay 入口在受信任设备范围内；默认网络名白名单不是账户认证。公网节点会消耗上下行带宽和流量，不能用公共免费节点长期承载产品媒体。

两端仅在用户主动选择建立新网络时，用相同网络名/密钥连接 `tcp://中继公网域名:11010` 或 `udp://中继公网域名:11010`。已有 EasyTier 服务应由用户通过它自己的管理方式调整，不要直接再运行一份占用相同 RPC/TUN 的实例。连接后检查 `easytier-cli --output json peer`、`route`，再将对端的 EasyTier 虚拟 IP 填入 Open Remote。不能把“已连接公网节点”当成“对端媒体已直连”。

## 应用自有网络的试验入口

新增 owned 加入/退出路径仍是开发测试功能，原生与双节点结果以[验证记录](validation.md)为准。默认和旧配置均使用现有网络；正在通过 Apollo＋Moonlight＋EasyTier 连接的个人电脑继续使用 external，不在当前连接期间安装或试运行新的网络实例。

隔离验收时，管理服务完整设置三项 `OPEN_REMOTE_NETWORK_*` 后才提供加入材料；relay-only 的旧变量不会启用该入口。网络名为 1–64 位 ASCII 字母、数字、下划线或连字符，禁止 `default`；secret 使用 32 个随机字节的规范无填充 base64url（43 字符），可用 `openssl rand -base64 32 | tr '+/' '-_' | tr -d '=\n'` 生成并妥善保管。peer 最多两个，以逗号分隔，只允许带显式端口的 `tcp://host:port` 或 `udp://host:port`，不带 userinfo、路径、查询或片段。共享密钥意味着同一信任圈的网络访问能力，分享撤销不会驱逐已持钥成员。

隔离 Windows 使用同一次受控构建的独立机器级 setup 安装固定载荷后，在桌面保存“由本应用加入专用网络”，登录并主动点击加入。初始 waiting 不登记占位地址；helper 观察到真实 IPv4 后自动登记，地址显示只读。已有 external 设备改成 owned 前须先主动移除本机再重新登记，该操作会使旧共享与批准失效。按退出、注销或退出程序都会先清除本地地址和本程序媒体，再请求本轮 Job 清理；服务离线发布无法送达时由 45 秒心跳租约兜底。

网络 setup 的新产出入口是 `Network core` workflow 的 `open-remote-network-windows-x64` 开发 artifact，保留七天。它只在当轮全部 native smoke 和清理通过、暂存目录与此前固定的 manifest 摘要再次一致后上传。目录含 `network-setup.exe`、嵌入载荷的公开许可/来源/补丁/清单和 `NETWORK_ARTIFACT.json`，没有私有组网材料。后者记录实际 checkout（PR 运行可能是合并提交）、repository、run/attempt 和逐文件摘要；获取时须核对该 workflow 的准确来源与成功状态，不能只相信可替换 JSON。当前尚未取得新流程的成功 hosted 产物，也没有桌面自动下载/安装入口。setup 未签名，只支持首次 install 与精确 uninstall，不提供接管已有目录或升级/回滚产品版本的承诺；在新一次性 Windows 验收完成前，不要用于正在串流的电脑。

出现“清理未确认”时本次应用运行拒绝再次加入；不能把重新打开软件视为已经证明资源消失。即使不改原有配置，新实例也可能争用带宽、端口或网段，须先在可销毁的 Windows 系统中验证候选子网冲突拒绝与清理。两节点、真实 UAC 和媒体验收条件见[验收前置条件](superpowers/plans/2026-12-08-owned-network-acceptance-prerequisites.md)。

## 可选：独立 Headscale 控制面

`deploy/compose.headscale.yaml` 和 `deploy/headscale/config.yaml` 固定适配 Headscale 0.29.8，与默认服务分别启动。它是控制面候选，不会自动迁移现有 Tailscale 登录，也不会提高现有线路带宽。

1. 为 `HEADSCALE_DOMAIN` 准备匹配的有效 TLS 证书，保存为 `deploy/headscale/tls/fullchain.pem` 和 `privkey.pem`。私钥不提交仓库，文件权限必须允许容器读取但限制其他用户。该候选使用 Headscale 直接 TLS、TCP 8443；不复用主服务 Caddy，也不自动申请证书。
2. 在 `.env` 设置域名，云与主机防火墙额外允许 TCP 8443。配置中的 `.invalid` 域名会被必填 `HEADSCALE_SERVER_URL` 环境变量覆盖。DNS override 与 MagicDNS 均关闭，以减少初次接入的 DNS 改动。
3. 先做纯 Compose 校验：

   ```bash
   docker compose --env-file deploy/.env -f deploy/compose.headscale.yaml --profile headscale config --quiet
   ```

4. 部署者明确决定试用并准备好证书后，先运行短生命周期的上游配置检查，再启动：

   ```bash
   docker compose --env-file deploy/.env -f deploy/compose.headscale.yaml --profile headscale run --rm --no-deps headscale configtest
   docker compose --env-file deploy/.env -f deploy/compose.headscale.yaml --profile headscale up -d
   docker compose --env-file deploy/.env -f deploy/compose.headscale.yaml --profile headscale exec headscale headscale users create remote
   docker compose --env-file deploy/.env -f deploy/compose.headscale.yaml --profile headscale exec headscale headscale users list
   docker compose --env-file deploy/.env -f deploy/compose.headscale.yaml --profile headscale exec headscale headscale preauthkeys create --user <数字USER_ID>
   ```

预授权密钥默认有效一小时、仅用一次，当前 `--user` 参数是数字 ID。新的测试客户端由用户主动执行：

```powershell
tailscale up --login-server https://你的Headscale域名:8443 --authkey <一次性密钥>
```

**不要在当前已配置的 Tailscale 上自动执行该命令**，它会改变该客户端所连接的控制面。Headscale 的应用账户不是 Open Remote 账户；一个 tailnet 默认互通不能代替产品授权/ACL。

本候选仍使用公共 DERP map，内置 DERP 关闭，所以不是完全独立的中继体系。自建 DERP 需另行设计认证、监听端口和带宽；共享公共 DERP 不作为高码率串流保证。Headscale 官方容器页为社区维护内容，本仓库尚未运行 `headscale configtest`、拉取镜像或验收真实注册。

## 一致性备份与恢复

服务使用 SQLite，**不要在写入期间只复制 `.sqlite` 主文件**，最近事务可能还在 WAL 中。最简单可靠的备份方式是短暂停止管理服务，复制整个 `/data` 后再启动；管理 API 在窗口内不可用，桌面会因同步失败停止其持有的 Moonlight 进程。用户另行启动的媒体进程不由该命令直接停止。以下以 Bash 为例，在仓库根目录运行：

```bash
backup_dir="backups/$(date -u +%Y%m%dT%H%M%SZ)"
mkdir -p "$backup_dir"
docker compose --env-file deploy/.env -f deploy/compose.yaml stop server
docker compose --env-file deploy/.env -f deploy/compose.yaml cp server:/data/. "$backup_dir/"
docker compose --env-file deploy/.env -f deploy/compose.yaml start server
```

确认复制命令成功并验证备份存在；若复制失败，也应重新启动原服务并排查备份目标，不要删除原卷。备份含账户、授权与审计数据，应限制权限并加密离机保存。TLS 证书状态在 Caddy 卷中，私有部署参数在 `.env`，可分别备份并保管；不要把它们一起提交到仓库。

恢复前停止服务，在隔离位置保留当前 `/data` 的副本，再将同一时间点的完整备份恢复到原卷并保持 UID/GID 1000 的写权限。不要混合不同备份的 SQLite、WAL、SHM 文件；恢复后以 `/health`、已有账户登录、设备与授权数据验证，再恢复对外使用。恢复会回到备份时的登录令牌、授权和设备网络代次状态，备份之后的注销或撤销也会回退，须重新核对和撤销；owned 终端应停止旧运行并重新加入，由服务分配当前代次，不能沿用恢复前的 ready。剪贴板正文、文件任务与连接代码仅在内存中，重启或恢复后不会继续。

仓库的 `apps/server/test/backup.test.ts` 在固定时钟下停止真实测试服务，复制整个数据目录到备份，再恢复到另一个目录；通过 API 核对账户、已注销令牌、设备凭据、授权、分享码、会话快照和完整账户审计，并检查未领取剪贴板及待接收文件消失。该检查不启动外部监听、relay 或媒体进程；它不代替实际 Docker 卷权限、部署和灾难恢复演练。

## 数据库升级与拒绝启动

当前支持 `PRAGMA user_version = 2`，并检查七个表、四个显式索引及设备代次列的完整定义。启动规则为：

| 文件版本和结构 | 处理 |
| --- | --- |
| 版本 0，用户结构为空 | 创建历史结构，追加三个设备网络状态列，在同一事务内标记版本 2。 |
| 版本 0/1，完全匹配原始结构 | 保留表和数据，事务内追加 `network_generation`（可空）、`network_sequence`（默认 0）与 `network_closed`（默认 0），再标记版本 2。 |
| 版本 2，完全匹配迁移后结构 | 正常打开。SQLite 统计元数据允许保留。 |
| 其他版本、缺表、额外对象或定义差异 | 报 `Unsupported database version` 或 `Unsupported database schema` 并退出。手工重建但 SQL 不同的等价结构也拒绝。 |

已有文件先用只读连接检查，失败时不尝试可写恢复；通过后关闭探针，重新打开可写连接并复验。迁移在 `BEGIN IMMEDIATE` 中执行并在成功后才启用 WAL；失败显式回滚。需要恢复的热回滚日志会导致只读检查失败，须先保留完整目录并在隔离副本中调查。检查期间假定没有其他程序替换文件或修改结构；不承诺消除文件替换竞态或 SQLite 的 WAL/SHM 记账操作。

升级前停止服务、保存完整数据目录和当前程序/镜像版本，在隔离副本上用拟升级版本完成登录、授权及审计检查后再切换。遇到拒绝启动，保留原库与日志，使用支持该库的程序版本，或从已验证的升级前完整备份恢复；**不要修改 `user_version`、删表或混合文件来绕过检查**。回退程序时同样先验证副本，必要时一起恢复匹配的旧备份；恢复后的数据以备份时间点为准。旧版本程序不能直接打开版本 2；版本 2 不提供自动降级，必须从匹配的完整旧目录备份恢复。

## Windows 安装与数据保留

Windows x64 安装器为 `Open Remote Setup 0.1.0.exe`。使用当前 Windows 用户安装，可在向导中选择安装目录；桌面构建随包提供经过摘要校验的 Moonlight 控制端、`resources/engines/media/sources/MoonlightSrc-6.2.0.tar.gz` 官方原始源码归档和七份根/子项目许可，全部由同一媒体 manifest 和构建内嵌摘要覆盖，源码未合并进 Electron。`MEDIA_SOURCE.txt` 记录六个固定源码提交和许可成员映射；Qt/FFmpeg/SDL/OpenSSL 等全部 Windows 依赖的对应源码、构建材料与完整发行许可仍待补齐，见[第三方声明](../THIRD_PARTY_NOTICES.md)。安装器不包含或修改 Apollo/Sunshine 主机端、EasyTier/Tailscale 核心和显示/网卡驱动。随包 Moonlight 用自己的账户隔离配置，首次通过 Open Remote 配对时需再次在主机批准 PIN；现有外部 Moonlight 配置不会被导入或覆盖。当前产物未配置发布者代码签名或自动更新，实际连接仍依赖主机媒体组件与可达的管理服务/组网路径。Apollo 独立目录和第二实例仍可能影响机器级共享状态，见[主机打包与共存合同](superpowers/specs/2026-12-09-apollo-host-packaging-contract.md)。

本机账户与设备凭据通过当前 Windows 用户的系统加密保护，保存于默认 `%APPDATA%\Open Remote\state.bin`。普通卸载保留该目录，重装后会继续读取；卸载也可能保留 NSIS 的安装器缓存。卸载程序不等于注销账户、撤销设备、取消上游媒体配对或清除组网授权。设备交接前应分别处理这些授权；不要把加密文件可读取理解为服务器上的令牌仍有效，也不要将文件复制到另一个 Windows 用户后假定能解密。

仓库的 `npm run smoke:installer` 只允许在一次性 GitHub 托管 Windows runner 执行，放在当次 `package:win` 之后、上传之前。它实际安装并启动打包 EXE，复用完整桌面烟测，核对随包资源和快捷方式，再验证同版本覆盖安装、普通卸载保留数据、重装后的离线状态读取及最终卸载。安装态使用 runner 的默认应用数据目录，不能通过开发环境变量重定向；因此脚本拒绝已有测试数据，也拒绝在普通开发机和自托管 runner 运行。

该流程的真实执行结果见[验证记录](validation.md)。同版本重装不能代替跨版本升级/回退；离线读取不能代替登录认证、登录自启、Windows 登录前服务或真实双端串流验收。

## 两端连接验收

1. 两端安装桌面入口，填同一 HTTPS 管理服务地址并使用注册码创建各自账户；登记真实设备与其可访问地址，完成分享码/人工批准。
2. 保留已工作的 Apollo 0.4.6；Open Remote 默认使用随包 Moonlight，并填写上游主机地址与应用名称。应用名称可配置，不假设上游一定叫 `Desktop`。随包客户端首次串流前，仍需被控端在 Apollo/Sunshine 输入 Moonlight PIN 批准配对。
3. 先试 1080p60，再逐步提高码率。记录直连/中继状态、丢包、RTT、编码/解码及实际输入到显示表现；不能把 ping 或编码耗时当成端到端交互延迟。
4. 若使用 Tailscale，检查 `tailscale status` 与 `tailscale ping <自己明确选择的对端>`：短暂 DERP 后变为 `direct` 属正常协商，持续 `relay` 不代表可以承载期望码率。不要向未知 peer 发起测试。

当前提供的是部署文件与验收步骤，不代表已完成公网部署、证书签发、两端注册、驱动安装、跨省串流或长期中继测试。
