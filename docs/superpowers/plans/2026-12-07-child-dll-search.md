# Network Core Child DLL Search Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在核心自身创建 Tokio runtime 前限制默认 DLL 搜索，并在一次性 Windows VM 用真实 Wintun 验证 CWD/PATH 回退被拒绝。

**Architecture:** 保留原五路径 EasyTier 补丁，追加 Cargo feature 和核心同步入口两处路径；复用现有网络 smoke 的成功配置、系统快照与精确自有进程清理。Go manifest 与 setup builder 原子更新补丁摘要，固定十文件格式不变。

**Tech Stack:** 固定 EasyTier/Rust/MSVC、Windows LibraryLoader、PowerShell 7、既有 Go manifest tests、GitHub Actions。

---

### Task 1: 先定义实际负测

**Files:**
- Modify: `scripts/smoke-network-core.ps1`

- [x] 保留 hosted Windows/admin guard 和原有三轮正测。在三轮成功清理后使用相同静态 IPv4 配置，生成事先不存在的 `local` 子目录，将实际 core 单独复制到无 sibling Wintun 的目录，将已验证 DLL 放到另一目录，另留空 CWD。拒绝 System32 已有同名 DLL 的环境，避免混淆来源。
- [x] 用原 `New-CoreProcess` 创建进程后，仅覆盖该测试进程的绝对 FileName、WorkingDirectory 和 PATH：一轮 CWD 含 DLL/PATH 仅 System32，一轮 CWD 为空/PATH 为 DLL 目录加 System32。保留 cmd/netsh 等配置工具。两轮分别以同一绝对 FileName/应用目录、CWD/PATH、配置和核心字节，仅补上 sibling DLL 的进程先完成真实 TUN/IP/路由正向对照并清理；确认进程实际退出，核对并移除自建 sibling DLL，才启动新的负测进程。原三轮正测保留。其余清理后的环境、参数和 stdin 保持一致：

```powershell
$coreArguments = @('--config-file', '-', '--disable-rpc', '--console-log-level', 'error', '--file-log-level', 'off')
```

- [x] 在有界等待内要求实际退出码 1，私有输出含 `some instances stopped with errors`；不把原始输出写日志，不要求唯一的 126 错误。之后通过既有 `Require`/`Unchanged` 检查专用 adapter/IP/routes/PID listeners 消失及完整无关快照。旧核心若加载 CWD/PATH 的真实 DLL 将保持运行并创建 TUN，必须被判失败。
- [x] finally 关闭本轮自有进程并等待上述资源消失；记录且核对 fixture 绝对路径、普通文件/无 reparse 属性和原摘要后删除自建 core、外置 Wintun 及正向对照 sibling Wintun，只删除已确认的空目录。目录不为空或文件变化时保留并报错，无递归清理。沿用最终账户/fixture 清理规则，不放宽旧门槛。
- [x] 本机完成 PS AST 和立即环境拒绝，另仅提取 ProcessStartInfo、文件清理与 finally 阶段恢复作无进程/网络的检查。负测的红/绿运行只允许 hosted VM；本机不运行核心来追求一次红测。

### Task 2: 最小核心入口与摘要绑定

**Files:**
- Modify: `engines/network/easytier-windows.patch`
- Modify: `scripts/build-network-core.ps1`
- Modify: `engines/network/manifest.go`
- Modify: `engines/network/manifest_test.go`
- Modify: `scripts/build-network-setup.ps1`

- [x] 在 fixed upstream patch 内为既有 Windows crate 加入 `Win32_System_LibraryLoader`，不改 lockfile。在 `easytier/src/easytier-core.rs` 以同步 main 调用下面策略，成功后进入原 Tokio 异步入口；错误只报告固定语句并失败退出：

```rust
#[cfg(target_os = "windows")]
{
    use windows::Win32::System::LibraryLoader::{
        LOAD_LIBRARY_SEARCH_APPLICATION_DIR, LOAD_LIBRARY_SEARCH_SYSTEM32,
        SetDefaultDllDirectories,
    };
    if unsafe {
        SetDefaultDllDirectories(
            LOAD_LIBRARY_SEARCH_APPLICATION_DIR | LOAD_LIBRARY_SEARCH_SYSTEM32,
        )
    }.is_err() {
        eprintln!("Windows DLL search policy initialization failed.");
        return std::process::ExitCode::FAILURE;
    }
}
```

- [x] 精确 patch paths 保持七项、按序比较，保留原五路径所有安全修改；新摘要更新 manifest 常量、固定测试输入和 setup builder。core 与 setup builder 两个固定路径集合均核对实际七路径补丁。用实际 `Get-FileHash -Algorithm SHA256` 产生摘要，不手填推测值。固定安装成员、inventory schema 和 setup 行为不变。
- [x] 对原始 pinned checkout 做 patch check/apply/reverse，确认上游恢复干净；不运行 Cargo/Rust。四组纯输入测试的 80 个子例、normal/tagged vet、两个 test-c 和 tagged CLI compile-only 均通过：

```powershell
$env:GOPROXY='off'
$env:GOSUMDB='off'
$env:GOTOOLCHAIN='local'
$networkGoExe='C:/Users/pc/go/pkg/mod/golang.org/toolchain@v0.0.1-go1.27.4.windows-amd64/bin/go.exe'
& $networkGoExe -C engines/network test -mod=readonly -run '^(TestManifest|TestDescriptorPolicy|TestSetupInventory|TestSetupStreamRecords)$' -count=1 -v
& $networkGoExe -C engines/network vet -mod=readonly ./...
& $networkGoExe -C engines/network vet -mod=readonly -tags network_setup ./...
& $networkGoExe -C engines/network test -mod=readonly -c -o ../../local/child-dll-normal.compile-only.exe
& $networkGoExe -C engines/network test -mod=readonly -tags network_setup -c -o ../../local/child-dll-setup.compile-only.exe
```

编译所需 embed 仅用已有 ignored、明确无效的 compile-only mock。不得执行生成 EXE，不能调用 OpenInstalled、Install 或 Uninstall。

### Task 3: 审查、文档和准确提交 CI

**Files:**
- Modify: `.github/workflows/network-core.yml`
- Modify: `docs/architecture.md`
- Modify: `docs/validation.md`
- Modify: this plan

- [x] 独立规格审查，然后质量审查；修复 setup builder 漏同步的固定路径清单，复核无剩余阻塞。差异仅覆盖上述文件及本片 spec/plan。静态验证错误策略先于 runtime，不修改 CLI。
- [x] 文档写明核心此后默认目录约束、实际负测仍待新 CI、初始导入/已加载模块/显式路径和 WinDivert 驱动边界；不把 source review 写成运行通过。
- [x] 完成 `6f46e34` 精确 head 的网络 CI 复核：[47769192481](https://github.com/Curry1112/open-remote/actions/runs/47769192481)通过 Rust 精确测试、核心编译、network-core 10 项及 payload 普通账户/清理；setup builder 因预先更新的 `284e…` 固定值与该提交实际 `95cc…` 补丁摘要不一致而失败，setup 原生执行 0/29。根因已确认是 builder 摘要在完整 DLL 补丁提交前更新；当前工作区的七路径补丁、Go manifest、测试输入和 setup builder 均指向 `284e…`。
- [x] 新增纯文件 `TestPatchBindings`，在 Cargo 编译前比较实际 patch 字节、Go manifest 和 setup builder 固定值。使用准确 HEAD 的三个输入复现预期失败，完整切片同检查及既有四组纯输入检查通过。
- [ ] 提交并推送完整子进程 DLL 切片后，检查该准确新 head 的两组自动 CI；不 dispatch/rerun。核对 Rust 精确1、两个 PE 门槛、原有三轮正测和两项 DLL 负测、payload 普通账户/名称、setup 全量原生用例与精确清理、完整 notice 构建，以及普通 CI 当前 artifact。
- [ ] 只有实际全通过才更新既有 PR #1 的证据，不创建结果专用提交。完整产品目标继续 active，应用接管组网、真实 UAC/IPC、签名发行与两端跨省媒体仍需后续实现和验收。
