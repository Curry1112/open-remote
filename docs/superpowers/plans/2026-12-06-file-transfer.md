# 文件传输实施计划

依据 [设计](../specs/2026-12-06-file-transfer-design.md) 在现有分支继续，不把本阶段当作完整产品交付。

1. [x] 服务（独立代理）：先写 `apps/server/test/files.test.ts` 并观察缺失接口失败；实现 `apps/server/src/index.ts` 与 `main.ts` 的短期任务、双端授权和生命周期，定点测试通过。
2. [x] croc 辅助程序与适配器（两个独立代理）：Go 辅助程序用固定库和 Prompt 核对实际 offer，stdin 接收参数，不输出凭据；TS 先写 `apps/desktop/test/file-engine.test.ts` 并观察失败，再实现 `apps/desktop/src/file-engine.ts` 的快照、受控进程、独立 staging、摘要校验、不覆盖和清理。根代理进行真实 relay 验收。
3. [x] 类型和 Controller（root）：检查所有调用与 fixtures；补测试后接入后台传输与轮询，检查退出、撤销和同步失败，复用现有身份边界。保持旧配置格式。
4. [x] main / preload / React（root）：原生文件/目录选择、元数据和可取消状态，文件内容/本地路径/凭据不进入 renderer；扩展真实 Electron 验证。
5. 发布资料（root）：私有 IPv4 relay 的固定版本构建/部署说明、模块来源和许可、功能限制、验收结果；运行测试/类型/构建/打包及 CI。独立代码审查后修复实质问题，提交并更新已有草稿 PR。

验证过程中只在独立测试目录启动本程序持有的进程，不部署公网服务，不修改已存在的网络和媒体组件。
