# 上游许可与来源说明

核查日期：2026-12-06。本仓库目前只包含项目文档与许可文件，未包含第三方源码、二进制或驱动。此文件用于记录计划采用的上游，不代表已完成发行依赖审计。

| 项目 | 计划用途 | 主许可证 | 官方来源 |
| --- | --- | --- | --- |
| Sunshine | 被控端串流主机 | GPLv3 | [源码与 LICENSE](https://github.com/SunshineStream/Sunshine) |
| Moonlight PC | 控制端串流客户端 | GPLv3 | [源码与 LICENSE](https://github.com/moonlight-stream/moonlight-qt) |
| Tailscale 开源核心 | `tailscaled` / `tailscale` CLI | BSD-3-Clause | [源码](https://github.com/tailscale/tailscale)、[开源边界](https://tailscale.com/opensource/) |
| Headscale | 自托管控制面 | BSD-3-Clause | [源码与 LICENSE](https://github.com/juanfont/headscale) |

上游商标、名称和图标不因代码许可而自动获得品牌授权。本项目使用自己的名称与界面素材。

分发 GPL 组件或其修改版时，应按实际使用方式履行相应源码与许可义务。BSD 组件需要保留其版权声明、许可条件和免责声明。独立进程调用不应被解释为自动免除分发义务。

Tailscale 官方 Windows/macOS/iOS GUI 包装层及官方托管控制面不是本项目计划复用的开源组件。采用自有界面和 Headscale 不代表所有网络均可直连。

开始实现与打包时，需要记录实际使用版本、修改情况、完整依赖及驱动许可，并补充对应声明和源码获取方式。
