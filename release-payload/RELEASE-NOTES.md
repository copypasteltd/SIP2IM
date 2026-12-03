# v0.1.3 release notes / 发行说明

[简体中文](#简体中文) · [English](#english) · [验收 / Acceptance](https://github.com/copypasteltd/SIP2IM/blob/v0.1.3/docs/RELEASE-0.1.3.md) · [安装 / Installation](https://github.com/copypasteltd/SIP2IM/blob/v0.1.3/docs/INSTALL.md)

## 简体中文

2026-12-03（Asia/Taipei）。本版修复 QQ 失效登录态无法自动回到可扫码状态的问题。

- QQ 确认认证失效后，系统自动退出失效旧登录态并通过公开 NapCat worker 重建新二维码，无需手动退出或解绑；配对、账号、session 和业务数据保留，用户只需扫码确认。每个确认失败自动重建一次，API ACK 不算登录成功。
- 公开 restart / refresh 只发一次，然后有界只读观察。只有新 worker 的 waiting_qrcode、isLogin=false、isOffline=false、coreReady=false、qrLoginAccepted=false 与新 QR URL 才是待扫码证据；API ACK / 普通 online / 旧二维码均不算登录。
- 用户扫码后，仍须同账号、同操作 / 连接的 ready / coreReady=true、新 authEpoch 与期限匹配，才解除认证阻断并进入业务待验证；不会补发旧消息，不做真实消息、SMS 或电话探测。
- 42 个迁移：0042 只在当前 QQ channel 增加固定失败标记，每个确认失败一次自动恢复。Core 持独占 ownership，先精确退役旧 QQ 控制操作并落审计再监听；retired_unknown 保留原执行未知。明确未派发的本地竞争可精确清 claim 后继续，不重复不明 handoff。
- 私有身份缓存只保存 accountId，不保存票据、秘密或认证证明。现有配对、账号、session、业务记录及已启用邮件 revision3 / 代次和秘密摘要保留；新邮件配置默认关闭。
- 实际 Node 22：Core 1697 pass / 8 条件 skip、Web 428 全过、QQ 134、Protocol 43；Linux / Windows 最终原生检查各 61 项及 PostgreSQL 42 迁移新装 / 升级各通过。正式 APK 0.1.3 / code7 构建、Lint 与原证书签名通过，业务 UI 不变。 线上公开 worker 约 6 秒产生新 QR，真实浏览器自动显示 256×256 PNG，无需退出、解绑或额外读取步骤；二维码与凭据不进入仓库。

下载同一 Release 的五个主资产与 SHA256SUMS / release-input.json / release-apk.json 核对。正式 APK 仅版本元数据变化，未安装或升级用户手机；扫码确认仍由用户完成，不声明真实 QQ 登录、消息送达或双向音频通过。

## English

2026-12-03 (Asia/Taipei). This release fixes invalid QQ sessions failing to return automatically to a scannable login flow.

- After confirmed QQ authentication failure, SIP2IM automatically retires the invalid session and rebuilds the public NapCat worker to display a fresh QR. No manual logout or unpairing is required; pairing, account, session and business data remain. The user only scans and confirms. Each confirmed failure gets one automatic rebuild; API ACK is not login.
- Send public restart / refresh once, then perform bounded read-only observations. Fresh-worker waiting_qrcode, isLogin=false, isOffline=false, coreReady=false, qrLoginAccepted=false and a changed QR URL establish waiting for scan; ACK / ordinary online / cached QR never establish login.
- After the user scans, same-account ready / coreReady=true, a changed authEpoch and the matching recovery operation / connection / deadline are required before authenticated-but-business-unverified. Old messages are never resent; no real message, SMS or call probe was run.
- Migration count is 42: 0042 adds one fixed current QQ failure marker. Under exclusive ownership, startup retires and audits exact old QQ controls before listening; retired_unknown preserves original outcome uncertainty. A proven locally unsent race may clear only its exact claim; uncertain handoff is never repeated.
- Private identity cache stores accountId only, not tickets, secrets or login proof. Pairing, account, session, business records and enabled mail revision3 / generation / secret-set state remain; fresh mail configuration defaults off.
- Actual Node 22: Core 1697 pass / 8 conditional skips, Web 428, QQ 134 and Protocol 43; final Linux / Windows native checks each passed 61, and PostgreSQL 42-migration fresh install / upgrade each passed. Official Android 0.1.3 / code7 passed build / Lint / unchanged-certificate signing; business UI is unchanged. Live public worker rebuild produced a fresh QR in about six seconds; the real browser automatically displayed a 256×256 PNG without logout, unpairing or extra read steps. QR payloads and credentials are excluded from the repository.

Verify the same Release’s five main assets with SHA256SUMS / release-input.json / release-apk.json. APK changes version metadata only; no user-phone install or upgrade was performed. Scanning remains the user’s action; successful real QQ login, delivery and two-way audio are not claimed.
