# SIP2IM v0.1.1 release notes / 发布说明

[简体中文](#简体中文) · [English](#english) · [Acceptance / 验收状态](https://github.com/copypasteltd/SIP2IM/blob/v0.1.1/docs/RELEASE-0.1.1.md)

## 简体中文

> **v0.1.1 修复版发布说明。** 成品验收、签名与独立升级检查已完成；文件身份以同发布 `SHA256SUMS` / `release-input.json` 为准。 不将 v0.1.0 的验收数字或旧截图冒作本版结果；[v0.1.0 历史发行](https://github.com/copypasteltd/SIP2IM/blob/v0.1.1/docs/RELEASE-0.1.0.md)及资产不覆盖。

### 0.1.1 更新了什么

- **分清健康层级。** `/api/health` 保留旧 DB / IPC 兼容，不再作为平台业务总绿灯；`/livez` 看进程，`/readyz` 看 Core DB / ownership 并返回 200 / 503。管理员鉴权 `/api/business-health` 与 `/api/channels` 共用 `businessHealth`，顶栏、仪表盘、全局提示和渠道卡使用同一业务语义。
- **QQ w21 不再被 online 刷绿。** 有界结构化错误区分认证失效、本地 OneBot API 凭据、拒绝、未知和受理。确认的 w21 / kernel -10003 在当前渠道持久阻断该账号新外发；普通 online、IPC / Core / adapter 重启、TTL、登录 / 启动 ACK 或确认告警不能清除。
- **恢复有证据边界。** 仅当前账号 / 连接 / 原恢复操作内的新鲜公开 QR 完成证据才可进入“认证完成，业务未验证”；缓存 online 与“已开始登录”不是恢复。无定期真实消息探测，不自动重新登录或补发旧消息。用户真实 QQ 恢复仍是单独授权运维，本版不宣称生产已恢复。
- **原短信看得见转发结果。** QQ / Telegram 在原收信上分别显示未观测、跳过、拒绝、未知、上游已受理（送达未确认）；旧 NULL 不是待发。新意图 single handoff / noRetry，重启或健康恢复不补发。设备收信 ACK 不等平台；不新增消息副本、日志或投递台账（D08）。
- **兼容时不假绿。** 已启用旧 QQ adapter 未提供业务证据时是 unknown / legacy；未启用为 disabled，原 featureReadback 只表示本地前提。四语言 Graphite 明暗 / 移动端同步语义，不把文本受理外推语音或送达。

### 下载与安装

从 [v0.1.1 Release](https://github.com/copypasteltd/SIP2IM/releases/tag/v0.1.1) 的 Assets 选择同版本成品，以同页 SHA256SUMS 核对最终下载文件：

| 成品 | 资产名 |
| --- | --- |
| Bun Linux x64 baseline | `sip2im-0.1.1-linux-x64.tar.gz` |
| Bun Windows x64 | `sip2im-0.1.1-windows-x64.zip` |
| 独立 Web | `sip2im-0.1.1-web.zip` |
| 后端源码 | `sip2im-0.1.1-backend-source.tar.gz` |
| 正式 Android | `SIP2IM-v0.1.1-android.apk`，0.1.1 / code 5 |

服务器成品内嵌 Core / Web / **38 个迁移** / Argon2 / 运行时，无需 Node / Bun / npm；PostgreSQL 15+ 和平台后端仍外置。Windows 不支持 QQ / TG Unix IPC 或本版 SIP / Asterisk 集成。第三方运行时许可随包保留。首次安装和手机网络步骤见[安装](https://github.com/copypasteltd/SIP2IM/blob/v0.1.1/docs/INSTALL.md)与[快速开始](https://github.com/copypasteltd/SIP2IM/blob/v0.1.1/docs/QUICKSTART.md)。

Android code 5 **只更新版本元数据**，沿用正式证书 SHA-256 `5bc3a78318492ee883f7175d41cff65e62082403a202413cdbffe76676c5845d`。核验 `SHA256SUMS` 与 `release-apk.json` 后可原位升级同证书正式 code 4 并保留数据；正式构建 / Lint / 签名与独立 code 4→5 原位升级 QA 已通过，见[本版验收](https://github.com/copypasteltd/SIP2IM/blob/v0.1.1/docs/RELEASE-0.1.1.md)。不能覆盖 debug，遇不兼容停止，不卸载 / 清绑定或队列。

### 从 0.1.0 升级

停止 Core / 适配器并备份数据库、完整私有目录、session、录音及外部路径。使用原绝对数据目录，先 Core + Web 再 QQ adapter；0037 当前健康和 0038 原收信结果使迁移 **36 → 38**。不回填旧意图、不补发旧短信。迁移后回滚必须数据库与文件同点恢复，旧 Core 不认识认证阻断，不得静默降级重新放开发送。

### 验证状态与素材

已确认实际 Node 22.23.5：Protocol 41/41、QQ 94/94；Core 193 files / 1389 cases 为 1383 pass / 6 条件 skip，exit 0。两项真实 PG integration 各通过；最终 Linux / Windows 二进制各 54 检查、同 Linux 二进制 38 合成业务检查通过。8 个健康画面已实际采集。release guards：Python 53/53、Node helpers 22 pass / 1 POSIX skip。Web 最终 **49 files / 339 cases 全通过，exit 0**，类型与四语检查通过；旧 fixture 修复后完整重跑，不是合并两批。69 health / 20 realtime 为重叠子集，不相加。**Core / Web 与正式 APK 构建、Lint、签名、独立真机原位升级 QA 全部通过**。精确命令、范围及二进制摘要见[验收报告](https://github.com/copypasteltd/SIP2IM/blob/v0.1.1/docs/RELEASE-0.1.1.md)。无生产部署或真实 QQ 恢复声明。

8 个 Web 健康画面已用原生 headless Edge / 合成数据采集并逐图读回，路径见[本版验收](https://github.com/copypasteltd/SIP2IM/blob/v0.1.1/docs/RELEASE-0.1.1.md)；两张 mobile 别名不增加计数，浅色手机为渠道、深色手机为仪表盘。旧 13 张 code 4 App 图保留历史；code 5 的独立正式签名 QA 真机原位升级已验，保留安装时间、UID、数据目录标识和 English / Dark 设置；不把旧图当新版本验收。

## English

> **v0.1.1 fix release notes.** Artifact acceptance, signatures and isolated upgrade QA are complete; verify exact file identity using the same release SHA256SUMS / release-input.json. [v0.1.0 acceptance](https://github.com/copypasteltd/SIP2IM/blob/v0.1.1/docs/RELEASE-0.1.0.md) and assets remain historical, not overwritten or relabeled as this release.

### What changed

- **Layered health:** legacy `/api/health` remains DB / IPC only, not an all-business green light. `/livez` checks process response; `/readyz` checks Core DB / ownership with 200 / 503. Admin-authenticated `/api/business-health` and `/api/channels` share `businessHealth`; header, banner, dashboard and channels show the same semantics.
- **Sticky QQ authentication failure:** bounded structured results separate authentication, local OneBot API credentials, rejection, unknown and acceptance. Confirmed w21 / kernel -10003 blocks that account’s new outbound actions across restart / reconnect. Online, TTL, old success, login / start ACK and alert acknowledgement cannot clear it.
- **Evidence-based recovery:** fresh public-QR completion must match the current account / connection / original recovery operation. Completion means authenticated, business unverified; cached online and login-start acknowledgement are insufficient. No periodic real-message probe, automatic login or old-message resend. Real QQ account recovery is separately authorized operations, not claimed here.
- **Original-SMS forwarding results:** separate QQ / Telegram unobserved, suppressed, rejected, unknown and upstream-accepted (delivery unconfirmed) outcomes. Legacy NULL is not queued. New intents are single handoff / noRetry, never resent on restart or healthier status. Device event ACK stays independent. No body copy, log or delivery ledger is added (D08).
- **Honest compatibility and UI:** an enabled old QQ adapter without business evidence is unknown / legacy, not green. Disabled is disabled; featureReadback is prerequisites only. Four-language Graphite light / dark / mobile semantics do not extrapolate text acceptance into voice or delivery.

### Assets and upgrade

[v0.1.1 Release](https://github.com/copypasteltd/SIP2IM/releases/tag/v0.1.1) targets `sip2im-0.1.1-linux-x64.tar.gz`, `sip2im-0.1.1-windows-x64.zip`, `sip2im-0.1.1-web.zip`, `sip2im-0.1.1-backend-source.tar.gz` and `SIP2IM-v0.1.1-android.apk`; verify exact bytes and hashes against the same release SHA256SUMS. Bun binaries embed Core, Web, **38 migrations**, Argon2 and runtime. PostgreSQL 15+ and optional platform / Asterisk backends remain external. Windows has no QQ / TG Unix IPC or this SIP / Asterisk integration. Retain runtime license notices. See [Installation](https://github.com/copypasteltd/SIP2IM/blob/v0.1.1/docs/INSTALL.md) and [Quick start](https://github.com/copypasteltd/SIP2IM/blob/v0.1.1/docs/QUICKSTART.md).

Android **0.1.1 / code 5 changes version metadata only**, keeping release certificate SHA-256 `5bc3a78318492ee883f7175d41cff65e62082403a202413cdbffe76676c5845d`. After matching same-release `SHA256SUMS` and `release-apk.json`, it can upgrade same-certificate release code 4 in place, preserving data; official build, Lint, signature and isolated data-preserving code 4→5 physical-device upgrade QA passed. Debug signatures remain incompatible: stop and preserve binding / queues, never uninstall or clear data to force installation.

Stop writers and back up PostgreSQL, the complete private directory, sessions, recordings and external paths. Upgrade Core + Web before QQ adapter, using the original absolute data directory. 0037 current health and 0038 original-SMS results bring **36 → 38 migrations** without backfilling or resending old SMS. After migration, rollback needs the matching database-and-files snapshot. Old Core does not understand the latch; never silently downgrade and reopen sending under known authentication failure.

### Evidence and screenshots

Actual Node 22.23.5 passed Protocol 41/41, QQ 94/94 and Core 193 files / 1389 cases: 1383 pass / 6 conditional skips, exit 0. Two real-PG integrations passed separately; final Linux / Windows binaries each passed 54 checks and the same Linux binary passed 38 synthetic business checks. Eight health views were captured. Release guards passed Python 53/53 and Node helpers 22 with 1 POSIX skip. Final Web passed **49 files / 339 cases, exit 0**, with type and four-language checks passing. It was a complete rerun after fixture corrections, not merged batches; 69 health / 20 realtime are overlapping subsets, not extra cases. Final Core / Web and official APK builds, Lint, signature and isolated in-place upgrade QA passed. See [acceptance](https://github.com/copypasteltd/SIP2IM/blob/v0.1.1/docs/RELEASE-0.1.1.md) for exact scope. No production or live-QQ recovery is claimed.

Eight synthetic Web health views were captured in native headless Edge and read visually; paths are in [acceptance](https://github.com/copypasteltd/SIP2IM/blob/v0.1.1/docs/RELEASE-0.1.1.md). Two mobile aliases are not extra views; light mobile is Channels and dark mobile is Dashboard. The old 13 code-4 App images remain historical references; code-5 isolated release-signed physical-device QA passed eight in-place upgrade checks; UI is unchanged apart from version metadata.
