# 上游许可与来源说明

核查日期：2026-12-07。本仓库已有 TypeScript、Electron/React 桌面和 Node.js 管理服务；本机已生成开发用 Windows 安装包。以下按实际 npm 锁文件、打包边界和外部调用区分第三方组件，**不是完整的传递依赖清单、驱动审计或最终发行许可包**。

本项目自有代码采用根目录 [LICENSE](LICENSE) 的 GPL-3.0-only。依赖和独立上游保留各自许可证；本项目的许可声明不改变其版权、商标或附加组件条款。

Windows 桌面构建随包提供 Moonlight Qt v6.2.0 官方 x64 portable 客户端。`scripts/media-manifest.mjs` 锁定 portable 资产和官方 `MoonlightSrc-6.2.0.tar.gz` 的 URL、大小、SHA-256 及源码提交；构建校验 ZIP 清单，并将原始源码归档随包放在 `resources/engines/media/sources/MoonlightSrc-6.2.0.tar.gz`，没有将源码合并进 Electron。`scripts/media-source.mjs` 固定校验归档内七份许可的成员名、大小和摘要：根许可保留为 `LICENSE.moonlight.txt`，其余为 `licenses/LICENSE.moonlight-common-c.txt`、`licenses/LICENSE.h264bitstream.txt`、`licenses/LICENSE.qmdnsengine.txt`、`licenses/LICENSE.ENet.txt`、`licenses/LICENSE.nanors.txt` 和 `licenses/LICENSE.SDL_GameControllerDB.txt`，均位于同一媒体目录并与客户端、原始归档一起纳入同一 manifest 和构建内嵌摘要。

随包 `MEDIA_SOURCE.txt` 记录归档路径、七份许可的原始成员/输出映射，以及 Moonlight Qt、moonlight-common-c、qmdnsengine、SDL_GameControllerDB、ENet、nanors 六个固定 Git commit。提交来自已核查归档的 PAX 来源元数据，不证明 portable 实际链接了哪些外部依赖。该归档和许可不等于 Qt/FFmpeg/SDL/OpenSSL 等全部 Windows 库的对应源码、SDK、构建配置和专有运行时条款已交付或审计闭合；完整第三方声明、GPL/LGPL 对应源码与最终再分发条件仍需单独核查，见[源码交付设计](docs/superpowers/specs/2026-12-09-media-source-delivery-design.md)。

## 当前应用与构建依赖

下列版本来自 `package-lock.json`。桌面运行时已随开发安装包分发；管理服务依赖由服务环境安装。构建/测试工具不因列在本表就被视为安装包运行功能。

| 组件 | 锁定版本 | 主许可证 | 当前用途与来源 |
| --- | --- | --- | --- |
| Electron | 45.6.1 | MIT；Chromium、Node.js 及附带库另有声明 | 桌面运行时。[许可](https://github.com/electron/electron/blob/v45.6.1/LICENSE)；本机 `win-unpacked` 中存在 `LICENSE.electron.txt` 与 `LICENSES.chromium.html`，应随实际发行保留。 |
| React / React DOM | 19.3.1 | MIT | 界面代码会打入桌面资源。[React 许可](https://github.com/facebook/react/blob/v19.3.1/LICENSE)；实际版权与许可文本位于安装依赖的 `LICENSE` 文件。 |
| Scheduler | 0.28.0 | MIT | React DOM 的调度依赖，随界面进入桌面资源；保留其安装包内 `LICENSE`。 |
| Fastify | 5.12.8 | MIT | 管理 API。[来源](https://github.com/fastify/fastify/tree/v5.12.8)；精确安装与传递依赖见锁文件。 |
| `@fastify/rate-limit` | 11.3.0 | MIT | 认证、分享领取和会话申请限流。[来源](https://github.com/fastify/fastify-rate-limit/tree/v11.3.0)。 |
| Vite / esbuild | 8.4.1 / 0.28.2 | MIT | 界面和主进程构建。[Vite](https://github.com/vitejs/vite)、[esbuild](https://github.com/evanw/esbuild)。 |
| TypeScript | 7.0.2 | Apache-2.0 | 静态类型检查。[来源](https://github.com/microsoft/TypeScript)。 |
| electron-builder | 26.18.0 | MIT | Windows NSIS 打包工具及其辅助组件。[来源](https://github.com/electron-userland/electron-builder)。 |
| Playwright | 1.65.2 | Apache-2.0 | 开发测试工具。[来源](https://github.com/microsoft/playwright)。 |

上述 npm 直接依赖以外仍有传递依赖、平台二进制和打包辅助程序；不能将表中主许可证当成整个安装包的单一许可证。锁文件中的版本与 `node_modules` 内各包的完整版权、LICENSE/NOTICE 是补齐发行声明的依据。开发依赖也应按实际是否进入产物核查，不能仅看 `devDependency` 标签。

## 用户另行安装的媒体和网络组件

### 随包文件辅助程序

`open-remote-transfer` 由本仓库 `engines/transfer` 构建，使用 MIT 许可 [croc v11.6.9](https://github.com/schollz/croc/blob/923570223fa77a3780be354bba73c53c928d9347/LICENSE)。Go 模块及精确校验由该目录 `go.mod` / `go.sum` 固定；构建标签 `croc_no_tailcat` 禁用 Tailcat。构建脚本为实际编译的模块复制完整 LICENSE/NOTICE 及 Go 标准库许可到 `resources/engines/THIRD_PARTY_LICENSES.txt`，与辅助程序一起打包。自有辅助程序保持 GPL-3.0-only，上游和依赖保持原许可；对应源码及构建入口随此仓库提供。该材料仍不能代替完整安装包/驱动发行审计。

### 随包网络定位入口

桌面构建新增 `resources/engines/open-remote-network-helper.exe`，由本仓库 `engines/network/cmd/network-helper` compile-only 构建，用于定位受保护的机器级网络安装。该 Go 入口不内嵌 EasyTier 或 Wintun；自身保持 GPL-3.0-only，依赖仅为 Go 标准库及固定 `golang.org/x/sys v0.50.0`。`scripts/build-network-broker.mjs` 同时复制实际 Go LICENSE 和 x/sys LICENSE/PATENTS 到 `NETWORK_BROKER_LICENSES.txt`，随 resources 打包。提权运行使用独立 setup 的固定校验安装，不从用户级桌面目录启动核心。

### 独立网络 setup 验证

`engines/network` 的独立 setup 与桌面安装包分开，真实载荷构建和原生执行限一次性 hosted VM。新 artifact producer 仅在全部 core/payload/helper/setup 验收及清理成功后上传本轮 setup 和其公开源码、许可、补丁及 inventory 记录，不上传 loose core/helper/DLL、私有网络材料或原生原始日志；setup 内仍嵌入完整十二文件载荷。`NETWORK_ARTIFACT.json` 记录 checkout commit、workflow run/attempt 和逐文件大小/摘要，不能独自证明发布者身份，也不是完整对应源码包。实际新产物仍待 fresh hosted 运行。准确前置提交 `99ff0b3167965f89c6705309b3cef33e1af7f6ec` 的[网络 CI 47790494467](https://github.com/Curry1112/open-remote/actions/runs/47790494467)已实际通过十文件完整许可构建、29 个 setup 原生子例及清理，同提交[普通 CI 47790494236](https://github.com/Curry1112/open-remote/actions/runs/47790494236)的未签名桌面产物仍不含网络载荷。构建入口 `scripts/build-network-setup.ps1` 要求同轮实际 core/CLI 与固定来源摘要一致，并内嵌根 GPL、EasyTier 根 LGPL、Wintun SDK 许可、完整第三方材料、补丁及 `SOURCE.txt`；清单不从目标机器目录取得删除授权。它不代表最终发行物已获法律或签名审计。

自有 `network-helper.exe` 和 bootstrap 已在准确代码提交 `6ff18b21f643779fbcbbfe54ede2c806cce72723` 的[网络 CI 47868517056](https://github.com/Curry1112/open-remote/actions/runs/47868517056)通过原生验证，未进入桌面 resources。helper 由固定 Go 1.27.4 与既有 `golang.org/x/sys v0.50.0` 构建，不增加第三方依赖；自有代码继续采用根 GPL-3.0-only。setup 清单为十一文件，helper 为第四项、`build.json` 最后；`SOURCE.txt` 记录项目提交、helper 实际 SHA256、构建命令及 Go/x/sys 来源，复用完整 Go LICENSE 和 x/sys LICENSE/PATENTS。`build.json` 仍只描述原三份上游产物，不把自有 helper 当作 EasyTier 发行物。该轮十一文件完整材料构建、逐名 31 项 helper 与 31 项 setup 原生验证及清理均通过，0 FAIL/SKIP；此结果不代表真实 UAC、应用入网、签名或最终法律审计通过，详见[helper 规格](docs/superpowers/specs/2026-12-07-helper-bootstrap-design.md)及[验证记录 P17](docs/validation.md)。

本次 owned join 固定 rust-tun 源码提交 `12378839e7985283df0e4fb536b7137230356db5`，增加 Windows create-only 与实际 session adapter LUID 的窄补丁，保留原 WTFPL v2 全文与归属。受控构建仍以原锁文件为基础，仅将该依赖绑定到校验过的本地源码；`build.json` 同时记录两套来源和补丁 SHA256。独立 setup 因包含 `rust-tun-owned.patch` 变为十二文件，`build.json` 仍最后写入；此前十一文件安装不自动接管。新源码、notice 收集和原生检查必须以本次 head 的结果为准，不能沿用 P17 的产物摘要。

许可收集依据真实 Cargo `compiler-artifact` 及精确 metadata 包路径，保留实际模块完整 LICENSE/COPYING/NOTICE/COPYRIGHT 和嵌入代码的独立许可；固定 rust-tun 的完整 WTFPL v2 和原归属位于其 `src/lib.rs`，按精确包身份与摘要补收原始全文。另补固定 Rust 1.95.0 sysroot 声明、compiler-builtins/libm 完整许可、本 Go toolchain 与 x/sys 的 LICENSE/PATENTS。sysroot HTML 属保守来源报告，不能当作某个 PE 的精确链接闭包。预编译 Wintun 使用[官方 0.14.1 SDK ZIP](https://www.wintun.net/builds/wintun-0.14.1.zip)中匹配已固定 DLL 字节的原始 `LICENSE.txt`，不能以 Rust wrapper 许可或当前网站文本代替。99ff 十文件基线及 P17 包含 helper 的十一文件完整构建均已通过；固定来源与摘要见[安装规格](docs/superpowers/specs/2026-12-07-protected-network-setup-design.md)。

部分 registry 发布归档遗漏工作区根许可或只附指针、授权摘要。[固定补收表](engines/network/notice-supplements.json)按完整包身份绑定原始 manifest、VCS 信息及源码摘要，再收集固定提交的完整原文；仅两个 guarden 包的精确 `../LICENSE` 文件可由已固定的根许可替代，未知或变化的指针仍拒绝。CC0、MIT、Apache 和 MPL 的补充正文分别标明来源，保留原始归属与声明；OSI MIT 模板中的 YEAR/OWNER 不作为上游版权信息，模板不冒充该包原有 LICENSE。`SOURCE.txt` 记录补收表、来源文件和全文摘要。此构建材料检查不裁定声明之间的许可关系，也未核实 petgraph 图片等资源是否进入最终产物；不代表最终发行审计完成。

当前 Windows 安装包随包提供固定的 Apollo 0.4.6 安装器、源码归档和 GPLv3 许可文本。安装器不会在构建期间执行，仅在用户从组件诊断页明确点击安装后运行，并安装到当前用户的 Open Remote 数据目录。主机端安装、端口、驱动、编码器和卸载仍须在隔离 Windows 环境验收。EasyTier/Tailscale 核心和驱动仍由用户或受保护网络安装流程提供。固定版本不表示这些版本已完成本产品双端实测。

| 项目 | 记录版本与用途 | 主许可证 | 官方来源 |
| --- | --- | --- | --- |
| Apollo | 0.4.6；保留已有被控端 | GPLv3 | [固定源码](https://github.com/ClassicOldSong/Apollo/tree/v0.4.6)、[LICENSE](https://github.com/ClassicOldSong/Apollo/blob/v0.4.6/LICENSE) |
| Moonlight Qt | 6.2.0；随包控制端原生客户端 | GPLv3 | [固定源码](https://github.com/moonlight-stream/moonlight-qt/tree/v6.2.0)、[LICENSE](https://github.com/moonlight-stream/moonlight-qt/blob/v6.2.0/LICENSE)、[portable release](https://github.com/moonlight-stream/moonlight-qt/releases/tag/v6.2.0) |
| EasyTier | 2.6.4；复用已有网络，或显式选择私有中继 | LGPL-3.0 | [固定源码](https://github.com/EasyTier/EasyTier/tree/v2.6.4)、[LICENSE](https://github.com/EasyTier/EasyTier/blob/v2.6.4/LICENSE) |
| Tailscale 开源核心 | 1.106.4；可选 `tailscaled` / `tailscale` 适配 | BSD-3-Clause | [固定源码与 LICENSE](https://github.com/tailscale/tailscale/blob/v1.106.4/LICENSE)、[开源边界](https://tailscale.com/opensource/) |
| Sunshine | 可选 Apollo 替代主机；不自动替换现有版本 | GPLv3 | [源码与 LICENSE](https://github.com/SunshineStream/Sunshine) |

Apollo 的 SudoVDA、虚拟网卡、编解码库和其他驱动必须分别核对其实际发行许可证、签名与安装/卸载要求。某个上游主仓库的许可证不能覆盖其所有驱动与依赖。

## 部署配置引用的镜像

镜像由部署者另行拉取；它们不包含在 Windows 安装包中。基础发行版、插件与各镜像内传递依赖也保持其独立许可。

| 镜像/组件 | 角色 | 主许可证与官方来源 |
| --- | --- | --- |
| `node:24.14.1-bookworm-slim` | 管理服务构建与运行基础 | Node.js 本体 MIT，附带组件另见[完整 LICENSE](https://github.com/nodejs/node/blob/v24.14.1/LICENSE)。 |
| `caddy:2.11.9-alpine` | HTTPS 反向代理 | Apache-2.0；[LICENSE](https://github.com/caddyserver/caddy/blob/v2.11.9/LICENSE)。 |
| `easytier/easytier:v2.6.4` | 可选单租户私有中继 | LGPL-3.0；来源同上表 EasyTier。 |
| `headscale/headscale:0.29.8` | 可选 Tailscale 自托管控制面 | BSD-3-Clause；[固定源码与 LICENSE](https://github.com/juanfont/headscale/blob/v0.29.8/LICENSE)。 |

上游商标、名称和图标不因代码许可而自动获得品牌授权。本项目使用自己的名称与界面素材。

## 分发边界与待完成事项

分发 GPL/LGPL 组件或其修改版时，需按实际使用和分发方式履行相应源码、许可及其他适用义务。MIT、BSD、Apache 等组件的版权、许可、免责声明与适用 NOTICE 也需保留。独立进程调用、使用容器或未修改源码不等于自动免除分发义务。

Tailscale 官方 Windows/macOS/iOS GUI 包装层及官方托管控制面不属于其开源核心，本项目不将其作为自有开源代码打包。Headscale 是可选控制面，不表示本项目拥有 Tailscale 商标授权或所有网络都可直连。

当前打包配置包含根目录许可 `LICENSE.open-remote.txt`、本文件和 `licenses/` 下的 React、React DOM、Scheduler 许可；Electron/Chromium 的声明由运行时发行附带。公开发行前仍须核对最终产物实际保留这些材料，并检查完整版权、许可证/NOTICE、对应版本源码获取方式及构建所需材料，单独核查驱动和打包辅助程序。此处的版本表与已复制的许可文件不应被宣传为完整法律或发行合规审计。

## Android 内置播放器

Open Remote Android 包含 [Moonlight Android](https://github.com/moonlight-stream/moonlight-android/tree/ac389578b6f2bfca107f21e6756355f48f56d81b) 的 nonRoot 客户端及其原生依赖。上游保留原作者版权，见[上游 GPL v3 许可](https://github.com/moonlight-stream/moonlight-android/blob/ac389578b6f2bfca107f21e6756355f48f56d81b/LICENSE.txt)。修改包括应用内启动、授权检查、画质参数和统计。固定源码、补丁及 v4 依赖见[构建说明](engines/mobile/README.md)。公开分发前仍需核对并提供完整对应源码和依赖声明。
