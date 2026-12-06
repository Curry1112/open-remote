# Virtual Display Integration Implementation Plan

> **For agentic workers:** Use subagent-driven-development for bounded tasks and verification-before-completion before committing. Steps use checkbox syntax for tracking.

**Goal:** 保留 Moonlight 应用名称，复用已有列表呈现 Virtual Display，并准备真实双端恢复验收。

**Architecture:** 沿用 Controller 的 `string[]` 与现有 renderer 选择器，所有名称经已有配置验证后传给无 shell 子进程；只增加事实提示和验收文档。

**Tech Stack:** TypeScript、node:test、Electron、React、Playwright、既有管理服务。

---

## Task 1: 原名回归与修复

**Files:** `apps/desktop/test/controller.test.ts`、`apps/desktop/src/controller.ts`。

- [x] 先添加真实服务回归：受控 `execute` 返回 `Desktop\r\nVirtual Display\r\n 游戏, "测试" \r\n \r\n`；批准前 `listApps` 被拒绝，批准后返回 `['Desktop','Virtual Display',' 游戏, "测试" ']`。分别保存 `Virtual Display` 和带空格名称，启动/停止并断言 `args[2]` 与保存值一致，`args[0..1]` 为 `stream` 和登记地址；停止后重新申请/批准再启动第二个名称。
- [x] 运行 `npx tsx --test apps/desktop/test/controller.test.ts`，确认首尾空格断言先失败。
- [x] 将列表表达式改为 `output.split(/\r?\n/).filter(line=>line.trim().length>0)`，不改变 CLI 参数或 IPC。
- [x] 重跑上述测试通过，独立审阅测试和调用方。

## Task 2: 已有选择器提示

**Files:** `apps/desktop/renderer/src/App.tsx`、`scripts/smoke-desktop.ts`。

- [x] 在隔离烟测中登记一个真实服务内的远端设备，由当前账户申请、设备凭据批准；临时替换测试 Electron 的 `listApps` IPC 返回受控数组，不调用真实 Moonlight。覆盖精确名称存在、不含、空列表、读取失败；选择并保存带空格名称，验证真实配置持久化。因本机完整脚本的原生剪贴板偶发读空，使用仅省略该段的派生脚本确认新增提示断言先失败。
- [x] 将 `appLists` 值类型允许 `undefined`。读取前使用 `setAppLists(previous=>({...previous,[device.id]:undefined}))` 清除该设备旧结果。
- [x] 在现有选择器下增加提示，按 `apps.length===0`、`apps.includes('Virtual Display')`、其他非空结果显示不同文字；精确名称出现时说明选择/保存/开始及物理屏边界。复用现有小字样式，不新增控制按钮或组件。
- [x] 重跑 `npm run smoke:desktop` 并记录本机剪贴板失败；不含该段的 12 项定向检查通过，截图核对提示可读和布局，保留原有 smoke 清理流程。产品代码 `6f1bce5` 的独立 Windows CI 完整 15 项通过；本机偶发原因仍未查明。

## Task 3: 文档、审阅与交付

**Files:** `docs/streaming-acceptance.md`、`README.md`、`docs/modules.md`、`docs/roadmap.md`、`docs/validation.md`。

- [x] 记录固定版本源码、当前入口、显示恢复的现场步骤和待填的真实测量要求；不写入私人地址、账户、配对信息或假结果。README 与 roadmap 链接该清单，保留未验收状态。
- [x] 执行 `npm test`（87 项：86 通过、1 跳过）、`npm run typecheck`、`npm run build`、`npm run smoke:desktop`（本机剪贴板偶发失败，12 项定向检查通过）和 `git diff --check`；新改动出现才定向重跑相应检查。
- [x] 独立审阅名称、提示事实边界与烟测资源清理，未发现实质问题。
- [x] 更新验证记录并构建 NSIS，核对安装包指纹、7 组资源/许可、2 份运行时声明、3 份词表文本与 ASAR 的全部 7 个 dist 文件；提交推送既有分支，更新现有草稿 PR。产品代码 `6f1bce5` 的 [CI](https://github.com/Curry1112/open-remote/actions/runs/47676620839) 已全部完成并通过，包含 Linux 87/87、Windows 15 项 Electron/5 组文件烟测和安装包上传。真实双端/安装/部署仍未验收。
