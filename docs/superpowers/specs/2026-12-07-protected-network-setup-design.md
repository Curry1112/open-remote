# Protected Network Setup Design

日期：2026-12-07。前置载荷原生权限 CI 必须实际通过后再实现机器路径写入/删除。aada41c 实际执行后有七个 fixture 失败，d19bcfa 的提前诊断复现 SetSecurityInfo status 5；修正后的 d940eef 在[完整运行 47718437359](https://github.com/Curry1112/open-remote/actions/runs/47718437359)通过 Rust 精确测试 1 项、两个实际 PE 门槛、network 10 项及 payload 的 47 个纯输入/18 个原生子例，账户与测试 EXE 清理成功。root 已独立核对最终 API 和实际日志，允许开始本片实现；这不代表 setup 已验收或可发行。

## 范围与选择

下一片提供独立 Windows amd64 Go 安装工具，仅支持 `install`、`uninstall` 两个动作。工具要求已提升的管理员，不自行弹 UAC、不建立服务、不调用核心/CLI、不配置网络/驱动、不接入 Electron。本片仍仅在一次性 hosted VM 构建/执行，不上传网络 PE、DLL 或 setup。

采用独立、包含实际载荷的工具。用户级 Electron 资源或旁置 JSON 都可写，不能作为提权安装来源；现有 NSIS 的递归卸载与按用户安装也不用于机器级载荷。setup 由构建时内嵌文件和完整摘要清单授权，不能指定来源路径、URL、目标路径或环境覆盖。

## 构建与许可

复用同一 VM 的当轮 `local/network-core`，先核对严格 build.json、实际 core/CLI/Wintun 摘要及固定来源。固定安装文件为：

1. `easytier-core.exe`
2. `easytier-cli.exe`
3. `wintun.dll`
4. `LICENSE.open-remote.txt`
5. `LICENSE.easytier.txt`
6. `LICENSE.wintun.txt`
7. `THIRD_PARTY_LICENSES.txt`
8. `SOURCE.txt`
9. `easytier-windows.patch`
10. `build.json`（最后写入）

`engines/network/setup-payload/` 仅包含上述文件和构建时产生的 `inventory.json`，整个目录精确 ignore。生产代码在 `network_setup` build tag 下以 `embed.FS` 包含它们；安装清单是固定十个 ASCII 文件名，inventory 只能为它们给出小写 SHA256。它不从安装目录或外部路径读取删除授权。

构建脚本再次以完全相同 release build 参数、JSON message format 运行 cached Cargo build，从真实 `compiler-artifact` 的 manifest_path 收集实际 Rust 编译依赖。该重放必须成功结束，core/CLI artifact 指向的实际文件摘要必须与已复制当轮载荷一致，不能仅依赖参数相同。跨workflow步骤不能依赖上一步的PROTOC环境；从固定RUNNER_TEMP路径核对protoc archive及ZIP内exe与实际提取exe一致后再显式设置。复制各模块完整 LICENSE/COPYING/NOTICE/COPYRIGHT 文件和显式 license-file；缺少材料直接构建失败，不能只复制 SPDX 字符串或静默省略。对每个实际artifact manifest使用 `cargo metadata --no-deps --locked --offline`，精确匹配并缓存返回的workspace成员，不用解析整个workspace依赖；除selected package内递归扫描外，收集同一固定Git来源、metadata确认包含该package的workspace根目录直接notice，以覆盖windivert两个子crate的根LGPL，不递归未编译成员。EasyTier 的 `easytier/LICENSE` 与 `easytier-rpc-build/LICENSE` 是 Git symlink，在 Windows checkout 可能只有 `../LICENSE` 字面内容，必须将这两个已审查路径映射到 pinned 根 LICENSE；无法解析的其他链接直接失败，不能把路径文字当许可全文。递归纳入嵌入/复制代码的独立许可，明确包括 `src/common/tracing_rolling_appender/LICENSE`、`src/gateway/fast_socks5/LICENSE` 和默认 faketcp 的 `src/tunnel/fake_tcp/LICENSE`。

Rust sysroot 的 std/core/compiler-builtins 不在 compiler-artifact 中，另加入实际 pinned Rust1.95.0 toolchain 的完整再分发 notices；材料不足则失败。该版本rustc安装image无条件包含 `share/doc/rust/COPYRIGHT.html`、`COPYRIGHT-library.html` 与 `licenses/`（官方src/bootstrap/src/core/build_steps/dist.rs）；它们不依赖rust-docs组件。顶层LICENSE-APACHE/MIT只属tarball non-installed-overlay，不能假设出现在sysroot。实际runner须记录版本、host/target、sysroot、两份HTML与许可文件的具体路径和摘要并完整收集。额外从同一官方1.95.0 tag收集顶层 `LICENSE-MIT`、`LICENSE-APACHE`、`library/compiler-builtins/LICENSE.txt`、`library/compiler-builtins/libm/LICENSE.txt` 全文，保留LLVM exception及Jorge Aparicio、musl、CORE-MATH、Sun等独立归属；不能仅由HTML的REUSE汇总或顶层两文本推断覆盖。这些HTML是保守源码/依赖报告，不能宣称某个Windows PE的精确链接闭包。保留EasyTier嵌入fake_tcp的指向式LICENSE，并补全文MIT/Apache。加入本 Go toolchain LICENSE 与实际 x/sys LICENSE/PATENTS。从Cargo manifest读取显式license-file时使用Cargo自身的只读metadata功能，不自行编写TOML解析器，不执行crate构建脚本；路径须处于该package内，前述两个已审查EasyTier链接例外。该收集门槛不是最终法律审计。

独立 `cargo metadata --manifest-path` 会把缓存 registry/Git package 重分类为 path source，不能将其 `id` / `source` 当原来源。以实际 compiler-artifact 的 package ID 记录来源，按精确 manifest 路径、包名、版本匹配 metadata。Cargo 的 `PackageIdSpec` 保留 Git URL/ref 而省略 precise commit，因此只允许固定上游 Cargo.lock 的七个明确 Git origin/ref→commit 映射，并检查实际 workspace HEAD；不接受未知来源/ref，不自行解析 TOML 或推断提交。

`df9d447` 的[实际 CI 47725147760](https://github.com/Curry1112/open-remote/actions/runs/47725147760)通过 core/TUN/payload，但在完整许可收集时拒绝缺少命名 notice 的 `tun-easytier@1.1.1`，setup 原生步骤跳过。固定 rust-tun commit `12378839e7985283df0e4fb536b7137230356db5` 的 `src/lib.rs` 前十三行包含完整 WTFPL v2 及原归属；仅为该精确 artifact 包补收整份原始文件，要求 SHA256 `c3c2223a667b9d7c06bec63cb803eb019da320a8fae3c817ee7f711355daa3e3`。仍先核对 Git workspace commit，再由原有收集链记录实际路径与摘要；其他未知包缺材料继续拒绝，不以 SPDX 字符串代替全文。修复后的完整构建和 setup 原生行为仍须准确提交的 hosted CI 验证。

Wintun 取官方 https://www.wintun.net/builds/wintun-0.14.1.zip，archive SHA256 `07c256185d6ee3652e09fa55c0b673e2624b565e02c4b9091c79ca7d2f24ef51`。以 ZIP stream 读取 `wintun/bin/amd64/wintun.dll` 与 `wintun/LICENSE.txt`；DLL 必须等于既有 `e5da8447dc2c320edc0fc52fa01885c103de8c118481f683643cacc3220dafce`，LICENSE SHA256 必须为 `183adac21e7d96c508c8fd34d394b7b6708bc81564ad1bad61ab66143a008cd2`。不使用当前网站 COPYING 或 Rust wrapper MIT 代替预编译 SDK 条款。

`SOURCE.txt` 记录本项目构建 commit、上游 commit、补丁/工具 hash、公开对应源码 URL 和本仓库构建脚本位置；补丁完整随附。不声称可逐字节复现，也不将这些材料当作最终发行审计。

## 固定入口与权限

公共 mutator 仅在 setup build tag 下提供无参数 `Install()`、`Uninstall()`。CLI 在任何权限或文件操作前严格拒绝多余/未知参数。无 shell、环境载荷、下载或执行上游程序。

检查有效身份属于 Administrators 且 TokenElevation 成功返回提升状态；查询失败、非提升或普通用户均失败，并以私有 `errSetupAdministrator` 标记权限拒绝，早于固定路径访问。普通账户测试必须用 `errors.Is` 断言该标记，不能将目标已存在或 DELETE 访问不足误认成授权检查有效。整个操作固定当前 OS thread；membership 使用 `windows.Token(0).IsMember` 检查有效身份，TokenElevation 优先查询 thread token，仅在明确 ERROR_NO_TOKEN 时查询 process token。不能把 primary process token 直接传给要求 impersonation token 的 CheckTokenMembership，也不能在 impersonation 时借用 process elevation。不会自动启用备份、夺权等额外特权。

从 KnownFolder `ProgramFilesX64` 得到固定 `Open Remote Network`。复用校验器的 local-drive/final-path/type/reparse/owner/DACL 规则，并持续持有卷根至 Program Files 的每个祖先，不允许 delete sharing。

## 首次安装

加载并严格校验 embedded inventory、所有嵌入字节和 build.json，完成后才允许触碰固定路径。

对固定目录调用一次 `CreateDirectory`，创建时指定 BA owner、protected DACL：`O:BAG:BAD:P(A;;FA;;;SY)(A;;FA;;;BA)(A;;FRFX;;;BU)`。任何既有目标（包括空目录、旧版、文件或 reparse）均失败；不接管、修复 ACL、覆盖、重命名或删除既有内容。创建失败不把既有对象记录为本轮所有；创建成功但无法获取身份时保留该对象并报错，不能猜测身份后删除。

新目录打开后立即记录 VolumeSerial/FileIndex/类型，并持有句柄。每个文件用同一安全描述符和 `CreateFile(CREATE_NEW)` 原子创建；成功后立即记录对象身份，再写入并 FlushFileBuffers。不存在先写可修改目录再收紧 ACL 的阶段。

先写九个其他文件，最后写 build.json。所有初始目录和写句柄关闭后，持有非产品祖先并调用现有 `OpenInstalled()` 检查固定安装，再按 embedded 完整 inventory 核对十个文件的名称与摘要，无额外内容。所有hash都从同一已持有句柄Seek(0)重读，不能使用原来EOF位置，也不能按路径重新打开。成功后释放全部句柄。build.json 作为完成标记不等于断电事务保证。若postverify或完整inventory检查失败，先关闭其所有只读Payload句柄再回滚，避免自身no-delete共享锁阻塞。

每个错误路径先尝试关闭全部初始目录/写句柄及任何postverify只读句柄，再按本次实际创建的精确对象身份回滚。回滚使用 no-follow 打开并持有 DELETE 句柄，从同一对象检查身份、类型、links 和 descriptor。整目录发现未知内容、缺失/替换身份或不可安全检查的对象时保留现场并返回具体错误，不递归、不追踪链接、不拿当前本地清单追加授权。回滚不要求部分写入文件的 hash 等于完整载荷。必须避免自有初始目录/写句柄的 share mask 阻塞回滚 DELETE 打开；先完成全部初始句柄关闭，再进入完整预检与删除，持续持有非产品祖先。

测试故障只需一个私有写入函数参数，生产始终使用真实完整write+flush；无公开/环境/命令hook、全局可变函数或额外来源。native测试在真实创建后分别部分写入返回错误、完成写入后返回错误、写入损坏字节但返回成功以触发真实postverify失败，证明实际安装错误路径调用回滚并释放所有句柄。创建失败由既有目标真实API拒绝覆盖；身份缺失/替换与未知项由直接回滚fixture验证保留。

## 卸载

同一外部 setup 执行 uninstall，不把可替换的自删除 EXE 放入安装目录。没有升级/修复/清理旧目录入口。

私有 `openInstalled(remove bool)` 复用现有校验；正常 `OpenInstalled()` 始终传 false。remove=true 时仅产品目录与直接文件多请求 DELETE，均不共享写/删除；需显式从产品目录的原有share mask去掉FILE_SHARE_WRITE，不能仅加DELETE。祖先仍只读并保持现有read/write共享、禁止delete共享。共享冲突导致在任何删除前失败。

在任何删除前完成整目录的权限、类型、links、final path、严格 manifest 和所有字节检查，再比对 embedded 十文件 inventory 的精确集合与所有摘要。未知、缺失、修改、可写、READONLY属性或额外子目录均失败并保留；不能用当前可编辑 build.json 证明其自身可被删除。READONLY也用于回滚预检；不清除属性或启用posix删除回退，避免这种已知失败在部分删除后才发生。

卸载与回滚另外对同一产品目录和文件句柄调用 `GetFileInformationByHandleEx(FileStreamInfo)`。只接受一条默认 `::$DATA`，因此使用固定 40 字节、8 字节对齐的缓冲即可：必须 NextEntryOffset=0、StreamNameLength=14，offset24起的7个UTF16 code unit精确匹配默认名。任何其他记录、非零next或查询错误（包括 MORE_DATA）均拒绝，不需要通用链表解析或增长重试。只有目录的 ERROR_HANDLE_EOF 表示可接受无流；文件EOF失败，零字节文件仍须正常默认流。API成功后的未使用缓冲尾部不作为记录。对新建对象也检查创建时的 SD 和无命名流。此规则局限于 setup，现有只读 OpenInstalled 不因此声称检查所有数据流。新增纯缓冲解析测试与真实文件/目录 ADS 拒绝测试。

逐个以持有的 DELETE 文件句柄调用 `SetFileInformationByHandle(FileDispositionInfo)`，关闭该文件；全部完成后只将同一持有的空产品目录标记删除并关闭。从 retained list 移除已关闭对象，错误时仍尝试关闭剩余所有句柄。没有按字符串重新打开再删的窗口、递归目录删除、通配符、驱动卸载、进程终止或网络变更。卸载中途发生系统 I/O 失败可留下部分已验证文件；不宣称原子卸载。已存在并分享 DELETE 的普通读句柄可通过预检，使文件删除延迟并导致最终目录删除失败；不承诺所有繁忙都能在任何删除前检测。拒绝分享 DELETE 的现有句柄才是本片的预检无改动用例。

## 文件与调用范围

- 修改 `engines/network/payload_windows_amd64.go`：只为现有固定路径验证提取共享祖先入口、私有 delete-access 模式；公共只读契约不变。
- 新建 `setup_manifest.go` / `_test.go`：固定清单与严格 inventory 纯解析。
- 新建 `setup_streams_windows_amd64.go` / `_test.go`：固定缓冲同句柄数据流查询与默认流纯解析，仅供 setup 调用。
- 新建 tagged `setup_windows_amd64.go`：embed、固定 install/uninstall、对象身份及回滚。
- 新建 tagged `setup_windows_amd64_test.go`：真实 setup native fixtures，复用既有精确 fixture tracker。
- 如普通 token 操作需复用，仅从现有测试抽出原样的 `asOrdinaryFixture` callback，保留全部 token/线程检查及 RevertToSelf fail-stop；不放宽现有普通账户测试。
- 新建 tagged `cmd/network-setup/main_windows_amd64.go`：两个严格动作和 exit code。
- 新建 `scripts/build-network-setup.ps1`、`scripts/smoke-network-setup.ps1`，二者立即拒绝普通开发机；构建/执行仅 hosted VM。
- `.gitignore` 精确加入生成资产目录，workflow 两处 path filters 加入新脚本，在既有 payload 账户/fixture 清理后构建/测试 setup。不新增 artifact upload。
- 规格、计划、architecture/validation/third-party notices 仅补充本片范围；只更新既有 draft PR #1。

## 验证

本机只执行 manifest/SDDL/setup-inventory 纯输入测试、gofmt/vet/compile-only、PS AST/立即环境拒绝、YAML gates。编译所需 mock embed 字节仅放在 ignored setup-payload 并明确 compile-only；不得运行产生的 setup/native EXE，不能调用 OpenInstalled/Install/Uninstall。

同一一次性 VM 使用当轮真实载荷：

- 构建 setup 与 native test，记录实际 setup SHA256，仅用于本 CI 证据。
- CLI 无参数/未知/多参数失败且固定目标保持不存在。
- 实际 install → 全十文件、descriptor、OpenInstalled 与嵌入摘要通过；重复 install 拒绝且所有已有 FileID/hash 不变。
- 分别预置固定目标为空目录、普通文件、reparse和带sentinel目录，实际install拒绝，所有对象身份、SDDL和字节不变；清理由fixture自己按原身份完成，setup不取得这些对象的所有权。
- 真实普通账户可读校验且 write/create/replace/rename/delete/WRITE_DAC 均 ACCESS_DENIED；直接调用 Install/Uninstall 均失败。测试不得在 impersonation 线程用 exec.Command 代替普通账户验证，因为子进程通常继承管理员 primary token。
- 原子创建首个对象时已 protected，测试捕获身份后才做后续写入；不以事后最终 ACL 代替创建属性检查。
- 未知额外文件、未知子目录、reparse、可写项、READONLY属性、损坏 core、合法但变化的 build.json、core 与产品目录的额外命名数据流均在任何删除前拒绝，文件 IDs/hash snapshot 不变。ADS fixture 单独按固定完整流路径和身份清理，不让旧 fixture tracker 根据目录属性把目录流误作目录删除。
- 持有现有 read/no-delete-share 句柄的卸载失败且内容保留，释放后可正常卸载。
- 回滚精确自建部分文件成功，未知/被替换 identity 时保留并失败；不触碰独立哨兵。
- 外部 setup 正常 uninstall 后固定目录不存在；setup 自身仍在，重复 uninstall 明确报不存在。
- finally 精确删除本次普通账户和测试 EXE，只移除已核对的自建对象；不得递归未知目录，无 SKIP，不能以纯测试替代 native。

独立 spec + quality review；通过后提交推送当前分支并检查两组真实 CI。真实结果回填现有 PR，避免仅记录结果的额外提交。

## 明确边界

setup 仍未签名，嵌入清单只绑定该 EXE 的字节，不能证明发行者身份。正式 UAC 使用前还需签名/发行来源方案。管理员可改变整台机器，既有管理员写句柄也不能由校验器追溯撤销。

本片不启动核心，不解决上游 Wintun DLL 搜索（已发现 wrapper 先 LoadLibrary 再验签）；未来启动 helper 必须独立固定加载搜索、清理 ET_*、禁 config-server/Magic DNS 并验证认证 IPC。应用入网、双端媒体、目标跨省 direct/relay 与实际延迟仍未实现或验收。
