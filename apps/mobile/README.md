# Open Remote Android / iOS

React Native / Expo 移动管理端，复用现有 Open Remote 管理服务。提供注册、登录、安全保存登录、设备列表、分享/认领、会话申请、批准/拒绝/结束，以及复制已批准会话绑定的地址。

这份应用不内嵌视频播放器或 VPN。手机串流需要另外安装 Moonlight，并事先建立能访问主机地址的 EasyTier、Tailscale 或其他网络路由。没有公网 IPv4/IPv6 不影响管理 API 的使用，但能否串流取决于手机与主机之间的实际网络。

## 运行源码

仓库根目录使用 Node.js 24.14.1 和 npm：

```sh
npm ci
npm run test:mobile
npm run typecheck:mobile
npm exec --workspace @open-remote/mobile -- expo install --check
npm run export:mobile
```

依赖固定为 Expo 58.1.5、expo-dev-client 58.0.23、React Native 0.88.2 和 React 19.3.0，原生依赖按 Expo 的兼容清单选择。使用 development build；Expo Go 不作为目标运行时。无需 EAS 账户或付费构建服务。

Android 开发需要 JDK 21、Android SDK、已连接设备或模拟器：

```sh
npm run run:mobile:android
```

iOS 开发需要 macOS、Xcode 和 CocoaPods：

```sh
npm run run:mobile:ios
```

这两个 `run` 命令会生成原生项目、编译并在设备/模拟器启动应用，开发运行需要 Metro。原生目录 `apps/mobile/android` 和 `apps/mobile/ios` 由 Expo 生成且不提交。再次启动开发服务器使用 `npm run mobile`。

## 独立构建

Android 在仓库根目录生成项目，然后使用 Gradle 编译内含 JS 的 APK：

```sh
npm exec --workspace @open-remote/mobile -- expo prebuild --platform android --no-install
cd apps/mobile/android
./gradlew :app:assembleRelease --no-daemon --max-workers 2 -PreactNativeArchitectures=arm64-v8a,x86_64
```

Windows 在最后一行使用 `gradlew.bat`。输出为 `apps/mobile/android/app/build/outputs/apk/release/app-release.apk`。Expo 默认 release 配置仍使用开发签名密钥，因此这是预览 APK；正式发布必须替换签名、管理密钥并验收更新兼容性。这份构建包含 arm64 真机和 x86_64 模拟器架构。

iOS 在 macOS 上生成并编译不需开发者签名的模拟器应用：

```sh
npm exec --workspace @open-remote/mobile -- expo prebuild --platform ios
cd apps/mobile
xcodebuild -workspace ios/OpenRemote.xcworkspace -scheme OpenRemote -configuration Release -sdk iphonesimulator -destination 'generic/platform=iOS Simulator' -derivedDataPath ios/build CODE_SIGNING_ALLOWED=NO
```

输出目录为 `ios/build/Build/Products/Release-iphonesimulator/OpenRemote.app`。模拟器 `.app` 无法安装到 iPhone；真机安装或 App Store 发布还需要自己的 Apple 签名、描述文件和相应验收。

[Mobile workflow](../../.github/workflows/mobile.yml) 在标准 GitHub 托管 Linux/macOS runner 完成检查和原生构建，通过后分别上传 `open-remote-android-preview` 与 `open-remote-ios-simulator`，保留 7 天。只有成功的原生构建才证明对应编译通过；`export:mobile` 仅证明两个平台的 JS 能打包。

## 连接管理服务

在登录页面填写已部署管理服务的 HTTPS origin，例如 `https://remote.example`。地址只接受 origin，不接受用户名、密码、路径、查询参数或片段。注册使用服务部署时的 `REGISTRATION_CODE`；账户密码另行设置。

仅在本机开发时，可在启动 Expo 前设置 `EXPO_PUBLIC_ALLOW_LOCAL_HTTP=1`。这只放行 `localhost`、`127.0.0.1`、`[::1]` 和 Android 模拟器的 `10.0.2.2`；真机不能通过它访问电脑的局域网 HTTP。此选项不会配置 Android 明文传输策略或 iOS ATS；若原生构建拒绝 HTTP，使用开发 HTTPS 服务。分发构建保持此变量未设置。

平台安全存储将服务 origin 与 token 存为一条记录，不保存密码。恢复登录时先请求 `/v1/me`。安全存储不可用或写入失败会阻止保存登录；无明文文件回退。退出或收到 401/403 会清除账户及列表，并删除安全存储。退出会尝试撤销服务 token；如果断网导致撤销失败，服务 token 的原有有效期仍适用。

## 从手机连接主机

1. 主机桌面端登记设备并保持真实心跳；移动端不会创建主机或伪造在线状态。
2. 设备所有者生成分享码，另一账户认领，或直接使用自己的设备。分享码切换标签后清除显示。
3. 请求方对在线设备申请会话，所有者在会话页批准。手机读取管理服务返回的会话状态和绑定地址。
4. 已批准会话可复制绑定地址；不能用设备列表后来变化的地址替换旧会话快照。
5. 在手机已有的 VPN 中确认该地址可达；手动打开独立 Moonlight，添加该主机并按它显示的 PIN 在 Apollo / Sunshine 完成配对，然后选择实际应用。
6. 在管理端结束会话，并在 Moonlight 中停止播放。移动管理端不能终止独立 Moonlight 的进程，也不会清除它保存的配对证书。彻底撤销仍须主机取消配对并限制网络 ACL。

应用回到前台或手动刷新时读取最新列表，网络失败时保留当前数据并显示重试提示。列表在线状态不证明手机能访问主机或证明串流延迟。不要将管理 API 或 UI 测试当成跨省串流验收。

## 测试边界

`test:mobile` 执行实际 React 组件处理函数和安全存储适配器测试，原生界面、剪贴板和安全存储使用测试边界。共享 API 另与真实 Fastify 测试服务核对权限及会话快照。原生构建、Android/iOS 真机安全存储、前后台切换和 Moonlight 串流需要各自记录验收结果，见[验证记录](../../docs/validation.md)。
