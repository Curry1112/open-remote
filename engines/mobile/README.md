# Open Remote Player

[管理端用法](../../apps/mobile/README.md) · [实机验收](../../docs/streaming-acceptance.md#移动端高帧率)

Android 管理端通过本地 Expo 模块编译定版 Moonlight 源码和原生库，iOS 使用独立播放器。发布前核对 GPL 许可、上游归属、第三方依赖和对应源码。

## Android

在仓库根目录执行以下命令。准备上游 Gradle 所需的 JDK、Android SDK 37 和 NDK。仅构建 nonRoot。Windows 可用 gradlew.bat。

```sh
git clone https://github.com/moonlight-stream/moonlight-android.git local/player-android
git -C local/player-android checkout --detach ac389578b6f2bfca107f21e6756355f48f56d81b
git -C local/player-android submodule update --init --recursive
git -C local/player-android apply ../../engines/mobile/moonlight-android.patch
curl -fLsS -o local/player-deps.zip https://github.com/moonlight-stream/moonlight-mobile-deps/releases/download/v4/moonlight-android-deps.zip
echo '2452d0fdbd964dc13700583c7fca0252da77e5a835fd565701a6061b83579b4e  local/player-deps.zip' | sha256sum -c -
unzip -q local/player-deps.zip -d local/player-android/libs
```

以上命令使用 Bash，解压到新的空目录。已有相同版本及补丁的工作副本可通过环境变量 `OPEN_REMOTE_MOONLIGHT_ANDROID` 指定根目录。接着按[管理端构建说明](../../apps/mobile/README.md#独立构建)编译 `org.openremote.mobile`。Gradle 直接使用上游 Java、资源和 ndk-build 文件。只注册私有连接页、串流页和 USB 服务。原生入口使用会话绑定地址，不接受 URL 指定主机。控制服务仍要求 HTTPS，首次 Moonlight 发现与配对使用 HTTP。客户端凭据与主机证书按服务、账户和设备隔离在不参与备份的应用目录。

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
