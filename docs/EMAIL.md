# Email operations / 邮件操作说明

[简体中文](#简体中文) · [English](#english) · [验收状态 / Acceptance](<EMAIL-ACCEPTANCE.md>) · [冻结设计 / Frozen design](<design/20261203-邮件SMTP-POP3短信与告警扩展方案.md>)

> **后续生产部署 / Subsequent deployment（2026-12-03）：** 邮件能力已部署至 [生产 /email](https://sip.mwm.mom/email)，私有快照 0.1.1-email.b59280f；四开关全关、主机/收件人空、秘密未设置。见[生产部署记录](<deployments/20261203-email-b59280f.md>)。下文“未部署”属于此前源码交付阶段的历史范围，不是当前线上状态；未做真实邮箱/短信操作、未改登录或手机。The feature is now deployed disabled, separately from immutable public v0.1.1 assets.

> **Unreleased · 仓库实现与本机隔离验收已完成 / Repository implementation and isolated native acceptance completed.** 此功能不在已发布 v0.1.1 资产内；本文不是启用、真实邮箱测试、真实短信或部署授权。安全选项询问未收到回复，不能将超时、跳过或沉默视为同意。只交付默认关闭的能力；生产未部署、手机未改。This feature is not in the published v0.1.1 assets. No reply to a security-options question is not consent. Capability ships disabled; no production deployment or phone change is claimed.

## 简体中文

### 1. 范围、开关与使用门槛

邮件是独立的**文本**能力：后台路径 `/email`，管理员 API `/api/email`。它不进入 QQ / Telegram 的语音平台枚举或来电选择，不需要把邮件账号配成语音平台，不改 Android 设备协议。可从侧栏“邮件”、平台渠道或设置页链接进入；服务器支持直接打开 / 刷新 `/email`。

| 功能 | 配置开关 | 实际方向与限制 |
| --- | --- | --- |
| 总入口 | `enabled`，默认 `false` | 仅它和相应功能同时打开才启用该路径 |
| 新短信邮件转发 | `smsForwardEnabled`，默认 `false` | 新蜂窝收信 → SMTP → 固定管理员收件人；不回扫历史短信 |
| 邮件指令发送短信 | `smsCommandsEnabled`，默认 `false` | 专用 POP3 邮箱 → 严格 MIME / HMAC 验证 → 原 SMS 队列 / 调度器 → 指定设备和 SIM；不是任意邮件转短信 |
| 告警邮件 | `alertsEnabled`，默认 `false` | 新活动告警周期 → SMTP；只有此前已受理且仍活动的同一周期可按间隔提醒 |

**三个业务开关及总入口全部默认关闭。** 不填邮箱、仅浏览页面、生成文本或保存关闭配置，都不构成发信授权。保存没有“发测试邮件”副作用；但若明确保存为启用，后台可开始对应的新业务处理 / POP3 轮询，不能把启用保存称为纯只读。

使用前须由操作者另行确认：邮箱主机和端口、TLS 模式、专用账号 / 应用密码、发件地址、收件人、允许发件人、真实设备 / SIM 与目标号码，以及是否允许真实邮件和短信费用。先在独立本地测试环境验收，不能把本文示例直接提交到生产。当前未做真实邮箱、真实邮件 / 短信 / 电话、生产部署或手机安装测试，最终证据见[验收台账](<EMAIL-ACCEPTANCE.md>)。

### 2. 传输与凭据安全

- 只支持 `tls`（隐式 TLS）或 `starttls`（强制升级；POP3 使用 `STLS`），最低 TLS 1.2，验证证书链和主机名；升级失败直接停止，不降级、不提供 `plain` 或跳过证书验证的管理员选项。SMTP 的 `AUTH PLAIN` 是**已验证 TLS 内的认证机制名称**，不是明文传输模式。SMTP 支持 `AUTH PLAIN` / `LOGIN`，POP3 使用受 TLS 保护的 `USER` / `PASS`。不提供 OAuth2、IMAP 或通用邮件客户端。
- 邮件 TLS 不改变已有 HTTP / WebSocket / SIP / SMPP 的协议约束。向 HTTP 管理后台输入密码仍可能被窃听；先使用可信网络、VPN / SSH 隧道或已配置的安全管理反代。本轮不替你改生产传输。
- 密码和 HMAC 密钥写在专用的**当前邮件配置**内，不放通用设置、不返回给 GET、不通过 WebSocket 广播。它们不是由此获得静态加密保证；数据库、备份、管理员会话和浏览器都应按敏感资料保护。
- Web 有“保留 / 替换 / 清除”。**密码框留空 = 保留**；即使选“替换”而未输入，也不清除。选择“清除”才提交 `null`。API 中省略字段保留，非空字符串替换，`null` 清除；直接传空串无效。启用中的路径缺少必需凭据会拒绝保存：先关闭对应路径，再清除。
- GET 仅返回 `smtpPasswordSet`、`pop3PasswordSet`、`commandKeySet` 布尔，不返回真实秘密。首次开启命令且未提供密钥时，服务端可生成随机 32 字节密钥；不会显示或导出该密钥。自有密钥必须是规范、无填充的 32 字节 base64url（43 字符）。
- `From` 允许列表只是过滤，不是鉴权；邮件 `Subject`、`Message-ID`、`Date`、显示名、转发头、SPF / DKIM 结果也不替代 HMAC。签名文本包含短信内容及限时执行权限，应私密传送，不发公开聊天、不写截图或日志。

### 3. 在后台配置与读回

1. 用有效管理员会话打开 `/email`，先**刷新当前配置**，核对 `revision`、开关、秘密“已设置”标记及健康观测时间。四语言界面为简中、繁中（香港）、英文、俄文，沿用现有明暗主题。
2. 填 SMTP 主机（DNS 名或 IP，不能是 URL）、端口、安全模式、用户名、单一发件地址、收件人。默认端口 **465** 配 `tls`；STARTTLS 必须手工改为服务商指定端口，例如常见 587，不能只切模式而保留不匹配端口。
3. 若需要邮件指令，另填 POP3 主机、端口、安全模式、用户名、**专用邮箱地址**、允许发件人和轮询间隔。默认端口 **995** 配 `tls`；STARTTLS / STLS 需服务商实际支持及对应端口，例如常见 110，不凭端口猜能力。
4. 地址只支持 ASCII 单邮箱，不能有显示名、注释、尖括号、CRLF 或一个地址中的列表。每地址最多 254 字符；SMTP 收件人最多 **8** 个，命令允许发件人最多 **32** 个。列表框可换行、逗号或分号分隔；重复地址无效。命令实际 `From` 和 `To` 按配置精确匹配，保持一致大小写。
5. 根据已明确授权的用途选择总入口与必要的业务开关，输入必需密码后**保存一次**。要转发新收信，还须核对“设置 → 短信设置 → 转发短信”（管理字段 `smsForward`，数据库 `sms_forward`）为真及设备启用、未撤销；此通用开关也影响原平台转发，不要为试邮件而无意启用其他已配置平台。
6. 成功后核对服务端读回：新 `revision`、新配置代次、开关与秘密布尔。不能仅看按钮提示或把客户端草稿当已提交值。可按需点击**连接检查**；它使用已保存值，不使用未保存草稿。

| 参数 | 默认与有效范围 |
| --- | --- |
| `smtp.port` / `pop3.port` | 465 / 995；整数 1–65535，安全模式须与服务商一致 |
| `pop3.pollIntervalSec` | 60 秒；30–3600 秒 |
| `alerts.minSeverity` | `warning`（warning + critical）或 `critical`；不发 info |
| `alerts.reminderIntervalSec` | 1800 秒；300–86400 秒 |
| 命令有效期 | 默认 300 秒；60–600 秒 |

SMTP 与 POP3 凭据格式有界：密码最多 4096 个字符且 UTF-8 不超过 1024 字节，不允许协议控制字符；POP3 用户名仅可打印 ASCII（无空格），POP3 密码仅 ASCII 可打印字符（可空格但非空值）。不用调低 TLS 安全性来绕过服务商不兼容。

#### 保存冲突、未知写入与代次

- 保存是完整公开配置加 `expectedRevision` 的 compare-and-set（CAS），不是把任意旧草稿覆盖服务器。409 `EMAIL_CONFIG_CONFLICT` 时，保留草稿、重新读回；选择使用最新值或保留草稿再人工复核。不会自动重复提交。
- **每次成功保存，即使值相同，也更新 epoch / keyId、递增 revision、清空 POP3 基线并退役旧授权。** 不要把“保存”用作刷新或健康检查。安装身份不随普通保存改变；密钥材料若保留也不能让旧 epoch 的签名继续有效。
- 保存开始就围住旧 scope 并取消旧 socket。旧收信转发意图、旧告警计划及旧命令不能搭乘新邮箱 / 新收件人；未交接的旧代次 `queued` 邮件来源短信保留原记录并失败 / 退役，不改投默认设备、SIM 或新账号。已交接副作用不能撤回，未知不重发。
- 503 `EMAIL_CONFIG_UNKNOWN`、网络断线或响应不可确认时，不假定保存失败，也不重新提交 / 清空凭据。先读回原状态并调查；不确定数据库提交或释放会围住本进程邮件动作，可能需确认后受控重启。**一次刷新 / 缺失结果不能证明原写入已结束或从未执行。**

### 4. 连接检查与健康不是送达

`POST /api/email/check` 需要当前 `expectedRevision`。它仅做 SMTP 连接 / EHLO / TLS / 认证 / QUIT，以及 POP3 CAPA / TLS / 认证 / 完整 UIDL + LIST / QUIT；不做 SMTP MAIL / RCPT / DATA，不做 POP3 RETR / DELE，不建立基线、不入 SMS 队列。关闭的路径不会因检查而连接。检查成功返回完整当前读回，不是发信回执。

健康分开显示：

- SMTP / POP3：`disabled`、`unknown`、`ready`、`auth_failed`、`tls_failed`、`unavailable`，含固定理由及观测时间。`ready` 只代表该次连接 / 认证或协议观测，非邮件投递成功；刷新失败须当陈旧观测。
- 邮箱基线：`uninitialized`、`ready`、`blocked`。POP3 认证 ready 不等于基线 ready；连接检查不代替服务轮询。
- `health.delivery` 固定为 `unobserved`。可选邮件故障不把 Core `/readyz` 变成邮件探针，也不授权重启整个服务来“刷绿”。

### 5. 用签名邮件发短信

#### 5.1 先建立专用邮箱基线

启用命令前手工整理专用邮箱，避免混用私人收件箱。每次保存后的**第一次成功轮询只记现有 UIDL 哈希集合**并记录激活时刻，不 RETR、不执行旧邮件。等页面“邮箱基线”变为 `ready` 后才生成命令；签发时间必须不早于该激活时刻。基线前寄入、保存前生成或旧代次的邮件不会因重新启用而补执行。

POP3 必须提供完整 UIDL 和匹配 LIST：邮箱最多 **2048 封**，UIDL 唯一、1–70 个可打印 ASCII 字符，每封最多 **128 KiB（131072 字节）**，每次轮询最多取 **16 封未见邮件**，剩余留后续轮询。缺 UIDL、重复 / 无效清单、不一致或任何过大邮件会阻断当前邮箱，不截断继续、不 LRU 淘汰；过大旧邮件也会影响基线 / 轮询。

客户端**从不发送 DELE / RSET**，不清理远端邮件。随着使用须由邮箱管理员手动维护容量；修复邮箱后通过明确配置保存建立新代次与新基线，现存邮件仍只被列入基线，不自动执行。轮询为服务内部循环，不创建宿主计划任务。

#### 5.2 生成、人工寄出、核对原任务

1. 确认已保存启用命令、基线 ready、当前读回可用且无未保存草稿 / CAS 冲突。否则生成器锁定。
2. 在后台“签名指令生成器”中选择**确切设备、确切 SIM**，填目标号码、短信正文和有效期（60–600 秒，默认 300）。设备须启用未暂停；服务端接纳和派发还会复核在线、未撤销、SIM 未退役 / 待核对、近期就绪、队列容量、配置与到期时刻。
3. 目标只支持现有 CN / HK 规范化后有效的 **E.164** 号码；可识别合规的本地 / `00` 格式再规范化。不开放其他国家号码、3–6 位短号或紧急号（如 110 / 119 / 120 / 122 / 112 / 999）。正文 1–1000 个 UTF-16 码元，须有效 Unicode、无 NUL；不要以字符数推断短信分段 / 资费。
4. 点击生成，仅返回收件地址、固定主题 `SIP2IM SMS command`、三行正文和到期时间；**不会发邮件、预留任务或发短信**。页面“复制”只复制文本，不调用邮件客户端自动发送。当前交付只有后台生成器，未实现可用的独立签名 CLI，不编造其命令或参数。
5. 在自己获授权的邮件客户端**新建纯文本邮件**：使用允许列表中的精确单一 `From`，`To` 为专用邮箱，复制主题和三行正文。不加显示名、Cc / Bcc、签名尾巴、HTML、附件、转发或自动回复包装。复制内容中的 `To:` / `Subject:` 提示应填入客户端对应字段，邮件正文只能是生成的三行。
6. 在到期前寄出；轮询周期和服务商延迟会消耗有效期，不保证在截止前读到。之后在原短信记录查看来源 `email` 的任务状态与独立设备回执。没有执行确认时先核对原 `requestId` / 任务，不重寄或重新生成 UUID 试探。若确需另发，必须先调查旧副作用并获得明确新操作授权。

#### 5.3 固定三行格式与防重

```text
SIP2IM-SMS/1
<base64url of canonical JSON array>
<64 lowercase hex characters: HMAC-SHA256>
```

固定数组为 `[1,installationId,epoch,keyId,requestId,issuedAt,expiresAt,deviceId,simId,to,body]`；HMAC 输入 UTF-8 是 `sip2im-email-sms-v1\n`（其中 `\n` 表示一个 LF）后接该数组的 `JSON.stringify` 结果，密钥为 32 字节。时间是 UTC 毫秒整数，最多未来偏移 30 秒，签发到到期 60–600 秒，验证时仍未到期且签发不早于基线。CRLF 可规范为 LF，仅允许传输增加一个末尾换行，不能加其他内容。

只接受单 `text/plain`、charset UTF-8 / US-ASCII，以及有界严格 `7bit` / `8bit` / base64 / quoted-printable。无 Content-Type 时仅按 ASCII plain 处理。multipart / HTML、附件、转发 / 自动邮件、权威头重复、非法编码等均拒绝；不向不可信发件地址回信。

同安装的 UUID 及签名载荷哈希在**原 SMS/task 事务内**防重：同 UUID 同载荷不新建，换载荷冲突；不建立邮箱历史台账。提交不明确时按原 UUID 读回，缺失读回不等于未执行。接纳后仍由原短信调度 / 尝试账本 / Android ACK 处理；`queued` 不是发出，设备 ACK 只是接受入队，`unknown` 绝不自动补发，也不换用默认 SIM。

### 6. SMTP 结果、告警与 D08

| 原短信邮件结果 / 告警邮件当前结果 | 可以断言 | 不能据此执行 |
| --- | --- | --- |
| 旧 NULL / `not_observed` | 未观测该邮件结果；不是待发送 | 不扫描旧记录补建意图 |
| `accepted` | SMTP DATA 后最终 250，原邮件被上游受理 | 不是邮箱收到、已读、SMS 送达或人工确认；不能据此重复发送 |
| `rejected` | 该次明确拒绝，例如上游 4xx / 5xx 或认证拒绝 | 即使 4xx 可暂时性，也不自动重试该邮件 |
| `unknown` | 交接后断线、超时、提交或协议结果不明确 | 不推断“未发送”，不重发 |
| `suppressed` | 交接前资格不足、旧配置 / 中断等被保守跳过 | 配置恢复不把它重新排队 |

公开投影只含 `schemaVersion/state/reason/stage/settledAt/noRetry:true`。SMTP 在正文 / 终止点交接前必须先确认原行一次性 handoff 标记，再复核作用域及所有权，一次写出；不在数据库锁内等待远端回执。每个网络操作有总 15 秒单调时限；无内部重新提交。重启将已有 `prepared` 收口为 suppressed、`handoff` 为 unknown，绝不继续旧邮件。

告警只在**新的 open 告警 INSERT** 时按当前启用与严重性捕获计划，不依赖管理员 WebSocket 是否在线；旧活动告警不补推，重复更新不重置计划。此前 `accepted`、同配置且仍 open / 未解决 / 未确认的周期才可在间隔后产生下一次**当前提醒**；不是失败重试。unknown / rejected / suppressed 停止该周期自动提醒；确认、解决或配置退役后停止，不借确认来重发。

告警邮件只带固定类型、严重性、对象、首次 / 最近时间与管理台路径，不含 raw detail、令牌、短信正文或任意错误堆栈；邮件故障不递归发邮件告警。短信转发则会发送原短信全文和必要标识，收件人应获准接收这些敏感内容。

D08：只新增必要的**当前配置 / 健康 / UIDL 基线**，及原短信上的一个 `email_forward_result`、原 SMS task 的命令防重字段、原活动告警上的一个 `email_result`。公开短信结果位于 `forwarding.email`，告警列表为 `emailPushState`。旧 NULL 不回填；不建邮件档案、收件历史、投递历史、异常隔离、正文副本、attempt 数组或日志文件。当前告警按原有生命周期清理，SMTP 邮箱本身的远端留存由邮箱管理员管理。

### 7. 管理 API（schemaVersion 1）

以下是接口契约，不是批量启用脚本。全部接口需 `Authorization: Bearer <admin session token>`，前后复核原会话 / 原配置，保存还在事务内复核；返回 `Cache-Control: no-store`，路由请求体上限 65536 字节。不要把密码、token、完整签名邮件放 URL、命令行历史或日志。实际实现见[路由](<../core/src/email/routes.ts>)、[配置](<../core/src/email/config.ts>)与[鉴权](<../core/src/email/auth.ts>)。

| 接口 | 请求 | 成功响应与副作用边界 |
| --- | --- | --- |
| `GET /api/email` | 无请求体 | `{data: EmailReadback}`；公开配置、revision、scope、secrets 布尔和健康，不返回密码 / key |
| `PUT /api/email` | `{expectedRevision,config,secrets?}` | `{data: EmailReadback}`；完整配置 CAS 保存、新代次与基线重置；无测试邮件，但显式启用会允许对应后续业务 |
| `POST /api/email/check` | `{expectedRevision}` | `{data: EmailReadback}`（完整读回，不是仅 health）；只连接 / 能力 / 认证检查，不 DATA / RETR / DELE / baseline / SMS |
| `POST /api/email/command` | `{deviceId,simId,to,body,requestId?,expiresInSec?}` | `{data:{requestId,expiresAt,to,subject,body}}`；仅生成签名文本，不入队、不寄出 |

公开 `config` 完整形状与默认值：

```json
{
  "enabled": false,
  "smsForwardEnabled": false,
  "smsCommandsEnabled": false,
  "alertsEnabled": false,
  "smtp": {"host": "", "port": 465, "security": "tls", "username": "", "from": "", "recipients": []},
  "pop3": {"host": "", "port": 995, "security": "tls", "username": "", "mailboxAddress": "", "allowedSenders": [], "pollIntervalSec": 60},
  "alerts": {"minSeverity": "warning", "reminderIntervalSec": 1800}
}
```

`EmailReadback` 为 `{schemaVersion:1,revision,scope:{installationId,epoch,keyId,revision},config,secrets:{smtpPasswordSet,pop3PasswordSet,commandKeySet},health:{smtp,pop3,mailbox,delivery:'unobserved'}}`。保存可选秘密补丁只有 `smtpPassword`、`pop3Password`、`commandKey`，语义见上文；不会读回这些值。

生成请求必须使用当前实际的 `dev_...` / `sim_...` ID（各 30 字符、符合服务端 ID schema），不是设备名称、槽号或占位 UUID；`requestId` 若提供须 UUID，否则服务端生成。有效期默认 300 秒。示例结构（尖括号必须替换为当前 ID，号码与文本不代表真实发送许可）：

```json
{
  "deviceId": "<current device id>",
  "simId": "<current SIM id>",
  "to": "+8613800138000",
  "body": "synthetic example, do not send without authorization",
  "expiresInSec": 300
}
```

错误统一为 `{error:{code,message,details:null}}`，不暴露上游回复、SQL 或秘密：

| HTTP / code | 操作 |
| --- | --- |
| 401 `UNAUTHORIZED` | 会话失效；重新登录并重新读回，不让旧会话响应覆盖新会话 |
| 400 `EMAIL_CONFIG_INVALID` | 请求 / JSON / 严格配置格式不合规；检查字段，不能用任意扩展键 |
| 400 `EMAIL_COMMAND_REJECTED` | 目标、正文或指令不合规；不要自动变更 UUID 后重试 |
| 409 `EMAIL_CONFIG_CONFLICT` | revision / scope 已变；读回并人工合并草稿，不自动覆盖 |
| 409 `EMAIL_BASELINE_REQUIRED` | 等服务轮询建立基线；连接检查不建立基线 |
| 409 `EMAIL_DISABLED` / `EMAIL_NOT_CONFIGURED` | 核对明确开关及必需配置，不绕过资格 |
| 503 `EMAIL_CONFIG_UNKNOWN` | 写入 / 读回 / 所有权结果不明；保留现场、调查原结果，必要时受控重启，不盲重试 |
| 500 `INTERNAL_ERROR` | 保留原请求身份并人工核对；不把异常当作未执行证明 |

### 8. 排障、升级与限制

- **TLS_FAILED**：核对主机名、端口、安全模式、有效证书链和服务端时间；不关闭验证、不降级。**AUTH_FAILED**：确认提供商开启协议、使用该账号允许的应用密码 / 认证方式，不把登录网页成功当协议可用。
- **BASELINE_REQUIRED / blocked**：检查专用邮箱完整 UIDL / LIST、数量和所有邮件尺寸；先人工处理远端容量 / 服务商问题，再明确保存新代次，等待首次轮询。不要删除数据库防重字段或把旧邮件当新命令。
- **没有新转发**：先核对总开关、短信功能开关、通用 `smsForward` 和设备状态；确认记录是保存启用后真正的新收信。旧记录不补发。**没有告警邮件**：核对新周期、严重性、仍 open 状态与当前 scope；旧活动告警不会重建意图。
- **已生成但无 SMS**：生成不是提交；核对人工寄出、纯文本 / 精确 From / To、有效期、基线、设备 / SIM 和原任务结果。系统不保存无效邮件正文 / 拒绝档案，无法按邮箱历史浏览每次拒绝。
- 迁移 [0039](<../core/migrations/0039_email_current_state.sql>) / [0040](<../core/migrations/0040_email_alert_current.sql>) 是 v0.1.1 的 38 迁移之上的源码增量，目标总数 40，不是已发布资产的现状。先在专用测试库验证新装和 38→40；生产升级、备份、发布要另行授权。迁移后回滚须恢复同时间点数据库及文件，不只替换旧二进制。不要直接 SQL 修改当前配置绕过 ConfigStore 围栏。
- 仅单实例 / 单当前邮箱配置；不支持通用 MIME / 附件 / HTML、IMAP、OAuth2、收件归档、退信 / DSN 追踪、已读确认或保证 exactly-once / 送达。保存或停止不能撤回已经交接的消息。loopback TLS 与合成 / 本地 PG 证据即使通过，也不证明真实服务商、邮件或 SIM 可用。

## English

### 1. Scope, switches and authorization

Email is an independent **text-only** capability at `/email`, with admin API `/api/email`. Open it from the sidebar, Channels or Settings; direct navigation / refresh is supported. It is not a QQ / Telegram voice platform, an incoming-call target or an Android protocol change.

| Switch | Default | Scope |
| --- | --- | --- |
| `enabled` | `false` | Master gate, required together with the relevant feature |
| `smsForwardEnabled` | `false` | NEW received cellular SMS → SMTP → fixed configured recipients; no old-SMS scan |
| `smsCommandsEnabled` | `false` | Dedicated POP3 mailbox → strict MIME / HMAC validation → existing SMS queue / dispatcher → explicit device and SIM |
| `alertsEnabled` | `false` | NEW open alert episode → SMTP; later reminders require that episode's previous accepted attempt |

All three feature switches and the master gate default off. Browsing, generating text or saving a disabled configuration is not send authorization. Saving never sends a test message, but **explicitly saving enabled features allows their subsequent new-business processing / POP3 polling**; enablement is not a read-only action.

Confirm the host, ports, TLS mode, dedicated account / application password, sender, recipients, allowed senders, device / SIM, destination and real-message charges separately. An unanswered, skipped or timed-out security question is not consent. The capability is provided disabled; **no real mailbox / mail / SMS / call acceptance, production deployment or phone change** is claimed. The published v0.1.1 packages do not contain this Unreleased extension. See the [evidence ledger](<EMAIL-ACCEPTANCE.md>) before claiming verification.

### 2. TLS, secrets and configuration

- Supported modes are validated implicit `tls` and mandatory `starttls` (POP3 `STLS`), TLS 1.2 or newer, with chain / hostname validation. No plaintext mode, downgrade or administrator certificate-bypass option exists. SMTP `AUTH PLAIN` names an authentication mechanism **inside verified TLS**, not a plaintext transport. SMTP uses PLAIN / LOGIN; POP3 uses TLS-protected USER / PASS. There is no OAuth2 or IMAP client.
- Mail TLS does not encrypt the existing admin HTTP connection or change HTTP / WebSocket / SIP / SMPP policy. Before entering credentials, use a trusted network, VPN / SSH tunnel or an existing secure admin reverse proxy. This work does not change production transport.
- Secrets live only in dedicated **current email configuration**, not generic settings or WebSocket broadcasts. This is not an at-rest encryption claim: protect the database, backups, admin sessions and browser. GET exposes only `smtpPasswordSet`, `pop3PasswordSet`, `commandKeySet`.
- In Web, preserve / replace / clear are explicit. **A blank replacement keeps the old value**. Only clear sends `null`. For the API: omit to preserve, nonempty string to replace, `null` to clear; a literal empty string is invalid. Disable dependent features before clearing required secrets, or saving is rejected.
- When commands are first configured without a key, the server can generate a random 32-byte key. It is never exported through GET; use the admin generator. An operator-supplied key must be canonical, unpadded base64url for 32 bytes (43 characters).
- From is only a filter. Subject, Message-ID, Date, display names, forwarding headers or SPF / DKIM are not command authorization. The signed body contains SMS content and short-lived execution authority: keep it private and out of logs / screenshots.

Open `/email` with a valid admin session and refresh authoritative `revision`, switches, secret-set markers and observation times. The page follows existing light / dark themes and Simplified Chinese / Traditional Chinese (HK) / English / Russian. Configure:

| Field | Requirement / default |
| --- | --- |
| SMTP host / port / security / username | DNS name or IP, not URL; port 465 and `tls` by default |
| SMTP From / recipients | One ASCII mailbox for From; 1–8 recipients when SMTP forwarding / alerts are enabled |
| POP3 host / port / security / username | Dedicated mailbox account; port 995 and `tls` by default |
| POP3 mailboxAddress / allowedSenders | One exact recipient mailbox; 1–32 exact sender addresses when commands are enabled |
| `pop3.pollIntervalSec` | 60 seconds, valid 30–3600 |
| `alerts.minSeverity` | `warning` includes warning + critical; `critical` excludes warning; info is not mailed |
| `alerts.reminderIntervalSec` | 1800 seconds, valid 300–86400 |
| Command lifetime | Default 300 seconds, valid 60–600 |

Choose the provider's actual port when changing mode: common STARTTLS ports 587 (SMTP) / 110 (POP3) are examples, not inferred support. Changing the mode does not change the configured port automatically. Addresses are ASCII single mailboxes, at most 254 characters, with no display name, comments, angle brackets or CRLF. List fields accept newline / comma / semicolon separators; duplicates are invalid. Actual command From / To are exact, case-sensitive configuration matches.

Passwords are bounded to 4096 characters and 1024 UTF-8 bytes with no protocol control characters. POP3 usernames are printable ASCII without spaces, and POP3 passwords printable ASCII including space but nonempty. Do not weaken TLS to work around unsupported provider credentials.

For incoming SMS forwarding, also verify **Settings → SMS settings → Forward SMS** (`smsForward`, stored as `sms_forward`) and an enabled, non-revoked device. That shared switch also affects existing platform forwarding; avoid unintentionally enabling another configured platform while testing mail.

Save once, then inspect the server readback, not just the draft or button feedback. Each successful save, **even with identical values**, increments revision, changes epoch / keyId and resets the mailbox baseline; installation identity remains unchanged. A preserved key does not authorize old-epoch commands. Use refresh / connection check rather than saving as a health probe.

Saving uses full public configuration and `expectedRevision` CAS. On 409 `EMAIL_CONFIG_CONFLICT`, read current state and explicitly choose latest values or keep / review the draft; there is no automatic resubmission. At save start, old captures are fenced and sockets cancelled. Old mail intents and alert plans cannot borrow new recipients / credentials; old-epoch queued email-origin SMS is failed / retired on its original record, not retargeted. Already handed-off effects cannot be recalled.

On 503 `EMAIL_CONFIG_UNKNOWN`, lost response or uncertain commit / release, do not assume failure or resubmit / clear secrets. Read back and investigate the original result; the process fences related email actions and may require a confirmed, controlled restart. **One refresh or an absent result does not prove the original transaction has ended or never executed.**

### 3. Connection check and health

Check uses saved configuration and current `expectedRevision`: SMTP connect / EHLO / TLS / AUTH / QUIT, POP3 CAPA / TLS / AUTH / full UIDL + LIST / QUIT. It sends no SMTP MAIL / RCPT / DATA and performs no POP3 RETR / DELE, baseline creation or SMS enqueue. Disabled lanes remain disconnected. The response is the **complete current readback**, not just health or a send receipt.

SMTP and POP3 separately report `disabled`, `unknown`, `ready`, `auth_failed`, `tls_failed`, `unavailable`, reason and observation time. `ready` is a connection / authentication / protocol observation, not delivery. Mailbox state is `uninitialized`, `ready` or `blocked`: a successful POP3 check does not create a ready baseline. Failed refresh leaves stale observations. `health.delivery` is always `unobserved`; optional-mail failure is not an all-Core `/readyz` failure or authorization to restart Core for a green indicator.

### 4. Send SMS with a signed mail command

#### Baseline and bounded polling

Use a dedicated mailbox and tidy it before enablement. After **every configuration save**, the first successful service poll records existing UIDL hashes and an activation timestamp only: **no RETR and no old-mail execution**. Wait for mailbox baseline `ready`, then generate commands issued no earlier than activation. Pre-baseline mail, pre-save commands and old epochs do not become runnable on re-enable.

POP3 requires a complete UIDL inventory matching LIST: at most **2048 messages**, unique printable ASCII UIDLs of 1–70 characters, **128 KiB (131072 bytes) per mail**, and at most **16 unseen messages per poll**; remaining unseen mail waits for later polls. Missing / duplicate / invalid / inconsistent inventory or any oversized message blocks the mailbox. It does not truncate or evict old entries with LRU. Even oversized old mail can prevent baselining.

The client never issues **DELE / RSET** or removes remote mail. Mailbox maintenance is the operator's responsibility. After repairing a blocked mailbox, an explicitly saved new configuration creates a fresh epoch / baseline; existing mail is baselined, not executed. Polling is an internal service loop, not a host scheduled task.

#### Generate, manually send, inspect the original SMS

1. Require saved command enablement, ready baseline, current readback, no dirty draft, no conflict and a valid session.
2. Select the **exact device and exact SIM** in the admin generator. The device must be enabled / unpaused; server admission and final dispatch also recheck online / non-revoked identity, current ready non-retired SIM, freshness / review state, queue capacity, configuration and expiry. No default-SIM retargeting exists.
3. Supply a valid CN / HK target normalized to **E.164**, exact SMS body (1–1000 UTF-16 code units, valid Unicode, no NUL), and 60–600-second lifetime (default 300). Recognized local / `00` forms may normalize. Other countries, 3–6-digit short codes and emergency numbers such as 110 / 119 / 120 / 122 / 112 / 999 are not permitted. Character count does not establish SMS segments / cost.
4. Generate returns recipient, fixed subject `SIP2IM SMS command`, three-line body and expiry. **It reserves no task, sends no email and sends no SMS.** Copy only copies text. This delivery has the admin generator only; no usable standalone signing CLI is implemented, so there are no CLI parameters to assume.
5. In an authorized mail client, compose a **new plain-text message** from the exact allowlisted single From address to the configured dedicated mailbox. Paste the subject and body without display-name addresses, Cc / Bcc, signature footer, HTML, attachments, forwarding or automatic-reply wrappers. The copied To / Subject hints belong in the client's fields; the actual body is only the three generated lines.
6. Send before expiry. Provider latency and polling consume that lifetime; timely reading is not guaranteed. Inspect the original SMS task with origin `email` and independent device result events. Without confirmation, investigate the original request UUID / task; do not resend or generate a new UUID as a retry. A deliberate new send requires investigation of the old effect and explicit authorization.

The fixed body is:

```text
SIP2IM-SMS/1
<base64url of canonical JSON array>
<64 lowercase hex characters: HMAC-SHA256>
```

Array order is `[1,installationId,epoch,keyId,requestId,issuedAt,expiresAt,deviceId,simId,to,body]`. The UTF-8 MAC input is `sip2im-email-sms-v1\n` (one LF for `\n`) followed by `JSON.stringify` of that array, under a 32-byte key. Times are integer UTC milliseconds, at most 30 seconds in the future, lifetime 60–600 seconds, still unexpired and issued at / after baseline activation. CRLF may normalize to LF; one transport-added final newline is allowed, no other content.

The narrow MIME profile accepts one `text/plain`, UTF-8 / US-ASCII, with strict bounded 7bit / 8bit / base64 / quoted-printable. Missing Content-Type is ASCII plain. Multipart / HTML, attachments, forwarded / automatic mail, duplicate authoritative headers and invalid encodings are rejected, without replying to an untrusted sender.

The installation-bound UUID and payload hash deduplicate within the **original SMS / task transaction**, not a mail archive: same UUID / payload creates no second task; changed payload conflicts. An uncertain commit is checked using the original UUID; missing readback is not proof of no effect. After admission, only the existing SMS dispatcher / attempt ledger / Android ACK path sends. Queued is not sent, device ACK is acceptance into its queue, and unknown never retries.

### 5. SMTP outcomes, alerts and retention

| Public result | Meaning | Not implied |
| --- | --- | --- |
| Old NULL / `not_observed` | No observed result, not queued | No backfill / old-message resend |
| `accepted` | Final SMTP 250 after DATA; upstream accepted the original message | Inbox delivery, read receipt, SMS delivery or permission to resend |
| `rejected` | Explicit rejection, including upstream 4xx / 5xx or authentication refusal | Automatic retry, even for temporary 4xx |
| `unknown` | Handoff / commit / timeout / disconnect / protocol outcome uncertain | It was not sent; never resend |
| `suppressed` | Conservatively skipped before handoff because eligibility / configuration / interruption failed | Recovery requeues it |

Projection fields are only `schemaVersion/state/reason/stage/settledAt/noRetry:true`. Before message body / terminating dot, SMTP requires a confirmed durable one-way marker on the original row plus current scope / ownership recheck. It writes once and holds no database lock while waiting for the remote reply. Each network operation has a total monotonic 15-second deadline, not internal resend. Startup settles existing prepared work as suppressed and handoff as unknown, never resumes those emails.

Only a **new open alert INSERT** captures an email plan under current enablement / severity; an online admin WebSocket is unnecessary. No old-alert backfill or reset on duplicate updates exists. A same-scope, still-open, unresolved / unacknowledged episode with a previous `accepted` result may create its next **current reminder** after the configured interval. This is not failed-send retry. Unknown / rejected / suppressed stop automatic reminders for that episode; acknowledgement, resolution or configuration retirement stops them too.

Alert mail contains fixed type / severity / subject identifiers / first / last timestamps / console path, not raw detail, tokens, SMS body or exception stacks. Mail faults do not recursively send mail alerts. Received-SMS forwarding, by contrast, sends the original SMS body and necessary identifiers: authorize recipients for that sensitive content.

D08 retains only necessary **current configuration / health / UIDL state** and fixed fields on original records: `sms_message.email_forward_result`, SMS task deduplication / scope, `alert.email_result`. Public SMS results expose `forwarding.email`; alert lists expose `emailPushState`. Old NULL is never backfilled. No mail archive, inbox / delivery history, quarantine, body copy, attempt array or log file is added. Current alert state follows existing cleanup; remote mailbox retention belongs to its administrator.

### 6. Admin API and recovery

All endpoints require `Authorization: Bearer <admin session token>`, original-session / scope checks before and after awaited work, and `Cache-Control: no-store`; save rechecks session authority inside the transaction. JSON bodies are limited to 65536 bytes and strict schemas reject unknown keys. Never put credentials, tokens or signed mail in URLs, command history or logs. Sources: [routes](<../core/src/email/routes.ts>), [config](<../core/src/email/config.ts>), [session authentication](<../core/src/email/auth.ts>).

| Endpoint | Input | Success / effect boundary |
| --- | --- | --- |
| `GET /api/email` | No body | `{data: EmailReadback}`; public configuration and secret-set booleans only |
| `PUT /api/email` | `{expectedRevision,config,secrets?}` | `{data: EmailReadback}`; CAS save, new epoch and reset baseline, no test mail; explicit enablement allows later business processing |
| `POST /api/email/check` | `{expectedRevision}` | `{data: EmailReadback}`; **full readback**, authentication / capability check only |
| `POST /api/email/command` | `{deviceId,simId,to,body,requestId?,expiresInSec?}` | `{data:{requestId,expiresAt,to,subject,body}}`; local signed text only |

The complete default `config` JSON and placeholder generation body are shown in the Chinese API section above and use identical field names in all languages. `EmailReadback` is `{schemaVersion:1,revision,scope:{installationId,epoch,keyId,revision},config,secrets:{smtpPasswordSet,pop3PasswordSet,commandKeySet},health:{smtp,pop3,mailbox,delivery:'unobserved'}}`. Optional secret patch keys are `smtpPassword`, `pop3Password`, `commandKey`: omitted keeps, nonempty replaces, `null` clears. Device / SIM IDs are actual current 30-character `dev_...` / `sim_...` IDs, not names, slot numbers or placeholder UUIDs. `requestId` is an optional UUID, otherwise generated; default lifetime is 300 seconds.

Errors are `{error:{code,message,details:null}}`, never raw upstream text / SQL / secrets:

| HTTP / code | Response |
| --- | --- |
| 401 `UNAUTHORIZED` | Reauthenticate and read current state; old-session responses cannot populate a new session |
| 400 `EMAIL_CONFIG_INVALID` | Correct JSON / schema / fields, not arbitrary extension keys |
| 400 `EMAIL_COMMAND_REJECTED` | Invalid target / body / command; do not change UUID and retry automatically |
| 409 `EMAIL_CONFIG_CONFLICT` | Read back and explicitly reconcile draft / revision / epoch |
| 409 `EMAIL_BASELINE_REQUIRED` | Wait for service polling; a connection check does not create baseline |
| 409 `EMAIL_DISABLED` / `EMAIL_NOT_CONFIGURED` | Check explicit switches / prerequisites, do not bypass them |
| 503 `EMAIL_CONFIG_UNKNOWN` | Preserve and investigate original outcome; controlled restart may be required, never blind retry |
| 500 `INTERNAL_ERROR` | Inspect the original request identity; an exception is not proof of no effect |

For TLS failure, check hostname / port / mode / valid trust chain / clock; do not disable validation. For authentication failure, confirm protocol access, supported method and application password rather than web-login status. For blocked baseline, repair remote inventory / capacity, then intentionally save a new epoch and wait for baselining; do not delete deduplication fields. For missing forwarding, verify new ingress, shared `smsForward`, feature / master gates and device status. For missing alerts, check new episode / severity / open state / original scope. For missing SMS, generation is not submission: check manual send, exact addresses, plain text, lifetime and original task. Invalid mail bodies are not archived, so there is no inbox rejection-history browser.

[0039](<../core/migrations/0039_email_current_state.sql>) / [0040](<../core/migrations/0040_email_alert_current.sql>) add current email state to the v0.1.1 baseline of 38 migrations (source target: 40); published assets remain unchanged. Verify fresh installation and 38→40 against a dedicated test DB before separately authorized production work. Rollback after migration requires a matching database-and-files backup, not an old binary alone. Do not bypass ConfigStore using direct SQL configuration writes.

Limits: one current configuration / mailbox and one Core per database; no general MIME / attachments / HTML, IMAP, OAuth2, mail archive, bounce / DSN / read tracking, exactly-once or guaranteed delivery. Save / stop cannot undo a completed handoff. Synthetic transports, real **loopback** TLS or dedicated local PG evidence never establishes live provider, inbox or SIM delivery.
