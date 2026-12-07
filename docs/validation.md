# 验证记录与验收边界

核对日期：**2026-12-07**；本页时间均为北京时间（Asia/Shanghai）。本页区分既有串流环境的历史证据、Open Remote 的代码与构建验证，以及仍需真实设备完成的产品验收。历史环境曾经可用，不等于新产品已经完成双端或异地验收。

## 证据来源与保护范围

| 编号 | 只读来源 | 采用范围 |
| --- | --- | --- |
| H1 | 2026-12-02 至 2026-12-03 的既有配置会话记录 | 已返回的本机诊断、Apollo 日志与网络命令结果。会话中的建议、预期效果和“已全部调通”等总结不单独作为证据。 |
| H2 | 2026-12-02 的 `stream_fps_comparison.md` | 两种运行状态的测试方法、汇总结果与测量限制。 |
| H3 | 同次测试的 `stream_fps_comparison.json` | 有效轮次、样本数、编码统计、会话稳定性核验及排除的无效尝试；与 H2 相互核对。 |
| P1 | 本仓库 2026-12-07 的测试、类型检查、真实 helper/relay 和 Electron 结果 | 仅支持下方相应代码与构建项目的结论。文件基线结果在本机忽略目录 `local/files-smoke-raTQhU/result.json`，13 项完整 Electron 基线在 `local/smoke-1796573061614/result.json`；本轮不含系统剪贴板的 12 项定向检查在 `local/smoke-1796575998034/result.json`。 |
| P2 | [GitHub CI 文件轮次运行记录](https://github.com/Curry1112/open-remote/actions/runs/47672174525) | 提交 `51be8e9` 已通过 Linux 86 项测试、Go 测试、类型/构建/审计、服务镜像健康检查、relay 容器实际文件传输，以及 Windows 13 项 Electron 检查、5 组文件烟测与 NSIS 构建。此历史结果不覆盖本轮应用名称及提示变更；最新提交检查见 [PR 检查](https://github.com/Curry1112/open-remote/pull/1/checks)。 |
| P3 | [GitHub CI 应用与虚拟显示轮次](https://github.com/Curry1112/open-remote/actions/runs/47676620839) | 产品代码提交 `6f1bce5` 全部通过：Linux 87/87 测试、Go 测试、类型/构建/生产审计、relay 容器 5 组文件检查、管理服务镜像健康，以及 Windows 15 项完整 Electron 检查、5 组文件检查、NSIS 构建和安装包上传。包含系统剪贴板与新增受控应用选择检查，不等于真实媒体或物理显示验收。 |
| P4 | 本轮 SQLite 启动保护与离线恢复测试；[GitHub CI](https://github.com/Curry1112/open-remote/actions/runs/47680087170) | 代码提交 `a567352` 的 PR CI 全部通过（检出合并引用 `ed15dac`）：Linux 108/108、无失败或跳过，Go/类型/完整构建/生产审计、relay 容器 5 组文件检查、服务镜像健康，以及 Windows 完整 15 项 Electron/5 组文件检查、NSIS 构建和上传。本机全套 107 通过、1 项平台权限跳过，新增 21 项定向检查全过。初始版本/结构回归出现 17 项预期失败；热日志测试另经临时可写探针确认能检出回归。 |
| P5 | [GitHub CI 实际安装器验收](https://github.com/Curry1112/open-remote/actions/runs/47684784468)及 [Windows 日志](https://github.com/Curry1112/open-remote/actions/runs/47684784468/job/146194462835) | 验收代码提交 `5ec88d283572a5adac5d2b0f0e34f993dad1cbcb` 的三个任务全部通过（检出合并引用 `967f924`）：Linux 108/108、Go/类型/构建/生产审计、relay 容器 5 组文件检查、服务镜像健康；Windows 开发态 15 项、文件 5 组、NSIS 构建、**安装态完整 16 项及安装生命周期 8 项**均通过，之后才上传产物。新增脚本和 CI 不改生产代码或依赖。 |
| P6 | [独立 Windows 网络核心首次运行](https://github.com/Curry1112/open-remote/actions/runs/47690197806) | 提交 `92c711082edbbd2c6eeb940075765d88602bd28b` 的固定源码 release 构建通过，Wintun 字节与 WireGuard LLC 有效签名门槛通过。核心在启动阶段退出，准确失败项为 `owned core stays running during startup`；没有完成 TUN、配置保护或两轮终止清理。该失败保留，后续诊断不能据此记为网络已通过。 |
| P7 | [网络核心依赖与退出码诊断](https://github.com/Curry1112/open-remote/actions/runs/47692956649)；同提交的[普通 CI](https://github.com/Curry1112/open-remote/actions/runs/47692956671) | 提交 `6172e1b415811a0ad641d6e065527a4cae9d6628` 的 core/CLI release 编译通过（Cargo 15 分 48 秒），实际 core `/DEPENDENTS` 列出 `packet.dll`，core 以 `-1073741515 / 0xC0000135` 缺少运行依赖退出；TUN 检查仍失败。该轮未执行 `/IMPORTS`，不能据 CLI 的简短依赖列表判断延迟导入。普通 CI 全通过：Linux 108/108、Go/类型/构建/生产审计、relay 5 组、服务镜像，以及 Windows 桌面 15 项、文件 5 组、安装态 16 项和生命周期 8 项。 |
| P8 | [无 Npcap 核心与实际 TUN 验收](https://github.com/Curry1112/open-remote/actions/runs/47695716428)；同提交的[普通 CI](https://github.com/Curry1112/open-remote/actions/runs/47695716746) | 提交 `d9817c5f6692dfe68d7595ff080f5b176a05b534` 的固定源码 release 编译通过，Cargo 24 分 07 秒。实际 core/CLI 的 `/IMPORTS` 均无 Packet/wpcap 普通或延迟导入；**network-core 8 项全通过**：真实 TUN、IPv4、子网路由、指定 PID/端口 loopback RPC，两轮强制终止后自有资源消失，既有适配器、IP、路由、DNS、防火墙、NetworkList 和两种 `et_` 哨兵保留，最后精确删除自建哨兵。普通 CI 三个任务全通过，重复 Linux 108/108、Go/类型/构建/生产审计、relay 5 组、服务镜像及 Windows 桌面 15 项、文件 5 组、安装态 16 项、生命周期 8 项。 |

H1–H3 是本机私有证据，不随仓库分发。本页仅保存匿名汇总，不收入原始日志、账户身份、凭据、配对证书、分享码或实际网络端点。设备统一称为“被控主机”“笔记本控制端”“平板控制端”；对应设备由本机证据持有者另行识别。

历史核验只读现有证据；开发验证仅启动隔离测试服务和本程序持有的辅助进程。**不得为完成验收改动原有网络**：不切换 Tailscale 控制面，不更改既有 EasyTier 网络名或密钥、DNS、路由、虚拟网卡和防火墙，不重启或升级既有 Apollo，也不安装、替换或卸载显示驱动。新增网络或部署必须独立规划并由用户明确选择。

## 既有环境支持的结论

| 项目 | 可支持的证据 | 不能据此证明 |
| --- | --- | --- |
| Apollo 实际硬件编码 | H1 中的已执行诊断确认 Apollo **0.4.6** 与 NVIDIA RTX 5070；运行日志出现 HEVC NVENC 编码器创建。H3 同时存在真实驱动编码会话统计，支持“主机实际进行过硬件编码”，不只是配置了编码器。 | 每次连接都能成功编码、长期稳定、所有客户端兼容，或新产品已经启动过这条媒体链路。编码器创建本身也不能证明客户端收到完整画面。 |
| 笔记本控制端经 EasyTier 直连 | H1 在 2026-12-02 至 2026-12-03 的返回结果中出现该目标的 **`p2p`、`udp`**，路由表对应 **`DIRECT`、单跳**；多个快照的隧道延迟字段约为 **1.6–2.4 ms**。 | 当前仍然直连、任意线路都能打洞、跨省仍有同样延迟，或所有流量都走目标直连。连接到公共节点不等于与目标设备直连；历史快照也不能代替持续测量。 |
| 平板控制端经 Tailscale 直连 | H1 在 **2026-12-03 13:59** 的返回结果中，目标状态为 **`active; direct`**，同次 `tailscale ping` 通过直接端点返回，单次结果为 **31 ms**。 | 平板已通过 Open Remote 完成配对、视频、音频或输入验收；也不能把一次 ping 当作稳定延迟或端到端交互延迟。 |
| EasyTier 与 Tailscale 历史共存 | H1 同轮诊断中可见两者同时存在，且笔记本的 EasyTier 目标仍有 UDP P2P 记录。 | 所有网络策略、代理模式、DNS 或系统版本下都不冲突。应保留既有配置，不能按历史建议自动重配。 |

EasyTier 历史快照并非始终零丢包，记录中也出现过目标 **1.0%** 的丢包字段。因此不宣称链路无丢包或长期无抖动。上述所有网络指标都是当时的路径诊断，不是客户端解码、渲染或操作反馈的测量。

## 约 140.6 FPS 的准确含义

H2/H3 比较了同一被控主机在“UU 前台及视频进程退出”和“UU 与 Moonlight 同时连接”两种状态下的 **Apollo 主机编码统计**。

两轮均为 **1920×1080、请求 144 FPS、HEVC NVENC**；使用相同的持续运动画面，每轮预热 4 秒后采样 60 秒，约每 0.5 秒读取一次 NVIDIA NVML 编码会话统计。每轮有 **119 条有效样本**，有效轮次内 Apollo 编码会话持续存在，编码格式与分辨率保持一致。

| 状态 | 平均主机编码 FPS | 中位数 | 采样范围 | 平均编码延迟 |
| --- | ---: | ---: | ---: | ---: |
| UU 前台及视频进程退出 | 140.555 | 141 | 134–146 | 0.153 ms |
| UU 与 Moonlight 同时连接 | 140.765 | 141 | 132–146 | 0.157 ms |

第二轮比第一轮高约 **0.210 FPS（0.149%）**。在这次固定画面、配置和短时间采样中，没有观察到退出 UU 带来持续编码增帧的收益。两轮都保留了 UU 后台服务，因此结果不适用于“卸载 UU”或“停用全部相关服务”的效果。一次提前关闭画面、一次串流断开并锁屏的尝试已被原报告排除，不计入以上两轮。

**约 140.6 FPS 是驱动报告的主机编码帧率，不是客户端接收或渲染帧率，更不是端到端体验指标。** 本次没有直接采集客户端接收 FPS、渲染 FPS、网络视频丢帧、解码耗时或操作到画面的延迟。平均编码延迟约 0.15 ms 也不能代替采集、传输、解码、显示与输入往返的总延迟。不能据此宣称“客户端稳定 144 FPS”“跨省低于 10 ms”或“新产品达到同样性能”。

## Open Remote 当前验收矩阵

以下为 2026-12-07 的开发状态。“通过”严格限定在该行的范围内，不扩展为未测设备或线路的结论。

| 验收项 | 当前结果 | 已覆盖与后续边界 |
| --- | --- | --- |
| 管理服务、核心、控制器与文件适配器自动测试 | **本机 107 通过、1 跳过；Linux CI 108/108 通过** | 保留账户/设备权限、分享、审批、剪贴板、文件、持久化、应用名称和进程检查；本轮增加 20 项数据库保护及 1 项实际目录恢复检查。Windows 本机因权限跳过源文件符号链接创建，接收 junction 拒绝检查已通过；本轮 Linux CI 无跳过或失败。受控进程接口不等于视频传输。 |
| SQLite 版本、结构和拒绝保护 | **本机及 Linux CI 通过，20 项** | 新库/内存库版本 1、原始结构逐表数据保留、SQLite 统计和外键约束、不兼容版本与表/列/索引/触发器/视图/约束拒绝。重复拒绝前后逐字比较主库及只读版本/结构。另以独立子进程留下真实热回滚日志，确认只读失败且主库和日志字节不变；不承诺防止外部文件替换或所有 WAL/SHM 记账。 |
| 停服目录备份与隔离恢复 | **本机及 Linux CI 通过，1 项完整服务检查** | 真实 SQLite 完整目录依次复制到备份和独立恢复目录；固定时钟下核对全部账户身份、设备/会话列表与审计、有效及已注销令牌、设备心跳、密码登录、授权和已消费/未消费分享码。恢复前已存在的未领取剪贴板和待接收文件消失，旧 ID 返回 404，文件功能仍启用。未验收 Docker 卷权限、在线备份或真实部署灾难恢复。 |
| Go 辅助程序与许可生成 | **通过** | `npm run test:engine` 与 `go vet`，涵盖输入/文件系统/实际清单、固定 relay、禁用 Tailcat、阻塞 stdin 与取消、relay 监听器及挂起连接清理；构建枚举实际编译的 28 个外部模块和 Go 标准库，并保留包内声明及 EFF 嵌入词表的 CC BY 4.0/署名。上游解析清单时的内存分配仍有限制，见文件传输说明。 |
| 真实文件辅助程序、私有 IPv4 relay 与管理会话 | **通过，5 组检查** | `npm run smoke:files` 实际运行固定 croc 辅助程序、私有本机 relay、真实管理服务与两端 Controller，双向传输 2 MiB 中文文件名二进制和空文件；验证 SHA-256、同名保护/暂存清理、等待中取消、撤权停止和敏感内容不进入界面状态。只覆盖本机回环，不代表异地吞吐。 |
| TypeScript 类型检查 | **通过** | `npm run typecheck`；不替代运行和设备验证。 |
| 服务与桌面生产构建 | **通过** | `npm run build` 生成管理服务、Electron 主进程/preload 和 renderer；构建成功不证明上游组件可用。 |
| Renderer 交互回归 | **通过，桥接 mock** | 覆盖批准前禁止配对/串流、显式配对/开始/停止、临时 PIN 展示、应用列表、20 Mbps 默认设置保存、草稿保留、远程 HTTPS 校验、未知路径/离线状态，以及自有设备移除的取消与确认。生产界面没有用这些 fixture 冒充在线设备。 |
| 真实 Electron UI、系统剪贴板、文件与本地凭据保护 | **Windows CI 开发态 15 项、安装态 16 项通过；本机完整轮次未通过** | P3–P5 覆盖注册/审批、真实系统剪贴板与文件收发、20 Mbps、Windows `safeStorage`、重启/删除/排队退出及 2 项应用选择检查。P5 在已安装 EXE 重复全部检查，另断言打包态、默认用户数据和资源路径，实际执行随包文件 helper。本机多次出现 `clipboard.writeText` 完成后立即 `readText` 得到空串，在新 UI 检查之前失败；一次通过剪贴板及新 UI 后在清理等待超时，现已按既有轮询周期调整该等待。本机失败仍保留，未用重试或修改生产剪贴板逻辑掩盖；独立 Windows CI 完整通过不等于已查明本机偶发现象的原因。原生弹窗仍使用受控返回值，内容实际读写；测试恢复 Electron 可枚举的原剪贴板格式，系统未暴露的专有格式无法保证恢复。 |
| 本轮 Electron 应用选择与文件定向检查 | **通过，12 项，不含系统剪贴板** | 从当前完整脚本机械派生忽略目录下的 `local/smoke-apps-isolated.ts`，仅移除系统剪贴板段并调整 relay 导入路径；保留生产界面、真实管理服务/IPC、文件收发、Windows `safeStorage`、重启/删除/排队退出。新检查用不执行的空 `.exe` 与受控 `listApps`，覆盖精确 `Virtual Display`、带空格名称的真实设置保存、相似名称、不含、空列表及失败后清除旧结果；截图已核对。没有启动真实 Moonlight，不证明主机虚拟屏或物理屏隐私已可用。 |
| 剪贴板授权竞态独立复核 | **通过，8 项定向检查** | 使用内存 SQLite/Fastify inject：正文解析前拒绝不相关身份，异步解析期间用户令牌到期/设备删除/撤权后不可继续发送或领取，并发领取恰好一次成功，元数据/审计不含正文。属于代码安全检查，不是双端/公网验收。 |
| npm 依赖审计 | **生产依赖 0 项已知漏洞** | `npm audit --omit=dev` 通过；完整安装审计仍有 8 项 moderate，位于打包工具的开发依赖链。审计只覆盖数据库中已知的 npm 通告，不代表全部运行时或上游组件安全验证。 |
| Windows x64 NSIS 构建与安装资源 | **P5 Windows CI 通过，0.1.0 开发版** | 实际安装当次构建的 NSIS，核对 EXE、卸载器、ASAR、Electron/Chromium 声明非空；项目许可、第三方声明、React/React DOM/Scheduler 许可、helper 及其声明共 7 组安装文件与当次源码/构建资源逐字一致，两个快捷方式目标及精确当前用户注册项符合预期，未创建对应全局注册项。安装态实际运行 UI 和随包 helper 后才上传。产物未签名，本机旧安装包未重建或运行；这不是完整依赖/驱动发行审计。 |
| Linux 服务容器 | **通过，GitHub CI 实际构建与启动** | 固定 Node 镜像、多阶段构建及生产依赖裁剪后，以 `node` 用户运行；宿主 loopback 映射的 `/health` 返回成功，清理前记录容器状态和启动日志。检查为启动设置重试与时间上限；没有因此验收 Caddy/TLS、持久卷恢复、公网部署或媒体中继。 |
| 受控 EasyTier 核心构建与真实 TUN | **P8 托管 Windows VM 实际通过，8 项** | 从固定 `v2.6.4` 源码构建，修复 P6/P7 的 Packet 依赖后，实际 core/CLI 的普通及延迟导入均无 Packet/wpcap。两轮真实 TUN、IPv4、路由、loopback RPC、自有进程强制终止清理和无关配置/哨兵保护均通过。脚本只允许一次性 GitHub 托管 Windows VM，不改变本机网络；核心、CLI 和驱动未进入安装包或上传为网络 artifact。本片只证明干净 VM 生命周期；应用入网/UAC、本机用户管理口鉴权、优雅关闭、真实 peer 与目标驱动共存均未实现或验收。 |
| 受控核心显式关闭本地 API RPC | **`4af45f5` 托管 Windows VM 实际通过，10 项** | [五路径补丁](superpowers/specs/2026-12-07-network-no-rpc-design.md)新增默认 `false`、无环境变量别名的 `--disable-rpc`。[实际 CI](https://github.com/Curry1112/open-remote/actions/runs/47702195572) 的精确 clap 测试为 1 passed、0 failed，两 PE 普通及延迟导入门槛通过；系统报告 `network-core, passed=10`，保留两轮 RPC，第三轮真实 TUN/IP/路由、存活 PID 在系统快照前后所有地址/端口无 TCP Listen；三轮强制终止清理、无关配置与哨兵保护均通过。本机仅解析/补丁往返/纯输入及环境拒绝检查，不运行 Cargo/core/CLI。实际当轮摘要和后续提交结果见[PR 记录](https://github.com/Curry1112/open-remote/pull/1)，不覆盖 P8。config-server 和 Magic DNS RPC 仍需由后续 helper 单独禁止。 |
| 固定机器路径的网络载荷只读校验 | **d940eef 托管 Windows VM 全部通过，47 纯输入 + 18 原生子例** | [完整 CI 47718437359](https://github.com/Curry1112/open-remote/actions/runs/47718437359)的 payload 实际运行 4 个顶层测试、65 个子例，无 FAIL/SKIP，并明确完成普通账户和测试 EXE 清理。原生覆盖真实文件权限、普通用户读及写/创建/替换/重命名/删除/WRITE_DAC 拒绝、实际打开名称大小写保留、Unicode 错误名称、共享锁与精确 fixture 清理。同轮 Rust 精确测试 1 项、两个 PE 导入门槛、network10及三轮自有资源清理也通过。前两轮 aada41c 的 7 个 fixture 失败和 d19bcfa 的 SetSecurityInfo status 5 记录保留于[现有 PR](https://github.com/Curry1112/open-remote/pull/1)；本轮修正测试权限与替换断言，未放宽生产校验。它仅验收[固定路径只读校验器](superpowers/specs/2026-12-07-protected-payload-verifier-design.md)，没有实现应用入网或 helper。 |
| 固定载荷安装、回滚与卸载 | **尚未通过 hosted Windows 验收** | [安装设计](superpowers/specs/2026-12-07-protected-network-setup-design.md)限定独立、已提升的 setup，内嵌固定十文件和完整摘要，原子创建受保护目录，拒绝接管任何已有目标；删除仅授权同句柄核对的精确对象。本机四个纯输入 suite 的 79 个子例、normal/tagged vet、两个 test-c、tagged CLI 构建及脚本 AST/立即环境拒绝通过；不调用 Install/Uninstall/OpenInstalled，不执行生成的网络或 setup EXE。[df9d447 的运行](https://github.com/Curry1112/open-remote/actions/runs/47725147760)遗漏 rust-tun 完整 WTFPL 原文；e5462a0 修复该项后，[运行 47730415417](https://github.com/Curry1112/open-remote/actions/runs/47730415417)因 registry boringtun-easytier 缺少完整许可材料失败。许可补收后的 [6f46e34 网络 CI 47769192481](https://github.com/Curry1112/open-remote/actions/runs/47769192481)实际编译核心、通过 network-core 10 项和 payload 普通账户边界/清理检查，但 setup builder 在 patchSha256 校验失败：该提交允许值为 `284e…`，而同轮 manifest 记录的补丁值为 `95cc…`；setup 原生验收 0/29，无 setup SHA。当前待提交的子进程 DLL 补丁、Go manifest 与 setup 固定值均绑定 `284e…`；完整切片须由新的准确提交 CI 验证。 |
| 网络核心子进程默认 DLL 搜索 | **源码及本机纯输入/编译/审查通过；实际行为待新提交 CI** | [设计](superpowers/specs/2026-12-07-child-dll-search-design.md)在同步入口、创建 Tokio runtime 前要求 Windows 策略成功，默认目录限程序目录与 System32。保留原有三轮真实 TUN 正测，并增加缺 sibling DLL、真实有效 Wintun 仅在 CWD 或 PATH 的两项负测；要求确切实例失败、无自有网卡/IP/路由/监听及无关状态保留。实际补丁七路径、旧五段未变及三处摘要绑定通过；四组纯输入80子例、vet/compile-only、脚本 AST/立即主机拒绝和提取的无原生副作用 helper 检查通过，独立规格/质量审查无剩余阻塞。本机不运行核心，不以任意非零退出或旧 CI 代替负测。此策略不验证摘要或约束初始导入、已加载模块、显式 DLL 路径与 WinDivert 驱动。 |
| 新产品真实双端媒体链路 | **尚未验收** | 需在两台设备经新 UI 完成授权、PIN 配对、应用查询、真实 Moonlight 启停、画面、音频、键鼠，以及拒绝、撤销、掉线和退出后的行为。 |
| 现有虚拟显示应用、隐私与恢复 | **应用入口通过受控检查；实机尚未验收** | 复用最近列表中的精确 `Virtual Display`，不安装驱动或写 Apollo 管理配置。须现场确认实际采集目标，以及正常结束、撤销、断网、进程异常后的显示恢复；虚拟显示不等于物理屏隐私。详见[双端串流与虚拟显示验收](streaming-acceptance.md)。 |
| 新产品跨省/跨运营商链路 | **尚未验收** | 需记录真实 direct/relay、两端上下行、RTT、抖动、丢包及客户端统计，按目标画质连续运行；历史近距离直连不提供此结论。 |
| 新设备在应用内加入组网 | **尚未实现** | 当前仅诊断、复用已有 EasyTier/Tailscale，仍需用户先准备可达地址。受控核心测试是前置工作；独立实例的显式入网、分配地址与退出仍是产品功能缺项，须实现受保护载荷、UAC/helper、凭据通路及管理口鉴权，不能记成只待测试，也不能接管已有服务或改写现有网络。 |
| 私有中继及控制面部署 | **尚未验收** | 候选 Compose 配置的静态检查不等于部署。需验证真实 TLS、注册/授权、两段中继吞吐、故障恢复、流量成本及备份恢复，且不替换既有网络。 |
| 按用户安装、同版本覆盖、卸载与重装 | **P5 托管 Windows runner 实际通过，8 项** | 测前默认 Open Remote 数据、快捷方式及精确注册项均不存在，在含空格的专用目录静默安装；完成安装态 16 项后，离线重开、同版本覆盖、卸载保留 `state.bin`、重装重开及最终卸载均实际执行。逐字保留加密状态，通过已安装进程的 `safeStorage`、UI 和真实 IPC 核对身份/凭据/配置可读。离线读取不证明服务器令牌仍有效；普通卸载保留 AppData 与可能的 NSIS 缓存。 |
| 登录自启、跨版本升级/回退及既有驱动共存 | **尚未验收** | 同版本覆盖不能代替跨版本迁移或回退；仍需目标 Windows 用户会话、登录自启，以及既有 Apollo、网卡、显示驱动和网络配置共存检查。安装器不包含上游组件，不能据本轮推定它们已安装或可用。 |

可重复的本地代码检查入口为 `npm test`、`npm run test:engine`、`npm run typecheck`、`npm run build`、`npm run smoke:files`；Windows 另运行 `npm run smoke:desktop` 和 `npm run package:win`。GitHub CI 在 Linux 重复代码检查、构建、生产依赖审计，并将真实文件烟测指向新构建的 relay 容器；Windows 重复 Electron/文件烟测和 NSIS 构建，再以 `npm run smoke:installer` 实际安装、启动、卸载与重装，通过后才上传，artifact 保留 7 天。安装验收仅允许一次性 GitHub 托管 Windows runner；本机已验证脚本在任何安装或应用启动前拒绝普通开发机，不在当前主机试装。测试总数和发行物应随最终提交重新核对，不以历史通过状态覆盖后续变更。

上一轮本机安装包 `release/Open Remote Setup 0.1.0.exe` 为 **128,776,529 字节**，SHA256 为 `e589f7bacc3b41054354aad13d86422dabd5562bc7065965b1c76342c29e8ac2`。该指纹仅对应本机产物；CI 安装包独立构建，不以此指纹代替其校验。本机辅助程序 SHA256 为 `79d887edbefcde1f779b82163ce286dd267e55c4edbf04ff44b71725e9ed1a4e`；核对清单在忽略的 `local/release-verification.json`。

验收代码提交 `5ec88d2` 的 [Windows artifact](https://github.com/Curry1112/open-remote/actions/runs/47684784468/artifacts/16002522558) 已上传，ZIP 为 **127,826,813 字节**，SHA256 为 `d8d4d7ec72b785243430a687de5dc571151f3878caa4a732eadc9c1e474a3b4b`；保留 7 天，至北京时间 **2026-12-14 02:29:58**。摘要来自上传日志并与 GitHub API 核对，未在本机下载重算；它对应 artifact ZIP，不是安装包 EXE。该轮实际安装验收范围见 P5，后续文档提交的最新检查与产物以 [PR 检查](https://github.com/Curry1112/open-remote/pull/1/checks)为准。

P8 网络核心 manifest 如下，仅对应该次实际构建，不宣称跨 runner 构建字节相同。上游 commit 为 `8428a89d2dabc94c97d370ec607c6ca142473626`；Wintun 字节与有效 WireGuard LLC 签名门槛已通过。完整编译步骤 24 分 14 秒，真实 TUN 检查 11 秒，job 共 25 分钟；网络载荷未上传。

| 对象 | 当次 SHA256 |
| --- | --- |
| Windows 补丁 | `e0330f59b349c83721c5201fd5ddd4ba4acee386a8e8c08e803c12da841733f1` |
| protoc v33.1 win64 ZIP | `d7a207fb6eec0e4b1b6613be3b7d11905375b6fd1147a071116eb8e9f24ac53b` |
| `easytier-core.exe` | `e70c0ab535443f88183be5a2a98aa336802fccfcbba8aa73aa3a76abaf94f70a` |
| `easytier-cli.exe` | `f11dc82afbba512058a0906099cfcb20103770e48d79e101628b330bbc789bd0` |
| `wintun.dll` | `e5da8447dc2c320edc0fc52fa01885c103de8c118481f683643cacc3220dafce` |

## 后续真实双端记录要求

正式验收应按机器角色记录两端系统、GPU/解码能力、上游实际版本、网络类型及请求画质；至少区分主机采集/编码、网络传输、客户端接收/解码/渲染和操作到画面的延迟。先完成同局域网基线，再验证目标异地线路和必要的中继，不能用 ping、主机编码 FPS、设备在线或公共节点在线替代这些项目。

撤销也有三个独立边界：Open Remote 的账户/会话授权、Apollo / Sunshine 的既有配对证书，以及组网 ACL/防火墙。本产品停止自己启动的 Moonlight 进程，不等于清除了外部客户端已有证书。彻底撤销必须另行验证上游取消配对及网络访问限制，详见[架构与授权边界](architecture.md)和[后续验收清单](roadmap.md)。
