# Implementation / 实现说明

[简体中文](#简体中文) · [English](#english)

## 简体中文

### v0.1.5 当前生产与观测时钟修复

v0.1.5 修复设备秒级快钟导致 probe / 必需权限状态投影陈旧：≤5 秒偏差仅截断当前投影时间，保留原始设备时间、原权限数组、排序和同时间 first-wins；大幅未来、重复和延迟不洗新，不回放旧短信。Core1734通过/9条件跳过，Web428、Protocol43、QQ与演示148通过；真实PG时差矩阵、新装/升级，Linux/Windows各61项、同Linux38项业务检查通过。正式Android0.1.5/code9本轮177测试通过，Lint0错误/51警告，原证书签名；仅版本元数据，手机保持已授权更新的0.1.4/code8同签名调试修复版。本轮未再更新手机或发送真实短信。 [验收](<RELEASE-0.1.5.md>) · [时钟证据](<incidents/20261205-probe-clock-skew.md>)。

- 只处理新 status.snapshot 的当前投影。入口时刻与原事件首次接收时间的较早者界定最大正偏差，SQL 保留接收微秒精度；设备 raw payload / device_ts / probedAt 不变，observed_at 永不晚于 received_at。
- 缓存probe按原始时间严格递增；同normalized时间允许更新的原始FAIL覆盖，raw相同first-wins。权限数组独立于旧SIM gate投影，超界旧快照不能阻止新拒绝权限。

### v0.1.4 历史基线与服务短信修复

v0.1.4 修复 MIUI 服务短信权限漏检与 QQ 新短信首次转发的健康探测竞态；不补发旧验证码。实际 Node 22.23.5：Core 1718 通过 / 8 条件跳过，Web 428、Protocol 43、QQ + 演示 148 通过；最终 Linux / Windows 各 61 原生检查、同 Linux 38 合成业务检查、PostgreSQL 42 迁移新装 / 升级通过。正式 Android 0.1.4 / code8 共 177 测试通过，Lint 0 errors / 51 warnings，原证书签名及版本核验通过。 生产邮件 revision4、配对及业务记录保持；当前手机旧 debug code3 未更新，新自然服务短信端到端仍待观察。 详见[事件复盘](<incidents/20261205-sms-receive-forwarding.md>)与[本版验收](<RELEASE-0.1.4.md>)。

- MIUI 仅在 ROM 字段与平台映射一致时处理通知短信 AppOp；当前有效读回不等于历史广播或未来短信已验证，无 READ_SMS / 默认角色 / inbox 补发。
- QQ 同身份正常报告只更新观察，不改变稳定授权代次；当前新短信有界等待在途观察结束，SQL 锁内不等健康队列。等待后重核原配对 / 策略 / 设备，普通回复无显式重验时保守拒绝，不借新状态授予旧接收者权限。

### v0.1.3 历史发行与生产基线

此前 **0.1.3 / schema42** 自动退出失效 QQ 旧登录态并重建公开 NapCat worker / 新 QR；配对、账号、session 和业务数据保留，扫码由用户完成。此前 0.1.2 邮件能力及已启用的 revision3 / 代次和秘密摘要保留；APK 0.1.3 / code7 仅更新版本，业务 UI 不变。[本版验收](<RELEASE-0.1.3.md>) · [发行说明](<RELEASE-NOTES-0.1.3.md>)。

- [接纳包装](<../core/src/channels/login-admission.ts>)把 durable operationId 完整传给适配器；login_pending 与认证 latch 分离。恢复只接受同账号、同连接 / 代次、同 operation 的新鲜公开离线→登录证据。
- [0041](<../core/migrations/0041_login_retired_unknown.sql>)只扩 retired_unknown 终态约束，不自动修改、释放旧行或清认证 latch；它记录已确证的控制连接退役，原执行结果仍未知。
- [QQ 公开 QR 生命周期](<../adapters/qq/src/napcat-qr-lifecycle.mjs>)只执行一次公开 reset 或 refresh，再做有界只读核对；waiting_qrcode、isLogin=false、isOffline=false、coreReady=false、qrLoginAccepted=false 和新 QR URL 才建立新 worker 待扫码证据。扫码后还须同账号 ready / coreReady=true、新 authEpoch 和原操作才能恢复；online / QR / ACK 不算登录成功。
- 新安装 / 新邮件配置四个开关默认 false；现有生产启用配置保留。SMTP / POP3 / HMAC 的生成、基线和单次交接边界见下文及[邮件说明](<EMAIL.md>)。
- [0042](<../core/migrations/0042_qq_auto_recovery.sql>)只增加 QQ 固定当前失败标记，[自动恢复](<../core/src/channels/qq-auto-recovery.ts>)先持久申领、每个确认失败一次。独占 ownership 下先精确退役旧 QQ 控制操作并落审计，再监听；retired_unknown 不捏造原结果。明确未派发的本地竞争可按原账号 / 失败证据 / claim 精确清申领后继续，交接不明不重放。私有[身份缓存](<../adapters/qq/src/account-identity.mjs>)仅 accountId，不存票据、秘密、登录状态或认证证明。

### 0.1.2 生产历史：QQ重新登录修复（2026-12-03）

当时线上0.1.2、schema41；参数保留包装传递durable operationId，适配器pending与认证latch分离，严格同操作公开离线证据才能进入恢复。旧连接退役记录retired_unknown不冒称未执行；UI支持精确状态/release审计，公开在线拒绝有四语说明。已配置的邮件revision3保持启用。[原因、测试、部署及用户步骤](<deployments/20261203-qq-relogin-2fff7fb.md>)。

### 此前邮件生产部署（2026-12-03）

后续需求默认包含测试、备份、生产部署与线上验证，见[长期指令](<../AGENTS.md>)。邮件已部署为 0.1.1-email.b59280f、schema40、默认关闭，原QQ登录与业务记录保留；见[实际部署记录](<deployments/20261203-email-b59280f.md>)。公开Release和线上提交快照分别跟踪，以下源码阶段的未部署表述保留历史。

### v0.1.2 · SMTP / POP3 邮件扩展

[冻结设计](<design/20261203-邮件SMTP-POP3短信与告警扩展方案.md>)与[双语操作 / API](<EMAIL.md>)界定实现；[邮件源码验收](<EMAIL-ACCEPTANCE.md>)是此前隔离范围，v0.1.2 最终新版验收单独回填。能力在当前 QQfix 生产版本中已部署，用户已启用配置保留；新配置三个功能及总入口默认关闭，不新增真实邮箱、短信或电话探测授权。

#### 分层入口、秘密与配置代次

- 邮件是独立文本渠道，`/email` / `/api/email`，不扩 QQ/TG 语音平台枚举、来电 radio 或 Android 设备协议。`enabled`、`smsForwardEnabled`、`smsCommandsEnabled`、`alertsEnabled` 都默认 false；只显式开启所需路径。[类型及默认值](<../core/src/email/types.ts>) · [Web 页面](<../web/src/features/email/email.tsx>) · [服务器 SPA 路由](<../core/src/http/static-web.ts>)
- 管理 `GET/PUT /api/email`、`POST /api/email/check`、`POST /api/email/command` 都为鉴权 / no-store / strict schema；[email 专用鉴权](<../core/src/email/auth.ts>)在 SQL await 后重采时间，不沿用等待前采样的会话有效期；保存事务再锁定原管理员会话并核时。[路由](<../core/src/email/routes.ts>)
- 专属当前配置不放通用 settings；GET 只含 `smtpPasswordSet/pop3PasswordSet/commandKeySet`。Web 密码留空保留，显式清除发 null；API 省略保留、非空替换、null 清除，空串无效。缺必需秘密不能启用。CAS 用完整 config + `expectedRevision`，409 冲突先读回合并，不自动重提；503 `EMAIL_CONFIG_UNKNOWN` 不冒写入未发生。[ConfigStore](<../core/src/email/config.ts>) · [Web 秘密 / 草稿](<../web/src/features/email/model.ts>)
- 每次成功保存（即使相同值）都会增 revision、换 epoch / keyId、重建 mailbox baseline；保存开始即退役旧 capture / abort socket。旧 async 结果不能发布新配置健康或借新收件人；不明提交 / 释放围住该进程直到核对与受控重启。旧 queued 邮件来源短信由原队列收口，不改投。保存不发测试邮件，但显式启用后的自然业务不是只读。

| API | 当前成功返回与动作边界 |
| --- | --- |
| `GET /api/email` | `{data:EmailReadback}`，含 schemaVersion 1、revision、scope、公开 config、secret-set 布尔、分开 SMTP/POP3/mailbox 健康，固定 delivery unobserved |
| `PUT /api/email` | `{expectedRevision,config,secrets?}` → 完整读回；当前配置 CAS、新 epoch；不测试发信 |
| `POST /api/email/check` | `{expectedRevision}` → **完整 EmailReadback**；仅 SMTP EHLO/TLS/AUTH/QUIT、POP3 CAPA/TLS/USER/PASS/UIDL/LIST/QUIT，不 DATA / RETR / DELE / baseline / SMS |
| `POST /api/email/command` | `{deviceId,simId,to,body,requestId?,expiresInSec?}` → requestId/expiresAt/to/subject/body；只生成签名邮件文本，不预留、不入队、不发送 |

#### 传输、命令与原记录

- 原生 net/tls 受限客户端只支持证书链 / 主机名校验的 TLS≥1.2 与强制 STARTTLS / POP3 STLS，升级后才认证，无 plain / 降级 / 生产证书绕过。SMTP AUTH PLAIN / LOGIN 是 TLS 内认证，不是明文传输模式；mail TLS 不改变管理 HTTP / SIP / SMPP。每 wire 操作总时限 15 秒，无隐式重提。[wire](<../core/src/email/wire.ts>) · [SMTP](<../core/src/email/smtp.ts>) · [POP3](<../core/src/email/pop3.ts>)
- From 白名单仅过滤。后台生成三行 HMAC-SHA256 信封，固定数组绑定 installation / epoch / keyId / request UUID / 时间 / device / SIM / 规范目标 / 原文；有效期 60–600 秒（默认 300），未来容差 30 秒，签发不能早于基线。只 CN/HK E.164，不支持短号 / 紧急号；正文≤1000 UTF-16、有效 Unicode、无 NUL。MIME 只单 text/plain UTF-8/ASCII 和有界编码，不处理 HTML / 附件 / 转发 / 自动回复。密钥不导出，只有当前后台生成器，未实现独立 CLI。[command](<../core/src/email/command.ts>) · [MIME](<../core/src/email/mime.ts>)
- POP3 UIDL / LIST 完整一致、最多 2048、单封 128 KiB、16 new/poll、无 DELE/RSET、无截断/LRU；每次配置后首 poll 仅基线，不 RETR 旧邮件，基线 ready 才准生成。命令 UUID / payload_hash 在原 SMS/task 事务内去重；接纳后只有原调度器发送。最末写再次校验原 config / ownership / device / SIM / expiry，unknown 不重发，不等待设备 ACK 持 SQL 锁。[repo](<../core/src/email/repo.ts>) · [runtime](<../core/src/email/runtime.ts>) · [SMS 写围栏](<../core/src/email/dispatch-authority.ts>)
- 新收信事务捕获当时 email scope，仅既有通用 `sms_forward` 为真及设备资格合规才准备邮件意图。SMTP 正文 / 终止点写前必须确认原行单向 handoff；final 250 只是 accepted / delivery unobserved，明确拒绝不重试，交接不明 unknown。启动把 prepared→suppressed、handoff→unknown，不续发。公开 `forwarding.email` 的固定结果与旧 NULL 未观测分开；无旧短信补建。[入站短信](<../core/src/devices/inbound-sms.ts>) · [短信读回](<../core/src/sms/history.ts>)
- 告警仅新 open INSERT 捕获意图，不靠管理员 WS；只有仍 open、同 scope、先前 accepted 的周期才有间隔当前提醒，unknown/rejected/suppressed/ack/resolved 停止。固定内容不含 raw detail/token/SMS正文，不递归发邮件错误告警。[迁移 0040](<../core/migrations/0040_email_alert_current.sql>) · [告警公开结果](<../core/src/alerts/admin-repo.ts>)
- D08 只单例当前 config / health / mailbox，原短信一个 `email_forward_result`、原 SMS task 防重字段、原活动 alert 一个 `email_result`，无邮件归档 / 收件 / 投递历史、正文副本或日志。[0039](<../core/migrations/0039_email_current_state.sql>)与[0040](<../core/migrations/0040_email_alert_current.sql>)是旧 38 上的 additive 源码迁移，邮件阶段总数 40；再加[0041](<../core/migrations/0041_login_retired_unknown.sql>)后 v0.1.2 目标总数 41，不覆盖 v0.1.1 资产。停止先停接纳/abort，再排空已接纳 SQL/原结算，后释放 pool/ownership。[main 接线](<../core/src/main.ts>)

### 0.1.1 业务健康闭环（集成待验）

本节记录 0.1.1 修复边界；实际 Node 22.23.5、两项真实 PG、最终原生二进制各 54 检查及同 Linux 二进制 38 合成业务检查已回填[本版验收](<RELEASE-0.1.1.md>)，Web 最终 49 files / 339 cases 全通过，exit 0，类型与四语检查通过；APK、归档与发布仍待收口。原[健康评估](<design/20261202-业务健康检查评估与更新方案.md>)是修复前评估 / 建议，不应把其中候选字段或旧测试数字当作当前验收；当前管理字段名是 `businessHealth`，不是候选 `healthV1`。v0.1.0 的[发行验收](<RELEASE-0.1.0.md>)与资产保留历史，不覆盖。

#### 分层 API 与共同投影

| 接口 | 当前边界 |
| --- | --- |
| `GET /api/health` | 保留 `ok/db/adapters` 兼容格式；`ok` 反映 DB，adapter online 仅反映 IPC；`X-SIP2IM-Health-Scope: legacy-db-ipc`，不能用于平台业务总绿或业务监控 |
| `GET /livez` | 进程可响应且未停止；只含 `ok/scope:process`，不读账号详情 |
| `GET /readyz` | Core DB 可读、持有独占 ownership 且未停止接纳；就绪 `200`，否则 `503`；可选平台不可用不改变此语义 |
| `GET /api/channels` | 管理员鉴权前后复核、`no-store`；每渠道返回 `businessHealth.schemaVersion=1` |
| `GET /api/business-health` | 相同鉴权和缓存边界，`data.schemaVersion=1`，汇集相同 `listChannels()` 的渠道，不另算一套全绿 |

实现见[HTTP 路由](<../core/src/http/server.ts>)、[Core 依赖接线](<../core/src/main.ts>)、[渠道读回](<../core/src/channels/feature-readback.ts>)及[共同业务投影](<../core/src/channels/business-health.ts>)。业务投影区分 adapter.transport、account.reportedState / authentication、smsForwarding / smsCommands、证据来源与时间、stale、固定 `delivery:unobserved` 和 recommendedAction。未启用是 disabled，旧 QQ 无业务证据是 unknown / LEGACY_UNVERIFIED；原 `featureReadback.local_ready` 仅兼容本地前提，不能提升业务健康。HTTP `200`、IPC ACK、reported_online、配对或开关均不是送达 / 通话证明。通用文本近期受理不能冒充 SMS lane 的已验证运行。

Web 顶栏、全局提示、仪表盘及渠道卡共享[同一读回与语义投影](<../web/src/api/business-health.ts>)；强认证失败在读回断线 / 过期后保留并同时标记陈旧，不借刷新失败隐藏。会话 / 连接代次隔离迟到响应；四语言、Graphite 明暗 / 移动端保持同义。UI 是读回，不是 handoff 授权来源。

#### w21、持久阻断与可信恢复

QQ 规范化结果只保留有界安全字段，分开 errorClass、stage 与 dispatch；仅匹配有界 EventRet 信封的 `kernelResult=-10003` 与 w21 认证语义才是 `QQ_AUTH_REQUIRED`。HTTP `401/403` 归本地 API 凭据问题，未知 retcode、网络 / 截断 / 协议异常保持 unknown，不能靠任意字符串 w21 猜认证失败。[错误规范化](<../adapters/qq/src/business-result.mjs>) · [NapCat 后端](<../adapters/qq/src/napcat-backend.mjs>)

0037 在原 channel 每平台一行保存固定当前健康：账号作用域、认证代次 / revision、确认的 auth latch、有界证据及一个恢复操作，不追加健康日志。确认认证失败立即围住新外发，并以所有权、原连接 / 账号 / authEpoch 和 compare-and-set 持久更新。旧成功、普通 online、IPC / Core / adapter 重启、禁用再启用、TTL、登录 / 启动 ACK 及确认告警都不能清除同账号的已确认阻断；提交 / 释放不明继续围住 handoff，不承诺未确认写入已经持久化。[健康存储](<../core/src/channels/business-health.ts>) · [迁移 0037](<../core/migrations/0037_channel_business_health.sql>)

恢复由确认认证失败的一次自动操作或明确操作发起，绑定原 operationId、当前实例 / 连接、相同账号、认证 revision 和期限。公开新鲜 QR 流程须观察未登录 → 已登录，且新 authEpoch 与原恢复匹配、无较新失败，才可退役旧 latch 并进入 needs_revalidation；二维码生成、cached online 与 account.login ACK 仅是流程启动。旧 socket 或旧操作结果不得搭乘新连接。之后只可用将来的正常业务匹配受理增加近期证据；无定期真实消息探测、自动重建只使用已授权公开 worker，扫码由用户确认、不私有客户端注入、不补发旧消息。[连接围栏](<../adapters/qq/src/main.mjs>) · [QR 流程](<../adapters/qq/src/napcat-login.mjs>) · [Core 结果关联](<../core/src/channels/adapter-manager.ts>)

#### 原短信结果与不补发

0038 在原 `sms_message` 收信行新增 `qq_forward_result`、`telegram_forward_result` 两个固定可选 JSON 投影，不新增投递历史 / 消息副本 / attempt 数组。**旧 NULL = not_observed，不是 pending**；迁移不回填意图、不扫描旧短信补发。只有新收信事务按当时明确策略准备意图，设备事件 ACK 不等待平台发送。handoff 前复核原账号、配对、policy、设备和所有权，确认单向 handoff 标记提交后最多执行一次；不跨远端 ACK 持数据库锁。未知与旧通用 NACK 不假称未发送，所有结果 `noRetry:true`。[迁移 0038](<../core/migrations/0038_sms_forward_results.sql>) · [固定投影](<../core/src/channels/sms-forward-results.ts>) · [QQ 路径](<../core/src/channels/qq-text.ts>)

QQ 启动只收口已有 prepared / handoff：前者跳过，后者未知，不继续 / 重排；Telegram 将既有路径的单次结果投到原行，不为旧 NULL 发现 / 补建通知。UI 分开 QQ / TG 的未观测、跳过、明确拒绝、未知与上游受理（送达未确认）。健康改善不使旧 rejected / unknown / suppressed 变成待发。本轮仅仓库修复，**不表示真实 QQ 账号或生产服务已恢复**；账号恢复是另行授权运维，测试和截图只用合成数据。

### 0.1.0 首次安装与成品发行（历史基础）

当前简化启动入口为 [serve](../core/src/serve.ts) → [launch](../core/src/launch.ts)，正常运行保留原 main；无配置时仅启动安全安装服务，不启动业务调度或平台桥接。安装完成以文件锁、尝试 ID、数据库所有权和管理员事务核对，失败不盲重试；正常配置故障不重开初始化。内嵌 Web 与迁移的成品见 [发行验收](RELEASE-0.1.0.md)，首次启动、配置、升级与外置依赖见 [安装指南](INSTALL.md)。


> 2026-11-30 起按 [D08](20261130冲突解决文档.md#6-补充决议2026-11-30-第三轮) 只保留来电、去电、通话、收信、发信五类记录：操作审计已移除（迁移 0029），下文提到“审计”的段落描述的是历史实现；其余历史记录的清理见 [22 号方案](22-20261130系统更新迭代方案.md) I1。

### App 方案 2（2026-12-02）

当前原生界面和明暗/语言/扫码绑定的完整交付范围见 [App 验收](design/20261202-App方案2交付验收.md)。新增 `GET /api/device/overview` 仅读当前设备名称、当日统计和最近 20 条记录：复用设备鉴权并在查询后重核，返回白名单预览、`no-store`；App 请求按绑定身份、代次、前后台和有效期隔离，失败不冒用旧值。界面没有新增短信发送或拨号入口，也不改变既有出站队列/控制许可。下文 Foundation 历史章节的“通话不支持”等描述不代表当前已部署 SIP 音频实现。

### 组件与数据流

| 组件 | 职责和传输边界 |
| --- | --- |
| Android `app` 和 `protocol` | SQLite 保存绑定、命令、短信任务和事件。前台服务通过 `/ws/device` 发送状态、心跳和事件。 [绑定与 outbox](../android/app/src/main/kotlin/io/voipgw/gateway/core/Outbox.kt) |
| Core | Fastify 管理与设备 API、WebSocket、PostgreSQL 持久化、设备与短信调度、通话协调、适配器 IPC。`/ws/admin` 推送更新信号。 [启动入口](../core/src/main.ts) |
| Web | React 管理后台，含仪表盘、设备、短信、通话、通道、设置和操作记录。UI 以 API 读回为准。 [后台路由](../web/src/app/router.tsx) |
| QQ / Telegram | 适配器通过本地 IPC 连接 Core。QQ / Telegram 提供可选独立账号、文本与语音路径，默认关闭；当前资格与证据以本页 0.1.1 节和源码为准，旧 Foundation 的禁用描述保留历史。 [QQ](../adapters/qq/README.md) · [Telegram](../adapters/telegram/README.md) · [Core 能力边界](../core/src/channels/adapter-runtime.ts) |
| 共享协议与工具 | TypeScript 与 Kotlin 协议模块、共享测试夹具、合成设备工具。运行中的设备模拟器是协议测试客户端，无需 Android 模拟器。 [TS 协议](../packages/protocol/package.json) [Kotlin 构建](../android/build.gradle.kts) [设备模拟器](../tools/device-simulator/README.md) |

### v2 绑定与设备所有权

- 本机退役在原尝试串行门闩内重核确认时捕获的完整持久行。SQLite 同事务保存无凭据的退役回执并清空活跃记录；两者均读回才报告成功。不明确的写入使本进程不能再启动或新绑。旧队列保持归属，配置及类型化命令回执按绑定核对；旧启动 Intent、重投、重连和连接状态不能接管替代身份。[围栏](../android/app/src/main/kotlin/io/voipgw/gateway/core/BindingFence.kt) · [本机存储](../android/app/src/main/kotlin/io/voipgw/gateway/core/Credentials.kt)

- 管理端可以用 `POST /api/devices/binding-codes/v2` 生成有效期十分钟的六位码、过期时间、二维码内容及独立的 `recordId`。受认证的 `GET /api/devices/binding-codes` 提供可分页的管理记录。使用 `POST /api/devices/binding-codes/:id/cancel` 按记录 ID 取消。`recordId` 用于选择记录，操作权限来自管理员会话。Web 在设备页提供 v2 签发和绑定记录入口。取消前核对选中的记录及关联设备。结果未知时保留记录 ID 并重新读取。 [绑定路由](../core/src/http/binding-routes.ts) [Web 绑定界面](../web/src/features/devices/binding.tsx) [Web 绑定 API](../web/src/features/devices/binding-api.ts)
- Android 在发送 `POST /api/device/bind-v2` 前，把原始请求、客户端生成的尝试 ID 和随机认证凭据持久化为待确认记录。Core 同一事务写入设备、凭据哈希、使用状态与重放证据。客户端收到同一尝试的 `protocolVersion`、`attemptId` 和 `deviceId` 后，通过持久化比较更新提升为活动绑定。凭据由客户端保存，v2 响应不包含凭据。 [绑定仓库](../core/src/devices/binding.ts) [Android 绑定客户端](../android/app/src/main/kotlin/io/voipgw/gateway/core/BindingClient.kt) [绑定状态](../android/app/src/main/kotlin/io/voipgw/gateway/core/BindingFence.kt)
- 重放窗口截止于码过期后 24 小时，原始尝试在窗口内可返回同一设备 ID。重放要求凭据、请求内容和尝试 ID 完全匹配，并检查撤销和取消状态。兼容的 v1 绑定仍可使用，已消费的 v1 码没有 v2 重放证据，v2 客户端没有自动降级。 [绑定仓库](../core/src/devices/binding.ts)
- 取消与绑定争用同一绑定码记录锁。已使用的码被取消时，撤销设备及凭据与写入取消记录同一事务完成。会话和媒体清理由事务提交后执行。清理待确认时保留服务器记录并针对同一 `recordId` 重试核对。 [绑定仓库](../core/src/devices/binding.ts) [启动入口](../core/src/main.ts)
- 前台服务要求持久化的活动绑定和当前连接代次，且 `hello.ok` 的 `deviceId` 必须匹配。观察到终止性关闭、或进程重启后仍有无人持有的打开记录时，进入人工核对。队列和命令检查绑定及代次。旧记录保留以便核对，已经提交给 Android 的副作用可能继续。 [Android 服务](../android/app/src/main/kotlin/io/voipgw/gateway/core/GatewayService.kt) [绑定状态](../android/app/src/main/kotlin/io/voipgw/gateway/core/BindingFence.kt)
- 开机广播沿用活动绑定的启动门闩。私有本机记录只保存原绑定、尝试 ID、可选开机计数和有限结果，不写入凭据或异常正文。原请求记为待确认并读回后才向 Android 请求；只完成原尝试记录，迟到的结果不替换新记录。回执不明确时不从启动器重放，无系统开机 Intent 重投。连接仍以当前握手为准。 [开机请求](../android/app/src/main/kotlin/io/voipgw/gateway/core/GatewayStart.kt) · [开机记录](../android/app/src/main/kotlin/io/voipgw/gateway/core/BootStartJournal.kt)
- 「读取退出记录」仅在用户点击时调用 Android 11（API 30）及以上的公开接口。只检查本应用最近最多 8 条记录中的主进程退出，且过去 7 天的 Java 崩溃、原生崩溃或 ANR 才能展示；仅显示最新一条的本地日期和原因类别。不可用或未观测不等于从未退出。无定期查询、崩溃捕获、堆栈读取、持久化或上传。 [退出历史](../android/app/src/main/kotlin/io/voipgw/gateway/platform/ProcessExitHistory.kt)
- Android 接收现行绑定深链接仅预填；不替换已绑定、正在提交或等待核对的身份，仍需要确认。活动连接状态由原服务实例和连接代次共同约束，只有接纳匹配的 `hello.ok` 才显示握手完成。短信能力探测仅检查本机权限和短信服务，按绑定保存；不能证明收发、送达或通话。 [绑定入口](../android/app/src/main/kotlin/io/voipgw/gateway/ui/BindingLink.kt) · [连接观察](../android/app/src/main/kotlin/io/voipgw/gateway/core/GatewayConnectionObservation.kt) · [能力探测](../android/app/src/main/kotlin/io/voipgw/gateway/platform/CapabilityProber.kt)
- `probe.run` 的 `dial`、`answer`、`hangup`、`dtmf` 只读采样系统声明的语音电话能力、当前应用可见的 Telecom 服务对象，以及 API 29+ 本应用的拨号器角色。明确缺失显示不支持，旧版和读取失败保留未观测。即使角色已持有，也没有控制后端，不报 `ok`、不提升能力等级。后台对这些固定原因提供三语说明；ACK 只确认原绑定的观测写入。无权限或角色申请、无试拨、无媒体；早期媒体仍未观测。 [探测实现](../android/app/src/main/kotlin/io/voipgw/gateway/platform/CallPrerequisiteProbe.kt)
- Core 从接管 `/ws/device` 起计固定 5 秒，以单调时钟在消息接纳、排队处理、令牌核验、配置读取及设备串行接管时复核。同一窗口内需要开始本地发送 `hello.ok`；超时使用 `4001`，不依赖计时器先执行。已观察到的关闭优先；能确定设备身份时，记录的撤权或较新鉴权代次优先于普通超时。候选若在进入接管前已过期或正在关闭，不动仍有效的旧连接。已有关闭动作不能撤销；同步回调后仍会检查候选是否可发出应答。
- 命令目标和配置下发资格在 Core 向仍打开且当前的 socket 本地提交 `hello.ok` 后才登记。这不是设备收到应答或已写入配置的证明。及时通过鉴权的较新候选即使后来超时，仍约束更早的候选；不回退到旧代次。关停停止新接纳，但不放宽时限，仍等待已接纳的查询及队列排空。Android 独立的应答窗口不变。[设备会话](../core/src/ws-device/session.ts)
- WebSocket 的 `onOpen` 为当前连接启动独立的 10 秒握手时限；按 `elapsedRealtime` 判断接纳 `hello.ok` 的时机，过期应答在应用配置前拒绝。定时回调仍服从系统调度，不保证设备休眠时唤醒；提前运行只安排剩余等待时间。超时时服务主动退出并取消旧连接，不等待旧连接回调。确认持久代次释放才进入原有重连退避；已观察到终止原因或释放不明时停止，待人工核对。不改变待发事件、设备 ACK 或后续回执对账。[握手时限](../android/app/src/main/kotlin/io/voipgw/gateway/core/HelloDeadline.kt)
- 事件队列仅等待当前连接的一个在途队头。10 秒 ACK 看门狗是系统调度的检查，不是拒绝迟到 ACK 的绝对时限；只要 ACK 先获准、连接仍有效、`ok` 为布尔真且 `error` 为显式空值，就可在确认正好删除原绑定的原事件之后推进。匹配确认或关闭会撤销对应回调。重复的同队头超时按原绑定 ID 和原事件 ID 在服务内累计，跨连接与握手保留；重连等待取该记忆队头的退避与普通连接退避中较长者（最长 30 秒）。确认删除、成功读到不同或空队头，或改用新绑定即不再继承旧队头退避。读取或删除不明不当作进展。看门狗只退出当前连接，仍受终止原因和持久释放结果约束；不更改短信发送命令、防重、队列顺序或托管规则。服务重建后重新计数。[队头退避](../android/app/src/main/kotlin/io/voipgw/gateway/core/OutboxReconnectBackoff.kt)

### 设备配置同步

Core 在握手时提供当前心跳周期和语言。设置变更会唤醒独立的配置对账任务；任务每次读取数据库已提交值，不转发请求值。不确定提交会使在途读取失效，随后再次以权威读回为准。已提交设置的 HTTP 结果不是设备 ACK。每轮最多并发核对 8 台完成握手的设备，按设备轮转。仅当前连接对本次命令 ID 的正向确认可结束重试；不确认或负向应答有 30 秒退避，新值或新连接可立即重新纳入批次。关停先禁止新写入并排空在途工作。此重试仅用于幂等配置，不发送短信，也不重新拨号。[配置对账](../core/src/settings/device-config.ts) · [设备命令](../core/src/ws-device/commands.ts)

短信就绪统计和短信权限告警统一使用限时的三态观测。只有发送和接收权限均已明确授予才计入就绪。明确缺少任一权限可触发权限告警，同项记录矛盾或格式不明则不作该项结论。统计不能证明短信实际发送或送达。[权限证据](../core/src/devices/sms-permissions.ts)

已接纳的 `hello.ok` 或 `config.update` 在对应绑定配置入账后可提示 Activity 重读。提示只在进程内传递，不含语言或业务数据，投递时复核原服务和连接归属。状态页独立读取当前绑定的 `en`、`zh-CN` 或 `zh-HK`，读中换绑即放弃；只在前台有焦点、未保存状态且无待处理绑定或对话时重建 Activity。不会借重建重投启动或绑定，不改变系统语言或服务通知。 [Activity 语言入口](../android/app/src/main/kotlin/io/voipgw/gateway/ui/MainActivity.kt)

#### Android 设备命令入口

Android 在当前 WebSocket 下先做有界 JSON 解码，再分派类型化的握手、ACK、短信、设置、探测和通话拒绝路径。限制为 131,072 个 UTF-16 码元、64 层和 16,384 个值；重复键、尾随内容、无效 Unicode、无法识别的信封或不合规 ACK 不进入业务处理，不把字符串强转为整数或布尔。合法已知命令的对象载荷若不合规，走原绑定账本记录 `BAD_MESSAGE` 或冲突，不执行。仅当前就绪连接可消费已校验的 ACK 或处理业务命令。短信仍先持久预留，读出时重核任务 ID 和载荷；保持原连接代次、SIM、权限与暂停围栏。通话语法通过也不开放执行或媒体。共享夹具同时覆盖 TypeScript 和 Kotlin 常用 v1 边界；Android 本地限制可更严格。原账本迁移仍是 D03。 [解码器](../android/protocol/src/main/kotlin/io/voipgw/protocol/DeviceCommandDecoder.kt) · [派发](../android/app/src/main/kotlin/io/voipgw/gateway/core/GatewayService.kt)

### 短信调度和 ACK

Android 在 API 26+ 且前后观察一致时才上报完整的活动槽清单与明确缺卡；不把空订阅列表当缺卡。运营商展示名不是换卡依据。读取 SIM 号码需要 API 26+ 的单独授权，不限制短信。发送前重新核对当次绑定、连接和所选卡槽／订阅。原任务认领后如果复核不通过，不提交给 Android 也不重发。Shizuku 授权入口限前台手动操作，心跳 `running` 只代表 Binder 可达，不代表已授权或可控制通话。 [SIM 读取](../android/app/src/main/kotlin/io/voipgw/gateway/platform/SimSnapshot.kt) · [本机授权](../android/app/src/main/kotlin/io/voipgw/gateway/platform/ShizukuPermission.kt)

Core 在准许发送并开始调用本地 socket 发送时开启 10 秒单调窗口，不把申领或发送前的检查计入这段时间。按原设备、原连接及命令 ID 匹配，以 **Core 处理 ACK 时** 为准：已经排队但处理时达到截止的正向和负向 ACK 都不结算该命令。回调迟到不能延长截止；较早触发只等待剩余时间。计时器、替换连接和发送错误只清理各自的在途记录，不以超时代替拒绝 ACK，也不关闭仍健康的连接。生产短信沿用这一条传输时限；不确定的发送按原申领记录为 `unknown`，不重放。独立的短信或通话结果事件仍按各自规则对账。[设备命令](../core/src/ws-device/commands.ts) · [短信派发](../core/src/sms/dispatch.ts)

| 边界 | 可下结论 | 恢复依据 |
| --- | --- | --- |
| 管理端提交 | `POST /api/sms` 使用 `Idempotency-Key`。匹配的响应确认 Core 已记录请求。 | Web 在发送前保存原始待确认意图。`GET /api/sms/idempotency` 读取已提交结果。空结果可能与另一个尚未结束的提交并存。 [HTTP 接口](../core/src/http/server.ts) [Web 短信用例](../web/src/features/sms/send-sms.tsx) |
| 任务调度 | Core 从 `queued` 原子申领并记录调度尝试，确认申领后才下发。考虑设备可用性、SIM 状态、每 SIM 顺序、限速与过期。 | 当申领、发送或 ACK 持久化结果不确定时，保留同一次尝试的身份和证据，按原任务核对。确认无法安全下发的过期或退役排队任务进入失败。 [调度器](../core/src/sms/dispatch.ts) [尝试仓库](../core/src/sms/attempt-repo.ts) [队列仓库](../core/src/sms/queue-repo.ts) |
| 设备命令 ACK | 正向 ACK 表示 Android 已接受任务入队。Core 状态可变为 `accepted`。 | 从待提交到确认结果要看独立的设备事件。超时、进程停止或迟到/矛盾事件可能产生 `unknown`。 [短信状态](../core/src/sms/state.ts) [结果协调](../core/src/sms/results.ts) |
| 设备事件 ACK | Core 在持久化或认可精确重放后，按当前连接返回对应正向 ACK。Android 以同一事件 ID 的正向 ACK 推进本地 outbox。 | 持久化未知时保留原有事件。隔离模式可能阻止队头前进。 [设备连接](../core/src/ws-device/session.ts) [事件投影](../core/src/devices/event-producer.ts) [Android outbox 节流](../android/protocol/src/main/kotlin/io/voipgw/protocol/OutboxPacer.kt) |
| 系统或运营商结果 | `sent`、`failed`、`unknown` 是独立的设备结果。`delivered` 需要独立且可靠的投递证据。 | 当前 Android 回调路径不从系统发送回执推断运营商投递。真实短信、送达和通话需要独立验收。 [Android 回调](../android/app/src/main/kotlin/io/voipgw/gateway/sms/SmsCallbackReceiver.kt) [结果协调](../core/src/sms/results.ts) |

Android 将发送回执绑定到原设备绑定、连接代次、任务和短信分段。全部分段都有一致结果时，才报告 `sent` 或 `failed`。成功与失败分段并存会保留 `unknown/SMS_PARTIAL_SEND`。同一分段的相矛盾回执会报告 `unknown/SMS_CALLBACK_CONFLICT`。Core 保留原始事件，并将已确认的矛盾投影为 `unknown/SMS_RESULT_CONFLICT`，后续普通回执无法覆盖它。迟到回执须与原申领匹配。旧版未携带申领标识的回执留待对账。所有未知结果沿用原任务且不自动重发。[Android 回执判定](../android/app/src/main/kotlin/io/voipgw/gateway/sms/SmsSendEvidence.kt) · [Core 结果对账](../core/src/sms/results.ts)

投递报告默认关闭。用户可在 Android 本机为之后的新任务单独启用；切换不会撤销已登记尝试或触发发送。受支持的显式 `3gpp` 最终状态报告按原绑定、代次、任务、收件地址和分段核对。所有分段必须先有发送确证，随后各自具备独立成功的投递证据才会投影 `delivered`。无效、暂态、不支持、跨段重用或缺失回执都不推定送达；明确未投递也不等于发送失败。 [报告判定](../android/app/src/main/kotlin/io/voipgw/gateway/sms/SmsDeliveryEvidence.kt)

Core 在启动核对和周期维护中处理遗留状态、队列过期、退役 SIM 和管理员更新信号。队列发现与命令 ACK 分开执行。Core 为每张活跃 SIM 读取独立的有序批次，根据各 SIM 的限速等待时间安排设备唤醒。已确认的速率变更唤醒受影响设备。提交成功但读取不到新值时，暂停下发直到取得当前值。提交本身不明确时，暂停下发直到在独占所有权下完成核对并重启。WebSocket 广播与清理持久化标记之间发生故障可能产生重复通知。管理端将通知用于触发读回。 [启动入口](../core/src/main.ts) [速率运行逻辑](../core/src/sms/rate-runtime.ts) [队列仓库](../core/src/sms/queue-repo.ts) [维护通知](../core/src/sms/maintenance-invalidation.ts)

入站短信的历史和通知标记同事务写入；精确重放不生成第二条历史或恢复已清理的标记。独占所有权下的单个 Core 读取已提交的标记及短信历史后先归还连接，再进行管理员鉴权及广播。广播调用返回后仅清理相同事件 ID 与数据库原始微秒时间的标记；找不到原标记时留给下一次发现。清理回执不明时保留不确定性，之后依据数据库读回，可能重复广播。即使没有客户端，广播尝试也可以完成；不代表浏览器收到消息。Web 仅使短信查询失效并通过 REST 读回。停止或启动失败时冻结新尝试，正常停机排空已开始的工作；观察到所有权丢失时不再提交新的发送或清理，不能撤销已经发出的操作。设备持久化 ACK 不等待平台发送，SIM 归属规则不变。独立可选转发意图同事务写入，不从旧历史补排。[入站通知队列](../core/src/sms/incoming-outbox.ts) · [通知消费](../web/src/realtime/admin-socket.ts)

Android 仅为受保护的 `SMS_RECEIVED` 保留可选广播观察：本机接收器墙钟、识别出的 PDU 格式，以及 API 29+ 实际提供且通过检查的订阅和槽位字段。保留原 PDU 时间，不能拿墙钟或当前卡槽确定真实接收时间与卡实例。Core 持久保存已解析字段和精确重放证据，新入站记录的 `sim_id` 仍为 `null`。应先更新 Core 和共享协议，再更新 APK；旧 Core 剔除观察字段后的记录不能假称为新版完整重放。 [归属边界](../core/SMS-INCOMING-ATTRIBUTION.md)

Android 在受保护的 `SMS_RECEIVED` 中仍按同一广播合并分段。SQLite 完成事务后返回确切事件 ID 和当时的绑定 ID；有服务监听时只通知该服务。仅无监听且本机明确为该绑定开启选项、未暂停、接收权限有效时，才可请求一次前台启动。冷启动前写入并读回节流时间；进程内使用单调时钟，重启后参考持久墙钟，回拨时不提前放行。私有服务入口仅接纳 15 秒内的进程内单次凭据，并再次检查设置、权限、原绑定与原队列项。系统拒绝、结果不明或凭据失效时不降级、不重试、不重投该 Intent；队列保持原身份。不是送达证明，不改变正常连线后已有任务的处理。没有跨广播拼接。 [广播接收器](../android/app/src/main/kotlin/io/voipgw/gateway/sms/SmsReceiver.kt) · [唤醒门闩](../android/app/src/main/kotlin/io/voipgw/gateway/sms/InboundSmsWake.kt)

短信会话详情按原设备、SIM（含空值）与对端直接查询，不需要先翻到该会话的列表页；这是带管理员鉴权和 `no-store` 的只读接口。历史展示设备与卡记录、方向和时间，不会借展示字段补出原收件 SIM。回复仍使用现有发送流程和当前设备／卡资格。 [短信历史](../core/src/sms/history.ts)

周期发现每次返回最多 32 台设备，用设备 ID 游标续扫；多读一条作为是否续扫的依据，见底后下一轮回到开头。确认速率前最多暂存 256 个去重的直接唤醒。派发最多并行处理 4 台设备，普通待处理唤醒最多 256 个，溢出的唤醒由后续持久队列扫描或设备事件补回，短信任务本身不被丢弃。已有设备等候且当前轮达到 2 秒时，完成在途步骤后让位，后续轮次按 SIM 游标继续；2 秒不是对认领或 ACK 的硬超时。暂停或停止不再接纳新的普通工作。已接纳的发送及其结果写入需要排空；持久化失败只处理已有尝试，不重发。当前已认证连接插入并提交新的 SIM 快照后，可提前请求队列重新检查；只写入历史的快照也可能发出提示，鉴权、设备在线状态、SIM、速率和原任务仍在派发时重新检查。

通话控制在外部下发前复核管理员会话、设备连线和会话状态。挂断与同一通话的进展协调。Web 通话还受明确的设备验收名单限制，Android 对通话命令返回不支持。 [通话状态机](../core/src/calls/web-calls.ts) [启动与能力设置](../core/src/main.ts) [Android 通话命令](../android/protocol/src/main/kotlin/io/voipgw/protocol/UnsupportedCallCommand.kt)

Core 在获取独占所有权后、监听前，以每事务最多 64 条会话进行重启对账。按不可变 ID 续扫并保留已确认批次，遇到未确认提交则停止启动，不自动重拨或挂断。仅靠 `awaiting_browser` 不足以认定没有拨号：还需原始预约与身份事件、两条未使用的腿、无尝试及无操作证据。缺少证明时保留 `unknown`；未知 Web 会话仍阻止同设备新外拨。浏览器认领在取得锁之后按数据库时钟核验 30 秒有效期。后台任务每次最多检查 16 条过期预约，锁冲突跳过，后续轮转复核；状态、两条腿及事件原子更新，确认提交后才尽力通知。此清理不会发送任何设备或媒体命令。[启动对账](../core/src/calls/reconcile.ts) · [预约回收](../core/src/calls/web-reservations.ts)

自动化测试可显式注入按通话代次运行的内存设备夹具，覆盖过期连接、挂断匹配和媒体开启失败。普通设备模拟器的 Shizuku 状态保持不明。真实 Web 通话仍需要验收名单、实际设备控制和有效的双向音频。[内存通话夹具](../tools/device-simulator/README.md)

### 浏览器通话控制与音频

- 通话详情仅读已保存的摘要与事件页。摘要必须匹配原会话 ID；每条分腿单独展示状态、接通／结束时间和结束原因。事件仅按已返回的确切分腿 ID 链接，同时区分会话事件、未匹配分腿及未知归属。未记录的值不补猜。此页不请求麦克风或发送通话命令。[详情界面](../web/src/features/calls/call-detail.tsx)

- 挂断与本地音频分开。只有发起通话的同一管理员会话能在拨号页操作原通话。此页须读回匹配的会话、设备、SIM 与浏览器腿，再确认挂断；读回超过 5 秒、失效或状态不允许时不发送。DTMF 仍要求处于桥接状态且本地音频可用。Core 继续复核所有者、设备连接与信令状态。[拨号界面](../web/src/features/calls/browser-dialer.tsx) · [Core 控制](../core/src/calls/web-calls.ts)
- 挂断受理或结果未知时，在当前页面运行期间以管理员会话和原通话为范围保留防重记录；同会话切页返回不会补发。超时或离开页面后，迟到的回复不能覆盖本地未知结果。按“刷新通话状态”单独读回；只有持久通话记录才能说明最终状态。本地关闭时不主动发挂断，不把结果写入持久存储；硬刷新或重新登录不会从浏览器恢复控制权。
- 音频鉴权文本先发，之后按每个 652 字节 PCM 消息检查 WebSocket 的 `bufferedAmount`，含仍排队的鉴权数据。加上本帧会超过 4 KiB 时直接丢弃，但推进 uint32 序号；无重放或自动重连。这是浏览器 API 可见的应用字节限制，不含底层缓冲或端到端时延。发出鉴权消息不等于 Core 已确认认证，更不等于双向音频已建立。[音频传输](../web/src/audio/media-transport.ts)

### 媒体接收与断流

Core 按接收端单调时钟计算帧到达后的年龄；待鉴权和待播放的帧超过 300 ms 即丢弃，这不是端到端延迟承诺。5 秒鉴权截止在处理认证结果或消息时直接检查，不依赖超时回调先执行。抖动缓冲最多保留 15 个序号槽，丢弃的样本不会因为重复发送而重新计时。长间隔后用向前推进的序号重新缓冲。已认证且仍获授权的每条通话腿独立检查：接入或最近一次新帧入队满 2 秒后，可记录一次 `media_stalled`，直至下一帧成功入队。日志包含会话 ID、腿 ID 和诊断名，不写媒体内容或凭据。缺帧补静音；断流本身不触发挂断，也不证明通话已经结束或真机双向音频已经验收。[传输](../core/src/media/transport.ts) · [缓冲](../core/src/media/jitter.ts) · [协调](../core/src/calls/web-calls.ts)

### 设备健康与运维告警

Core 在现有单实例定时任务中扫描四类设备告警。只有曾联系过且已经超时的设备会触发离线告警。Shizuku 不可用和 SIM 锁定或缺失需要持续 60 秒的有效采样。缺少权限告警需要明确的短信权限拒绝。SIM 清单不可观测时，Android 仍可上报独立的短信权限，空清单保持非权威。过期或不明证据保留既有告警状态。确认告警保留历史，同一次故障期间继续抑制重复提示。观察到恢复后，新的故障才会再次提示。Core 在事务确认后推送变化，Web 告警列表每 30 秒回读当前页。[健康告警](../core/src/devices/health-alerts.ts) · [Web 告警列表](../web/src/features/records/records.tsx)

| 运维告警 | 触发与恢复 |
| --- | --- |
| 渠道不可用 | 先前确认登录的渠道，经当前适配器报告离线、退出或封禁，或检测到意外断开。当上次 Core 异常中止而仍留下已登录状态时，启动核对也可打开告警。新连接初始化和正常关闭本身不视为掉线。后续核验登录后关闭故障。 [渠道状态](../core/src/channels/repo.ts) |
| 通话失败或结果未知 | 定时单独读取已提交的通话结果，每个会话最多一条。接受明确失败或未知状态、以网络错误终止，以及实际蜂窝腿证据支持的未知结束。正常挂断、不接听和未执行的重启补偿不触发。确认后保持历史。 [通话告警](../core/src/calls/failure-alerts.ts) |
| 协议不兼容 | 只记录可识别的版本不兼容握手，并复核启用设备和原凭据。有界诊断不参与连接准入。后续在当前连接发送兼容应答后才可解除；该应答是本机发送证据，不是远端回执。 [协议告警](../core/src/devices/protocol-alerts.ts) |
| 自启失败 | 受信回环上报经设备映射和型号复核后，累计三次合格的失败。储存窗口 30 秒，短于 5 秒的失败间隔视为疑似重复；新序列或过期会重置计数。明确启动或已运行会解除，不改变 APK Binder 或媒体能力。因报文没有观察 ID 和源时间，无法排除延迟重放。 [自启上报](../core/src/devices/shizuku-report.ts) |

告警页每次只读取和刷新当前页（默认 50 条），仪表盘只读最新 5 条开放告警。游标使用数据库的微秒时间和记录 ID，并绑定所选状态。游标不提供历史快照；回到最新页可查看游标之前出现的新告警。旧客户端未传 `limit` 和 `cursor` 时仍读取全部匹配告警。升级时先部署支持分页的 Core，再切换 Web；新 Web 不会退回整表读取。分页限制返回记录数，不代表已对大表查询计划做过实库验收。确认操作在一个事务内复核原管理员会话、将开放告警改为已确认并记录审计。确认不等于恢复；收到 `TIMEOUT_UNKNOWN` 时先读回告警和操作日志。 [告警仓库](../core/src/alerts/admin-repo.ts)

导航中的告警徽标读取独立的 `GET /api/alerts/open-count`，不读取告警明细或累加推送事件。该端点带管理员鉴权和 `no-store`，在查询后以同一令牌和管理员复核；SQL 最多计入 100 条开放记录，只返回 `{ data: { count, overflow } }`（`count` 为 0–99；100 条及以上返回 `99/true`）。前端按原会话和当前管理 WebSocket 代次隔离，约每 30 秒只读刷新；告警事件只使读取失效。已确认零显示 `0`；断线、失效、读取失败或响应不合规显示 `—`，无新鲜证据不沿用旧数值。它是最近读回的开放数量，不是未读、故障恢复或当前精确总数。旧 Core 缺接口时不回退到历史列表。 [摘要接口](../core/src/http/operations.ts) · [导航徽标](../web/src/app/layout/alert-nav-indicator.tsx)

管理端告警状态和最佳努力通知保持原边界。新增的 Telegram 通知是独立、默认关闭的持久路径：每条入站短信一条意图；告警按原事件和提醒序号持久去重。正确范围是固定的 Telegram 账号和原配对，不引用未归属的旧配对。短信授权版本、设备状态和 PDU 时效在本地 IPC 写入前复核；告警用原配对后的开放 episode 与数据库间隔判定。先提交申领，仅发送一次，数据库锁不等待远端 ACK。平台及时正向 ACK 才记为 `accepted`，并为告警更新 `pushed_at`；缺失或不确定结果不重排，也不触发提醒。QQ 投递与实际 PostgreSQL／平台验收仍缺。[投递队列](../core/src/channels/telegram-notifications.ts) · [迁移 0028](../core/migrations/0028_telegram_notifications.sql)

### 管理端连接恢复

后台顶栏与账户设置在当前标签页共享一个语言写入门闩。仅收到原会话请求的有效 `200` 和可识别语言才应用；退出或换会话后不采纳旧响应。结果不明确时保留当前语言，停止此会话后续写入，不自动重试；退出后重新登录，从登录响应查看服务器记录。不保证多标签页串行，也不能取消已提交的服务器操作。[语言写回](../web/src/app/session-locale.ts)

普通及条件设置写入、来电平台选择在事务内复核当前管理员会话，并把变更和审计一起提交；审计记录操作者及经过校验的字段名，不保存设置前后值或令牌。其他未迁移的写入仍使用其原审计路径。 [设置事务](../core/src/settings/repo.ts)

基本与更多设置复用同一管理员会话的写入状态。先检查 `PUT /api/settings/conditional` 的成功响应是否含本次提交的确切值，再以新的 `no-store` GET 核对；两者都匹配才显示「已保存」。确认提交而后续读回不同时只报告当前值不符，保留草稿冲突处理，不推断其他操作者，也不自动重送。读回失败仅可重读；提交不明或已提交但后续效果不明时保留相应结果，不通过新 GET 假称原未知提交已确认。退出、换会话或过期后不接纳旧反馈。 [设置读回](../web/src/features/settings/settings-refresh.ts)

设备通用 PATCH 含 `name` 时及 `/api/devices/:id/name` 条件改名，均沿用原管理员会话，在设备行锁后复核其权限。写入与单条 `device.update` 审计同事务；审计包含操作者、目标、原有 IP 元数据和已校验字段名，不保存新旧名称、号码、令牌或字段值。审计写入失败不提交设备改名；确定未写的混合改名／停用不触发连接清理，提交不明确仍按原停用围栏核对。通用 PATCH 不含名称时保留原有审计路径。 [改名事务](../core/src/devices/admin-repo.ts) · [连接清理](../core/src/devices/admin-operations.ts)

SIM 手工号码（普通和条件两路）及标记已核对，在当前 SIM 行锁下复核原管理员会话，并把操作和一条审计记录一起提交。审计仅含操作者、目标、请求 IP 和白名单字段名，不含号码、前后值或令牌；不再由响应钩子重复写。条件冲突或明确未写不生成成功审计。SIM 复核完成事务后仍单独读回；即使读回失败或提交结果不明，也不应把 HTTP 错误当成未写证明。先查同一 SIM 与审计，不自动重送。 [SIM 管理仓库](../core/src/devices/sim-repo.ts)

管理端 `DELETE /api/devices/:id` 沿用绑定码、设备、凭据和默认设置的锁序，随后复核原管理员会话及其有效期，提交前再检查 Core 写入所有权。撤销设备与凭据、清除指向该设备的默认设置，以及一条 `device.revoke` 审计同事务提交。审计只含设备 ID、操作者和请求 IP，不含令牌或设备资料；不走响应后审计。确认目标不存在、授权失效或事务回滚时不关闭连接。查到已撤销的同一设备可清理残余连接，但不会再次写入审计。提交不明时围住原设备的会话和媒体，不重放事务。若提交或清理未获确认，返回 `503 TIMEOUT_UNKNOWN`。同进程中已知的清理失败不能靠再查到已撤销行变成成功。绑定码取消仍使用其原路径。Web 在已加载的管理台内按原设备和登录会话保留未确认标记，切页返回不会再次提交；不跨标签页或整页重载，重载不能判定原结果。 [撤销事务](../core/src/devices/device-revocation.ts) · [前端未确认状态](../web/src/features/devices/use-device-revocation.ts)

Core 从接管 `/ws/admin` 的 WebSocket 起，在单调时钟上确定固定 5 秒首条鉴权窗口；新消息接纳、出队、发起令牌核验前和查询返回均复核截止。达到截止仍未通过首条鉴权就按 `4401` 分离并请求关闭，不注册管理订阅，也不处理之后的排队心跳。截止前凭据或鉴权帧校验未通过仍是 `4403`，内部或解析异常走 `1011`；先观察到的撤权或断线不会被迟到的查询结果覆盖。关停立即冻结新接入和新消息，截止仍生效，但不会取消已经接纳的查询，仍须排空；及时通过首条鉴权后，已接纳的 `ping` 仍重新验证会话。5 秒不是关停用时上限，也不是令牌有效期。[Core 管理会话](../core/src/ws-admin/session.ts)

当前管理员会话为每次连接分别等待 WebSocket 打开和首个 `pong`，各 10 秒；打开后先发鉴权帧，再发 `ping`。首个及时应答前不显示已连接，也不消费业务提示。就绪后每 25 秒检查是否可以发心跳，最多一个 `ping` 等待应答。只有存在未应答的 `ping` 时接纳的 `pong` 才续期 60 秒有效窗口。打开和消息处理也按单调时钟复核截止，不依赖计时器准时执行。超时、错误或发送失败先注销本地连接、清理计时器，再尝试关闭底层连接；不等待 `close` 回调才重连。重连受会话版本和连接身份约束，等待 1、2、4、8、16、30 秒（封顶），及时收到首个应答才清零。恢复只请求一次查询缓存失效；刷新失败不代表连接断开，连接成功也不保证数据已刷新。不自动重新发起写入。旧连接的登录提示作废；在途或结果未知的操作保留原身份，按原操作核对。浏览器冻结期间不保证计时回调准时执行或唤醒系统。[管理连接](../web/src/realtime/admin-socket.ts)

### 平台适配器握手和通知

渠道 `GET /api/channels` 新增仅含枚举的 `featureReadback`。IPC 可达、账号、原配对、配对码签发、短信指令、转发及告警分别读回；短信和告警按对应配对、授权版本或间隔配置判断前提。断线和读取途中保留未知。`local_ready` 只表示本地前提，不表示已入队、发送、收到或已读。不是授权来源；QQ 和语音限制不变。[渠道投影](../core/src/channels/feature-readback.ts)

Telegram 文本配对默认关闭。只有私有配置明确启用适配器和 `text_enabled`、Linux 私有同用户 IPC、已保存的持久会话与当前配置的账号一致、且适配器报告 `scopedText: 1` 时，后台才允许签发。单纯连上 IPC 或显示「已登录」不授予文本能力。只接纳账号本人收到的非转发私聊配对命令；配对本身不开放通用消息、短信发送、告警转发或语音。 管理员显式签发 8 位、五分钟有效的一次性码；Core 复核管理员会话并在签发事务中记录审计，不记录明文码。Telegram 用户在与桥账号的私聊中发送配对码或 `绑定` 加配对码。新配对记录绑定该桥账号；兑换、结果去重、替换绑定及三语答复任务同事务提交。完全匹配的重放不会再兑换或入队；归属不明的旧记录不接管。答复先持久申领再发送，ACK 匹配原命令但不代表用户阅读；丢失回应或中断后保留未知，不回队重发。 [配对存储](../core/src/channels/telegram-pairing-store.ts) · [账号作用域迁移](../core/migrations/0026_telegram_text_pairing.sql)

#### Telegram 私聊短信指令

私有配置的 `sms_commands_enabled=true` 与当前适配器报告的 `scopedSmsCommands: 1` 都是必要条件，沿用配对所需的固定 Linux 会话。仅接受非转发私聊中可核对的人类发送者与当前有效配对。新指令须晚于配对记录所在秒，并通过 Core 的过去 10 分钟／未来 30 秒窗口。精确消息重放不新增任务；原配对不会因重新配对而转移授权。事务解析目的号码和发送 SIM 后，原消息、任务、指令记录及首条答复意图同事务落库；不合规、非配对文本不入队。派发前复核当前桥账号、原配对、原设备、SIM 和原申领；解绑能阻止未发任务，但不能撤回已经交给设备的指令。复用现有队列、同 SIM 限速和结果对账。

答复含请求编号，不回显正文或电话号码。后台指令列表读回原 SMS 任务状态；三语反馈从持久任务状态生成，不把设备 ACK 当作已发送，不把已发送当作已送达。仅在当前配对下发答复，未知不重发。 [指令事务](../core/src/channels/telegram-sms-command.ts) · [发送授权](../core/src/sms/telegram-command-authority.ts) · [答复队列](../core/src/channels/telegram-sms-feedback.ts)

管理员可分页只读既有配对历史，生产路由在返回前重新核对同一管理员会话。游标保留数据库时间精度，不能跨平台复用；页面区分撤销与未撤销。该路径不签发、兑换或改变配对，不开放平台消息。 [配对历史路由](../core/src/channels/routes.ts) · 历史后台路径 `web/src/features/channels/pairing-history.tsx`（已移除）

- 当前 IPC 连接依次处理 `adapter.hello`、`capabilities`、`account.state`。初始能力仅暂存在 Core；首条账号状态与有效登录能力、既有登录观察标记及适用的渠道告警在同一行锁事务中写入，确认提交后才给最终状态正向 ACK。持久渠道能力仍只保留有效登录位；可选文本配对另行绑定当前 IPC 和固定的 Telegram 账号。通用收发、语音及并发通话仍关闭。启动、替换和断开仍按原规则区分重置与已观测掉线。Core 的 IPC 就绪不代表已登录或账号身份已验证。[渠道存储](../core/src/channels/repo.ts) · [连接管理](../core/src/channels/adapter-manager.ts)
- 写入复核进程所有权和当前连接，提交命令发出前再检查一次。检查不能撤销已经发出的数据库提交；结果不明或清理失败仍作为失败或未知交由原有逻辑处理，不自动重发账号控制请求。
- 管理广播独立于报告处理：每平台一个在途通知任务，频道、告警、登录步骤各一个最新提示槽。提示可能合并或丢失，旧连接或已失效的挑战不会在发送前仍通过校验。关停冻结新通知并等待已开始的任务。通过管理接口重新读取状态和操作记录；错过的步骤可手动只读恢复。[运行时](../core/src/channels/adapter-runtime.ts) · [恢复边界](platform-login-recovery.md)

- 错过提示时，Web 提供明确的只读操作。Core 只在没有本地操作与读回重叠、没有持久阻断记录、原管理员会话复核通过且挑战仍一致时返回当前步骤。空值不表示登录结果。Web 在当前管理会话、连接与平台观测仍有效时采用结果，读回和提示更换均清空输入。提交必须带 Core 生成的原挑战 ID；同名新提示、连接更换或已有发送会让旧标识失效。此标识只在 Core 与管理端内存传递，不进入适配器 IPC，不是账号控制命令的幂等键或管理员凭据。
- 账号命令从获准的本地 IPC 写入开始计时：10 秒截止前接纳正常 ACK；达到截止后最多再保留 30 秒存证窗口，起点包含、终点不包含。两段共用单调时钟；回调提前只安排剩余时间，延迟也不移后截止。断开或换代丢弃尚未接纳的证据，已接纳的存证写入仍会排空。匹配的迟到正 ACK 只绑定原平台与持久操作，不改变原 HTTP 504，也不自动释放；首个匹配的迟到负 ACK 消耗机会但不存证。 [适配器会话](../core/src/channels/adapter-manager.ts) · [恢复边界](platform-login-recovery.md)
- 反向的适配器上报（如 `adapter.hello`、`capabilities` 和 `account.state`）有独立的本地 10 秒单调窗口。只结算当前 IPC 连接上、按原上报 ID 匹配且处理时尚未截止的 ACK；不采信报文时间，也不会因超时自动重放。Telegram 的 `drain()` 和 ACK 必须都在原窗口内完成，不能因背压追加新窗口。已观察到的连接关闭或启动取消会清理本地等待，但不能证明已写入的上报未被 Core 处理。 [QQ 客户端](../adapters/qq/src/main.mjs) · [Telegram 客户端](../adapters/telegram/src/voipgw_tg/client.py)

### 异常短信托管

`VOIPGW_SMS_CUSTODY_MODE` 默认 `disabled`。在任何托管模式下，正常短信仍走正常入库路径。下表只描述可被识别和保留的异常事件。

| 模式 | Core 处理异常事件 | 设备队头 |
| --- | --- | --- |
| `disabled` | 记录阻塞，保留正常数据边界。 | 无正向事件 ACK，保持待处理。 |
| `retain` | 持久化隔离记录、关联事件标记和告警。 | 无正向事件 ACK，继续保有原始事件。 |
| `acknowledge` | 托管相关证据完整且提交确认后，可正向确认该隔离事件及其精确重放。 | 匹配 ACK 可推进队头。数据仍在隔离区。 |

`retain` / `acknowledge` 需要配置现有 `VOIPGW_SMS_CUSTODY_ADMIN_ID`，启动时检查主库、数据库持久化配置、迁移、表和权限。托管事务显式请求同步提交。托管运维接口配置管理员 ID 后启用。仅指定管理员可用 `GET /api/admin/sms-quarantine` 读取元数据，或用 `GET /api/admin/sms-quarantine/:id/export` 审计并导出单条记录。完整性错误保留待核对状态。消息、识别符和导出文件需要受控存储。 [入站短信](../core/src/devices/inbound-sms.ts) 历史托管路径 `core/src/db/sms-quarantine-custody.ts` / `core/src/http/sms-quarantine-inventory.ts`（已移除）

### 迁移和运行拓扑

- Core 启动先通过一条独立、直连 PostgreSQL 会话获取独占 advisory lock，然后运行迁移和协调，最后监听。每个数据库运行一个 Core。不使用事务池代理、多副本 Core 或自动故障接管。锁丢失会启动停止流程。换进程前核对源进程与数据库会话已停止，尤其在失败退出或提交不明确时。 [所有权](../core/src/db/ownership.ts) [启动入口](../core/src/main.ts)
- 0.1.1 的迁移总数为 **38**，增量为 [0037 当前健康](<../core/migrations/0037_channel_business_health.sql>)与 [0038 原收信固定结果](<../core/migrations/0038_sms_forward_results.sql>)，不回填旧 NULL 或自动补发。SQL 文档和脚本使用四位版本号。迁移器按名字排序，用 `schema_migration` 记录已应用版本。每个 SQL 文件和它的版本记录一起提交。与本文相关的有 `0015` 正负 ACK 证据、`0016` 短信管理员 outbox、`0019` 调度尝试、`0021` 维护失效通知、`0023` 入站短信托管、`0024` 绑定重放与撤销控制、`0025` 默认引用、能力时效和运营分页索引、`0026` Telegram 文本配对、`0027` Telegram 短信指令与答复队列及 `0028` Telegram 通知和短信授权版本。 [迁移器](../core/src/db/migrate.ts) [迁移目录](../core/migrations/)
- Android 的 SQLite v4 保存身份和队列围栏。v5 加入 v2 待确认字段，v6 新增退役回执；独立命令账本 v5 按绑定保存配置，不回填旧配置。旧凭据、旧的未归属事件、损坏或未能安全恢复的绑定保留以供核对。按真实升级来源验证迁移与读回。 [绑定与 outbox](../android/app/src/main/kotlin/io/voipgw/gateway/core/Outbox.kt) [SQLite 迁移夹具](../android/app/src/test/test_binding_fence_sqlite.py)

合成演示运行本机内存 API 和实际 Web 构建。录屏展示管理界面和模拟结果。 [演示](../README.md#development)

## English

### v0.1.5 current production and observation clocks

v0.1.5 fixes stale probe/required-permission projections caused by a slightly fast device clock. At most5s skew clamps projection time only, retaining raw device times, permission arrays, ordering and first-wins ties; large-future timestamps, duplicates and delay never launder freshness or replay SMS. Core1734 passed/9 conditional skips; Web428, Protocol43, QQ/demo148, real-PG clock matrices/fresh/upgrade, native Linux/Windows61 each and Linux business38 passed. Official Android0.1.5/code9 passed177 tests and Lint0errors/51warnings with the original signer; version metadata only. The phone remains on the approved same-signer debug repair0.1.4/code8; no further phone update or real SMS probe occurred. [Acceptance](<RELEASE-0.1.5.md>) · [Incident](<incidents/20261205-probe-clock-skew.md>).

- New snapshots alone project current state. The earlier of ingress time and original first receipt bounds positive skew; SQL retains receipt microseconds. Raw payload/device_ts/probedAt are untouched, and observed_at never exceeds received_at.
- Original probe time must advance; a later original FAIL at equal normalized time can update, while equal raw time remains first-wins. Permission arrays project independently of the legacy SIM gate; out-of-bound snapshots cannot block a new denial.

### v0.1.4 historical service-SMS baseline

v0.1.4 fixes missing MIUI service-SMS prerequisite checks and QQ health-observation races during first forwarding of new SMS; old OTPs are never resent. Actual Node 22.23.5: Core 1718 passed / 8 conditional skips; Web 428, Protocol 43 and QQ + demo 148 passed. Final Linux / Windows binaries passed 61 native checks each; the same Linux binary passed 38 synthetic business checks, and PostgreSQL 42-migration fresh install / upgrade passed. Official Android 0.1.4 / code8 passed 177 tests, Lint (0 errors / 51 warnings), original-certificate signing and version verification. Production mail revision4, pairing and business records remain; the phone still runs old debug code3, and future natural service-SMS end-to-end delivery remains unverified. See [incident](<incidents/20261205-sms-receive-forwarding.md>) and [acceptance](<RELEASE-0.1.4.md>).

- Only verified MIUI mapping enables targeted service-SMS remediation. Effective access is not historical-broadcast or future-message evidence. No READ_SMS, default role or inbox backfill.
- Ordinary same-identity reports do not advance QQ authority. Only this new SMS may wait boundedly for in-flight reports; no health wait under SQL locks. Original pair / policy / device are revalidated after waiting; replies without explicit revalidation remain conservatively rejected.

### v0.1.3 current implementation

After confirmed QQ authentication failure, SIP2IM automatically retires the invalid session and rebuilds the public NapCat worker to display a fresh QR. No manual logout or unpairing is required; pairing, account, session and business data remain. The user only scans and confirms. Each confirmed failure gets one automatic rebuild; API ACK is not login. Migration [0042](<../core/migrations/0042_qq_auto_recovery.sql>) stores one fixed current failure marker. Under exclusive ownership, startup retires and audits exact old QQ controls before listeners open; retired_unknown preserves original uncertainty. A claim proven locally unsent can be cleared only for the original account / failure / claim; uncertain handoff is never repeated. The private identity cache stores accountId only, not tickets or login proof. Enabled mail revision3 remains; APK code7 changes metadata only.

A fresh worker must report waiting_qrcode, isLogin=false, isOffline=false, coreReady=false, qrLoginAccepted=false and a changed QR URL. After scanning, same-account ready / coreReady=true, a changed authEpoch and the original recovery operation / connection are required. [Acceptance](<RELEASE-0.1.3.md>) · [Notes](<RELEASE-NOTES-0.1.3.md>).

### Unreleased · SMTP / POP3 email extension (repository and isolated native acceptance completed)

The [frozen design](<design/20261203-邮件SMTP-POP3短信与告警扩展方案.md>) and [bilingual operating / API guide](<EMAIL.md>) define this source implementation. The [separate acceptance ledger](<EMAIL-ACCEPTANCE.md>) leaves final test / real local-PG / build / review evidence for the integrating owner. Historical v0.1.1 figures below do not verify email. No release bump / asset replacement, production deployment, real mailbox / mail / SMS / call action or phone change is claimed. The security-options question received no reply; silence is not consent. The capability is provided strictly safe by default, with all three features and the master gate off.

#### Independent API, secrets and generations

- Email is a text-only `/email` / `/api/email` channel, not a QQ/TG voice enum, incoming-call radio target or Android protocol change. `enabled/smsForwardEnabled/smsCommandsEnabled/alertsEnabled` all default false. [Types / defaults](<../core/src/email/types.ts>) · [Web page](<../web/src/features/email/email.tsx>) · [SPA routing](<../core/src/http/static-web.ts>)
- Admin GET/PUT and check/command routes use strict schemas, no-store and original-session checks. [Email-specific authentication](<../core/src/email/auth.ts>) samples time after awaited SQL; saving locks / rechecks the original admin session in the transaction. [Routes](<../core/src/email/routes.ts>)
- Dedicated current configuration never uses generic settings. GET exposes only `smtpPasswordSet/pop3PasswordSet/commandKeySet`; blank Web replacement keeps, explicit clear sends null. API omission keeps, nonempty replaces, null clears, empty string is invalid. CAS requires complete config plus `expectedRevision`; read back / reconcile 409, never auto-resubmit. 503 `EMAIL_CONFIG_UNKNOWN` does not prove no write. [Store](<../core/src/email/config.ts>) · [Web secret / draft model](<../web/src/features/email/model.ts>)
- Every successful save, even identical values, increments revision, changes epoch / keyId and resets baseline. Save start fences old captures / aborts sockets; old results cannot publish new health or inherit recipients. Uncertain commit / release fences the process pending investigation / controlled restart. Original queue logic retires old email-origin queued tasks without retargeting. Save sends no test mail, but explicit enablement allows later business work.

| Endpoint | Current success / side-effect boundary |
| --- | --- |
| `GET /api/email` | `{data:EmailReadback}`: schemaVersion 1, revision / scope, public config, secret booleans, separate SMTP / POP3 / mailbox observations, fixed delivery unobserved |
| `PUT /api/email` | `{expectedRevision,config,secrets?}` → full readback; CAS / new epoch, no test mail |
| `POST /api/email/check` | `{expectedRevision}` → **full EmailReadback**; SMTP EHLO/TLS/AUTH/QUIT, POP3 CAPA/TLS/USER/PASS/UIDL/LIST/QUIT only, no DATA / RETR / DELE / baseline / SMS |
| `POST /api/email/command` | `{deviceId,simId,to,body,requestId?,expiresInSec?}` → requestId/expiresAt/to/subject/body; signed text only, no reservation / enqueue / send |

#### Transport, commands and original-record state

- Native net/tls clients require chain / hostname-validated TLS≥1.2 or mandatory STARTTLS / POP3 STLS before authentication, no plain / downgrade / production certificate bypass. AUTH PLAIN / LOGIN name mechanisms inside TLS. Mail TLS does not change admin HTTP / SIP / SMPP. Each wire operation has a total 15-second monotonic deadline, no implicit resend. [Wire](<../core/src/email/wire.ts>) · [SMTP](<../core/src/email/smtp.ts>) · [POP3](<../core/src/email/pop3.ts>)
- From is a filter, not authentication. The admin generator produces three-line HMAC-SHA256 bound to installation / epoch / keyId / request UUID / time / explicit device / SIM / normalized target / exact body. Lifetime 60–600 seconds (default 300), 30-second future tolerance, issued at / after baseline. CN/HK E.164 only, no short / emergency codes; body≤1000 UTF-16 units, valid Unicode, no NUL. MIME accepts one bounded plain UTF-8 / ASCII part, no HTML / attachments / forwarding / automatic mail. Keys are not exported; no standalone CLI is implemented. [Command](<../core/src/email/command.ts>) · [MIME](<../core/src/email/mime.ts>)
- POP3 requires full matching UIDL / LIST, maximum 2048 mail / 128 KiB each / 16 new per poll, no DELE/RSET or truncation / LRU. First successful poll after every save only baselines, no old RETR; generator requires ready baseline. UUID / payload hash deduplication is atomic on original SMS / task. Only the existing dispatcher sends, with final config / ownership / device / SIM / expiry checks, no SQL lock waiting for device ACK and no unknown retry. [Repo](<../core/src/email/repo.ts>) · [Runtime](<../core/src/email/runtime.ts>) · [Final SMS authority](<../core/src/email/dispatch-authority.ts>)
- Only new SMS ingress captures an email scope, subject to shared `sms_forward` and device eligibility. A durable one-way original-row handoff precedes SMTP body / dot; final 250 is accepted, not delivered; rejection never retries and uncertain handoff remains unknown. Startup settles prepared→suppressed / handoff→unknown, never resumes mail. Public `forwarding.email` stays separate from legacy NULL / unobserved; no old-SMS intent backfill. [Ingress](<../core/src/devices/inbound-sms.ts>) · [SMS readback](<../core/src/sms/history.ts>)
- Only new open alert INSERT captures an intent, independently of admin WS. Only still-open, same-scope, prior-accepted episodes remind; unknown/rejected/suppressed/ack/resolved stop. Fixed content omits raw detail / tokens / SMS body and no recursive mail-error alerts exist. [0040](<../core/migrations/0040_email_alert_current.sql>) · [Public alert result](<../core/src/alerts/admin-repo.ts>)
- D08 adds only singleton current config / health / mailbox, one original-SMS `email_forward_result`, original-task deduplication and one current-alert `email_result`: no mail archive, inbox / delivery history, body copy or log. [0039](<../core/migrations/0039_email_current_state.sql>) / [0040](<../core/migrations/0040_email_alert_current.sql>) are additive source migrations over 38 (target 40), not changed published v0.1.1 assets. Shutdown stops admission / aborts, drains accepted SQL / original settlements, then releases pool / ownership. [Main wiring](<../core/src/main.ts>)

### 0.1.1 business-health closure (integration pending)

This section describes the 0.1.1 repair boundary. Confirmed actual Node 22.23.5, two real-PG integrations, 54 checks per final native binary and 38 checks on the same Linux binary are recorded in [acceptance](<RELEASE-0.1.1.md>). Final Web passed 49 files / 339 cases, exit 0, with types and four-language checks passing; APK, archives and publication remain pending. The original [health assessment](<design/20261202-业务健康检查评估与更新方案.md>) describes the pre-fix baseline and recommendations, not current acceptance; the management field is `businessHealth`, not the proposed `healthV1`. [v0.1.0 acceptance](<RELEASE-0.1.0.md>) and assets remain historical and are not overwritten.

#### Layered APIs and common projection

| Endpoint | Current boundary |
| --- | --- |
| `GET /api/health` | Keeps legacy `ok/db/adapters`; `ok` is DB-only and adapter online is IPC-only. `X-SIP2IM-Health-Scope: legacy-db-ipc`; not all-business health or monitoring |
| `GET /livez` | Process response while not stopped; only `ok/scope:process`, no account details |
| `GET /readyz` | Core DB readability, exclusive ownership and shutdown admission; `200` ready, otherwise `503`; optional-platform failure does not change this scope |
| `GET /api/channels` | Admin authorization before / after observation, `no-store`, each channel has `businessHealth.schemaVersion=1` |
| `GET /api/business-health` | Same authorization / cache boundary and `data.schemaVersion=1`; aggregates the same `listChannels()`, not another all-green calculation |

See [HTTP routes](<../core/src/http/server.ts>), [Core wiring](<../core/src/main.ts>), [channel readback](<../core/src/channels/feature-readback.ts>) and [business projection](<../core/src/channels/business-health.ts>). It separates adapter transport, account report / authentication, SMS forwarding / commands, evidence source / time / staleness, fixed `delivery:unobserved` and recommended action. Disabled is disabled; an enabled legacy QQ adapter lacking evidence is unknown / LEGACY_UNVERIFIED. The previous `featureReadback.local_ready` is local prerequisites only. HTTP `200`, IPC ACK, online, pairing and policy do not establish delivery or voice. Generic text acceptance is not operational evidence for an SMS-specific lane.

Web header, banner, dashboard and channel cards share [one reader and semantic projection](<../web/src/api/business-health.ts>). Known authentication failure survives stale / disconnected reads and is marked stale, not hidden. Session / connection generation rejects late data; four languages and Graphite light / dark / mobile retain the same semantics. UI readback is not handoff authorization.

#### w21, durable blocking and trusted recovery

QQ normalization keeps only bounded safe fields and distinguishes error class, evidence stage and dispatch. `QQ_AUTH_REQUIRED` needs the bounded EventRet envelope’s `kernelResult=-10003` and matching w21 authentication semantics, not an arbitrary substring. Local HTTP `401/403` is API credentials; unrecognized retcodes, transport / truncated / protocol results remain unknown. [Normalization](<../adapters/qq/src/business-result.mjs>) · [NapCat backend](<../adapters/qq/src/napcat-backend.mjs>)

0037 stores fixed current state on each existing channel row: account scope, authentication epoch / revision, confirmed latch, bounded evidence and one recovery operation, not a health log. Confirmed failure immediately fences new outbound actions; ownership, original connection / account / epoch and compare-and-set protect persistence. Old success, online, IPC / Core / adapter restart, disable / enable, TTL, login / start ACK and alert acknowledgement cannot clear a confirmed same-account latch. Uncertain commit / release fences handoff and is never claimed durably written. [Health store](<../core/src/channels/business-health.ts>) · [0037](<../core/migrations/0037_channel_business_health.sql>)

Recovery starts once automatically for confirmed failure, or explicitly and binds the original operation, current instance / connection, same account, authentication revision and deadline. A fresh public-QR flow must observe logged-out → logged-in and a new matching authEpoch without a newer failure before retiring the latch into needs_revalidation. QR creation, cached online and account.login ACK only start a flow. Old socket / operation results cannot publish on a replacement connection. Only later normal correlated business acceptance adds recent evidence; no periodic real-message probe, automated scan confirmation, private-client injection or old-message resend. [Connection fence](<../adapters/qq/src/main.mjs>) · [QR flow](<../adapters/qq/src/napcat-login.mjs>) · [Core correlation](<../core/src/channels/adapter-manager.ts>)

#### Original-SMS results and no resend

0038 adds two fixed optional JSON projections, `qq_forward_result` and `telegram_forward_result`, on the original received `sms_message`. No delivery history, body copy or attempt array is added. **Legacy NULL = not_observed, not pending**; migration never backfills intents or discovers old SMS for resending. Only a new receive transaction prepares an intent under the explicit current policy; device event ACK does not wait for platform send. Immediately before handoff, account, pairing, policy, device and ownership are rechecked; the one-way marker must be confirmed committed before at most one action. No SQL lock spans the remote ACK. Unknown and generic legacy NACK do not prove no dispatch; results have `noRetry:true`. [0038](<../core/migrations/0038_sms_forward_results.sql>) · [Fixed projection](<../core/src/channels/sms-forward-results.ts>) · [QQ path](<../core/src/channels/qq-text.ts>)

QQ startup closes existing prepared / handoff work as suppressed / unknown, never continues or requeues it. Telegram projects the existing path’s one-shot outcome to the original row without discovering / creating notifications for old NULL rows. UI separates QQ / TG unobserved, suppressed, rejected, unknown and upstream accepted (delivery unconfirmed). Improved health never turns old rejected / unknown / suppressed into pending. This is a repository repair, **not proof of a recovered real QQ account or production service**. Live recovery needs separate operational authorization; tests and screenshots use synthetic data.

### First-run setup and native 0.1.0 release (historical foundation)

The [serve](../core/src/serve.ts) → [launch](../core/src/launch.ts) wrapper preserves normal main startup and runs only bootstrap routes when genuinely unconfigured. File locks, installation IDs, database ownership and administrator transaction checks fence initialization; failures never authorize blind reinstall. Native packages embed Web/migrations. See [release acceptance](RELEASE-0.1.0.md) and the [installation guide](INSTALL.md).


> Since 2026-11-30, per D08 only incoming, outgoing, call, received-SMS and sent-SMS records are kept. Operation audit has been removed (migration 0029); paragraphs below that mention audit describe the previous implementation. Removal of other history follows plan 22, I1.

### Components and data flow

| Component | Responsibility and transport boundary |
| --- | --- |
| Android `app` and `protocol` | SQLite stores binding, command, SMS task and event data. The foreground service sends status, heartbeats and events over `/ws/device`. [Binding and outbox](../android/app/src/main/kotlin/io/voipgw/gateway/core/Outbox.kt) |
| Core | Fastify management/device APIs, WebSockets, PostgreSQL persistence, device and SMS scheduling, call coordination and adapter IPC. `/ws/admin` sends update notifications. [Startup](../core/src/main.ts) |
| Web | React administration console with dashboard, devices, SMS, calls, channels, settings and operations records. The UI reads authoritative state through the API. [Web routes](../web/src/app/router.tsx) |
| QQ / Telegram | Adapters connect to Core through local IPC. QQ / Telegram offer separate optional account, text and voice paths, disabled by default. Current eligibility and evidence follow the 0.1.1 section and source; older Foundation disabled-capability descriptions are historical. [QQ](../adapters/qq/README.md) · [Telegram](../adapters/telegram/README.md) · [Core capability gate](../core/src/channels/adapter-runtime.ts) |
| Protocol and tools | TypeScript and Kotlin protocol modules, shared fixtures and synthetic device tooling. The device simulator is a protocol test client and runs without an Android emulator. [TS protocol](../packages/protocol/package.json) [Kotlin build](../android/build.gradle.kts) [Device simulator](../tools/device-simulator/README.md) |

### v2 binding and device ownership

- Local retirement rechecks the exact row selected for confirmation under the original-attempt serialization guard. SQLite writes a credential-free receipt and clears the active row atomically; success requires both readbacks. An uncertain write fences this process from starting or binding again. Old queues retain their ownership, and binding-scoped configuration and typed acknowledgements cannot initialize the replacement. Old starts, redelivery, reconnect and connection observations do not transfer. [Fence](../android/app/src/main/kotlin/io/voipgw/gateway/core/BindingFence.kt) · [Local store](../android/app/src/main/kotlin/io/voipgw/gateway/core/Credentials.kt)

- The administrator can issue a six-digit code valid for ten minutes, its expiry, a QR payload and a separate `recordId` through `POST /api/devices/binding-codes/v2`. The authenticated `GET /api/devices/binding-codes` lists paginated management records. `POST /api/devices/binding-codes/:id/cancel` cancels by record ID. The `recordId` selects the record. The administrator session authorizes the operation. The Devices page supports v2 issuance and inventory. Review the selected record and linked device before cancelling. Keep the record ID and refresh the inventory if the result is unknown. [Binding routes](../core/src/http/binding-routes.ts) [Web binding UI](../web/src/features/devices/binding.tsx) [Web binding API](../web/src/features/devices/binding-api.ts)
- Android persists the original request, client-generated attempt ID and random bearer credential before it calls `POST /api/device/bind-v2`. Core commits the device, credential hash, usage state and replay evidence in one transaction. Android promotes the binding with a persistent compare-and-set after verifying protocol version 2, the original `attemptId`, and a valid returned `deviceId`. The credential stays with the client and is omitted from the v2 response. [Binding repository](../core/src/devices/binding.ts) [Android bind client](../android/app/src/main/kotlin/io/voipgw/gateway/core/BindingClient.kt) [Binding state](../android/app/src/main/kotlin/io/voipgw/gateway/core/BindingFence.kt)
- The same attempt can return the same device ID until 24 hours after code expiry. Replay requires the matching credential, request and attempt ID and checks cancellation and revocation. v1 binding remains available for compatibility. A used v1 code has no v2 replay evidence. The v2 client has no fallback to v1. [Binding repository](../core/src/devices/binding.ts)
- Binding and cancellation serialize on the same code record. Cancellation of a consumed code records the cancellation and revokes the device and credentials in the same transaction. Session and media teardown runs after commit. If teardown is pending, preserve the server record and retry reconciliation using the same `recordId`. [Binding repository](../core/src/devices/binding.ts) [Startup](../core/src/main.ts)
- The foreground service requires a durable active binding, the current connection generation, and a `hello.ok` with a matching `deviceId`. An observed terminal close or an open record without a live owner after process restart requires reconciliation. Queue and command gates check identity and generation. Old records remain available for investigation, and work already submitted to Android can continue. [Android service](../android/app/src/main/kotlin/io/voipgw/gateway/core/GatewayService.kt) [Binding state](../android/app/src/main/kotlin/io/voipgw/gateway/core/BindingFence.kt)
- Boot broadcasts use the active binding’s start gate. The private record stores the original binding, attempt ID, optional boot count and bounded outcome, not credentials or exception text. The pending row must be read back before the Android request. Only the original attempt can settle its record, and late results cannot overwrite a newer attempt. The launcher does not retry a current or uncertain boot request, and the service does not redeliver boot Intents. The connection still depends on the current handshake. [Boot request](../android/app/src/main/kotlin/io/voipgw/gateway/core/GatewayStart.kt) · [Boot record](../android/app/src/main/kotlin/io/voipgw/gateway/core/BootStartJournal.kt)
- **Read exit history** calls a public Android 11+ (API 30) API only after a user action. It examines at most eight recent app exit records for the exact main process and shows only the latest qualifying Java crash, native crash or ANR in the last seven days, as a local date and cause category. An unavailable or unobserved result does not prove there was no crash. No polling, stack reads, new crash capture, persistence or upload. [Exit history](../android/app/src/main/kotlin/io/voipgw/gateway/platform/ProcessExitHistory.kt)
- The current Android binding link only prefills the form. It does not replace an existing binding, a request in progress, or an unresolved identity; confirmation is still required. Connection observations belong to the originating service and connection generation; only admission of the matching `hello.ok` reports handshake completion. SMS probes read local permission and service prerequisites, are stored per binding, and do not prove send, receipt, delivery or call capability. [Binding link](../android/app/src/main/kotlin/io/voipgw/gateway/ui/BindingLink.kt) · [Connection observation](../android/app/src/main/kotlin/io/voipgw/gateway/core/GatewayConnectionObservation.kt) · [Probes](../android/app/src/main/kotlin/io/voipgw/gateway/platform/CapabilityProber.kt)
- In `probe.run`, `dial`, `answer`, `hangup`, and `dtmf` read only declared voice-calling support, the Telecom service object visible to the app, and its own dialer role on API 29+. Known missing prerequisites report unsupported; unavailable readings remain untested. Even if the app holds the role, there is no call-control backend, no `ok` result, and no capability-level upgrade. The console translates the fixed reason codes. An ACK confirms only storage of observations for the original binding. The probe requests no permission or role, dials nothing, and leaves early media untested. [Prerequisite probe](../android/app/src/main/kotlin/io/voipgw/gateway/platform/CallPrerequisiteProbe.kt)
- Core applies one fixed five-second monotonic window from accepting `/ws/device`, checking it at message admission, queued processing, token verification, configuration read, and serialized takeover. Core must begin submitting `hello.ok` locally within that window; expiry uses `4001` even if the timer callback has not run. A previously observed close wins; for an identified device, recorded revocation or a higher authenticated admission takes precedence over generic expiry. If the candidate is already expired or closing before takeover, the current socket is left alone. An old close already issued cannot be undone, and eligibility is checked again after that synchronous callback.
- Commands and config delivery become eligible only after local submission of `hello.ok` to a current, open socket. This does not prove delivery or device-side configuration. A newer timely authentication still fences an older candidate if subsequent work times out; Core does not fall back to the older admission. Shutdown freezes new admission without relaxing the deadline or abandoning already-admitted lookup and lane work. Android’s separate reply timeout is unchanged. [Device sessions](../core/src/ws-device/session.ts)
- WebSocket `onOpen` arms a separate ten-second handshake deadline for the current connection. `hello.ok` admission uses `elapsedRealtime` and rejects replies at or past the deadline before applying configuration. Timer callbacks are still subject to OS scheduling and do not wake a sleeping device; an early callback only schedules the remaining time. On expiry the service retires and cancels the old socket without waiting for its callback. Only confirmed durable generation release permits normal reconnect backoff. A previously observed terminal reason or unconfirmed release still stops the service for reconciliation. Pending events, device ACKs, and result reconciliation are unchanged. [Hello deadline](../android/app/src/main/kotlin/io/voipgw/gateway/core/HelloDeadline.kt)
- The outbox waits on one in-flight head for the current connection. The ten-second ACK watchdog is a scheduled check, not a hard reply cutoff: a valid ACK admitted first can still advance. Advancement requires a matching ACK with boolean `ok: true`, explicit `error: null`, and confirmed deletion of exactly one row for the original binding and event. Completion or closure cancels that watchdog. A service-local streak tracks repeated timeouts for the same binding ID and event ID across reconnects and successful hellos. Reconnect uses the longer of transport backoff and the remembered head delay, capped at 30 seconds. Confirmed deletion or a successful different/empty head read clears it; another binding does not inherit it. Failed or uncertain reads/deletions do not prove progress. The watchdog can only retire the current connection, with terminal and unconfirmed release rules unchanged. It does not change SMS commands, deduplication, queue order, or custody policy. A new service instance starts fresh. [Queue-head backoff](../android/app/src/main/kotlin/io/voipgw/gateway/core/OutboxReconnectBackoff.kt)

### Device configuration sync

Core supplies the current heartbeat interval and locale during hello. A settings change wakes the independent configuration reconciler, which reads committed database values rather than forwarding the request payload. An uncertain commit invalidates in-flight reads; subsequent passes use authoritative readback. A successful HTTP save is not a device ACK. Each pass reconciles up to eight post-hello attachments in rotation. Only a positive ACK for that command on the current connection confirms application. Missing or negative ACKs back off for 30 seconds; a new value or attachment is eligible on the next pass. Shutdown fences new sends and drains work. This retry policy applies only to idempotent configuration, never SMS or calls. [Reconciler](../core/src/settings/device-config.ts) · [Command transport](../core/src/ws-device/commands.ts)

SMS readiness counts and permission alerts share the same time-bounded, three-way interpretation. Both send and receive grants must be unambiguous to count as ready. An independent explicit denial can raise an alert; contradictory or malformed evidence is inconclusive for that permission. Readiness does not prove SMS submission or delivery. [Permission evidence](../core/src/devices/sms-permissions.ts)

An accepted `hello.ok` or `config.update` can prompt the Activity to reread binding-scoped configuration after storage. The process-local hint carries no locale or business data and checks the originating service and connection. The status screen independently reads `en`, `zh-CN`, or `zh-HK` for the current binding and discards a read spanning a binding change. It recreates only while foreground, focused, before state is saved, and with no pending binding operation or dialog. Recreation does not replay startup or binding, change the system locale, or update service notifications. [Activity locale entry](../android/app/src/main/kotlin/io/voipgw/gateway/ui/MainActivity.kt)

#### Android device command ingress

Android bounds JSON decoding on the current WebSocket before dispatching typed hello, ACK, SMS, configuration, probe, and unsupported-call frames. It limits input to 131,072 UTF-16 code units, depth 64 and 16,384 values; duplicate keys, trailing content, invalid Unicode, unrecognized envelopes and malformed ACKs do not reach handlers. Strings are not coerced into numbers or booleans. A known command with a valid envelope and an invalid object payload is recorded as `BAD_MESSAGE` or conflict under the original binding, without executing it. Only the current ready connection handles ACKs and actions. SMS keeps its durable reservation and rechecks the original task ID and payload before submission, including the existing connection, SIM, permission and pause fences. Valid call syntax grants no call or media capability. Shared fixtures cover common v1 boundaries; some Android limits are stricter. Ledger consolidation remains D03. [Decoder](../android/protocol/src/main/kotlin/io/voipgw/protocol/DeviceCommandDecoder.kt) · [Dispatch](../android/app/src/main/kotlin/io/voipgw/gateway/core/GatewayService.kt)

### SMS scheduling and ACKs

Android reports a complete active-slot inventory and explicit absence on API 26+ only when the before/after observations agree. An empty subscription list is not proof of removal, and carrier branding is not card identity. Number reporting requires a separate API 26+ grant and is not an SMS prerequisite. Immediately before submission the device rechecks the original binding, connection and selected slot/subscription; a failed recheck after the claim neither submits nor replays the original task. Only the foreground user action can request Shizuku permission; heartbeat `running` means Binder reachability, not permission or call capability. [SIM sampler](../android/app/src/main/kotlin/io/voipgw/gateway/platform/SimSnapshot.kt) · [Local permission](../android/app/src/main/kotlin/io/voipgw/gateway/platform/ShizukuPermission.kt)

Core starts a ten-second monotonic window when it admits and begins the local socket send, not during a durable claim or pre-send checks. It matches the original device, attachment, and command ID when **processing** the ACK. Either ACK polarity at or after the deadline is ineligible, even if the message was queued earlier or the watchdog has not run. Early wakeups use only the remaining time. Timeout, replacement, and send cleanup retire only their exact pending attempt. A timeout is not a NACK and does not close an otherwise healthy connection. Production SMS uses this transport deadline and records unresolved claims as `unknown` under their original identity without replay. Separate SMS or call result events still follow their own reconciliation rules. [Device commands](../core/src/ws-device/commands.ts) · [SMS dispatch](../core/src/sms/dispatch.ts)

| Boundary | What it establishes | Recovery evidence |
| --- | --- | --- |
| Admin request | `POST /api/sms` uses an `Idempotency-Key`. A matching response confirms that Core recorded the request. | Web saves the original pending intent before sending. `GET /api/sms/idempotency` observes committed state. An absent result can coexist with an in-flight transaction. [HTTP API](../core/src/http/server.ts) [Web SMS form](../web/src/features/sms/send-sms.tsx) |
| Dispatch | Core atomically claims a `queued` task and records an attempt. It sends only after the claim is confirmed, subject to device and SIM readiness, per-SIM order, rate and expiry. | Preserve the attempt identity and evidence when claim, send or ACK persistence is uncertain. Expired or retired work that is still queued can transition to failure. [Dispatcher](../core/src/sms/dispatch.ts) [Attempt repository](../core/src/sms/attempt-repo.ts) [Queue repository](../core/src/sms/queue-repo.ts) |
| Device command ACK | A positive ACK reports that Android accepted the task into its queue. Core may move the task to `accepted`. | Check the separate device result. A timeout, process stop, or late/conflicting observation can produce an `unknown` outcome. [SMS state](../core/src/sms/state.ts) [Result reconciliation](../core/src/sms/results.ts) |
| Device event ACK | Core can return a matching positive ACK on the current connection after persistence or recognition of exact replay. Android advances the local outbox on a positive ACK for the same event ID. | Keep the original event when persistence is uncertain. Quarantine mode can determine whether the queue head advances. [Device socket](../core/src/ws-device/session.ts) [Event projection](../core/src/devices/event-producer.ts) [Android outbox pacing](../android/protocol/src/main/kotlin/io/voipgw/protocol/OutboxPacer.kt) |
| Android or carrier result | `sent`, `failed` and `unknown` are separate device results. `delivered` requires independent delivery evidence. | The current Android callback does not infer carrier delivery from the platform send result. Actual SMS, delivery and calls need separate acceptance. [Android callback](../android/app/src/main/kotlin/io/voipgw/gateway/sms/SmsCallbackReceiver.kt) [Result reconciliation](../core/src/sms/results.ts) |

Android scopes each send callback to the original binding, connection generation, task and SMS part. It reports `sent` or `failed` when every part has a matching result. A mix of successful and failed parts stays `unknown/SMS_PARTIAL_SEND`. Contradictory callbacks on one part produce `unknown/SMS_CALLBACK_CONFLICT`. Core preserves the source event and projects confirmed contradiction as `unknown/SMS_RESULT_CONFLICT`, which subsequent ordinary callbacks cannot overwrite. Late callbacks must match the original claim. Legacy unscoped callbacks require reconciliation. Unknown work retains the original task and never triggers automatic resend. [Android send evidence](../android/app/src/main/kotlin/io/voipgw/gateway/sms/SmsSendEvidence.kt) · [Core reconciliation](../core/src/sms/results.ts)

Delivery reports are off by default. A local Android control opts in for future submissions only; changing it does not revoke an existing receipt or send anything. Supported explicit `3gpp` final reports are correlated to the original binding, generation, task, recipient and part. All parts need confirmed sending and independent successful delivery evidence before `delivered` can follow `sent`. Missing, unsupported, temporary, malformed or reused evidence cannot establish delivery; a negative delivery result does not prove send failure. [Delivery evidence](../android/app/src/main/kotlin/io/voipgw/gateway/sms/SmsDeliveryEvidence.kt)

Core runs startup reconciliation and periodic maintenance for earlier state, queue expiry, retired SIMs and administrator notifications. Queue discovery runs independently of command ACKs. Core reads a bounded FIFO batch for each active SIM and schedules device wakeups using each SIM’s rate-limit delay. A confirmed rate change wakes affected devices. When a rate write committed without returning the new value, dispatch waits for a fresh read. When the commit itself is uncertain, dispatch stays suspended until reconciliation and restart under exclusive ownership. If Core fails between WebSocket fanout and clearing the durable marker, it can publish a duplicate. The admin console refetches authoritative state on notification. [Startup](../core/src/main.ts) [Rate runtime](../core/src/sms/rate-runtime.ts) [Queue repository](../core/src/sms/queue-repo.ts) [Maintenance notifications](../core/src/sms/maintenance-invalidation.ts)

Incoming SMS history and its notification marker commit together. Exact event replay does not create a second history entry or restore a consumed marker. Under exclusive ownership, one Core reads the committed marker and history and releases its checkout before subscriber authorization and fanout. After the broadcast call resolves, cleanup matches both the event ID and original microsecond timestamp; a mismatch is left for later discovery. An uncertain cleanup response can repeat a hint on a later database read. A completed attempt can have no subscribers and never proves browser receipt. Web invalidates SMS queries and reads REST rather than appending the event payload. Stop or startup failure freezes new attempts, while graceful shutdown drains admitted work. Observed ownership loss fences new sends and cleanup but cannot undo work already issued. Device persistence ACKs never await platform dispatch, and SIM attribution remains unchanged. An opted-in forwarding intent can commit with the message, never from historical backfill. [Incoming outbox](../core/src/sms/incoming-outbox.ts) · [Notification consumer](../web/src/realtime/admin-socket.ts)

For protected `SMS_RECEIVED` broadcasts Android retains optional receiver-clock and recognized PDU-format observations, and validated optional subscription/slot extras when actually present on API 29+. It preserves the original PDU time; neither clock samples nor the current inventory establish the physical reception time or SIM instance. Core retains the parsed fields and exact replay evidence, and new inbound `sim_id` stays `null`. Update Core and the shared protocol before the APK; a record truncated by an older parser cannot be treated as the exact newer event. [Attribution](../core/SMS-INCOMING-ATTRIBUTION.md)

Android assembles parts only within one protected `SMS_RECEIVED` broadcast. The SQLite transaction returns the exact event ID and its original binding after commit. If the running service has registered a listener, that path wins. Only a local opt-in for that binding, an unpaused gateway, and receive permission allow a cold-start request. The cooldown timestamp is written and read back before the request; in-process timing is monotonic, and the persisted wall-clock check does not admit earlier starts after rollback. The private service consumes a single-use process grant within 15 seconds and rechecks consent, permission, binding and the exact queued event. Denied, uncertain and expired starts have no fallback, retry or Intent redelivery. The original queue stays intact and its normal drain rules still apply. Cross-broadcast assembly is not implemented. [Receiver](../android/app/src/main/kotlin/io/voipgw/gateway/sms/SmsReceiver.kt) · [Wake gate](../android/app/src/main/kotlin/io/voipgw/gateway/sms/InboundSmsWake.kt)

A conversation deep link reads its original device, SIM (including null) and peer tuple directly; the read-only endpoint is authenticated and `no-store`. History shows recorded attribution, direction and times without inferring a receiving SIM. Replies still use the existing send path and current device/SIM eligibility. [SMS history](../core/src/sms/history.ts)

Periodic discovery returns at most 32 devices at a time and uses a device-ID cursor. It reads one extra candidate for lookahead and wraps on a later pass. Before the rate is confirmed, it retains up to 256 distinct direct wake hints. Dispatch permits four active device turns and up to 256 waiting ordinary wakes. If a wake is dropped, durable queued work can be rediscovered by a later scan or device event. With another device waiting, a turn that reaches two seconds yields after its current step, and the next turn resumes SIM rotation. This is not a hard deadline for database claims or ACKs. Pause and shutdown close ordinary admission. Admitted work drains; persistence recovery applies only to the original attempt and does not send it again. A newly inserted, committed SIM snapshot from the current authenticated attachment can request an earlier eligibility recheck. History-only snapshots can also wake that check; device, SIM, rate and task authority still come from the normal admission path.

Call controls recheck the administrator session, device connection and call state before sending. A hangup is serialized with progress on the same call. Web calling requires an explicit list of verified devices. Android reports call commands as unsupported. [Call state machine](../core/src/calls/web-calls.ts) [Startup and capability settings](../core/src/main.ts) [Android call commands](../android/protocol/src/main/kotlin/io/voipgw/protocol/UnsupportedCallCommand.kt)

After acquiring exclusive ownership and before listening, Core reconciles at most 64 locked call sessions per transaction. It advances by immutable ID after a confirmed commit. An unconfirmed commit stops startup rather than redialling or sending hangup. An awaiting-browser state alone is not proof of no dial: the original reservation and identity events, two unused legs, and the absence of attempts and action evidence are required. Missing proof leaves the outcome unknown, and an unknown Web call continues to block a new dial on that device. Browser arming checks the 30-second cutoff against the database clock after locking. A background pass checks up to 16 expired reservations, skips contended locks, and revisits after wrapping. Session, legs and event change in one transaction; best-effort notification follows confirmed commit. The sweep has no device or media command path. [Startup reconciliation](../core/src/calls/reconcile.ts) · [Reservation sweep](../core/src/calls/web-reservations.ts)

Offline tests can inject a generation-aware in-memory device fixture to exercise replaced connections, exact hangup matching and failed media setup. The ordinary simulator reports Shizuku as unknown. Real Web calling still requires a verified allowlist, physical device control and working two-way audio. [In-memory call fixture](../tools/device-simulator/README.md)

### Browser call control and audio

- Call detail only reads the stored summary and event pages. A summary must match its requested session ID. Each leg shows its own state, connection and end times, and cause. An event links only to an exact returned leg ID; session events, unmatched legs and unknown associations are distinct. Missing values are not inferred. This page neither requests a microphone nor sends call commands. [Call details](../web/src/features/calls/call-detail.tsx)

- Hangup is independent of local audio. Only the administrator session that opened the call can request hangup from its dialer. It must read back the matching session, device, SIM and browser leg and explicitly confirm. A read older than five seconds, invalidated, or in an ineligible state does not authorize the request. DTMF still needs a bridged call and usable local audio. Core continues to recheck ownership, the device attachment, and signalling state. [Dialer](../web/src/features/calls/browser-dialer.tsx) · [Core control](../core/src/calls/web-calls.ts)
- An accepted or uncertain hangup retains an in-memory lock for the original call and administrator session across route changes. A late reply cannot overwrite an uncertain result after timeout or navigation. Use Refresh call status to read back the stored outcome separately. Closing local audio does not send hangup. The browser does not restore controls after a full reload or a new login.
- The authentication text is sent first. Each 652-byte PCM message then checks WebSocket `bufferedAmount`, including any queued authentication bytes. A chunk that would exceed 4 KiB is dropped while advancing the uint32 sequence. Drops are not replayed and the transport does not reconnect. The bound covers application bytes visible to the browser API, not lower-layer buffers or end-to-end latency. Sending auth does not prove that Core accepted the attachment or that two-way audio works. [Audio transport](../web/src/audio/media-transport.ts)

### Media receive timing and stalls

Core uses a monotonic receiver clock for both the queue awaiting authentication and playout. Frames older than 300 ms are dropped, not replayed; this is not an end-to-end latency guarantee. The five-second authentication deadline is checked directly and does not rely on the timeout callback running first. The jitter buffer keeps at most 15 sequence slots and does not re-age discarded samples when a duplicate arrives. After a gap, a forward sequence re-primes playout. Each authorized attached call leg is checked separately: two seconds since attachment or its last newly accepted frame can log one `media_stalled` until a new frame is accepted. The diagnostic contains the session ID, leg ID, and event name, not audio or credentials. Missing frames produce silence. A stall alone neither triggers a hangup nor establishes a terminal call or verified two-way cellular audio. [Transport](../core/src/media/transport.ts) · [Buffer](../core/src/media/jitter.ts) · [Coordinator](../core/src/calls/web-calls.ts)

### Device health and operational alerts

The single Core process periodically reconciles four device health alerts. An offline alert requires a previously observed device and a confirmed timeout. Shizuku unavailability and a locked or absent SIM require 60 seconds of fresh unhealthy samples. A missing SMS permission requires an explicit denial. Android can still report SMS permissions when its SIM inventory is unknown, using an empty non-authoritative inventory. Stale or inconclusive evidence leaves the existing alert state in place. Acknowledgement preserves history and suppresses repeat warnings within the same incident. Confirmed recovery allows a later incident to raise a fresh alert. Core emits changes after commit and the Web alert list refetches the current page every 30 seconds. [Health alert reconciliation](../core/src/devices/health-alerts.ts) · [Web alert list](../web/src/features/records/records.tsx)

| Operational alert | Trigger and recovery |
| --- | --- |
| Channel unavailable | A previously confirmed login changes to offline, logged out, banned, or unexpectedly disconnected. Startup also reconciles a logged-in state left by an interrupted Core. An attachment reset or graceful shutdown alone does not prove loss. A confirmed subsequent login closes the incident. [Channel state](../core/src/channels/repo.ts) |
| Failed or uncertain call | An independent periodic job reads committed call outcomes and inserts at most one warning per session. It accepts an explicit failed or unknown state, termination with a network error, or an unknown termination backed by a projected cellular leg. Normal hangup, no answer and an unarmed restart compensation do not qualify. Acknowledgement retains history. [Call alerts](../core/src/calls/failure-alerts.ts) |
| Incompatible protocol | An identifiable incompatible hello is eligible only after verifying the enabled device and its original credential. Bounded diagnostics do not participate in admission. Recovery requires a compatible response sent on the current attachment; this is local send evidence, not a remote receipt. [Protocol alerts](../core/src/devices/protocol-alerts.ts) |
| Shizuku autostart failed | Three qualifying failures from the authorized loopback reporter, with the device mapping and model checked. The observation window is 30 seconds. Failures less than five seconds apart are suppressed as likely duplicates. A serial change or expired observation resets the streak. Confirmed started or already running closes the incident without implying Android Binder or media readiness. The report lacks an observation ID or source timestamp, so delayed replay cannot be ruled out. [Host reports](../core/src/devices/shizuku-report.ts) |

The Alerts page reads and refreshes only its current page (50 records); the dashboard requests the five newest open alerts. Cursors preserve database microseconds and record IDs, and are bound to the selected state. They do not provide a cross-request snapshot: return to Latest to see records added before the cursor. The legacy request without `limit` and `cursor` continues to read all matching records. Upgrade Core before serving the new Web bundle; the new Web does not fall back to an unpaged read. The page size bounds returned rows, not database work; large production queries still need plan verification. Acknowledgement rechecks the original administrator session, updates an open alert, and writes the audit record in one transaction. Acknowledged does not mean recovered. After `TIMEOUT_UNKNOWN`, read the alert and audit log separately before any further action. [Alert repository](../core/src/alerts/admin-repo.ts)

The Alerts navigation badge reads `GET /api/alerts/open-count` rather than loading alert details or incrementing from push events. The `no-store` endpoint rechecks the original administrator and token after the query. SQL counts at most 100 open rows and returns only `{ data: { count, overflow } }`: `count` is 0–99, with `99/true` representing 100 or more. The Web read is scoped to the original session and current admin socket generation. It refreshes about every 30 seconds; alert hints only invalidate the read. Confirmed zero is `0`, whereas disconnect, invalidation, failure or invalid data produce `—`. The badge reflects an observation, not unread notifications or recovery evidence. An older Core without the endpoint leaves the count unknown rather than fetching history as a fallback. [Summary endpoint](../core/src/http/operations.ts) · [Navigation badge](../web/src/app/layout/alert-nav-indicator.tsx)

Admin alert readback and best-effort events keep their existing semantics. A separate default-off Telegram ledger records one intent per incoming SMS and one per alert/reminder ordinal. The configured Telegram account and original pairing remain pinned; legacy unscoped records grant no authority. The worker rechecks the SMS consent version, device state and PDU times before the local IPC write, and checks original open alert episodes with database-clock cadence. It commits one claim before sending and releases database locks before waiting for the ACK. A timely positive platform ACK records `accepted` and updates `pushed_at` for alerts. Unknown outcomes are neither requeued nor used to schedule reminders. QQ notification delivery and live PostgreSQL/platform acceptance remain open. [Notification queue](../core/src/channels/telegram-notifications.ts) · [Migration 0028](../core/migrations/0028_telegram_notifications.sql)

### Admin connection recovery

The header and account settings share a locale write gate in the current tab. Only a valid `200` response with a supported locale can apply to the exact original session. Logout or session replacement invalidates old responses. If the result is uncertain, the tab keeps the current language and blocks further writes for that session, with no automatic retry. Sign out and back in to read the stored locale from the login response. This does not serialize other tabs or cancel an already committed server write. [Locale writeback](../web/src/app/session-locale.ts)

Regular and conditional settings writes, including inbound-platform selection, recheck the admin session and commit the settings and audit together. The audit records the actor and validated field names without field values or tokens. Other writes retain their existing audit paths. [Settings transaction](../core/src/settings/repo.ts)

Basic and advanced settings share write state under the original administrator session. The successful `PUT /api/settings/conditional` response must match the submitted fields, and a fresh `no-store` GET must match again before the UI says Saved. If a confirmed commit reads back differently, the UI reports the mismatch and preserves the draft-conflict flow; it neither attributes the change to another actor nor resubmits. Failed readback can be retried using GET only. A later GET cannot confirm an originally uncertain write. Logout, session replacement and expiry fence old feedback. [Settings readback](../web/src/features/settings/settings-refresh.ts)

Both the generic device PATCH when it includes `name` and conditional rename at `/api/devices/:id/name` recheck the original admin session after the device row lock. The write and one `device.update` audit row share the transaction. The audit records the actor, target, existing IP metadata and validated field names, never field values, device names, phone numbers or a token. An audit insert failure does not commit the rename. A known no-write rename/disable does not clean up the connection; an uncertain commit keeps the existing disable fence. Generic PATCH without a name retains the legacy audit path. [Rename transaction](../core/src/devices/admin-repo.ts) · [Connection cleanup](../core/src/devices/admin-operations.ts)

Manual SIM number writes (regular and conditional) and SIM review recheck the original administrator under the existing SIM row lock. The change and one audit record commit together. Audit includes the actor, target, request IP and allowlisted field names, not phone numbers, field values or tokens. The response hook does not duplicate the audit. A confirmed conflict or no write records no success audit. Review still has a separate post-commit readback; a readback error or uncertain commit is not proof that nothing was written. Reconcile the same SIM and audit trail without resubmitting automatically. [SIM repository](../core/src/devices/sim-repo.ts)

Admin `DELETE /api/devices/:id` preserves the binding-code, device, credential and default-setting lock order, then rechecks the original administrator session and its expiry. Core checks ownership again before COMMIT. Revoking the device and credentials, clearing a default that points to it, and inserting one `device.revoke` audit row commit together. The audit contains the device ID, actor and request IP, not tokens or device details; the legacy response hook does not also write. A confirmed missing target, rejected authorization, or a confirmed rollback does not cause connection cleanup. A matching already-revoked row can trigger cleanup of remaining handles without writing a new audit. If COMMIT may have applied, Core fences the original device session and media without replaying the write. Unconfirmed commit or cleanup returns `503 TIMEOUT_UNKNOWN`. An already-revoked row cannot clear a known cleanup failure in the same process. Binding-code cancellation retains its separate path. The loaded Web console keeps an unconfirmed marker by original device and session across route changes. This is not a cross-tab or persistent guard; reloading the entire page does not settle the outcome. [Revocation transaction](../core/src/devices/device-revocation.ts) · [Web readback boundary](../web/src/features/devices/use-device-revocation.ts)

Core gives each `/ws/admin` WebSocket a fixed five-second monotonic window for first authentication. It checks the boundary at message admission, queue processing, before the token lookup, and on settlement. If first authentication has not completed at the deadline, Core detaches the socket and requests `4401` without attaching a subscriber or handling queued pings. Before expiry, a refused credential or auth frame remains `4403`, and a parse or internal failure remains `1011`. A previously observed revocation or disconnect wins over late results. Shutdown stops admitting new sockets and messages without dropping the deadline or cancelling lookups already admitted. Timely first auth still lets an admitted ping recheck the session. Five seconds is neither a shutdown duration bound nor a token lifetime. [Core admin sessions](../core/src/ws-admin/session.ts)

Each attempt has separate ten-second windows for WebSocket open and the first `pong`. The client sends authentication before the first `ping` and neither reports readiness nor consumes business hints before the first timely response. Once ready, the 25-second heartbeat tick sends at most one unanswered `ping`; only a `pong` accepted while a ping is pending renews the 60-second freshness window. Open and message handling also check monotonic deadlines, so a delayed timer cannot admit a late response. Timeout, error, or send failure retires the local attempt and clears timers before best-effort socket close. Reconnect does not wait for `close` and is fenced by session version and socket identity. Delays are 1, 2, 4, 8, 16, then 30 seconds, capped; only a timely first response resets them. Recovery requests one query invalidation, not a confirmed readback or a replay of writes. Retired hints are discarded; the original identity of pending or uncertain operations is retained for reconciliation. A suspended browser may defer timers; this does not wake the system. [Admin socket](../web/src/realtime/admin-socket.ts)

### Adapter handshake and notifications

Channel `GET /api/channels` adds an enum-only `featureReadback`. IPC reachability, account, current pairing, code issuance, SMS commands, forwarding and alerts are observed independently. Pairing, consent and cadence prerequisites apply to the relevant lanes. The Web view masks stale readiness during disconnects and reads. `local_ready` is not admission, send, receipt, delivery or write authority. QQ and voice restrictions are unchanged. [Channel projection](../core/src/channels/feature-readback.ts)

Telegram text pairing is off by default. Issuance requires explicit adapter and `text_enabled` opt-in, private same-user IPC on Linux, an existing persistent session matching the configured account, and `scopedText: 1` from the adapter. IPC reachability or a logged-in label alone grants no text authority. Only non-forwarded private pairing commands received by that account are handled; pairing itself does not enable general messaging, SMS dispatch, alert forwarding or voice. An explicit administrator action issues a single-use eight-digit code valid for five minutes. The transaction rechecks the admin session and audits issuance without storing the cleartext code. The Telegram user sends the code or `绑定` followed by the code in a private chat with the bridge account. Redemption, replay disposition, account-scoped binding replacement and the localized reply intent commit together. Exact replays neither redeem nor enqueue again, and unscoped legacy records do not acquire authority. A reply is claimed durably before dispatch; an ACK matches the command but does not prove that the user read it. Missing or interrupted outcomes are kept as unknown, not returned to the queue. [Pairing store](../core/src/channels/telegram-pairing-store.ts) · [Account scoping migration](../core/migrations/0026_telegram_text_pairing.sql)

#### Telegram private SMS commands

Private configuration must enable `sms_commands_enabled`, and the current adapter must report `scopedSmsCommands: 1`, using the same pinned Linux session as pairing. Only non-forwarded private commands from a corroborated human sender and the current pairing are accepted. A new command must postdate the recorded pairing second and pass Core’s ten-minute past / thirty-second future window. Exact replays do not create a second task, and re-pairing does not transfer authority. The transaction resolves the destination and sending SIM and writes the message, task, command record, and first reply intent together. Unsupported or unpaired input is not queued. Dispatch rechecks the bridge account, original pairing, device, SIM and attempt. Unpairing fences tasks not yet handed to the device; it cannot retract an already handed-off command. Existing queues, per-SIM limits, and result reconciliation are reused.

Replies carry the request ID, not the message or numbers. Admin command history reads the original task state. Localized feedback uses durable task state, not a device ACK as proof of sending or a send result as proof of carrier delivery. Feedback requires the same current pairing; unknown outcomes are not replayed. [Command transaction](../core/src/channels/telegram-sms-command.ts) · [Dispatch authority](../core/src/sms/telegram-command-authority.ts) · [Reply queue](../core/src/channels/telegram-sms-feedback.ts)

Administrators can page through existing pairing history. Core checks the same admin session again before returning the page. The cursor retains database timestamp precision and is scoped to its platform; the UI distinguishes revoked from unrevoked records. The read path does not issue, redeem or change pairings and does not enable platform messages. [Pairing history route](../core/src/channels/routes.ts) · historical console path `web/src/features/channels/pairing-history.tsx` (removed)

- The current IPC attachment reports `adapter.hello`, `capabilities`, and `account.state` in order. Core stages the initial capability report in memory. The first state report writes the account state, effective login capability, prior-login marker, and applicable channel alert in one row-locked transaction. The final positive ACK follows confirmed persistence. The stored channel capability retains the effective login bit. The opt-in text pairing path separately binds the live IPC attachment and pinned Telegram account; general messaging, audio, and calling stay disabled. Startup, replacement, and disconnect still distinguish a reset from an observed outage. Core IPC readiness is not proof of login or verified account identity. [Channel repository](../core/src/channels/repo.ts) · [Connection manager](../core/src/channels/adapter-manager.ts)
- Writes recheck process ownership and the current attachment, including just before issuing COMMIT. This fence cannot cancel a commit already in flight. Unconfirmed outcomes and cleanup failures retain their existing uncertainty; Core does not replay account commands.
- Admin broadcasts run separately: one in-flight notification per platform and a latest slot each for channel, alert, and login-step hints. Hints can be coalesced or missed. Stale generations or retired prompts are filtered at send time. Shutdown freezes notification admission and drains work already started. Read back state and operations separately; a missed prompt can be read back explicitly. [Runtime](../core/src/channels/adapter-runtime.ts) · [Recovery boundaries](platform-login-recovery.md)

- Web offers an explicit read-only action for missed prompts. Core returns a step only if it still matches the challenge observed before the durable read, no local operation overlaps the read or the authorization recheck, no durable operation blocks it, and the original administrator session still authorizes the request. Null does not settle the sign-in outcome. Web discards results that outlive the current admin session, socket, or platform observation and clears typed values on readback and prompt replacement. A submit must carry the original Core-issued challenge ID. It stays in the management layer, not the adapter IPC payload, and is neither an idempotency key nor an administrator credential.
- A ten-second monotonic ACK window starts at the admitted local IPC write. The evidence window begins at that cutoff and ends 30 seconds later, exclusive. Early timers rearm for the remainder; delayed timers do not move either cutoff. Disconnect or replacement discards evidence not yet admitted, but admitted writes still drain. A late positive ACK binds to the original platform and durable operation; it neither changes the original HTTP 504 nor releases the operation automatically. The first matching late NACK consumes the opportunity without recording evidence. [Adapter sessions](../core/src/channels/adapter-manager.ts) · [Recovery boundaries](platform-login-recovery.md)
- In the other direction, adapter reports such as `adapter.hello`, `capabilities`, and `account.state` have their own local ten-second monotonic window. A report ACK must match its original ID and current IPC connection and be processed before expiry; neither wire timestamps nor delayed timer callbacks extend the window. Telegram must complete both `drain()` and ACK handling within it. Observed closure or startup cancellation ends local waits without proving that Core did not process a frame already written; the original report is not replayed. [QQ client](../adapters/qq/src/main.mjs) · [Telegram client](../adapters/telegram/src/voipgw_tg/client.py)

### Exceptional SMS custody

`VOIPGW_SMS_CUSTODY_MODE` defaults to `disabled`. Normal SMS continues through normal ingestion in every mode. The table covers exceptional events eligible for custody.

| Mode | Exceptional event handling in Core | Device queue head |
| --- | --- | --- |
| `disabled` | Record the ingestion block and preserve the normal data boundary. | Keep pending without a positive event ACK. |
| `retain` | Persist the quarantine row, linked event marker and alert. | Keep the original event without a positive event ACK. |
| `acknowledge` | Eligible custody and exact replay may receive a positive ACK after complete evidence and confirmed commit. | A matching ACK can advance the head. The event remains in quarantine. |

`retain` / `acknowledge` require an existing `VOIPGW_SMS_CUSTODY_ADMIN_ID`. Startup checks primary-database durability settings, migrations, tables and privileges. Custody transactions explicitly request synchronous commit. The custody read routes are enabled when the operator ID is configured. The designated administrator can read metadata with `GET /api/admin/sms-quarantine` and request an audited single-row export with `GET /api/admin/sms-quarantine/:id/export`. Integrity errors need investigation. Protect messages, identifiers and exported files. [Inbound SMS](../core/src/devices/inbound-sms.ts) historical custody paths `core/src/db/sms-quarantine-custody.ts` / `core/src/http/sms-quarantine-inventory.ts` (removed)

### Migrations and runtime topology

- Core acquires an exclusive advisory lock through a dedicated direct PostgreSQL session, then migrates and reconciles before it listens. Run one Core per database. Transaction-pooling proxies, multiple Core replicas and automatic failover are unsupported. Lock loss initiates shutdown. When restarting after a failed exit or uncertain commit, confirm the old process and its database session have stopped. [Ownership](../core/src/db/ownership.ts) [Startup](../core/src/main.ts)
- v0.1.1 has **38 migrations**: [0037 current health](<../core/migrations/0037_channel_business_health.sql>) and [0038 fixed original-SMS results](<../core/migrations/0038_sms_forward_results.sql>) add no legacy-NULL backfill or resend. SQL filenames have four-digit versions. The runner orders files by name and records applied versions in `schema_migration`. It commits each SQL file with its version record. Relevant versions include `0015` for ACK provenance, `0016` for the SMS admin outbox, `0019` for dispatch attempts, `0021` for maintenance invalidation, `0023` for inbound SMS custody, `0024` for binding replay and cancellation, `0025` for default references, capability freshness and history indexes, `0026` for Telegram text pairing, `0027` for Telegram SMS commands and feedback, and `0028` for Telegram notifications and SMS consent. [Migration runner](../core/src/db/migrate.ts) [Migrations](../core/migrations/)
- Android SQLite v4 persists binding and queue fences. v5 adds pending v2 fields and v6 adds retirement receipts. Command ledger v5 adds binding-scoped configuration without backfilling old settings. Legacy credentials, unscoped events, and damaged or otherwise unreconciled bindings need investigation. Verify migration and readback from the actual installed source version. [Binding and outbox](../android/app/src/main/kotlin/io/voipgw/gateway/core/Outbox.kt) [SQLite fixtures](../android/app/src/test/test_binding_fence_sqlite.py)

The synthetic demo serves the built Web application from a local in-memory API. Its captures show administration flows with fixture results. [Demo](../README.md#quick-demo)

For fresh installation, recovery steps and native checks, see [Usage](USAGE.md). Check production gates in the [release checklist](RELEASE-CHECKLIST.md). The earlier [binding design](16-android-retry-safe-device-binding.md) and [dispatch uncertainty note](17-sms-dispatch-uncertainty.md) record historical proposals and gaps from their source snapshots.
