# Protected Network Payload Verifier

日期：2026-12-07。完整产品目标继续 active。本片提供未来提权 helper 可复用的只读 Windows 载荷信任检查，不安装、启动或卸载核心，不增加桌面入网状态。

## 依据与选择

当前 Electron 按用户安装，目录可由该用户修改，不能作为提权核心的来源。已有 CI 的源码/补丁/实际字节记录解决构建来源问题，不能证明安装后路径、所有者、DACL 或实际打开对象可信。

先实现原生 Go 校验包。单纯按路径检查 ACL 再重新打开文件存在对象替换窗口；用临时 PowerShell 脚本承担提权信任检查增加另一个需保护的程序来源。独立安装器还需解决原子创建、回滚、自删除和许可材料，本片不同时引入这些写入行为。

## 固定入口与持有对象

新增独立 `engines/network` Go module，固定已有依赖 `golang.org/x/sys v0.50.0`，不依赖文件传输模块。仅支持 Windows amd64；公共入口 `OpenInstalled()` 无路径参数，通过 `KnownFolderPath(FOLDERID_ProgramFilesX64)` 定位 `Open Remote Network`。没有 CLI、路径覆盖、环境变量或安装回退。

检查 Windows 卷根至 Program Files 及载荷目录的每个组件，不跳过中间目录；仅接受本机盘符绝对路径。使用 `CreateFile(OPEN_EXISTING, FILE_FLAG_OPEN_REPARSE_POINT | FILE_FLAG_BACKUP_SEMANTICS)` 打开目录，允许共享读写但不共享删除，从而持有父路径；目录 DACL 负责阻止普通用户新增或修改内容。只读打开文件时仅共享读，防止检查期间替换、写入或删除。任何打开失败均失败，不尝试改变 ACL、所有者或网络。

属性、所有者、DACL、最终路径和摘要均从同一个持有句柄读取。拒绝重解析点、类型不符、文件多硬链接和最终路径不符。返回的载荷对象保留全部句柄，调用者必须在后续使用完成后 `Close()`；本片不调用 `CreateProcess`，不声称已解决进程创建和 DLL 搜索策略。

## Windows 权限规则

所有已检查对象的 owner 只接受 LocalSystem、Builtin Administrators 或 TrustedInstaller 的固定 SID。DACL 必须存在且非 NULL，产品目录及文件另要求 `SE_DACL_PROTECTED`；系统祖先不要求该保护位。拒绝不认识的有效 ACE 类型。基本 deny ACE 不授予权限，可保留。仅作用于子对象的 inherit-only ACE 不授予当前对象权限，不用于判断当前对象是否可写；每个实际子对象仍单独检查。

System、Administrators、TrustedInstaller 的 allow ACE 可持有管理权限。其他 SID 的有效 allow ACE 只能包含文件读取、执行、同步及 READ_CONTROL。卷根可额外允许创建新的文件/子目录，以接受标准 Windows 根目录 ACL；仍禁止 DELETE_CHILD、DELETE、写属性/EA、WRITE_DAC、WRITE_OWNER 和通用写/全权。Program Files 和载荷目录不接受这项额外权限。

不尝试解释对象特定或条件 ACE、不按当前用户组计算有效权限、不将 deny ACE 用于抵销危险 allow ACE；复杂或宽于上述规则的环境直接拒绝。该保守规则需由真实目标 Windows 环境另行验收。

## 构建记录与内容

要求 `build.json`、`easytier-core.exe`、`easytier-cli.exe` 和 `wintun.dll`。读取并检查所有直接子项，不允许子目录；每个文件均须满足相同对象信任规则并在返回前保持句柄。额外的普通许可或声明文件允许存在，但也必须可信。用户不能通过在目录中遗留一个可写 DLL 绕过检查。

必需文件名只归一化 ASCII 英文字母的大小写，不将其他 Unicode 字符映射为必需名称；返回的 `CorePath` 保留实际打开文件的名称。

`build.json` 最多读取 16 KiB，使用严格 JSON 结构，固定上游 commit、当前补丁 SHA256、protoc SHA256 和 Wintun SHA256；文件摘要表只接受既有 core/CLI/Wintun 三项，每项必须为小写 64 位十六进制。拒绝未知字段、重复键、缺少字段、尾随 JSON 和摘要不符。摘要从已打开文件读取，不按路径重新读取。该记录是受保护安装内容的一部分，不是数字签名，也不抵御管理员篡改。

## 验证与交付边界

先写安全描述符及 JSON 纯输入测试，确认缺少实现时失败，再实现规则。本机只执行这些纯输入检查、解析/格式和自有代码编译；不枚举当前 Program Files 或读取当前电脑的安全描述符，不运行核心、CLI、安装器或网络命令。

一次性 GitHub hosted Windows VM 在既有核心构建和 TUN 清理后运行实际文件检查：测试开始要求固定目标目录不存在，复制当轮实际 core/CLI/Wintun/build.json，创建明确的管理员 owner 与受保护 DACL；校验成功并持有句柄时实际尝试写、替换、重命名和删除，验证共享锁。分别验证可写文件、可写目录、不可信 owner、重解析点、硬链接、摘要变化、缺少文件、未知 JSON 被拒绝。每轮只移除本测试创建且已核对的精确对象，不递归清理未知目录，不碰用户现有目录。

另创建本次测试专用的普通本地账户，在该真实非管理员令牌下读取已安装测试载荷，并实际尝试改写文件、创建文件、重命名、删除和修改 DACL，均须拒绝。账号和秘密仅在 VM 内存中使用，不进入代码或日志；finally 精确删除自建账户和对象。若 runner 无法执行该检查，应失败，不能跳过或改称普通用户权限已验证。

同一 VM 已加载过 TUN，只证明其上只读校验和文件权限行为，不证明首次安装、驱动安装、无人值守或 UAC 交互。网络 PE/DLL 和实验载荷仍不上传或进入桌面安装包。独立规格、质量复核和实际 CI 记录继续使用现有草稿 PR #1；不合并或发布。

该校验器不能补救安装器先创建可写目录、再收紧 ACL 时留下的既有写句柄；未来安装器必须原子创建受保护目录并拒绝既有不可信路径。完整入网仍需受保护安装、helper 的登录令牌/进程身份验证、窄 IPC、固定禁用 config-server/Magic DNS、清理 ET_*、自有核心生命周期和目标双端验收。
