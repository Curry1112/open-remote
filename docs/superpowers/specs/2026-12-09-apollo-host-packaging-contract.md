# Apollo 被控端打包与共存合同

本合同固定 2026-12-09 对 Apollo v0.4.6 的只读调查结果，为后续被控端集成确定边界。独立 exe/config 目录可以分开多数文件，不能据此承诺原版 Apollo 的第二个实例不会影响正在串流的已有实例。当前保持 Apollo 为外部组件；本合同没有批准在用户现有电脑安装、启动、停止、升级或卸载 Apollo、服务及驱动。

## 固定来源与官方产物

调查对象为官方仓库 [ClassicOldSong/Apollo](https://github.com/ClassicOldSong/Apollo)，tag `v0.4.6`，实际源码提交 `0cd32abaaa141d262477d039ac447b38fe99c394`。以下源码链接全部固定到该提交，后续版本须重新核查。

| 项目 | 已核实记录 |
| --- | --- |
| 官方 release | [v0.4.6](https://github.com/ClassicOldSong/Apollo/releases/tag/v0.4.6) |
| 官方 Windows 二进制 | [Apollo-0.4.6.exe](https://github.com/ClassicOldSong/Apollo/releases/download/v0.4.6/Apollo-0.4.6.exe) |
| 官方发布页列出的 SHA-256 | `42b2aefaacb3474511517a56b96ee9f0517f30ac38b5dd2fda9fd5b478f5021a` |
| 二进制 HEAD 响应 Content-Length | `17529901` 字节 |
| 发布页其他下载 | 自动生成的源码 ZIP、tar.gz |

[官方资产列表](https://github.com/ClassicOldSong/Apollo/releases/expanded_assets/v0.4.6)只有上述 EXE 和两种源码归档，没有 Windows portable 资产。这里的 SHA-256 是官方页面声明值，长度来自 HEAD 响应；本轮未下载或执行该 EXE，未核验下载后摘要、Authenticode 或驱动签名。源码归档也不能当作可直接运行的 portable 包。

## 文件与身份隔离的实际能力

Windows `appdata()` 固定返回当前可执行文件所在目录下的 `config`。参数解析支持位置参数指定 conf，以及 `key=value` 覆盖配置，但相对文件路径仍以 exe 的 `config` 为基准，不随 conf 所在目录或工作目录改变。证据：[目录规则](https://github.com/ClassicOldSong/Apollo/blob/0cd32abaaa141d262477d039ac447b38fe99c394/src/platform/windows/misc.cpp#L129-L132)、[路径解析](https://github.com/ClassicOldSong/Apollo/blob/0cd32abaaa141d262477d039ac447b38fe99c394/src/config.cpp#L746-L775)、[命令行覆盖](https://github.com/ClassicOldSong/Apollo/blob/0cd32abaaa141d262477d039ac447b38fe99c394/src/config.cpp#L1381-L1462)。

`pkey`、`cert`、`log_path`、`file_state`、`credentials_file`、`file_apps` 可显式指定。默认 `credentials_file` 先跟随 `file_state`；状态文件保存 host UUID、已配对客户端证书及其权限，因此不能复用现有实例的状态或凭据。另有 `display_device.state` 在启动时直接固定到 appdata，不能仅靠换 conf 文件隔离。证据：[可配置路径](https://github.com/ClassicOldSong/Apollo/blob/0cd32abaaa141d262477d039ac447b38fe99c394/src/config.cpp#L1211-L1244)、[配对状态](https://github.com/ClassicOldSong/Apollo/blob/0cd32abaaa141d262477d039ac447b38fe99c394/src/nvhttp.cpp#L205-L281)、[显示状态](https://github.com/ClassicOldSong/Apollo/blob/0cd32abaaa141d262477d039ac447b38fe99c394/src/main.cpp#L162-L168)。

未来若制作独立运行目录，至少需要独立 exe 根目录和全新配置、密钥、证书、配对状态、应用列表、日志及显示状态。以上只描述文件边界，不代表驱动、显示、音频或 GPU 状态也已隔离。

## 安装器、服务与驱动是机器级资源

官方 NSIS 安装步骤会重设安装目录 ACL、修改 PATH、运行 SudoVDA 安装、迁移配置、写入防火墙规则、运行虚拟手柄安装及安装/启动服务；并启用安装前卸载旧版本。换安装路径不能把该流程视为并列安装。证据：[NSIS 安装/卸载动作](https://github.com/ClassicOldSong/Apollo/blob/0cd32abaaa141d262477d039ac447b38fe99c394/cmake/packaging/windows_nsis.cmake#L10-L70)。

服务脚本固定使用 `ApolloService`，会停止并删除旧 `sunshinesvc`；若 `ApolloService` 已存在则停止并重新配置它，改写 `binPath` 后启动。服务程序本身也固定该服务名，复制自身 LocalSystem token，在控制台会话以 SYSTEM 启动 `Sunshine.exe`；该启动路径未提供独立 conf 参数，工作目录设为服务对应的安装根目录。证据：[服务安装脚本](https://github.com/ClassicOldSong/Apollo/blob/0cd32abaaa141d262477d039ac447b38fe99c394/src_assets/windows/misc/service/install-service.bat#L7-L67)、[固定服务名](https://github.com/ClassicOldSong/Apollo/blob/0cd32abaaa141d262477d039ac447b38fe99c394/tools/sunshinesvc.cpp#L20)、[启动身份](https://github.com/ClassicOldSong/Apollo/blob/0cd32abaaa141d262477d039ac447b38fe99c394/tools/sunshinesvc.cpp#L94-L115)、[启动命令](https://github.com/ClassicOldSong/Apollo/blob/0cd32abaaa141d262477d039ac447b38fe99c394/tools/sunshinesvc.cpp#L244-L266)、[工作目录](https://github.com/ClassicOldSong/Apollo/blob/0cd32abaaa141d262477d039ac447b38fe99c394/tools/sunshinesvc.cpp#L350-L361)。

SudoVDA 安装脚本把证书加入机器的 Root 与 TrustedPublisher 存储，删除固定硬件 ID `root\sudomaker\sudovda` 的设备节点，再创建节点并安装驱动；固定源码中的 INF 标记驱动版本 `1.10.9.289`。运行时通过固定接口 GUID 找设备，并打开首个可用接口，使用共享读写，没有按 Open Remote 实例划分设备。证据：[驱动安装](https://github.com/ClassicOldSong/Apollo/blob/0cd32abaaa141d262477d039ac447b38fe99c394/src_assets/windows/drivers/sudovda/install.bat#L10-L22)、[INF](https://github.com/ClassicOldSong/Apollo/blob/0cd32abaaa141d262477d039ac447b38fe99c394/src_assets/windows/drivers/sudovda/SudoVDA.inf#L5-L20)、[驱动连接](https://github.com/ClassicOldSong/Apollo/blob/0cd32abaaa141d262477d039ac447b38fe99c394/src/platform/windows/virtual_display.cpp#L562-L565)、[设备枚举](https://github.com/ClassicOldSong/Apollo/blob/0cd32abaaa141d262477d039ac447b38fe99c394/third-party/sudovda/sudovda.h#L21-L61)。

因此，未来打包器不得以“放在另一个目录”为由复用官方安装器，也不得接管、停止、重配或删除用户已有的同名服务或共享驱动。服务名、升级路径、驱动所有权及卸载范围需要独立设计并在可销毁 Windows 中证明。

## 仅启动第二实例也可能改变共享状态

虚拟显示：主进程启动调用 `proc::refresh`，打开 SudoVDA 并启动 watchdog；编码器探测失败且驱动可用时，还会创建再移除临时虚拟显示。因此未开始媒体会话也可能访问现有显示驱动。证据：[启动路径](https://github.com/ClassicOldSong/Apollo/blob/0cd32abaaa141d262477d039ac447b38fe99c394/src/main.cpp#L302-L307)、[watchdog](https://github.com/ClassicOldSong/Apollo/blob/0cd32abaaa141d262477d039ac447b38fe99c394/src/process.cpp#L70-L78)、[刷新时连接](https://github.com/ClassicOldSong/Apollo/blob/0cd32abaaa141d262477d039ac447b38fe99c394/src/process.cpp#L1565-L1581)、[探测显示](https://github.com/ClassicOldSong/Apollo/blob/0cd32abaaa141d262477d039ac447b38fe99c394/src/main.cpp#L324-L361)。

NVIDIA：启动会恢复遗留 undo、修改应用 profile 和全局 profile。undo 固定为 `%ProgramData%\Sunshine\nvprefs_undo.json`，应用 profile 固定为 `SunshineStream` / `sunshine.exe`。即使关闭高性能选项，代码仍可能删除应用 profile 上已有的电源设置，所以该开关不能证明完全不写 GPU 设置。证据：[启动操作](https://github.com/ClassicOldSong/Apollo/blob/0cd32abaaa141d262477d039ac447b38fe99c394/src/main.cpp#L170-L180)、[undo 路径](https://github.com/ClassicOldSong/Apollo/blob/0cd32abaaa141d262477d039ac447b38fe99c394/src/platform/windows/nvprefs/nvprefs_interface.cpp#L15-L54)、[应用标识](https://github.com/ClassicOldSong/Apollo/blob/0cd32abaaa141d262477d039ac447b38fe99c394/src/platform/windows/nvprefs/driver_settings.cpp#L13-L14)、[关闭分支](https://github.com/ClassicOldSong/Apollo/blob/0cd32abaaa141d262477d039ac447b38fe99c394/src/platform/windows/nvprefs/driver_settings.cpp#L272-L284)。

Windows 音频：平台初始化发现 Steam Streaming Speakers 为默认设备时，可暂时隐藏该设备并选择新的默认设备；创建 audio control 时，在配置允许且设备缺失的条件下尝试安装 Steam 音频驱动，默认允许。证据：[默认设备变更](https://github.com/ClassicOldSong/Apollo/blob/0cd32abaaa141d262477d039ac447b38fe99c394/src/platform/windows/audio.cpp#L985-L1036)、[初始化与安装条件](https://github.com/ClassicOldSong/Apollo/blob/0cd32abaaa141d262477d039ac447b38fe99c394/src/platform/windows/audio.cpp#L1160-L1192)、[默认开关](https://github.com/ClassicOldSong/Apollo/blob/0cd32abaaa141d262477d039ac447b38fe99c394/src/config.cpp#L525)。

这些是可达的源码行为，不是本机已观察到的运行结果；本轮未启动候选实例，也未读取或复制用户现有配置、证书、配对材料或日志。

## 端点与当前 Open Remote 的限制

Apollo 默认基准端口 `P=47989`，通过 `P+offset` 派生端口。证据：[默认值](https://github.com/ClassicOldSong/Apollo/blob/0cd32abaaa141d262477d039ac447b38fe99c394/src/config.cpp#L594)、[映射函数](https://github.com/ClassicOldSong/Apollo/blob/0cd32abaaa141d262477d039ac447b38fe99c394/src/network.cpp#L187-L196)。

| 协议入口 | 相对 P | 默认端口 |
| --- | --- | --- |
| GameStream HTTPS / HTTP（TCP） | −5 / 0 | 47984 / 47989 |
| 配置 Web UI（TCP） | +1 | 47990 |
| RTSP（TCP） | +21 | 48010 |
| 视频 / 控制 / 音频（UDP） | +9 / +10 / +11 | 47998 / 47999 / 48000 |

偏移定义见 [GameStream](https://github.com/ClassicOldSong/Apollo/blob/0cd32abaaa141d262477d039ac447b38fe99c394/src/nvhttp.h#L48-L53)、[Web UI](https://github.com/ClassicOldSong/Apollo/blob/0cd32abaaa141d262477d039ac447b38fe99c394/src/confighttp.h#L20)、[RTSP](https://github.com/ClassicOldSong/Apollo/blob/0cd32abaaa141d262477d039ac447b38fe99c394/src/rtsp.h#L26) 与 [媒体流](https://github.com/ClassicOldSong/Apollo/blob/0cd32abaaa141d262477d039ac447b38fe99c394/src/stream.h#L19-L21)。HTTP/HTTPS 和 Web UI 监听配置使用 AnyAddress；`origin_web_ui_allowed=pc` 是请求来源过滤，不能视为只绑定 loopback。证据：[HTTP 监听](https://github.com/ClassicOldSong/Apollo/blob/0cd32abaaa141d262477d039ac447b38fe99c394/src/nvhttp.cpp#L1715-L1725)、[UI 监听](https://github.com/ClassicOldSong/Apollo/blob/0cd32abaaa141d262477d039ac447b38fe99c394/src/confighttp.cpp#L1558-L1560)、[来源过滤](https://github.com/ClassicOldSong/Apollo/blob/0cd32abaaa141d262477d039ac447b38fe99c394/src/confighttp.cpp#L157-L163)。

更换基准端口可避开一部分端口冲突，但不会消除前述服务、驱动、显示或 GPU 共享行为。目前 Open Remote 的 [`validateAddress`](../../../packages/core/src/index.ts) 接受 IP 或主机名、不接受 `host:port`，同文件的 `moonlightArgs` 也没有独立端口字段。因此使用非默认 Apollo 端口前，须先把端口纳入设备端点、批准会话和客户端调用合同，再验证实际配对与串流；仅改 host conf 不能完成当前应用接入。

## 当前最小策略与后续验收门槛

当前继续使用用户已经配置好的外部 Apollo/Sunshine，不导入其配置或配对身份，不从 Open Remote 执行其安装器、快捷方式服务入口或驱动脚本，不启动第二实例做探测。下一步可先完成固定来源、摘要、许可记录及静态打包合同，不能由本合同推导出可安全随包运行的 host。

未来原生验证必须使用可销毁、可还原的隔离 Windows。已有实例场景由实验室新建测试身份模拟，不复制用户正在使用的配置。验收至少覆盖：

1. 干净 VM 安装、启动、停止、失败中断与精确卸载；核对服务、PATH、防火墙、证书、驱动、显示、音频及 NVIDIA 状态的实际变更和恢复。
2. VM 中预置 Apollo/Sunshine 与现有配对，证明安装及卸载拒绝接管既有服务、驱动和数据；测试真实 UAC、普通用户、重启、自启动及候选版本升级失败。
3. 若仍要求同机并列运行，先明确共享资源的处理方案，再验证两个端点、独立身份及端口、双向配对与退出；不能以文件目录不同替代共存证据。
4. 两台隔离 Windows 完成采集、编码、声音、输入、断线重连及清理验收；涉及 NVIDIA/虚拟显示的结论需要相应 GPU/驱动环境，普通无 GPU VM 不能代替。

本轮没有 binary、驱动重分发材料或完整源码覆盖的审计结论，也没有完成安装/升级恢复、真实 UAC、同机共存或媒体证据。提交文档只保留公开来源与技术合同，不复制 ignored `local` 中的工作记录或任何用户运行材料。
