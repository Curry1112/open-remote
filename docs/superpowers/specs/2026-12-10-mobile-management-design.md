# Android/iOS 移动管理端设计

日期：2026-12-10

状态：第一阶段设计，目标是为 Open Remote 增加 Android 和 iOS 管理端。移动端先复用现有管理服务，串流继续交给系统中的 Moonlight 客户端。

## 目标与边界

移动端提供登录、设备管理、分享/认领、连接申请、批准/拒绝、结束会话和地址展示。移动端不运行 Windows `Moonlight.exe`，不复用 Electron 主进程，不承担主机心跳，不启动或修改 Apollo、Sunshine、EasyTier、Tailscale，也不实现视频采集、编解码、音频或键鼠通道。

服务端只承载认证、设备和会话元数据。现有 `/v1/sessions/:id/decision` 只改变授权状态，没有远程启动 Moonlight 的接口；手机批准会话后只能读取该会话绑定的地址和网络类型，再复制地址或尝试打开系统 Moonlight。配对 PIN 仍由主机桌面端启动 Moonlight 时产生。

## 技术方案

新增 `apps/mobile`，采用 React Native 的 Expo development build。Expo Go 不作为目标运行时，因为后续打开外部 Moonlight、系统安全存储和 VPN/后台能力需要自定义原生模块。第一阶段只使用不需要 VPN 的 React Native/Expo 能力，保留后续接入原生模块的边界。

共享代码只包含纯 TypeScript 类型、DTO 和 HTTP API 客户端，放在 `packages/core` 的移动端可复用模块中。该模块不得导入 Electron、Node 文件系统、子进程、Windows API 或桌面 `Controller`。移动端 token 使用平台安全存储；若安全存储不可用，拒绝持久化 token，而不是写入明文文件。

## 功能流程

1. 用户输入服务地址、用户名和密码完成登录或注册；客户端只接受 HTTPS 远程服务，开发环境允许明确配置的本机地址。
2. 登录后读取 `/v1/devices` 和 `/v1/sessions`，显示设备名称、平台、在线状态、地址、网络类型和会话状态。
3. 设备所有者可生成短期分享码；被分享用户可认领设备。认领和分享结果仅显示服务端返回的数据。
4. 请求方对已授权设备调用 `POST /v1/sessions`，设备所有者或被控端在移动端调用 `POST /v1/sessions/:id/decision` 批准或拒绝。
5. 批准后显示服务端绑定的地址和 `external/easytier/tailscale/manual` 网络类型，允许复制地址；调用 `POST /v1/sessions/:id/end` 结束会话。
6. “打开 Moonlight”仅作为可选适配器。未验证 Android Intent 或 iOS URL Scheme 前，按钮只复制地址并显示手动配对步骤，不假定深链可用。

移动端不调用 `/v1/devices/:id/heartbeat`，不创建主机设备，也不伪造在线状态。主机设备的在线状态仍由桌面端 device token 和 heartbeat 维护。

## 网络与串流限制

会话地址是创建/批准时绑定的快照，移动端不得自行替换为旧地址或用户输入的地址。没有公网 IPv4/IPv6 时，手机必须已有可以访问该地址的 EasyTier、Tailscale 或其他 VPN 路由；管理端本身不提供穿透或中继。`owned` EasyTier 地址仍依赖 Windows 桌面端 network core 的真实 heartbeat，移动端首阶段不实现 Android `VpnService`、iOS `NetworkExtension` 或 TUN。

## 安全与错误处理

- API 客户端固定 `/v1` 前缀，禁止拼接任意 URL 路径；服务端地址通过 URL 解析和 HTTPS/本机开发规则校验。
- token 只放在 Authorization header，日志和 UI 不显示 token、密码或分享码以外的敏感材料。
- 401/403 清除本地 token 并回到登录页；409/410 显示会话已过期或地址已变化，要求重新申请；网络超时保留当前页面状态并提供重试。
- 设备/会话 DTO 以服务端返回为准，缺少地址或在线状态时显示未知，不生成假数据。
- 复制地址使用系统剪贴板；不会自动读取或上传剪贴板内容。

## 验收

共享 API 客户端测试覆盖：`/v1` 路径、Authorization header、HTTPS 校验、非 2xx 错误、登录、设备列表、分享/认领、会话申请/决定/结束和绑定地址读取。移动 UI 测试覆盖：登录、设备列表、分享/认领、请求/批准/结束、地址展示和复制。

第一阶段不宣称真实 Moonlight 串流、移动 VPN、后台常驻、App Store/Google Play 发布或跨省网络可达；这些作为后续独立设计和实机验收。

