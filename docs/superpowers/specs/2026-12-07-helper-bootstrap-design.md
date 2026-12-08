# Network Helper Bootstrap Design

日期：2026-12-07。完整软件目标继续 active。本片设计下一项可独立验证的能力：从固定受保护安装启动一次性管理员 helper，确认通信对端后退出。它不启动 EasyTier、不接受网络配置、不建立服务，也不向桌面显示“已入网”。

前置提交 `99ff0b3167965f89c6705309b3cef33e1af7f6ec` 的[普通 CI 47790494236](https://github.com/Curry1112/open-remote/actions/runs/47790494236)和[网络 CI 47790494467](https://github.com/Curry1112/open-remote/actions/runs/47790494467)均已成功，root 与独立审查已核对终态、完整日志和源码树。网络全文 2411 行，SHA256 `88102ad0e4447c389d2bf3df18c699ba8f0651e0d8fb63b11649c516f35c5bdc`；notice 26、两目录 binding、descriptor、Rust 精确 1、两 PE、network 15、payload 7 顶层加 100 子例、setup 29 原生子例均通过，无 FAIL/SKIP，账户、EXE、网络自有资源与哨兵清理成功。setup 实际 SHA256 为 `55b7ecedfe9dcbe9563419c31983b1d4788151311532ccb97f307c5df8834264`，网络产物未上传。两组实际 checkout 均为 merge `3fe93c3e9fcddb2069c9f86213e873db1f09d612`，与准确 head 同树 `bf3f2bcd22cbb03a4f7919ce18ac0dee744da7a9`。普通 CI 覆盖 fresh 108、桌面 15、文件 5、安装态 16 和生命周期 8，Go transfer 为缓存结果，未签名桌面产物不含网络载荷。**前置门槛已满足，可以实施本片；这些基线结果不证明尚未实现的 helper。** 此前 `cf92c1d` 的 assets 链接许可扫描失败及实际 setup 0/29 保留为历史，不能替代本轮成功。两个现有 `helper_protocol` 文件仍是未接入草稿。

## 选择和范围

采用单次会话 helper。同一 `network-helper.exe` 提供普通权限的检测入口和管理员通信入口，执行完立即退出。常驻 Windows 服务需要另行处理服务身份、开机启动、升级和多用户会话，当前不引入。直接提升用户可写目录中的 Electron 或网络核心不能提供受保护载荷边界，当前也不采用。

通信使用现有 `golang.org/x/sys/windows v0.50.0` 与固定 Go 1.27.4 标准库。该版 `os.NewFile` 能将带 `FILE_FLAG_OVERLAPPED` 的句柄接入运行时 IOCP；必须实际设置读写期限成功才继续，并通过 `SyscallConn().Control` 查询对端 PID。不能在管道上调用 `File.Fd()`，该版实现会移除运行时 IOCP 支持。无需添加 go-winio；它的连接/期限功能与现有标准库重叠，监听器还使用不限实例数的策略。

本片所有构建和原生执行仍限一次性 GitHub 托管 Windows VM。未签名构建只提供隔离开发验收，不能成为正式 UAC 发行者身份方案。

## 部署和固定入口

安装目标仍为 Known Folder 下的 `Program Files\Open Remote Network`。setup 固定清单增加第十一个文件 `network-helper.exe`，由同轮固定 Go toolchain 构建并在 embed inventory 中记录实际 SHA256；`SOURCE.txt` 和完整许可记录包含其来源。`build.json` 继续只描述 EasyTier core、CLI、Wintun，不将自有 helper 伪装成上游产物。

新 helper 与目录使用既有安装时即设置的 Administrators owner / protected DACL，普通用户没有写、改权限或删除能力。继续逐对象核对现有 install、回滚和 uninstall 规则，不升级、接管或修复任何已有目录。旧十文件安装不会被默认为新版本，也不会自动删除后重装。

`OpenInstalled()` 仍核对原三份上游产物、所有目录和直接文件权限并持有句柄。检测入口额外要求存在精确名称的 helper，验证其固定路径和句柄身份与当前模块一致，再持有整个 Payload。自有 helper 的安装摘要由 setup 的嵌入清单授权；不向外部可写 `build.json` 新增执行授权来源，也不声称只读校验器已经具备数字签名验证。

CLI 只有两个角色：

- `network-helper.exe probe-v1`：普通权限检测入口，不接受其他参数，不读取 stdin；这个固定动作已完整表达请求，无需第二份输入协议。不接收路径、SID、配置或密钥。
- `network-helper.exe hello-v1 <brokerPID> <suffix> <creationTime>`：管理员角色。PID 是非零、无符号、无前导零的十进制 uint32；suffix 是随机生成的 128 位小写十六进制标识；creationTime 是原 broker 的非零、无符号、无前导零十进制 uint64 原始进程创建 FILETIME。严格拒绝其他动作、多余参数、路径和环境覆盖。suffix/PID/creationTime 是定位信息，不能作为认证凭据。

两个角色在读取安装内容或建立管道前检查参数。管理员角色首先要求实际有效身份为已提升的 Administrators 成员；沿用现有 setup 对有效线程/进程 token 的检查方式和 fail-closed 语义，不启用额外特权。提取共享检查时保留现有 setup 的错误标记与普通账户回归。

## 普通入口和 UAC

检测入口验证固定安装及当前模块，在本次启动、认证、通信和有界退出观察期间持有全部载荷句柄，在提权前用 `GetProcessTimes` 取得自身创建时间，再用 `ShellExecuteExW` 的固定绝对路径、`runas` 和 `SEE_MASK_NOCLOSEPROCESS` 启动同一个 helper。创建时间直接将 FILETIME 的两个 DWORD 合为 uint64，不经过 Unix 时间、纳秒、浮点或日期格式化转换。参数仅为固定动作、自身 PID、随机 suffix 和该创建时间；工作目录固定为受保护目录，不经过 shell 命令或 PowerShell 字符串。

ShellExecuteEx 的 BOOL 成功且取得非空的本轮进程句柄时，probe 立即取得其所有权，保留至本次退出观察结束；后续 PID、身份或通信失败仍走同一收尾路径。PID 由该句柄取得，不能仅信任一个以后可能复用的数字。成功却空句柄只表示无法建立关联，不能声称没有 helper 或已完成进程清理；BOOL 失败只按即时 last-error 分类，不把失败输出字段当作有效的进程关联。管理员入口亦先打开并保留请求 broker 的查询/同步进程句柄，确认其仍在运行，并在同一句柄上查询原始创建 FILETIME，与提权前捕获的值精确比较后才进行 token 验证或创建管道。这样拒绝 UAC 等待期间原 broker 已退出、PID 随后被复用的情况；持有句柄及后续存活监视继续防止检查后的退出或复用。

`ShellExecuteExW` 可能等待系统 UAC 同意/取消界面。IPC 启动/读写期限从它返回后计算，不能称为“UAC 弹窗超时”。用户取消映射到固定 `cancelled`，不重试提权；普通入口在等待同意期间退出时，随后才出现的 helper 必须检查 broker 存活并自行退出，不能承诺软件能关闭系统同意界面。

## 身份认证

身份仅从真实进程句柄及系统 token 查询取得。请求 JSON、PID 数字、随机名字和客户端提供的 SID 都没有授权效力。

管理员 helper 验证 broker 身份采用两条明确路径：

1. helper 与 broker 的 User SID、AuthenticationId、Windows SessionId、logon SID 全部相等，允许已提升调用者，也支持 hosted VM 的高权限双进程测试。
2. helper 自身确已提升，系统返回的 `TokenLinkedToken` 身份与 broker 的上述四项全部相等，并确认两者同一 User SID 和 Windows SessionId。关联 token 必须来自系统查询并关闭返回句柄。

UAC 会创建关联的登录会话，不能要求提权前后 AuthenticationId 或 logon SID 必然相等。第一条直接匹配成功就不查询关联 token；只有需要第二条时，关联查询缺失、失败或任何字段不匹配才导致拒绝。没有仅按同 SID/同 Session 放行的第三条回退。参考 [Microsoft 对 UAC 两个关联登录会话的说明](https://learn.microsoft.com/en-us/troubleshoot/windows-client/networking/mapped-drives-not-available-from-elevated-command)。

broker 的认证方向使用本轮 `ShellExecuteExW` 进程句柄作为启动关联：实际管道 server PID 必须与它吻合且该进程仍存活，helper 的实际 token 必须提升、User SID 和 Windows SessionId 与 broker 一致。高权限端再负责完整的直接/关联登录身份验证。broker 无需假定普通权限能够查询高权限端的 linked token。任何认证失败都在发送后续数据之前停止。

## 管道对象和句柄

管理员端在核对 broker token 后创建唯一管道 `\\.\pipe\OpenRemote.Helper.v1.<suffix>`。只创建一个实例，采用 `PIPE_ACCESS_DUPLEX | FILE_FLAG_FIRST_PIPE_INSTANCE | FILE_FLAG_OVERLAPPED`，`maxInstances=1`，字节模式及 `PIPE_REJECT_REMOTE_CLIENTS`。名字已存在直接失败；不连接另一个服务、不更换名字重试，也不增加第二实例。

创建时明确指定 BA owner、protected DACL：SYSTEM/Administrators 完整权限，OWNER_RIGHTS 只有 READ_CONTROL，**已验证 broker 的 logon SID** 获得精确 `0x12019b` 访问位，即通用文件读写映射去掉 `0x4`（`FILE_APPEND_DATA` / `FILE_CREATE_PIPE_INSTANCE`）。不授予 `WRITE_DAC` 或 `WRITE_OWNER`。指定 medium mandatory label，拒绝低完整性写入。不能以 high helper 默认的用户 owner 创建对象；该用户同时拥有 medium broker，owner 的隐含 `WRITE_DAC` 会破坏窄权限 ACE。BA owner 加 OWNER_RIGHTS 明确限制隐含 owner 权利，避免只依赖 medium token 的 BA deny-only 属性。

普通端使用对应的精确数据访问位打开，带 `SECURITY_SQOS_PRESENT | SECURITY_IDENTIFICATION`，不请求包含创建实例权限的 `GENERIC_WRITE`。显式禁止远程连接仍由 server 的原生创建标志提供，不能仅检查客户端字符串为本机路径。

`ConnectNamedPipe` 先使用独立 OVERLAPPED/event 完成有界连接，只有连接已完成且没有未结束的 OVERLAPPED 后才交给 `os.NewFile`。取消时调用 `CancelIoEx` 并收回最终完成状态，之后才释放 event/OVERLAPPED 内存。包装后实际设置期限成功，并经 `SyscallConn().Control` 调用 `GetNamedPipeClientProcessId` / `GetNamedPipeServerProcessId`，不在可并发关闭的裸数字句柄上查询。

helper 核对真实 client PID 与事先持有的 broker 进程相符，broker 核对真实 server PID 与本轮提升进程相符。双方在认证和通信期间持续持有相关进程句柄；首个错误对端即失败退出，不把另一次连接当成同一授权会话。

## 有界协议和结果

管道帧为 4 字节 little-endian body length，再接 1–256 字节严格 UTF-8 JSON。读取固定缓冲，不按不可信长度分配；拒绝重复键、未知字段、错误版本、尾随 JSON 和错误状态的动作。按状态只接受：

1. broker → helper：`{"version":1,"action":"hello"}`。
2. helper → broker：`{"version":1,"result":"authenticated"}`。
3. broker → helper：`{"version":1,"action":"exit"}`。

连接最多 10 秒，三帧交换合计最多 10 秒，普通入口最后等待实际退出最多 5 秒，均使用固定绝对 deadline，不因分片输入延长。helper 的连接预算从 server 创建开始，broker 的预算从 ShellExecuteEx 返回开始。helper 等待时同时观察已持有 broker 的退出；broker 不再存在、EOF、错误帧或超时均使其关闭资源并退出。普通端只有收到已认证回应、成功发出 exit，并确认本轮 helper 实际退出码 0 后才报告成功。中途 EOF 不算成功。

probe 成功写出 exit 后保持 pipe 打开，只有观察到 helper 实际退出码 0 后才释放 Payload。失败时先关闭已取得的本端 pipe、停止并 join 自有监视任务，再通过同一进程句柄作有界退出观察；成功写出 exit 后从该时刻起算，较早失败则从失败确定并关闭本端 pipe（若有）时起算，每轮只设一次 5 秒绝对期限，不在收尾时重置。退出观察超时仍返回固定失败，随后释放 probe 自有资源，不能宣称 helper 已退出或进程清理已完成；较早的认证/协议失败也不能因随后退出码为 0 而变成成功。helper 继续依照 EOF、broker 退出和自身阶段期限退出，正常读完 exit 后自行退出，不等待 broker 退出。production 不依赖 PROCESS_TERMINATE，也不增加强杀、Job 或后台清理进程；故意 hung 的测试进程由 fixture 自己持有的终止句柄清理。

stdout 只输出一条不超过 256 字节的固定 JSON，outcome 为 `authenticated`、`denied`、`cancelled`、`timeout` 或 `deployment-unavailable`。结果由普通入口已验证的状态决定，不能把任意 helper 子进程退出码直接传给结果编码器；错误/异常退出不能误映射成功。stderr 只输出固定类别，不输出原始请求、token、用户名、SID、路径或系统命令行。无网络名、网络密钥、配置文件及 EasyTier 启动动作。

## 文件与调用覆盖

- 整理现有 `helper_protocol.go` / `_test.go` 草稿，移除没有调用方的 plain stdin bootstrap wrapper，保留管道 hello 的严格测试，加入并使用严格身份关系检查；仅为本片实际入口提供协议，不提交无调用的未来配置动作。
- 新建 helper 的 Windows 原生实现和 `cmd/network-helper` 固定入口，分开处理 token/进程身份、单实例管道与普通入口流程；不增加公共可指定安装路径或启动器 hook。
- 如需复用管理员检查，从 `setup_windows_amd64.go` 原样提取未 tagged 的基础检查，保留 setup 错误类型、检查顺序和 thread-token 语义。
- `setup_manifest.go`、精确 fixture、setup builder、SOURCE/完整 Go notices 和 setup smoke 同时更新固定十一文件契约；不只改其中一处。payload 的旧三文件 manifest 不变。
- 增加纯协议/身份关系前置测试；新增 hosted-native helper 脚本及显式测试入口。原有 Rust、PE、三轮 TUN、两项 DLL、payload 和全部 setup 门槛保留。
- 本片不增加 Electron 入网按钮或 renderer 的原生 API。桌面正式接入需另一个包含用户交互和真实 UAC 的完整片，不用检测结果伪装组网连接。

## 验收与不可外推的结论

本机仅运行明确筛选的纯协议、帧、身份关系、manifest、SDDL 和 stream 测试，以及 vet、compile-only、脚本 AST/普通机器立即拒绝；不能执行生成 EXE、调用 OpenInstalled/Install/Uninstall、运行 Cargo 或改现有系统状态。

一次性 hosted Windows 的正向路径必须是两个真实独立进程：安装本轮 helper，运行固定普通入口，在已有高权限上下文启动高权限角色，实际核对双方 PID/token、完成三帧、观察实际退出、释放句柄后卸载。它只证明已提升调用者路径，**不证明系统显示过 UAC 或真实 split-token 路径通过**。

原生负测使用真正的进程创建/token，而不是在线程 impersonation 后 `exec.Command`：覆盖未提升角色拒绝、异账户进程、错误 PID 的同会话进程、管道抢占、同名额外实例/改 DACL 拒绝、错误帧/截断、连接或读写超时、broker 退出、helper 异常退出及精确账户/进程/管道/安装清理。记录实际测试类型，不能把不可用的第二登录会话或 linked token 用 SKIP/宽松回退记成成功。

直接/关联 token 的身份比较边界由纯输入测试完整覆盖，包括同 SID 不同 AuthenticationId、同 SID 不同 SessionId、不同 logon SID、无关联、不匹配关联及 OS 查询失败。参数测试覆盖原始创建时间的边界与非规范编码；原生必跑 `broker-creation-mismatch` 用真实、仍存活的合法 broker PID 配不同创建时间，确认在管道创建前拒绝，无需人为制造 PID 复用。medium 管道 DACL/OWNER_RIGHTS/mandatory label 必须由真实、已核对身份与 BA-disabled 的 restricted medium 进程验收；high/high 正测不能代替。若 VM 不能构造该 fixture，该权限边界继续记为未验收，不能跳过后声称本片全部成功。restricted token 也不是 UAC 关联登录证据。

正式开发机/目标设备的 UAC 同意、取消、替代管理员账户凭据、用户退出后同意以及 UI 等待行为须另行人工验收，并保留“替代账户不受支持、明确拒绝”的首版约束。签名/可信来源、后续固定网络配置、受控子环境、suspended core → Job → resume、断开清理和真实双端串流不属于本片完成标准。
