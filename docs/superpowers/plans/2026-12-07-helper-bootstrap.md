# Network Helper Bootstrap Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 从固定受保护安装启动一次性管理员 helper，以真实进程身份认证一个本地管道，完成固定检测并确认退出；不启动 EasyTier 或修改网络。

**Architecture:** 一个安装到机器固定目录的 `network-helper.exe`，仅有无 stdin 输入的 `probe-v1` 与提权的 `hello-v1 <brokerPID> <suffix> <creationTime>`。runas 前取得 broker 原始创建 FILETIME，管理员端在同一持有进程句柄上先核对，防止 UAC 长等待后的 PID 复用。复用受保护载荷句柄、setup 原子创建/精确删除、既有 x/sys 与 Go IOCP；单实例管道只交换 hello/authenticated/exit，普通入口从已验证协议状态决定固定结果。安装清单从十项变十一项，core 的三产物 build.json 不变。

**Tech Stack:** Windows amd64、固定 Go 1.27.4、`golang.org/x/sys v0.50.0`、Go `os.File`/IOCP、Windows token/进程/命名管道 API、PowerShell 7、一次性 GitHub-hosted Windows-2025 VM。规格：`docs/superpowers/specs/2026-12-07-helper-bootstrap-design.md`。

---

## 执行边界与前置证据

工作目录为 `D:/Chatcodex/open-remote`；下文文件名相对此仓库。root 已审阅计划，生命周期契约经两次独立复核通过。用户已经授权继续产品开发与例行实现选择；这里不是新的用户确认门槛。前置基线已完成核实，开始按本计划实施；原生执行仍仅限一次性 hosted VM。

准确前置 head 为 `99ff0b3167965f89c6705309b3cef33e1af7f6ec`；[网络 CI 47790494467](https://github.com/Curry1112/open-remote/actions/runs/47790494467)和[普通 CI 47790494236](https://github.com/Curry1112/open-remote/actions/runs/47790494236)均 `completed/success`。网络于北京时间 2026-12-07 18:02:40 完成；独立审查顺序读完 2411 行，root 另核对 API、实际 merge/head 同树、精确测试名单与清理。notice 26、fresh binding 两目录、descriptor、Rust 精确 1、两个 PE、network 15、payload 7 顶层 + 100 子例 = 107 PASS、全部 setup 29 原生子例均通过，无 FAIL/SKIP；setup 实际 SHA256 `55b7ecedfe9dcbe9563419c31983b1d4788151311532ccb97f307c5df8834264`，账户、setup/test EXE 和自有网络资源清理成功，无网络 artifact。完整网络文本日志 SHA256 `88102ad0e4447c389d2bf3df18c699ba8f0651e0d8fb63b11649c516f35c5bdc`。两组 checkout 均为 merge `3fe93c3e9fcddb2069c9f86213e873db1f09d612`，树 `bf3f2bcd22cbb03a4f7919ce18ac0dee744da7a9` 与准确 head 一致。普通 CI 三任务完整日志、八份证据摘要和 artifact `16047476716` 的 API/上传 ZIP 摘要已核对；fresh 108、桌面 15、文件 5、安装态 16、生命周期 8 通过，Go transfer 为缓存结果。artifact 未下载重算，无 inner EXE 摘要，未签名桌面产物不含网络载荷。**root 确认前置门槛已满足，以下 bootstrap 实现现在开放。** 历史 `cf92c1d` 的 assets 链接扫描失败、setup 实际 0/29 保留，不替代当前结果；后续 helper 仍须自身准确新 head 的完整两组 CI。

本机仅允许明确筛选的纯输入测试、格式、vet、compile-only、PS AST 与普通机器立即拒绝检查。禁止执行编译出的 helper/setup/native test EXE，禁止调用 `OpenInstalled`/`Install`/`Uninstall`、Cargo、真实核心、现有组网、服务、驱动、路由、DNS 或防火墙。原生红/绿只在一次性 hosted VM，不为本机 TDD 运行真实网络或提权。

不新增依赖、不改 EasyTier 补丁、core build.json、Electron/preload/renderer、管理服务、现有诊断入口或用户网络配置。本片无无人值守服务、网络配置/密钥输入、任意路径、安装覆盖/升级、测试环境后门或 UAC 弹窗超时。

## P12 原生失败后的最小修复

- [x] 完整审计准确 `f32f1a7` 的两组 CI；普通 CI 成功，网络 CI 在 mandatory medium token 初始化失败，helper 仅 2/31、setup 原生 0/31，失败和清理边界保留于 `docs/validation.md`。
- [x] 核对所有共享 caller、固定 x/sys 结构和固定 Go 的进程创建路径：受限 token 继承源 handle 访问权限；仅增加 `TOKEN_ADJUST_DEFAULT | TOKEN_ASSIGN_PRIMARY`，分别用于设置完整性级别和 `CreateProcessAsUser`，不增加其他权限、不放松真实身份检查。checkptr 八套纯测试 251 PASS、0 FAIL/SKIP，tagged vet/test-c 退出 0；检查 EXE 未执行且已删除。
- [ ] 独立审查最小 diff 后提交推送，逐项审计修复后准确新 head 的普通及网络 CI。必须实际越过原失败点并完成全部 31 helper / 31 setup 子例与清理，不能以本机编译或 P10 代替。

## 文件与职责

本片本机检查记录：明确筛选的八个 pure suite 在普通与 `checkptr=2` 模式各有 251 个 PASS 记录、0 FAIL/SKIP；normal/tagged vet、两份测试 EXE 与 helper/setup CLI 的 compile-only 均退出 0。四个 PowerShell 脚本 AST 和普通开发机立即拒绝、两个 path filter 及 build → helper → setup 顺序已核对。所有 Go 命令使用缓存固定 Go 1.27.4、禁用模块网络访问；tagged embed 仅为忽略目录中的十一份 marker mock，inventory 无效，检查 EXE 从未执行且已删除。独立规格审查发现的 BOOL 返回值宽度及截断 TokenGroups header 转换已最小修正并通过上述纯检查。原生 fixture、真实安装构建、准确新 head 的两组 CI 仍须逐项取得证据，不能从这些本机结果推定通过。

独立质量审查已对冻结后的 31 个原生 fixture 与 smoke 契约逐名核对，未发现剩余具体缺陷；ordinary 场景已改为真实受限子进程执行固定安装 helper，防止测试 image 路径拒绝掩盖管理员检查。纯 notices 回归 26 项通过。规格和质量结论均仅为静态审查，不改变下方原生验收门槛。

| 文件 | 职责 |
| --- | --- |
| `engines/network/helper_protocol.go` / `_test.go` | 整理未接入草稿；严格两角色参数、三帧及类型明确的固定 outcome；删除 stdin bootstrap wrapper。 |
| `engines/network/helper_identity.go` / `_test.go` | 纯身份快照比较；直接匹配先行、仅必要时查询 linked identity；不执行原生 API。 |
| `engines/network/administrator_windows_amd64.go` | 从 setup 原样提取有效管理员基础检查，setup 保留原错误标记。 |
| `engines/network/helper_identity_windows_amd64.go` | 从持有的进程取得原始创建 FILETIME，再从 token 取得 SID、AuthenticationId、SessionId、logon SID 和提升状态；关闭 linked token。 |
| `engines/network/helper_pipe_windows_amd64.go` / `_test.go` | 固定 SD、单实例 overlapped 管道、连接完成/取消、IOCP 包装、deadline 和受控 peer PID 查询；未 tagged 测试仅处理内存中的 SD 输入。 |
| `engines/network/helper_windows_amd64.go` | 固定安装/当前模块检查、ShellExecuteEx、两角色流程、10/10/5 秒生命周期、固定输出。 |
| `engines/network/cmd/network-helper/main_windows_amd64.go` | 仅将真实 argv/stdout/stderr 交给唯一命令入口并返回退出码。 |
| `engines/network/helper_windows_amd64_test.go` | `network_setup` tagged 的真实 hosted fixture 与明确必跑场景。 |
| `engines/network/helper_child_windows_amd64_test.go` | 同 tag、仅 `_test` 的显式 token 子进程角色与有限控制通路。 |
| `engines/network/payload_windows_amd64.go` | 仅在固定 helper 查询需要时复用现有持有对象；不改变公开 `OpenInstalled()` 的旧三产物契约。 |
| `engines/network/setup_manifest.go` / `_test.go` | 精确十一文件 inventory。 |
| `engines/network/setup_windows_amd64.go` / `_test.go` | 保留 setup 语义；管理员检查提取、十一项 fixture 和 helper 删除拒绝回归。 |
| `scripts/build-network-setup.ps1` | 同轮构建 helper、绑定字节、十一文件 embed、来源与许可。 |
| `scripts/smoke-network-helper.ps1` | 新 hosted/admin guard、原生 helper 必跑项、私有账户/子进程/文件精确清理。 |
| `scripts/smoke-network-payload.ps1` | 保留 unfiltered 普通测试执行，精确必需名单包含本片新增的三个 pure 顶层测试。 |
| `scripts/smoke-network-setup.ps1` | 保留原 29 场景，加 helper 损坏/缺失拒绝；仍是最后删除外部 setup 的脚本。 |
| `.github/workflows/network-core.yml` | 纯检查前置、新脚本两个 path filter、构建后先 helper 后 setup smoke。 |
| `docs/architecture.md`、`docs/roadmap.md`、`docs/validation.md`、`THIRD_PARTY_NOTICES.md` | 只记录本片实际完成范围、真实证据及仍未实现的应用入网。 |

### Task 0: 确认准确基线原生成功，冻结范围

**Files:** 本计划的执行记录；不修改代码或安装清单。

- [x] root 先审阅此计划，再用只读命令核对准确修正 head 的两组自动 CI，不 dispatch/rerun，不把 still-running 分类为 failed：

```powershell
$helperBaselineCommit = '99ff0b3167965f89c6705309b3cef33e1af7f6ec'
gh run view 47790494467 --json databaseId,headSha,status,conclusion,url
gh run list --workflow network-core.yml --commit $helperBaselineCommit --limit 10 --json databaseId,headSha,status,conclusion,url
gh run list --workflow ci.yml --commit $helperBaselineCommit --limit 10 --json databaseId,headSha,status,conclusion,url
```

- [x] 逐个核对实际 run 的 `headSha`、`status=completed`、`conclusion=success` 和真实步骤输出。网络门槛包括 Rust 精确 1 项、两个 PE 导入门槛、既有三轮 TUN 与两项 DLL 负测、payload 普通账户与精确清理、完整 notices/setup 构建、setup 全 29 个既有原生场景和账户/EXE 清理。只看绿色 job、旧 run、compile-only 或零测试不算通过。
- [x] 在执行记录写入该准确 SHA/两组 run URL/实际计数。若门槛尚未满足，停止在设计阶段，继续观察/修复基线，不扩大十文件契约。

### Task 1: 只实现本片需要的纯协议与身份关系

**Files:** `helper_protocol.go` / `_test.go`、新建 `helper_identity.go` / `_test.go`。

- [ ] 将未接入草稿参数返回值改为同一个严格两角色模型；`probe-v1` 恰好一个参数，永远不读取 stdin。`hello-v1` 恰好四个参数（动作、PID、suffix、creationTime），保留 PID/suffix 的所有规范形式检查；creationTime 是非零、无符号、无前导零的 canonical decimal uint64。PID、suffix、创建时间均为定位元数据，不能作为认证凭据。仅增加以下本片使用的私有边界，不加 start/config 能力：

```go
type helperArguments struct {
    probe bool
    brokerPID uint32
    suffix string
    brokerCreated uint64
}
func parseHelperArgs(args []string) (helperArguments, error)

type helperOutcome uint8
const (
    helperOutcomeAuthenticated helperOutcome = iota + 1
    helperOutcomeDenied
    helperOutcomeCancelled
    helperOutcomeTimeout
    helperOutcomeUnavailable
)
func encodeHelperOutcome(outcome helperOutcome) ([]byte, error)
```

- [ ] 删除 `parseBootstrapHello`；将其严格 JSON 有效/无效测试转为 `parseHelperFrame(..., helperHello)`，保留 1–256 字节、UTF-8、重复/escaped-duplicate、unknown/case/missing、尾随 JSON、错误状态、截断/超长 prefix、短写和底层 I/O 错误测试。新增无参数/额外参数/大小写变体 `probe-v1` 拒绝测试；`hello-v1` 缺 creationTime 或多参数必须拒绝。creationTime 纯参数测试在固定合法 PID/suffix 下，精确接受 `1` 与 `18446744073709551615`（MAX uint64，值不丢低位）；拒绝空串、`0`、`00`、`01`、`+1`、`-1`、`18446744073709551616`、空白前后缀、`0x1`、`1e3`、非 ASCII 数字。实现使用十进制 `strconv.ParseUint` 与非零/`strconv.FormatUint(value, 10) == raw` 规范检查，不能经时间转换或浮点。outcome 使用私有类型且零值无效，不再接受任意子进程 int 退出码；编码器拒绝零值及未知值。
- [ ] 写身份纯测试，再实现最小比较函数。AuthenticationId 从原生 LUID 一次性转换为 uint64；SID 使用已由系统取得的规范字符串，不接收请求字段：

```go
type helperIdentity struct {
    userSID string
    logonSID string
    authenticationID uint64
    sessionID uint32
}
func sameHelperLogon(a, b helperIdentity) bool
func matchHelperBroker(helper, broker helperIdentity,
    linked func() (helperIdentity, error)) error
```

```go
id := helperIdentity{
    userSID: "S-1-5-21-100-200-300-1001",
    logonSID: "S-1-5-5-100-200",
    authenticationID: 0x64000000c8,
    sessionID: 1,
}
queried := false
err := matchHelperBroker(id, id, func() (helperIdentity, error) {
    queried = true
    return helperIdentity{}, errors.New("must not query")
})
if err != nil || queried { t.Fatal("direct logon must not query linked token") }
```

- [ ] `TestHelperIdentity` 覆盖直接匹配、必要时精确 linked 匹配、同 SID 不同 AuthenticationId、不同 SessionId/logon SID/User SID、缺少关联、关联错误、不匹配关联；helper 与 broker 的 User SID/Windows SessionId 必须相同，不能借匹配另一用户的关联 token 放行。仅直接匹配失败时调用 linked callback；成功与失败返回固定错误，不含输入。
- [ ] 先运行下方明确筛选命令确认新测试在缺实现时失败，再实现后确认通过；不运行整个含 native fixture 的 test suite。

```powershell
$env:GOPROXY='off'
$env:GOSUMDB='off'
$env:GOTOOLCHAIN='local'
$helperGoExe='C:/Users/pc/go/pkg/mod/golang.org/toolchain@v0.0.1-go1.27.4.windows-amd64/bin/go.exe'
& $helperGoExe -C engines/network test -mod=readonly -run '^(TestHelperProtocol|TestHelperIdentity)$' -count=1 -v
```

预期：两项精确顶层测试与全部子例 PASS；无 native 入口或安装内容访问。

### Task 2: 真实 token/进程身份与固定 pipe SD

**Files:** 新建 `administrator_windows_amd64.go`、`helper_identity_windows_amd64.go`、`helper_pipe_windows_amd64.go`；修改 `setup_windows_amd64.go`；纯输入测试放入 `helper_identity_test.go` / 新 `helper_pipe_windows_amd64_test.go`。

- [ ] 将现有 `setupAdministrator()` 的有效 membership/thread-token/elevation 检查原样提取为私有 `effectiveAdministrator() error`，用 `runtime.LockOSThread()` / `defer runtime.UnlockOSThread()` 覆盖完整检查；只在 `ERROR_NO_TOKEN` 时回落 process token。setup wrapper 继续以 `errors.Join(errSetupAdministrator, err)` 保留 `errors.Is` 契约和原检查顺序。helper 管理员角色在读取固定安装/打开 broker/创建管道前调用它；不启用新特权。
- [ ] 实现以下原生身份边界。进程句柄只请求 `PROCESS_QUERY_LIMITED_INFORMATION | SYNCHRONIZE`，取得后检查未退出，并持续持有；管理员验证 broker 时，从该同一 handle 先查创建时间再查 broker token，不能重新按 PID 打开另一个 handle。每次原生 API 失败或 token 长度/返回值不符均失败：

```go
func helperProcessCreated(process windows.Handle) (uint64, error)
func helperProcessIdentity(process windows.Handle) (helperIdentity, error)
func helperLinkedIdentity() (helperIdentity, error)
func helperProcessElevated(process windows.Handle) (bool, error)
```

`helperProcessCreated` 调用 `GetProcessTimes`，只将返回 creation FILETIME 的原始 DWORD 合并为 `uint64(creation.HighDateTime)<<32 | uint64(creation.LowDateTime)`；API 失败或零值拒绝。禁止 FILETIME → Unix/nanoseconds/time.Time/浮点/日期格式化转换后再比较。取得 TokenUser、TokenStatistics.AuthenticationId、TokenSessionId，以及 TokenGroups 中标记 `SE_GROUP_LOGON_ID` 的唯一 logon SID；缺少/歧义均失败。linked token 从当前已提升 helper 的系统查询取得，读取同样快照后关闭，不能从 PID 参数/JSON/环境构造。broker 只查本轮返回 helper 进程的提升、User SID、Windows SessionId，不需要查其 linked token。
- [ ] TokenUser/TokenGroups 的变量查询保留实际缓冲和成功返回长度，先核对头部、组数组及 SID 落在返回缓冲内，再解引用或转换；规范 SID 字符串为空时拒绝。固定 x/sys 的 `GetTokenUser`/`GetTokenGroups` 便利方法丢弃成功返回长度，`AllGroups` 直接信任组数，不能据其返回非空就声称已兑现长度校验。不增加通用 token 抽象或重试。
- [ ] x/sys 没有 `TOKEN_STATISTICS` 结构时仅按 SDK 补完整私有 ABI（Windows amd64 大小 56、AuthenticationId offset 8）；在已有 pure 顶层测试内以子例断言大小/offset。固定大小的 elevation、session、statistics、linked token 均直接用现有 `GetTokenInformation` 并核对返回长度；不用吞掉原错误的 `Token.IsElevated` 或不检查返回长度的 linked-token 便利方法，linked handle 必须非零且关闭。
- [ ] 固定 pipe mask 与 SD，并先建立 `TestHelperPipePolicy` 纯安全描述符输入检查：

```go
const helperPipeAccess uint32 = 0x12019b
// brokerLogonSID comes only from a verified OS token snapshot.
func helperPipeSDDL(brokerLogonSID string) string
```

```text
O:BAG:BAD:P(A;;GA;;;SY)(A;;GA;;;BA)(A;;RC;;;OW)(A;;0x12019b;;;S-1-5-5-100-200)S:(ML;;NW;;;ME)
```

上例使用固定测试 logon SID `S-1-5-5-100-200`；production 值只能来自已验证 broker 的 token。测试 owner=BA、protected DACL、SY/BA 完整权限、OWNER_RIGHTS 仅 READ_CONTROL、唯一 broker-logon ACE 的 mask 正好 `0x12019b`、medium/NW label；断言 mask 不含 `0x4`、WRITE_DAC、WRITE_OWNER。该 mask 包括数据、EA/属性、READ_CONTROL、同步，不能将文案误写成只有数据位。SDDL 只用内存中的固定测试 SID；不检查本机对象。
- [ ] 本机运行精确 pure tests、normal/tagged vet 与 compile-only；有效普通账户/线程 token 的真实拒绝仍由既有 hosted setup ordinary-user 子例验证，不在本机 impersonate 或枚举 token。

### Task 3: 一条有界 overlapped 管道，不加依赖

**Files:** `helper_pipe_windows_amd64.go`；后续 Task 6 的真实测试。

- [ ] 实现一个 server 创建和一个 client 打开边界，返回的 `*os.File` 由调用者关闭，出错关闭本函数已取得的全部句柄：

```go
func createHelperPipe(suffix, brokerLogonSID string,
    broker windows.Handle, deadline time.Time) (*os.File, error)
func openHelperPipe(suffix string,
    helper windows.Handle, deadline time.Time) (*os.File, error)
func helperPipePeerPID(pipe *os.File, queryClient bool) (uint32, error)
```

- [ ] server 固定 `\\.\pipe\OpenRemote.Helper.v1.<suffix>`；`PIPE_ACCESS_DUPLEX | FILE_FLAG_FIRST_PIPE_INSTANCE | FILE_FLAG_OVERLAPPED`、byte mode、`PIPE_REJECT_REMOTE_CLIENTS`、`maxInstances=1` 和 Task 2 SD 一次创建。已存在/首个错误对端失败，不另起名字或第二实例。client 用精确 `helperPipeAccess`、overlapped 与 `SECURITY_SQOS_PRESENT | SECURITY_IDENTIFICATION` 打开，不能使用 GENERIC_WRITE。
- [ ] server 先用独立、初始未触发的 manual-reset event/OVERLAPPED 完成 `ConnectNamedPipe`；以 `runtime.Pinner` 固定 outstanding OVERLAPPED 至最终完成收回后才 Unpin。正常成功及 `ERROR_PIPE_CONNECTED` 均按真实状态处理，仅 `ERROR_IO_PENDING` 等待连接 event 或持有 broker 的退出，受绝对 deadline 限制；明确检查 wait 返回状态，不能因 `WAIT_TIMEOUT` 的 error 为 nil 而当成功。超时/退出时 `CancelIoEx(handle, &overlapped)` 后收回最终完成状态，包含 Cancel 返回 `ERROR_NOT_FOUND` 的完成竞争，再关闭 event/释放 OVERLAPPED 存储，不能将仍 pending 的操作交给 Go poller。
- [ ] 连接完成才 `os.NewFile` 接管 owned handle，检查 `SetDeadline` 成功；失败（包括 `os.ErrNoDeadline`）关闭并拒绝，不退回同步/无期限 I/O。`NewFile` 忽略内部 poller Init 错误，查询 completion notification mode 失败时也可能留下无 deadline 的 event 路径，因此非 nil 返回值本身不证明 IOCP 可用。client 仅对真实启动期间的管道尚不存在作有界等待；每次观察 helper 退出并保留同一绝对 deadline，其他访问/实例/认证错误直接失败，不做通用重试。
- [ ] peer PID 查询经 `SyscallConn().Control` 在受保护句柄生命周期中调用 `GetNamedPipeClientProcessId`（server 端）或 `GetNamedPipeServerProcessId`（client 端），分别核对 Control 自身错误与 callback 内捕获的 PID 查询错误，不能缓存可并发关闭的句柄数字。**任何 pipe 上禁止调用 `File.Fd()`；该限制不扩展到现有磁盘文件的 `Fd()` 使用。** 固定 Go 1.27.4 `os.NewFile`/IOCP/`SyscallConn` 是此次实现依据；不引入 go-winio，不修改 go.mod/go.sum。
- [ ] 本机仅 compile-only/vet。原生红测在 Task 6 明确覆盖 deadline 能力、Connect 取消 drain、Close 取消 pending runtime Read、单实例和 peer PID，不用源码断言代替实际结果。

### Task 4: 接通无输入 probe → UAC → 三帧 → 实际退出

**Files:** 新建 `helper_windows_amd64.go`、`cmd/network-helper/main_windows_amd64.go`；必要时仅复用 `payload_windows_amd64.go` 的固定子项句柄。

- [ ] 最小命令边界如下；只导出一个 CLI 入口，不导出可选路径、launch hook、timeout 或环境配置：

```go
func HelperMain(args []string, stdout, stderr io.Writer) int
func probeHelper() helperOutcome
func serveHelper(brokerPID uint32, suffix string, brokerCreated uint64) error
func installedHelper(payload *Payload) (*os.File, error)
func exchangeHelper(helper windows.Handle, suffix string,
    connectDeadline time.Time) error
```

`main` 仅 `os.Exit(network.HelperMain(os.Args[1:], os.Stdout, os.Stderr))`。唯一管理员分派为 `serveHelper(parsed.brokerPID, parsed.suffix, parsed.brokerCreated)`，不能丢弃第 4 参数或改用当前按 PID 查询值覆盖。这里 `parsed` 是 `parseHelperArgs(args)` 的成功返回值。不读取 stdin；stdin 保持打开也不能阻止命令进入既定动作。普通 probe 输出恰好一条固定 JSON；管理员通信角色不向继承 stdout 输出协议，失败 stderr 仅固定类别。非法 CLI 早于安装访问失败，输出固定 usage 类别与非零退出码。
- [ ] probe 调用 `OpenInstalled()`，`installedHelper(payload)` 在已保留直接子项中要求精确 `network-helper.exe` 并返回同一已验证文件；返回值借用 Payload 的句柄，不转移所有权，调用方不能单独关闭。probe 再核对固定路径和当前模块身份。从已验证句柄/名称取得目标，不从 `os.Args[0]`、环境变量或用户目录选提升来源。Payload 覆盖本次启动、认证、通信和有界退出观察；成功须在实际 helper 零退出后才释放，失败按下述统一收尾规则释放。当前模块不来自该受保护对象则 `deployment-unavailable`。不要求改 core `payloadNames[:3]` 或 hash schema。
- [ ] 使用 `crypto/rand` 生成 16 字节 suffix，固定小写 hex；在 runas 前通过 `helperProcessCreated(windows.CurrentProcess())` 保存本 broker 的原始创建 FILETIME，失败则不启动。参数仅按顺序为 `hello-v1`、当前 broker PID、suffix、`strconv.FormatUint(brokerCreated, 10)`；创建时间是从本进程获得的原始 uint64，不从环境/JSON/日期字符串取得。在固定 OS thread 正确初始化/释放 COM，调用固定绝对 exe 的 `ShellExecuteExW`，verb `runas`，工作目录固定受保护目录，使用 `SEE_MASK_NOCLOSEPROCESS` 及无消息循环所需的同步启动方式；不经 PowerShell/命令解释器。失败只按已知取消状态分类，未知系统错误为固定失败，不打印原错误。BOOL 成功且返回非空 process handle 时 probe 立即取得所有权，后续 PID/身份/pipe 检查失败仍统一收尾；`exchangeHelper` 只借用，不关闭该 handle。成功却空 handle 失败，不能声称 helper 未创建或已经清理；BOOL 失败只按即时 last-error 分类，不从失败输出字段建立进程关联。
- [ ] COM 在同一 `LockOSThread` 区间调用 `CoInitializeEx(COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE)`；固定 x/sys wrapper 把非零 HRESULT 都封为 error，`S_FALSE=1` 仍是初始化成功，须与 nil 一样配对 `CoUninitialize`。`RPC_E_CHANGED_MODE` 等失败直接拒绝，不能调用未配对的 Uninitialize 或换线程继续。`ShellExecuteExW` 仅按已核对 SDK 的完整 Windows amd64 `SHELLEXECUTEINFOW` 结构定义最小私有 binding（大小 112、`nShow` 为 int32/offset 48、`hProcess` offset 104），在已有 pure 顶层测试内加 ABI 子例；`fMask=0x140`（NOCLOSEPROCESS|NOASYNC）。返回值按 BOOL 判断，只有零时读取 last-error，取消仅认 `ERROR_CANCELLED`，不用 `ShellExecuteW` 的大于 32 语义。不引入通用 shell 包。
- [ ] helper 先验证有效提升管理员，再打开并持续持有 live broker process；在该同一 handle 调用 `helperProcessCreated`，必须与参数 `brokerCreated` 精确相等，失败/不等先于 broker token 查询和 pipe 创建拒绝。随后从该 broker handle 及 helper 自身进程取得双方真实 token，调用 Task 1 两分支身份匹配；仅成功后创建 pipe，ACL 来自 broker logon SID。真实 client PID 必须等于这个已核对创建时间且仍保留的 broker handle 的 PID；broker 的实际 server PID 必须等于 ShellExecuteEx 返回的 live helper handle。broker 还要求 helper 提升且 User SID/SessionId 相同。创建时间绑定不替代 token/peer PID 检查；所有检查先于 hello/回应。
- [ ] 固定阶段预算，不因分片延长：helper 从 server 创建起 10 秒 connect；broker 从 ShellExecuteEx 返回起 10 秒 connect；双方连接后一次设置整段三帧 10 秒绝对 deadline。broker 成功写出 exit 后设唯一的 5 秒退出观察绝对期限，保持 pipe 打开并等本轮 helper 实际退出。较早的 PID/token/pipe/协议失败则在错误确定并关闭本端 pipe（若有）时设该期限，停止并 join 自有监视任务后，在剩余预算内观察 helper 退出；正常退出观察超时进入失败收尾时也不重置期限或再加 5 秒。任何 process handle 都在相关监视任务停止并 join 后才关闭；`exchangeHelper` 不关闭借用句柄，最终由 probe 关闭其 process handle 和 Payload。退出观察超时返回固定失败并释放 probe 自有资源，不能宣称 helper 已退出或进程清理已完成；较早认证/协议失败不因随后退出码为 0 而变成成功。helper 等待时监视 broker 存活以中止通信，正常读完 exit 后自行退出，不等待 broker 退出。production 不要求 PROCESS_TERMINATE，不增加强杀、Job 或后台清理进程；不能留下 watcher 或关闭中的裸 handle 竞态。
- [ ] broker 状态严格为 `peer-authenticated → hello-written → authenticated-read → exit-written → exit-zero-observed` 才返回 `helperOutcomeAuthenticated`。EOF、非零/异常退出、退出超时不算成功；不得把 child exit code 直接传给 outcome encoder。退出码仅在最外层由固定 outcome 映射为 0/1/2/3/4；输出不超过 256 字节，不含 username/SID/path/token/请求/命令行。
- [ ] ShellExecuteEx 可以等待 OS 同意界面，这段没有应用自造的“UAC timeout”。broker 在同意期间已退出时，晚到的 helper 必须通过 live handle 与创建时间精确绑定拒绝原进程已死或 PID 已复用的情况，并保留既定存活监视/有界退出；同 logon 的替代进程也不能仅靠复用 PID 通过。此片不承诺关闭 OS 同意界面，也不启动 core、创建 Job、服务或网络。

### Task 5: 一次更新十一文件安装/构建契约，保持旧行为

**Files:** `setup_manifest.go` / `_test.go`、`setup_windows_amd64.go` / `_test.go`、`scripts/build-network-setup.ps1`、`scripts/smoke-network-setup.ps1`。

- [ ] 先修改 `TestSetupInventory` 独立显式名单与断言为 11，增加缺 helper、旧十项 inventory、错 case/Unicode/helper hash 的拒绝输入。保留测试自己的显式名单，不用生产 `setupNames` 生成期望来掩盖名单错误。先观察旧实现失败，再把固定集合更新为：

```go
var setupNames = [...]string{
    "easytier-core.exe", "easytier-cli.exe", "wintun.dll", "network-helper.exe",
    "LICENSE.open-remote.txt", "LICENSE.easytier.txt", "LICENSE.wintun.txt",
    "THIRD_PARTY_LICENSES.txt", "SOURCE.txt", "easytier-windows.patch", "build.json",
}
```

`build.json` 仍最后写；产品正好 11 文件，embed 目录正好 11 文件 + inventory.json。core manifest 仍严格只接收原三份文件摘要。已有目录（包括旧十文件安装）仍拒绝 install，不覆盖、不修 ACL、不自动卸载。
- [ ] 在 builder 原 hosted guard 和精确 Go 版本检查后，以同轮源码执行：

```powershell
go -C engines/network build -mod=readonly -trimpath -o ../../local/network-helper.exe ./cmd/network-helper
```

先要求该输出不存在，成功后读取/hash 同一当前文件，作为 `payloadBytes['network-helper.exe']`。复制前/后核对字节；记录其实际 SHA256、当前 project commit、构建命令、Go/x/sys 来源到 SOURCE.txt，复用现有完整 Go LICENSE 与 x/sys LICENSE/PATENTS 收集。inventory 绑定实际 helper，`build.json` 不增新字段。不上传 helper/setup/core/DLL，不接入桌面 resources。
- [ ] 修正 setup `install-and-uninstall` 的硬编码 `len(entries)==10` 和文字为 11；同时明确修改 `setup_windows_amd64_test.go` 当前第 409 行末写入检查的 `calls == 10` 为 `calls == 11`，以及当前第 467/468 行 postverify 的 `calls != 10` 与 `all ten writes` 为 11/`all eleven writes`，保持 core 首写、build.json 第十一项末写且全部写完才执行实际 corrupt-payload postverify。所有逐文件 descriptor、普通用户 write/create/replace/rename/delete/WRITE_DAC、完整 embedded hash 与 rollback 跟踪必须实际包含 helper。新增 `uninstall-rejects-corrupt-helper`、`uninstall-rejects-missing-helper`：前者修改已记录 fixture 的 helper 字节；后者精确移除本 fixture helper 后形成旧十项集合；在任何删除前拒绝且剩余成员 FileID/hash/SD 保持一致。只让 fixture 清理自己已记录的对象。
- [ ] `smoke-network-setup.ps1` 的 `$required` 保留现有全部 29 原生场景，并新增上述两项（共 31），不以计数替代精确名称：

```text
command-arguments
install-and-uninstall
preexisting-empty-directory
preexisting-file
preexisting-reparse
preexisting-sentinel-directory
ordinary-user
no-delete-sharing
stream-query-zero-file
uninstall-rejects-unknown-file
uninstall-rejects-subdirectory
uninstall-rejects-reparse
uninstall-rejects-writable
uninstall-rejects-readonly
uninstall-rejects-corrupt-core
uninstall-rejects-changed-manifest
uninstall-rejects-core-ADS
uninstall-rejects-directory-ADS
uninstall-rejects-long-ADS
install-rolls-back-partial-write
install-rolls-back-completed-write
install-rolls-back-postverify
rollback-owned
rollback-unknown
rollback-missing-identity
rollback-replaced-identity
rollback-readonly
rollback-file-ADS
rollback-directory-ADS
uninstall-rejects-corrupt-helper
uninstall-rejects-missing-helper
```

每项实际 full name 是 `TestSetupFixture/<name>`；保留 `TestSetupInventory`、`TestSetupStreamRecords`、`TestSetupFixture` 顶层 PASS 检查、零 SKIP 和脚本自身账户/EXE 清理。不要删除原场景来维持 29 这个旧数。

### Task 6: 真进程、真 medium 权限及精确 native fixture

**Files:** 新建 tagged `helper_windows_amd64_test.go`、`helper_child_windows_amd64_test.go`；新建 `scripts/smoke-network-helper.ps1`。

- [ ] 两个真实 fixture 文件使用 `//go:build network_setup`，顶层 `TestHelperFixture` 首先调用既有 hosted/admin/fixed-target guard。`TestHelperChildFixture` 只在测试 EXE 的明确私有 child marker 下运行；无 marker 直接返回，不用 SKIP。marker/角色只存在 `_test.go`，production CLI/环境没有 test role、pipe override 或启动 hook。
- [ ] 测试 harness 用真实 `CreateRestrictedToken` 从 runner token 构造 BA-disabled token，设置 medium integrity；为 x/sys 缺少的此 API 在 tagged `_test.go` 增加 SDK 九参数 ABI 的 lazy binding，使用 `DISABLE_MAX_PRIVILEGE=0x1`、禁用 BA SID、restricting SID count=0。IL 设置复用 `SetTokenInformation` / `Tokenmandatorylabel.Size()`。以 `exec.Cmd.SysProcAttr.Token = syscall.Token(primaryToken)` 启动测试 EXE：固定 Go 的 `syscall.StartProcess` 在 Token 非零时调用 `CreateProcessAsUserW`，restricted 场景不自写进程启动器。查询**子进程真实 token**，核对 medium IL、BA deny-only 且 `SE_GROUP_ENABLED` 清除、privilege 状态及 User/AuthId/Session/logon SID 保留；primary token 的 BA 属性用 `GetTokenGroups` / `AllGroups`，不能用要求 impersonation token 的 `Token.IsMember` 代替。任一失败则 fixture FAIL，不用 linked-token 缺失作为跳过理由。低 IL 负测由同一 fixture 另设 low integrity。不能在线程 impersonation 后未指定 Token 的 `exec.Command` 冒充非管理员 child。
- [ ] `foreign-account-denied` 单独使用专用本地账户与测试私有 `CreateProcessWithLogonW` binding（SDK 十一参数）；不将既有 LogonUser type 3 impersonation token 直接交给 `SysProcAttr.Token`，也不假定 DuplicateTokenEx 转 primary 就满足 foreign `CreateProcessAsUserW` 的 SeAssignPrimaryToken 权限。WithLogon 固定 logonFlags=0、绝对本轮测试 EXE、有限等待 role、hidden STARTUPINFOW（非 EX），不加载 profile，不继承控制/标准句柄；命令行和输出不得含凭据。child 的显式 Unicode 环境只含 `SystemRoot`（OS API 返回的 Windows 目录）与确需的 `_test.go` 私有 role；各条 UTF-16 NUL 结束、块末双 NUL，设置 `CREATE_UNICODE_ENVIRONMENT`，不继承 PATH/TEMP/CI 认证/fixture 密码。返回的 ProcessInformation.Process 是本轮真实 process handle，先核对存活、专用 User SID/token 与原始创建时间，再让 high installed hello 明确拒绝此 foreign broker。创建失败、错误 child 身份或访问测试 EXE 失败均为 fixture FAIL，不能计为 denied。测试 EXE/祖先的 RX 只在本轮自有 fixture 目录内明确设置，不改变 runner 公共目录 ACL，不假设 RUNNER_TEMP 的默认权限；finally 用返回的 handle 终止/等待自有等待进程，关闭 Process/Thread，按已记录身份清理自有对象，不启用/授予 runner 新特权。
- [ ] restricted 子进程创建后用固定 Go 的 `cmd.Process.WithHandle` callback 查询真实 token/原始创建时间或复制自有 handle，保留创建时的同一 process object，不重新按 PID 打开。所有必要 callback 在 `Cmd.Wait` / `Process.Release` 前完成；需要并发等待时先复制所需 handle。Go 自行关闭初始 thread handle 和 `Wait` 所管理的 process handle，fixture 只关闭自己持有的 token、控制通路及显式复制 handle。只用 `SysProcAttr.AdditionalInheritedHandles` 明确传递可继承的有限控制端点，不用不支持的 `Cmd.ExtraFiles`；`ParentProcess=0`，实际 `PROC_THREAD_ATTRIBUTE_HANDLE_LIST` 仅含三个标准句柄和该名单，成功启动后关闭父侧不再使用的控制副本。
- [ ] medium 测试 harness 从 high 侧通过持有的真实 medium broker process handle 调用 `helperProcessCreated`，启动真实 installed `hello-v1 <mediumBrokerPID> <suffix> <creationTime>`；第 4 参数是该原始 uint64 的 canonical decimal。除参数拒绝子例及专门 creation-mismatch 子例外，所有私有管理员角色正/负测 caller 均提供其目标 broker 的真实创建时间，不能沿用三参数调用。medium broker 已创建后，父侧用 `DuplicateHandle` 仅赋予 child-table 中本轮 helper 的 `PROCESS_QUERY_LIMITED_INFORMATION | SYNCHRONIZE`（`0x101000`）handle，再经私有 `_test` 控制通路发送该 child-table 数值；子进程调用 production `exchangeHelper`，并负责关闭自己的复制 handle，父进程不能将该数值当本地 handle 关闭。不把高 token、PROCESS_DUP_HANDLE、管理员能力或无关句柄传给 medium。继承/复制句柄用显式有限清单；fixture 按上述 Go/父/子所有权在 finally 关闭，保留 exact PID/handle 后才允许清理进程。
- [ ] high/high 正测实际执行固定安装的 `probe-v1`，让 production ShellExecuteEx 和三帧都运行；stdin 由 harness 保持打开、不给任何内容，命令仍必须完成。结果字节必须为唯一固定成功 JSON，stderr 不含原始系统信息，实际 helper/broker 均退出。它只证明已提升调用者路径，不证明 OS UAC UI 或真实 split-token。
- [ ] `TestHelperFixture` 必须逐项创建以下 31 个具名子例；脚本匹配全名 PASS，任一缺少/FAIL/SKIP 整体失败。先让未实现入口/权限/取消行为实际失败，再在 VM 用真实实现转绿：

| 子例名 | 必须核对的结果 |
| --- | --- |
| `command-arguments` | 无参/未知/多余参数及旧三参数 hello 失败，creationTime 非规范形式拒绝，stdin 无输入依赖；拒绝早于目标访问。 |
| `protected-probe-roundtrip` | 实际已安装 probe、ShellExecute 返回进程、runas 前保存的原始 broker 创建 FILETIME 在同一 live handle 匹配、双方 PID/token、三帧、固定唯一结果、真实零退出。 |
| `probe-image-not-fixed` | 同字节测试副本在用户可写 fixture 路径执行 probe，固定 deployment-unavailable，不提权。 |
| `probe-missing-helper` | 原三产物可校验但缺 helper 时，实际 production `installedHelper` 查询拒绝；该 fixture 在查询失败处停止，不调用 launch。不能声称从不存在的 installed EXE 完成了 CLI 负测。 |
| `ordinary-helper-denied` | 真实 medium/BA-disabled child 执行管理员角色，明确管理员拒绝，早于管道创建。 |
| `foreign-account-denied` | WithLogon 真正创建且核对专用账户的存活 broker，high installed helper 明确拒绝；创建失败不能作为拒绝证据，无仅 SID/session 回退。 |
| `broker-creation-mismatch` | 对仍存活、同 logon 且 token 本可授权的真实 broker PID，真实 installed 管理员 hello 使用合法但不同的非零创建 FILETIME；必须在 broker token 查询及 pipe 创建前固定拒绝，broker 仍存活且本次 pipe 未创建。正向 roundtrip 使用同一查询路径的精确时间作为控制。 |
| `wrong-client-pid` | 同 logon 的另一个真实 client 不能替代保留的 broker process。 |
| `wrong-server-pid` | broker 不接受与预期 live helper handle 不同的实际 server PID。 |
| `pipe-name-squatted` | 已存在本次已知 nonce 管道时 FIRST_INSTANCE 拒绝，不换名字。 |
| `pipe-second-instance-denied` | 已创建原生管道不能增加第二实例。 |
| `wrong-state-frame` | 真实 pipe 错状态/未知 JSON 拒绝，不能返回成功。 |
| `truncated-frame` | 真实 pipe prefix/body EOF 拒绝，释放所有资源。 |
| `connect-timeout` | 未连接时受真实固定 10 秒连接预算限制并取消 pending connect。 |
| `exchange-timeout` | 已连接无后续帧时受真实 10 秒整段预算限制。 |
| `fragmented-deadline` | 分片逐字节输入不重置整段 deadline。 |
| `broker-exit-before-connect` | 已持有 broker 退出，helper 不无限等待连接。 |
| `broker-exit-during-exchange` | broker 退出触发关闭，pending I/O 收回，helper 退出。 |
| `helper-abnormal-exit` | EOF/非零/异常退出不可映射 authenticated。 |
| `helper-exit-timeout` | exit 发出后故意 hung 的 helper 未退出，production exchange 的单次 5 秒退出观察失败，不报告成功或进程已清理；fixture 随后仅用自己独立保留且明确具有终止权限的本轮真实 process handle 终止并观察该 child 退出，不要求 medium 借用的 `0x101000` 句柄负责终止。 |
| `overlapped-deadline` | 实际 os.NewFile 包装后的 SetDeadline 成功、到期可识别；不接受 ErrNoDeadline。 |
| `connect-cancel-drained` | CancelIoEx 后最终完成状态已收回，event/OVERLAPPED 不先释放。 |
| `read-close-cancels` | 关闭 Go pipe 取消未完成 Read，等待 goroutine 实际结束，无泄漏。 |
| `restricted-medium-identity` | 显式 token 创建的真实 child 是 medium 且 BA-disabled，并核对同 logon 四字段。 |
| `restricted-medium-roundtrip` | medium child 用 production exchangeHelper、精确 mask 完成真实三帧。 |
| `restricted-medium-no-create-instance` | 真实 medium 对已创建的 production pipe 显式请求 `0x4`（FILE_CREATE_PIPE_INSTANCE），必须为 ACCESS_DENIED；同 case 可另查额外 server 创建，但不能把 maxInstances=1 产生的 PIPE_BUSY 当作 ACL 证据。medium 正向 roundtrip 以精确 `0x12019b` 成功作为权限控制。 |
| `restricted-medium-no-write-dac` | medium 的 WRITE_DAC 打开/更改 DACL 明确 ACCESS_DENIED。 |
| `restricted-medium-no-write-owner` | medium 的 WRITE_OWNER 明确 ACCESS_DENIED。 |
| `restricted-medium-owner-rights` | 同 case 使用 medium 用户为 owner、同 logon/medium label/其余 SD 相同的两个自有测试控制对象：无 OW ACE 时 medium 必须实际取得并使用隐含 WRITE_DAC；加 OW RC 后明确 ACCESS_DENIED。另检查 production pipe 的 BA owner/OW ACE，不能用 MIC 或不同 logon 拒绝冒充 OW 效果。 |
| `low-integrity-write-denied` | 同 logon 的真实 low-IL child 不能取得 production pipe 写访问，证明 medium/NW label 有效。 |
| `exact-cleanup` | 自有进程全部已退出、pipe 不再可连、固定安装已精确卸载、无关 fixture sentinel 不变。 |

只用 private fixture 的真实进程角色制造 hung/wrong peer；production 不添加暂停/故障 CLI。fixture 的故意 hung child 由其独立保留且明确具备终止权限的本轮真实 process handle 中止并观察退出，不按名称 kill，不把 fixture 清理记成 production probe 的退出保证；不操作服务/驱动/adapter。测试超时记录固定类别，命令行/SID/token/账户密码、原始输出和路径不进日志。
- [ ] 新 smoke 脚本入口完全沿用现有 hosted Windows/admin/no-args guard；先检查固定安装不存在、当前 setup/helper 输出及摘要存在，编译 tagged native test 到本轮 `RUNNER_TEMP` 已核对绝对子目录。创建专用普通账户，变量只在 VM 内存/限定环境存在，finally 清除。记录当前 setup/helper digest 后运行：

```powershell
go -C engines/network test -mod=readonly -tags network_setup -c -o $helperTestBinary
& $helperTestBinary '-test.v' '-test.count=1' '-test.timeout=180s' '-test.run=^(TestHelperFixture|TestHelperChildFixture)$'
```

`$helperTestBinary` 仅由脚本从已验证 RUNNER_TEMP 子目录构造，不是 CLI 参数。用具名 `$requiredHelperCases` 精确列出上表全 31 项（包括 `TestHelperFixture/broker-creation-mismatch`）；检查 `TestHelperFixture` 顶层及每个 `TestHelperFixture/<name>` PASS、退出码 0、零 SKIP，不能只查汇总 PASS。测试本体不打印 stdout 原文，只对固定白名单字节断言。
- [ ] finally 等待/关闭本轮进程与控制句柄，按已记录身份关闭管道；安装只有整目录仍符合本轮 embedded inventory 时才用外部 setup 精确 uninstall，未知变化保留并使任务失败。删除本轮账户并确认 SID 不再存在；仅按原身份/摘要删除 native test EXE、独立 staging helper EXE 和已核对空测试目录，无递归未知内容。**保留外部 `local/network-setup.exe` 给后续 setup smoke 使用**；最终由现有 setup smoke 核对摘要并删除它。清理失败不得吞掉或改为成功。

### Task 7: 本机静态验证、hosted 顺序和最终审查

**Files:** `.github/workflows/network-core.yml`、`scripts/smoke-network-payload.ps1`、上述文件、本片 spec/plan、`docs/architecture.md`、`docs/roadmap.md`、`docs/validation.md`、`THIRD_PARTY_NOTICES.md`。

- [ ] 本机只使用 cached exact Go，不下载/切换工具链。运行纯测试（含新 policy，不含 tagged fixture）和静态编译命令；逐项检查退出码为 0：

```powershell
$env:GOPROXY='off'
$env:GOSUMDB='off'
$env:GOTOOLCHAIN='local'
$helperGoExe='C:/Users/pc/go/pkg/mod/golang.org/toolchain@v0.0.1-go1.27.4.windows-amd64/bin/go.exe'
& $helperGoExe -C engines/network test -mod=readonly -run '^(TestPatchBindings|TestManifest|TestDescriptorPolicy|TestSetupInventory|TestSetupStreamRecords|TestHelperProtocol|TestHelperIdentity|TestHelperPipePolicy)$' -count=1 -v
& $helperGoExe -C engines/network vet -mod=readonly ./...
& $helperGoExe -C engines/network vet -mod=readonly -tags network_setup ./...
& $helperGoExe -C engines/network test -mod=readonly -c -o ../../local/helper-normal.compile-only.exe
& $helperGoExe -C engines/network test -mod=readonly -tags network_setup -c -o ../../local/helper-setup.compile-only.exe
& $helperGoExe -C engines/network build -mod=readonly -trimpath -o ../../local/helper-cli.compile-only.exe ./cmd/network-helper
& $helperGoExe -C engines/network build -mod=readonly -trimpath -tags network_setup -o ../../local/helper-setup-cli.compile-only.exe ./cmd/network-setup
```

tagged compile 如需 embed，使用 ignored、明确 compile-only 的十一文件 mock + inventory，不把它运行或称作真实载荷，不覆盖任何未知 ignored 文件。`TestPatchBindings` 使用基线修复后的 source-directory 锚定，不再由 process cwd 推测输入路径。`gofmt -l` 仅针对本片 Go 文件输出必须为空；`git diff --check` 无错误。
- [ ] PS AST 对 `build-network-setup.ps1`、`smoke-network-helper.ps1`、`smoke-network-payload.ps1`、`smoke-network-setup.ps1` 全部无错误；在普通开发环境直接调用四个脚本都必须在任何创建/编译/进程动作前拒绝。不要伪造 hosted 环境运行其主体。YAML 静态核对两个 path filter 包含新 helper smoke。
- [ ] payload smoke 仍运行 unfiltered 的普通测试 EXE；其必需 PASS 名单覆盖实际十个顶层测试及既有普通账户子例，逐项匹配，不能只看 overall PASS。本片新增三个 pure 顶层测试会将原七项增加为十项，既有两项 setup 纯测试也继续被普通编译/执行覆盖：

```powershell
$requiredPayloadTests = @(
    'TestPatchBindings', 'TestManifest', 'TestDescriptorPolicy',
    'TestFixtureDescriptor', 'TestSetupInventory', 'TestSetupStreamRecords',
    'TestHelperProtocol', 'TestHelperIdentity', 'TestHelperPipePolicy',
    'TestInstalledFixture', 'TestInstalledFixture/ordinary-user'
)
```

用此名单替换现有四项 literal foreach 输入，保留当前逐项 PASS 正则、退出码和零 SKIP 检查；文档记录实际十项，不能沿用旧七项计数。
- [ ] workflow 在 Cargo 前新增精确 pure helper tests，不加任何 artifact upload。已有 Rust/PE/TUN/DLL/payload gates 原样保留；构建后顺序固定为：

```yaml
- name: Build fixed embedded network setup and notices
  run: ./scripts/build-network-setup.ps1
- name: Verify owned helper bootstrap and medium-user boundary
  run: ./scripts/smoke-network-helper.ps1
- name: Verify protected setup, rollback and uninstall
  run: ./scripts/smoke-network-setup.ps1
```

原因：现有 setup smoke 的 finally 删除外部 setup EXE；helper smoke 必须先运行且完成卸载，不能把它放在该删除之后，也不重新构建第二份不相干的 setup。helper 失败时整体失败，未知现场不交给后续脚本递归修复。
- [ ] 独立规格审查后再质量审查：核对两角色所有合法实际 caller 都使用四参数 hello、runas 前原始 FILETIME 合并且无时间/浮点转换、管理员同一 live handle 先比 creation 再查 broker token/建 pipe、无 stdin reader、无未调用的配置协议/抽象、无 pipe.Fd、裸句柄竞态、错误 linked 回退、管理员检查语义变化、测试 hook 进入 production、直接 exit-code 成功映射或日志输入泄漏。两组 normal/tagged compile 与既有 setup ordinary-user 必须覆盖管理员提取。
- [ ] root 按现有工作流整合完整切片后核对**准确新 head**的普通 CI 与网络 CI；普通 CI 仍构建现有桌面 artifact，不能偷偷捆绑网络 PE。网络 CI 必须实际通过：基线 Rust/PE/三轮 TUN/两项 DLL、payload 权限与清理、完整 notices、十一文件 setup、31 helper native 子例（包括 broker 创建时间不匹配及真实 restricted-medium）、31 setup 原生子例及全部账户/EXE清理。无 zero-test、SKIP 或旧 head 替代；失败保留原因和边界，修复后用准确新提交重新获得证据。
- [ ] 真实通过前文档写“实现待 native”，通过后才回填既有草稿 PR/validation 的 SHA、run URL、实际数量、helper/setup 摘要和清理结果；不为回填 run SHA 再做结果专用提交。roadmap 的“应用拥有 EasyTier 入网”继续未勾选。明确 unsigned hosted bootstrap、高/high 与 restricted-medium 证据不代表真实 UAC UI/linked-token、签名发行、无人值守、两端网络互通或媒体性能。

## 完成标准与未覆盖能力

本片完成必须同时有：严格实际使用的无输入四参数管理员 CLI、固定受保护 helper 安装、broker PID/原始创建 FILETIME 绑定及两向真实进程认证、唯一 pipe/窄 ACL/OWNER_RIGHTS/medium label、10/10/5 秒有界通信与退出观察、成功前实际零退出及失败收尾的准确边界、精确固定输出、完整现有回归与 mandatory medium native 证据。不能用草稿协议、编译、high/high 或旧安装 CI 代替。

真实 UAC 同意/取消、同意等待期间用户退出、替代账户明确拒绝、目标设备共存、签名/可信发行来源须继续人工验收。网络凭据取得与更新、禁 RPC/config-server/Magic DNS 的固定网络配置、受控子环境、suspended core → Job → resume、core 断开清理、应用 UI、双端媒体和跨省性能属于后续完整片；本计划不添加其预留实现。
