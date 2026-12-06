# Controlled EasyTier Windows Core Design

日期：2026-12-07。完整产品目标保持 active；本片只解决应用自有入网的核心构建与真实 TUN 验证前提，不增加桌面「已入网」状态。

本规格记录 P8 的三路径补丁和两轮 RPC 验收。后续新增 `--disable-rpc` 的五路径补丁、真实解析测试及第三轮无 RPC 检查另见[无 RPC 设计](2026-12-07-network-no-rpc-design.md)；P8 的历史摘要和通过范围不随新代码改写。

## 依据与选择

当前桌面仅调用 EasyTier CLI `peer` 和 Tailscale `status`，新设备仍需在应用外准备可达地址。Gemini 历史中的 Apollo 编码和已有网络直连支持继续验证，但不能代替新产品双端验收。

采用固定源码的小补丁和一次性 Windows runner。直接启动官方原版会清理其他 `et_` NetworkList 记录并自动放行防火墙；先实现完整提权 helper 则会把未经验证的核心载荷与权限设计耦合。本片先验证实际核心，再做受保护载荷、UAC 和桌面凭据通路。

## 固定来源和补丁

- EasyTier v2.6.4，commit `8428a89d2dabc94c97d370ec607c6ca142473626`；保留 Cargo.lock，Rust 1.95.0，Windows MSVC x64，默认 features 加 `mimalloc`。
- `engines/network/easytier-windows.patch` 限定三个上游文件：`instance/virtual_nic.rs` 删除应用和接口防火墙自动放行、相应 Drop 删除规则、跨实例 NetworkList 清理，以及把新网络自动改为 Private 的调用。保留按自有接口设置地址、MTU、动态 DNS 注册和 NetBIOS 的上游行为。
- `common/network.rs` 删除 Windows 接口枚举失败后的 pnet 备用路径；主 `network-interface` 枚举失败时记录错误并返回空接口列表。这会失去该次接口候选，不能承诺与原备用路径等效。
- `tunnel/fake_tcp/netfilter/mod.rs` 在 Windows x86/x64 不再编译 pnet 过滤器，fake TCP 只保留原 WinDivert 路径并传播其错误；其他平台保留 pnet。正常 TCP/UDP 与默认 Cargo features 不变。上述两处原路径会引入 Npcap `Packet.dll`，本项目不复制该非开源 DLL 来补齐运行依赖。
- protoc v33.1 官方 win64 ZIP，SHA256 `d7a207fb6eec0e4b1b6613be3b7d11905375b6fd1147a071116eb8e9f24ac53b`；显式 `PROTOC`，不触发上游 build.rs 的自动下载。
- Wintun 使用同一固定源码内 x64 DLL，SHA256 `e5da8447dc2c320edc0fc52fa01885c103de8c118481f683643cacc3220dafce`。构建先检查字节与签名，再复制到独立测试目录；记录核心、CLI、DLL 与补丁摘要。

不把网络二进制放进桌面安装包，不上传网络二进制 artifact。EasyTier、Rust 依赖、驱动和对应源码的完整发行材料另行完成。Wintun 预编译 DLL 有独立许可，不能按 Rust wrapper 的 MIT 许可处理。

## 一次性运行边界

构建和运行脚本首先要求 GitHub hosted Windows runner；运行另要求管理员。当前开发电脑及 self-hosted runner 在任何进程、网络或注册表变更前拒绝。CI 使用独立 job/VM，不与安装器验收共享系统状态。

测试使用随机实例 UUID、网络名、秘密、网卡名和 loopback RPC 端口；固定测试 IPv4 /30 先与所有既有非默认 IPv4 路由检查重叠，冲突则失败。配置固定 `routes=[]`、`exit_nodes=[]`、`accept_dns=false`、IPv6/UPnP/打洞关闭，关闭隧道 listeners，仅 RPC 绑定 loopback；不配置公网 peer 或调用已有服务。上游 TCP STUN 探测没有相同的配置关闭入口，允许其在这台一次性 VM 按上游行为探测公共服务器；空 UDP/v6 STUN 列表不能证明无外联。配置经 stdin 和 EOF 传给 core，不把秘密放在参数或文件中。

core 的文件日志关闭，console 仅留 error 并在内存排空；CLI `node info` 包含完整秘密配置，只在内存读取指定状态，不打印原文。错误报告使用固定检查名称；核心意外退出时仅输出数值/hex 退出码和固定类别，不输出原始错误，避免把配置或秘密写到日志。构建用 runner 的 MSVC `dumpbin /IMPORTS` 检查实际 core/CLI 的普通及延迟导入，拒绝 `Packet.dll` 或 `wpcap.dll`，再用 `/DEPENDENTS` 输出简短依赖诊断；此项不执行被检查的程序，也不能排除运行时动态加载，仍须结合源码审查与真实启动检查。

## 实际验收

提交 `d9817c5f6692dfe68d7595ff080f5b176a05b534` 的[一次性 Windows 运行](https://github.com/Curry1112/open-remote/actions/runs/47695716428)已通过实际 core/CLI 导入门槛及 8 项系统检查。先前两次启动失败、修复依据与本次构建摘要均保留在[验证记录](../../validation.md)，以下说明验收流程与边界。

1. 在 runner 建立带 `et_` 名称的无关 Profile 和 Unmanaged signature 哨兵；快照既有含隐藏适配器、IP、路由、DNS、持久防火墙规则及既有 NetworkList 的稳定配置字段，排序后比较。先做两次未启动基线一致性检查，排除 lifetime 倒计时和系统 DateLastConnected；哨兵所有值严格保留。哨兵只属于本次测试，finally 只删除其精确键。
2. 启动补丁 core，轮询真实 `node info`、网卡、预期 IPv4 地址和自有接口路由。核对 RPC 只监听指定 loopback 端口。
3. 比较无关配置：既有适配器/路由/DNS、防火墙规则及预先存在的 NetworkList 值保持一致，哨兵未被删除或改变。不通过过滤掉无关 EasyTier 记录来掩盖修改。
4. 终止仅由脚本持有的 core 进程，等待实际退出，再轮询自有适配器、IP、路由和 RPC 监听消失；再次比较无关配置。重复一次启动与终止，验证可复用同一专用网卡名。
5. 无论成功或失败都关闭自有进程、等待，并只删除自建哨兵；不得按进程名结束、操作服务或全局清理网卡/注册表/防火墙。

等待仅用于异步启动和 PnP 清理的有界条件轮询。测试报告只输出检查名称、固定来源/摘要和通过数，不输出原始网络快照、core/CLI 输出或配置。

## 不扩大结论

本片验证实际 TUN 与 forced termination，不宣称已实现交互式 UAC、优雅关闭、两端互通、打洞、中继或媒体性能。Wintun 创建/关闭内部还会清理 orphan 设备，干净 runner 通过不证明第三方驱动与目标设备所有现有网卡绝对隔离；驱动缓存和本次新建 NetworkList profile 也不要求完全无痕。

后续提权 helper 必须使用受保护的固定载荷，不能提升执行用户可写的安装目录；以明确 DACL、对端进程/token 校验的本地管道输送窄配置，core 在 suspended 状态先加入不外泄句柄的 Job 再继续运行。真实 UAC 同意/取消和目标机器共存仍需单独验收。

本片 loopback RPC 仅用于一次性 VM 诊断，不提供本机用户隔离：固定上游只检查客户端 IP，`node info` 可读完整密钥配置，ConfigRpc 和实例管理还允许修改/新建网络；`STATIC_CONFIG` 不是只读鉴权。后续提权 helper 必须移除或鉴权所有裸 TCP 管理入口，避免绕过受保护 IPC。仅省略 RPC 参数或传端口 0 仍会自动选择监听端口，不能据此认定已经关闭。

双端画面、音频、键鼠、撤权和显示恢复，以及无公网 IPv4/IPv6 的目标跨省 direct/relay 与持续串流测量，继续按 `docs/streaming-acceptance.md` 验收。
