# Open Remote

基于成熟开源组件的远程控制与桌面串流整合项目。目标是提供统一的设备管理、授权配对和连接入口，优先支持 Windows 与异地网络。

**当前状态：仓库初始化。尚无可运行客户端、安装包或已部署的控制服务器；跨省连接和串流性能尚未实测。仓库暂为私有。**

## 技术路线

| 组件 | 用途 | 上游 |
| --- | --- | --- |
| Sunshine | 被控端桌面采集、硬件编码、音频和输入处理 | [SunshineStream/Sunshine](https://github.com/SunshineStream/Sunshine) |
| Moonlight PC | 控制端画面、音频和输入 | [moonlight-stream/moonlight-qt](https://github.com/moonlight-stream/moonlight-qt) |
| Tailscale 开源核心 | 使用 `tailscaled` 和 `tailscale` CLI 建立加密网络、读取连接状态 | [tailscale/tailscale](https://github.com/tailscale/tailscale) |
| Headscale | 自托管的设备注册、密钥协调和网络策略 | [juanfont/headscale](https://github.com/juanfont/headscale) |

首版采用统一启动器管理独立组件，串流由 Moonlight 原生窗口显示。根据验证结果，再决定是否修改 Moonlight 客户端以统一串流界面。

## 异地网络

两端没有独立公网 IPv4 或 IPv6，仍可能通过 UDP 打洞建立直连；是否成功需要在实际网络上测试。

- 直连成功：串流数据在两端之间传输。
- 直连失败：需要性能足够的中继；Headscale 本身不提供高带宽串流保障。
- 自托管控制面及中继需要可被两端访问的服务器，通常使用有公网 IPv4 的云服务器。

不承诺固定延迟或所有 NAT 环境都能直连。首先验证 1080p60 的硬件编解码、连接稳定性和交互体验。

## 文档

- [架构与整合边界](docs/architecture.md)
- [开发阶段与验收清单](docs/roadmap.md)
- [上游许可与来源说明](THIRD_PARTY_NOTICES.md)

## 许可

Copyright (C) 2026 Curry1112。本项目自有内容采用 [GNU GPLv3](LICENSE)（SPDX：`GPL-3.0-only`）。上游组件保持各自许可；本仓库目前未复制或打包上游源码、二进制或驱动。

Tailscale 官方 Windows/macOS/iOS 界面包装层及官方托管控制面不属于其开源核心。计划使用自有界面、开源 CLI/daemon 和 Headscale；实际发行前仍需核对依赖、驱动及分发义务。
