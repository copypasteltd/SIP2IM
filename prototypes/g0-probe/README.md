# G0 设备探针（一次性原型）

在当前网关设备上以 shell 身份（`app_process`）运行的最小探针，用于确认 [21 号方案](../../docs/21-可实现性优先方案-20261130.md) 的 G0 前提。代码可直接丢弃，不属于正式 APK。

| 文件 | 作用 |
| --- | --- |
| [G0Probe.java](G0Probe.java) | 经 `IAudioService` 读取 `isPstnCallAudioInterceptable()` |
| [G0CallAudio.java](G0CallAudio.java) | 通话中以 `VOICE_DOWNLINK` 截取下行、以 `USAGE_CALL_ASSISTANT` 向上行写入 440 Hz 提示音；只打印每秒峰值／RMS，不保存音频（D08） |

## 结果（2026-11-30）

设备：小米 12X（2112123AC），Android 13（API 33），MIUI 14，中国电信 SIM，未 root。

| 检查 | 结果 |
| --- | --- |
| audio_policy 路由 | 存在 `Telephony Tx`（含 `incall_music_uplink` 混入）与 `Telephony Rx`（含 `uplink downlink input`） |
| shell 权限 | `CALL_AUDIO_INTERCEPTION`、`CAPTURE_AUDIO_OUTPUT`、`MODIFY_PHONE_STATE`、`MODIFY_AUDIO_ROUTING` 均已授予 |
| `isPstnCallAudioInterceptable()` | `true` |
| 通话中截取／注入（一次拨打 10000，约 25 秒，已挂断） | AudioRecord 与 AudioTrack 均初始化成功（state=1）；下行 12 秒内每秒 50 帧，峰值 7791–15644、RMS 1413–2661，与语音提示相符；上行每秒成功写入 50 帧 |

限制：上行注入只证明系统接受写入，**未证明对端听到**；未验证麦克风混入、本机静音与伴侣 `InCallService` 控制。按 D12，后续真实通话验证合并到最终体系性测试，执行前逐次申请批准。

## 运行方法

```sh
javac --release 11 -cp $ANDROID_HOME/platforms/android-34/android.jar -d out G0Probe.java G0CallAudio.java
d8 --min-api 33 --lib $ANDROID_HOME/platforms/android-34/android.jar --output out out/*.class
adb push out/classes.dex /data/local/tmp/g0probe.dex
adb shell CLASSPATH=/data/local/tmp/g0probe.dex app_process / G0Probe
# 仅在获得拨号批准、通话已接通时：
adb shell CLASSPATH=/data/local/tmp/g0probe.dex app_process / G0CallAudio 12
```
