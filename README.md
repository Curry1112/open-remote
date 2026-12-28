# Open Remote

基于成熟开源组件的 Windows 远程控制与桌面串流整合项目。提供自己的账户、设备、分享授权、连接审批和桌面入口；控制端随包提供官方 Moonlight 客户端，Windows 桌面安装包也随包提供固定 Apollo 主机安装器，组网复用 EasyTier / Tailscale。

**当前状态（2026-12-09）：管理服务、Electron 界面和 Windows x64 安装包已构建，账户与权限流程已有自动测试，双向单文件已通过真实本机 relay 和 Windows Electron 收发验证，Linux 服务镜像已有健康检查证据。本轮含 Moonlight 的安装包已在本机生成并完成静态资源校验，尚未运行安装或真实串流。此前一次性 Windows CI 已验证按用户安装、同版本覆盖、卸载保留数据、重装，以及独立 helper bootstrap 与 setup。应用内自动入网的服务、界面和 broker/helper 源码已接通，新增原生路径和双节点验收按[验证记录](docs/validation.md)单独跟踪；此前成功不代表本次 join 已通过。真实 UAC、双端串流、跨版本升级/回退、登录自启、既有驱动共存及公网 TLS/中继部署仍待验收，当前产物是开发测试版。**

## 已实现与边界

| 部分 | 当前实现 |
| --- | --- |
| 管理服务 | Fastify + SQLite；邀请码注册、登录/退出、独立用户与设备凭据、心跳、一次性限时分享码、会话申请/批准/拒绝/结束、撤销共享和审计。 |
| Windows 桌面 | Electron + React；设备、设置、诊断与审计页面；托盘、入站申请通知、登录系统后启动；系统凭据加密存储。 |
| Android / iOS 管理端 | React Native + Expo；登录、安全保存凭据、设备分享/认领、会话申请/审批/结束、连接设置、复查授权后复制地址、打开 Moonlight，或将本次画质发送到同账号 Windows 控制端。Android 单 APK 内置原生播放器，iOS 使用独立播放器。支持手机 1440p144、平板 1080p144 请求，官方 Moonlight 需手调画质。设备上限、构建和实机验收见[移动端说明](apps/mobile/README.md)。 |
| 剪贴板文本 | 已批准会话内手动双向收发；发送/接收经本机确认，最多 16 KiB、2 分钟有效、一次领取；界面只展示元数据。 |
| 文件传输 | 复用固定版本 croc 库；已批准会话内双向发送单个文件（最多 2 GiB），接收确认、SHA-256 校验、不覆盖、取消与撤销。需要配置私有 IPv4 文件中继。 |
| 媒体入口 | Windows 桌面构建校验并随包提供官方 Moonlight Qt 6.2.0 控制端程序；Open Remote 用独立账户配置目录调用配对、应用列表和串流命令，画面仍显示在 Moonlight 原生窗口。 |
| 网络诊断 | 检测已有 Apollo / Sunshine、Moonlight、EasyTier、Tailscale，读取所选组网 CLI 实际返回的对端状态；不自动安装、登录、升级或修改网络。 |
| 部署与打包 | 提供管理服务 + Caddy、可选 EasyTier 中继和 Headscale 配置；已生成 NSIS 安装包，Compose 配置已静态校验，服务镜像在 CI 通过启动与健康检查，公网部署尚未验收。 |

应用内独立组网入网尚待原生与双节点验收；未实现自动剪贴板同步及富文本/图片交换、隐私屏、内嵌视频窗口和 Windows 无人值守后台服务。文件首版不支持文件夹、覆盖、跨重启续传或并发本机任务。托盘运行及登录自启要求用户会话存在，不能替代系统服务。桌面包包含自有 croc 文件辅助程序和 Moonlight 控制端。Moonlight 客户端、`resources/engines/media/sources/MoonlightSrc-6.2.0.tar.gz` 官方原始源码归档和七份根/子项目许可由同一媒体 manifest 与构建内嵌摘要覆盖；源码没有合并进 Electron。桌面包随附 Apollo 0.4.6 安装器及其驱动载荷，不会在安装 Open Remote 时自动运行。EasyTier/Tailscale 核心和虚拟网卡驱动仍需单独准备。随包 Moonlight 使用独立配置目录，不导入或改写外部 Moonlight 的配对凭据；首次通过本程序使用时需单独配对。`MEDIA_SOURCE.txt` 记录六个固定源码提交和许可原始成员映射；这些材料不等于已交付 Qt/FFmpeg/SDL/OpenSSL 等全部 Windows 依赖的对应源码、构建材料或完成发行许可审计，详见[第三方声明](THIRD_PARTY_NOTICES.md)。

## 本机开发

使用 Node.js **24.14.1**、npm 和 Go **1.27.4**。Go 仅在构建文件辅助程序时需要，最终用户不需要安装。先在仓库根目录执行：

```powershell
npm ci
$env:HOST = '127.0.0.1'
$env:PORT = '8787'
$env:DATABASE_PATH = Join-Path $PWD 'local/open-remote.sqlite'
$env:REGISTRATION_CODE = '<设置自己的随机注册码>'
npm run server
```

在另一终端执行 `npm run dev`，自动构建文件辅助程序后启动桌面界面，开发服务固定使用 `127.0.0.1:5173`。管理服务默认地址为 `http://127.0.0.1:8787`，可检查 `/health`。直连开发保持 `TRUST_PROXY` 未设置；远程管理服务地址必须为 HTTPS。

先在设置中保存管理服务、本机名称、组网方式和另一端可到达的本机地址，再注册/登录并登记本机。主程序优先使用随包 Moonlight；组件诊断仍可选择外部 `.exe` 作为回退。已有 Apollo / Sunshine 时请保留现有主机。两端使用同一管理服务，通过分享码授权，控制端申请连接，被控端或设备所有者批准后才可从本程序发起配对和串流。随包客户端首次配对仍需在 Apollo / Sunshine 输入 PIN；主机应用名称必须与实际应用列表一致，`Desktop` 只是默认值。

**内置主机仍处于隔离测试阶段。** Apollo 安装器会修改系统服务、虚拟显示驱动和防火墙。仅在可还原的 Windows 测试机上，从组件诊断页选择安装。发现外部主机、已有服务（含已停止的服务）、安装记录、同名防火墙规则、默认端口占用或 SudoVDA 时会取消安装。安装后检查主程序、卸载程序、卸载记录和内置服务的运行状态。诊断页分别显示服务和主机进程状态。卸载前会检查归属，卸载后复核文件、服务、进程、卸载记录和防火墙规则。检查失败时请在 Windows 中核对，勿手动删除目录。随包资源校验失败时，安装和卸载均不可用。实际采集、编码、输入与卸载恢复仍需实机验收。

选择「自动加入专用网络」需要预装受保护的网络组件，并由管理服务配置私有网络。登录或重开时若暂时无法同步，首次同步成功后会尝试加入一次。移除本机后，重开或重新登录都不会自动登记，需在设置中手动点击「加入专用网络」。

读取列表后，若主机广播精确名称 `Virtual Display`，现有应用选择器会给出虚拟显示提示；选择并保存后可从「开始串流」启动。应用名称保留原样，包括首尾空格。**虚拟显示不保证物理屏熄灭，当前没有自动隐私屏开关。** 列表、画面和正常结束/撤销/掉线后的显示恢复需按[双端串流验收](docs/streaming-acceptance.md)在实际设备核对。

在桌面端，申请人可在设备卡片上「取消申请」，批准后尚未串流时可选择「结束会话」。配对或串流正在运行时使用「取消配对」或「断开串流」。被控端可在「本机已批准的会话」按申请人单独结束授权。设备共享与其他会话保留，重连需要重新申请。控制端同步后会停止由本程序启动的对应进程，外部 Moonlight 的配对仍需在主机端单独管理。

**撤销单人共享前请先升级管理服务。** 设备所有者可在 Windows 设备卡片下找到对应账号，点击该行的「撤销共享」。该账号在这台设备上的申请、会话和待收发任务会结束，其他账号已领取的权限保留。「撤销全部共享」会移除这台设备的所有共享账号。两种操作都会作废该设备所有未领取的分享码，因为分享码没有绑定领取人。已有 Apollo 配对和组网访问仍需另行处理。

发送文本或文件前，先在左侧选择设备。主机端选「本机」，再选择已获批准的申请人。控制端选择要连接的远端设备。剪贴板和文件各自选择接收方，切换设备或所选会话失效后需重新选择。收件箱仍显示所有会话的来件。

选择剪贴板接收方后，点击「发送当前文本」并在系统弹窗中核对接收方。确认后客户端先复查原会话，通过后才读取剪贴板。对方点击「接收文本」并确认后，文本替换其本机剪贴板。**文本经管理服务 HTTPS 转发，服务运营者有能力读取内容，不是端到端加密。** 服务只在有界内存中短期保留正文，重启丢失；会话结束或撤销时删除待收文本。接收为一次性操作，系统剪贴板写入失败后需要发送方重新发送。

升级管理服务时，若旧版保留的申请或批准与设备当前地址或网络不符，服务会在接收请求前结束这些会话，保留历史快照并写入审计。需要重新申请连接，单独改名不影响授权。

文件传输启用后，在设备页选择接收方并选择文件；对方逐次确认并选择保存目录。两端只需出站 IPv4 连接；文件中继仍需可达的公网入口。文件经 croc 加密传输，但**管理服务可获得连接代码，因此能读取代码的服务运营者仍在信任范围内**。保存目录需要支持硬链接（如 NTFS），同名文件一律保留并拒绝此次保存。详见[文件传输](docs/file-transfer.md)。

### 管理服务环境变量

| 变量 | 默认值与用途 |
| --- | --- |
| `HOST` | `127.0.0.1`，本机开发监听地址。 |
| `PORT` | `8787`，有效端口为 1–65535。 |
| `DATABASE_PATH` | `data/open-remote.sqlite`，SQLite 数据文件；父目录自动创建。 |
| `REGISTRATION_CODE` | 未设置时每次进程生成并输出一个临时注册码；生产部署须显式设置随机值。注册码不等于账户密码。 |
| `TRUST_PROXY` | 未设置时为 `false`；仅接受明确 IP 或非零前缀 CIDR，多个值以逗号分隔。Compose 精确信任其 Caddy 地址，不能设为 `true` 或全网段。 |
| `FILE_RELAY_ADDRESS` / `FILE_RELAY_PASSWORD` | 可选，必须一起设置。私有文件中继的 `IPv4:端口` 与独立随机密码；未设置时文件功能关闭，不使用公共 croc 中继。 |

公网部署、可信代理、持久化、备份和可选网络模块见[部署文档](docs/deployment.md)。当前数据库结构面向首次开发发布，尚无旧版数据库自动迁移或降级支持。

## 测试与构建

```powershell
npm test
npm run test:engine
npm run typecheck
npm run typecheck:mobile
npm run export:mobile
npm run smoke:desktop
npm run smoke:files
npm run build:server
npm run build
node --import tsx scripts/smoke-host.ts
npm run package:win
```

Windows 上的 `scripts/smoke-host.ts` 使用刚构建的 Electron 应用和临时用户目录，检查初次打开、放入主机占位文件后重开、随包资源缺失三种情况下的诊断信息和按钮。该检查不执行 Apollo 安装或卸载。

`smoke:desktop` 在 Windows 上构建并启动真实 Electron，通过隔离的本机数据目录和临时管理服务检查界面、IPC、账户/设备流程、系统加密、剪贴板和文件收发。原生弹窗使用受控返回值，剪贴板和文件内容仍实际读写。测试保存 Electron 可枚举并读取的原始剪贴板格式，结束后条件恢复，如检测到用户新复制的内容则保留该内容；未暴露的系统专有格式无法保证恢复，烟测应在专用测试用户或 CI 中运行。`smoke:files` 另用真实辅助程序和独立本机 relay 验证双向文件、空文件、重名、取消和撤销，结果写入忽略的 `local/`。两项均不启动 Moonlight 或改变已有网络。`build:server` 不需要 Go；完整构建另生成文件辅助程序、依赖许可、Electron 主进程/preload 和界面。Windows 打包输出 `release/Open Remote Setup 0.1.0.exe` 与 `release/win-unpacked/`。当前配置为按用户安装，可选择目录，卸载默认保留应用数据；未配置发布者代码签名或自动更新发布。安装验收范围见下一段，跨版本升级/回退、登录自启、驱动共存及真实串流仍待验证。

`npm run smoke:installer` 仅供一次性 GitHub 托管 Windows runner 在打包后执行。它实际安装并启动生成的 EXE，复用完整桌面烟测，再核对同版本重装、普通卸载清理和保留凭据后的重新打开。脚本拒绝普通开发机及自托管 runner。[提交 1f03c7b 的 Windows CI](https://github.com/Curry1112/open-remote/actions/runs/52136104497/job/161214851673) 已通过开发态桌面 17 项、安装态桌面 18 项和安装生命周期 8 项检查，覆盖单会话操作与随包媒体资源核对。离线重开只能确认加密状态可读，服务令牌有效性需联网验证。详见[验证记录](docs/validation.md)和[安装说明](docs/deployment.md#windows-安装与数据保留)。

独立的 `Network core` CI 用固定源码构建带 Windows 补丁的 EasyTier core/CLI，再验证真实 TUN/地址/路由、禁 RPC、DLL 搜索、强制终止清理及无关配置保护；owned 模式另固定 rust-tun create-only 与实际 LUID 投影。准确代码 head `6ff18b2` 已通过受保护 helper bootstrap 和十一文件 setup 各 31 个原生子例，含 restricted-medium 权限与精确清理。构建和运行脚本拒绝普通开发机与 self-hosted runner；不要伪造 runner 环境变量在现有电脑执行。桌面构建仅增加定位受保护安装的 helper 入口，EasyTier core/CLI 与驱动仍由独立 setup 提供。新流程仅在全部原生验收和清理成功后上传 `open-remote-network-windows-x64` 开发 artifact，包含本轮实际测试的 setup、固定源码/许可记录和逐文件摘要；尚待 fresh hosted 运行产生真实产物，不会直接装入桌面包。默认和旧配置继续使用现有网络，用户主动加入才走新增流程；真实 UAC/linked-token、两台隔离 Windows 互通和媒体仍须验收，见[验证记录](docs/validation.md)和[验收前置条件](docs/superpowers/plans/2026-12-08-owned-network-acceptance-prerequisites.md)。

## 网络与授权限制

应用账户授权、媒体配对和网络 ACL 是独立边界。撤销共享会删除管理服务授权、结束共享会话，桌面同步后会停止本程序启动的 Moonlight 进程；它不能删除外部 Moonlight 已保存的证书，也不能阻止绕过本程序直接访问上游。彻底撤销时仍须在 Apollo / Sunshine 取消配对，并限制组网 ACL 或主机防火墙。

两端没有公网 IPv4/IPv6 时仍可能打洞直连，但不保证所有 NAT 或跨省线路都能直连。EasyTier 私有中继、Headscale 控制面和 DERP 的角色不同；中继能力、吞吐与流量成本需要实际测量。不会将在线状态、ping 或编码耗时当成端到端交互延迟，也不承诺固定延迟。

## 文档

- [架构与整合边界](docs/architecture.md)
- [开发阶段与验收清单](docs/roadmap.md)
- [Gemini 历史证据与当前验证记录](docs/validation.md)
- [部署与运行](docs/deployment.md)
- [上游版本与模块边界](docs/modules.md)
- [文件传输与私有中继](docs/file-transfer.md)
- [双端串流与虚拟显示验收](docs/streaming-acceptance.md)
- [Android / iOS 源码、构建与使用](apps/mobile/README.md)
- [上游许可与来源说明](THIRD_PARTY_NOTICES.md)

## 许可

Copyright (C) 2026 Curry1112。本项目自有内容采用 [GNU GPLv3](LICENSE)（SPDX：`GPL-3.0-only`）。桌面运行时和 npm 依赖保持各自许可；外部媒体、组网组件及驱动也有独立的许可与分发要求。

当前第三方声明是版本与分发边界记录，不是完整安装包许可审计。公开发行前仍需补齐完整许可证、版权与对应源码获取说明；Tailscale 官方 GUI 包装层及托管控制面不能作为本项目自有开源代码分发。
