# v0.1.4 release acceptance / 发行验收

[简体中文](#简体中文) · [English](#english) · [发行说明 / Notes](<RELEASE-NOTES-0.1.4.md>) · [事件证据 / Incident](<incidents/20261205-sms-receive-forwarding.md>)

## 简体中文

2026-12-05（Asia/Taipei）。**最终构建与生产部署验收。** 服务端 0.1.4 / schema42 已部署，正式 Android 0.1.4 / code8 已冻结构建并以原证书签名；手机端 App 未更新。源码以不可变标签及 release-input.json 标识，归档以同 Release 的 SHA256SUMS 和下载复核为准。

### 范围与当前证据

| 项目 | 已知结果及限制 |
| --- | --- |
| 服务短信接收缺口 | 系统 inbox 有服务短信，但近期 Core 无对应入站；普通接收 op16=allow，MIUI 服务 op10018=ignore；实际 ROM DEX 确认映射 |
| 定点权限读回 | 仅该 App 包 / UID 的 op10018 改 allow；只读 Binder 有效检查 op16=0、op10018=0；不以空 shell 输出证明通过 |
| 发送方回归 | 15 个只读纯内存 sender fixtures 已反馈通过，未落盘独立测试文件；CN / HK 目标规范化不是收信过滤；文档任务未重跑 |
| QQ 集成正向 | busy 入站、SQL 等待跨同 scope 报告两例均 exactly one send；重复调用不补发，不能证明历史唯一原因 |
| QQ 负控 | 10 cases 全通过，含强负面、换账号 / epoch、离线 / 断线、停止、ownership、提交不明、配对 / 策略失效；另加无显式重验的 pair / policy 回复 2 例零发送 |
| Android 最终验收 | 新权限 11 cases、decoder 4 cases（内部 21 sender × multipart）；正式 release + protocol 共 177 通过，Lint 0 errors / 51 warnings；原证书 v1/v2、非 debug、包名与 code8 通过 |
| 全套 / Native / PostgreSQL / CI | 实际 Node 22.23.5：Core 1718 通过 / 8 条件跳过，Web 428、Protocol 43、QQ + 演示 148 通过；最终 Linux / Windows 各 61 原生检查、同 Linux 38 合成业务检查、PostgreSQL 42 迁移新装 / 升级通过。正式 Android 0.1.4 / code8 共 177 测试通过，Lint 0 errors / 51 warnings，原证书签名及版本核验通过。 GitHub 发布状态以发行页面为准。 |
| 不可变源码 / 资产 | 正式 APK SHA-256 `78db299aafa7d9eaa9f55df7ee133722cc1f42869f045e07ae5538769c0bd656`，原证书 `5bc3a78318492ee883f7175d41cff65e62082403a202413cdbffe76676c5845d`；最终 source / 归档摘要由同 Release 的 release-input.json / SHA256SUMS 标识 |
| 生产部署 / 正式 Release | 生产已备份并部署，最终二进制摘要 `9e11b07b50dd9c62413defdb0f244ed4fe4d9787ad24613b7a055d8e663de182`；42 迁移、单 owner、业务原行 / 邮件 revision4 / 秘密摘要保持，QQ worker 未动；正式发布另记录 |
| 真实未来服务短信 | 未主动发短信 / 邮件 / 电话探测；未来自然收信及首次转发尚未验证 |

### 不可放宽的修复边界

- Android 仅认 MIUI + 实际反射值 10018，先读阻止、后读有效允许；unknown / default / foreground / 空输出不冒绿。四语 UI 读当前状态，GatewayService 不借 7 天内旧绿 probe；不新增 READ_SMS、默认短信角色、inbox 回填，不改变通话 setup 布尔语义。
- QQ busy 与硬围栏分离；稳定身份 revision 与最多 1 秒等待只服务当前新短信第一次 handoff。强负面同步阻断、不明提交保持硬围栏，原账号 / epoch / 实例 / 连接、配对、策略、设备、ownership、断线及 shutdown 校验不削弱。
- 原行单向 handoff / 不重试语义保留；无旧 NULL / suppressed / rejected / unknown / OTP 扫描补发。新健康状态不能把旧终态改为待发。
- App 前缺口不是已抓到历史广播被 ROM 丢弃；当前新鲜 logged_in / needs_revalidation、无 latch 不是事件瞬间证明，TTL 等原因未被历史证据排除。SMTP 250 仅 upstream accepted，不是收件箱或蜂窝送达。

### 成品收口要求

1. 冻结 Android 与 Core 源码后，记录实际命令、退出码、版本、最终测试范围及条件跳过；不能把未冻结构建或重叠用例累加成验收。
2. 核对 code8、release 非 debug、原签名身份、资产摘要、不可变源码标签和下载内容；手机原位保数据升级需单独证据，不以证书相同替代。
3. 部署前核对状态并备份数据库、私有配置、原数据 / session；保留配对、业务记录及已启用邮件配置。回滚匹配数据库 / 文件 / 程序备份，不清记录、不补发旧短信。
4. 分开记录公开发行身份与线上实际身份。未来自然服务短信观察只保留安全元数据与固定转发结果；未经明确授权不发真实探测。

## English

2026-12-05 (Asia/Taipei). **Final-build and production-deployment acceptance.** Server 0.1.4 / schema42 is deployed; official Android 0.1.4 / code8 was frozen, built and signed with the original certificate. The phone was not updated. Immutable tag / release-input.json identifies source; same-Release SHA256SUMS and downloads identify assets.

| Item | Evidence and limit |
| --- | --- |
| Service-SMS gap | Device inbox contained service SMS absent from recent Core ingress; standard op16 allowed while verified MIUI op10018 ignored access |
| Targeted repair | Only the app’s package / UID op10018 changed; read-only effective Binder checks returned 0 for op16 and op10018, not an empty-shell-output pass |
| Sender coverage | 15 read-only in-memory fixtures reported passing, no standalone file saved; CN / HK destination normalization is not a sender filter; not rerun here |
| QQ positives | Busy ingress and same-scope report across SQL both passed with one send and no replay; not proof of the sole historical cause |
| QQ negatives | Ten negative cases passed; two additional pair / policy reply tests without explicit revalidation also produced zero sends |
| Android | 11 permission cases plus 4 decoder cases (internally 21 senders × multipart); official release + protocol 177 passed, Lint 0 errors / 51 warnings, original v1/v2 signer, non-debug package/version verified |
| Final suites / Native / PostgreSQL / CI | Actual Node 22.23.5: Core 1718 passed / 8 conditional skips; Web 428, Protocol 43 and QQ + demo 148 passed. Final Linux / Windows binaries passed 61 native checks each; the same Linux binary passed 38 synthetic business checks, and PostgreSQL 42-migration fresh install / upgrade passed. Official Android 0.1.4 / code8 passed 177 tests, Lint (0 errors / 51 warnings), original-certificate signing and version verification. GitHub publication is recorded on the release page. |
| Source / artifacts | APK SHA-256 `78db299aafa7d9eaa9f55df7ee133722cc1f42869f045e07ae5538769c0bd656`; original signer verified; source and asset digests are identified by same-Release metadata |
| Deployment / formal Release | Backed up and deployed; final binary matches accepted SHA-256, schema42, single owner, records/pairing/mail revision4/secrets preserved and QQ worker untouched; publication recorded separately |
| Future real SMS | No active SMS / email / call probe sent; natural service-SMS receipt and first forwarding remain unverified |

Android requires MIUI plus the exact mapping, read-before-repair and effective readback; unknown is not green. Current UI / service state replaces an old probe without READ_SMS, default-SMS role, inbox backfill or changed call-setup boolean semantics. QQ separates busy from hard fences and waits at most one second for this new SMS’s first handoff, preserving synchronous negative blocking, uncertain-commit fencing and all identity / pair / policy / device / ownership / disconnect / shutdown guards. No old outcomes or OTPs are scanned or resent.

No historical ROM broadcast loss was captured. A later fresh logged_in / needs_revalidation snapshot without a latch does not exclude event-time TTL or other admission conditions. SMTP 250 is upstream acceptance only. Freeze source before recording final commands / exits / skips; verify code8, non-debug original signing identity, asset digests, immutable tag and downloads. Same signer alone is not in-place data-preserving upgrade acceptance.

Before deployment, verify state and back up database, private configuration and original data / sessions; preserve pairing, business records and enabled mail configuration. Rollback needs matching database / files / program backups. Record release and deployed identities separately. Future natural-SMS observations retain safe metadata only; no real probes without explicit authorization.
