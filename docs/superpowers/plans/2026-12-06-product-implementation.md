# Open Remote Implementation Plan

> **For agentic workers:** Use subagent-driven-development for independent modules and verification-before-completion before any completion claim.

**Goal:** 实现可运行的 Windows 桌面软件、账户设备与授权服务、开源串流网络适配和自托管部署，持续补齐完整产品验收。

**Architecture:** Node 24 管理服务使用 Fastify/SQLite；Electron/React 桌面通过白名单 IPC 调用本机适配器。Moonlight、Apollo/Sunshine、EasyTier/Tailscale 独立运行，上游能力不重写。

**Tech Stack:** TypeScript、Node 24、Fastify、SQLite、Electron、React、Vite、esbuild、node:test、Docker Compose。

## 1. 管理服务（apps/server）

- [x] 先写 Fastify inject 集成测试：注册登录、错误密码、账户/设备 token 隔离、分享一次性消费/过期、未授权会话与批准、撤销后会话结束、数据库重开。
- [x] 服务测试先失败后通过；实现 `src/index.ts` 与 `src/main.ts`，由根 `npm test` 统一运行。
- [x] 验证默认只监听本机，注册邀请码不提交仓库，审计不含令牌。

## 2. 本机引擎适配（packages/core）

- [x] `test/adapters.test.ts` 先定义合法目标/码率/帧率、shell 注入拒绝、Moonlight 参数顺序、EasyTier/Tailscale P2P/relay/null 解析。
- [x] 执行 `npx tsx --test packages/core/test/*.test.ts` 观察失败后实现白名单参数和只读诊断。
- [x] 子进程只使用 execFile/spawn 无 shell，Moonlight 生命周期只管理自己启动的进程。

## 3. 桌面程序（apps/desktop）

- [x] 实现安全 main/preload、加密配置凭据存储、服务 API、设备心跳和会话轮询。
- [x] 实现 React 中文设备列表、连接请求/来访批准、分享码、配对/串流、设置、诊断、审计与错误反馈；不显示模拟设备数据。
- [x] 执行 `npm run typecheck` 与 `npm run build`；真实 Electron 测试服务流程 8 项通过，退出清理竞态先复现后修复。

## 4. 部署与安装（deploy、scripts、CI）

- [x] 固定和核对 GitHub 官方上游模块、许可、命令与镜像版本，记录 `docs/modules.md`。
- [x] 编写控制服务 Dockerfile/Compose、TLS 反代、持久卷和私有 EasyTier relay；可选 Headscale 明确已有网络迁移影响。
- [x] 本机构建 Windows NSIS，提供 CI 配置及服务和客户端启动、备份与验收说明；GitHub CI 实际重复代码检查、Electron 烟测、NSIS 构建及 Linux 服务镜像启动，记录见 `docs/validation.md`。

## 5. 完整产品核验

- [x] `npm test` 32/32、`npm run typecheck`、`npm run build`、`npm run package:win` 分别检查实际退出码。
- [x] 检查凭据、私钥、会话日志未被 git 跟踪；独立审阅未授权连接/撤销/网络断开边界。
- [ ] 补齐真实两端配对串流、无公网跨省直连/中继、干净机器安装卸载、后台无人值守、文件/剪贴板与隐私功能后，才能标记完整目标完成。
