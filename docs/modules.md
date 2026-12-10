# 上游模块、版本与整合边界

核对日期：**2026-12-07（Asia/Shanghai）**。这里区分已安装基线、调查时的上游版本和候选模块；“最新版本”不等于已在本项目验证，也不是自动升级指令。仓库自有代码使用 GPL-3.0-only，上游代码、驱动和分发包保持各自许可。

## 默认路线及兼容基线

| 模块 | 核对版本／许可 | 复用方式与边界 | 官方来源 |
| --- | --- | --- | --- |
| Apollo | **v0.4.6，现有兼容基线**；GPLv3 | 保留已工作的 Windows 被控端。只做显式启动、设置与配对操作，不自动升级、重启或替换显示驱动。其 SudoVDA 虚拟显示驱动须单独核验许可、签名、安装与卸载，主仓库许可不能代替驱动审查。 | [固定 tag](https://github.com/ClassicOldSong/Apollo/tree/v0.4.6)、[LICENSE](https://github.com/ClassicOldSong/Apollo/blob/v0.4.6/LICENSE) |
| Moonlight Qt | **v6.2.0**；GPLv3 | Windows 桌面构建固定并随包提供官方 x64 portable 客户端，运行时通过原生 `list`、`pair`、`stream` CLI 调度。应用名称由用户配置并以主机实际列表为准，不硬编码 `Desktop`。视频、音频与输入仍由上游原生窗口承担；不宣称已内嵌统一视频界面。客户端使用 Open Remote 独立 portable 配置，需首次单独配对。官方原始 `sources/MoonlightSrc-6.2.0.tar.gz`、七份根/子项目许可与客户端纳入同一媒体 manifest，来源记录固定六个源码提交；源码没有合并进 Electron，Qt/FFmpeg/SDL/OpenSSL 等外部 Windows 依赖的对应源码、构建材料与完整发行许可仍待闭合。 | [固定 tag](https://github.com/moonlight-stream/moonlight-qt/tree/v6.2.0)、[LICENSE](https://github.com/moonlight-stream/moonlight-qt/blob/v6.2.0/LICENSE)、[官方设置指南](https://github.com/moonlight-stream/moonlight-docs/wiki/Setup-Guide) |
| EasyTier | **v2.6.4**；LGPL-3.0 | 默认优先复用现有网络的虚拟 IP 与核心/CLI，不修改已安装服务。可显式部署本仓库的单租户私有公网中继。Windows 服务安装与生命周期已有 CLI；本产品不需要重写穿透协议。 | [固定 tag](https://github.com/EasyTier/EasyTier/tree/v2.6.4)、[LICENSE](https://github.com/EasyTier/EasyTier/blob/v2.6.4/LICENSE)、[CLI 源码](https://github.com/EasyTier/EasyTier/blob/v2.6.4/easytier/src/easytier-cli.rs) |
| Tailscale 核心 | **v1.106.4**（调研版本，不自动替换本机版本）；BSD-3-Clause | 可选网络适配器，复用已有 `tailscaled`/`tailscale`。自有界面可调用开源核心和 CLI；官方 Windows/macOS/iOS GUI 包装层及托管控制面闭源，不作为自有开源代码分发。 | [固定 tag](https://github.com/tailscale/tailscale/tree/v1.106.4)、[LICENSE](https://github.com/tailscale/tailscale/blob/v1.106.4/LICENSE)、[官方开源边界](https://tailscale.com/opensource/) |

Apollo v0.4.6 的兼容性不能仅由 Sunshine 当前文档推定。已保存的 Moonlight 配对证书、应用列表和虚拟显示配置都属于现有状态；升级或替换前要备份并在副本/测试设备验证。本项目不自动调用驱动安装器，也不将下载最新 Sunshine 作为修复旧 Apollo 的默认步骤。Apollo 继续作为外部主机，独立目录不能证明同机并列运行安全；服务、驱动、显示、GPU 和音频的共享边界见[主机打包与共存合同](superpowers/specs/2026-12-09-apollo-host-packaging-contract.md)。

Apollo v0.4.6 在现有虚拟显示驱动状态为 `OK` 时自动广播 `Virtual Display` 应用，标准 Moonlight 应用启动接口即可复用。Open Remote 沿用已有选择器，精确识别该名称并提示选择/保存；它只表明最近一次列表中包含此应用，不证明物理屏已隐藏或显示已恢复。[Apollo 固定源码](https://github.com/ClassicOldSong/Apollo/blob/0cd32abaaa141d262477d039ac447b38fe99c394/src/process.cpp#L1450-L1458)、[双端验收步骤](streaming-acceptance.md)

Moonlight v6.2.0 普通 `list` 逐行输出原名，启动仅忽略名称大小写；本项目保留名称首尾空格，只过滤空白行。CSV 会额外读取封面，且该版本没有转义名称里的双引号，现有字符串列表使用普通输出即可。`--display-mode` 是客户端窗口模式，没有主机隐私/显示器/无人值守 CLI；本轮不接入 Apollo 管理认证或显示配置写入。[列表输出](https://github.com/moonlight-stream/moonlight-qt/blob/de2467e433821664cdd2224aad8c89a625be1ad9/app/cli/listapps.cpp#L116-L151)、[名称匹配](https://github.com/moonlight-stream/moonlight-qt/blob/de2467e433821664cdd2224aad8c89a625be1ad9/app/cli/startstream.cpp#L143-L150)

## 剪贴板与文件能力核查

Moonlight Qt v6.2.0 没有独立的剪贴板/文件传输 CLI；本地文本粘贴快捷键通过输入事件发送，不能作为双向剪贴板接口。[CLI 源码](https://github.com/moonlight-stream/moonlight-qt/blob/v6.2.0/app/cli/commandlineparser.cpp)

Apollo v0.4.6 提供 `/actions/clipboard?type=text`，但要求配对客户端 TLS 证书、相应权限及同一客户端正在串流；Sunshine v2026.914.233613 没有对应接口。直接复用会需要媒体客户端凭据或上游 IPC 改动，本项目不读取 Moonlight 长期私钥。因此当前通用手动文本通路复用管理会话授权与 Electron v45.6.1 的异步 `clipboard.readText/writeText`，避免依赖某个媒体分支。[Apollo 接口源码](https://github.com/ClassicOldSong/Apollo/blob/v0.4.6/src/nvhttp.cpp#L1509)、[Electron 剪贴板文档](https://github.com/electron/electron/blob/v45.6.1/docs/api/clipboard.md)

Tailscale v1.106.4 的 Taildrop 有 `file cp/get`，可访问范围由 tailnet 与文件共享能力决定；EasyTier v2.6.4 不提供通用剪贴板或文件接口。Taildrop 可作为后续 Tailscale 专用适配候选，当前没有把它宣称为两个网络的通用文件传输。[Taildrop CLI 源码](https://github.com/tailscale/tailscale/blob/v1.106.4/cmd/tailscale/cli/file.go)

当前通用文件通路采用 **croc v11.6.9 / MIT**（[固定 commit](https://github.com/schollz/croc/tree/923570223fa77a3780be354bba73c53c928d9347)、[LICENSE](https://github.com/schollz/croc/blob/923570223fa77a3780be354bba73c53c928d9347/LICENSE)）。复用库的 Prompt 校验实际清单，以 `croc_no_tailcat` 构建小型辅助程序，避免重写传输协议与启动另一套组网。管理 API 授权/短期发码、原生选择/确认和 SHA-256/不覆盖发布由本项目补齐。[整合与私有 relay](file-transfer.md)

已比较 magic-wormhole 0.25.0 / MIT、Syncthing 2.1.7 / MPL-2.0 和 Taildrop。magic-wormhole 的官方 Windows 路线需要 Python 及依赖或另一维护者发行，当前 CLI 不支持重启续传；Syncthing 是持续目录同步，会增加索引、设备配对和删除传播语义；Taildrop 只支持同一用户自身无 tag 的 Tailscale 设备，不能覆盖跨账户共享及 EasyTier。它们未被打包或混入当前文件通路。[wormhole 固定源码](https://github.com/magic-wormhole/magic-wormhole/tree/0.25.0)、[Syncthing 固定源码](https://github.com/syncthing/syncthing/tree/v2.1.7)、[Taildrop 限制](https://tailscale.com/kb/1106/taildrop)

## 自托管服务与可选网络模块

| 模块 | 核对版本／许可 | 角色与限制 | 官方来源 |
| --- | --- | --- | --- |
| Headscale | **v0.29.8**；BSD-3-Clause | 自托管 Tailscale 控制面，面向单个 tailnet。候选文件为 `deploy/compose.headscale.yaml`；不切换现有客户端。账户注册、公钥交换、地址和网络策略与媒体中继分开。 | [固定 tag](https://github.com/juanfont/headscale/tree/v0.29.8)、[LICENSE](https://github.com/juanfont/headscale/blob/v0.29.8/LICENSE)、[固定配置模板](https://github.com/juanfont/headscale/blob/v0.29.8/config-example.yaml)、[注册文档](https://headscale.net/stable/usage/getting-started/) |
| DERP / `derper` | 随 Tailscale **v1.106.4** 源码；BSD-3-Clause | 转发端到端加密的数据；不等同于控制面。官方提供源码构建路线，本仓库没有编造一个独立官方 derper 镜像。Headscale 内置 DERP 默认关闭，候选配置仍依赖公共 DERP map；自建需要单独验证访问控制和吞吐。 | [固定源码目录](https://github.com/tailscale/tailscale/tree/v1.106.4/cmd/derper)、[官方自建文档](https://tailscale.com/docs/reference/derp-servers/custom-derp-servers)、[Headscale DERP 文档](https://headscale.net/stable/ref/derp/) |
| RustDesk OSS server | **1.1.16**；AGPL-3.0 | `hbbs` 是 ID/会合服务，`hbbr` 是 RustDesk 数据中继。只有选择 RustDesk 协议/客户端路线时才适用，不能将其直接接到 Moonlight。OSS 与商业 Pro 功能分开，不在默认部署中运行。 | [固定 tag](https://github.com/rustdesk/rustdesk-server/tree/1.1.16)、[LICENSE](https://github.com/rustdesk/rustdesk-server/blob/1.1.16/LICENSE)、[固定 Compose](https://github.com/rustdesk/rustdesk-server/blob/1.1.16/docker-compose.yml) |

EasyTier 及 Tailscale 连接无公网 IPv4/IPv6 的两端时，先尝试穿透；虚拟 IP、服务在线或连接了公网节点都不能证明已与目标设备直连。硬 NAT、UDP 限制和跨省运营商线路可能迫使中继。公共 DERP 是共享兜底资源，不作为高码率串流保证。自有公网节点的两段路径、带宽和流量成本必须实测。

EasyTier 公网节点默认允许其他虚拟网络借用转发；因此候选转发配置使用 `--private-mode true`，只接受相同网络名和密钥。它不是多租户账户系统。未来若加入互不信任租户，应先做网络隔离与授权设计，不能仅靠应用的分享码隐藏同网其他设备。[官方私有模式/转发说明](https://easytier.cn/en/guide/network/host-public-server.html)

应用自有 Windows 网络核心的前置验证另固定到 `v2.6.4` / `8428a89d2dabc94c97d370ec607c6ca142473626`，以仓库内的 `engines/network/easytier-windows.patch` 删除 TUN 启动中的跨实例 NetworkList 清理、自动防火墙增删与网络 Private 分类。保留自有接口的地址、MTU、动态 DNS 注册及 NetBIOS 设置。Windows 接口枚举和 x86/x64 fake TCP 的 pnet 备用路径也被移除：主接口枚举失败会记录错误并返回空列表，WinDivert 失败直接报错，其他平台的 pnet 不变。独立 CI 从源构建 core/CLI，检查实际 PE 普通及延迟导入不含 Packet/wpcap，并加载同一固定源码中的 Wintun。它不替换用户现有 EasyTier，不进入桌面包。新的独立 setup artifact 流程仍待 fresh hosted 运行产生真实产物，交付边界见[部署文档](deployment.md)。固定工具、字节摘要、测试边界见[受控核心设计](superpowers/specs/2026-12-07-network-core-design.md)。

受控补丁另增加 `--disable-rpc`，显式跳过本地 API RPC 的创建和监听，默认值为 `false`。补丁现在精确限定五条上游源码/locale 路径；构建运行实际 clap 解析测试，系统检查保留两轮 RPC 并增加无 RPC 的第三轮。该开关不关闭 config-server 出站管理或 Magic DNS RPC，后续 helper 仍须禁止配置服务器、清理 `ET_*` 并固定 `accept_dns=false`。实现和验收范围见[无 RPC 设计](superpowers/specs/2026-12-07-network-no-rpc-design.md)，新代码实际运行结果以[现有 PR 检查及记录](https://github.com/Curry1112/open-remote/pull/1)为准。

Wintun Rust wrapper 的 MIT 许可不适用于预编译 `wintun.dll`。DLL 使用独立的 [Wintun Prebuilt Binaries License](https://git.zx2c4.com/wintun/plain/prebuilt-binaries-license.txt?h=0.14.1)，后续随软件分发须保留相应声明并按其条件使用；本轮未把 EasyTier vendored DLL 与官方 0.14.1 ZIP 内字节作对应核验，不能仅凭 wrapper 版本确认 DLL 版本。Wintun 内部还会处理 orphan 设备，干净 runner 的生命周期检查不等于已验收目标机器上所有既有驱动的共存。

固定源码中另附的 x64 `Packet.dll` 版本资源为 Npcap 1.79，签名者为 Nmap Software LLC；其 [1.79 对应许可](https://github.com/nmap/npcap/blob/a3d510b8f18c465ce6719df2546c71c083cd7149/LICENSE) 明确非开源并限制使用和再分发，不能套用 EasyTier 或原 WinPcap 的宽松许可。[实际诊断运行](https://github.com/Curry1112/open-remote/actions/runs/47692956649) 的 core 仍导入 `packet.dll`，且以 `0xC0000135` 缺少依赖退出；本项目据此移除上述备用路径，不把该 DLL 复制进网络测试目录或安装包。[修复运行](https://github.com/Curry1112/open-remote/actions/runs/47695716428) 已验证两份实际 PE 的普通/延迟导入均无 Packet/wpcap，并通过真实 TUN 生命周期 8 项检查；跨省互通和媒体仍须另测。

## 调研过但不混入默认链路的引擎

| 模块 | 核对版本／许可 | 不作为当前默认的原因 | 官方来源 |
| --- | --- | --- | --- |
| Sunshine | **v2026.914.233613**；GPLv3 | 当前 Windows 支持基线已提高到 **Windows 11**；不能据此将当前 Windows 10/Apollo 主机自动替换成最新版。新 Windows 11 设备可另行验证，既有主机继续保留 Apollo。 | [固定 tag 与平台要求](https://github.com/SunshineStream/Sunshine/tree/v2026.914.233613)、[LICENSE](https://github.com/SunshineStream/Sunshine/blob/v2026.914.233613/LICENSE) |
| RustDesk 客户端 | **1.5.3**；AGPL-3.0 | 可作为办公远控、文件传输等完整引擎的另一条路线，但采用它意味着独立的客户端/协议整合；不假装当前 Moonlight 链路已获得全部 RustDesk 功能。 | [固定 tag](https://github.com/rustdesk/rustdesk/tree/1.5.3)、[LICENSE](https://github.com/rustdesk/rustdesk/blob/1.5.3/LICENCE) |
| Selkies | **2.3.0**；项目源码 MPL-2.0，默认发行还含 GPL 依赖 | 面向 Linux 容器/桌面的浏览器串流路线；不能仅引用主源码 MPL 许可证就把含 GPL 组件的默认发行整体宣称为 MPL，也不直接替代现有 Windows 被控端。 | [固定 tag](https://github.com/selkies-project/selkies/tree/2.3.0)、[官方许可说明](https://github.com/selkies-project/selkies/blob/2.3.0/docs/licensing.md) |
| Wolf | **v2026.12**；MIT | Linux、容器化应用/游戏串流候选，具有服务端 API；不是现有 Windows Apollo 的直接替换件。 | [固定 tag](https://github.com/games-on-whales/wolf/tree/v2026.12)、[API 文档源码](https://github.com/games-on-whales/wolf/blob/v2026.12/docs/modules/dev/pages/api.adoc) |

## 本仓库容器和应用依赖

| 模块 | 固定值／许可 | 核对与用途 |
| --- | --- | --- |
| Node.js | `node:24.14.1-bookworm-slim`；Node 本体 MIT，附带组件见其许可文件 | Docker Hub 标签已核实存在；服务使用内置 `node:sqlite`，不引入数据库守护进程。[Node 固定 tag](https://github.com/nodejs/node/tree/v24.14.1)、[许可](https://github.com/nodejs/node/blob/v24.14.1/LICENSE)、[官方镜像](https://hub.docker.com/_/node) |
| Caddy | `caddy:2.11.9-alpine`；Apache-2.0 | Docker Hub 标签已核实存在；处理管理服务 HTTPS 和反向代理，数据卷保存证书。[固定 tag](https://github.com/caddyserver/caddy/tree/v2.11.9)、[许可](https://github.com/caddyserver/caddy/blob/v2.11.9/LICENSE)、[官方镜像](https://hub.docker.com/_/caddy) |
| Fastify / `@fastify/rate-limit` | 精确安装版本以 `package-lock.json` 为准；MIT | 管理 API 与速率限制。容器用 `npm ci`，不会在镜像构建时随意解析另一套依赖。[Fastify](https://github.com/fastify/fastify)、[rate-limit](https://github.com/fastify/fastify-rate-limit) |

镜像标签已核实：`easytier/easytier:v2.6.4`、`headscale/headscale:0.29.8`、`rustdesk/rustdesk-server:1.1.16`。EasyTier 标签带 `v`，不能写成不存在的 `2.6.4`。需要进一步不可变固定时，应在实际拉取并审核架构对应镜像后记录 digest，不能凭空填写摘要。[EasyTier 官方容器与 Compose](https://easytier.cn/en/guide/installation.html)、[Headscale 容器来源及维护声明](https://headscale.net/stable/setup/install/container/)

## 发行与验收

- 尽量保留独立上游进程及标准 CLI 边界，按实际使用方式保留 GPL/LGPL/BSD/AGPL/MIT/Apache 声明和相应源码义务；不同组件许可证不会被本仓库的 GPL 声明抹去。
- 这里不是最终安装包的完整依赖/驱动审计。编解码库、虚拟网卡、虚拟显示驱动、签名和安装器需以实际发行物单独核验。
- 新上游版本必须通过目标 Windows 版本、GPU 编解码、配对、输入音频、显示切换和撤销访问测试，再修改默认版本；不能只以服务构建成功替代设备验收。
- 版本来源、镜像标签和配置字段为只读核查；未据此自动升级现有 Apollo、EasyTier 或 Tailscale，未执行公网部署或保证跨省延迟。
