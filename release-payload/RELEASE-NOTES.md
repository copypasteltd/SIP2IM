# v0.1.4 release notes / 发行说明

[简体中文](#简体中文) · [English](#english) · [验收 / Acceptance](https://github.com/copypasteltd/SIP2IM/blob/v0.1.4/docs/RELEASE-0.1.4.md) · [事件说明 / Incident](https://github.com/copypasteltd/SIP2IM/blob/v0.1.4/docs/incidents/20261205-sms-receive-forwarding.md)

## 简体中文

2026-12-05（Asia/Taipei）。本版修复 Android 服务短信当前权限与 QQ 新短信首次转发并发问题。服务端 0.1.4 已部署；正式 Android 0.1.4 / code8 已构建签名。当前手机未升级，不能用其旧调试包代表本版。

- Android 分开普通接收权限与 MIUI 服务 / 验证码短信权限。仅在 MIUI 与实际反射映射确认为 op10018 时定点处理；先读阻止范围、修复后读有效模式，命令成功或 `No operations.` 不能冒称已允许。
- 四语 UI 显示当前服务短信允许 / 阻止 / 未观测状态，不复用 7 天内旧绿 probe；一般权限全绿仍不等于 OTP 广播已进入 App。未知平台 / 映射不猜编号，不扩大授权。
- QQ 分离健康存储短暂 busy 与硬围栏；同 scope 正常状态更新不再仅因控制 revision 改变而废弃新短信首次交接。仅当前新短信有最多 1 秒稳定等待，保留强负面立即阻断与不明提交硬围栏。
- 账号 / 认证代次 / 连接、配对、策略、设备、ownership、断线和停止保护保留。不会扫描或补发旧验证码及旧 suppressed / rejected / unknown / NULL 记录；不新增 READ_SMS、默认短信角色或 inbox 回填，不改变通话 setup 布尔语义。
- 接收源码无发送方白名单，CN / HK 目标号码规范化不是发送方限制。15 个只读纯内存 sender fixtures 已反馈通过；新增 Android 权限 / decoder 及 Core 2 正向 / 10 负控回归的最终运行、全套与成品证据见验收页，不沿用旧发行数字。

服务短信 App 前缺口与 QQ 已入站后跳过是两个故障。MIUI 有效权限读回不证明未来服务短信送达；合成 race 确证也不能倒推某条历史事件的唯一原因。SMTP 250 / upstream accepted 不是收件箱或蜂窝送达。未发送真实短信、邮件或电话探测；未来自然服务短信端到端仍待观察；最终资产以同 Release 的摘要及下载复核为准。

验证：实际 Node 22.23.5：Core 1718 通过 / 8 条件跳过，Web 428、Protocol 43、QQ + 演示 148 通过；最终 Linux / Windows 各 61 原生检查、同 Linux 38 合成业务检查、PostgreSQL 42 迁移新装 / 升级通过。正式 Android 0.1.4 / code8 共 177 测试通过，Lint 0 errors / 51 warnings，原证书签名及版本核验通过。

## English

2026-12-05 (Asia/Taipei). This release fixes current Android service-SMS access and QQ new-SMS first-forward races. Server 0.1.4 is deployed; official Android 0.1.4 / code8 was built and signed. The phone was not updated; its old debug APK does not represent this release.

- Android distinguishes general receive-SMS permission from MIUI service / OTP access. Targeted remediation requires MIUI plus the exact reflected op10018 mapping, reads the blocked scope first and verifies effective access afterwards. Command success or `No operations.` is not permission proof.
- Four-language UI shows current allowed / blocked / unobserved service-SMS access rather than a seven-day-old green probe. General permissions do not prove OTP broadcast ingress. Unknown platform / mapping stays unobserved instead of guessing an operation or broadening access.
- QQ separates transient health-store busy from hard fences; an ordinary same-scope report no longer invalidates a new SMS’s first handoff solely through control revision. Only the current new SMS may wait up to one second for settling; strong negative states still block immediately and uncertain commits remain hard-fenced.
- Account / auth generation / connection, pair, policy, device, ownership, disconnect and shutdown guards remain. No old OTP or suppressed / rejected / unknown / NULL record is scanned or resent. No READ_SMS, default-SMS role, inbox backfill or change to call-setup boolean semantics is introduced.
- Inbound source has no sender whitelist; CN / HK destination normalization is not a sender restriction. Fifteen read-only, in-memory sender fixtures were reported passing. Final Android permission / decoder and Core two-positive / ten-negative regression runs, suites and artifact evidence are tracked on the acceptance page, not copied from an older release.

The pre-app service-SMS gap and post-ingress QQ suppression are distinct failures. Effective MIUI permission is not future receipt proof, and proven synthetic races do not identify one historical event’s sole cause. SMTP 250 / upstream accepted is not mailbox or cellular delivery. No real SMS, email or call probe was sent; future natural service-SMS end-to-end behavior remains unverified; verify final assets against the same Release digests and downloads.

Verification: Actual Node 22.23.5: Core 1718 passed / 8 conditional skips; Web 428, Protocol 43 and QQ + demo 148 passed. Final Linux / Windows binaries passed 61 native checks each; the same Linux binary passed 38 synthetic business checks, and PostgreSQL 42-migration fresh install / upgrade passed. Official Android 0.1.4 / code8 passed 177 tests, Lint (0 errors / 51 warnings), original-certificate signing and version verification.
