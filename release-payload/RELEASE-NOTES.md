# SIP2IM v0.1.2 / 发布说明

[简体中文](#简体中文) · [English](#english) · [验收 / Acceptance](https://github.com/copypasteltd/SIP2IM/blob/v0.1.2/docs/RELEASE-0.1.2.md) · [安装 / Installation](https://github.com/copypasteltd/SIP2IM/blob/v0.1.2/docs/INSTALL.md)

## 简体中文

v0.1.2 将邮件扩展和 QQ 重新登录修复纳入正式发行。Core、Web、协议与 QQ 适配器统一版本；Android 为0.1.2 / versionCode6。历史 v0.1.0 / v0.1.1 标签和资产保留。

- **新增邮件渠道。** SMTP 转发新收到的短信、发送活动告警及提醒；专用 POP3 邮箱接收绑定安装/配置代次/有效期/设备/SIM的 HMAC 短信指令。独立四语 /email 页面管理配置、健康和结果。新配置全部默认关闭，升级保留现有配置与秘密；严格 TLS/STARTTLS，不支持明文降级。首次收取只建立基线，旧邮件不执行，未知结果不自动重试。[邮件操作](https://github.com/copypasteltd/SIP2IM/blob/v0.1.2/docs/EMAIL.md)
- **修复 QQ 重新登录无反馈。** Core 完整传递原登录操作ID；登录中的二维码状态与发送鉴权阻断分开，旧错误不会被重新播放而拒收二维码。后台明确显示发送中、超时、操作状态与确切终态；释放需匹配同编号审计，不因刷新页面清掉未知操作。[修复记录](https://github.com/copypasteltd/SIP2IM/blob/v0.1.2/docs/deployments/20261203-qq-relogin-2fff7fb.md)
- **显示真实的二维码限制。** NapCat 报告会话仍在线时会拒绝新二维码，页面现在说明原因和处理步骤。用户须在官方QQ退出这台桌面会话后，手动刷新并扫码；系统不自动退出、重启QQ或将缓存二维码当作新认证。只有当前操作的新鲜公开完成证据才能进入“恢复待验证”。
- **41 个数据库迁移。** 0039/0040 增加有界当前邮件配置、邮箱状态及原短信/活动告警结果；0041支持明确退役旧控制连接后的 retired_unknown。它仍表示原执行结果未知，不是成功或确定未执行。迁移不自动释放操作、不回填旧意图、不补发旧消息。
- **Android 更新。** 正式证书不变，versionCode5→6；除版本元数据与一处无行为变化的缩进修正外，手机业务和UI不变。本轮完成正式构建、Lint和签名核验，未安装或升级用户手机。

从 [v0.1.2 Release](https://github.com/copypasteltd/SIP2IM/releases/tag/v0.1.2) 下载并核对同页 SHA256SUMS：

| 成品 | 文件 |
| --- | --- |
| Linux x64 / Bun baseline | sip2im-0.1.2-linux-x64.tar.gz |
| Windows x64 | sip2im-0.1.2-windows-x64.zip |
| 独立 Web | sip2im-0.1.2-web.zip |
| 后端源码及 Node dist | sip2im-0.1.2-backend-source.tar.gz |
| 正式 Android | SIP2IM-v0.1.2-android.apk |

原生服务器包内含 Core、Web、41迁移、Argon2和运行时；PostgreSQL与QQ/Telegram/NapCat/Asterisk等可选组件仍外置。Windows不支持QQ/TG Unix IPC或本版SIP/Asterisk集成。保留包内第三方许可说明。Android证书SHA256为5bc3a78318492ee883f7175d41cff65e62082403a202413cdbffe76676c5845d；正式code5可在同证书条件下升级，debug签名不兼容时停止，不卸载或清数据强行覆盖。

**升级：** 停止Core和相关适配器、备份数据库及完整私有目录，保留原绝对data-dir。v0.1.1的38迁移增至41；现有schema41部署只核对版本，不重置邮件。先Core/Web，再QQ适配器。迁移后回滚须数据库与文件同点恢复，先保留上线后新增业务，不能只换旧二进制。

**本版验证：** 实际Node22.23.5：Protocol43、QQ111、演示14、Core1688通过/8条件跳过、Web408全通过。两项真实PostgreSQL升级/新装通过；最终Linux/Windows各61项原生验收通过，同Linux二进制另38项合成业务检查。正式APK构建、Lint、签名和版本核验通过。生产已运行同一Linux二进制，保留用户已启用邮件配置和业务记录。完整命令、摘要与范围见[验收](https://github.com/copypasteltd/SIP2IM/blob/v0.1.2/docs/RELEASE-0.1.2.md)。

QQ在线、二维码、HTTP200、ACK或SMTP250都不是送达/语音成功证明。本轮没有发送真实消息、短信、邮件或电话，没有替用户退出/扫码，也没有手机原位升级测试；既有QQ认证阻断仍由用户实际重新认证处理。

## English

v0.1.2 formally includes mail workflows and the QQ re-login repair. Core, Web, protocol and QQ adapter use one version; Android is0.1.2 / versionCode6. Historical tags and assets are preserved.

- **Mail channel:** SMTP forwards new incoming SMS and current alert reminders. A dedicated POP3 mailbox accepts only scoped, expiring HMAC commands for explicit devices/SIMs. The independent four-language /email page manages configuration, health and results. Fresh defaults are off; upgrades preserve existing configuration and secrets. Verified TLS/mandatory STARTTLS is required. Initial polling creates a baseline without executing old mail; uncertain outcomes never automatically retry.
- **QQ re-login feedback:** Preserve the durable operation ID through Core admission and keep pending QR flow separate from sticky sending-authentication failure. The UI shows bounded requests and exact operation/audit reconciliation; page reload does not erase unknown work.
- **Honest QR limitations:** Public NapCat refuses a fresh QR while it reports QQ online. The UI now explains that the user must sign out of the desktop session through official QQ before manually refreshing and scanning. No implicit logout, restart or cached-QR recovery occurs. Only current correlated fresh evidence permits revalidation.
- **41 migrations:**0039/0040 add bounded mail state and fixed results on original SMS/current alerts;0041 supports retired_unknown after explicit old-control retirement. The original outcome remains unknown. Migration does not release work, backfill historical intents or resend old messages.
- **Android:** Same release certificate, code5→6, metadata plus a whitespace-only Lint correction. App behavior/UI are unchanged. Official build, Lint and signature checks passed; no user phone installation or upgrade was performed.

The [v0.1.2 Release](https://github.com/copypasteltd/SIP2IM/releases/tag/v0.1.2) provides Linux/Windows native packages, separate Web, backend source/dist and the official APK listed above, with SHA256SUMS and release-input.json. Native packages include Core/Web/41migrations/Argon2/runtime; PostgreSQL and optional platform runtimes remain external. Windows does not support QQ/TG Unix IPC or this SIP/Asterisk integration. Retain license notices. The official APK certificate remains5bc3a78318492ee883f7175d41cff65e62082403a202413cdbffe76676c5845d; never uninstall or clear data to force a debug/release signature mismatch.

Stop writers and back up the complete database/private files before upgrading. Keep the original absolute data directory, upgrade Core/Web before QQ, and preserve explicitly enabled mail settings. A38→41 migration is additive; an existing41deployment does not reset configuration. Rollback requires a matched database/files point after preserving later writes, not an old binary alone.

Actual Node22.23.5 passed Protocol43, QQ111, demo14, Core1688 with8conditional skips and Web408. Separate PostgreSQL install/upgrade checks passed; final Linux/Windows binaries each passed61native checks, and the same Linux binary passed38synthetic business checks. APK build/Lint/signature/version passed. Production runs the same Linux binary with existing enabled mail settings and business rows preserved. See [acceptance](https://github.com/copypasteltd/SIP2IM/blob/v0.1.2/docs/RELEASE-0.1.2.md) for exact evidence and limits.

Online/QR/HTTP200/ACK/SMTP250 do not prove delivery, reauthentication or voice. No real message, SMS, email, call, QQ logout/scan or physical-phone upgrade test was performed for this release. The user still controls actual QQ reauthentication.
