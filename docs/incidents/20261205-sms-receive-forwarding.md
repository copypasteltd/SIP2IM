# 2026-12-05 SMS receive / forwarding incident · 短信接收与转发事件

[发行说明 / Notes](<../RELEASE-NOTES-0.1.4.md>) · [验收 / Acceptance](<../RELEASE-0.1.4.md>)

## 简体中文

### 结论与证据边界

- 本案有两个不同故障：服务 / 验证码短信在 App 接收前出现缺口，且 MIUI 服务短信 AppOp 被阻止；另有普通短信已到 Core，但 QQ 首次转发可被并发状态更新永久跳过的源码缺陷。不能把二者混为“号码过滤”。
- 以下真机、数据库与 ROM 静态证据由排障负责人采集；合成回归只证明指定路径。没有该条历史 ROM 广播记录，不能声称直接抓到了 ROM 丢弃某条短信；也不能倒推最新 QQ 事件当时唯一原因就是 busy。
- 时间均为 2026-12-05、Asia/Taipei（UTC+08），另标 UTC 者除外。仅保留类别、长度、时间及固定状态；无 OTP 正文、完整私人号码、账号、收件人、密码或私有路径。

### A. 手机收到服务短信，App / Core 未收到

- 设备：Xiaomi 2112123AC、API 33、MIUI V816；在用旧 debug 0.1.0 / code3，另存的服务器 APK code1 同样陈旧，不能代表待验收修复。
- 系统 inbox 有 20 位 `106…8576` 服务发送方，时间 03:57:10.475；前一条普通 11 位发送方时间 03:53:54.610。近期 Core 6 条 inbound 均为同一普通短信指纹，没有与所报服务 / 阿里云验证码短信对应的入站记录；App 自有 outbox 为 0。
- 标准 `RECEIVE_SMS`（op16）为 allow，但 `MIUIOP(10018)` 为 ignore。实际 ROM DEX 的 `android.app.AppOpsManager.OP_READ_NOTIFICATION_SMS` 常量确认为 10018，目标 App UID 为 10024；不是根据其他机型猜测编号。
- 已有定点运维仅将该 App 的 op10018 包级 / UID 级 ignore 改为 allow，不改其他 AppOp。随后 `cmd appops get` 的 `No operations.` 本身不是通过证据；只读 `IAppOpsService.checkOperation` 有效读回 op16=0、op10018=0，即 `MODE_ALLOWED`。
- 因此已确证“App 前缺口 + 当时 MIUI 服务短信权限阻止”，而不是源码发送方过滤；权限修复后的有效允许也不等于未来服务短信广播已验证。一般权限页全绿不证明服务 / OTP 广播能进入 App。
- 接收源码没有发送方白名单：CN / HK 目标号码规范化约束的是发信目标，不是收信发送方；15 个合成 sender fixtures 已通过。不会通过放宽出站号码规则解决接收缺口。

### B. 普通短信已入站，但 QQ 首次转发跳过

- 最新普通短信 Core 记录时间为 2026-12-04T19:53:53.941295Z，正文长度 5、parts=1；邮件约 0.7 秒后 upstream accepted，QQ 为 `suppressed / admission / not_ready`、`attemptId=null`。SMTP 250 仅是上游接受，不是邮件收件箱或蜂窝送达。
- 排障时当前 QQ 为新鲜 logged_in、`needs_revalidation`、无认证 latch；这不是该事件瞬间的历史证据，仍不能排除当时状态 TTL 等接纳条件。
- 源码与合成数据确定两个 race：健康存储的短暂 `busy` 曾混入 `current.fenced`，接收事务冻结阻断意图后在 prepared 阶段永久 suppressed；同 scope 正常状态报告曾递增 `controlRevision`，使已捕获 attachment 失效，最终 wire send 为 0。
- 修复分离 busy 与硬围栏，QQ 首次交接采用稳定身份 revision，并仅为当前新短信等待最多 1 秒的在途报告稳定；不是扫描、排队重试或重放已跳过短信。
- 强负面状态仍同步阻断，提交不明仍保持硬围栏；账号 / authEpoch / 实例 / 连接、配对、策略、设备、独占 ownership、断线和 shutdown 复核均保留，不借等待绕过。

### 修复、验证与剩余验收

- Android 新增 [权限纯逻辑](<../../android/app/src/main/kotlin/io/voipgw/gateway/platform/ServiceSmsPermission.kt>)与[当前平台读回](<../../android/app/src/main/kotlin/io/voipgw/gateway/platform/ServiceSmsAccess.kt>)：MIUI + 反射值恰为 10018 才允许定点修复，先读实际阻止范围、后读有效模式；unknown / default / foreground / 空输出不冒绿。
- UI 四语显示当前服务短信权限；GatewayService 不再拿 7 天内旧绿 probe 当当前权限。无 `READ_SMS`、默认短信角色或 inbox 回填；不改变通话 setup 返回布尔语义。
- 15 个 sender fixtures 为只读、纯内存合成验证，已反馈通过，未落盘独立测试文件。Core 已实现 2 个集成正向回归（busy 入站、SQL 等待跨同 scope 状态报告，要求各只发送一次）与 10 个负控；最终运行结果待负责人回填。Android 新增权限 9 cases、decoder 4 cases（内部 21 sender × multipart）待 Gradle 最终结果；全套 / Native / PostgreSQL / CI 与源码身份待回填。
- v0.1.4 服务端已部署，Android code8 正式原证书签名通过，release + protocol 177 测试通过；手机仍是旧 code3，未升级。未主动发送真实短信 / 邮件 / 电话探测；未来自然服务短信能否进入并首次转发仍待观察。旧验证码、旧 NULL / suppressed / rejected / unknown 一律不补发。

## English

### Findings and limits

- Two failures must stay separate: service / OTP SMS was missing before app ingress while MIUI service-SMS access was blocked; an independent QQ first-forward race can suppress ordinary SMS already received by Core. Neither is evidence of a sender-number filter.
- The incident owner collected the device, database and ROM-static evidence. Synthetic tests cover their stated paths only. No historical broadcast trace proves that the ROM dropped this particular SMS, and no historical snapshot proves busy was the latest QQ event’s only cause. Times above are Asia/Taipei (UTC+08), except explicit UTC. No OTP text, full private number, account, recipient, secret or private path is retained.

### A. Device receipt without app / Core ingress

- Xiaomi 2112123AC / API 33 / MIUI V816 ran old debug 0.1.0 / code3; the separately retained server APK code1 was also stale, not the pending fix. Inbox metadata showed a 20-digit `106…8576` service sender at 03:57:10.475 and an ordinary 11-digit sender at 03:53:54.610. Six recent Core inbound rows shared the ordinary-message fingerprint, not the reported service / Aliyun OTP; the app-owned outbox was empty.
- Standard receive-SMS op16 allowed access, but MIUI op10018 ignored it. The actual ROM DEX confirmed `OP_READ_NOTIFICATION_SMS=10018` for target UID10024. Targeted remediation changed only that app’s package / UID op10018 to allow. `No operations.` was not accepted as proof: read-only `IAppOpsService.checkOperation` returned effective op16=0 and op10018=0 (`MODE_ALLOWED`).
- This establishes the pre-app gap and observed MIUI block, not a captured historical broadcast loss or a successful future OTP. General permission green is insufficient. Source has no sender whitelist; CN / HK normalization constrains outbound destinations. All 15 synthetic sender fixtures passed.

### B. Core receipt without QQ first forwarding

- The latest ordinary Core record was at 2026-12-04T19:53:53.941295Z, body length 5 / parts 1. Email was upstream accepted about 0.7 seconds later; QQ recorded `suppressed / admission / not_ready`, `attemptId=null`. SMTP 250 proves upstream acceptance only, not mailbox or cellular delivery.
- A later fresh logged_in / needs_revalidation snapshot without an auth latch does not reconstruct event-time admission; TTL and other conditions remain possible. Source and synthetic cases nevertheless prove two bugs: transient store busy became a hard fence frozen into prepared suppression; ordinary same-scope reports advanced controlRevision and invalidated the captured attachment, producing zero wire sends.
- The fix separates busy from hard fences and uses stable QQ identity revision with at most one second of settling for the current new SMS’s first handoff. Strong negative states block synchronously; uncertain commits remain hard-fenced. Identity, account / epoch / connection, pair, policy, device, ownership, disconnect and shutdown guards remain. No old suppressed SMS is scanned or replayed.

### Remediation and remaining acceptance

- Android verifies MIUI plus the exact reflected mapping, reads before targeted repair and validates effective access afterwards. Unknown / default / foreground / empty output is not green. Four-language UI shows current service-SMS access; GatewayService does not reuse a seven-day-old green probe. No READ_SMS, default-SMS role, inbox backfill or change to call-setup boolean semantics is introduced.
- Fifteen read-only, in-memory synthetic sender fixtures were reported passing; no standalone test file was saved. Core implements two integrated positive cases (busy ingress and a same-scope report across SQL, each requiring exactly one send) and ten negative controls; final run evidence is pending. Android adds nine permission cases and four decoder cases (internally 21 senders × multipart), awaiting final Gradle evidence. Full / Native / PostgreSQL / CI and immutable source identity remain pending. Target is 0.1.4 / Android code8; final APK, deployment and release are not yet accepted.
- No real SMS / email / call probe was sent. Future natural service-SMS ingress and first forwarding remain unverified; old OTPs and NULL / suppressed / rejected / unknown outcomes are never backfilled or resent.
