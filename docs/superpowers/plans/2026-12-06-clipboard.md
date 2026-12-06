# 会话剪贴板 Implementation Plan

> **For agentic workers:** Use subagent-driven-development for service/controller tasks and verification-before-completion before committing.

**Goal:** 在现有已批准会话中提供手动双向剪贴板文本交换，并完成真实系统剪贴板验证。

**Architecture:** Fastify 提供有界短期内存消息，权限复用现有会话与设备令牌；Electron main 处理原生确认和系统剪贴板；renderer 只显示元数据。

**Tech Stack:** TypeScript、Fastify、Node 内置测试、Electron clipboard/dialog、React、Playwright Electron。

## 1. 服务（独立任务）

- [x] 在 `apps/server/test/clipboard.test.ts` 写真实接口失败测试，执行 `npx tsx --test apps/server/test/clipboard.test.ts`，确认 404/缺失能力导致失败。
- [x] 在 `apps/server/src/index.ts` 实现设计中的四个接口、有界内存、过期、角色和批准校验；生命周期结束清除正文，审计不写正文。
- [x] 重跑定点测试和全部服务测试，检查未授权、超限、过期、一次性取出与撤销；独立审阅。

## 2. 类型与控制器（类型由 root，控制器独立任务）

- [x] 修改 `packages/core/src/types.ts`，定义元数据、状态和三项白名单桌面接口。
- [x] 在 `apps/desktop/test/clipboard.test.ts` 先写 Controller 与真实服务双端测试并观察失败。
- [x] 修改 `apps/desktop/src/controller.ts`：刷新时轮询元数据；当前账户/设备选择正确令牌；提供发送、一次性取出、丢弃，正文不放入状态或持久化。
- [x] 定点测试通过后执行 `npm test`、`npm run typecheck`。

## 3. 主进程与界面（root）

- [x] 修改 `apps/desktop/src/main.ts` 和 `preload.ts`，仅在本机原生确认后读取/写入剪贴板；接收参数只有会话/消息 ID。
- [x] 修改 `apps/desktop/renderer/src/App.tsx` 及 `styles.css`，显示授权目标与待收元数据，支持发送、接收和丢弃。
- [x] 扩展 `scripts/smoke-desktop.ts`，先在旧逻辑复现缺失功能，再验证真实剪贴板和原生取消/确认；正文不在状态中，结束后条件恢复 Electron 可枚举/读取的原始剪贴板格式。
- [x] 独立复审发现弹窗会积压轮询并停滞心跳；两项回归先失败后修复，保留 IPC 串行与退出等待，在原生等待期间维持刷新。新区域文字对比度分别达到 5.05/5.28/4.85:1。
- [x] 执行 `npm run smoke:desktop`（11 项）、生产构建及安装包生成，读取实际结果。
- [x] 在本机复现 CI 空剪贴板 reader 的构造异常，加入回归并仅过滤零类型条目；保留读取失败中止和 `clear()` 空恢复，11 项烟测及类型检查再次通过。

## 4. 文档与交付

- [x] README、architecture、roadmap、validation 明确“手动文本交换”，保留自动同步、文件传输及真实异地验收未完成项。
- [x] 更新草稿 PR，提交开发分支，检查 [CI 至成功终态](https://github.com/Curry1112/open-remote/actions/runs/47666180152)；不部署公网服务、不改现有网络、不标记完整产品目标完成。
