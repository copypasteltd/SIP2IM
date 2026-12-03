# Usage and operations / 使用与运维手册

[简体中文](#简体中文) · [English](#english)

## 简体中文

### v0.1.3 当前运维入口

当前版本 v0.1.3 / schema42，精确验证见[验收](<RELEASE-0.1.3.md>)。用户已启用的邮件配置、revision3 / 代次及秘密摘要保留，新安装默认关闭。

邮件使用独立 `/email`；SMTP / POP3 需要验证 TLS / 强制 STARTTLS，HMAC 文本生成不寄出 / 入队，连接检查不投递。每次保存会更新配置代次、重建基线，不能为升级或刷新而保存默认值。详见[邮件操作](<EMAIL.md>)。

QQ 确认认证失效后，系统自动退出失效旧登录态并通过公开 NapCat worker 重建新二维码，无需手动退出或解绑；配对、账号、session 和业务数据保留，用户只需扫码确认。每个确认失败自动重建一次，API ACK 不算登录成功。 启动持独占 ownership，先精确退役旧 QQ 控制操作并落审计再监听；retired_unknown 不捏造原结果。明确未派发的本地竞争可精确清 claim 后继续，交接不明不重复。首次安装使用[安装指南](<INSTALL.md>)与[快速开始](<QUICKSTART.md>)，下文历史入口保留，不以真实消息、SMS 或电话试探。

### 演示、原生工具与构建

先按首页的合成演示了解流程。演示不需要绑定 Android 硬件、PostgreSQL、真实账户或运营商服务。[快速演示](../README.md#快速演示)

从仓库根目录运行下方共用命令。Core、Web 和共享 TypeScript 协议通过各包的锁文件安装，构建先运行协议包。推荐 Node.js 22，项目声明范围为 `>=20.19 <23`。Android 用原生 JDK 17、SDK Platform 35、已获授权的 SDK 许可和兼容 AGP 8.7.3 的 Gradle 8.x（至少 8.9）。仓库没有随附 Gradle wrapper。Python 工具需要 Python 3.10+，演示和多数离线夹具无需登录平台。缺依赖时在受授权的准备环境取得并核验依赖。[Core 构建入口](../core/package.json) · [Android 构建配置](../android/build.gradle.kts) · [Telegram 包](../adapters/telegram/pyproject.toml) · [共用构建与测试命令](#native-builds-and-checks)

### 首次安装与启动

1. 准备专用原生 PostgreSQL 数据库（使用 PostgreSQL 14 或更新的兼容版本）。以本机回环作为隔离测试默认设置，使用私有配置、空数据库、专用角色和合成数据。保持适配器和探测关闭。确认证书、身份与访问控制之前，只在隔离环境使用当前 Android 明文绑定入口。[配置结构](#shared-configuration-example)
2. 构建协议、Core、Web。为管理后台配置同一来源的静态文件与 SPA 回退，并转发 `/api` 和 `/ws`（保留 WebSocket upgrade）。Core 当前只提供 API 和 WebSocket，静态入口单独提供。`VITE_API_BASE` 可用于受控构建。相关反向代理和平台设置需在目标环境独立验收。[构建命令](#native-builds-and-checks) · [Core 路由](../core/src/main.ts) · [Web 客户端](../web/src/api/client.ts)
3. 在 Core 停止的情况下执行 `migrate`，核对迁移顺序及已应用版本。可在专用库执行只读查询 `SELECT version FROM schema_migration ORDER BY version`，并与迁移目录核对。运行 `admin:create --username demo-admin` 创建首个测试管理员。它要求交互终端，提示输入两次密码，长度至少为 10。每个数据库启动一个 Core。普通启动也会在监听前核对并应用迁移。停止使用 Ctrl+C，确认进程退出、工作排空和锁释放后再启动替代进程。[CLI 与启动](#shared-cli-commands)
4. 在授权的验证环境检查 `GET /api/health` 的 `data.ok=true` 和 `data.db=ok`。使用合成管理员核对登录、设备与短信页面。真实设备上线另行审批，只有匹配绑定、活动连接、可用 SIM 与权限都验证后才允许对设备做测试。健康检查和后台读回只覆盖各自功能。[发布检查](RELEASE-CHECKLIST.md)

### 首次绑定 Android

在经授权的隔离环境，用管理员打开设备页的绑定弹窗，保留该次签发的记录 ID。在经授权的全新 Android 安装中，手动输入经核对的 HTTP 地址和六位码，或打开现行绑定链接预填。确认地址和绑定操作。核对 Android 已保存的设备身份和 Core 的绑定记录，等待匹配的连接和 SIM 状态。二维码与六位码同样作为短期敏感数据处理。[Web 绑定界面](../web/src/features/devices/binding.tsx) · [Android 界面](../android/app/src/main/kotlin/io/voipgw/gateway/ui/MainActivity.kt)

手机号读权与 Shizuku 授权均是 Android 本机的可选操作，不是启动短信的条件。投递报告开关默认关闭，只影响之后的原发送；没有明确报告时不补发，也不把已发送当作已送达。

### 失败与对账

后台语言保存不明确时不要反复切换。退出后重新登录查看服务器记录；单标签页门闩不能取消原操作。

| 情景 | 执行步骤 |
| --- | --- |
| Android 显示绑定结果未知 | 保留应用数据、原绑定码记录和待确认凭据。使用应用的原尝试恢复按钮，在退避后只重试初始请求。以 Core 返回的匹配身份和 Android 的持久化读回作为绑定完成证据。过期、限流、HTTP 错误、超时或空列表本身不能解释之前的提交。 |
| 码丢失、重复绑定风险、旧设备或安装恢复 | 在设备页打开绑定记录，选择并核实 `recordId`，复核关联设备，再确认取消。在权威主库上核对已提交的取消与必要的会话和媒体清理。清理不确定时以同一记录重新查询和核对。调查旧设备、旧凭据及队列后单独批准替代绑定。Android 没有把历史身份、短信或未归属队列自动迁给新绑定的操作。 |
| WebSocket 已打开但设备仍未完成握手 | 核对 Core 是否返回匹配的 `hello.ok`。`4001` 表示 Core 未能在五秒内进入应答发送，可能仍在等鉴权、配置或同设备的在途操作；不等于凭据被拒绝。Android 会在握手到期后退出该连接，确认持久代次释放后按退避重连。若提示终止或需核对，不要清空绑定或队列来强制重连。 |
| 设备完成握手但反复重连，队头不前进 | 按原事件 ID 核对 Core 的持久化与托管证据，检查是否有匹配的正向 ACK。Android 对同一未确认队头延长重连退避，不跳过该事件。不要清空队列或用新任务再次发送短信。 |
| 连接终止、升级后提示核对、存储故障 | 保留 Android 数据库与相关日志文件（包括现有 WAL 或回滚日志），按敏感数据处理。先检查正确设备、Core 授权、绑定身份与已记录队列。完整且静止的一致副本可用于授权的离线盘点。 |
| Web 短信提交超时或显示待确认 | 保留相同管理员、API 来源、SIM、号码、正文和幂等键。用短信页面的检查操作读回同一键。仅在匹配的记录出现时清除待确认信息，或在可用时明确恢复同一个意图。会话存储有浏览器生命周期边界。空结果不能排除迟到提交。 |
| 短信仍在排队 | 先检查原任务、设备在线和暂停状态、SIM 观测以及限速设置。Core 分批扫描和派发，积压可能需要多个周期才能轮到。等待或重新读回原任务，不以新幂等键再次发送。 |
| 入站短信未自动显示或重复收到更新提示 | 先刷新短信会话、按原短信记录核对。WebSocket 只是读回提示；设备 ACK 表示 Core 的持久化边界，不表示浏览器收到消息。不要因通知缺失或重复而重发短信、删除标记或改写历史。 |
| Core 任务 `unknown` 或 ACK 与结果矛盾 | 查同一任务、调度尝试、设备/SIM、事件和审计，再分别核对申领、ACK 与结果。命令回执处理达到 10 秒截止即超时；迟到 ACK 不是成功或失败的证明。`SMS_PARTIAL_SEND` 表示部分分段成功。`SMS_RESULT_CONFLICT` 表示存在矛盾证据，可从原事件检查 `SMS_CALLBACK_CONFLICT`。保留原任务，按原键对账。手工改状态或换键重发可能造成重复发送。 |
| 基本／更多设置保存后结果不同或读回失败 | 「已保存」需本次条件写入回执的字段和新的服务器读回都相符。已提交但读回不同，先检查当前值和草稿冲突；读回失败只点刷新，不会重送 PUT。提交不明确也先只读核对，再明确决定是否提交新变更。此反馈不代表设备已应用。 |
| 心跳或语言设置已保存，设备还未应用 | 先在 Core 读回已提交设置，再检查设备是否已完成握手且仍在线。Core 会分批对账，失败后退避。HTTP 保存仅证明 Core 持久化，不证明设备应用。禁止用发送短信或拨打电话来验证配置。 |
| 设备健康告警 | 从告警记录定位设备或 SIM。核对在线状态、SIM 状态、Shizuku 和短信权限的观测时效。确认告警可减少重复提示。有效恢复的观测会结束同一次故障。授权变更设备或平台前先完成核对。 |
| 需要挂断，但浏览器音频已断开 | 使用原管理员会话返回拨号页，刷新原通话状态。若仍可挂断，点击「挂断」后再确认。已受理或结果未知时只读回，不换会话或幂等键重试。仅断开本地音频不会主动发出挂断请求。 |
| Web 通话已记录，但无音频或日志出现 `media_stalled` | 分别核对原通话信令、媒体腿 ID 和本地音频状态。断流日志不能证明设备已挂断，浏览器显示本地监听也不能证明双向音频可用。不要换幂等键重拨来试探原结果。 |
| Core 重启或浏览器通话结果未知 | 先核对原会话与设备的终止证据。只有证明未执行拨号的预约才可自动关闭；未知会话可能继续占用设备。不要换幂等键尝试重拨。 |
| 管理页面一直连接中或反复断开 | 核对 Core 是否可达，以及管理会话是否仍有效。若初始鉴权超过 Core 的 5 秒截止，Core 按 `4401` 关闭；这不是凭据被拒绝。Web 会淘汰超时连接并退避重连；重连后的首个有效心跳应答会触发查询刷新。断线或恢复不等于上一项操作成功或失败；先按原记录只读核对，不重复提交。 |
| 渠道显示在线但没有新登录提示，或账号操作结果未知 | 区分 IPC 就绪、账号状态和管理通知。原管理员会话可在「平台渠道」点击「读取当前登录步骤」，这不会重新触发登录。读回为空时先核对操作记录；原写入为 `TIMEOUT_UNKNOWN` 时不要重发；若后续读到同一操作的 `terminal` 证据，按恢复说明人工释放，不能把超时当成登录失败。只有在重新显示当前挑战后才填写新资料。更新时协调 Core 与 Web 版本。[恢复边界](platform-login-recovery.md) |
| 渠道、通话或设备运维告警 | 在告警页按未处理、已确认或已解除筛选，按页浏览；使用「最新」返回最新告警。确认与操作日志同事务写入，仅标记已查看，不会重新登录、拨打电话或更改设备。分别核对渠道报告、原通话会话、设备协议版本和经授权的自启报告。确认超时先读回告警和操作日志，不自动重试确认。未知通话不可自动重拨。 |
| 导航中的告警数字 | 它是最近一次读回的开放告警数，不是未读数量。`99+` 表示至少 100 条；`—` 表示未确认，不等于零。需要逐条核对时打开告警页。 |
| SIM 号码登记或复核结果不明 | 先在原设备详情核对同一 SIM 当前值，再按目标在审计中查 `sim.number.update`／`sim.review`。事务已提交与后续页面读回失败可以同时发生，不使用 HTTP 错误作为重送依据。 |
| 设备撤销结果不明 | 核对原设备 ID、设备列表和 `device.revoke` 审计。审计可证明数据库提交，但不单独证明连接和媒体已清理。不要用反复撤销试探结果。 |
| 入站短信被隔离或队列停在同一事件 | 核对配置的托管模式、告警、原事件 ID 及设备。指定管理员在短信隔离清单查看元数据，按授权审计导出指定条目。将导出当作敏感内容。启用正向 ACK 的模式前按清单验证持久化、同事件重放和恢复。避免清除 Android outbox。 |
| 短信速率设置的提交结果未知 | 确认旧 Core 已停止，在权威主库上核对设置与待处理任务，验证有效速率后按独占流程重启。进程在提交结果不明确期间暂停新的下发，排队记录保留。 |
| Core 锁丢失、数据库迁移或提交结果未知 | 停止同库写入。核对旧进程和会话已结束。用权威主库读回 `schema_migration`、结构和相关业务记录，再决定重启、继续或从演练过的备份恢复。保留日志、证据和业务数据。迁移版本记录与对应 SQL 在同一事务提交。 |

参阅 [状态与 ACK](IMPLEMENTATION.md#短信调度和-ack)、[托管模式](IMPLEMENTATION.md#异常短信托管) 与 [离线盘点](../tools/COMMAND-INVENTORY.md)。

## English

### v0.1.3 current operations entry

Current version is v0.1.3 / schema42; see [acceptance](<RELEASE-0.1.3.md>) for verified scope. Preserve enabled mail configuration, revision3 / generation and secret-set state. Fresh configuration alone defaults off.

Mail uses independent `/email`, validated TLS / mandatory STARTTLS for SMTP / POP3, a generator that neither sends nor enqueues, and a non-delivery connection check. Saving changes generation and resets the baseline; never save defaults to upgrade or refresh. See [mail operations](<EMAIL.md>).

After confirmed QQ authentication failure, SIP2IM automatically retires the invalid session and rebuilds the public NapCat worker to display a fresh QR. No manual logout or unpairing is required; pairing, account, session and business data remain. The user only scans and confirms. Each confirmed failure gets one automatic rebuild; API ACK is not login. Startup retires and audits exact old QQ controls under exclusive ownership before listeners open; retired_unknown preserves original uncertainty. An exact claim proven locally unsent can be released; uncertain handoff is never repeated. Use [Installation](<INSTALL.md>) and [Quick start](<QUICKSTART.md>) for current setup; historical entry points remain below. No real message, SMS or call probe was run.

### Demo, native tooling and builds

Start with the synthetic demo on the home page. It runs independently of Android hardware, PostgreSQL, real accounts and carrier services. [Quick demo](../README.md#quick-demo)

Run the shared commands below from the repository root. Install Core, Web and the shared TypeScript protocol from their individual lockfiles. Build the protocol first. Node.js 22 is recommended and the project declares `>=20.19 <23`. Android requires native JDK 17, SDK Platform 35 and the appropriate license, plus Gradle 8.x compatible with AGP 8.7.3 (8.9 or later). The repository omits a wrapper. Python tools require Python 3.10+. The demo and most offline fixtures need no platform sign-in. Obtain and verify missing dependencies in an authorized preparation environment. [Core build](../core/package.json) · [Android build](../android/build.gradle.kts) · [Telegram package](../adapters/telegram/pyproject.toml) · [Shared build and test commands](#native-builds-and-checks)

### Fresh installation and startup

1. Prepare a dedicated native PostgreSQL database. Use PostgreSQL 14 or a compatible newer version, loopback isolation, private configuration, an empty database, a dedicated role and synthetic data. Keep adapters and probes disabled. Restrict the current Android cleartext bind flow to an isolated environment while authenticated transport and access controls are unresolved. [Configuration shape](#shared-configuration-example)
2. Build protocol, Core and Web. Host the static Web bundle on the same origin, configure SPA fallback, and forward `/api` and `/ws` with WebSocket upgrades. Core serves the API and WebSocket routes. Provide the static entry point separately. `VITE_API_BASE` is available for a controlled build. Validate proxy and platform settings on the intended target. [Build commands](#native-builds-and-checks) · [Core startup](../core/src/main.ts) · [Web API client](../web/src/api/client.ts)
3. With Core stopped, run `migrate` and verify the applied migration versions. Use `SELECT version FROM schema_migration ORDER BY version` on the dedicated database and compare the result with the migrations directory. Run `admin:create --username demo-admin` to create the first test administrator. It requires an interactive terminal and prompts for a password of at least 10 characters twice. Start a single Core per database. Normal startup also applies outstanding migrations before listening. Stop with Ctrl+C and confirm exit, draining and lock release before a replacement starts. [CLI and startup](#shared-cli-commands)
4. In the authorized acceptance environment, check that `GET /api/health` reports `data.ok=true` and `data.db=ok`. Use a synthetic administrator to verify login and readback on Devices and SMS. Authorize any physical-device connection separately. Verify the binding, current connection, SIM readiness and permissions before a device test. [Release gates](RELEASE-CHECKLIST.md)

### First Android binding

In an authorized isolated setup, sign in as administrator, open the binding dialog on Devices, and keep the issued record ID. On an authorized fresh Android installation, enter the checked HTTP origin and six-digit code, or prefill them with the current binding link. Confirm the address and the binding action. Check the stored Android identity against the Core record, then wait for the matching connection and SIM status. Treat the QR payload and code as short-lived sensitive data. [Web binding UI](../web/src/features/devices/binding.tsx) · [Android UI](../android/app/src/main/kotlin/io/voipgw/gateway/ui/MainActivity.kt)

SIM-number access and Shizuku permission are optional local Android choices, not prerequisites for SMS. The delivery-report switch is off by default and only applies to future original submissions. An absent report is not a reason to resend or to treat sent as delivered.

### Failure reconciliation

If a locale save is uncertain, do not submit another change. Sign out and back in to read the stored locale; the tab-local gate cannot cancel the original operation.

| Situation | Operator action |
| --- | --- |
| Android shows an unknown binding outcome | Preserve app data, the original code record and pending credential. Use the app’s resume control for the same attempt after backoff. Confirm the correlated Core result and durable Android readback. Expiry, rate limits, HTTP errors, timeout and an empty list cannot settle an earlier transaction by themselves. |
| Code loss, possible duplicate binding, or a restored installation | Open Binding records on the Devices page, select the verified `recordId`, review the linked device, and confirm cancellation. Verify durable cancellation and any required session and media teardown on the authoritative primary. Reconcile the same record if cleanup is uncertain. Investigate the old device, credential and queue before authorizing a new binding. Automatic reassignment of old identity, SMS or unscoped records is unsupported. |
| The WebSocket opens but the device does not complete its handshake | Check whether Core returns a matching `hello.ok`. `4001` means Core did not reach reply submission in five seconds; it may have been waiting on authentication, configuration, or the same device’s lane. It is not a rejected credential. After the handshake deadline Android retires the connection and backs off after confirmed generation release. If the service reports a terminal state or requires reconciliation, do not clear the binding or queue to force a reconnect. |
| The device completes hello but keeps reconnecting without advancing the head | Reconcile Core persistence and custody under the original event ID, and look for its matching positive ACK. Android increases reconnect backoff for the same unacknowledged head without skipping it. Do not clear the queue or submit a new SMS task. |
| Terminal connection, an upgrade that requires reconciliation, or storage failure | Preserve the Android databases and associated journals, including any WAL or rollback journal. Treat them as sensitive. Verify the device, Core authorization, binding identity and retained queue. Use a complete quiescent copy for authorized offline inventory. |
| Web SMS submission times out or shows a pending intent | Preserve the administrator, API origin, SIM, recipient, message and idempotency key. Use the SMS page to read back the original key. Clear the local intent after a matching record is verified or explicitly resume the same intent where available. Session storage follows the browser session lifecycle. An absent read can race a late commit. |
| SMS remains queued | Check the original task, whether the device is online and unpaused, the SIM observation, and the configured rate. Discovery and dispatch operate in batches, so a backlog can take several passes. Read back the original task rather than sending it again under a new key. |
| An incoming message does not appear automatically, or an update hint is repeated | Refresh the SMS thread and reconcile the original record. A WebSocket event is a readback hint. The device ACK concerns Core persistence, not browser receipt. Do not resend the SMS, delete markers, or rewrite history to resolve a missed or repeated hint. |
| Core task is `unknown` or ACK and result conflict | Inspect the original task, attempt, device/SIM, events and audit log, then verify each claim, ACK and result separately. An ACK processed at or after the ten-second command deadline is a timeout, not proof of success or failure. `SMS_PARTIAL_SEND` indicates a mix of successful and failed parts. `SMS_RESULT_CONFLICT` records contradictory evidence. The source event can carry `SMS_CALLBACK_CONFLICT`. Preserve the task and reconcile under its original key. Manual state changes or a fresh key can duplicate sends. |
| Basic or advanced settings read back differently or cannot be refreshed | Saved requires the conditional write response and a fresh server read to match the submitted fields. If a confirmed commit reads back differently, review the current values and draft conflicts. A retry of the read uses GET only and never repeats the PUT. For an uncertain write, reconcile before explicitly starting a new change. This feedback does not prove device application. |
| Heartbeat or locale saved but not yet applied | Read back the committed settings in Core and check the device has completed hello and remains attached. Core reconciles in batches and backs off after a failed attempt. An HTTP save confirms Core persistence, not device application. Do not test configuration by sending an SMS or making a call. |
| Device health alert | Match the alert to its device or SIM. Check the freshness of reachability, SIM status, Shizuku and SMS permission observations. Acknowledgement suppresses repeated warnings. A valid recovery observation closes the incident. Complete reconciliation before an authorized device or platform change. |
| Need to hang up after browser audio disconnects | Return to the dialer in the original administrator session and refresh the call status. If hangup is still available, select Hang up and confirm. If a request was accepted or its outcome is unknown, read back rather than trying another session or key. Disconnecting local audio does not explicitly send hangup. |
| Call is recorded but audio is missing or `media_stalled` appears | Check the existing call signalling, media leg ID, and local audio separately. A stall does not prove the handset hung up. Browser listening is not proof of working two-way audio. Do not try another dial under a fresh idempotency key to settle the first one. |
| Uncertain browser call after Core restart | Read back the original session and verify terminal device evidence. Only a reservation proven never to have been armed can close automatically. An unknown call can continue to occupy its device. Do not use a fresh idempotency key to try another dial. |
| The admin console stays connecting or repeatedly disconnects | Check Core reachability and whether the admin session is still valid. Core closes first-auth expiry after five seconds with `4401`; this is not a rejected credential. Web retires timed-out attempts and retries with backoff. The first timely heartbeat response after a reconnect requests a query refresh. Neither disconnect nor reconnect settles a previous operation; read back the original record before acting. |
| Adapter is reachable but the login prompt is missing, or an account operation is uncertain | Distinguish IPC readiness, account state, and admin notifications. In the current admin session, use Read current login step on Platform channels; it does not initiate sign-in. If no step is returned, check the operation record. Do not resend a `TIMEOUT_UNKNOWN` operation. If terminal evidence later appears for the same operation, use the documented explicit release; timeout is not proof of failed sign-in. Enter new material only for the displayed current challenge. Upgrade Core and Web together. [Recovery boundaries](platform-login-recovery.md) |
| Channel, call or device operational alert | Filter Alerts by Open, Acknowledged or Resolved. Use Latest to return to the newest page. Acknowledgement is recorded with an audit entry and neither logs a channel in nor changes devices or places calls. Check the adapter report, original call session, device protocol version or authorized host report. After an uncertain acknowledgement, read back the alert and audit log; do not retry blindly. Never automatically redial to resolve an unknown outcome. |
| Alert badge in the navigation | This is the number of open alerts at the last confirmed read, not an unread count. `99+` means at least 100; `—` is unknown, not zero. Open Alerts to inspect individual records. |
| A SIM number update or review outcome is uncertain | Check the current value for the same SIM on the original device page, then look for `sim.number.update` or `sim.review` in Audit. A post-commit read may fail even after a successful write. An HTTP error is not a reason to resubmit automatically. |
| Device revocation is unconfirmed | Reconcile the original ID against Devices and the `device.revoke` audit. Audit can establish database commit, not session or media teardown on its own. Do not repeat DELETE to test the result. |
| Inbound SMS is quarantined or the device stalls on one event | Verify the custody mode, relevant alert, event ID and device. The designated administrator can inspect metadata and make an audited, authorized single-record export. Protect the export as sensitive data. Verify durability, exact replay and restoration before enabling the ACK mode. Preserve the Android outbox. |
| SMS rate change has an unknown commit outcome | Confirm the old Core has stopped and reconcile the setting and pending tasks on the authoritative primary. Verify the effective rate before restarting under exclusive ownership. New sends are held after an uncertain rate write. Queued records are retained. |
| Core loses its lock, or migration/commit outcome is uncertain | Stop writes to the database. Confirm the previous process and session are gone. Inspect `schema_migration`, schema and related records on the authoritative primary before restarting, continuing or restoring a rehearsed backup. Preserve logs, evidence and business data. Each migration commits its version record with the SQL. |

See [states and ACKs](IMPLEMENTATION.md#sms-scheduling-and-acks), [custody modes](IMPLEMENTATION.md#exceptional-sms-custody) and [offline inventory](../tools/COMMAND-INVENTORY.md).

The native USB Shizuku helper runs separately and requires a compatible host, explicitly enrolled serials and authorized ADB access. Its process reports and Android’s own binder observation provide separate status signals. Record physical-device and audio verification separately.

原生 USB Shizuku 助手独立运行，需要兼容宿主机、明确登记的设备序列号及经授权的 ADB 访问。宿主机进程报告与 Android 的 Binder 观察分别提供状态。真机和音频验证另记。[Shizuku USB helper / USB 助手](../tools/shizuku-autostart/README.md)

## Android local retirement

原尝试仍可恢复时，优先用同一请求核对。确认换绑前，先在原后台取消原绑定码记录或撤销旧设备、核对会话清理；新码不能证明旧请求是否提交。回到 Android 前台，确认原服务器及设备（若已知），再选择「退役本机旧绑定」。仅支持可完整读取的终止绑定、无进程所有者的 OPEN 记录或可重放的 v2 待确认尝试；损坏、未归属旧版及仍由活动服务持有的记录不可由此清除。

退役不会访问 Core、撤销服务器权限、撤回已提交的短信、迁移历史或自动新建绑定。成功后请使用新码并确认。SQLite 清空活跃字段不等于安全擦除历史页面、WAL 或备份；这些文件仍按敏感数据处理。提交结果不明时本进程不再启动或换绑；请重启应用进程读回，并先与管理员对账。

Prefer exact recovery of the original attempt when available. Before replacing a binding, cancel its original code record or revoke the device in the original console and check session cleanup. A new code cannot settle an older outcome. In the Android foreground, check the original server and device (when known), then confirm **Retire the local binding**. Only readable terminal or ownerless OPEN records and replayable pending v2 attempts qualify. Unreadable, unscoped legacy and actively owned records are not cleared here.

Retirement does not contact Core, revoke server authority, retract an SMS already submitted, transfer old data, or start a new binding. Confirm the new binding with a new code. Clearing the active SQLite row is not secure erasure of pages, WAL or backups. If the write is uncertain, the current process does not start or rebind; restart it to read durable state and reconcile with the administrator.

## Android boot-start readback

打开 Android 状态页，查看当前绑定的开机启动记录。Android 接纳请求、明确拒绝、以及结果无法确认，分别显示；已接纳只代表 Android 的调用返回，不说明服务已运行、握手已完成或设备在线。系统能提供开机计数时区分本次与较早记录；旧版本、计数回退或读不到计数时不推断归属。未观测到记录不证明接收器曾运行。权限区另显示 Android 可读到的本应用电池优化豁免状态（API 23+）和后台限制（API 28+）；未观测时不推断。应用不申请豁免、不修改系统设置，厂商仍可能有额外限制。

开机广播必须仍匹配原绑定。应用先写入并读回待确认记录再请求系统启动，不重投开机 Intent；当前或无法归属的记录不会因打开启动器而自动重试。需要时，在状态页查看当前连接，并对同一绑定明确手动请求启动。换绑不会继承旧结果。

The Android status screen shows the boot-start record for the current binding. Android acceptance, refusal and an unconfirmed outcome are distinct. Acceptance is only a framework call result, not evidence that the service ran, completed its handshake, or came online. When the OS supplies a boot count, the page distinguishes this boot from an earlier one. Older releases, an unavailable or decreasing boot count, and unreadable records are not assigned to this boot. No record does not prove that Android delivered the broadcast. The permissions panel also reports the app’s standard battery-optimization exemption (API 23+) and system background restriction (API 28+) when observable. It does not request an exemption or change Android settings; vendor rules may still apply.

The boot receiver must still match the original binding and reads back a pending record before asking Android to start. Boot Intents are not redelivered or retried by this path. Opening the launcher does not repeat a current or epoch-unknown request. Use the status screen to check the connection and explicitly request a manual start for the same binding if needed. Replacement bindings do not inherit boot results.

## Android status screen language

绑定设备以本机已保存的当前绑定配置为准。收到更新后，状态页会在空闲时切换语言；若正在确认或恢复绑定、或打开了对话框，先完成或关闭当前操作。它不切换 Android 系统语言或通知。

The status screen uses the locale saved for the current binding. A configuration update can refresh the screen when idle. If binding, recovery, or a dialog is in progress, finish it or close the dialog first. Android system language and notifications are unchanged.

## Compact admin navigation

窄屏（宽度不超过 860px）的管理台导航默认收起，使用「导航」按钮展开；键盘焦点位于菜单时可用 Escape 收起并返回按钮，切换路由后自动关闭。宽屏保持原侧栏，告警徽标不因菜单开关重建。

On screens up to 860px wide, use **Navigation** to expand the navigation. Escape closes the disclosure and returns focus to its button when focus is in the navigation; route changes also close it. Wider screens retain the sidebar. Opening the menu does not recreate the alert badge.

## Android exit history

Android 11（API 30）起，打开状态页并点击「读取退出记录」。显示本应用主进程在最近 7 天、最近最多 8 条本机退出记录内符合条件的最新一条，只含本地日期和崩溃／ANR 类别。未观测到合格记录不是没有崩溃的证明。该入口不读堆栈，不上传数据，不申请额外权限。

On Android 11 or later, open the status screen and select **Read exit history**. It reports only a local date and crash/ANR category for the latest qualifying main-process exit within the last seven days and at most eight records. No observed result does not establish that no crash occurred. It does not read stack traces, upload data, or request new permissions.

## Android inbound SMS wake

Android 上的「收到短信后尝试启动网关」默认关闭，换绑后需为新绑定重新开启。只有持久化在当前绑定下的系统短信可触发，且应用仍有接收权限、网关未暂停、没有服务监听。每次尝试至少间隔 60 秒（进程内用单调时钟，重启后另查已保存的墙钟）。系统可以拒绝前台启动；没有自动重试。需要时打开应用并用原绑定手动启动或核对队列。该选项不撤销已接受的启动，也不变更正常启动后原有队列中的任务授权。保存不明时当前进程不使用该设置；重启后仅按可读回的持久设置判断。

**Try to start the gateway on incoming SMS** is off by default and must be enabled again after rebinding. The original system SMS must be committed under the current binding, receive permission must remain granted, the gateway must not be paused, and no service listener may be available. Automatic requests are spaced by at least 60 seconds on the in-process monotonic clock and use a persisted wall-clock check across restarts. Android may refuse the start. The app does not retry this wake; open the app to start manually or reconcile the original queue. Changing this option does not recall an accepted start or alter ordinary queue authority. An uncertain save is not used in the current process; after restart only readable persisted consent applies.

## Offline audio comparison

之后获准时，可用 [离线音频工具](../tools/audio-probe/README.md) 比较两份现有的同采样率单声道 PCM16 WAV。它不访问 Core 或设备，不录放、不输出样本。只通过文件相关性估计偏移，信号不足时保持未定；不证明端到端延迟、媒体方向或 G0 通过。

When separately authorized, use the [offline audio tool](../tools/audio-probe/README.md) to compare two existing mono PCM16 WAV files at the same rate. It does not connect, record, play, or emit sample data. A file-relative offset is not end-to-end latency, media-direction evidence, or G0 acceptance.

## Native builds and checks

使用 `npm run check:offline` 只查看计划，不会启动子进程。后续经授权且已准备好本机工具与依赖时，可在 `npm run check:offline -- --run core` 中选择 `core`、`web`、`android`、`telegram` 或 `qq`，一次一个。Core 用合成夹具，不连接 PostgreSQL；Web 不开浏览器；Android 用本机 Gradle/SDK 缓存做 JVM、debug Lint 和 debug 组装，不安装、不签名；适配器只跑替身夹具。具体工具版本、条件和覆盖范围见[离线检查工具](../tools/README-offline-checks.md)。

`npm run check:offline` only prints a plan and starts no child processes. With separately authorized execution and a pre-provisioned native toolchain, run `npm run check:offline -- --run core`, replacing `core` with `web`, `android`, `telegram`, or `qq` to select one component. The selected Core tests are synthetic and do not connect to PostgreSQL; Web checks use no real browser; Android uses local Gradle/SDK/cache for JVM tests, debug lint and debug assembly, not installation or release signing. Adapter checks use fake backends. See the [offline runner guide](../tools/README-offline-checks.md) for prerequisites and scope.

`npm run license:check` 只读取已选 npm 工作区的直接声明及锁文件元数据，缺失保留未知，不是全量许可证核验。 / `npm run license:check` reads direct npm declarations and lockfile metadata only; missing evidence remains unknown. It is not a release-license audit.

Install only with an authorized registry or fully provisioned npm cache. The commands request offline installation using the checked-in package lockfiles. `node_modules` must match the target OS and architecture. When the cache misses, provision the applicable locked dependency in the approved environment before retrying.

仅使用经授权的注册表或完整的 npm 缓存。命令使用仓库中的包锁文件要求离线安装。`node_modules` 必须与目标操作系统和架构匹配。若缓存缺失，先在经授权的环境准备对应的锁定依赖。

```sh
npm --prefix packages/protocol ci --workspaces=false --offline
npm --prefix packages/protocol run build --workspaces=false
npm --prefix core ci --workspaces=false --offline
npm --prefix web ci --workspaces=false --offline
npm --prefix core run build --workspaces=false
npm --prefix web run build --workspaces=false
```

Build and verify Android with its native SDK and local Gradle cache. Set `JAVA_HOME`, `ANDROID_HOME`, and the Gradle cache for the installed tools. Use `gradle.bat` on Windows if that is the available entry point; offline mode still requires cached dependencies. The APK is emitted under `android/app/build/outputs/apk/debug/`. Use the package checks and focused test paths below from the repo root.

Android 使用原生 SDK 和本地 Gradle 缓存构建。配置已安装工具的 `JAVA_HOME`、`ANDROID_HOME` 和 Gradle 缓存；Windows 可使用 `gradle.bat`。离线模式仍需要预先缓存依赖。APK 在 `android/app/build/outputs/apk/debug/` 下生成。包检查与聚焦测试从仓库根目录执行。

```sh
gradle --offline -p android -Pandroid.builder.sdkDownload=false -Porg.gradle.java.installations.auto-download=false :protocol:test --rerun :app:testDebugUnitTest --rerun :app:lintDebug :app:assembleDebug
npm --prefix packages/protocol run check --workspaces=false
npm --prefix core run check --workspaces=false
npm --prefix web run check --workspaces=false
npm --prefix web run i18n:check --workspaces=false
node --test adapters/qq/test/client.test.mjs adapters/qq/test/shared-fixtures.test.mjs adapters/qq/test/ipc.test.ts
python -B -m unittest discover -s tools -p test_sms_intent_model.py -v
```

Telegram fixtures use local source via `PYTHONPATH`, with platform credentials unset. / 使用 `PYTHONPATH` 加载本地 Telegram 夹具时，取消真实平台凭据。

```sh
env -u TELEGRAM_API_ID -u TELEGRAM_API_HASH PYTHONPATH=adapters/telegram/src python -B -m unittest discover -s adapters/telegram/tests -v
```

Use pre-cached dependencies for these focused Core and Web checks. PostgreSQL-dependent suites need their own isolated database and setup. Consult the corresponding fixture before running them.

从依赖缓存运行以下 Core 与 Web 聚焦测试。依赖 PostgreSQL 的测试有单独的隔离库和配置前提，运行前检查对应测试夹具。

```sh
npm --prefix core run test --workspaces=false -- test/binding-v2-http.test.ts test/binding-v2-repo.test.ts test/db-ownership.test.ts test/migrate-lifecycle.test.ts test/sms-dispatch-stop.test.ts test/sms-attempt-repo.test.ts
npm --prefix core run test --workspaces=false -- test/sim-rate-limiter.test.ts test/sms-rate-runtime.test.ts test/sms-rate-scheduling.test.ts test/sms-maintenance-invalidation.test.ts test/sms-maintenance-invalidation-extra.test.ts test/web-calls.test.ts test/http.test.ts
npm --prefix web run test --workspaces=false -- src/features/sms/send-sms.test.tsx src/features/sms/quarantine-inventory.test.tsx src/features/settings/account-settings.test.tsx src/features/devices/binding.test.tsx
node --test tools/demo/demo.test.mjs
```

The demo tests exercise the in-process request handler and use the existing Web build. Build Web first. [Demo tests](../tools/demo/demo.test.mjs)

演示测试直接调用进程内请求处理器并读取 Web 产物，需要先构建 Web。[演示测试](../tools/demo/demo.test.mjs)

## Shared configuration example

Create a private TOML file. Fill the example placeholders locally and use private, existing directories for paths. Keep paired Android devices and all production data out of the fresh-install fixture. Keep real passwords, tokens, QR payloads and message contents out of the repository and logs.

配置私有 TOML 文件，在本地填写占位项并使用独立的已有目录。首次安装夹具使用独立数据库和合成数据。勿把真实密码、令牌、二维码内容或短信正文写入仓库和日志。

```toml
[server]
host = "127.0.0.1"
port = 47860
public_host = "127.0.0.1"

[database]
host = "127.0.0.1"
port = 5432
database = "DEDICATED_DATABASE"
user = "DEDICATED_USER"
password = "FILL_IN_PRIVATELY"

[paths]
assets = "PRIVATE_ASSET_DIRECTORY"
web = "WEB_DIST_DIRECTORY"
run = "PRIVATE_RUNTIME_DIRECTORY"

[adapters.qq]
enabled = false
socket = "PRIVATE_RUNTIME_DIRECTORY/qq.sock"

[adapters.telegram]
# Account control and text pairing are separately opt-in.
enabled = false
socket = "PRIVATE_RUNTIME_DIRECTORY/telegram.sock"
api_id = 0
api_hash = ""
text_enabled = false
sms_commands_enabled = false
sms_forward_enabled = false
alert_push_enabled = false

# [log] is deprecated and ignored: no runtime logs are kept (D03/D08).

[test]
probe_api = false
probe_answer_inbound = false
```

Use `VOIPGW_SMS_CUSTODY_MODE=disabled` for the baseline and leave `VOIPGW_SMS_CUSTODY_ADMIN_ID` unset. To enable `retain` or `acknowledge`, configure the administrator ID from the target environment and verify the custody prerequisites and recovery workflow. Keep integration flags and adapter credentials private.

基线使用 `VOIPGW_SMS_CUSTODY_MODE=disabled`，不设置 `VOIPGW_SMS_CUSTODY_ADMIN_ID`。启用 `retain` 或 `acknowledge` 时，配置目标环境中的管理员 ID，并验证托管前提与恢复流程。将集成开关和适配器凭据留在私有配置中。[配置实现 / Configuration](../core/src/config/load.ts) · [托管模式 / Custody modes](IMPLEMENTATION.md#exceptional-sms-custody)

## Telegram text pairing / Telegram 文本配对

受控 Telegram 配对仅用于后续明确授权的场景：同一份私有 TOML 下为 `[adapters.telegram]` 设置 `enabled=true`、`text_enabled=true`、`session_mode="persistent"`、预期正整数 `account_id`、私有 `session_dir` 与本地 `socket`。数字账号必须在 Core 可精确表示的范围内。需已有与预期账号匹配的持久登录；若本次进程才完成首次登录，先按[适配器说明](../adapters/telegram/README.md)进行受控重启。后台可用状态通过核对后才显示生成入口，不把短期码放入日志、演示或共享文档。

For a separately authorized Telegram pairing setup, use the same private `[adapters.telegram]` TOML for Core and adapter: explicit `enabled=true`, `text_enabled=true`, `session_mode="persistent"`, expected positive numeric `account_id`, private `session_dir` and local `socket`. The account ID must be exactly representable by Core. Start with an already stored login matching the configured account; if the first sign-in was completed by the current process, follow the [adapter guide](../adapters/telegram/README.md) for a controlled restart. Only issue from the console once the availability read succeeds, and never put the short-lived code in logs, demos or shared documents.

管理员显式签发 8 位、五分钟有效的一次性码；Core 复核管理员会话并在签发事务中记录审计，不记录明文码。Telegram 用户在与桥账号的私聊中发送配对码或 `绑定` 加配对码。新配对记录绑定该桥账号；兑换、结果去重、替换绑定及三语答复任务同事务提交。完全匹配的重放不会再兑换或入队；归属不明的旧记录不接管。答复先持久申领再发送，ACK 匹配原命令但不代表用户阅读；丢失回应或中断后保留未知，不回队重发。

An explicit administrator action issues a single-use eight-digit code valid for five minutes. The transaction rechecks the admin session and audits issuance without storing the cleartext code. The Telegram user sends the code or `绑定` followed by the code in a private chat with the bridge account. Redemption, replay disposition, account-scoped binding replacement and the localized reply intent commit together. Exact replays neither redeem nor enqueue again, and unscoped legacy records do not acquire authority. A reply is claimed durably before dispatch; an ACK matches the command but does not prove that the user read it. Missing or interrupted outcomes are kept as unknown, not returned to the queue.

## Telegram private SMS commands

- **简体中文：** 先满足上面的 Telegram 配对条件并完成账号绑定的配对，再在 Core 与适配器使用的私有配置中单独设定 `sms_commands_enabled=true`。两个能力缺一时不接收命令。当前用户与桥账号私聊发送 `短信 <目标号> <内容>`，使用默认设备及其默认 SIM；或发送 `短信 <发卡号码>/<目标号> <内容>`，发卡号码必须唯一对应仍可用的 SIM。目的地限受支持的 +86／+852 完整号码，短号或紧急号码不入队。指令最长 5,000 个 UTF-16 码元；一条任务可能由多段承载，运营商可能按段计费。普通私聊、转发及无权指令不发短信。 新指令必须晚于配对记录所在秒，且消息时间距 Core 当前时间不早于 10 分钟、不超过未来 30 秒。
- **English:** First meet the pairing prerequisites above and establish an account-bound pairing. Separately set `sms_commands_enabled=true` in the private config used by Core and the adapter. From the current paired user's private chat with the bridge, use `sms <destination> <message>` for the default device and its default SIM, or `sms <sending-number>/<destination> <message>` to select an eligible SIM by its unique sending number. Only supported full +86/+852 destinations are accepted, not short or emergency numbers. The complete command is capped at 5,000 UTF-16 code units. One task can span multiple carrier-billed segments. Ordinary, forwarded and unauthorized messages do not send SMS. A new command must be from a later second than the recorded pairing, no more than ten minutes old or thirty seconds ahead of Core.
- 用答复中的请求编号在后台「指令记录」的「请求编号」栏精确查找，再查看关联短信；「已排队」不等于已发送。未收到答复不要原样再次发新消息：新消息是新指令，不是原任务查询。若已交给设备，解绑也不能撤回。
  Use the request ID from the reply in the Request ID filter on the admin Commands page, then read the linked SMS record. Queued does not mean sent. If no reply arrives, do not send a new copy: a new message is a new command, not a lookup. Unpairing cannot retract a command already handed to the device.

## Telegram notifications

> 部署时先更新 Core 并确认启动迁移已应用 [0028](../core/migrations/0028_telegram_notifications.sql)，再服务新版 Web；两端升级完成后才在共享配置中加入通知开关。旧适配器缺少通知能力，不能发新通知。
>
> For a future deployment, update Core and let its startup apply [0028](../core/migrations/0028_telegram_notifications.sql) before serving the new Web bundle. Add the notification keys to shared config only after both Core and the adapter have been upgraded. An older adapter cannot send notifications on this path.

**简体中文**

- 在已配对的受控 Linux Telegram 持久会话中，按需在 Core 和适配器的同一份私有配置设置 `sms_forward_enabled=true` 或 `alert_push_enabled=true`；不需要开启私聊发短信。桥账号和当前适配器必须与对应能力相符。两项默认关闭，QQ 不支持此路径。
- **转发短信：** 同意将短信全文和发件号码传到指定 Telegram 私聊后，在管理端「设置 → 短信」开启并保存「转发短信」。开始使用该功能时若已选中，先关闭并保存，再开启并保存。原有勾选不是新的授权。只考虑正常入库的新短信，记录的 PDU 时间须严格晚于本次授权及原配对，且在数据库时间过去 15 分钟至未来 1 分钟内；发送时复核。不会回灌历史或转发异常托管。含标题的通知超过 4096 个 UTF-16 码元或无法完整表示时，不截断、不拆分；未知 SIM 不补猜。 转发设置面向当前配对；换人后只可能转发新配对成立后的合格新短信，不接管旧队列。
- **告警：** 管理端高级设置可填写 60–86,400 秒的推送间隔。仅推送配对后首次出现且仍开放的受支持告警，正文只含类别和编号。上一条获平台确认后才会按间隔创建新提醒；确认、恢复、换人或不确定结果都会阻止后续重推原尝试。启用前已出现但仍开放且晚于配对的告警可能首次推送。
- 短信详情与告警列表分别读回 Telegram 投递状态。`accepted` 表示适配器及时确认原 Telegram 发送请求，不表示收件人收到或已读。停止转发或解绑不能撤回已经交给适配器的发送；未知结果不会重发。 若 Core 在申领后中断，重启只将原发送中记录转为未知。 未申领且短时断线的记录可以保持待发；原配对或授权失效、短信过期等会略过，不与发送结果未知混同。

**English**

- Use the same private config for Core and the adapter under the paired Linux persistent session. Enable `sms_forward_enabled=true` or `alert_push_enabled=true` independently, only as authorized; private SMS commands need not be enabled. Each option is off by default and also requires the matching current adapter capability. QQ is not supported on this path.
- **Incoming SMS:** When authorized to send the full text and sender number to the paired Telegram chat, enable and save forwarding under Settings → SMS. If already checked when enabling the feature, turn it off and save, then turn it on and save; a historical checkbox selection grants no new permission. New normal SMS only: the stored PDU timestamp must postdate both this enable and the original pairing, and be within fifteen minutes behind to one minute ahead of the database clock. Eligibility is checked again at send time. No history backfill or custody forwarding; notifications that cannot fit intact within 4,096 UTF-16 code units, including the heading, are not truncated or split. Unassigned SIM stays unknown. The setting applies to the current pairing; after replacement, only eligible messages from after the new pairing may be forwarded. Pending work does not transfer.
- **Alerts:** Set a 60–86,400 second push interval in advanced settings. Only supported open alerts that began after pairing are eligible. Text contains only the category and alert ID. A new reminder follows a confirmed platform acceptance and the configured interval. Acknowledged or resolved alerts, replacement pairing, and unavailable or uncertain previous outcomes do not replay the prior attempt. An already open alert may qualify after enabling, if it began after pairing.
- SMS details and the Alerts list read back Telegram notification state. `accepted` means the adapter confirmed the original Telegram send request, not recipient delivery or reading. Disabling or unpairing cannot retract a write already handed to the adapter. Unknown outcomes are not replayed. After an interruption, the next Core startup marks outstanding claims unknown rather than returning them to the queue. Unclaimed items can remain pending across a short disconnect. An invalidated pairing or consent, or an expired SMS, can suppress an item; suppression is not an unknown send outcome.

## Android release signing

`versionName` 取自[仓库版本](../package.json#L4)，使用三段版本及可选 SemVer 预发布标记，不含 `+` 元数据且最多 64 字符。分发更新须单独递增 [Gradle 中的 versionCode](../android/app/build.gradle.kts#L81)。默认 release 未签名，debug 不变，签名失败不回退到 debug。

Android takes `versionName` from the [repository version](../package.json#L4): three numeric components, optional SemVer prerelease, no `+` metadata, at most 64 characters. Increment the [independent versionCode](../android/app/build.gradle.kts#L81) for distributed updates. The default release is unsigned; debug signing is unchanged and never used as a release fallback.

仅在单独授权的本机签名环境启用 `VOIP_ANDROID_RELEASE_SIGNING=1`，并提供下列非空进程环境变量。Enable `VOIP_ANDROID_RELEASE_SIGNING=1` only for authorized local signing and supply all four nonblank process environment variables:

- `VOIP_ANDROID_RELEASE_KEYSTORE_PATH` — 可读本地 keystore 的绝对路径 / absolute path to a readable local keystore
- `VOIP_ANDROID_RELEASE_KEYSTORE_PASSWORD`
- `VOIP_ANDROID_RELEASE_KEY_ALIAS`
- `VOIP_ANDROID_RELEASE_KEY_PASSWORD`

不要将值写入仓库、命令行或日志。配置阶段检查私钥和 X.509 证书可读取，缺少或无效时失败。Keep values out of the repository, command line and logs. Configuration checks that the private key and X.509 certificate are readable; invalid or missing input fails the build.

后续可在具备 JDK 17、SDK Platform 35、原生 Gradle 8.9 和离线依赖缓存的 Windows 主机上，从仓库根目录运行。A later authorized Windows build can run from the repo root with those native tools and cached dependencies:

```bat
gradle.bat --offline --no-configuration-cache --no-scan -p android -Pandroid.builder.sdkDownload=false -Porg.gradle.java.installations.auto-download=false :app:assembleRelease
```

预期输出目录是 `android/app/build/outputs/apk/release/`，产物为 `app-release.apk`（已开启签名）或 `app-release-unsigned.apk`（默认）。仓库未提供固定 Gradle wrapper；本轮未产出 APK 或检查签名及升级兼容性。Expected files are `app-release.apk` with opt-in or `app-release-unsigned.apk` by default in the release output directory. No pinned wrapper is shipped; APK output, signing identity and upgrades were not verified.

## Shared CLI commands

Run against the dedicated database from the root of the checkout. Replace the TOML path before running. A fresh database has no administrator until the interactive step completes. The following is a Bash example for an authorized native integration environment.

在仓库根目录使用专用数据库，先替换 TOML 路径。管理员需交互式创建。以下为经授权的原生集成环境中的 Bash 示例。

```sh
export VOIPGW_CONFIG="path/to/private-config.toml"
export VOIPGW_MIGRATIONS="core/migrations"
node core/dist/cli.js migrate
node core/dist/cli.js admin:create --username demo-admin
node core/dist/main.js
```

PowerShell uses `$env:VOIPGW_CONFIG` and `$env:VOIPGW_MIGRATIONS`. Review [staging instructions](partial-core-web-deployment.md) for the optional Core/Web staging archive and its registry and native dependency requirements. For authorized reconciliation, the Core CLI provides `command-id:inventory` as a read-only PostgreSQL report. An Android command inventory needs quiescent, consistent, authorized SQLite copies. Protect the output and check the report’s completion before comparing identities. [Core inventory command](../core/src/cli/command-id-inventory.ts) · [SQLite inventory](../tools/COMMAND-INVENTORY.md)

PowerShell 使用 `$env:VOIPGW_CONFIG` 和 `$env:VOIPGW_MIGRATIONS`。可选的 Core/Web 打包涉及注册表与原生依赖，见 [隔离部署记录](partial-core-web-deployment.md)。经授权对账时，Core CLI 的 `command-id:inventory` 从 PostgreSQL 只读生成盘点报告。Android 命令盘点要求经授权的静止一致 SQLite 副本。保护输出并核对报告完成状态后再比较身份。[Core 盘点命令](../core/src/cli/command-id-inventory.ts) · [SQLite 盘点](../tools/COMMAND-INVENTORY.md)
