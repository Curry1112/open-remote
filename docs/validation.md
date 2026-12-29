# 验证记录与验收边界

原始核对日期为 **2026-12-09**，桌面诊断验收更新于 **2026-12-29**。本页时间均为北京时间（Asia/Shanghai）。本页区分既有串流环境的历史证据、Open Remote 的代码与构建验证，以及仍需真实设备完成的产品验收。历史环境曾经可用，不等于新产品已经完成双端或异地验收。

## 证据来源与保护范围

| 编号 | 只读来源 | 采用范围 |
| --- | --- | --- |
| P30 | 本地 Windows，`npm run build` 后执行 `node --import tsx scripts/smoke-host.ts` | 将缺失资源的应用复制到 `without-engines~1`，原版仅 `missing` 报 `IPC origin denied`。同一个文件的 URL 在 `loadFile` 中保留 `~`，在 `pathToFileURL` 中写成 `%7E`。加载、导航和 IPC 校验共用一个文件 URL 后，`clean`、`reopened`、`missing` 全部通过。未执行 Apollo 安装或卸载。 |
| P29 | [桌面和服务 CI](https://github.com/Curry1112/open-remote/actions/runs/52290752216)、[移动构建](https://github.com/Curry1112/open-remote/actions/runs/52290752079)和[单节点网络](https://github.com/Curry1112/open-remote/actions/runs/52290752105) | 分支 `380564a` 与 CI 合并提交 `93364a9` 的 Git 树相同。Windows 桌面 20 项通过，含真实剪贴板和撤销共享。主机诊断前两项通过，`missing` 读取状态时被 IPC 拒绝，后续文件、打包和安装步骤跳过。服务检查、镜像、Android 和单节点网络通过。iOS 未分配到 macOS 运行机，未开始编译。 |
| P28 | [桌面和服务 CI](https://github.com/Curry1112/open-remote/actions/runs/52272639967) 与 [移动构建](https://github.com/Curry1112/open-remote/actions/runs/52272640033) | 分支 `f15fb30` 与 CI 合并提交 `4a89667` 的 Git 树相同。服务检查、镜像、Android 和 iOS 模拟器构建通过。Windows 的 `smoke:desktop` 在确认撤销后等待已消失的分享码面板超时，后续安装检查未运行。修正脚本后，本地 Electron、回环服务与内存剪贴板完成 20 项检查，包括确认撤销后旧码返回 404、另一账号仍获批准。 |
| P27 | [Windows 网络单节点验收](https://github.com/Curry1112/open-remote/actions/runs/52272640117) | 同一 Git 树通过真实 TUN 及进程生命周期检查。`TestJoinNative` 5 项、`TestHelperFixture` 31 项、`TestSetupFixture` 31 项子例通过，无跳过。清理后复核并上传 `open-remote-network-windows-x64`。日志中的 `network-setup.exe` SHA-256 为 `f1b4b1939696d863b206345d53a8380e887fd48e95de0c833a956c1efcceed1f`。 |
| P26 | [PR #2 Windows 安装验收](https://github.com/Curry1112/open-remote/actions/runs/52136104497/job/161214851673) | 分支提交 `1f03c7b` 与 CI 合并提交 `c0a6dc9` 的 Git 树相同。开发态桌面 **17 项**、文件 **5 组**、安装态桌面 **18 项**、安装生命周期 **8 项**均通过。两种桌面运行方式均验证申请人取消申请、双方单独结束会话。安装后逐项核对媒体清单与资源。真实 Moonlight 配对、画面、音频、输入与主机结束授权后的控制端退出仍待[双端验收](streaming-acceptance.md)。 |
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
| P9 | [99ff 普通 CI 47790494236](https://github.com/Curry1112/open-remote/actions/runs/47790494236) | 准确 head `99ff0b3167965f89c6705309b3cef33e1af7f6ec`，attempt 1，三个任务均成功，于 2026-12-07 17:37:58 完成。重新执行的 Linux 108/108、类型/构建/生产审计、relay 5 组及服务镜像健康和清理通过；transfer Go 测试返回 cached，不宣称本轮重新执行。Windows 桌面 15 项、文件 5 组、安装态 16 项及生命周期 8 项通过；原生弹窗和媒体接口仍为受控 fixture，没有真实媒体串流。未签名桌面 artifact 已上传，不含网络载荷。 |
| P10 | [99ff 网络 CI 47790494467](https://github.com/Curry1112/open-remote/actions/runs/47790494467) | 与 P9 为同一准确 head，attempt 1，于 2026-12-07 18:02:40 成功完成。notice 26 项、两目录 fresh binding、descriptor、Rust 精确测试 1 项（719 filtered）、两个 PE 普通/延迟导入门槛、network 15 项、fresh payload 107 PASS（七顶层 + 100 子例）及 fresh setup 64 PASS（三顶层 + 61 子例，其中 29 个原生）均通过，无 FAIL/SKIP；账户、测试/setup EXE、自有网络资源与哨兵清理成功，网络 artifact 为 0。该轮仍为十文件 setup，没有本片新增 helper。 |
| P11 | [f32f1a7 普通 CI 47802009826](https://github.com/Curry1112/open-remote/actions/runs/47802009826) | 准确 head `f32f1a7d37d05c979bd19f50217775979c2202ec`，attempt 1，三个任务于 2026-12-07 18:45:57 全部成功。1511 行完整任务日志与最终 API 已核对：fresh Linux 108、relay 5 组及容器/服务清理、Windows 桌面 15、文件 5、安装态 16、生命周期 8 和 NSIS/上传通过；transfer Go 为 cached。产物未签名且不含网络载荷；对话框和媒体接口仍为受控 fixture，不证明 helper、真实 UAC 或媒体链路。 |
| P12 | [f32f1a7 网络 CI 47802009713](https://github.com/Curry1112/open-remote/actions/runs/47802009713) | 与 P11 同一准确 head，attempt 1，终态失败。2948 行全文、最终 API 和实际 checkout 同树已独立核对。notice 26、Rust 精确 1、PE 2、network 15、helper checkptr 159 PASS（三顶层 + 156 子例）、未筛选 payload 271 PASS（十顶层 + 261 子例，含 18 个 Installed 子例及 ordinary-user）通过。helper 初始化受限 medium token 时无法设置完整性级别，**仅 2/31 必跑子例通过，其余 29 未到；setup step skipped，原生 0/31**。网络和 payload 有显式清理记录，helper exact-cleanup 与成功 marker 均缺失，不能宣称 helper/setup 全部清理通过；外部 setup EXE 按设计保留但后续步骤未执行。网络 artifact 为 0。 |
| P13 | [34bdef9 普通 CI 47809200487](https://github.com/Curry1112/open-remote/actions/runs/47809200487) | 准确 head `34bdef9446e0ad062e831760b1c5e17a28a588e3`，attempt 1，三个任务于北京时间 2026-12-07 19:29:03 全部成功。1481 行完整日志和最终 API 已核对：fresh TypeScript 108 PASS、relay 5 组及容器/服务清理、Windows 桌面 15、文件 5、安装态 16、生命周期 8 和 NSIS/上传通过；transfer Go 为 cached。完整依赖安装仍 8 项 moderate，生产 audit 为 0。应用、卸载器和安装器均未签名；桌面产物不含网络载荷，弹窗和媒体入口仍为受控 fixture。 |
| P14 | [34bdef9 网络 CI 47809200530](https://github.com/Curry1112/open-remote/actions/runs/47809200530) | 与 P13 同一准确 head，attempt 1，唯一任务在北京时间 2026-12-07 20:12:32 以失败结束，耗时 51m30s。3013 行全文与终态 API 已独立核对；notice 26、helper checkptr 159、Rust 精确 1、PE 2、network 15、未筛选 payload 271 PASS 和十一文件 setup 构建通过。helper **31 项全部运行，25 PASS、6 FAIL、0 SKIP**；失败项为 ordinary-helper-denied、wrong-server-pid、pipe-name-squatted、connect-cancel-drained、restricted-medium-no-create-instance、exact-cleanup。真实 restricted-medium 身份/往返、WRITE_DAC/WRITE_OWNER 拒绝、低完整性写入拒绝和 OWNER RIGHTS 检查通过，已越过 P12 初始化失败点。后续 setup step skipped，原生 **0/31**；网络 artifact 为 0。 |
| P15 | [6ff18b2 普通 CI 47868517168](https://github.com/Curry1112/open-remote/actions/runs/47868517168) | 准确 head `6ff18b21f643779fbcbbfe54ede2c806cce72723`，三个任务于北京时间 2026-12-08 00:44 完成并全部成功。fresh JavaScript 108 项、relay 容器文件传输 5 组、生产依赖审计 0 项；Windows 桌面/文件检查、NSIS 构建及安装态 16 项和生命周期 8 项通过。Windows ZIP artifact [16082376959](https://github.com/Curry1112/open-remote/actions/runs/47868517168/artifacts/16082376959) 为 127,828,190 字节，SHA256 `1cc18e34dc611fe61d5bb23504939e06b739568c3f2ee743c41aba452523a963`。安装器与应用未签名，artifact 不包含网络载荷；媒体入口仍为受控 fixture，不证明真实 Moonlight 串流、双端连接或跨省性能。 |
| P16 | [3007e5d0 普通 CI 47872842943](https://github.com/Curry1112/open-remote/actions/runs/47872842943) | 准确 head `3007e5d0d25db81623ebb1ed511ec4a00a5039d4`，三个任务于北京时间 2026-12-08 01:05 完成并全部成功。fresh JavaScript 108/108、relay 容器文件传输 5 组、生产依赖审计 0 项；Windows Electron 桌面 15 项、文件 5 组、NSIS 构建、安装态 16 项及安装生命周期 8 项通过，安装/卸载清理完成。Windows ZIP artifact [16083228110](https://github.com/Curry1112/open-remote/actions/runs/47872842943/artifacts/16083228110) 为 127,829,604 字节，GitHub SHA256 `bb489151d0c8e5e8e2d747a2a824728f7fcbc0af8049b6f15cceb03f9a1a832b`，保留至北京时间 2026-12-15 01:05。安装器与应用未签名，artifact 不包含网络载荷；该 CI 未启动 Moonlight，不证明真实串流、双端连接或跨省性能。同一准确 head 的 Network core 47872842921 随后成功完成，完整结果见 P18。 |
| P17 | [6ff18b2 网络 CI 47868517056](https://github.com/Curry1112/open-remote/actions/runs/47868517056) | 与 P15 同一准确 head，attempt 1，唯一任务于北京时间 2026-12-08 01:17:22 成功完成。3206 行全文、终态 API、源码树与精确名单已复核：notice 26、诊断 9、binding 3、helper checkptr 163、descriptor 1、Rust 精确 1（719 filtered）、两个 PE 门槛、network 15、未筛选 payload 275 PASS（十顶层 + 265 子例，含实际 ordinary-user）、helper 33 PASS（两顶层 + **31 个原生子例**）和 setup 71 PASS（三顶层 + 37 个纯输入子例 + **31 个原生子例**）全部通过，0 FAIL/SKIP。十一文件完整许可构建及自有进程、pipe、安装、账户、EXE、网络资源与哨兵清理有明确成功记录；网络 artifacts 为 0。原 P14 六个失败子例在此轮均 PASS；这不证明真实 UAC、桌面入网、peer 互通或媒体性能。 |
| P18 | [3007e5d0 网络 CI 47872842921](https://github.com/Curry1112/open-remote/actions/runs/47872842921) | 与 P16 同一准确 head `3007e5d0d25db81623ebb1ed511ec4a00a5039d4`，attempt 1，唯一任务于北京时间 2026-12-08 01:51:50 成功完成。3208 行全文、终态 API、源码树与精确名单已复核：notice 26、诊断 9、binding 3、helper checkptr 163、descriptor 1、Rust 精确 1（719 filtered）、两个 PE 门槛、network 15、未筛选 payload 275 PASS（十顶层 + 265 子例，含实际 ordinary-user）、helper 33 PASS（两顶层 + **31 个原生子例**）和 setup 71 PASS（三顶层 + 37 个纯输入子例 + **31 个原生子例**）全部通过，0 FAIL/SKIP。十一文件完整许可构建及自有网络、DLL fixture、2/2 注册表哨兵、payload/helper/setup 的账户、进程、pipe、安装与 EXE 清理有明确成功记录；网络 artifacts 为 0。仅覆盖该准确提交，后续本地媒体授权修复另记 P19，也不证明真实 UAC、应用入网、两端互通或媒体性能。 |
| P19 | 本片本地媒体会话授权与加密状态修复（本行仅记录本机结果） | Controller **13/13**、SecureStore **32/32**（含 25 个畸形输入子例）；完整 `npm test` 共 **147 项，146 PASS、0 FAIL、1 SKIP**。跳过项是既有 Windows 源文件符号链接测试，因当前环境缺少 Developer Mode/创建权限；`npm run typecheck`、`npm run build` 均 exit 0。新增六个控制器场景、前轮三个退出/停止及 end 挂起或 503 场景，以及 SecureStore 回归均先失败后通过。测试使用隔离临时 Fastify 服务、受控媒体进程与临时加密状态文件；没有实际 Moonlight 画面或跨省测试。P16–P18 的 CI 不覆盖本修复。 |
| P20 | 应用自有网络加入/退出，本机纯逻辑与源码审查 | 最终 `npm test` **211 项：210 PASS、0 FAIL、1 SKIP**，跳过项仍是既有 Windows 源文件 symlink 创建权限限制；`npm run typecheck`、`npm run build` exit 0。明确筛选的 Go 协议、策略、伪造 OS 行、清单与来源检查 **324 PASS（11 顶层＋313 子例）、0 FAIL/SKIP**；notice 纯文件检查 **31 PASS**，Go `./...` compile-only 和两份固定源补丁的正向 apply check 通过。独立审查覆盖 native helper 生命周期、实际 patched Rust 与跨层契约。尚无本批修改的 fresh hosted Rust/原生执行结果，既有 [6945f548 网络 CI](https://github.com/Curry1112/open-remote/actions/runs/47888108797) 也不覆盖本批改动。 |
| P21 | Cargo replay artifact 与已打包 payload 的构建校验 | `scripts/test-network-notices.ps1` **40 项 PASS**，含合成 Cargo JSON/文件 fixture：payload 哈希不同但固定 Cargo target 输出路径有效时接受；错误 manifest/target、相对路径、空文件、目录、重复 package/bin 和缺失 bin 均拒绝。Network core 诊断 **9 项 PASS**、指定 Go 协议/策略测试 PASS、两个 PowerShell 文件解析通过、`git diff --check` 通过。未运行 Cargo、原生 helper、TUN 或 setup。既有 [Network core CI 48074248097](https://github.com/Curry1112/open-remote/actions/runs/48074248097) 对诊断提交 `57144a1` 在 Windows job 开始前因 GitHub 账户付款/支出额度失败，job 没有任何 step 日志；因此既未验证诊断改动，也未验证本修复的 Windows builder。 |
| P25 | 公开仓库后的 Windows Network core hosted 验证 | [运行 48327000543](https://github.com/Curry1112/open-remote/actions/runs/48327000543)（提交 `f0ccc4b`）已成功启动 runner；固定源码恢复、Rust 工具链安装和 `Build controlled core and CLI` 通过。`Verify real TUN and owned process lifecycle` 在检查真实 TUN 适配器 IPv4/子网路由时失败（诊断标记 `wintun`），随后完成自有进程清理；后续 setup、helper、安装/卸载和上传步骤跳过，网络 artifact 为 **0**。这证明此前的付款/支出额度提示已不再阻止公开仓库使用 hosted runner，但本次仍未生成可下载的网络组件。 |
| P22 | 随包 Moonlight 控制端，本机测试、构建与静态打包检查 | 离线归档校验 **3 PASS**；TypeScript 测试 **221 项：220 PASS、0 FAIL、1 SKIP**，仍跳过既有 Windows 源文件 symlink 权限检查。`npm run typecheck`、`npm run build`、`npm run package:win` exit 0。官方 6.2.0 portable 包的 **286 个运行/声明文件**通过实际运行时校验器及打包前后逐字比较，ASAR 主进程绑定同一 manifest 摘要。首次真实资源检查发现 ZIP 空目录不符合运行时清单，先在构建中复现失败，再仅保留有文件的父目录；构建现在发布资源前调用同一运行时校验器。没有启动 Moonlight、安装器、helper 或网络核心；不覆盖安装生命周期、真实媒体或完整发行许可审计。 |
| P23 | 网络 setup artifact producer，本机纯文件与摘要检查 | 新增快照测试 **16 PASS**；`npm test` Node 部分合计 **19 PASS**，应用部分 **221 项：220 PASS、0 FAIL、1 SKIP**。staging 有效路径先因未实现失败，再实现并通过；原生输入绑定先因缺少检查失败，再因 setup 缺少持续读锁失败，新增真实检查和同句柄校验后 **12 PASS**，含 inert 文件实际拒绝写入/删除。既有 notices **40 PASS**、诊断 **9 PASS**，`npm run typecheck`、workflow YAML/上传门槛顺序和 `git diff --check` 通过。独立规格、质量审查通过。只处理 inert 临时文件、AST 和源码；未在个人电脑运行原生组件，也没有产生真实网络 setup artifact。新增 producer 必须待完整 hosted native/清理通过后才上传；桌面消费、签名、两节点和媒体仍未验收。 |
| P24 | Moonlight 官方源码归档与七份许可随包，本机离线检查和静态打包验收 | 新增源码读取检查 **7 PASS**，覆盖固定归档大小/摘要、许可唯一性/类型/大小/摘要、tar 范围和 gzip 解压上限。最终 `npm test` Node 部分 **26 PASS**，应用部分 **221 项：220 PASS、0 FAIL、1 既有 Windows symlink SKIP**；`npm run typecheck`、`npm run build`、`npm run package:win -- --publish never` exit 0。实际缓存源码归档、七份许可和六个 PAX 来源提交经独立规格审查核对；**293 个媒体文件**通过运行时验证器和打包前后逐字节比较，ASAR 主进程逐字节等于本轮构建并绑定当前 manifest 摘要。独立规格与质量审查无须修复项。没有运行 Moonlight、安装器、Electron 或原生网络组件；不覆盖新安装生命周期、真实媒体或全部外部依赖的源码/再分发闭合。 |

P20 的服务实现包含精确 SQLite v1→v2 迁移与两进程争用回归、受认证且不缓存的 bootstrap、generation CAS、严格递增 heartbeat，以及地址失效/变化时撤销旧会话、剪贴板和文件凭据。桌面只把动态地址放在运行态；固定 broker 仅经 framed stdin 接收材料，协议失败或 EOF 先撤销 ready，后等待有界清理。回归还覆盖取消发生在协议失败之后的清理期限，以及设备在远端被删除后保留账号登录并重新登记。旧配置和默认配置继续使用 external；现有 external PATCH/heartbeat 与受控串流测试保留。

P22 的本机未签名安装包 `release/Open Remote Setup 0.1.0.exe` 为 **159,410,106 字节**，SHA256 `df2f4d45441d7b6f381806113da1ce0850ac89c2d6740b4644e6392c4fb9104c`；媒体 manifest SHA256 为 `dd9f7cf77827a6416a7487d89d8c0aedf34359456065fff394df7872ea200d03`。静态检查使用 `release/win-unpacked`，没有执行安装器或应用。主机 Apollo/Sunshine、EasyTier/Tailscale 核心和驱动仍未随桌面包提供。随包 Moonlight 使用服务 origin 与账户隔离的 portable 配置，首次连接需另行配对；不导入现有客户端凭据。官方源码归档保存在忽略的构建暂存目录，未合并到仓库或随安装包交付；根许可证与来源记录不能代替完整对应源码及第三方再分发审计。

P24 后续构建已将官方原始 `MoonlightSrc-6.2.0.tar.gz` 随包交付，归档为 **2,059,493 字节**、SHA256 `217afac54e4f8734f3d97b32cb8c8b46b677e87f25b77c945343dd06f359e189`。七份许可保持原始字节，源码归档、许可及来源记录与客户端受同一 manifest 覆盖；新 manifest SHA256 为 `3a3ade9ce9e033ceb29a9ba183eb25ccccca05fd49d21cc790b5430d6cb6f79a`。本轮未签名安装包同路径为 **161,494,488 字节**、SHA256 `534cb82c5eb78dea139e3197c3f4bc0d453884bf6b7d64dcdb9d987a4c3f5df4`，以本轮静态 `release/win-unpacked` 检查为依据，未执行安装。原 P22 为历史产物，不以新摘要替换旧证据；Qt/FFmpeg/SDL/OpenSSL 等外部 Windows 库对应源码、构建配置、SDK 和专有运行时条款仍待单独闭合。Apollo 主机端的机器级服务/驱动及第二实例边界见[主机打包与共存合同](superpowers/specs/2026-12-09-apollo-host-packaging-contract.md)。

本批固定来源为 EasyTier `8428a89d2dabc94c97d370ec607c6ca142473626` 和 rust-tun `12378839e7985283df0e4fb536b7137230356db5`；补丁 SHA256 分别为 `93a5dcffe1840d21a296f855e1af05d9ddd7dfcf97d21e04b404b1aadb584e7d`、`dcf50176220d55351967e340012fb096b91390b4d831214d904b7d0b06ac04f9`。setup 来源与 inventory 已扩展为十二文件；桌面构建只增加 broker/locator 和 Go/x/sys 许可，不包含 EasyTier core/CLI/Wintun。上述摘要是源补丁摘要，不是经过原生执行验收的发行物摘要。

P21 修复 setup builder 的 Cargo replay 判据：`build-network-core.ps1` 已将实际复制进 payload 的 core/CLI 与 `build.json` 中的 SHA256 绑定；setup builder 再次运行 Cargo 只为收集已编译 package 的来源与许可材料，项目也明确不承诺跨构建逐字节复现。因此 replay executable 仍须来自唯一 EasyTier manifest、固定的 `target/x86_64-pc-windows-msvc/release` 输出路径，且保持完整 package ID、绝对路径、非空普通文件、唯一 core/CLI 与完整 build-finished 检查，但不再要求字节哈希等于 payload。payload 自身的 `build.json` 哈希校验未变。该边界由 P21 的内存/临时文件 fixture 覆盖；P25 已在公开仓库的 Windows hosted runner 上实际执行，但在真实 TUN/路由验收阶段失败，未进入 setup builder。

P25 的单节点检查在 TUN 地址与路由处失败，后续 P27 已通过该步骤。双节点验收需要两个独立 Windows 系统和双方可达的专用 relay。环境要求及正确 DHCP 顺序见[双节点验收前置条件](superpowers/plans/2026-12-08-owned-network-acceptance-prerequisites.md)。真实 UAC、双节点 DHCP/数据、音频键鼠及跨省性能均未验收。

P19 在配对或串流启动前，先持久保存 `{serverUrl,userId,sessionId}` 使用记录；保存失败不启动媒体进程，同一运行中的活动会话仍可从配对继续串流。串流退出、手动停止、管理同步失效或重新打开 Controller 后，本地拒绝复用遗留批准；显式重新申请只重试结束准确旧 ID，服务明确返回该 ID 非 approved 后才清除此服务/账户的记录，不批量结束其他控制端会话。回归覆盖 end 失败后重开、保存失败后重试、未正常 shutdown 的重建、服务/账户隔离与注销再登录、旧退出回调不影响新 ID、保存期间撤权及同步失败恢复。SecureStore 验证旧格式缺字段默认为空列表、畸形字段拒绝且保留原文件、加密写入后重开往返。不承诺电源故障下的 fsync 持久性、追溯旧版本未记录的历史，或应用崩溃后自动终止已脱离的 Moonlight；本片未新增原生守护。

P17 实际 checkout 为 merge `6765e979185ba9a24af937c38b764678ea507bbb`，与准确 head `6ff18b21f643779fbcbbfe54ede2c806cce72723` 同树 `6b917f1190b04382658bc64f9dfcf52ff9989bb5`。完整文本日志 SHA256 为 `e21bec6d4573a4c0d21308e038ef39345b7bfc7bb9a7462df7a7d0115c1f1d83`；当轮实际 helper SHA256 为 `ab9574ceb36993a614c68ed97e6cb05003955a22c6e401eeb8e03d31f834bcc1`，setup 为 `26851e4ff4c414eb02b5352aa268907d706b9dd35d1d22cf3f10645e710809db`。这些是日志与构建摘要，未下载二进制重算。P17 与 P16/P18 的提交之间仅有本页文档改动；两次网络运行各有独立终态证据。

P18 实际 checkout 为 merge `4b4ce32bad4e9d2be3981cfd2861ab0272bf9acc`，与准确 head `3007e5d0d25db81623ebb1ed511ec4a00a5039d4` 同树 `b30bc6b42c25dcb6734b6e2beb6c4346f92cd666`。完整文本日志 SHA256 为 `08715a8c478e9ed466641997fd80f68c909009965f18fa3cad578cb16e6ec1bd`；当轮实际 helper SHA256 为 `2536144f75fe625614ba9a32682494d6d203c7863382a4f74e0dbfea9dc8a323`，setup 为 `76bfb039f94dbcb6033bab39955694a50d5c45993aa4d436cfbacee5e9b65713`。这些是本轮日志与构建摘要，未下载二进制重算，不以 P17 的字节摘要代替。

P9/P10 的实际 checkout 均为 merge `3fe93c3e9fcddb2069c9f86213e873db1f09d612`，与准确 head 的完整 tree 同为 `bf3f2bcd22cbb03a4f7919ce18ac0dee744da7a9`；已核对 API、全部任务日志及精确测试名单。保存的网络全文日志共 2411 行，SHA256 `88102ad0e4447c389d2bf3df18c699ba8f0651e0d8fb63b11649c516f35c5bdc`，这是文本日志摘要，不是二进制摘要。两轮只建立 helper 实施前的成功基线，不证明本片新增 helper 代码通过。

P11/P12 实际 checkout 均为 merge `7414c61e0bebf30c482f3be087ec8c0f233af141`，与准确 head 同树 `cdf9bcf43d7f885833274e5794dd86411375fa0c`。P12 文本日志 SHA256 为 `61c152416e38346668af40478acbd170bccbaee3bc0b8aa7e9739712f35fd1dd`；当次实际构建并核对的 helper SHA256 为 `67416363380f6dba903c2a946ab4c393c61aa41735419830366bb9742239c7dd`，setup 为 `e114adcc82baa15515f8d12461d23446f5060a3d0a3818cc9cebe1616186bf5d`。这些构建摘要不代表原生验收或发行成功。

P13/P14 实际 checkout 均为 merge `ac795b51596f2a4734a3fffb62437d45d1e32b4c`，与准确 head 同树 `df75217cdbd8e14d00571b45f41e7c1d1adef53f`。P14 文本日志 SHA256 为 `e2810c965409c4b8269a42c92b97959cdf122a902481ec73355e04f531bc099f`；当次 helper SHA256 为 `d60f5b2e7eb5c5e66b7e549f3d155944c3d84b0255b4f47739e1da44cabf663c`，setup 为 `f317181795dd0449f56c001d0c2f2b903f33704a6ca9d7037296439ab5be4622`。helper 的 exact-cleanup 实际失败，普通 helper 拒绝子例另有两条终止失败；不能宣称所有进程、句柄、管道和安装清理成功。脚本没有输出 helper 清理成功 marker；其账户/测试 EXE/staging helper 的 finally 路径只能依据源码推导，外部 setup EXE 按设计保留且下一步跳过，不能声称已删除。wrong-server-pid 未打印实际错误，create-instance 断言未打印回复，二者只能证明未满足预期拒绝/分类，不能据日志措辞断言越权成功。

H1–H3 是本机私有证据，不随仓库分发。本页仅保存匿名汇总，不收入原始日志、账户身份、凭据、配对证书、分享码或实际网络端点。设备统一称为“被控主机”“笔记本控制端”“平板控制端”；对应设备由本机证据持有者另行识别。

历史核验只读现有证据；开发验证仅启动隔离测试服务和本程序持有的辅助进程。**不得为完成验收改动原有网络**：不切换 Tailscale 控制面，不更改既有 EasyTier 网络名或密钥、DNS、路由、虚拟网卡和防火墙，不重启或升级既有 Apollo，也不安装、替换或卸载显示驱动。新增网络或部署必须独立规划并由用户明确选择。

## 既有环境支持的结论

| 项目 | 可支持的证据 | 不能据此证明 |
| --- | --- | --- |
| Apollo 实际硬件编码 | H1 中的已执行诊断确认 Apollo **0.4.6** 与 NVIDIA RTX 5070；运行日志出现 HEVC NVENC 编码器创建。H3 同时存在真实驱动编码会话统计，支持“主机实际进行过硬件编码”，不只是配置了编码器。 | 每次连接都能成功编码、长期稳定、所有客户端兼容，或新产品已经启动过这条媒体链路。编码器创建本身也不能证明客户端收到完整画面。 |
| Apollo/Moonlight 历史短时会话 | H1 的主机日志记录了 Moonlight 客户端成功连接、1080p 模式及编码器启动。另一次请求 1080p/165 FPS 的连接使用 libx264，约 48 秒后断开，主机日志记录 3,416 个 P 帧；同一份网络快照列出 EasyTier `p2p`/`udp` 直连、约 6.66 ms peer estimate、0% loss，路由路径约 2 ms。其他短时连接伴随 UDP socket 接收错误。它支持“当时主机端实际接到串流请求并产生编码帧”，也表明会话存在不稳定记录。 | 165 FPS 是请求值，不是客户端实测帧率。没有客户端接收/解码/渲染统计，不能证明客户端看到了完整画面、实际帧率、交互延迟或稳定性；日志没有把每次会话与地理位置或 ISP 绑定，不能据此判定异地或跨省。 |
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

以下为 2026-12-08 的开发状态。“通过”严格限定在该行的范围内，不扩展为未测设备或线路的结论。

| 验收项 | 当前结果 | 已覆盖与后续边界 |
| --- | --- | --- |
| 管理服务、核心、控制器与文件适配器自动测试 | **P19 本机 146 通过、0 失败、1 跳过；历史 Linux CI 108/108** | P19 完整本地测试共 147 项，包含 Controller 13/13 与 SecureStore 32/32；保留账户/设备权限、分享、审批、剪贴板、文件、持久化、应用名称、数据库保护与目录恢复检查。Windows 因缺少 Developer Mode/创建权限跳过既有源文件符号链接测试，接收 junction 拒绝检查已通过。历史 Linux CI 无失败或跳过，但不覆盖 P19 修复；受控媒体进程不等于视频传输。 |
| SQLite 版本、结构和拒绝保护 | **本机及 Linux CI 通过，20 项** | 新库/内存库版本 1、原始结构逐表数据保留、SQLite 统计和外键约束、不兼容版本与表/列/索引/触发器/视图/约束拒绝。重复拒绝前后逐字比较主库及只读版本/结构。另以独立子进程留下真实热回滚日志，确认只读失败且主库和日志字节不变；不承诺防止外部文件替换或所有 WAL/SHM 记账。 |
| 停服目录备份与隔离恢复 | **本机及 Linux CI 通过，1 项完整服务检查** | 真实 SQLite 完整目录依次复制到备份和独立恢复目录；固定时钟下核对全部账户身份、设备/会话列表与审计、有效及已注销令牌、设备心跳、密码登录、授权和已消费/未消费分享码。恢复前已存在的未领取剪贴板和待接收文件消失，旧 ID 返回 404，文件功能仍启用。未验收 Docker 卷权限、在线备份或真实部署灾难恢复。 |
| Go 辅助程序与许可生成 | **通过** | `npm run test:engine` 与 `go vet`，涵盖输入/文件系统/实际清单、固定 relay、禁用 Tailcat、阻塞 stdin 与取消、relay 监听器及挂起连接清理；构建枚举实际编译的 28 个外部模块和 Go 标准库，并保留包内声明及 EFF 嵌入词表的 CC BY 4.0/署名。上游解析清单时的内存分配仍有限制，见文件传输说明。 |
| 真实文件辅助程序、私有 IPv4 relay 与管理会话 | **通过，5 组检查** | `npm run smoke:files` 实际运行固定 croc 辅助程序、私有本机 relay、真实管理服务与两端 Controller，双向传输 2 MiB 中文文件名二进制和空文件；验证 SHA-256、同名保护/暂存清理、等待中取消、撤权停止和敏感内容不进入界面状态。只覆盖本机回环，不代表异地吞吐。 |
| TypeScript 类型检查 | **通过** | `npm run typecheck`；不替代运行和设备验证。 |
| 服务与桌面生产构建 | **通过** | `npm run build` 生成管理服务、Electron 主进程/preload 和 renderer；构建成功不证明上游组件可用。 |
| Renderer 交互回归 | **通过，桥接 mock** | 覆盖批准前禁止配对/串流、显式配对/开始/停止、临时 PIN 展示、应用列表、20 Mbps 默认设置保存、草稿保留、远程 HTTPS 校验、未知路径/离线状态，以及自有设备移除的取消与确认。生产界面没有用这些 fixture 冒充在线设备。 |
| 真实 Electron UI、系统剪贴板、文件与本地凭据保护 | **P26 Windows CI 开发态 17 项、安装态 18 项通过。本机完整轮次未通过** | P3–P5 覆盖注册/审批、真实系统剪贴板与文件收发、20 Mbps、Windows `safeStorage`、重启/删除/排队退出及 2 项应用选择检查。P5 在已安装 EXE 重复全部检查，另断言打包态、默认用户数据和资源路径，实际执行随包文件 helper。本机多次出现 `clipboard.writeText` 完成后立即 `readText` 得到空串，在新 UI 检查之前失败；一次通过剪贴板及新 UI 后在清理等待超时，现已按既有轮询周期调整该等待。本机失败仍保留，未用重试或修改生产剪贴板逻辑掩盖；独立 Windows CI 完整通过不等于已查明本机偶发现象的原因。原生弹窗仍使用受控返回值，内容实际读写；测试恢复 Electron 可枚举的原剪贴板格式，系统未暴露的专有格式无法保证恢复。 |
| 本轮 Electron 应用选择与文件定向检查 | **通过，12 项，不含系统剪贴板** | 从当前完整脚本机械派生忽略目录下的 `local/smoke-apps-isolated.ts`，仅移除系统剪贴板段并调整 relay 导入路径；保留生产界面、真实管理服务/IPC、文件收发、Windows `safeStorage`、重启/删除/排队退出。新检查用不执行的空 `.exe` 与受控 `listApps`，覆盖精确 `Virtual Display`、带空格名称的真实设置保存、相似名称、不含、空列表及失败后清除旧结果；截图已核对。没有启动真实 Moonlight，不证明主机虚拟屏或物理屏隐私已可用。 |
| 剪贴板授权竞态独立复核 | **通过，8 项定向检查** | 使用内存 SQLite/Fastify inject：正文解析前拒绝不相关身份，异步解析期间用户令牌到期/设备删除/撤权后不可继续发送或领取，并发领取恰好一次成功，元数据/审计不含正文。属于代码安全检查，不是双端/公网验收。 |
| npm 依赖审计 | **生产依赖 0 项已知漏洞** | `npm audit --omit=dev` 通过；完整安装审计仍有 8 项 moderate，位于打包工具的开发依赖链。审计只覆盖数据库中已知的 npm 通告，不代表全部运行时或上游组件安全验证。 |
| Windows x64 NSIS 构建与安装资源 | **P5 Windows CI 通过，0.1.0 开发版** | 实际安装当次构建的 NSIS，核对 EXE、卸载器、ASAR、Electron/Chromium 声明非空；项目许可、第三方声明、React/React DOM/Scheduler 许可、helper 及其声明共 7 组安装文件与当次源码/构建资源逐字一致，两个快捷方式目标及精确当前用户注册项符合预期，未创建对应全局注册项。安装态实际运行 UI 和随包 helper 后才上传。产物未签名，本机旧安装包未重建或运行；这不是完整依赖/驱动发行审计。 |
| Linux 服务容器 | **通过，GitHub CI 实际构建与启动** | 固定 Node 镜像、多阶段构建及生产依赖裁剪后，以 `node` 用户运行；宿主 loopback 映射的 `/health` 返回成功，清理前记录容器状态和启动日志。检查为启动设置重试与时间上限；没有因此验收 Caddy/TLS、持久卷恢复、公网部署或媒体中继。 |
| 受控 EasyTier 核心构建与真实 TUN | **P17 托管 Windows VM 实际通过，network 15 项；P8/P10 保留为历史基线** | 固定 `v2.6.4` 来源的实际 core/CLI 普通及延迟导入均无 Packet/wpcap。P17 保留原三轮真实 TUN（第三轮禁 RPC）、两项 sibling DLL 正控制及两项 CWD/PATH DLL 负测；不能将 15 个汇总检查写成 15 次 TUN 创建。自有资源、两种注册表哨兵和 DLL fixture 精确清理通过，无关状态保留。脚本只允许一次性 hosted Windows VM；本机未运行核心，网络载荷未进桌面包或上传。本轮不证明应用入网、真实 peer、优雅关闭或目标驱动共存。 |
| 受控核心显式关闭本地 API RPC | **`4af45f5` 托管 Windows VM 实际通过，10 项** | [五路径补丁](superpowers/specs/2026-12-07-network-no-rpc-design.md)新增默认 `false`、无环境变量别名的 `--disable-rpc`。[实际 CI](https://github.com/Curry1112/open-remote/actions/runs/47702195572) 的精确 clap 测试为 1 passed、0 failed，两 PE 普通及延迟导入门槛通过；系统报告 `network-core, passed=10`，保留两轮 RPC，第三轮真实 TUN/IP/路由、存活 PID 在系统快照前后所有地址/端口无 TCP Listen；三轮强制终止清理、无关配置与哨兵保护均通过。本机仅解析/补丁往返/纯输入及环境拒绝检查，不运行 Cargo/core/CLI。实际当轮摘要和后续提交结果见[PR 记录](https://github.com/Curry1112/open-remote/pull/1)，不覆盖 P8。config-server 和 Magic DNS RPC 仍需由后续 helper 单独禁止。 |
| 固定机器路径的网络载荷只读校验 | **P17 未筛选 payload 十个顶层、265 子例全部通过** | P17 重新编译并用 `-test.count=1` 未筛选执行，共 275 个 PASS，含实际文件、ordinary-user 和账户/测试 EXE 清理。原生覆盖真实权限、普通用户读及写/创建/替换/重命名/删除/WRITE_DAC 拒绝、大小写/Unicode 名称、共享锁与精确清理。d940eef 首次通过及 P10 七顶层基线保留；早期 aada41c 的 fixture 失败和 d19bcfa 的 SetSecurityInfo status 5 不因后续成功消失。只验收[固定路径只读校验器](superpowers/specs/2026-12-07-protected-payload-verifier-design.md)，不证明执行授权、数字签名或应用入网。 |
| 固定载荷安装、回滚与卸载 | **P17 十一文件完整构建及 31/31 原生子例通过** | [安装设计](superpowers/specs/2026-12-07-protected-network-setup-design.md)限定已提升的独立 setup、内嵌固定摘要、创建时即受保护的对象和同句柄精确删除，不接管任何已有目录。P17 完整许可构建后实际通过三顶层、37 纯输入 + 31 原生子例，共 71 PASS、0 FAIL/SKIP；新增 helper 缺失/损坏卸载拒绝也逐名通过，账户、测试 EXE 和外部 setup EXE 实际删除。P10 十文件 29 项通过与 P14 十一文件原生 0/31 保留为历史。早期许可遗漏、补丁摘要不一致及 assets 链接扫描失败仍见历史记录与[PR](https://github.com/Curry1112/open-remote/pull/1)，不能用成功覆盖其实际未跑项。 |
| 网络核心子进程默认 DLL 搜索 | **P10 的真实 sibling DLL 正控制及 CWD/PATH 两项负测通过** | [设计](superpowers/specs/2026-12-07-child-dll-search-design.md)在同步入口、创建 Tokio runtime 前要求 Windows 策略成功，默认目录限程序目录与 System32。P10 保留原三轮 TUN，CWD-only/PATH-only 各先用 sibling DLL 完成实际 TUN 正控制，再在同一环境仅移除 sibling DLL，核对确切实例拒绝回退及自有网卡/IP/路由/监听消失、无关状态保留。原七路径补丁、三处摘要绑定及本机纯输入/compile-only 记录保留；本机未执行核心。该策略不验证摘要，不约束 main 前的初始导入、已加载模块、显式 DLL 路径或 WinDivert 驱动。 |
| 一次性受保护 helper bootstrap | **P17 原生 31/31 全部通过，0 FAIL/SKIP** | [规格](superpowers/specs/2026-12-07-helper-bootstrap-design.md)限定固定 `probe-v1` / 四参数 `hello-v1`、无 stdin 输入、broker 原始创建 FILETIME 与同一存活句柄绑定、双向真实进程身份、窄 ACL/OWNER_RIGHTS/medium 管道、10/10/5 秒预算及实际零退出后成功。P17 逐名核对所有必跑子例，含创建时间不匹配、restricted-medium 往返/权限、low 写入拒绝、抢占/错误 PID/超时、取消收回和精确清理；setup 同轮绑定 helper 字节和完整来源。自有进程、pipe、安装、账户、staging helper 与测试 EXE 明确清理成功，外部 setup 保留至后一步核对并删除。P12/P14 的失败保留，不能外推为真实 UAC/linked-token、签名发行或应用入网已通过。 |
| 新产品真实双端媒体链路 | **尚未验收** | 需在两台设备经新 UI 完成授权、PIN 配对、应用查询、真实 Moonlight 启停、画面、音频、键鼠，以及拒绝、撤销、掉线和退出后的行为。 |
| 现有虚拟显示应用、隐私与恢复 | **应用入口通过受控检查；实机尚未验收** | 复用最近列表中的精确 `Virtual Display`，不安装驱动或写 Apollo 管理配置。须现场确认实际采集目标，以及正常结束、撤销、断网、进程异常后的显示恢复；虚拟显示不等于物理屏隐私。详见[双端串流与虚拟显示验收](streaming-acceptance.md)。 |
| 新产品跨省/跨运营商链路 | **尚未验收** | 需记录真实 direct/relay、两端上下行、RTT、抖动、丢包及客户端统计，按目标画质连续运行；历史近距离直连不提供此结论。 |
| 新设备在应用内加入组网 | **P27 单节点通过，双节点待验收** | P20 覆盖服务代次、状态失效与客户端逻辑。P27 的原生加入测试覆盖受保护组件定位、授权前取消、无对端时等待与退出、Job 归属和状态写入。双 Windows DHCP 收敛、双向数据可达、直连与中继切换及真实 UAC 仍需独立环境。默认 external，保留现有网络。 |
| 私有中继及控制面部署 | **尚未验收** | 候选 Compose 配置的静态检查不等于部署。需验证真实 TLS、注册/授权、两段中继吞吐、故障恢复、流量成本及备份恢复，且不替换既有网络。 |
| 按用户安装、同版本覆盖、卸载与重装 | **P5 托管 Windows runner 实际通过，8 项** | 测前默认 Open Remote 数据、快捷方式及精确注册项均不存在，在含空格的专用目录静默安装；完成安装态 16 项后，离线重开、同版本覆盖、卸载保留 `state.bin`、重装重开及最终卸载均实际执行。逐字保留加密状态，通过已安装进程的 `safeStorage`、UI 和真实 IPC 核对身份/凭据/配置可读。离线读取不证明服务器令牌仍有效；普通卸载保留 AppData 与可能的 NSIS 缓存。 |
| 登录自启、跨版本升级/回退及既有驱动共存 | **尚未验收** | 同版本覆盖不能代替跨版本迁移或回退；仍需目标 Windows 用户会话、登录自启，以及既有 Apollo、网卡、显示驱动和网络配置共存检查。安装器不包含上游组件，不能据本轮推定它们已安装或可用。 |

本片本机明确筛选的八个纯输入 suite 在普通及 `checkptr=2` 检查下各得到 251 个 PASS 记录，0 FAIL/SKIP；normal/tagged `go vet`、两份测试 EXE 与 helper/setup CLI 的 compile-only 均通过，四个网络脚本的 AST 和普通环境立即拒绝检查通过。检查使用缓存的固定 Go 1.27.4 并关闭模块网络访问；tagged embed 是忽略目录中的十一份明确 marker mock，inventory 刻意无效。生成的检查 EXE 从未执行且已删除，这些结果不代表原生执行通过，也没有本片真实 helper/setup 发行物。

P12 失败后的源码核对确认：`CreateRestrictedToken` 生成的 handle 保留源 handle 的访问权限，fixture 原先只请求 QUERY/DUPLICATE，缺少设置完整性级别所需的 ADJUST_DEFAULT，以及 Go `CreateProcessAsUser` 所需的 ASSIGN_PRIMARY。`34bdef9` 仅在共享测试函数补齐这两项，不改生产权限、结构布局或 mandatory medium/low 身份检查。旧日志未返回 Win32 错误码，不能宣称观测到某个具体数值。修复后 checkptr 八套纯测试为 251 PASS、0 FAIL/SKIP，tagged vet 和 tagged test-c 通过；P14 实际越过该失败点，但仍有上述六项原生失败。

P14 后的诊断改动仅限三个测试文件：私有 fixture 回复携带 joined error 中首个 `syscall.Errno`（0 不代表成功），control EOF 等到 `command.Wait` 完成后才输出各最多 2048 rune 的受控 stdout/stderr，失败断言打印实际错误/回复及进程等待状态，wrong-server 测试保留并记录服务端失败。生产协议、ACL、权限、拒绝断言、阶段期限和 31/31 门槛不变。当时本机固定缓存 Go、禁用模块网络访问，八套 checkptr 纯测试为 251 PASS、0 FAIL/SKIP，tagged vet 和 test-c 通过；生成 EXE 未运行且已删除。诊断改动本身未宣称六项失败已修复；后续 P17 才取得完整原生成功证据。

`67a06ec` 的[网络 CI 47820125267](https://github.com/Curry1112/open-remote/actions/runs/47820125267)实际失败：完整 2329 行日志及终态 API 确认 core/CLI 构建、Rust 精确 1 项和两个 PE 门槛通过，网络 smoke 只记录 PATH-only sibling-DLL 正控制期间的检查标签与脚本退出码 1；没有底层异常、核心退出码或最终检查 JSON。该步约 19.15 秒，标签也可能来自系统查询或后续检查异常，不能定为 30 秒等待超时或 TUN/IP/路由缺失。payload、setup 构建、helper 和 setup 全部跳过，后两者各为 0/31、31 项 NOTRUN；没有取得原六项 helper 故障的新诊断，也没有明确的自有网络清理成功记录。actual merge `7450bfce7fc898e2488a19e5eb254a1458bddbff` 与准确 head 同树 `62c5dec32dbccb63b47477fa745f50b8216b28e5`，artifacts 为 0。同 head 的[普通 CI 47820125258](https://github.com/Curry1112/open-remote/actions/runs/47820125258)三任务成功，fresh JavaScript 108/108，Windows 开发态 15、安装态 16、文件 5、生命周期 8；这些结果不能代替跳过的网络原生检查。

网络 smoke 保留固定断言/超时/异常分类、异常类型、HRESULT、可用的 Win32 数值码及源码行号；probe 在 finally 前记录原阶段，避免清理再失败时丢失首个断言。停止进程时记录终止前是否存活、退出后的固定输出标记及完成记录，失败时输出已完成检查和成功返回的哨兵删除调用数量。原始异常消息、查询目标、源码文本和 core stdout/stderr 均不输出。本机 AST 提取及内存 fixture 的 9 项回归通过，包含原断言与清理双失败、已有进程等待失败和敏感输出抑制；新增诊断缺失及原阶段丢失均先观察到失败后修复。原有断言、30 秒等待、进程参数和完整 helper/setup 门槛未改，普通本机仍在宿主检查立即拒绝。该诊断切片只补证据；后续 P17 的实际执行与完整通过结果单独记录，不能由诊断代码本身推定。

helper 切片的 payload smoke 必须继续以 `-test.v -test.count=1` 未筛选执行，逐项要求十个顶层测试 `TestFixtureDescriptor`、`TestPatchBindings`、`TestManifest`、`TestInstalledFixture`、`TestDescriptorPolicy`、`TestSetupInventory`、`TestSetupStreamRecords`、`TestHelperProtocol`、`TestHelperIdentity`、`TestHelperPipePolicy`，并要求 `TestInstalledFixture/ordinary-user` 实际 PASS。helper/setup 的 31 项均按[计划中的精确全名](superpowers/plans/2026-12-07-helper-bootstrap.md)核对，不能仅凭数量或 overall PASS。工作流顺序为 setup build → helper smoke → setup smoke，helper smoke 保留外部 setup 供最后一项核对摘要并删除。

本片尚无真实 UAC 同意/取消、同意等待期间用户退出、替代管理员账户明确拒绝或真实 linked-token 路径的验收。P17 已通过的 hosted high/high 正测与显式构造的 restricted-medium/low token 权限检查不能替代这些项目，也不代表可信签名发行、无人值守、两端网络互通或跨省媒体性能。本片的本机网络检查仍只允许明确筛选的纯输入、vet/compile-only、脚本 AST 和普通环境立即拒绝，不执行 helper/setup/core EXE 或调用 `OpenInstalled` / `Install` / `Uninstall`。

可重复的本地代码检查入口为 `npm test`、`npm run test:engine`、`npm run typecheck`、`npm run build`、`npm run smoke:files`；Windows 另运行 `npm run smoke:desktop` 和 `npm run package:win`。GitHub CI 在 Linux 重复代码检查、构建、生产依赖审计，并将真实文件烟测指向新构建的 relay 容器；Windows 重复 Electron/文件烟测和 NSIS 构建，再以 `npm run smoke:installer` 实际安装、启动、卸载与重装，通过后才上传，artifact 保留 7 天。安装验收仅允许一次性 GitHub 托管 Windows runner；本机已验证脚本在任何安装或应用启动前拒绝普通开发机，不在当前主机试装。测试总数和发行物应随最终提交重新核对，不以历史通过状态覆盖后续变更。

上一轮本机安装包 `release/Open Remote Setup 0.1.0.exe` 为 **128,776,529 字节**，SHA256 为 `e589f7bacc3b41054354aad13d86422dabd5562bc7065965b1c76342c29e8ac2`。该指纹仅对应本机产物；CI 安装包独立构建，不以此指纹代替其校验。本机辅助程序 SHA256 为 `79d887edbefcde1f779b82163ce286dd267e55c4edbf04ff44b71725e9ed1a4e`；核对清单在忽略的 `local/release-verification.json`。

验收代码提交 `5ec88d2` 的 [Windows artifact](https://github.com/Curry1112/open-remote/actions/runs/47684784468/artifacts/16002522558) 已上传，ZIP 为 **127,826,813 字节**，SHA256 为 `d8d4d7ec72b785243430a687de5dc571151f3878caa4a732eadc9c1e474a3b4b`；保留 7 天，至北京时间 **2026-12-14 02:29:58**。摘要来自上传日志并与 GitHub API 核对，未在本机下载重算；它对应 artifact ZIP，不是安装包 EXE。该轮实际安装验收范围见 P5，后续文档提交的最新检查与产物以 [PR 检查](https://github.com/Curry1112/open-remote/pull/1/checks)为准。

P9 准确 head 99ff 的 [Windows artifact 16047476716](https://github.com/Curry1112/open-remote/actions/runs/47790494236/artifacts/16047476716) 为 **127,828,177 字节**，ZIP SHA256 `caa2bf9455ef0af2e1e8125388234c8e10f3880c4bfcc314c4f0a66e7b992e12`，保留至北京时间 **2026-12-14 17:37:47**。上传日志与 API 一致，未下载重算，也没有内层安装包 EXE 摘要；不能将 ZIP 摘要标为 EXE 摘要。该桌面包未签名且不含网络载荷，安装态 16 项为既有 15 项加打包资源/默认数据路径检查，不是 16 种新增场景。完整 npm 安装仍报告 8 项 moderate，只有生产依赖审计为 0。

P8 网络核心 manifest 如下，仅对应该次实际构建，不宣称跨 runner 构建字节相同。上游 commit 为 `8428a89d2dabc94c97d370ec607c6ca142473626`；Wintun 字节与有效 WireGuard LLC 签名门槛已通过。完整编译步骤 24 分 14 秒，真实 TUN 检查 11 秒，job 共 25 分钟；网络载荷未上传。

| 对象 | 当次 SHA256 |
| --- | --- |
| Windows 补丁 | `e0330f59b349c83721c5201fd5ddd4ba4acee386a8e8c08e803c12da841733f1` |
| protoc v33.1 win64 ZIP | `d7a207fb6eec0e4b1b6613be3b7d11905375b6fd1147a071116eb8e9f24ac53b` |
| `easytier-core.exe` | `e70c0ab535443f88183be5a2a98aa336802fccfcbba8aa73aa3a76abaf94f70a` |
| `easytier-cli.exe` | `f11dc82afbba512058a0906099cfcb20103770e48d79e101628b330bbc789bd0` |
| `wintun.dll` | `e5da8447dc2c320edc0fc52fa01885c103de8c118481f683643cacc3220dafce` |

P10 的 99ff 当次产物摘要如下，与上面的 P8 历史字节分开记录；上游和 protoc 固定来源未变。这些是 hosted 构建/日志中的实际摘要，未下载二进制重算。setup 随成功 smoke 核对未变后删除，网络 run 没有上传 artifact；不得作为本片十一文件 helper 产物摘要使用。

| P10 对象 | 当次 SHA256 |
| --- | --- |
| Windows 补丁 | `284e1600846d293c932bb32364eaa21d00c53fe1de4e3cf0bdf55e8cabad9098` |
| `easytier-core.exe` | `ebcdae21c7bb1cfad9d5be2c2628f67690d296ffce117dddf68ce5071a3803bf` |
| `easytier-cli.exe` | `f4df29c1883126e9b2ccc5a866db918e5cdac9ac2dd80c5743fc72c48ed8a775` |
| `wintun.dll` | `e5da8447dc2c320edc0fc52fa01885c103de8c118481f683643cacc3220dafce` |
| 十文件 `network-setup.exe` | `55b7ecedfe9dcbe9563419c31983b1d4788151311532ccb97f307c5df8834264` |

P10 的 notice 26 项属于解析/文件系统/metadata 来源边界检查，其中新增 11 个 assets 场景使用替代的链接/reparse metadata，不能记为 26 次原生重解析点攻击。实际 production notice builder 另已完成完整材料收集和二进制绑定，但仍不证明最终法律许可关系、资源链接闭包或逐字可复现发行。

## 后续真实双端记录要求

正式验收应按机器角色记录两端系统、GPU/解码能力、上游实际版本、网络类型及请求画质；至少区分主机采集/编码、网络传输、客户端接收/解码/渲染和操作到画面的延迟。先完成同局域网基线，再验证目标异地线路和必要的中继，不能用 ping、主机编码 FPS、设备在线或公共节点在线替代这些项目。

撤销也有三个独立边界：Open Remote 的账户/会话授权、Apollo / Sunshine 的既有配对证书，以及组网 ACL/防火墙。本产品停止自己启动的 Moonlight 进程，不等于清除了外部客户端已有证书。彻底撤销必须另行验证上游取消配对及网络访问限制，详见[架构与授权边界](architecture.md)和[后续验收清单](roadmap.md)。
