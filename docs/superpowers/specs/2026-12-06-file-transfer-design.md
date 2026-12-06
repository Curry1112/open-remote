# 已批准会话的文件传输

本阶段在已有产品设计授权范围内补齐单文件双向收发。复用 MIT 许可的 schollz/croc v11.6.9（commit `923570223fa77a3780be354bba73c53c928d9347`），独立进程负责加密传输；管理服务只协调授权、元数据和短期连接凭据。继续使用现有媒体和组网组件，不改变它们的配置。

## 用户行为与边界

仅当前请求者账户和目标设备令牌能够参与已批准且在线的会话。发送方用原生文件选择器选择一个普通文件；接收方逐次同意并选择已有目录。首版最多 2 GiB，不支持文件夹、自动接收、覆盖、自动打开、持久化任务或跨重启续传。不把 croc 的进程退出或发送完毕当作接收成功；接收方校验并发布后才显示完成。

发送前复制到独立临时目录并计算 SHA-256，使发送内容与用户选择时形成的快照一致。接收到目标目录内新建的独立 staging 目录，等待子进程 close，要求只含一个预期名称的普通非符号链接文件，实际大小和 SHA-256 均一致。用文件系统硬链接独占创建最终文件，已有名称一律失败，不覆盖；不支持硬链接的文件系统返回明确错误。退出、取消、拒绝、会话撤销、授权失效、管理服务不可达和到期均停止本程序的传输并清理临时目录。仅删除经过绝对路径边界检查的本次临时目录。

croc 命令行没有写盘前的单文件/大小限制，因此使用固定版本库的小型 Go 辅助程序。它通过 `Options.Prompt` 在创建文件前核对实际清单：恰好一个匹配名称和大小的文件，无目录、链接、打包临时文件；拒绝覆盖及其他问询。原始 stdout/stderr、连接代码、relay password 和本地路径不进入 renderer 或审计。仅通过 stdin 输入本次参数，使用受控环境变量；发送使用 relay-only，接收明确指定同一私有 IPv4 relay 并禁用 Tailcat/局域网发现。不会复用或写入用户已有 croc 配置。

管理服务运营者能够获得文件名、大小、哈希和传输连接代码，因此本功能不声称防范恶意管理服务。croc 加密保护传输链路和只转发流量的 relay。无公网 IP / IPv6 的两端只需能出站连接管理 HTTPS 和 relay 的两个 IPv4 TCP 端口；需要一台可达 relay，不能保证任意网络均可连通或特定跨省带宽。

## 服务契约

`createApp` 可选 `fileRelay: {address, password}`；address 必须 IPv4:port，password 非空且有长度限制。不配置时功能显示未启用。入口读取 `FILE_RELAY_ADDRESS` / `FILE_RELAY_PASSWORD`。服务不启动 relay，不接收文件正文。

`FileTransfer`：`id, sessionId, from ('host'|'requester'), senderName, name, size, sha256, status, createdAt, expiresAt, direction ('send'|'receive')`。status 为 `offered|transferring|completed|declined|cancelled|failed`，direction 按已认证主体推导。

- `POST /v1/sessions/:id/files`，JSON `{name,size,sha256}`，返回 201 `{transfer}`。验证安全 Windows 文件名、整数大小 0..2 GiB、64 位小写 SHA-256；同会话同方向限一个活跃任务。服务生成每任务 192-bit secret，不写数据库。
- `GET /v1/files` 返回 `{available, transfers}`，只列当前主体参与的元数据；没有 code / relay password。
- `POST /v1/files/:id/start` 仅发送方，offered/transferring 时返回 `{secret, relay:{address,password}}`，由 main 启动等待接收。
- `POST /v1/files/:id/accept` 仅接收方，offered 时一次性转为 transferring，返回相同凭据；接收目录选择完成后调用。
- `POST /v1/files/:id/finish` 仅接收方，transferring 时转 completed；客户端先验证并发布文件。
- `POST /v1/files/:id/decline` 仅接收方，offered 时转 declined。
- `POST /v1/files/:id/cancel` 任一参与方，活跃任务转 cancelled。
- `POST /v1/files/:id/fail` 任一参与方，活跃任务转 failed。

每次操作重新认证、复查会话批准与设备在线；未知身份或非参与方返回 404。活动会话失效时撤销任务并抹去 secret。offered 有效 10 分钟，accept 后有效 1 小时；到期删除。队列最多 128 个任务（终态 5 分钟后删除），写入限每主体每分钟 30 次，读取 120 次。审计只存事件/会话/设备，不存文件名、哈希、大小、代码、路径。服务重启任务全部失效，桌面在轮询时停止对应进程。

## 桌面集成

安装包附带由固定依赖构建的 `open-remote-transfer` 辅助程序及许可声明，不要求用户另装 croc，也不新增本机配置字段。内置传输适配器负责快照、受控启动、取消、验证和清理，Controller 负责授权与服务状态。

renderer 状态新增 `filesAvailable, files`；本地任务状态仅有 preparing / running / verifying，不暴露 secret 或路径。白名单接口 `sendFile(sessionId), receiveFile(id), declineFile(id), cancelFile(id)`，renderer 仅传 ID。文件准备、子进程和验证在后台任务中运行，不阻塞 IPC 串行队列、取消、心跳和撤销。原生选择器只持有短 IPC 操作。主进程退出等待自己持有的任务终止和清理。

## 验收

服务：真实 Fastify/SQLite 覆盖双向身份、未批准、离线、重放 accept、越权、校验、配额、过期、撤销、重启和日志无凭据。桌面：真实服务覆盖后台取消、会话撤销、同步失败及无敏感状态。适配器：独立目录验证快照、摘要、现有文件保护、额外文件/链接/摘要不符、取消与清理。真实 Windows croc + 独立本地 relay 完成二进制文件传输、摘要比对、取消与冲突；不触碰原有 overlay / Apollo / 系统网络。最后运行现有测试、类型、构建、Electron 烟测、打包与 CI。
