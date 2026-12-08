# 应用自有网络加入与退出 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 让两台可信 Windows 终端主动加入同一私有 EasyTier 信任圈，自动发布真实 IPv4，退出、断流或更址后拒绝旧地址与旧媒体批准，同时保持现有 external Apollo/Moonlight/EasyTier 配置不受接管。

**Architecture:** 旧配置和现有 `network` 提供者继续表示 external；owned 是独立的本应用运行模式。服务只向已认证用户发有限加入材料，以 `network_generation` 和严格递增 `network_sequence` 接受地址状态；Electron main 通过独立可取消的 broker/helper 生命周期启动固定 EasyTier core，core 只报告实际创建 TUN 的身份与新鲜状态。

**Tech Stack:** Node 24 / TypeScript / Fastify / SQLite / Electron / React / Go Windows API / 固定 EasyTier v2.6.4 / 固定 rust-tun / GitHub-hosted Windows。

---

本计划依据已批准的 [owned-network-join-design.md](../specs/2026-12-08-owned-network-join-design.md)，用户已经批准继续实现，不再申请设计或执行方式确认。继续当前 `feat/desktop-control-plane` 分支；每个任务由实现代理按 TDD 完成，再进行规格审查和代码质量审查。完整产品在所有任务及隔离验收完成前不得标记完成。

## 2026-12-08 实施状态

勾选表示下述源码或对应验证已有证据，不表示整项原生验收或独立任务提交完成；提交及 fresh CI 由最终集成统一处理。具体本地记录见 [validation.md P20](../../validation.md)。

| 范围 | 当前状态 |
| --- | --- |
| Tasks 1–3 | 迁移、加入材料、服务代次与会话失效的源码和本地纯逻辑验证完成。 |
| Tasks 4–5 | core/TUN 补丁、join broker/helper、构建与原生测试源码已实现；fresh hosted Rust、受保护安装和原生运行证据尚未取得。没有本轮 Rust red 阶段运行记录。 |
| Task 6 | Electron/main/controller/设置页面源码及纯逻辑、静态渲染验证完成；未启动真实桌面、UAC 或网络载荷。 |
| Task 7 | 部署文档和现有 hosted workflow 已更新；双节点脚本及实际运行尚缺已授权的测试基础设施，前置条件见[双节点验收记录](2026-12-08-owned-network-acceptance-prerequisites.md)。 |

主代理本轮记录 `npm test` 共 211 项，210 PASS、0 FAIL、1 项因本机符号链接权限而 SKIP；`npm run typecheck`、`npm run build` 均 exit 0。命名纯 Go 检查共 324 PASS（11 顶层及 313 子例）、0 FAIL/SKIP，notice 检查 31 PASS；Go build 与两个补丁在 clean pinned source 上的正向 apply-check 均通过。这些结果不代替 Rust 执行、真实 UI/UAC、双节点或媒体成功。

## 共用边界和不变量

- 当前个人电脑只允许编辑源码、运行纯 Node 测试、临时回环管理服务、纯 Go 输入测试和 compile-only 检查。禁止启动 EasyTier/Tailscale/Apollo/Moonlight、桌面诊断、安装器、setup/helper/core、真实网卡、路由或网络烟测；原生验证只在一次性 hosted Windows 或隔离 VM 进行。
- `networkMode` 缺失、旧安全存储和全新默认配置均归 `external`。`network:'easytier'` 永远不能隐式表示 owned。已登记 external 设备继续允许名称、地址和提供者 PATCH；只有 external↔owned 跨界要求先移除本机再重新登记。
- owned 地址是运行态只读投影，不写入 `LocalConfig` 或设置草稿；renderer 不接收网络密钥、TOML、命令行、可执行路径或任意环境变量。凭据仅在本次 main 生命周期存在。
- 服务材料固定为 `{networkName, networkSecret, bootstrapPeers}`。名称为 1–64 字节 ASCII `[A-Za-z0-9_-]` 且不为 `default`；secret 必须是规范 43 字符 base64url 且严格解码为 32 字节；peer 数量 1–2，每条最多 512 UTF-8 字节，只允许显式 `tcp://host:port` 或 `udp://host:port`，拒绝原始空白/控制字符、任意 `@`（含空 userinfo）、路径（包括尾 `/`）、query、fragment、缺失或越界端口。
- `Device` 增加 `networkGeneration: number | null` 与 `networkSequence: number`。external 永远为 `null/0`。owned 登记只允许 EasyTier 与真实 IPv4，在同一事务分配 generation=1、sequence=0；没有有效地址时 `last_seen` 仍为 NULL。SQLite 另持久化 `network_closed`，让显式 leave 终止本代；begin 清除此标记，地址租约过期则不终止运行代次。
- 仅新增 `GET /v1/network/bootstrap` 和 `POST /v1/devices/:id/network/begin`；owned 状态复用现有 heartbeat。bootstrap 仅用户 bearer 可取，响应 `Cache-Control: no-store`，未配置返回 503；设备凭据、未登录请求均为 401。
- owned heartbeat 只接受 `{generation, sequence, address: string | null}`。generation 必须精确匹配，sequence 必须为安全整数且严格大于持久值；`null` 表示不可用并保留最后地址，且终止当前代次，后续 ready 必须先 begin 新一代。新一代 begin 已经是不可用状态，客户端在首次地址 ready 前不发送 null 心跳。旧空体 heartbeat 对 owned 返回 409，对 external 保留现有行为。
- begin 以 `{expectedGeneration}` 做事务内 CAS；成功只前进一代、sequence 置 0、`last_seen=NULL` 并结束旧 pending/approved 会话。响应丢失时客户端停止本轮，绝不猜测代次。
- 每次新代、offline、地址变化、owned heartbeat 45 秒过期和删除都先结束相关会话，再清剪贴板和活动文件；外部设备的历史过期和快照行为保持不变。旧代或迟到状态永远不能恢复 ready。

## 变更面清单

| 责任 | 必须触及的文件 |
| --- | --- |
| DB v1→v2 | `apps/server/src/database.ts`, `apps/server/test/database.test.ts`, `apps/server/test/backup.test.ts`, `apps/server/test/fixtures/legacy-schema.sql`（只读不改） |
| 材料验证 | `packages/core/src/network-bootstrap.ts`, `packages/core/src/index.ts`, `packages/core/src/types.ts`, `packages/core/test/network-bootstrap.test.ts`, `packages/core/test/adapters.test.ts` |
| 服务路由/代次 | `apps/server/src/index.ts`, `apps/server/src/main.ts`, `apps/server/test/network.test.ts`, `apps/server/test/server.test.ts`, `apps/server/test/clipboard.test.ts`, `apps/server/test/files.test.ts` |
| 固定 core/TUN | `engines/network/easytier-windows.patch`, 新的 `engines/network/rust-tun-owned.patch`, `scripts/build-network-core.ps1`, `engines/network/manifest.go`, `engines/network/manifest_test.go`, `scripts/build-network-setup.ps1`, `engines/network/notice-supplements.json` |
| Join helper | 新的 `engines/network/join_protocol.go`, `join_protocol_test.go`, `join_windows_amd64.go`, `join_windows_amd64_test.go`; `helper_windows_amd64.go`, `helper_protocol.go`, `cmd/network-helper/main_windows_amd64.go` |
| Electron | `packages/core/src/secure-store.ts`, `packages/core/src/types.ts`, `packages/core/src/index.ts`, 新的 `apps/desktop/src/network-engine.ts`, `apps/desktop/test/network-engine.test.ts`, `apps/desktop/src/controller.ts`, `apps/desktop/src/main.ts`, `apps/desktop/src/preload.ts`, `apps/desktop/renderer/src/App.tsx`, desktop tests |
| 部署/验收 | `deploy/.env.example`, `deploy/compose.yaml`, `deploy/compose.relay.yaml`, `docs/architecture.md`, `docs/deployment.md`, `.github/workflows/network-core.yml`, 新的 `scripts/smoke-network-join.ps1`, `docs/validation.md` |

## Task 1: SQLite 精确 v1→v2 迁移

**Files:** `apps/server/src/database.ts`, `apps/server/test/database.test.ts`, `apps/server/test/backup.test.ts`, `apps/server/src/index.ts`（设备 INSERT 的列名单）。

- [x] 已增加真实旧 v1 磁盘库、v1→v2 数据保留、新库/空 v0 版本断言，并通过本地数据库测试；本清单仅记录现有测试和 green 结果，不补造 red 阶段记录。
- [x] 保留当前完整 schema 文本作为 `schemaV1`，从内存库执行与生产完全相同的 ALTER 生成 `expectedV2`；未手写仅列名相同的 schema。固定迁移 SQL：

```sql
ALTER TABLE devices ADD COLUMN network_generation INTEGER
  CHECK(network_generation IS NULL OR
        (typeof(network_generation) = 'integer' AND network_generation BETWEEN 1 AND 9007199254740991));
ALTER TABLE devices ADD COLUMN network_sequence INTEGER NOT NULL DEFAULT 0
  CHECK(typeof(network_sequence) = 'integer' AND network_sequence BETWEEN 0 AND 9007199254740991);
ALTER TABLE devices ADD COLUMN network_closed INTEGER NOT NULL DEFAULT 0
  CHECK(typeof(network_closed) = 'integer' AND network_closed IN (0, 1));
PRAGMA user_version = 2;
```

- [x] `checkDatabase` 精确接受：版本 0 空库、版本 0/1 完整 v1、版本 2 完整 v2；其它版本或结构（包括 v1 版本号配 v2 表、改变 CHECK/default/列顺序）拒绝。版本 0/1 在一个 `BEGIN IMMEDIATE` 中建 v1/执行三条 ALTER/标记 v2。
- [x] 只读结构预检发生在切换 WAL 前；迁移失败显式 rollback 并关闭连接，成功后再设置 WAL、foreign keys 和 busy timeout。拒绝时主库字节保护、热 journal 及迁移回滚已有本地回归。
- [x] 设备 INSERT 改为显式列名单，保留 external 默认值；backup 测试验证 generation/sequence、令牌、会话快照保留及临时交换不被恢复为可用状态。
- [x] 拒绝版本测试已调整为 3，覆盖 v1/v2 错配、并发迁移后重新检查、重复打开和迁移失败回滚；`database.test.ts`、`backup.test.ts` 已纳入通过的完整 `npm test`。

## Task 2: 加入材料验证与服务 bootstrap

**Files:** `packages/core/src/network-bootstrap.ts`, `packages/core/src/index.ts`, `packages/core/src/types.ts`, `packages/core/test/network-bootstrap.test.ts`, `apps/server/src/index.ts`, `apps/server/src/main.ts`, `apps/server/test/network.test.ts`, `deploy/.env.example`, `deploy/compose.yaml`, `deploy/compose.relay.yaml`。

- [x] 已增加并通过 validator 的有效/无效向量：规范 secret、两种 URI、空值/default/Unicode/控制符/超长名称、secret 非规范编码、三 peer、userinfo（含 `tcp://@host:1`）、空白、尾 `/`、query/fragment、未显式端口、端口 0/65536、未知字段。
- [x] 新建 `validateNetworkBootstrap(value: unknown): NetworkBootstrap`，只投影三个字段，使用固定错误信息且不把 secret 或原始 URI 回显。secret 解码后重新 base64url 编码并与输入逐字比较；URI 使用 `URL` 加额外 raw-character 检查，合法 DNS/IPv4/带方括号 IPv6 host 均按显式端口解析，不接受 `@`。
- [x] `LocalConfig.networkMode` 已设为 `'external' | 'owned'`，`defaultConfig` 使用 external；`validateConfig` 缺字段时归 external，owned 只允许 EasyTier 且不把动态地址当作配置输入。安全存储加载复用该缺省规则，load 只归一化返回值而不写回旧密文。
- [x] `createApp` 接受已验证的可选 `networkBootstrap`，在打开数据库前完成环境配置校验。用户认证的 `GET /v1/network/bootstrap` 成功返回 `{bootstrap}` 并设置 `Cache-Control: no-store`，缺材料 503，设备 token/未登录 401；材料隔离及禁缓存已有回归。
- [x] `main.ts` 读取容器内的 `EASYTIER_NETWORK_NAME`, `EASYTIER_NETWORK_SECRET`, `EASYTIER_BOOTSTRAP_PEERS`；全空表示关闭，部分缺失或非法立即抛固定配置错误。服务使用相对 `packages/core/src/network-bootstrap.ts` 导入并完成构建。
- [x] `deploy/compose.yaml` 从独立的 `OPEN_REMOTE_NETWORK_*` 宿主配置映射加入材料；relay 继续读取原有 `EASYTIER_NETWORK_NAME` / `EASYTIER_NETWORK_SECRET`，新增 `--secure-mode`。validator、服务、配置和 Compose 映射测试以及 typecheck/build 已通过；未重启或迁移任何运行中的 relay。

## Task 3: Device generation、heartbeat 与会话失效

**Files:** `apps/server/src/index.ts`, `packages/core/src/types.ts`, `apps/server/test/network.test.ts`, `apps/server/test/server.test.ts`, `apps/server/test/clipboard.test.ts`, `apps/server/test/files.test.ts`, `apps/server/test/backup.test.ts`。

- [x] 已增加并通过 owned 注册、external 注册与地址/provider PATCH、相同 expectedGeneration CAS、旧代/重复/逆序/越界 sequence、无代次 heartbeat、错误地址和删除凭据的回归向量。
- [x] 扩展 `DeviceRow`, `DeviceInput`, JSON schema、`deviceView` 和 core `Device`；owned 注册在同一 INSERT 事务中设 generation=1/sequence=0，初始 `last_seen=NULL`。owned PATCH 只允许 name；external PATCH 继续 name/address/network。
- [x] 实现 `POST /v1/devices/:id/network/begin`：设备 token、owned 模式、`expectedGeneration` 安全整数校验；事务内 compare-and-swap，成功递增 generation、seq=0、last_seen=NULL、结束 pending/approved 旧会话并审计。CAS 失败返回 409，不能部分写入。
- [x] 扩展原 heartbeat：external 继续接受空体；owned 必须严格对象、代次相等、sequence 严格前进。ready 地址必须 IPv4；offline 保留旧 address、将 last_seen 置 NULL。地址变化、offline、新代和删除调用现有 `endDeviceSessions`/`setSessionStatus` 以清剪贴板、文件和 secret。
- [x] 在 owned heartbeat、设备/会话读取、审批和请求入口处理 45 秒过期；显式 null heartbeat 终止本代，begin 清除终止标志。旧会话失效、剪贴板和文件清理及 external 兼容已有回归。
- [x] backup/reopen 的 generation/sequence、旧代和低序拒绝测试，以及现有 external clipboard/files/backup 已通过完整 `npm test`。

## Task 4: 固定 core 的 create-only TUN 身份与状态投影

**Files:** `engines/network/easytier-windows.patch`, new `engines/network/rust-tun-owned.patch`, `scripts/build-network-core.ps1`, `engines/network/manifest.go`, `engines/network/manifest_test.go`, `scripts/build-network-setup.ps1`, `engines/network/notice-supplements.json`, fixed upstream checkout only in hosted job。

- [x] Rust create-only、创建失败不打开同名适配器、新代标签、投影单调/代次撤销及候选子网重叠的单元测试源码已增加；本轮未执行 Rust 测试，未取得 Rust red 记录。投影时效已有纯 Go 检查。
- [x] 对固定 rust-tun 依赖增加窄补丁：保留 DLL 核验，owned 路径调用实际 `Adapter::create`，从正在使用的 session adapter 读取真实 `LUID u64`；不按名字二次 open 或以请求 GUID/名字作所有权证明。非 owned 默认行为不变。
- [x] 在 EasyTier owned 路径把 LUID 转成 GUID，地址、路由、MTU、链路和 registry 配置只用绑定身份；每次 DHCP 候选子网选择后先检查现有网络冲突，冲突直接失败。`10.126.126.0/24` 只作为上游回退，不接受用户 ipv4 池；真实 OS 行为留待 hosted 验证。
- [x] clear 旧 `NicCtx` 前撤销旧投影；新 NIC 完成地址配置后再发布 `(runId,nicGeneration,sequence,LUID,tick)`；IPv4 由 helper 按真实 LUID 读取 OS，不信任 core 缓存地址，服务 generation 不进入 core。独占句柄、最新值槽、每秒一帧、≤512B 和每次写≤2秒的源码已实现。
- [x] 更新固定 source path/patch digest、Cargo 锁定、rust-tun patch 注入、manifest/setup 和 notice 收集；新增文件纳入已审查白名单，保留原有门槛。clean pinned source 的两补丁正向 apply-check、纯 Go 绑定及 notice 检查已通过。
- [ ] hosted Windows 执行 Rust、真实 TUN/DHCP/LUID、PE import、许可和清理测试。精确 head 的网络 job 必须无 FAIL/SKIP，产物另列来源/摘要；本地 compile-only 不代替这些结果。

## Task 5: 独立 join broker/helper 与 core Job 生命周期

**Files:** new `engines/network/join_protocol.go`, `engines/network/join_protocol_test.go`, `engines/network/join_windows_amd64.go`, `engines/network/join_windows_amd64_test.go`, `engines/network/helper_windows_amd64.go`, `engines/network/helper_protocol.go`, `engines/network/cmd/network-helper/main_windows_amd64.go`, Go smoke scripts/workflow。

- [x] 纯 Go 测试已覆盖并通过：4 字节 little-endian 长度、join 控制帧≤4096B、状态帧≤512B、重复/未知字段和错误状态拒绝、分片绝对 deadline、tick/代次/序号旧帧拒绝及固定错误；probe-v1 原合同保留。
- [x] 新增独立 `join-v1` broker 与 `serve-join-v1 <pid> <suffix> <created>` helper role，复用现有 FILETIME、PID/token、linked-token 和窄 ACL pipe 身份。`cmd/network-helper` 传递 stdin/状态句柄只给 join role，probe role 继续不读 stdin。
- [x] broker 独占 stdin 监督、每 2 秒活跃帧、EOF/取消/5 秒超时及 UAC 等待期间独立 watcher 的源码已实现；取消和时限的纯逻辑检查通过，真实 UAC/晚同意尚未验证。
- [x] helper 固定 payload 路径、suspended→Job→resume、明确继承句柄、secret 独占 stdin/EOF、环境白名单和固定禁用策略的源码已实现。
- [x] helper 私有投影、LUID/OS 查询、过期撤销及统一 leave/fault 有界收尾的源码已实现；只关闭本轮句柄/Job。纯投影策略检查通过，实际 TUN/IP/route 清理仍待 hosted。
- [x] 本机命名纯 Go 检查 324 PASS（11 顶层及 313 子例），0 FAIL/SKIP；`go -C engines/network build -mod=readonly ./...` exit 0。新增原生 fixture 和 hosted workflow 源码已接入。
- [ ] hosted 执行普通/高权限、受控取消/晚启动、句柄继承、断流、Job、core cleanup 和原有 helper/setup gates；受控路径不代表真实交互 UAC，后者留给两台实机验收。

## Task 6: Electron join/leave、状态和媒体地址绑定

**Files:** `packages/core/src/types.ts`, `packages/core/src/index.ts`, `packages/core/src/secure-store.ts`, `packages/core/test/adapters.test.ts`, `packages/core/test/secure-store.test.ts`, new `apps/desktop/src/network-engine.ts`, `apps/desktop/test/network-engine.test.ts`, `apps/desktop/src/controller.ts`, `apps/desktop/test/controller.test.ts`, `apps/desktop/src/main.ts`, `apps/desktop/src/preload.ts`, `apps/desktop/renderer/src/App.tsx`。

- [x] legacy secure-store、invalid mode、default external、owned address read-only、join immediate-return/cancel 的纯逻辑测试已通过。`LocalState` 增加不含 secret 的独立 owned runtime；`DesktopApi` 只暴露无材料参数的 `joinNetwork`/`leaveNetwork`。
- [x] main-only Controller 获取并校验 `/network/bootstrap`，由 `network-engine.ts` 启动固定 broker 并保存本轮可取消 handle；join IPC 立即返回 `joining`。leave/logout/shutdown 的先取消/离线、后有界等待及原有媒体生命周期已实现并通过模拟测试。
- [x] Controller 分支 heartbeat：external 仍发送 `{}`；owned 使用代次/递增序号/地址，首个 ready 前不发 null，新设备实际 ready 后才登记，旧设备先 begin，响应丢失停止。诊断不启动 owned 网络；删除后停止/重开/等待中的凭据恢复已有回归。
- [x] owned 地址变化/过期/失效先停止本应用 Moonlight 和文件任务；批准、启动前二次检查及 refresh 检查当前地址绑定，external 媒体路径保留。相关纯逻辑回归通过。
- [x] 设置页面源码及静态渲染测试已完成：owned 状态/只读地址、external 可编辑地址/提供者、登记后模式跨界说明、草稿不写入 DHCP 地址。preload 白名单不接收任意材料、路径和命令；未启动真实 UI。
- [x] 桌面/core 纯逻辑及静态渲染测试已纳入完整 `npm test`，typecheck/build exit 0；独立审查发现的退出时限和设备删除恢复问题已修复并回归。
- [ ] 在隔离环境执行真实安装态桌面退出/重开/地址变化界面及媒体接口检查；当前电脑不运行 smoke:desktop、安装器、helper 或网络载荷。

## Task 7: 隔离双节点验收、部署文档和最终审计

**Files:** new `scripts/smoke-network-join.ps1`, `.github/workflows/network-core.yml`, `deploy/.env.example`, `deploy/compose.yaml`, `deploy/compose.relay.yaml`, `docs/architecture.md`, `docs/deployment.md`, `docs/validation.md`, PR body evidence file。

- [x] 已记录[双节点验收前置条件](2026-12-08-owned-network-acceptance-prerequisites.md)：需要两个独立 Windows 系统和双方可达的专用 relay，当前没有已授权的测试基础设施；同机两个 TUN 不替代双节点。
- [ ] 在已授权环境实现隔离 Windows 双节点脚本；使用每端独立的临时 payload/data/Job 与专用 relay，预检不接入当前用户网络，不读取现有凭据，退出逐一验证资源清理。脚本尚未实现，不默认使用生产 relay 或当前机器网卡。
- [ ] 在两个隔离节点证明：A 无可达 peer 时等待；放通本次专用 relay/peer 后与 B 收敛到不同实际 DHCP IPv4，分别验证地址就绪与双向数据可达；再验证错误 secret、候选子网冲突、NIC 重建/更址、状态断流、停止重开和旧代次失效。relay 可能先提供路由，不断言 A 必须等 B 才有地址。
- [ ] 真实 UAC/linked-token、普通/替代管理员账户取消、helper late consent、两台实机 Sunshine/Moonlight/音频键鼠和跨省 direct/relay 仅作为后续独立验收；至少十分钟 1080p60、RTT/抖动/丢包/操作到画面延迟必须实测，不能用编码 FPS 代替。
- [x] 部署/架构文档已写明单信任圈、无公网/IPv6仍需可达 bootstrap/relay、secure-mode、完整备份恢复和 v1→v2 回退边界；不承诺 direct、低延迟或分享撤销驱逐持钥成员。
- [x] 已更新现有 hosted workflow 的补丁来源、纯协议和新增单节点原生 fixture，保留 diagnostics/notices/core/helper/setup 门槛；这不包含双节点成功证据。
- [ ] 下载 fresh CI API/log，核对准确 head、merge tree、0 FAIL/SKIP、cleanup markers 和 artifacts；更新 PR 正文。该 fresh 运行尚未取得结果。

## 最终集成检查

- [x] 已重读计划/批准设计并独立审查 external 旧配置、旧 PATCH/heartbeat 和当前串流共存边界；本轮没有启动或接管 Apollo/Moonlight/EasyTier。
- [x] 主代理记录 `npm test` 211 项：210 PASS、0 FAIL、1 symlink 权限 SKIP；`npm run typecheck`、`npm run build` exit 0。本地 skip 如实保留，未记作 211/211 或原生通过。
- [x] 允许的纯 Go 命令 `go -C engines/network test -mod=readonly -run '^(TestHelperProtocol|TestHelperIdentity|TestHelperPipePolicy|TestJoinProtocol|TestJoinProtocolFrameBodiesAreStrictJSON|TestJoinPolicy|TestJoinOwnedSnapshot|TestPatchBindings|TestManifest|TestSetupInventory|TestSetupStreamRecords)$' -count=1 -json` 为 324 PASS（11 顶层及 313 子例）、0 FAIL/SKIP；Go build exit 0，notice 31 PASS，两补丁正向 apply-check 通过。
- [x] 最终控制面与原生补丁独立源码审查已完成，未遗留具体严重/重要阻断；检查包含秘密边界、句柄/Job 清理、旧代失效及数据库拒绝/恢复。静态审查不替代原生、UI 或双节点执行。
- [ ] 只有 hosted 隔离双节点和后续真实设备验收都明确记录后，才可把“完整软件和服务功能”标记为完成；否则在 PR 和最终回复中列出未测项与实质风险。
