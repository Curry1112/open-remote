# 架构与整合边界

状态：2026-12-08，已实现管理服务、Windows Electron 入口、手动文本和单文件传输，Windows x64 安装包已有一次性 runner 的安装、同版本覆盖、卸载保留数据和重装证据。应用自有网络的服务代次、加入/退出 IPC、broker/helper 与 create-only TUN 源码已接通，纯逻辑检查与原生验收分别记录在[验证记录](validation.md)；此前 helper bootstrap 与 setup 的成功不能代替本次 join 验收。真实双端媒体链路、跨版本升级/回退、登录自启和公网 TLS/中继部署尚未验收。目标系统与 GPU 兼容性仍须按实际使用的上游发行验证。

## 组件分工

| 层 | 当前职责 | 实现位置 |
| --- | --- | --- |
| 管理 API | 账户、设备凭据、分享授权、心跳、会话状态与审计；SQLite 持久化。 | `apps/server` |
| 桌面主进程 | 访问管理 API、保存加密状态、受控调用本机组件、处理托盘和通知。 | `apps/desktop/src` |
| 桌面界面 | 设备、审批、设置、组件/网络诊断和审计；经 preload 白名单调用主进程。 | `apps/desktop/renderer` |
| 公共适配层 | 配置与地址校验、Moonlight 参数、EasyTier/Tailscale 状态解析、加密存储接口。 | `packages/core` |
| 文件辅助程序 | 固定 croc 库，核对实际清单后传输单文件；本机适配器负责快照、摘要、取消和不覆盖保存。 | `engines/transfer`、`apps/desktop/src/file-engine.ts` |
| 网络载荷与安装工具 | 固定机器目录校验、独立 setup、已认证 broker/helper、自有 Job 与真实 LUID 状态投影；新 join 路径的验证范围单独记录。 | `engines/network` |
| 控制端媒体 | Windows 桌面构建固定版本的官方 Moonlight Qt 6.2.0 portable 客户端；Open Remote 只调用它的 CLI，画面由它自己的窗口显示。 | 经验证的 `apps/desktop/engines/media` 资源 |
| 主机端媒体 | Apollo / Sunshine 负责采集、编码、音频和输入。 | 桌面包内置 Apollo 0.4.6 安装器，安装后由本机进程提供；也可选择外部进程 |
| 外部网络 | 复用 EasyTier / Tailscale；可选私有 EasyTier 中继或 Headscale 控制面。 | 已有实例与 `deploy/` 候选配置 |

管理 API 承载元数据、授权状态，以及用户明确发送的短期剪贴板文本。文件内容由两端辅助程序经独立私有 IPv4 relay 传输，管理 API 只分发短期任务与连接代码。媒体数据在 Apollo / Sunshine 与 Moonlight 之间经过已有网络传输；管理 API 不转发屏幕、音频或输入，本项目没有实现采集、编解码、驱动或穿透协议。

## 账户、设备与会话

1. 用户用配置的邀请码注册并登录。密码使用独立盐的 scrypt，用户令牌与设备令牌分开，数据库只存令牌和分享码的哈希；用户登录令牌有效期为七天。
2. 登录用户登记本机并取得独立设备凭据。设备心跳只能操作其绑定设备；45 秒未收到心跳视为离线，不能新建串流申请。
3. 所有者生成限时、单次消费的分享码，领取者获得访问授权但不转移所有权。`GET /v1/devices` 仅向所有者返回名下设备的 `sharedWith` 账号列表。`DELETE /v1/devices/:id/access/:userId` 在同一事务中撤销该账号的设备访问、结束该账号的待批和已批准会话，并向所有者及该账号记录审计。`DELETE /v1/devices/:id/access` 仍撤销全部共享。分享码没有指定接收人，两种撤销均作废该设备未领取的分享码。结束单次会话继续保留共享。
4. 有权访问且在线的目标接受会话申请，随后由设备所有者或目标设备凭据批准/拒绝。待处理申请在 120 秒后失效；相同用户与设备不能存在多个活跃会话，并按账户限制申请频率。
5. 桌面确认已有批准会话后，调用 Moonlight 进行应用查询、PIN 配对或串流。会话保存创建时的设备名称、地址与网络快照，撤权后的历史不暴露设备后来更改的信息。

设备变更、分享、审批、结束和登录操作写入账户范围内的审计记录。设备删除采用软删除以保留会话历史，同时使设备凭据失效。

当前 SQLite 结构版本为 `user_version = 2`。启动先只读检查已有文件，再在可写连接复验版本和完整用户对象 SQL；版本 0 的空库或完全匹配的原始版本 0/1 库，在同一个事务中创建/追加 `devices.network_generation`、`devices.network_sequence` 和 `devices.network_closed` 并标记版本 2。版本 2 仅接受精确迁移后结构；未知版本、版本与结构不匹配、部分结构或额外用户对象直接拒绝。迁移失败显式回滚，不留下半迁移；成功后才切换 WAL。SQLite 自身统计对象不参与比较，约束中的文字不作归一化。旧程序只支持版本 1，不能打开版本 2；不提供自动降级，回退使用匹配的完整目录备份。检查假定部署者保持路径和结构稳定，不保证抵御外部文件替换竞态，也不保证 SQLite 的 WAL/SHM 记账完全无副作用。升级、拒绝启动与备份恢复步骤见[部署文档](deployment.md)。

## 桌面与进程边界

界面禁止 Node 集成，启用 `contextIsolation` 和 sandbox；主进程检查 IPC 来源和页面，并通过固定 API 暴露操作。组件路径由原生文件选择器指定，命令以参数数组执行，不经 shell。远程管理 API 仅允许 HTTPS，本机 loopback 开发地址允许 HTTP。

本机配置、用户令牌和设备令牌通过 Electron `safeStorage` 加密保存为用户数据目录中的 `state.bin`，加密不可用时拒绝明文保存。密码只用于认证请求，不写入本机状态。该保护不能抵御已控制当前系统用户的进程，配置文件也不能直接当作跨 Windows 用户的可移植备份。

配对/串流启动前先保存按管理服务、用户和会话 ID 绑定的消费记录，失败则不启动。当前运行的配对或串流仍可使用该批准；本地结束、同步失效或重开后拒绝复用。重新申请先重试结束准确的旧 ID，仅在服务明确返回该 ID 已非批准状态时清除其记录，注销或切换服务/账户不丢失其他作用域的记录。旧格式缺字段按空列表读取，无法推断旧版曾结束哪些会话。

主窗口关闭后进入托盘，用户可显式退出；Windows 登录自启只启动用户会话中的应用，不是无人值守系统服务。主进程轮询管理服务并发送设备心跳；会话失效、设备离线或同步失败时，会停止由本程序创建并持有的 Moonlight 子进程。它不负责终止用户另行启动的 Moonlight。

组件诊断验证随包 Moonlight 和 Apollo 安装器的清单及文件摘要，并检查运行进程与已有网络状态。Apollo 仅在用户明确触发安装或卸载时由主进程调用，构建阶段不运行安装器。每次诊断重新校验 Apollo 资源，校验失败时停用安装和卸载。内置主机的安装状态取自固定目录，与手选的外部路径分开记录。手选路径失效时，诊断会继续查找运行中的主机、内置目录和默认安装位置，保留用户原有设置。

操作前重新检查外部实例。调用 NSIS 前，主机模块只读查询 Windows 服务（包括已停止的服务）、进程、卸载记录、名为 Apollo 的防火墙规则和虚拟显示设备。安装遇到已有主机、同名规则、SudoVDA 或目标目录中除 `config` 目录以外的遗留文件时退出。卸载要求 ApolloService 和卸载记录指向内置目录，相关进程及同名防火墙规则也须能确认归属。查询失败时拒绝操作。默认 TCP 47984、47989、47990、48010 或 UDP 47998、47999、48000 已占用时取消安装。需要 UAC 的安装与卸载通过 RunAs 启动，系统服务放在 Program Files 下的 Open Remote Host 目录。安装目录作为 NSIS 最后一个未加引号的 `/D=` 参数传递。

安装后复核主程序、卸载程序和卸载记录，要求唯一的 ApolloService 指向内置目录且状态为 Running。诊断页独立报告服务和主机进程状态。服务启动后仍可能无法采集或编码。卸载程序退出后最多再等约 5 秒检查两个程序文件是否移除，再复核相关服务、进程、卸载记录和同名防火墙规则是否消失。有残留时只报告问题，保留配置和驱动，不自动强制清理。变更失败时重新诊断并返回原始错误。

桌面端与 Android 内置播放器通过 `GET /v1/sessions/:id/media` 核对当前申请人的在线设备、地址与网络，只返回绑定端点，并禁止缓存。服务记录首次授权。使用过此接口的会话在主机心跳过期或管理服务重启后须重新审批。外部网络中仅使用剪贴板和文件的会话保留原离线行为。管理服务和应用无法撤销外部持有的 Apollo 配对证书，也没有按申请人隔离底层 EasyTier 流量。

随包 Moonlight 的 `list`、`pair`、`stream` 使用 Electron 用户数据目录下按管理服务 origin 与 Open Remote 用户 ID 隔离的 portable 配置；它不导入外部 Moonlight 凭据。该目录中的客户端私钥不由 `safeStorage` 加密，保护范围为当前 Windows 用户的数据目录权限。主机设置入口打开本机管理页面；本项目未将 Apollo / Sunshine 内部管理接口作为稳定 SDK。

旧配置缺少 `networkMode` 时按 `external` 读取，全新默认也为 external。external 模式不会自动入网，保留原地址、组件路径和设备编辑方式。选择 `owned` 并保存、登录或重开应用后，在首次成功同步时尝试加入一次。主动退出会取消待执行的加入，常规刷新不会重试提权。移除本机登记后，加密状态中的 `ownedDeviceRemoved` 会阻止后续自动加入，直至用户手动加入并重新登记，或切换回外部模式。私有节点由服务配置，直连协商与中继切换由 EasyTier 执行。需要预装受保护网络组件和可用的同网中继。已经登记的设备跨模式切换须先移除再登记。owned 地址来自本轮实际观察，只作运行态显示，不写入配置草稿或加密状态。当前正在使用的 Apollo、Moonlight 和 EasyTier 不参与开发机网络验证。

`GET /v1/network/bootstrap` 只向有效用户令牌返回有界的网络名称、32 字节 secret 的规范编码与最多两个 TCP/UDP peer，响应禁止缓存。材料只进入 main 和本轮私有 stdin，不提供给 renderer、审计或配置。管理服务以持久 `network_generation`、递增 `network_sequence` 和 `network_closed` 拒绝旧代、乱序和已退出代次的 ready；begin 使用预期代次 CAS，响应丢失就停止本轮。首个 ready 前的 waiting 不关闭代次；地址失效后若恢复则先申请下一代。新代、离线、地址变化和 owned 的 45 秒租约过期均结束旧会话并清除剪贴板和活动文件，历史地址快照保留。

桌面包含一个只定位固定受保护安装的 helper 入口；EasyTier core、CLI 和 Wintun 仍由独立机器级 setup 提供，用户级安装目录不作提升后的信任来源。join 使用独立角色和有界帧，保留 probe-v1 合同。main 每两秒发送活跃帧，退出、EOF 或五秒失活撤销本轮授权；等待 UAC 时也可取消，晚同意的 helper 应拒绝已退出的 broker。helper 以 suspended→自有 Job→resume 启动固定 core，明确限制继承句柄和环境，固定禁用 RPC/config-server/Magic DNS/UPnP/出口代理及 IPv6。网络密钥通过 stdin TOML 输入，普通日志丢弃。

固定 EasyTier 与 rust-tun 补丁为 owned 创建全新适配器，从实际 session adapter 取得 LUID，并以绑定 LUID/GUID 配置地址、路由、MTU 和链路。候选子网先检查冲突，失败不改已有网络。core 私有投影使用每代新标签、递增序号和 Windows 单调时钟；helper 在三秒新鲜度内按真实 LUID 读取 OS IPv4/子网路由，created 只证明资源身份，不能表示 ready。断流或地址变化先使本程序媒体失效。清理只关闭本轮 Job/句柄，最多五秒等 core、十五秒确认已观察资源消失；尚未取得任何 LUID 或清理超时则报告“清理未确认”，本次应用运行不再盲目重入。源码与协议详见[已批准设计](superpowers/specs/2026-12-08-owned-network-join-design.md)，双节点环境要求见[验收前置条件](superpowers/plans/2026-12-08-owned-network-acceptance-prerequisites.md)。

独立 Go 校验包的 `OpenInstalled()` 仅接受 Windows Known Folder 下固定的 `Program Files\Open Remote Network`，没有路径参数或环境覆盖。它从卷根逐层持有禁止删除共享的目录句柄，以同一句柄检查所有者、DACL、重解析属性、最终路径及文件摘要；直接子项全部检查，文件仅共享读，拒绝硬链接和子目录。`build.json` 严格限定固定来源与三份文件摘要，产品目录和文件还必须禁用 DACL 继承。调用者用完后须 `Close()`。只读校验与普通用户边界已在一次性 hosted VM 通过，范围见[校验器设计](superpowers/specs/2026-12-07-protected-payload-verifier-design.md)和[验证记录](validation.md)。它不启动核心或证明发行者身份。

独立 setup 仅支持已提升管理员的首次 `install` 与精确 `uninstall`，不自动弹 UAC。完整摘要和构建来源内嵌在工具中，拒绝来源/目标覆盖及任何已有安装目录；所有对象创建时即指定 Administrators owner 和受保护 DACL。卸载和错误回滚在任何删除前检查精确成员、对象身份、权限、只读属性和额外数据流，再通过同一 DELETE 句柄移除，不能递归清理未知内容。本次增加 `rust-tun-owned.patch` 后为十二文件，`network-helper.exe` 仍为第四项、`build.json` 最后写入；build manifest 记录两套固定来源与补丁摘要，其 files 仍只描述原三份上游产物。旧十/十一文件目录均不自动接管、修复或升级。准确代码提交 `6ff18b21f643779fbcbbfe54ede2c806cce72723` 的完整许可构建、十一文件安装及全部 31 个 setup 原生子例和清理已通过，见[安装设计](superpowers/specs/2026-12-07-protected-network-setup-design.md)和[验证记录 P17](validation.md)；该证据不验证本次十二文件产物。

一次性 helper bootstrap 已在 P17 **逐名通过全部 31 个原生子例**，见[helper 设计](superpowers/specs/2026-12-07-helper-bootstrap-design.md)。原有无 stdin 输入的 `probe-v1` 和管理员 `hello-v1 <brokerPID> <suffix> <creationTime>` 保持只交换 hello/authenticated/exit。普通入口持有受保护载荷句柄，提权前取得 broker 的原始进程创建 FILETIME；管理员端在同一存活进程句柄上先核对创建时间，再验证 token 和创建管道。双方核对实际 PID 与进程身份。单实例本机管道明确设置 BA owner、OWNER_RIGHTS、窄 logon SID ACL 和 medium label；连接、整段交换及退出观察分别为 10/10/5 秒，成功还要求本轮 helper 实际以 0 退出。新的 `locate-v1`、`join-v1` 和 `serve-join-v1` 是独立角色，P17 的 probe 结果不证明这些新增角色已通过。

准确代码 head `6ff18b2` 的普通与网络 CI 均成功，十一文件 setup、helper/setup 各 31 项、未筛选 payload 十个顶层及实际普通账户边界、完整 notices/Rust/PE/TUN/DLL 和精确清理门槛均通过。helper 包含创建时间不匹配和真实 restricted-medium 权限检查，无缺项/FAIL/SKIP。P12/P14 失败与后续各准确提交结果分别记录，不以文档 head 代替代码 head 的运行。高权限双进程与 restricted token 均不证明系统 UAC 同意/取消或真实 linked-token 路径；真实 UAC、替代账户明确拒绝、用户退出后同意、签名/可信发行来源和双端媒体仍待另行验收。

核心 DLL 搜索补丁在同步入口、Tokio runtime 创建前调用 `SetDefaultDllDirectories`，成功后仅将程序目录与 System32 用于后续默认目录搜索，失败直接退出；不改 CLI。99ff 的一次性 VM 实际通过 network 15 项：保留三轮真实 TUN，另以两项 sibling DLL 正控制和有效 Wintun 仅在 CWD 或 PATH 的两项负测检查回退拒绝；自有资源清理及无关状态保护通过。此策略不涵盖 main 前的初始导入、已加载模块或显式路径，也不禁用 WinDivert 驱动；新增固定网络配置、受控子环境与 Job 生命周期的验证另记，见[子进程 DLL 设计](superpowers/specs/2026-12-07-child-dll-search-design.md)。

## 手动剪贴板文本交换

已批准且主机在线的会话支持双向手动文本交换。发送方在本机原生弹窗确认后，由 Electron main 读取文本；接收方确认后一次性取出并写入本机剪贴板。preload 只接受会话或消息 ID，renderer 只获得发送人、大小和有效期等元数据，没有系统剪贴板读写或正文接口。这是本项目 IPC 的约束；Chromium 标准的用户主动复制行为仍由浏览器处理，不受这组确认弹窗接管。

服务根据用户/设备令牌推导方向：请求者账户可以向目标设备发送，只有目标设备凭据可以代表主机回复。设备所有者在另一台电脑登录不能冒充目标设备剪贴板。服务在解析发送正文之前鉴权，并在异步解析后复验令牌与会话；一次性领取也重新验证批准和在线状态。

正文上限为 16 KiB UTF-8，不接受空字符串或 NUL；有效期 2 分钟，每会话每方向保留最新一条，总量最多 512 条，写操作和轮询均限流。正文只保存在服务进程内存，过期定期清除，结束/撤销/删除设备时清除相关消息；审计仅记录动作。远程使用 HTTPS 保护传输，**服务运营者有能力读取正文，此通路不是端到端加密**。它不提供自动同步、富文本、图片或文件传输。

## 单文件传输

已批准且主机在线的会话可双向发送一个 0–2 GiB 普通文件。发送方原生选择文件后先生成私有快照与 SHA-256；接收方原生确认并选择目录，辅助程序用 croc `Prompt` 检查实际单文件清单后才允许写入独立暂存目录。引擎关闭后，本机再次核对唯一普通文件、大小、摘要和最新授权，最后通过硬链接独占保存；不覆盖同名文件。每台本机一个后台任务，退出、取消、撤权或观察到断线时终止自有进程，等待关闭再清理。

任务和高熵连接代码只在管理服务有界内存中短期存在；发出和接收方向由请求者账户/目标设备凭据推导，双方各领取一次传输凭据。连接代码、relay 密码和本地路径不进入 renderer、审计或数据库。管理服务可获得代码，**其运营者仍处于文件内容的信任范围内**。文件功能仅使用部署者显式配置的私有 IPv4 relay，不回落到公共 croc，也不修改已有组网。目标卷需支持硬链接；状态确认失败会保留「文件已保存」提示。协议资源限制与其他边界见[文件传输说明](file-transfer.md)。

## 三个独立授权边界

| 边界 | 管理内容 | 应用内撤销能否代替 |
| --- | --- | --- |
| Open Remote 账户授权 | 设备可见性、分享、审批与本程序会话。 | 本程序负责撤销和状态同步。 |
| Apollo / Sunshine 配对 | Moonlight 证书以及媒体引擎接受哪些客户端。 | 不能；已有证书须在上游主机取消配对。 |
| 组网 ACL / 防火墙 | 哪些网络节点能访问主机和媒体端口。 | 不能；须由网络或主机策略限制。 |

撤销分享会结束服务中的共享会话，桌面同步后停止其自有串流进程；这不是媒体端口上的密码学撤权。具有既存 Moonlight 证书且网络仍可达的客户端可能绕过本入口。彻底撤销必须结合取消媒体配对与网络 ACL。当前面向个人或受信任小规模设备，不能把共享 EasyTier 密钥视为租户隔离。

## 部署与网络

管理服务默认监听 `127.0.0.1:8787`，直接开发默认不信任代理头。Compose 使用 Caddy HTTPS 入口、持久数据卷和专用 bridge；服务只信任 Caddy 的固定内部 IP，未发布服务端口。可选 EasyTier 中继使用独立网络；Headscale 为单独部署候选，不自动替换现有 Tailscale 控制面。详细配置及网段冲突处理见[部署文档](deployment.md)。

组网优先复用现有路径。Headscale 负责 Tailscale 控制面，不能等同于高带宽媒体中继；公共 DERP 也不作为码率保证。实际 direct/relay 路径、丢包、两段中继吞吐和交互延迟均须在目标线路测量，当前尚无跨省性能验收结论。

## 版本和许可

保留既有 Apollo 0.4.6 与网络配置。其他核对版本、候选模块及固定来源见[模块文档](modules.md)；调研版本不代表已在两端实测，也不是自动升级指令。

Windows 桌面构建包含 Electron 运行时、自有应用依赖、固定 croc 库构建的 Go 文件辅助程序、定位受保护网络安装的 Go helper 入口，以及经过固定摘要和清单校验的 Moonlight Qt 6.2.0 portable 客户端。构建随附实际编译依赖、嵌入词表及 Go 标准库的许可材料；Moonlight 的官方原始源码归档位于 `resources/engines/media/sources/MoonlightSrc-6.2.0.tar.gz`，七份根/子项目许可和记录六个固定源码提交的 `MEDIA_SOURCE.txt` 与客户端纳入同一媒体 manifest 和构建内嵌摘要。源码未合并进 Electron；这份归档不等于 Qt/FFmpeg/SDL/OpenSSL 等全部 Windows 依赖的对应源码和构建材料已交付。桌面包另含 Apollo 0.4.6 安装器及其驱动载荷、源码归档和许可。EasyTier/Tailscale 核心和网络驱动不进入桌面包。自有代码为 GPL-3.0-only，上游各自许可及版权声明继续适用；Moonlight 完整发行许可和外部依赖源码闭合仍未完成，见[第三方声明](../THIRD_PARTY_NOTICES.md)。

当前未实现文件夹、跨重启续传、自动剪贴板同步与富格式交换、隐私屏、内嵌视频或 Windows 无人值守服务。内置 Apollo 安装仍需隔离 Windows 验收，不能由安装器退出或进程在线推断采集、编码、输入、音频和实际收帧可用。虚拟显示、编码能力、输入音频与系统版本兼容性由实际主机环境决定。
