# Open Remote Player

[管理端用法](../../apps/mobile/README.md) · [实机验收](../../docs/streaming-acceptance.md#移动端高帧率)

这是独立安装的 Moonlight 衍生客户端。两份补丁分别以固定的上游源码为基线，只用于手机和平板。保留上游许可和归属。源码、第三方依赖及其对应源码的分发要求须在发布前单独核对。管理端的 Expo 导出和原生构建均不包含这个播放器。

## Android

在仓库根目录执行以下命令。准备上游 Gradle 所需的 JDK、Android SDK 37 和 NDK。仅构建 nonRoot。Windows 可用 gradlew.bat。

```sh
git clone https://github.com/moonlight-stream/moonlight-android.git local/player-android
git -C local/player-android checkout --detach ac389578b6f2bfca107f21e6756355f48f56d81b
git -C local/player-android submodule update --init --recursive
git -C local/player-android apply ../../engines/mobile/moonlight-android.patch
cd local/player-android
./gradlew :app:assembleNonRootDebug
```

包名为 `org.openremote.player`，与官方客户端分开。管理端通过显式 Intent 调用 ShortcutTrampoline。只沿本次应用启动 Intent 转发 OpenRemoteProfile，Game 在创建解码器、选择显示模式和构造 StreamConfiguration 前解析参数。帧率同时用于主机启动和串流配置，码率从 Mbps 转为 kbps。高帧率路径沿用上游显示模式选择及 Surface.setFrameRate。系统可能维持较低刷新率。

浮层展示请求、串流配置、活动编码、解码器输出尺寸、收帧、解码输出、MediaCodec 渲染回调和 Display 报告的刷新率。解码输出可能含对齐填充。渲染回调在 Android 6 以下不可用，系统也可能合并或延迟回调。播放器的配置不是主机实测输出。

`PlayerProfileTest.java` 检查两个合法档位、非法输入和实际 StreamConfiguration 构造。用 JDK 17 以上 javac 编译，类路径包含 nonRootDebug 的 javac classes 和 android.jar，再用 Android SDK 的 d8 转为 dex。在隔离模拟器内以测试 dex 和已安装的播放器 APK 为类路径、对应 ABI 的原生库为 java.library.path 运行 PlayerProfileTest。普通桌面 JVM 无法加载 Android JNI 库。

## iPhone 和 iPad

在 macOS 仓库根目录执行。使用可编译该上游版本的 Xcode，在真机上选择自己的开发团队和签名。

```sh
git clone https://github.com/moonlight-stream/moonlight-ios.git local/player-ios
git -C local/player-ios checkout --detach adb8372cd374f923b32e4070fb4476aedcc2618a
git -C local/player-ios submodule update --init --recursive
git -C local/player-ios apply ../../engines/mobile/moonlight-ios.patch
cd local/player-ios
python3 setup-deps.py
xcodebuild -project Moonlight.xcodeproj -scheme Moonlight -sdk iphonesimulator -destination 'generic/platform=iOS Simulator' PRODUCT_BUNDLE_IDENTIFIER=org.openremote.player CODE_SIGNING_ALLOWED=NO build
```

真机也须使用独立 Bundle ID。冷启动和前台回调都接受 `openremote-player://v1/2560x1440/144/60/auto` 这种格式。只允许管理端已有的分辨率、帧率、1–150 Mbps 整数码率和编码。其他应用也能发起 URL，因此必须在播放器确认。配置只保留至下次手选串流或退到后台，不写入原有偏好，不通过 URL 启动主机。

导入的帧率用于请求视频，CADisplayLink 按屏幕上限申请显示回调。浮层使用 VideoToolbox 成功输出的图像计算解码速度。解码失败时请求关键帧，恢复上游图层解码并将解码帧率标记为未知。iOS 17.4 起可根据 AVFoundation 总帧数减去丢帧数的差值估算渲染速率。没有可用计数时显示未知。显示回调节奏与屏幕最高刷新率分别展示，均不能证明物理扫描速率。
