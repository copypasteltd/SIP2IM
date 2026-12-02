# v0.1.1 release acceptance / 发行验收

[简体中文](#简体中文) · [English](#english) · [Release notes / 发布说明](<RELEASE-NOTES-0.1.1.md>) · [Installation / 安装](<INSTALL.md>)

## 简体中文

### 状态与范围

> **v0.1.1 发布验收记录。** 日期：2026-12-03（Asia/Taipei）。源码在基线 `ee198a6bcd6594a51d6a61efe19cbc95f5faa014`（v0.1.0）上修复；最终身份以 `v0.1.1` tag 和同发布 `release-input.json` 为准，归档摘要见 `SHA256SUMS`。Protocol、QQ、Core、Web、真实 PG、最终原生二进制、正式 APK 及独立原位升级 QA 的实测结果见下表。本文件不是生产部署或真实 QQ 恢复证明。旧 [v0.1.0 验收](<RELEASE-0.1.0.md>)、[发布说明](<RELEASE-NOTES-0.1.0.md>)及其资产保留历史，不覆盖。

本版范围是渠道业务健康闭环与原收信结果的准确投影：Core、协议、QQ adapter、四语 Graphite Web、Bun Linux / Windows 成品及 **Android 0.1.1 / versionCode 5** 统一版本。Android 仅版本元数据变化；不得从其版本号宣称新增 UI / 业务能力。实际恢复用户 QQ 账号是单独运维，本轮仓库改动不等于生产 QQ 已重新认证或发信已恢复。

### 成品目标与签名

| 资产（实际字节与摘要以同发布 SHA256SUMS / release-input.json 为准） | 范围 |
| --- | --- |
| `sip2im-0.1.1-linux-x64.tar.gz` | Bun x64 baseline、原生 Linux x86_64 / glibc；包含 Core / Web / **38 个迁移** / Argon2 / 运行时 |
| `sip2im-0.1.1-windows-x64.zip` | 同样自包含的原生 Windows x64 Core / Web；不支持 QQ / TG Unix IPC 及本版 SIP / Asterisk 集成 |
| `sip2im-0.1.1-web.zip` | 自定义部署的独立 Web |
| `sip2im-0.1.1-backend-source.tar.gz` | 后端源码 / Node 构建路径，不是自包含执行文件 |
| `SIP2IM-v0.1.1-android.apk` | 正式签名 0.1.1 / code 5，仅版本元数据变化 |

两套服务器成品均不包含 PostgreSQL、QQ / Telegram 后端、Python、ntgcalls、NapCat、Koishi 或 Asterisk。PostgreSQL 15+ 仍须外置；一个库仅一个 Core，原生系统工具，不使用 Docker / WSL / Android 模拟器。Linux 目标为 Ubuntu 22.04 x86_64 / glibc 2.35；glibc 2.28、musl / Alpine、ARM 不因此得到本版实测结论。Bun 与第三方 notices 沿用各自许可，不以项目 MIT 替代。

APK 沿用 v0.1.0 正式证书 SHA-256：`5bc3a78318492ee883f7175d41cff65e62082403a202413cdbffe76676c5845d`。最终 APK 须与同发布的 `release-apk.json`、`SHA256SUMS` 核对。**正式 code 4 → 同证书 code 5** 可原位升级并保留数据，独立正式签名 QA 包已在真机完成 code 4→5 原位升级，安装时间、UID、数据 inode、English 与 Dark 设置均保留；debug 签名不兼容，禁止卸载 / 清数据强行覆盖，保留绑定与队列。

### 健康分层与修复边界

| 读回 | 语义 |
| --- | --- |
| `GET /api/health` | 旧 DB / IPC 兼容；`ok` 是 DB，adapter online 是 IPC。`X-SIP2IM-Health-Scope: legacy-db-ipc`，不监控平台业务总绿 |
| `GET /livez` | 进程响应 / 停机状态，不验证 QQ 或 DB |
| `GET /readyz` | Core DB、独占 ownership、未停止接纳；就绪 `200`，否则 `503`。可选 QQ 故障不制造 Core 重启风暴 |
| 管理员鉴权 `GET /api/business-health` / `GET /api/channels` | 同一个渠道 `businessHealth` 投影、同会话前后复核、`no-store`；HTTP 200 仅表示读取成功 |

- 顶栏、全局提示、仪表盘和渠道页共享业务投影；分开连接、账号报告、认证、各 SMS lane、观测时间 / 来源 / 陈旧与建议动作。旧 QQ 缺 businessHealth 为 **unknown / legacy**，不是绿色；disabled 不当全站故障，local_ready 不当业务成功。
- HTTP 200 不覆盖 OneBot / EventRet 拒绝。固定安全分类区分认证、API 凭据、拒绝、未知与上游受理；不保存 raw stack、token、QR、消息副本或自由异常正文。
- 同账号的确认 **w21 / kernel -10003 / QQ_AUTH_REQUIRED** 锁存在当前 channel，跨 Core / adapter 重启和 IPC reconnect 保留。普通 online、旧成功、TTL、禁用再启用、登录 / 启动 ACK、确认告警均不得清除。持久化未知继续围住新发送，不冒称未确认写入已跨崩溃保存。
- 可信恢复须是当前账号、连接、原恢复操作与期限内的新鲜公开 QR 未登录 → 已登录证据、新 authEpoch、且无较新失败；缓存 online 或启动 ACK 不够。完成后仅 needs_revalidation；将来正常业务的关联上游受理不是送达 / 语音证明。**无定期真实消息探测，无自动补发旧短信。**
- 0037 在现有 channel 每平台一行新增固定健康；0038 在原 sms_message 新增 QQ / Telegram 两个固定结果，合计 **38 个迁移，不是 36**。无新日志、审计、投递历史或台账，符合 D08。
- 旧 `NULL` 是 not_observed，不是 pending；新收信意图 single handoff / noRetry。prepared / handoff 的启动收口不继续发送；结果区分跳过、拒绝、未知、上游受理（delivery unobserved）。设备入站 ACK 独立，不等待平台。

源码与细则见[当前实现说明](<IMPLEMENTATION.md>)，恢复流程见[安装](<INSTALL.md>)。原[评估方案](<design/20261202-业务健康检查评估与更新方案.md>)描述修复前缺陷、旧测试与建议，不代表这次修复已经验收。

### 已确认验证与剩余待项

**最终已确认回归使用实际 Node.js 22.23.5**，在源码声明 `>=20.19 <23` 范围内。早期 Node 24 检查是补充，不代替这批 Node 22 结果。下表由集成负责人执行并确认；文档 agent 回读了 Core、QQ、两项 PG 及原生验收摘要，没有自行重跑产品测试或访问真实账号。Core 主套件的条件 skip 与独立 opt-in PG 运行分别记录，数字不重复相加。

| 验证项 | 实际命令 / runner | 精确结果 | 范围与限制 |
| --- | --- | --- | --- |
| Protocol 全量 | Node 22.23.5；在 packages/protocol 运行 tsc 与 Node test，见下方命令 | **41/41 pass，exit 0** | adapter 业务 schema 独立，不改变 device ACK |
| QQ adapter 全量 | Node 22.23.5；`node --test adapters/qq/test/*.test.mjs` | **94/94 pass，0 fail，0 skip，exit 0** | mock OneBot / QR；包含认证竞态与未知状态不伪造 logged_out；无真实账号 |
| Core 全量 | Node 22.23.5；193 files，单 worker，见下方命令 | **1383 pass / 6 条件 skip / 1389 cases，exit 0**；189 files pass、4 files skip | 覆盖 HTTP / Store / runtime / login / SMS；此前 wiring regex 失败修复后最终重跑，非忽略失败 |
| PG 新装 / 0038 CAS 与 single handoff | Node 22.23.5；专用回环空库，显式 opt-in [SMS integration](<../core/test/sms-forward-results.integration.test.ts>) | **1/1 integration pass，exit 0** | 真实 38 迁移、严格 JSON / CAS、一次 handoff；独立于 Core 主套件 skip，不重复加总 |
| PG 36→38 升级 / old NULL / Store 重启 | Node 22.23.5；独立空库种入 v0.1.0 合成历史，再运行 [upgrade integration](<../core/test/health-upgrade.integration.test.ts>) | **1/1 integration pass，exit 0** | 原 NULL 不回填；真实数据库读回与 Store 重建后 auth latch 保留；不访问生产库 |
| Web 最终完整回归 | 实际 Node 22.23.5；49 files / 339 cases | **339/339 pass，49 files pass，exit 0**；类型与四语检查通过 | 旧 setup / SMS summary fixture 修复后重新执行完整套件，不是拼接两批结果；69 health / 20 realtime 为重叠子集，不额外相加 |
| Core / Web 构建 | Node 22.23.5；Core tsc / tsup、Web tsc / Vite | **Core tsc / tsup、Web tsc / Vite 全部通过，exit 0**；Web **249 modules**；最终实时提示已进入同一组受验收二进制，最终归档由 repack 重读文档 | 以最终归档重新核对摘要，不能用旧归档哈希代表重打包 |
| Windows 最终原生二进制首装 / 健康鉴权 | native Python + 专用 PG；`python tools/release/native-smoke.py`，敏感配置经 stdin | **54/54 checks pass，ok:true** | 新装 38 迁移、自检 / Argon2、安装移交、静态 / 私有资源、健康 / 鉴权与重启；不是登录任务注册或生产验收 |
| Linux 最终原生二进制首装 / 健康鉴权 | 原生 Ubuntu / PG，Python 同一 native-smoke 入口 | **54/54 checks pass，ok:true** | 同范围；实际 Linux 二进制 SHA-256 见下方，不使用 Docker / WSL |
| Linux 最终二进制合成业务端到端 | 原生 Python 3.10 + psql；`python3 native-business-smoke.py --dedicated`，配置经 stdin | **38/38 checks pass** | 公开 adapter / device 入口 + 真实专用 PG；w21、online / restart 不清、拒绝投影、duplicate / NULL 不发、fresh suppression、原配置不变；无真实 QQ / SIM |
| Release guards | 原生 Python guards；Node helpers | **Python 53/53 pass**（20 native-business fixtures + 33 payload guards）；**Node helpers 22 pass / 1 POSIX skip** | 本批负责人确认；不代表 APK 或全部 Web 通过 |
| 正式 APK 构建 / Lint / 签名 / code | 原生 Gradle 8.14.3 / AGP 8.7.3；apksigner + aapt | **Release / Lint / v1+v2 签名 / 非 debug / 包名 / 0.1.1 code 5 全部通过，exit 0** | 首轮 AAPT2 停滞被确认终止；匹配缓存编译器的正规重试成功；证书不变、仅版本元数据 |
| 同证书 code 4 → code 5 QA | 原生真机，独立 `io.voipgw.gateway.preview`，`adb install -r` | **8/8 checks pass，exit 0** | 安装时间 / UID / 数据 inode / English / Dark 保留；无卸载或清数据，不覆盖正常 debug |
| 文档 / 链接检查 | 原生 bundled Python：`-B -m doctest docs/RELEASE-CHECKLIST.md`；scoped `git diff --check` | 本批回填前两条 exit 0；回填后再验 | 12 份文档相对链接 / 双语标题与 tracked diff 空白；不是产品测试 |
| Web 健康截图 | 原生 headless Edge，合成演示；6 desktop + 2 mobile，共 8 个独立画面 | **已产出并逐图读回**；另有 2 mobile 别名文件 | 桌面 1440×900，手机 780×1688；可见 w21 / -10003、IPC 与业务分离及拒绝 / 未观测；无真实业务数据 |


#### 可复现的已执行命令与二进制身份

下列 `node` 指父实际使用的 **22.23.5**，不是 PATH 上任意版本；依赖已预置。私有数据库配置仅通过原生测试进程的环境 / stdin 注入，不在报告公开凭据。

```sh
# packages/protocol 工作目录
node node_modules/typescript/bin/tsc -p tsconfig.json
node --test test/*.test.mjs

# 仓库根目录
node --test adapters/qq/test/*.test.mjs

# core 工作目录
node node_modules/vitest/vitest.mjs run --pool=threads --maxWorkers=1 --no-file-parallelism --testTimeout=60000 --hookTimeout=60000
# 两次独立专用 PG 运行；先分别配置各自符合夹具校验的 VOIPGW_TEST_DATABASE_URL
VOIPGW_TEST_SMS_FORWARD=1 node node_modules/vitest/vitest.mjs run test/sms-forward-results.integration.test.ts --pool=threads --maxWorkers=1 --no-file-parallelism --testTimeout=60000 --hookTimeout=60000
VOIPGW_TEST_HEALTH_UPGRADE=1 node node_modules/vitest/vitest.mjs run test/health-upgrade.integration.test.ts --pool=threads --maxWorkers=1 --no-file-parallelism --testTimeout=60000 --hookTimeout=60000
```

原生验收实际执行的二进制 SHA-256（**不是最终 tar / ZIP 摘要**）：

| 二进制 | SHA-256 |
| --- | --- |
| Linux，54 首装检查 + 38 合成业务检查 | `1cd1142748a48127fdb4055f3c528d7d0ee62242170d1a166cb94bc69fcfbd6f` |
| Windows，54 首装检查 | `b6a7ef35786b324ca00efda5fff0f7befd46b5b13be7a9e222ea083c74ad5f05` |

未开展 / 不可由合成结果替代：生产部署、真实 QQ 重新登录、真实短信、真实双向通话、人耳听测、全机型、无人登录服务注册。最终 tag / Release / 资产上传与下载复核由负责人依授权另行完成；本文件不写假已发布状态。

### 0.1.1 截图与 Android UI 来源

**本批已产出 8 个独立 Web 健康画面，10 个文件含移动别名。** 使用原生 headless Edge 与合成演示；6 张 desktop 为 1440×900，2 张 mobile 为 780×1688，已逐图读回检查可读性和 IPC / 认证阻断 / 结果语义。画面包含合成号码与合成消息，不含真实账号、二维码或可用凭据；它们展示 UI，不代表生产故障或账号已恢复。

| 页面 | 浅色 | 深色 |
| --- | --- | --- |
| Channels | [渠道](<media/health-0.1.1/light-channels.png>) | [渠道](<media/health-0.1.1/dark-channels.png>) |
| Dashboard | [仪表盘](<media/health-0.1.1/light-dashboard.png>) | [仪表盘](<media/health-0.1.1/dark-dashboard.png>) |
| SMS thread | [短信详情](<media/health-0.1.1/light-sms-thread.png>) | [短信详情](<media/health-0.1.1/dark-sms-thread.png>) |
| Mobile Web（两张是不同页面） | [手机渠道](<media/health-0.1.1/light-mobile.png>)，别名 [mobile-channels](<media/health-0.1.1/mobile-channels.png>) | [手机仪表盘](<media/health-0.1.1/dark-mobile.png>)，别名 [mobile-dashboard](<media/health-0.1.1/mobile-dashboard.png>) |

v0.1.0 的 49 张后台图、13 张 code 4 App 图和 8 张安装图继续作为历史 UI 参考；不改名冒充 0.1.1，也不覆盖历史资产。**code 5 仅版本元数据变化；独立正式签名 QA 真机升级已验。** [code 4 升级前](<media/health-0.1.1/app-code4-before-upgrade.png>)与[code 5 升级后](<media/health-0.1.1/app-code5-after-upgrade.png>)展示同一 Dark / English 设置；[8 项核验记录](<media/health-0.1.1/apk-upgrade-verification.json>)证明原位更新保留设置和安装数据，而不是把旧图改名冒充验收。

### 升级与回滚门槛

先停 Core / adapter 并等待在途工作排空，备份 PostgreSQL 和完整私有目录 / session / 录音 / 外部路径。先 Core + Web，再 QQ adapter；新库应用 38 个迁移，旧版只应用 0037 / 0038。用原绝对数据目录读回记录、ownership、业务健康、原设备身份；不删状态重装，不发消息试绿，不回填旧短信。APK 核验同证书后只覆盖正式 code 4，不触碰正常 debug 数据。

迁移后回滚须同一点数据库与文件成套恢复；旧 Core 不认识 auth latch，不允许静默换旧二进制重新放开外发。有已知认证阻断时保持发送关闭并人工评审。完整步骤见[安装与恢复](<INSTALL.md>)。

## English

### Status and artifacts

**v0.1.1 release acceptance record.** Date: 2026-12-03, Asia/Taipei. Changes start from `ee198a6bcd6594a51d6a61efe19cbc95f5faa014` (v0.1.0); the final source identity is the v0.1.1 tag and same-release release-input.json, with archive hashes in SHA256SUMS. The matrix records verified Protocol / QQ / Core / Web / real-PG / final native-binary, official APK and isolated in-place upgrade results. This is not production deployment or live QQ recovery. [v0.1.0 acceptance](<RELEASE-0.1.0.md>), [notes](<RELEASE-NOTES-0.1.0.md>) and assets remain historical.

v0.1.1 aligns Core, protocol, QQ adapter, four-language Graphite Web, Bun Linux / Windows packages and **Android 0.1.1 / code 5**. Android changes version metadata only. Planned assets are `sip2im-0.1.1-linux-x64.tar.gz`, `sip2im-0.1.1-windows-x64.zip`, `sip2im-0.1.1-web.zip`, `sip2im-0.1.1-backend-source.tar.gz` and `SIP2IM-v0.1.1-android.apk`. Verify exact downloaded bytes using same-release SHA256SUMS and release-input.json. Server binaries embed Web, **38 migrations**, Argon2 and Bun runtime. PostgreSQL 15+ and optional platform / Asterisk backends remain external. Windows does not support QQ / TG Unix IPC or this SIP / Asterisk integration. Linux target is native Ubuntu 22.04 x86_64 / glibc 2.35, without claims for glibc 2.28, musl / Alpine or ARM. Use native tools, not Docker, WSL or Android emulators; retain all runtime licenses.

The APK keeps release certificate SHA-256 `5bc3a78318492ee883f7175d41cff65e62082403a202413cdbffe76676c5845d`. Check the final APK against same-release `release-apk.json` and `SHA256SUMS`. Same-certificate **code 4 → code 5** supports in-place data-preserving upgrade; isolated physical-device QA passed eight data-preserving code 4→5 upgrade checks (same install time, UID, data inode and English/Dark preferences). Debug signatures are incompatible: preserve binding / queues, never uninstall or clear data to force installation.

### Health and forwarding contract

- Legacy `/api/health` remains DB / IPC only with `X-SIP2IM-Health-Scope: legacy-db-ipc`; not all-business monitoring. `/livez` is process-only. `/readyz` checks Core DB, exclusive ownership and shutdown admission with `200/503`; optional QQ failure does not imply Core must restart.
- Authenticated `/api/business-health` and `/api/channels` share per-channel `businessHealth`, same-session before / after checks and `no-store`. Header, banner, dashboard and channels share it. Enabled legacy QQ without evidence is unknown / legacy, not green; disabled is not a whole-site fault; local_ready is not business acceptance.
- Structured safe errors distinguish upstream authentication, local API credentials, rejection, unknown and acceptance. No raw exception, credential, QR, body copy or health history is added.
- Confirmed same-account **w21 / kernel -10003** remains durably latched across restart and reconnect. Online, old success, TTL, disable / enable, login / start ACK and alert acknowledgement cannot clear it. Unconfirmed persistence fences new handoff and is never claimed durable.
- Trusted recovery needs fresh public-QR logged-out → logged-in proof for the same current account / connection / operation / revision / deadline, a new authEpoch and no newer failure. Cached online and start ACK are insufficient. Completion means needs_revalidation, not delivery or voice. **No periodic real-message probes and no automatic old-SMS resends. Live QQ recovery is separate authorized operations, not an outcome of this repository change.**
- 0037 stores fixed current channel health. 0038 adds two fixed QQ / TG projections to original received-SMS rows, bringing the total to **38, not 36**. Legacy NULL is unobserved, not queued. New intents are single handoff / noRetry; startup closes prepared / handoff as suppressed / unknown without continuing. Acceptance is upstream only, delivery unobserved. No new log, audit, notification ledger, attempt array or body copy; D08 is preserved.

See [Implementation](<IMPLEMENTATION.md>) and [Installation / recovery](<INSTALL.md>). The original assessment is pre-fix history and recommendations, not current passing evidence.

### Confirmed verification and remaining gates

**Actual Node.js 22.23.5** was used for confirmed final regression, within declared `>=20.19 <23`; early Node 24 runs are supplementary. The integration owner executed the tests; the documentation agent read Core / QQ / PG / native summaries rather than rerunning product tests or accessing live accounts. Protocol **41/41** and QQ **94/94** passed. Core finished **193 files, 1389 cases: 1383 pass / 6 conditional skips, exit 0** (189 files pass / 4 skip). Two opt-in real-PG tests ran separately, **1/1 each**, for 38-migration strict JSON / CAS / handoff and 36→38 upgrade / old NULL / restarted Store latch; they are not added again to the Core total.

The final Windows and Linux binaries each passed **54/54 native setup / layered-health / authorization-boundary checks**. The same Linux binary, SHA-256 `1cd1142748a48127fdb4055f3c528d7d0ee62242170d1a166cb94bc69fcfbd6f`, passed **38/38 synthetic business end-to-end checks** through public adapter / device entry points and dedicated real PostgreSQL: w21, online / restart persistence, rejected original-SMS projection, duplicate / NULL no send, fresh suppression and untouched original config. Windows binary SHA-256 is `b6a7ef35786b324ca00efda5fff0f7befd46b5b13be7a9e222ea083c74ad5f05`; neither is a final archive hash. The commands and full matrix above are shared evidence. Final Core tsc / tsup and Web tsc / Vite builds passed with exit 0 (Web 249 modules); the realtime forwarding-result hint is included in both verified native binaries. Final package documentation is reread during repack. **Final Web passed all 49 files / 339 cases, exit 0, under actual Node 22.23.5**, with type and four-language checks passing. This was a complete rerun after correcting old setup / SMS-summary fixtures, not a combination of partial batches; the 69 health and 20 realtime tests are overlapping subsets and are not added. Official APK build / Lint / v1+v2 signature, package identity, nondebuggable flag and 0.1.1 / code 5 checks passed. The same-certificate isolated physical-device code 4→5 upgrade passed eight checks preserving first-install time, UID, data inode and English/Dark preferences, without uninstalling or clearing data. Production, live SMS, live QQ login, two-way calls / listening and unattended registration are not established.

Eight distinct Web health captures now exist, with two extra mobile alias files. Native headless Edge used synthetic demo data; six desktop views are 1440×900 and two mobile views 780×1688. Each was read visually: w21 / -10003 remains separate from IPC online, and SMS rejection / unobserved is explicit. The exact linked files are in the table above. **Light mobile is Channels; dark mobile is Dashboard**, not the same page in two themes. The old 49 Admin, 13 code-4 App and eight setup images remain v0.1.0 history. Fresh code-5 QA is recorded in the before/after screenshots and eight-check JSON above. Only version metadata changed; the real in-place upgrade, not old screenshots, proves the preserved installation/preferences.

Upgrade Core + Web before the QQ adapter, using the original absolute private directory after stopping writers and backing up PostgreSQL, files, sessions, recordings and external paths. Preserve old records and NULL; never send to test health. After migration, rollback requires the matching pre-upgrade database-and-files snapshot. A legacy Core does not understand the latch: never silently roll back and reopen outbound sending under a known authentication block. See [Installation](<INSTALL.md>).
