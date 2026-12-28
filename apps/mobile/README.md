# Open Remote Android / iOS

React Native / Expo 移动管理端，复用现有 Open Remote 管理服务。提供注册、登录、安全保存登录、设备列表、分享/认领、会话申请、批准/拒绝/结束、连接设置，以及复制已批准会话绑定的地址并尝试打开 Moonlight。

管理端不内嵌视频播放器或 VPN。手机串流需要另外安装 [Open Remote Player](../../engines/mobile/README.md) 或官方 Moonlight，并事先建立能访问主机地址的 EasyTier、Tailscale 或其他网络路由。没有公网 IPv4/IPv6 不影响管理 API 的使用，但能否串流取决于手机与主机之间的实际网络。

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

## 手机和平板高帧率串流

| 连接设置里的预设 | 视频尺寸 | 请求帧率 | 初始码率 |
| --- | --- | --- | --- |
| 手机 · 1440p | 2560 × 1440 | 144 FPS | 60 Mbps |
| 平板 · 1080p | 1920 × 1080 | 144 FPS | 40 Mbps |

iPhone 和 iPad 根据系统设备类型推荐。Android 按整屏短边至少 600 dp 推荐平板档，折叠屏和特殊密度设备可手选。当前窗口宽度只影响布局。预设修改草稿的分辨率、帧率和码率，保留应用和编码偏好。两档均可在任一设备选择，可继续改为 4K 或其他组合。点「保存串流设置」后才用于下次启动。默认仍为 1080p60，不在已有连接中热切换。

要由手机应用画质，安装独立的 Open Remote Player 后，从自己的已批准会话启动。两种播放器的配对彼此独立。

- Android 首次留空主机名，点「打开配套播放器配对」，手动添加已复制的地址并完成 PIN 配对。等应用列表出现，返回管理端，在主机名栏填写该播放器内的唯一主机名，核对地址和精确应用名，点「按保存画质启动播放器」。留空只打开主机列表。重名或无法核对时请手选主机，手选路径需在播放器中自行设置画质。
- iPhone 和 iPad 点「按保存画质启动播放器」，确认「应用一次」，手动选择对应主机及应用。离开播放器进入后台会清除未使用的画质。独立 URL 只携带画质，主机地址与应用名不随 URL 发送。
- 播放时看统计浮层。144 FPS 是视频目标，显示 144 Hz 取决于设备、系统和当前显示模式。屏幕上限低于目标时只能按可用刷新率显示。收帧不足先检查主机输出和网络，再降低码率或帧率。解码不足可改用硬件支持的编码或降低分辨率。设备不提供的统计记为未知。全屏开关仅影响 Windows。
- 断开后先停止独立播放器。重新启动须重新核验批准，会话结束后须重新申请。管理端不能停止独立播放器或撤销其配对。详见[实机验收](../../docs/streaming-acceptance.md#移动端高帧率)。

## 从手机连接主机

1. 主机桌面端登记设备并保持真实心跳；移动端不会创建主机或伪造在线状态。
2. 设备所有者生成分享码，另一账户认领，或直接使用自己的设备。分享码切换标签后清除显示。
3. 请求方对在线设备申请会话，所有者在会话页批准。手机读取管理服务返回的会话状态和绑定地址。
4. 在「连接设置」保存应用名称、分辨率、帧率、码率、编码和全屏偏好。设置保留在本机的系统安全存储。仅申请人能操作自己已批准、在线且地址和网络相符的会话。改址或切换网络需重新申请，改名保留授权。
5. 选择「打开 Moonlight」会核对会话并复制地址。启动前会再查一次原会话，若复制期间授权失效或无法确认，应用会停止跳转，已复制的地址仍在剪贴板中。Android 首次连接请留空主机名，打开主机列表后手动添加地址并配对。以后可填写 Moonlight 内已配对的唯一主机名，应用会向官方 Android 客户端的 [ShortcutTrampoline](https://github.com/moonlight-stream/moonlight-android/blob/master/app/src/main/java/com/limelight/ShortcutTrampoline.java) 传入 Name 和 AppName。请核对页面显示的名称、地址和应用，重名或版本不兼容时留空并手选。iOS 和 iPadOS 尝试打开 moonlight://，未注册时手动打开。官方 Moonlight 须在播放器内另行调整画质。
6. 若使用另一台 Windows 电脑作为控制端，在移动端选择「发送设置到 Windows 控制端」。同一申请账号在 Windows 刷新、核对应用与参数，点击「按移动端设置串流」。这个操作只影响这次启动，常规「开始串流」保留桌面默认值。运行中不热切换。服务端仅在内存中保留每个批准会话的最新设置，仅申请人可见，结束会话或服务重启后清除。需要新版控制服务与桌面客户端。
7. 在手机已有的 VPN 中确认地址可达，按 Moonlight 提示在 Apollo / Sunshine 完成 PIN 配对。管理端结束会话后，仍需在 Moonlight 中停止播放。移动管理端不能终止独立 Moonlight 进程，也不会清除它保存的配对证书。

应用回到前台或手动刷新时读取最新列表，网络失败时保留当前数据并显示重试提示。列表在线状态不证明手机能访问主机或证明串流延迟。不要将管理 API 或 UI 测试当成跨省串流验收。

## 测试边界

`test:mobile` 执行实际 React 组件处理函数和安全存储适配器测试，原生界面、剪贴板和安全存储使用测试边界。共享 API 另与真实 Fastify 测试服务核对权限及会话快照。原生构建、Android/iOS 真机安全存储、前后台切换和 Moonlight 串流需要各自记录验收结果，见[验证记录](../../docs/validation.md)。
