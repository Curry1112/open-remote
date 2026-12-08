# Controlled EasyTier Core Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 从固定上游源码构建受控 Windows EasyTier 核心，并在一次性 GitHub Windows VM 实测 TUN 创建、自有进程终止与无关配置保护。

**Architecture:** 外部固定 checkout + 三个文件的受限补丁，PowerShell 构建与真实系统检查脚本，独立 CI job。桌面/API/安装包不变，网络核心不分发。设计见 `../specs/2026-12-07-network-core-design.md`。

**Tech Stack:** PowerShell 7、Rust 1.95.0/MSVC、protoc 33.1、EasyTier v2.6.4、Wintun、GitHub Actions。

---

### Task 1: 固定构建

**Files:**
- Create: `.gitattributes`（补丁固定 LF，diff context 的空格不按源码空白报错）
- Create: `engines/network/easytier-windows.patch`
- Create: `scripts/build-network-core.ps1`
- Create: `.github/workflows/network-core.yml`

- [x] 生成删除设计中五组隐式副作用调用的补丁，保留其余 TUN 行为；对原始固定 checkout 运行 `git apply --check`。
- [x] 构建脚本先验证 hosted Windows、精确 HEAD 和干净源码，再校验 protoc ZIP 与 Wintun 字节及有效 WireGuard 签名。失败不能继续执行下载内容。
- [x] 实现补丁精确路径检查与显式 `PROTOC`，由 runner 执行以下命令；实际构建结论见 Task 3：

```powershell
cargo +1.95.0 build --release --locked --target x86_64-pc-windows-msvc --package easytier --bin easytier-core --bin easytier-cli --features mimalloc
```

- [x] 实现 core/CLI/Wintun 复制到独立 `local/network-core`，写出不含配置的 `build.json`，记录上游、补丁、protoc 和实际 PE 摘要。
- [x] workflow 固定官方源码 SHA，安装明确 Rust 版本，执行两个脚本；仅在相关 paths 或手工触发，不上传网络 PE/DLL。设置总时限；CI 默认 token 只读。
- [x] 根据实际 PE/启动失败证据，移除 Windows 接口枚举与 fake TCP 的 Npcap 备用路径；补丁仅增加 `common/network.rs`、`tunnel/fake_tcp/netfilter/mod.rs` 两个已审查路径，保留默认 features。接口枚举失败返回空列表、WinDivert 失败直接报错，具体限制写入设计；补丁已正反应用验证，实际构建见 Task 3 的 P8。
- [x] 实现对实际 core/CLI 的 `dumpbin /IMPORTS` 门槛，拒绝普通及延迟导入中的 Packet/wpcap DLL；保留 `/DEPENDENTS` 诊断和真实 TUN 检查，不复制 Npcap DLL。合成输入和 P8 两份实际产物均通过。

### Task 2: 实际 TUN 与隔离检查

**Files:**
- Create: `scripts/smoke-network-core.ps1`

- [x] 首先加入宿主环境与管理员检查；本机运行脚本已立即拒绝：

```powershell
pwsh -NoProfile -File scripts/smoke-network-core.ps1
```

- [x] 实现校验构建 manifest 与实际 PE/DLL 摘要，选择未占用的随机网卡/RPC 名称，拒绝测试 /30 与任何已有非默认 IPv4 路由重叠。
- [x] 先写条件断言：未启动 core 时，自有网卡/IP/RPC 不存在；哨兵和既有系统配置可稳定快照。无关记录必须逐项保留，测试失败不打印其内容。
- [x] 用 `.NET ProcessStartInfo` 的参数数组及 stdin 写入一次性 TOML；原始输出仅内存排空。轮询具体实例的 CLI 与系统网卡、地址、路由/RPC，任何超时报告固定检查名；核心意外退出仅报告退出码和固定类别。
- [x] 实现启动中及停止后的比较：无关适配器、路由、DNS、持久防火墙规则和预先存在的 NetworkList 记录一致。哨兵名称含 `et_`，能检出原版跨实例清理回归。
- [x] 只终止持有的 Process；等待系统移除其网卡、IP、路由与 RPC，再以同名网卡重复一次。finally 停止进程，精确删除自建哨兵，不全局清理。
- [x] 报告通过检查名称和非秘密构建摘要；CI 日志不输出原始 TOML/NodeInfo/网络快照。上述运行断言的实际结果见 Task 3。

### Task 3: 审查、CI 与证据

**Files:**
- Modify: `README.md`
- Modify: `docs/validation.md`
- Modify: `docs/roadmap.md`
- Modify: `docs/architecture.md`
- Modify: `docs/modules.md`
- Modify: this plan

- [x] 在本机只做脚本 parser、补丁应用/逆向检查与脚本环境拒绝检查；不得启动核心或改变本机网络。
- [x] 独立规格审查后做质量审查，修复具体问题。另以 AST 只抽取纯函数验证空/多行排序、IPv4 范围、既有记录删除/变更检测和参数数组，不读取本机网络。新增路径与 PE 导入门槛另以 7 组路径、5 组导入输入验证；独立复核覆盖 19 组路径及 8 组导入输入。
- [x] 提交推送现有分支，观察新 network-core workflow 的真实构建及 TUN 结果；P6/P7 保留实际启动失败，P8 提交 `d9817c5` 已通过两个实际 PE 导入门槛及 8 项 TUN 检查，同提交普通 CI 全部成功。未跳过失败检查或放宽测试。
- [x] 按 P8 实际 CI 证据更新文档；保留应用入网、UAC、驱动共存及双端媒体缺项，明确 forced termination 和干净 runner 的范围。
- [x] 确认最终提交 CI 并更新现有草稿 PR #1；`7e71ccc` 的网络 8 项与普通 CI 全部通过，实际 run、产物和摘要已核对并回填 PR。不创建重复 PR、不合并或发布，最终记录未另生成文档提交。
