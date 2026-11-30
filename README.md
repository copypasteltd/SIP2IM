# VOIP Gateway / 安卓短信与电话网关

[简体中文](#简体中文) · [English](#english)

## 简体中文

> 最新项目决议见 [20261130 冲突解决文档](docs/20261130冲突解决文档.md)；它记录目标与用户决定，不代表功能已实现或已验收。

把 Android 设备接到一个由自己管理的后台，用于查看设备与 SIM 状态、收发短信及管理操作记录。仓库还包含电话控制、媒体和 QQ / Telegram 接入的基础代码；**目前不是可用的蜂窝语音桥，也不是通用平台消息网关**。项目不使用 SIP。

[当前能力](#当前能力) · [快速演示](#快速演示) · [架构与目录](#架构与目录) · [准备与启动](#准备与启动) · [确认与恢复](#确认与恢复) · [开发与发布](#开发与发布) · [文档导航](#文档导航)

### 当前能力

| 模块 | 源码已接通 | 当前边界 |
| --- | --- | --- |
| Android 与设备管理 | v2 手动绑定、扫码仅预填、原尝试恢复和显式本机退役；前台连接、[开机启动读回](docs/USAGE.md#android-boot-start-readback)、重连、当前绑定的页面语言、类型化命令与持久队列、按需权限、SIM 状态与订阅变化、可选号码权限、Shizuku 本机授权、网络／电量／后台限制／[退出记录](docs/USAGE.md#android-exit-history)及短信／通话前提的只读诊断。后台可签发、查看和取消绑定码以及撤销设备。 | 无证据的字段保留未知；扫码需确认，仅可退役符合条件的旧记录，不替代服务器撤销，不迁移旧队列。 |
| 短信 | 管理后台收发、按原会话直达及历史；Core 按设备限量、同 SIM 保序和限速；Android 按原任务保存分段发送结果，可为之后的任务单独启用运营商投递报告；入站落盘后可选[受限启动](docs/USAGE.md#android-inbound-sms-wake)，默认关闭。 | 没有同事件卡身份证据时入站 SIM 保持未知；无合格独立投递证据不标「已送达」。超时或不明结果不重发。 |
| Web / Core | 设备、短信、通话摘要和分腿事件、渠道能力读回、告警（含开放数量徽标）、设置和审计页；单库单 Core、窄屏折叠导航；设备状态与设置读回、条件设置保存反馈、设置、设备改名与撤销、SIM 管理的事务审计；提交后刷新提示、只读审计筛选与配对历史分页。 | 实时事件提示重新查询，不是持久结果，重连不会重放写入；不是多副本架构。 |
| 通话与媒体 | 浏览器会话与授权、信令与记录、PCM 传输、抖动缓冲及重采样基础。 | Android 蜂窝电话执行及系统音频链路尚未接通；不提供完整浏览器电话桥接、平台转接或回拨。 |
| QQ / Telegram | 本地 IPC、账号恢复、Telegram Linux 持久会话；私聊配对、单条短信指令、入站短信转发及告警通知均可分别启用。 | 各项默认关闭。无 QQ 正式后端、通用平台收发、电话或媒体。 |
| 演示 | 使用同一个 Web 前端、合成 API 和进程内数据。 | 不连接 Android、PostgreSQL、运营商或平台账号；截图与录像只覆盖演示行为。 |

> 本开发阶段先修改源码与说明，不执行测试、构建或后续验证。已有[验证记录](docs/VERIFICATION.md)仅覆盖相应历史源码，不代表当前在改的部分。

### 快速演示

准备好本地 Web 依赖，从仓库根目录构建并启动。演示使用同源 API，构建环境和 Web 本地配置中的 `VITE_API_BASE` 应留空。

```sh
npm --prefix web run build --workspaces=false
node tools/demo/server.mjs
```

访问 [127.0.0.1:41730](http://127.0.0.1:41730/)，使用公开演示凭据 `demo / demo`。在仪表盘查看合成设备状态，在告警页浏览历史，再返回最新页，查看设备离线记录并确认一条合成渠道告警，在设备页查看绑定记录并取消一条未使用的演示绑定码，在短信页查阅历史或向虚构号码 `+1 202 555 0111` 提交模拟短信。记录保存在内存中，重启恢复初始数据。Ctrl+C 停止。需要更换回环端口时添加 `--port 41731`。界面上的演示标识对应模拟结果。[演示入口](tools/demo/server.mjs) · [演示操作说明](tools/demo/README.md)

**演示录屏** · 使用本机 Chrome 捕获仪表盘、告警翻页、渠道告警确认与审计核对、设备离线告警、取消未使用的绑定码和发送模拟短信的过程。画面中的设备、号码和状态均为合成数据。

[仪表盘截图](docs/media/dashboard.png) · [告警历史截图](docs/media/alerts-history.png) · [告警确认截图](docs/media/alerts.png) · [绑定取消截图](docs/media/bindings.png) · [模拟短信截图](docs/media/sms.png) · [MP4 视频](docs/media/walkthrough.mp4) · [GIF 动图](docs/media/walkthrough.gif)

![合成演示动图，依次展示仪表盘、告警翻页与确认、绑定码取消和发送模拟短信](docs/media/walkthrough.gif)

### 架构与目录

Android 通过 `/api/device/bind-v2` 申请设备身份，随后使用 `/ws/device` 上报状态、短信和事件。管理 Web 经 `/api` 读取及写入，经 `/ws/admin` 接收刷新提示。Core 用 PostgreSQL 保存身份、任务、事件与审计；`/ws/media` 与平台本地 IPC 是单独的边界，不会因为管理接口可用而自动具备通话能力。

| 目录 | 用途 |
| --- | --- |
| [Android 应用](android/) | Kotlin 前台服务、绑定、SIM/SMS 观察和本地 SQLite 队列。 |
| [Core](core/) · [数据库迁移](core/migrations/) | Fastify 管理 API、设备会话、任务调度、媒体与数据库；启动前迁移与对账。 |
| [Web](web/) | React 管理后台。静态入口单独提供，在同源下将 `/api` 与 `/ws` 转发给 Core。 |
| [共享协议](packages/protocol/) | TypeScript 信封、管理 DTO、IPC 和媒体格式；Android 有对应 Kotlin 模块。 |
| [QQ](adapters/qq/) · [Telegram](adapters/telegram/) | 独立适配器进程，使用本地 IPC；默认不启动平台能力。 |
| [工具](tools/) | 合成演示、纯软件协议模拟器、音频诊断基础、Shizuku 自启和隔离打包入口。 |

### 准备与启动

使用原生工具。推荐 Node.js 22（服务端声明范围为 20.19 到 22）、Python 3.10+（适配器与工具）、JDK 17 / Android SDK Platform 35 / 兼容 AGP 的 Gradle 8.x（Android）。Core 使用直连的专用 PostgreSQL；一个数据库只运行一个 Core，不使用事务池代理。离线安装需要预置的锁定依赖，不安装模拟器或虚拟化环境。

1. 只想了解界面时走[快速演示](#快速演示)，不必配置数据库或设备。
2. 需要隔离服务时，按[构建命令](docs/USAGE.md#native-builds-and-checks)用各包的锁文件准备依赖，先构建共享协议，再构建 Core 和 Web。
3. 用[配置结构](docs/USAGE.md#shared-configuration-example)创建不入库的私有 TOML。保留回环监听和默认关闭的适配器、探测、异常短信托管；用独立数据库和专用角色。
4. 按 [CLI 与启动顺序](docs/USAGE.md#shared-cli-commands)设置配置与迁移路径，在隔离库使用 `migrate` 和交互式 `admin:create`，再启动单个 Core。退出后确认原进程与锁已释放才替换。
5. 让外置静态入口提供 Web 文件和 SPA 回退，将 `/api` 与 `/ws` 转给同一 Core，并保留 WebSocket 升级。当前 Android 绑定走明文 HTTP，仅用于受控、隔离范围；不要将其暴露在不可信网络。

### 确认与恢复

Android 本机退役与 Core 撤销是两件事。确认退役后，旧队列保留、不迁移；仍须用新码明确确认绑定。见[退役与换绑](docs/USAGE.md#android-local-retirement)。

Telegram 文本配对默认关闭。只有私有配置明确启用适配器和 `text_enabled`、Linux 私有同用户 IPC、已保存的持久会话与当前配置的账号一致、且适配器报告 `scopedText: 1` 时，后台才允许签发。单纯连上 IPC 或显示「已登录」不授予文本能力。只接纳账号本人收到的非转发私聊配对命令；配对本身不开放通用消息、短信转发、告警或语音。 详见[隔离配置与操作说明](docs/USAGE.md#telegram-text-pairing--telegram-文本配对)。

**Telegram 私聊发短信**另有 `sms_commands_enabled` 开关，默认关闭。仅当前已配对用户能用 `短信 目标号码 内容` 或 `短信 发卡号码/目标号码 内容` 创建一条任务，目标限受支持的中国大陆／香港完整号码。后台可按请求编号查看原任务；三语答复区分排队、发送、运营商投递和未知。此功能不转发手机收到的短信。详见[配置与使用](docs/USAGE.md#telegram-private-sms-commands)。

**Telegram 通知**另有两个默认关闭的开关：`sms_forward_enabled` 转发合格新短信全文，`alert_push_enabled` 推送选定告警及后续提醒。短信还需管理端重新授权；旧短信和异常托管短信不转发。通知只发往原配对，结果未知不重发。详见[配置与状态说明](docs/USAGE.md#telegram-notifications)。

| 状态 | 含义与处理 |
| --- | --- |
| 绑定待确认 | 恢复原尝试和原记录 ID。HTTP 超时、空列表或过期码不证明原写入未发生。 |
| 设备已连接 / 命令 ACK | 打开套接字不等于完成握手。只有当前连接、原命令和本地截止均匹配的 ACK 才有效；接纳请求不等于完成业务。 |
| 短信结果未知 | 保留原任务和尝试，查其持久记录；不补发。接收事件的持久 ACK 和后续后台通知是两件事。 |
| 平台账号操作超时 | 同连接匹配的迟到正 ACK 只为原操作存证。需要读回终态后显式释放，不能靠重连、换号或重复提交解锁。 |
| 告警已确认 | 表示管理员已确认，不表示故障已恢复或 QQ / Telegram 已收到通知。 |

详细恢复步骤见[使用与运维手册](docs/USAGE.md)和[平台登录恢复](docs/platform-login-recovery.md)。不要把真实凭据、会话文件、短信正文、绑定码、二维码、号码或业务记录放进日志、演示或仓库。

### 开发与发布

[离线 WAV 对比](tools/audio-probe/README.md)分析两份已有文件的电平和相对偏移，不连接网关或设备，不能替代语音验收。

`npm run check:offline` 只打印检查计划；执行单个组件需显式选择。`npm run license:check` 只汇总直接 npm 声明，不替代发布许可核验。见[离线工具说明](tools/README-offline-checks.md)。

在仓库根目录使用项目固定版本和包锁文件。以下是入口示例，不是本阶段已运行的命令：

```sh
npm --prefix packages/protocol run build --workspaces=false
npm --prefix core run build --workspaces=false
npm --prefix web run build --workspaces=false
gradle --offline -p android :app:assembleDebug
```

新[原生发布入口](deploy/README.md)为 `npm run release:pack -- --version 0.1.0`，从已建好的 Core／Web／协议产物和白名单源码生成归档及 SHA-256；不执行构建或安装。回环配置及 Core/TG 服务模板只用于隔离场景。旧[隔离打包](docs/partial-core-web-deployment.md)仍可单独使用。Android 需原生 SDK 与 Gradle 缓存，另有[可选本机签名](docs/USAGE.md#android-release-signing)，归档不含签名 APK。实际检查命令见[共用命令](docs/USAGE.md#native-builds-and-checks)和[发布检查清单](docs/RELEASE-CHECKLIST.md)。涉及真实对象、目标部署或推送须另行授权。

### 文档导航

| 目标 | 入口 |
| --- | --- |
| 使用、配置与恢复 | [使用与运维手册](docs/USAGE.md) · [平台登录恢复](docs/platform-login-recovery.md) |
| 开发约束、入口与状态 | [仓库接入](AGENTS.md) · [贡献指南](CONTRIBUTING.md) · [实现说明](docs/IMPLEMENTATION.md) · [推进看板](docs/开发约束文档/15-推进看板.md) |
| 历史需求与代码缺项 | [开发缺项台账](docs/DEVELOPMENT-STATUS.md) · [原需求规格](docs/01-需求规格说明.md) · [原任务目录](docs/开发约束文档/14-TODO总表.md)；历史 TODO 标签不是当前功能状态。 |
| 变更、历史证据与交付 | [双语变更记录](CHANGELOG.md) · [历史验证记录](docs/VERIFICATION.md) · [发布检查清单](docs/RELEASE-CHECKLIST.md) |

## English

> The latest project decisions are recorded in [the 20261130 resolution charter](docs/20261130冲突解决文档.md). Decisions describe goals, not implemented or verified capabilities.

Connect Android devices to a self-managed console for device and SIM status, SMS, and operation records. The repository also has foundations for call control, media, and QQ / Telegram integration. **It is not yet a working cellular voice bridge or general-purpose platform messaging gateway.** The project does not use SIP.

[Capability matrix](#capability-matrix) · [Quick demo](#quick-demo) · [Architecture and layout](#architecture-and-layout) · [Setup and startup](#setup-and-startup) · [Acknowledgement and recovery](#acknowledgement-and-recovery) · [Development and release](#development-and-release) · [Documentation map](#documentation-map)

### Capability matrix

| Module | Connected in source | Current boundary |
| --- | --- | --- |
| Android and devices | Manual v2 binding, QR-link prefill, recovery of the same attempt and explicit local retirement; foreground connection, [boot-start readback](docs/USAGE.md#android-boot-start-readback), reconnect, binding-scoped screen locale, typed commands, durable queues, user-requested permissions, SIM observations and change hints, optional number access, local Shizuku permission status, read-only power-policy and [exit-history](docs/USAGE.md#android-exit-history) diagnostics, and read-only SMS and call prerequisite probes. The console manages binding codes and revocation. | Unobservable fields remain unknown. Prefill requires confirmation; only eligible old records may be retired, without server revocation or queue migration. |
| SMS | Admin send/receive, direct conversation lookup and history; bounded per-device and ordered, rate-limited per-SIM dispatch; durable per-part sending evidence and opt-in carrier reports for future submissions; [restricted start after durable inbound intake](docs/USAGE.md#android-inbound-sms-wake) is opt-in. | Inbound SIM stays unknown without event-bound card identity. Send acceptance is not carrier delivery. Uncertain attempts are not replayed. |
| Web and Core | Device, SMS, call summaries and leg-linked events, channel feature readback, alerts with a bounded open-count badge, settings and audit pages; one Core per database and collapsible navigation on compact screens; authoritative readback, conditional settings with commit readback, transaction-bound settings, device rename and revocation, and SIM management audits, post-commit refresh hints and read-only audit filters and pairing history. | Push messages are hints, not durable outcomes. Reconnect refreshes reads without replaying writes. This is not a multi-replica topology. |
| Calls and media | Browser session reservation and authorization, signaling and records, PCM transport, jitter buffering and resampling foundations. | Android cellular execution and system audio are not connected. There is no complete browser call bridge, platform forwarding or callback. |
| QQ and Telegram | Local IPC and account recovery; Linux Telegram persistence, optional private pairing, SMS commands, incoming SMS forwarding and alert notifications. | Each feature is off by default. No live QQ backend, general messaging or voice/media. |
| Demo | The same Web UI using synthetic API data held in process memory. | No handset, PostgreSQL, carrier or platform account. The images and recordings show demo behavior only. |

> This development pass changes source and documentation without running tests, builds or subsequent validation. The [verification record](docs/VERIFICATION.md) describes its historical source, not the changes currently being authored.

### Quick demo

Build and start from the repository root with local Web dependencies ready. The demo uses the same-origin API. Leave `VITE_API_BASE` unset in the build environment and local Web configuration.

```sh
npm --prefix web run build --workspaces=false
node tools/demo/server.mjs
```

Open [127.0.0.1:41730](http://127.0.0.1:41730/) and sign in with the public demo credentials `demo / demo`. Check the synthetic device status on Dashboard, browse alert history, then return to Latest and acknowledge a synthetic channel warning in Alerts, review and cancel an unused code under Devices → Binding records, and review history or submit a simulated message to fictional number `+1 202 555 0111` on Messages. Records live in memory and reset on restart. Stop with Ctrl+C. Use `--port 41731` to select a different loopback port. The banner identifies simulated results. [Demo entry point](tools/demo/server.mjs) · [Demo walkthrough](tools/demo/README.md)

**Recorded walkthrough.** Native Chrome captured the dashboard, alert history paging, acknowledgement of a channel warning alongside an open device warning, audit readback, cancellation of an unused binding code and a simulated SMS send. All displayed devices, numbers and states are synthetic.

[Dashboard screenshot](docs/media/dashboard.png) · [Alert history screenshot](docs/media/alerts-history.png) · [Alert acknowledgement screenshot](docs/media/alerts.png) · [Binding cancellation screenshot](docs/media/bindings.png) · [Simulated SMS screenshot](docs/media/sms.png) · [MP4 video](docs/media/walkthrough.mp4) · [Animated GIF](docs/media/walkthrough.gif)

![Synthetic walkthrough showing the dashboard, alert history paging and acknowledgement, binding-code cancellation and a simulated SMS send](docs/media/walkthrough.gif)

### Architecture and layout

Android requests a device identity via `/api/device/bind-v2` and reports state, SMS and events over `/ws/device`. Web reads and writes `/api` and receives refresh hints over `/ws/admin`. Core maintains identity, tasks, events and audits in PostgreSQL. `/ws/media` and local platform IPC are separate boundaries: a working admin API does not enable voice.

| Directory | Purpose |
| --- | --- |
| [Android app](android/) | Kotlin foreground service, binding, SIM/SMS observation and local SQLite queue. |
| [Core](core/) · [Migrations](core/migrations/) | Fastify admin API, device sessions, dispatch, media and persistence; migration and reconciliation before listening. |
| [Web](web/) | React admin console, served by a separate static entry with same-origin forwarding of `/api` and `/ws`. |
| [Protocol](packages/protocol/) | TypeScript envelopes, admin DTOs, local IPC and media formats; Android has corresponding Kotlin code. |
| [QQ](adapters/qq/) · [Telegram](adapters/telegram/) | Separate adapter processes using local IPC. Platform features are not started by default. |
| [Tools](tools/) | Synthetic demo, software protocol simulator, audio probe primitives, Shizuku autostart and isolated packaging. |

### Setup and startup

Use native tooling. Node.js 22 is recommended (server range: 20.19 through 22), Python 3.10+ for adapters and tools, and JDK 17 / Android SDK Platform 35 / compatible Gradle 8.x for Android. Core uses a dedicated direct PostgreSQL connection: one Core per database and no transaction-pooling proxy. Offline installs require pre-provisioned locked dependencies; no emulator or virtualized environment is needed.

1. To view the console, use the [quick demo](#quick-demo) without any database or device configuration.
2. For an isolated service, use the individual package lockfiles and follow [native build commands](docs/USAGE.md#native-builds-and-checks). Build protocol before Core and Web.
3. Create a private TOML from the [configuration schema](docs/USAGE.md#shared-configuration-example). Start with loopback binding, disabled adapters, probes and SMS custody, and a dedicated database and role.
4. Set the config and migration paths from the [CLI startup steps](docs/USAGE.md#shared-cli-commands), use `migrate` and interactive `admin:create` on the isolated database, and start a single Core. Confirm the original process and lock have stopped before replacing it.
5. Serve Web assets and SPA fallback at the separate static entry. Forward `/api` and `/ws` to the same Core, with WebSocket upgrades. Current Android binding uses plain HTTP and is limited to a controlled, isolated environment; do not expose it to untrusted networks.

### Acknowledgement and recovery

Android local retirement and Core revocation are separate operations. Retiring an eligible binding preserves its old queues without transferring them; a new code and explicit confirmation are still required. See [local retirement](docs/USAGE.md#android-local-retirement).

Telegram text pairing is off by default. Issuance requires explicit adapter and `text_enabled` opt-in, private same-user IPC on Linux, an existing persistent session matching the configured account, and `scopedText: 1` from the adapter. IPC reachability or a logged-in label alone grants no text authority. Only non-forwarded private pairing commands received by that account are handled; pairing alone does not enable general messaging, notifications or voice. See [isolated setup and operation](docs/USAGE.md#telegram-text-pairing--telegram-文本配对).

**Telegram private SMS commands** are separately gated by `sms_commands_enabled` and off by default. Only the current paired user can submit one task with `sms destination message` or `sms sending-number/destination message`, limited to supported full mainland China and Hong Kong destinations. The console reads back the original task by request ID; localized replies distinguish queueing, sending, carrier delivery, and unknown outcomes. This does not forward incoming SMS. See [setup and usage](docs/USAGE.md#telegram-private-sms-commands).

**Telegram notifications** have two independent default-off switches: `sms_forward_enabled` forwards eligible new incoming texts in full, and `alert_push_enabled` delivers selected alerts and later reminders. SMS also requires a fresh admin enable; historical and quarantined messages are not forwarded. Notifications are bound to the original pairing and unknown outcomes are not replayed. See [configuration and status](docs/USAGE.md#telegram-notifications).

| State | Meaning and action |
| --- | --- |
| Binding pending | Recover the original attempt and record ID. A timeout, empty read or expired code does not prove the original write failed. |
| Device connected / command ACK | Socket open is not handshake completion. A command ACK must match the current link and original command and arrive before the local cutoff. Acceptance is not business completion. |
| SMS outcome unknown | Keep and read back the original task and attempt. Do not resend. A persistent inbound ACK is not a later console notification. |
| Platform account timeout | A matching late positive ACK on the same live link is evidence for the original operation only. Read recorded terminal evidence before explicit release; reconnection, account changes or resubmission cannot unlock it. |
| Alert acknowledged | An administrator acknowledged it. That does not establish resolution or delivery to QQ / Telegram. |

For reconciliation use [Usage and operations](docs/USAGE.md) and [Platform login recovery](docs/platform-login-recovery.md). Keep live credentials, session files, message content, binding codes, QR payloads, numbers and business records out of logs, demos and the repository.

### Development and release

[Offline WAV comparison](tools/audio-probe/README.md) measures level and estimates relative offset between existing files. It does not contact the gateway or device and is not voice acceptance.

`npm run check:offline` prints the plan; actual checks require an explicitly selected component. `npm run license:check` inventories direct npm declarations, not release obligations. See the [offline tools guide](tools/README-offline-checks.md).

Use the project tool versions and package lockfiles from the repository root. These are entry points, not commands run for this development pass:

```sh
npm --prefix packages/protocol run build --workspaces=false
npm --prefix core run build --workspaces=false
npm --prefix web run build --workspaces=false
gradle --offline -p android :app:assembleDebug
```

The new [native release entry](deploy/README.md), `npm run release:pack -- --version 0.1.0`, packages already-built Core/Web/protocol outputs with allowlisted source and emits an archive and SHA-256; it does not build or install. The loopback config and Core/TG units are isolated templates. The older [staging package](docs/partial-core-web-deployment.md) is separate. Android needs a native SDK and cache; [local release signing](docs/USAGE.md#android-release-signing) is opt-in and signed APKs are not included. See [native commands](docs/USAGE.md#native-builds-and-checks) and the [release checklist](docs/RELEASE-CHECKLIST.md). Live resources, deployment and pushing require separate authorization.

### Documentation map

| Purpose | Entry |
| --- | --- |
| Usage, configuration and recovery | [Usage and operations](docs/USAGE.md) · [Platform login recovery](docs/platform-login-recovery.md) |
| Development and current implementation | [Repository intake](AGENTS.md) · [Contributing](CONTRIBUTING.md) · [Implementation](docs/IMPLEMENTATION.md) · [Project board](docs/开发约束文档/15-推进看板.md) |
| Original requirements and scope | [Numbered development status](docs/DEVELOPMENT-STATUS.md) · [Requirements](docs/01-需求规格说明.md) · [Historical task index](docs/开发约束文档/14-TODO总表.md); old TODO labels are not current feature status. |
| Changes, historical evidence and release | [Changelog](CHANGELOG.md) · [Historical verification](docs/VERIFICATION.md) · [Release checklist](docs/RELEASE-CHECKLIST.md) |

[MIT 许可证 / MIT license](LICENSE) · [第三方声明 / Third-party notices](THIRD_PARTY_NOTICES.md)
