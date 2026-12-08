# Windows Installer Acceptance Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 实际验证当次 NSIS 的按用户安装、打包态完整桌面流程、同版本重装、卸载和保留凭据的重装。

**Architecture:** 在一次性 Windows runner 执行真实安装器，复用现有 Electron 烟测，再用已安装 EXE 离线读取保留的加密状态。生产代码和网络配置不变。

**Tech Stack:** Node 24、TypeScript、Playwright Electron、Windows PowerShell 系统对象、现有 NSIS。

---

### Task 1: 安装态完整烟测与安装生命周期

**Files:**
- Modify: `scripts/smoke-desktop.ts`
- Create: `scripts/smoke-installer.ts`
- Modify: `package.json`
- Modify: `.github/workflows/ci.yml`

- [x] 扩展烟测 CLI：`--installed <绝对 EXE>`，两个 launch 共用选项；仅安装模式要求 GitHub 托管 Windows runner。生产入口不增加环境覆盖或 IPC。
- [x] 安装模式通过实际 Electron 查询 `app.isPackaged`、`process.execPath`、`app.getPath('userData')` 与 `process.resourcesPath`，使用安装 helper 执行已有文件检查，保留所有原有断言。
- [x] 新建真实生命周期自检：托管 runner 限制、干净基线、临时安装目录、静默安装退出码、资源逐字比较、快捷方式目标和精确当前用户注册项。
- [x] 使用 `/S /currentuser /D=<目录>`；复制卸载器到目录外后使用 `/S /currentuser _?=<目录>`，末项原样传递，等待实际退出。
- [x] 运行完整安装态烟测，关闭后打开安装 EXE 捕获测试身份和加密状态基准；同版本覆盖、卸载后保留、重装后可读均实际比较。服务器已停止时只宣称离线状态可读，不另起空服务。
- [x] 报告检查名称而不输出令牌或解密状态，使用受控进程退出和超时；不新增依赖、生产接口或递归删除。
- [x] 加入命令与 CI 打包后的步骤：

```json
"smoke:installer": "tsx scripts/smoke-installer.ts"
```

```yaml
- name: Install, reopen and uninstall the packaged app
  run: npm run smoke:installer
  timeout-minutes: 8
```

- [x] 本机运行安全前置检查，预期在启动安装器之前因非托管 runner 被拒绝：

```powershell
npx tsx scripts/smoke-installer.ts
```

- [x] 运行 `npm run typecheck`、`npm test` 和 `npm run build`；本机不安装产物。
- [x] 独立规格审查通过后再做质量审查，处理具体问题。
- [x] 提交并推送现有分支；检查当次 GitHub CI 的真实安装/卸载结果。`5ec88d2` 的[实际 CI](https://github.com/Curry1112/open-remote/actions/runs/47684784468)三个任务全部通过，安装态 16 项、生命周期 8 项均已核对实际日志。

### Task 2: 证据与交付边界

**Files:**
- Modify: `README.md`
- Modify: `docs/validation.md`
- Modify: `docs/deployment.md`
- Modify: `docs/roadmap.md`
- Modify: this plan

- [x] 根据实际 CI 结果记录打包态完整检查数、生命周期检查、提交和日志链接；保留真实媒体、跨版本升级、登录自启等未验收项。
- [x] 明确普通卸载保留数据、同版本重装的范围、测试命令只能在一次性托管 runner 执行。
- [ ] 提交文档后确认最终提交 CI；更新现有草稿 PR 的最终证据与安装包链接，不创建重复 PR、不发布、不合并。

最后一项的最终执行结果记录在 [PR #1](https://github.com/Curry1112/open-remote/pull/1)，避免为回写最终提交号循环生成文档提交。

完整软件目标保持 active。本轮仅验收实际覆盖的安装生命周期，不据此完成完整产品验收。
