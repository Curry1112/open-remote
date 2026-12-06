# Protected Payload Verifier Implementation Plan

> **For agentic workers:** Use subagent-driven-development for the Go package, then independent specification and quality review. Steps use checkbox syntax for tracking.

**Goal:** 提供固定 Windows 机器路径的只读载荷校验，真实证明普通用户不能替换该测试载荷。

**Architecture:** 新的 `engines/network` Go module 复用已锁定的 x/sys/windows。生产包只读固定位置；同一网络 CI 在现有 TUN 清理之后用当轮真实构建作文件 fixture，不再编译核心或上传网络 artifact。

**Tech Stack:** Go 1.27.4、golang.org/x/sys v0.50.0、PowerShell 7、GitHub hosted Windows 2025。规格见 `../specs/2026-12-07-protected-payload-verifier-design.md`。

Task 1–2 的勾选表示实现与本机允许的检查已完成；真实文件、共享锁、普通账户和清理的运行验收单独记录于 Task 3，不能由纯输入测试代替。

---

### Task 1: 纯输入契约与原生只读实现

**Files:** 新建 `engines/network/go.mod`、`go.sum`、`manifest.go`、`manifest_test.go`、`policy_windows_amd64.go`、`policy_windows_amd64_test.go`、`payload_windows_amd64.go`。

```go
module open-remote/engines/network

go 1.27.4

require golang.org/x/sys v0.50.0
```

公共 API 限定为：

```go
func OpenInstalled() (*Payload, error)
func (p *Payload) Close() error
```

`Payload` 暴露经过检查的 `CorePath`，其余句柄私有。没有可传入目录的公共 API、shell、进程创建或安装入口。`Close()` 尝试关闭所有持有对象，并合并具体关闭错误。

- [x] 先写 manifest 严格结构/重复键/超限/来源与摘要，以及真实 SDDL 的纯输入测试；本机只运行这些测试，记录预期失败后实现。基本安全 SDDL 为 `O:BAG:BAD:P(A;;FA;;;SY)(A;;FA;;;BA)(A;;FRFX;;;BU)`。覆盖 NULL/缺失 DACL、不可信 owner、有效普通 SID 写/删除/WRITE_DAC/WRITE_OWNER、未知 ACE、inherit-only 及卷根例外。
- [x] 实现最多读取 16 KiB 的严格 JSON，来源常量与当前构建脚本一致。只允许三个固定文件摘要，拒绝未知/重复键与尾随值；摘要格式固定小写 64 位十六进制。
- [x] 实现 owner/DACL 检查，只解释基本 allow/deny，保留合法 inherit-only；所有对象 owner 接受 System、Administrators 或固定 TrustedInstaller SID。产品目录及文件要求 SE_DACL_PROTECTED，系统祖先不要求。不能将允许创建子目录的卷根规则用在 Program Files 或载荷目录。
- [x] `OpenInstalled()` 从 KnownFolder X64 获取固定目录，逐个打开所有路径组件并持有；不能跳过任何中间目录。系统祖先及产品目录禁止 delete sharing，文件只允许 read sharing。以同一句柄读取属性、SD、最终路径和内容；拒绝 reparse、非普通磁盘文件、多硬链接、路径不符和不可信直接子项。
- [x] 从打开的 `build.json` 读取记录，再从已打开的 core/CLI/Wintun 计算 SHA256；所有错误路径释放已持有对象，不打印原始文件或安全描述符。
- [x] 本机纯输入测试和 `go vet`/编译通过后交规格复核；不在本机调用 `OpenInstalled()`。

本机允许的命令：

```powershell
go -C engines/network test -run '^(TestManifest|TestDescriptorPolicy)$' -count=1 -v ./...
go -C engines/network vet ./...
go -C engines/network test -c -o D:/Chatcodex/open-remote/local/network-payload.test.exe
```

本机不执行生成的 test EXE，不运行模块全部测试。

### Task 2: 一次性 VM 原生文件与普通账户检查

**Files:** 新建 `engines/network/payload_windows_amd64_test.go`、`scripts/smoke-network-payload.ps1`；修改 `.github/workflows/network-core.yml`。

- [x] 实际文件测试 `TestInstalledFixture` 首先要求 hosted Windows、管理员、本次测试环境开关、有效构建来源路径，固定目标不存在。只使用当轮 `local/network-core` 的三个实际文件与 `build.json`，不执行任何 PE。
- [x] 用 `CreateDirectory` 和 `CreateFile(CREATE_NEW)` 的 `SecurityAttributes` 在创建时指定 owner BA 和受保护 DACL，记录每个实际成功创建的对象。finally 只精确删除这些对象；未知内容导致保留并报错，不递归删除目录。
- [x] 覆盖成功验证、额外可信声明文件、缺少/损坏/未知 JSON、可写目录/文件、不可信 owner、子目录/重解析点、多硬链接、额外可写 DLL、冲突写句柄和持有期写/替换/rename/delete 失败；失败后仍可精确清理证明句柄释放。
- [x] hosted 脚本在任何修改前检查环境/管理员。使用随机唯一名称创建本次普通本地账户，不加入管理员；密码随机生成，仅经子进程环境传递。Go 测试用测试专用 `LogonUserW(LOGON32_LOGON_NETWORK)` 绑定获得真实用户 token，确认非管理员后，在固定 OS thread 上 `SetThreadToken`。
- [x] 普通 token 在未受共享锁影响时可只读 `OpenInstalled()`；实际 write/create/replace/rename/delete/WRITE_DAC 全部拒绝。必须先恢复进程身份再继续测试；若 `RevertToSelf` 失败，立即结束测试进程，不能解锁该线程并继续运行。
- [x] 显式检查 GetTokenInformation(TokenElevation) 的返回错误及长度、IsMember(BA) 的错误和结果；GetTokenGroups().AllGroups() 不得出现 BA SID，包括 deny-only。不能使用查询失败即返回 false 的 IsElevated() 证明非管理员，也不能用 UAC 过滤管理员代替普通账户。SetThreadToken 后读取有效 thread token，核对 TokenUser 等于本次账户 SID。普通用户攻击必须得到 ERROR_ACCESS_DENIED；不存在、错误参数或 sharing violation 不算 ACL 通过。
- [x] 脚本 finally 按精确 SID 删除本次账户，清除密码环境变量。没有 rerun、fallback 或跳过权限检查。脚本先立即拒绝普通开发机，root 本机仅解析和验证此早期拒绝。
- [x] network workflow 的两处 paths 加入 `engines/network/**` 和新 smoke script。现有 Rust build、解析器测试、导入门槛与三轮 TUN 步骤不变；其后 setup-go 使用新 module 的版本文件并运行新脚本。保持只读 token、不上传网络 PE。

```yaml
- uses: actions/setup-go@v6
  with:
    go-version-file: engines/network/go.mod
    cache-dependency-path: engines/network/go.sum
- name: Verify protected payload files and ordinary-user boundary
  run: ./scripts/smoke-network-payload.ps1
```

### Task 3: 审查、CI 与现有 PR

**Files:** 本规格/计划、`docs/architecture.md`、`docs/validation.md`、现有草稿 PR #1。

- [x] 独立规格审查后质量审查，修复 CorePath 名称和 Unicode 文件名匹配两项阻断；确认生产代码没有写文件/ACL、shell、进程创建、服务或网络调用。
- [ ] 等待上一片 `4af45f5` 两条 CI 完成并把准确记录写到 PR，避免混用证据；提交本片代码、规格与计划后推送既有分支。
- [ ] 跟踪新提交的 Rust 1 项、两份实际 PE 门槛、网络 10 项及原生文件/普通账户测试；检查脚本清理实际成功，不把纯 SDDL 测试当作普通用户权限验收。
- [ ] 普通应用 CI、安装包和服务镜像另核；实际 run/产物/摘要只回填现有 PR，不为结果再生成文档提交。保留安装器、UAC/helper、应用入网、双端媒体与跨省延迟未验收边界。
