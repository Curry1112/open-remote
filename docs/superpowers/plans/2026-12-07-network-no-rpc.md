# Controlled Core Without RPC Implementation Plan

> **For agentic workers:** Use subagent-driven-development to implement the source patch and independently review the integrated change. Steps use checkbox syntax for tracking.

**Goal:** 给受控核心增加显式禁用本地 API RPC 的能力，并在一次性 Windows VM 证明真实 TUN 存活且自有 PID 无 TCP 监听。

**Architecture:** 固定上游源码补丁新增两个路径；现有构建脚本执行真实 clap 测试，现有系统烟测保留两轮 RPC 并新增无 RPC 轮。只影响独立网络 CI，不改变桌面、API 或安装包。

**Tech Stack:** Rust 1.95.0、clap、PowerShell 7、GitHub hosted Windows 2025。规格见 `../specs/2026-12-07-network-no-rpc-design.md`。

---

### Task 1: 源码补丁

**Files:** `engines/network/easytier-windows.patch`；固定上游的 `easytier/src/core.rs` 和 `easytier/locales/app.yml`。

- [x] 先在现有 `core::tests` 中添加真实解析器测试，再添加实现；本机禁止 Cargo，执行结果由 hosted CI 确认，不能声称本机完成 Rust 红绿测试。

```rust
#[test]
fn test_disable_rpc_flag() {
    let defaults = Cli::try_parse_from(["easytier-core"]).unwrap();
    assert!(!defaults.rpc_portal_options.disable_rpc);
    let disabled = Cli::try_parse_from(["easytier-core", "--disable-rpc"]).unwrap();
    assert!(disabled.rpc_portal_options.disable_rpc);
    let explicit = Cli::try_parse_from([
        "easytier-core", "--disable-rpc", "--rpc-portal", "127.0.0.1:15888",
    ]).unwrap();
    assert!(explicit.rpc_portal_options.disable_rpc);
}
```

- [x] `RpcPortalOptions` 添加 `#[arg(long, help = t!("core_clap.disable_rpc").to_string())] disable_rpc: bool`，帮助文字说明 API RPC、配置服务器及 DNS RPC 的范围。
- [x] `run_main` 原位置以函数作用域变量持有服务：

```rust
let _rpc_server = if cli.rpc_portal_options.disable_rpc {
    None
} else {
    Some(ApiRpcServer::new(
        cli.rpc_portal_options.rpc_portal,
        cli.rpc_portal_options.rpc_portal_whitelist,
        manager.clone(),
    )?.serve().await?)
};
```

- [x] 按现有 LF 补丁方式生成五路径 patch，核对只增加两个上游路径；`git apply --check`、应用、逆向及上游恢复干净。

### Task 2: 构建与真实系统检查

**Files:** `scripts/build-network-core.ps1`、`scripts/smoke-network-core.ps1`。

- [x] 构建路径门槛限定排序后的五个路径，继续拒绝缺少、多出、重复、二进制或格式错误项。Rust release 构建后运行：

```powershell
cargo +1.95.0 test --release --locked --target x86_64-pc-windows-msvc --package easytier --lib --features mimalloc core::tests::test_disable_rpc_flag -- --exact
```

- [x] 检查该命令 exit status，输出须匹配 `test result: ok. 1 passed; 0 failed;`；零测试不能算通过。保留两份实际 PE `/IMPORTS` 门槛与 Wintun 签名/字节门槛。
- [x] 将烟测循环扩大为三轮，前两轮沿用原参数及 `Read-Node`；第三轮参数为 `--config-file - --disable-rpc --console-log-level error --file-log-level off`，沿用 stdin 秘密配置。三轮都验证存活 PID、TUN、IPv4、路由及无关配置保护。
- [x] 第三轮通过 `Get-NetTCPConnection -State Listen | Where-Object OwningProcess -EQ $script:core.Id` 断言零监听，前后均检查核心存活。前两轮继续核对指定 loopback/PID/端口。
- [x] 保存精确自有 PID，停止后同时断言该 PID 全部 TCP 监听、自有网卡/IP/路由消失；原先指定 RPC 端口清理检查也保留。两种 `et_` 哨兵最终精确删除；预期完整报告为 10 项。
- [x] 本机只做两个脚本 parser、路径/导入门槛合成输入、patch 正逆应用和环境拒绝检查，不运行上游 Cargo/core/CLI，不改本机网络。

### Task 3: 复核与记录

**Files:** `docs/validation.md`、本计划及规格、既有草稿 PR #1。

- [x] 独立规格复核，再进行代码质量复核；处理具体问题后再提交。
- [x] `7e71ccc` 两条 CI 全部完成，实际 run、安装包与摘要已核对并回填 PR；新代码与规格一起提交到当前开发分支，不创建重复 PR，新提交 CI 另核。
- [ ] 检查新提交实际 CI：Rust 恰好 1 项、两份 PE 导入门槛、网络 10 项；普通 CI 的 Linux/Windows/服务镜像及安装包记录另核。
- [ ] 更新现有 PR 的实际提交、run/产物链接与范围；不声称已完成应用自有入网、本机用户 IPC 鉴权或真实跨省串流，不为最终结果再生成文档提交。
