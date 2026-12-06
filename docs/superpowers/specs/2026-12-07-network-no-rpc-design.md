# Controlled Core Without Local RPC

日期：2026-12-07。范围是应用自有组网的一个安全前提：受控核心可在没有裸 TCP 管理入口时维持 TUN。完整软件目标继续 active，受保护载荷、UAC/helper、应用入网和双端媒体仍分别实现及验收。

## 依据与选择

固定 EasyTier v2.6.4 的 `core.rs::run_main` 无条件创建 `ApiRpcServer`。其 IP 白名单不能识别本机用户，管理 API 可读秘密配置并修改网络；省略端口或传 0 仍会创建监听。P8 已证明受控核心的两轮实际 TUN 生命周期，但不能把该诊断管理入口带入提权产品。

选择新增显式 `--disable-rpc`，跳过 `ApiRpcServer::new` 和 `.serve()`。给现有协议增加 token 需要同时修改所有服务和调用端；在提权 helper 中代理整个管理 API 也超出只启动、停止自有网络的需求。后续 helper 通过受保护本地 IPC 接受窄配置，核心管理端口无需保留。

## 实现边界

- 在现有 `RpcPortalOptions` 新增 `disable_rpc: bool`，默认 `false`，无环境变量别名。英文和中文帮助明确只关闭本地 API RPC；不会关闭出站配置服务器管理或 Magic DNS RPC。
- `run_main` 在整个函数作用域持有 `Option<ApiRpcServer<_>>`。传开关时为 `None`；默认分支保留原 `new(...).serve().await?` 返回的对象。不能在短暂分支中提前 Drop，也不能用 `let _ =` 丢弃服务对象。
- 开关优先于同时提供的 `--rpc-portal`；它不会替代后续 helper 对 `--config-server`、`ET_` 环境和 `accept_dns` 的限制。当前隔离配置继续无配置服务器、清理 `ET_`、`accept_dns=false`。
- 保留此前三个文件的 Windows 副作用/Npcap 补丁；新增路径仅 `easytier/src/core.rs`、`easytier/locales/app.yml`。构建路径门槛精确限定这五个文件，默认 Cargo features 与 lock 不变。
- 网络核心、CLI、Wintun 不进入桌面安装包或 artifact，不启动当前电脑的核心，不改现有网络与服务。

## 验证

既有两轮真实 RPC/TUN/清理测试保持，防止默认分支的服务过早销毁。第三轮显式 `--disable-rpc`，通过操作系统验证存活的精确核心 PID、真实 TUN、IPv4 和子网路由，不调用已禁用的 CLI 管理入口。查询所有 `Get-NetTCPConnection -State Listen` 并按 PID 筛选，覆盖任意 IPv4/IPv6 地址及端口；应为零。保留同样的无关配置快照、哨兵和强制终止清理门槛。

`core::tests::test_disable_rpc_flag` 使用实际 clap 解析器检查默认 `false`、显式开关为 `true`，以及同时传入 RPC 地址时仍为 `true`。该测试在 hosted Windows 中以精确过滤运行，必须实际执行 1 项并成功，零测试不能视为通过。本机不运行上游 Cargo 或产物；本机只做脚本解析、补丁应用/逆向、纯输入检查和环境拒绝检查。

第三轮通过只支持“该隔离配置可在无 TCP 监听时维持 TUN”，不证明所有任意配置都没有管理入口。`--config-server`/`ET_CONFIG_SERVER` 可通过出站隧道暴露管理 API；Magic DNS 在 `accept_dns=true` 时有独立 RPC。二者均须由后续 helper 固定禁止。强制终止、干净 runner 和没有 peer 的范围与 P8 相同，不能扩展为优雅关闭、驱动共存、两端互通或媒体性能。

## 记录方式

原 P6/P7 失败和 P8 成功记录保留。新代码与本规格在同一提交提交，实际 Rust 测试、导入门槛、第三轮烟测、提交号及摘要最终回填现有草稿 PR #1；不为回填最终提交号再次触发整轮构建。测试未完成时不将其写成已通过。
