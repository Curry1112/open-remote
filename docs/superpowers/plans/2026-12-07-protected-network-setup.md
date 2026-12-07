# Protected Network Setup Implementation Plan

> **For agentic workers:** Use subagent-driven-development task by task, followed by independent specification and quality reviews. Steps use checkbox syntax for tracking.

**Goal:** 从构建时嵌入的固定实际载荷完成受保护首次安装、精确回滚与卸载，只在一次性 Windows VM 执行。

**Architecture:** 独立 Go setup build tag，正常 OpenInstalled 仍只读。安装按 CREATE_NEW 与原子 SD 创建固定十文件；删除授权只来自 EXE 内嵌清单，所有对象/字节/命名流先检查后用同一 DELETE 句柄移除。当前 Electron 按用户安装链不接入此工具。

**Tech Stack:** Go 1.27.4、既有 x/sys v0.50.0、PowerShell 7、现有 pinned EasyTier/Rust 构建、Windows-2025 hosted VM。规格为 `docs/superpowers/specs/2026-12-07-protected-network-setup-design.md`。

前置门槛已通过：修正 d940eef 的[完整网络 CI 47718437359](https://github.com/Curry1112/open-remote/actions/runs/47718437359)实际通过 Rust1、PE2、network10、payload47纯输入+18原生子例，并完成账户/EXE及自有网络资源清理。root 已独立核对最终 API、完整实际日志和准确提交；本片机器路径实现可开始，setup 自身尚未验收。

## Task 1: 固定清单、流数据和只读验证复用

**Files:** `engines/network/setup_manifest.go`、`setup_manifest_test.go`、`setup_streams_windows_amd64.go`、`setup_streams_windows_amd64_test.go`；修改 `payload_windows_amd64.go` 的私有路径/打开逻辑。

- [x] 先建立 `TestSetupInventory` 的严格固定十文件测试（合法、缺少、多余、重复、Unicode近似、错误hash、尾随/超限），无实现时运行指定测试并确认真实编译失败，再实现。固定文件名与设计完全一致，不允许 path 成员或可变删除名单。

```go
type setupInventory struct { Files map[string]string }
func parseSetupInventory(data []byte) (setupInventory, error)
```

- [x] 建立 `TestSetupStreamRecords` 纯字节测试。固定40字节buffer，只接受NextEntryOffset=0、StreamNameLength=14、UTF16精确 `::$DATA`。覆盖截断header/name、不同/奇数name length、任意非零next（无论是否越界）、默认名后隐藏第二条、错误默认名；未使用尾部不应误判。原生查询不增长重试，MORE_DATA等错误直接拒绝，只有目录ERROR_HANDLE_EOF可接受，不能放过零字节文件EOF。
- [x] `OpenInstalled()` 调用私有 `openInstalled(false)`；生产只读入口不改变外部签名。remove=true只为产品目录及直接文件添加 DELETE，并从产品目录原有share mask去掉FILE_SHARE_WRITE；系统祖先不加DELETE，仍保持read/write共享且禁delete共享。提取固定祖先持有入口供setup使用，不新增任何公共路径入口。完整embedded hash先对原持有句柄Seek(0)，不能按路径重开或从原EOF位置哈希。
- [x] 使用确切允许的本机命令运行纯测试、vet与compile-only；不能调用 OpenInstalled 或执行产生的测试 EXE。

```powershell
go -C engines/network test -mod=readonly -run '^(TestManifest|TestDescriptorPolicy|TestSetupInventory|TestSetupStreamRecords)$' -count=1 -v ./...
go -C engines/network vet -mod=readonly ./...
go -C engines/network test -mod=readonly -c -o D:/Chatcodex/open-remote/local/network-payload.test.exe
```

使用缓存 exact Go1.27.4，GOPROXY/GOSUMDB off、GOTOOLCHAIN local；不因默认Go版本不同下载工具链。

## Task 2: tagged固定安装/卸载与严格命令

**Files:** `setup_windows_amd64.go`、`setup_windows_amd64_test.go`、`cmd/network-setup/main_windows_amd64.go`；需要时仅从现有原生测试抽出普通账户callback；`.gitignore`精确加入生成目录。

```go
//go:build network_setup

func Install() error
func Uninstall() error
```

- [x] 新native测试先引用不存在API，compile-only确认缺失符号；不在本机运行。写入的compile-only嵌入mock资源仅位于ignored setup-payload，不能作为真实载荷或提交。
- [x] 使用 `//go:embed setup-payload/*` 固定内嵌目录。任何写入前核验文件集合、inventory、各份字节与build.json。命令仅接受恰好一个 `install` 或 `uninstall` 参数，其他返回非零且不访问目标。
- [x] 以明确成功的有效管理员membership和TokenElevation为先决条件。固定OS thread；Token(0).IsMember检查有效membership，TokenElevation优先thread token，仅ERROR_NO_TOKEN时用process token。权限拒绝在固定路径访问前返回私有errSetupAdministrator，普通thread token直接调用两个mutator以errors.Is断言该错误，不能用任意失败替代；不使用process创建冒充普通账户。
- [x] 安装持续持有经过验证的非产品祖先；一次CREATE_NEW目录、十次CREATE_NEW文件，均创建时指定BA owner/protected DACL。创建成功立即跟踪实际对象身份，写入并flush，build.json最后；关闭全部自有初始目录/写句柄后完整postverify。postverify产生的所有只读句柄在进入rollback前也必须关闭。任何已有目录直接失败，不能进入rollback。
- [x] 出错先关闭全部自有初始句柄，完整预检本轮已创建身份、目录精确成员、ACL/type/link/final-path/streams，然后同DELETE句柄移除。身份未取到、未知对象或变化即保留失败；所有close都尝试并join errors。不得递归移除。内部固定路径流程仅留一个私有write+flush函数参数供故障测试，不加CLI/env/global hook或可配置载荷来源；生产始终传真实写入函数。
- [x] 卸载以remove=true的只读检查取得DELETE句柄，完整embedded inventory及stream/READONLY预检后才修改；回滚也拒绝READONLY，不清属性、不加posix删除回退。逐文件disposition+close，从retained列表移除，最后仅删除空目录。遇到未知/修改/共享冲突保持未授权数据，I/O中途错误不承诺事务。
- [x] compile-only normal与network_setup两个变体，vet与格式检查；检查所有生产mutator调用方只有固定CLI，不添加shell、URL/env输入或网络/driver接口。

## Task 3: 实际构建资源和许可材料

**Files:** `scripts/build-network-setup.ps1`。

脚本已实现并通过独立规格/质量审查、AST/早期环境拒绝及提取的纯 helper 检查；下列实际构建与材料收集仍须 hosted VM 运行确认。

- [ ] 脚本任何动作前拒绝非github-hosted Windows；既有setup-payload或输出目标拒绝覆盖。只能使用当前repo local/network-core与固定upstream路径，不接收载荷路径参数。
- [ ] 校验build.json与实际文件。读取官方Wintun0.14.1 ZIP，先核对archive，再从固定ZIP条目读取匹配DLL/LICENSE并核对设计中的三个摘要。复制LICENSE原始字节，禁止以wrapper/source许可证替代。
- [ ] 同参数cached Cargo release build输出JSON，成功后将最终两个binary artifact实际hash与当轮已复制载荷比较绑定。只从真实compiler-artifact的manifest路径收集模块license/notice；缺少材料失败，拒绝0 artifacts；不运行Cargo测试或网络核心。固定EasyTier两处LICENSE symlink映射到根LGPL全文，拒绝其他无法解析的license链接；递归纳入tracing_rolling_appender、fast_socks5、fake_tcp等嵌入代码独立许可并补齐fake_tcp指向的MIT/Apache正文。用Cargo只读metadata取得license-file，路径限制package内，仅允许两个已审查root映射。另补实际Rust1.95.0 sysroot两份HTML和全部licenses并记录版本、host/target、具体路径、摘要；从相同官方tag保留顶层MIT/Apache与compiler-builtins、libm的两个完整LICENSE.txt，不能以HTML汇总推断独立归属已覆盖。补本Go标准库及x/sys许可，实际源commit/patch/构建入口/公开source URL写入SOURCE.txt。
- [ ] 生成精确十文件hash inventory（额外inventory.json仅被embed不安装）。go build -mod=readonly -trimpath -tags network_setup 构建真实setup，输出实际SHA256；不上传、不修改Electron resources。
- [ ] 本机只做PowerShell AST及实际早期环境拒绝，不执行其构建步骤或生成native程序。

## Task 4: 一次性VM实际验收与清理

**Files:** `scripts/smoke-network-setup.ps1`、`setup_windows_amd64_test.go`、`.github/workflows/network-core.yml`。

- [ ] 脚本在账户、临时目录或文件操作前验证hosted Windows/elevation。随机普通本地账户仅Users组；随机密码只在进程env/内存，不打日志。唯一自建临时目录限制在已解析RUNNER_TEMP内。
- [ ] 编译带真实embed的setup测试EXE，运行仅明确具名的setup pure/native suites；任何SKIP/非零、缺少指定PASS均失败。测试不能运行上游core/CLI，不修改网络、驱动或现有实例。
- [ ] `TestSetupFixture/command-arguments` 检查空/未知/多参数无副作用；`install-and-uninstall` 用实际外部setup验证固定内容、完整权限、普通用户可读、重复安装ID/hash不变、正常卸载与外部EXE仍存在。
- [ ] `preexisting-empty-directory`、`preexisting-file`、`preexisting-reparse`、`preexisting-sentinel-directory` 分别使用本轮fixture记录固定目标和独立sentinel，实际install拒绝，FileID/SDDL/字节均不变。cleanup仅由fixture按原身份执行，setup不能把这些既有对象纳入rollback。
- [ ] `ordinary-user` 在真实已验证普通thread token直接调用Install/Uninstall，要求拒绝且内容不变，同时复用实际ACCESS_DENIED攻击。保留token SID/elevation/groups/RevertToSelf全部安全检查。
- [ ] 对unknown-file、subdirectory、reparse、writable、readonly、corrupt-core、changed-manifest、core-ADS、directory-ADS、no-delete-sharing逐例证明卸载失败前未删除任何文件；记录ID/hash/成员snapshot。ADS fixture只删除精确自建流，不让directory属性误删目录。
- [ ] 对rollback-owned、rollback-unknown、rollback-missing-identity、rollback-replaced-identity逐例验证只撤销本轮精确对象，未知/变化保留；独立sentinel前后不变。另在实际install流程注入部分写入返回错误、完整写入后返回错误、损坏字节触发真实postverify失败，验证完整回滚和句柄释放。创建拒绝使用真实已有目标；不把合成write/flush错误宣传为实际磁盘故障。清理不得忽略错误、递归删未知内容或改ACL接管。
- [ ] finally清除secret环境、按精确SID删除本次账户、删除本次setup/test EXE和已确认空的自建临时目录。最后明确输出原生用例通过与清理成功。正常target不存在，其他账户/服务/网络不改变。
- [ ] workflow在旧payload fixture清理后依次build setup、smoke setup；两处paths包含新脚本，继续contents:read、无artifact upload、无新dispatch。

## Task 5: 独立审查、提交与现有PR

**Files:** 经审查的docs/superpowers spec/plan，最小architecture/validation/THIRD_PARTY_NOTICES变更，现有draft PR#1。

- [x] 独立规格审查后质量审查均通过，无待修复发现；root独立重验四个纯输入suite/79子例、normal/tagged vet与test-c、tagged CLI build、格式/AST/早期环境拒绝和workflow接线，不在本机执行native。
- [ ] 确认生成资源和公开研究材料未进git、原来checkout无其他人的改动；只提交本片必要文件到现有分支，不建重复PR或发布。
- [ ] 推送后只跟踪新head对应的现有两条CI，按实际日志确认Rust1、PE2、network10、payload原生18和新的setup每个case/账号/文件清理；确认普通CI全部原有门槛和artifact。
- [ ] root独立API/日志核验后仅更新现有PR正文中的对应head/run/hash/artifact与边界，不以结果文档提交再触发一轮CI。

保留未签名、UAC/helper/应用入网与媒体/目标线路未验收边界。setup hash只证明当前测试字节，不能充当真实用户的发行者身份。
