# Network Core Child DLL Search Design

日期：2026-12-07。本片收紧后续提权网络核心自身的 DLL 搜索。`df9d447` 的 setup CI 因漏收固定 rust-tun 源码头部完整许可而停止；`e5462a0` 修复该项后仍因 registry boringtun-easytier 缺少完整许可失败。许可补收后的 `6f46e34` [网络 CI 47769192481](https://github.com/Curry1112/open-remote/actions/runs/47769192481)通过核心编译、10 项网络检查和 payload 检查；setup builder 因同提交的 patchSha256 固定值 `284e…` 与实际旧补丁/manifest 值 `95cc…` 不一致而失败，setup 原生验收仍为 0/29。当前本片将完整七路径补丁、manifest 和固定摘要一并更新为 `284e…`；新的实际构建、DLL 负测及 setup 验收仍待准确提交的 hosted Windows CI。所有上游编译和原生行为仍只在一次性 GitHub hosted Windows VM 执行。

## 问题与选择

固定 rust-tun `12378839e7985283df0e4fb536b7137230356db5` 的 `get_dll_absolute_path()` 会先对默认 `wintun.dll` 调用 `LoadLibraryW`，再核对签名；首次调用已经执行 DllMain。仅在未来父 helper 设置搜索路径不会证明子进程也具有该策略。

采用核心同步入口调用 Windows `SetDefaultDllDirectories(LOAD_LIBRARY_SEARCH_APPLICATION_DIR | LOAD_LIBRARY_SEARCH_SYSTEM32)`，成功后才创建原有 Tokio runtime 并进入原有 core main。失败直接返回失败退出码和固定诊断，不解析配置、不启动实例。既有 `windows` crate 只增加 `Win32_System_LibraryLoader` feature，不新增 crate、不改 Cargo.lock。

另两种方案不在本片采用：在父进程设置策略不能约束新子进程；修改 rust-tun 或增加预加载会扩大固定依赖补丁，并可能使无需 TUN 的 `--help`、relay 用法也依赖 Wintun。选择进程默认策略即可覆盖已确认的两个裸名称加载调用，保留上游原有功能入口。

## 范围和含义

生产补丁只增加 `easytier/Cargo.toml` 和 `easytier/src/easytier-core.rs` 两个路径，原有五路径补丁内容保持不变；构建脚本的精确允许集合扩为七个路径。同步 `main` 先完成策略，原来的异步入口改名后原样运行。CLI 没有新增策略，本片不把它作为提权执行入口。

策略从调用成功之后影响默认 DLL 搜索，排除 CWD、PATH 和用户添加的目录，保留进程 EXE 所在目录和 System32。它不验证载荷摘要、不证明发行者身份，也不约束进程进入 main 前的初始导入、已加载模块、DLL redirection、SxS 或之后显式传入的绝对路径/自定义搜索标志。未来 helper 仍须先验证并持有固定安装目录及 DLL，使用受控子环境和句柄，并单独限制配置；这些工作不被本片代替。Windows 2025 是本片原生验收环境，旧 Windows 的 API 可用性不在本片作兼容承诺。

补丁摘要改变后，同步更新 Go 严格 manifest、其固定测试输入及 setup builder 的固定摘要。十个安装文件、嵌入 inventory 格式、setup 安装/卸载行为和现有 payload ACL 策略不变。不会把旧 setup 与新 patch 混合授权。

工作流在 Cargo 编译前执行纯文件 `TestPatchBindings`，核对实际 patch 字节、Go manifest 和 setup builder 的固定值相同。该检查已对 `6f46e34` 的原始三个输入复现固定值不一致的失败，对完整切片通过；不执行上游或原生 API。

## 实际回归门槛

在既有 `smoke-network-core.ps1` 的三轮真实 TUN 成功、终止和无关配置快照检查之后，复用同一已成功静态 IPv4 配置进行两项负向检查：

1. 创建本轮专用、事先不存在的固定测试目录，复制实际同轮 core 到不含 Wintun 的 EXE 目录；将已核对摘要和有效签名的真实 Wintun 放到另一目录。
2. CWD-only：核心工作目录含真实 Wintun，PATH 只使用 System32；EXE 目录和 System32 均无 Wintun。
3. PATH-only：核心工作目录为空，PATH 包含放置真实 Wintun 的目录和 System32；EXE 目录和 System32 均无 Wintun。保留 System32 中的 cmd/netsh 等上游配置工具，避免工具不可用造成与 DLL 无关的失败。
4. 两次都使用绝对 core 路径、固定参数数组、私有 stdin/error 输出和清理后的 `ET_*`/Rust 环境；要求进程在有界时间内实际退出、退出码为 1，输出在内存中出现固定 `some instances stopped with errors`，不能仅凭任意非零退出判成功。固定静态 IPv4 的首次 NIC 错误经 `first_round_output` 传播，不使用 DHCP 或 NIC 成功后的重试路径。
5. 每次都要求专用网卡、测试 IP、路由和该 PID 的监听不存在，并核对完整既有无关状态与哨兵快照。每种负测先以完全相同的绝对 FileName/应用目录、CWD/PATH、配置和核心字节，仅补上 sibling DLL 的进程完成真实 TUN/IP/路由正向对照并清理；确认该进程实际退出后才核对并移除自建 sibling DLL，再启动新的负测进程，避免目录或工具搜索变化造成假通过。原有三轮正测继续保留。
6. 上游缺 DLL 后可能因 `GetModuleFileNameW(NULL)` 进入 EXE 签名校验，不能把 `os error 126` 当唯一预期，也不输出原始 core 输出。
7. 仅清理本片创建且摘要/类型/绝对位置仍吻合的 core、外置 Wintun、正向对照 sibling Wintun 和空目录，无递归删除或全局配置清理。负测意外创建 TUN时 finally 仍终止精确持有的进程并等待专用网卡/IP/路由/监听消失；未知/变化的 fixture 保留并报错。

原有 Rust 精确解析测试、两个实际 PE 导入门槛、三轮网络清理、payload 普通账户/名称测试、setup 的全部原生场景、完整许可构建及精确清理继续运行；不上传网络二进制。

## 本机与完成标准

本机只允许补丁正反应用/干净恢复、PS AST、提取的无副作用 helper 输入、脚本立即环境拒绝、允许的 Go 纯 JSON/SDDL/stream 测试和 compile-only/vet。不得执行任何 core/CLI/setup/native test EXE，不调用 OpenInstalled/Install/Uninstall，不改本机现有远程、网络、服务、驱动或防火墙。

提交前做独立规格和质量审查。只有准确新提交的 hosted VM 实际完成两项负测、原有三轮正测及所有后续 payload/setup 门槛，才在既有草稿 PR 回填成功；不以源码断言、编译或旧提交 CI 代替。本片仍不代表应用内入网、UAC/helper、两端连接或跨省串流延迟已通过。
