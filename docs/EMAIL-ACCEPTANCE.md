# Email extension acceptance / 邮件扩展验收台账

[简体中文](#简体中文) · [English](#english) · [操作说明 / Operations](<EMAIL.md>) · [冻结设计 / Frozen design](<design/20261203-邮件SMTP-POP3短信与告警扩展方案.md>)

> **后续部署补充 / Subsequent deployment：** 用户要求后续需求同步生产部署后，邮件实现已上线为 0.1.1-email.b59280f。先在PG14.24生产备份克隆完成38→40迁移和实际二进制启动，再切换生产；邮件全关闭、未设凭据，详见[生产部署记录](<deployments/20261203-email-b59280f.md>)。下文“未部署”是前一源码任务的真实历史边界，不是当前线上仍缺功能。Public release v0.1.1 remains immutable; deployments are tracked by source commit.

> **2026-12-03 · Unreleased · 本轮源码实现与隔离验收记录。** 基线为 v0.1.1 / 8932988；本轮未提升发行版本、覆盖旧资产或部署生产。以下为实际执行结果，不继承旧 [v0.1.1 验收](<RELEASE-0.1.1.md>)数字。源码身份以包含本记录的本地提交为准；真实邮箱、邮件和短信送达未验。

## 简体中文

### 1. 授权范围与当前状态

| 项目 | 当前结论 |
| --- | --- |
| 设计 | [邮件契约](<design/20261203-邮件SMTP-POP3短信与告警扩展方案.md>)已冻结；本文不改设计 |
| 实现 | 仓库内 SMTP / POP3 / MIME / HMAC、专用配置与 API、原短信与活动告警固定状态、生命周期 / 调度围栏和独立 Web 页面已接线；严格类型、构建、完整回归及两项真实本机 PostgreSQL 验收已通过，精确范围见下表 |
| 版本与发行 | 保留现有 v0.1.1 版本和历史资产；本次为 Unreleased，不自定 0.1.2、不声明新成品发布 |
| 默认 | `enabled=false`，`smsForwardEnabled=false`，`smsCommandsEnabled=false`，`alertsEnabled=false`；不默认连接真实邮箱 |
| 安全选项 | 询问超时未收到选择；无回复 / 跳过 / 沉默不是授权。只提供严格 TLS / 必签名的 default-off 能力 |
| 网络测试范围 | 原生工具、合成数据、注入 transport / 本机 loopback TLS fixture；原生 Windows PostgreSQL 16.16，两个独立空库分别验证 38→40 升级与全新 40 迁移，均通过 |
| 真实世界 | **未做真实邮箱 / 邮件 / 短信 / 电话测试；未部署生产；未修改手机 / 安装 APK；未重新登录真实 QQ / TG** |
| 工具限制 | 不使用 Docker、WSL 或 Android 模拟器；不生成宿主计划任务；无可用独立邮件签名 CLI，本期操作入口为后台生成器 |

连接认证 ready、SMTP 最终 250、HTTP 200、设备 ACK、合成端到端或真实 loopback TLS 都不是收件箱送达、真实短信发送 / 送达或电话音频成功证据。

### 2. 实现定位（不是运行通过声明）

| 契约 | 当前实现 / 相关验证入口 |
| --- | --- |
| 独立文本渠道、默认全关、公开固定类型 | [types](<../core/src/email/types.ts>)；[Web API](<../web/src/api/email.ts>)；[导航路由](<../web/src/app/router.tsx>)；[SPA allowlist](<../core/src/http/static-web.ts>) |
| 严格 TLS / STARTTLS，无 plain / 证书绕过 | [wire](<../core/src/email/wire.ts>)；[SMTP](<../core/src/email/smtp.ts>)；[POP3](<../core/src/email/pop3.ts>)；[wire 测试](<../core/test/email-wire.test.ts>)、[SMTP 测试](<../core/test/email-smtp.test.ts>)、[POP3 测试](<../core/test/email-pop3.test.ts>) |
| From 非鉴权、固定三行 HMAC、严格 MIME | [command](<../core/src/email/command.ts>)；[MIME](<../core/src/email/mime.ts>)；[签名测试](<../core/test/email-command.test.ts>)；[MIME 测试](<../core/test/email-mime.test.ts>) |
| 秘密只写、CAS / current scope、未知写入围栏 | [config](<../core/src/email/config.ts>)；[配置测试](<../core/test/email-config.test.ts>)；[路由测试](<../core/test/email-routes.test.ts>) |
| await 后复核当前会话到期、原会话事务授权 | [email 专用鉴权](<../core/src/email/auth.ts>)；[鉴权测试](<../core/test/email-auth.test.ts>)；[管理路由](<../core/src/email/routes.ts>) |
| UIDL 基线 / 有界轮询 / no DELE、重启收口 | [runtime](<../core/src/email/runtime.ts>)；[repo](<../core/src/email/repo.ts>)；[runtime 测试](<../core/test/email-runtime.test.ts>)；[repo 测试](<../core/test/email-repo.test.ts>) |
| 新收信同事务意图、旧 NULL 不回填 | [入站事务](<../core/src/devices/inbound-sms.ts>)；[设备事件](<../core/src/devices/events.ts>)；[原短信读回](<../core/src/sms/history.ts>)；[接线测试](<../core/test/email-main-wiring.test.ts>) |
| 原 SMS/task 防重 / scope、原调度器最末写围栏 | [dispatch-authority](<../core/src/email/dispatch-authority.ts>)；[queue-repo](<../core/src/sms/queue-repo.ts>)；[attempt-repo](<../core/src/sms/attempt-repo.ts>)；[派发测试](<../core/test/email-dispatch-authority.test.ts>) |
| additive 0039 / 0040、当前告警 INSERT 意图 / accepted 提醒 | [0039](<../core/migrations/0039_email_current_state.sql>)；[0040](<../core/migrations/0040_email_alert_current.sql>)；[告警公开投影](<../core/src/alerts/admin-repo.ts>)；[迁移测试](<../core/test/email-migration.test.ts>)；[真实 PG 集成入口](<../core/test/email-migration.integration.test.ts>) |
| 独立 /email、secret 保留 / 清除、CAS 草稿、生成不发送 | [页面](<../web/src/features/email/email.tsx>)；[表单](<../web/src/features/email/config-form.tsx>)；[生成器](<../web/src/features/email/command.tsx>)；[Web API 测试](<../web/src/features/email/api.test.ts>)；[模型测试](<../web/src/features/email/model.test.ts>)；[页面测试](<../web/src/features/email/email.test.tsx>) |
| 关闭默认、启动 / 停止排空、既有路径保持 | [main](<../core/src/main.ts>)；[清理回归](<../core/test/main-critical-cleanup.test.ts>)；[静态 Web 回归](<../core/test/static-web.test.ts>) |

### 3. 最终执行结果（实际 Node 22.23.5 / Vitest 3.2.7）

以下在本轮冻结实现上实际执行，日期 2026-12-03（Asia/Taipei）。所有 node 使用 .toolchain/node22-011/node.exe，版本 22.23.5，Vitest 3.2.7。局部组均含在全套中，不能重复相加；真实 PG 以两个显式 opt-in 专用空库运行单列。

| 验收组 | 命令 / 范围依据 | 最终结果 |
| --- | --- | --- |
| wire / SMTP / POP3 / MIME / command focused | Core 下 `npx --no-install vitest run test/email-wire.test.ts test/email-smtp.test.ts test/email-pop3.test.ts test/email-mime.test.ts test/email-command.test.ts` | **109/109 pass，5 files，exit 0**；wire 11 / SMTP 17 / POP3 21 / MIME 30 / command 30，真实 loopback net/tls/STARTTLS/STLS |
| config / routes / auth focused | Core 下同左文件使用本地 Vitest | **config/routes 82 pass，2 files，exit 0**；email-auth 3 pass 在父 30 项集成回归中验证 |
| repo / runtime / migration schema focused | Core 下本地 Vitest，原生 SQL 夹具与 runtime 注入传输 | **repo/migration 16 pass；runtime 39 pass，exit 0**；真实 PG 另列 |
| dispatch / parent wiring / cleanup / static regression | Core 下本地 Vitest | **email-dispatch 46 pass；父 auth/main/session/cleanup/history/static 30 pass，exit 0**；均与 Core 全套重叠 |
| 专用真实 PostgreSQL，38→40 / 旧 NULL / 防重 / 当前告警 | 见下方显式 gated 入口；核对准确用例、空库身份和实际运行 | **1/1 integration pass，exit 0，25.31s**；原生 PG 16.16 / voipgw_test_email_final_20261203，真实 ConfigStore/session/HMAC→原任务→原尝试、UIDL/CAS/告警状态均实际执行 |
| 新装 40 migrations | 专用空库运行现行迁移器，核对实际 1–40 与安全默认；记录确切命令 / fixture | **1/1 integration pass，exit 0，30.05s**；独立 voipgw_test_email_fresh_20261203，默认关闭零传输调用与旧 NULL 已验 |
| Protocol 全套 | packages/protocol：tsc + node --test test/*.test.mjs | **43/43 pass，0 fail/skip，exit 0** |
| Core 全套（条件 PG 单列） | 本地 Vitest，threads 单 worker，testTimeout/hookTimeout=60000 | **202 files pass / 6 files skip；1681 pass / 8 条件 skip，共1689，exit 0** |
| Web focused / full | 本地 Vitest，threads 单 worker，60s timeout | **52 files / 392 cases 全 pass，exit 0**；106 项聚焦组为重叠子集 |
| Core / Web 类型、Web lint / 四语 | 本地 tsc --noEmit；eslint src；node scripts/check-i18n.mjs | **Core/Web types、全站 Web lint 与四语通过，exit 0**；修正5处既有lint后配对/安装3文件41项复验通过，未放松断言 |
| Protocol / Core / Web 构建 | tsc / tsup / Vite 原生构建 | **全部 exit 0**，Web 257 modules；依赖与发行版本未改 |
| 最终 diff / 文档链接 / 既有路径兼容审查 | 仅本次范围，检查 source/test/docs 一致性；历史链接问题与新增问题区分 | 父已复核主接线、发送权限与固定结果；独立安全复核两项P2已修闭环、无已知开放P1/P2；6份主文档648相对链接0 broken；文档子任务135新增链接0 broken；本轮96文件秘密/路径/空白审计通过；两份公开合成TLS测试身份单独白名单，不混同真实私钥 |
| 浏览器四语、明暗、窄屏实际视觉验收 | 若运行，仅使用合成服务，逐项记录实际页面与证据；完成后关闭无用 tab | **6个合成画面已采集**：四语桌面＋移动明暗；检查无横溢、密码空、路径与SMTP/POP3存在；人工读回简中桌面及俄文移动暗色 |
| 真邮箱 / 真邮件 / 真短信 / 电话 / 生产 / 手机 | 不在本轮实际操作范围 | **NOT RUN / 未执行，非通过** |

上述 `npx --no-install` 只使用已安装本地工具，不授权联网安装；命令示例不是本台账已经执行的证据。若工具缺失，应记录限制，不切换 Docker / WSL。最终负责人可将示例替换为实际调用的等价原生命令，不保留虚假运行记录。

#### 文档子任务已执行的检查（不代表功能测试）

2026-12-03，文档子任务仅修改 README、IMPLEMENTATION、CHANGELOG 与两个新邮件文档。通过 read 读取五份最终文档及当前路由 / 配置 / 命令 / UI / 公开投影，对本次新增 Markdown 本地路径做只读存在性检查：**135 项，0 broken**；只对已读负责文档的锚点做校验，不访问外部 URL、不宣称历史全仓链接通过。两处 JSON 示例均可解析，五文档无行尾空白。

实际运行 `git diff --check -- README.md docs/IMPLEMENTATION.md CHANGELOG.md`，**exit 0**；该命令不包含尚未跟踪的两个新文档，后者另以完整文本检查行尾空白、链接和 JSON。该文档子任务仅复核文档、不运行业务测试/构建/浏览器；后续父集成负责人实际完成的功能验收已在上表及视觉证据回填，不冒称文档代理亲自执行。

#### 专用 PG 的显式开关与保护

[集成测试](<../core/test/email-migration.integration.test.ts>)仅在 `VOIPGW_TEST_EMAIL=1` 且设置 `VOIPGW_TEST_DATABASE_URL` 时执行；否则是**条件跳过，不是通过**。连接字符串只允许 loopback（localhost / 127.0.0.1 / ::1）、数据库名称 `voipgw_test_*`，无 query / fragment，并确认当前数据库身份与 `public` 中无既存业务对象。测试不 DROP / 清理已有对象，不用生产连接。

在 Core 工作目录使用已安装原生工具并已获准专用空库时，示例命令：

```sh
# VOIPGW_TEST_DATABASE_URL must already be securely set to the dedicated EMPTY loopback DB.
# Never paste production credentials or print the connection string.
VOIPGW_TEST_EMAIL=1 npx --no-install vitest run test/email-migration.integration.test.ts
```

这段示例没有提供 / 创建数据库、没有包含真实凭据，也没有证明已经运行。最终应填数据库**非秘密身份**、原生 PostgreSQL 版本、确切命令、时间和真实输出；不记录含密码连接串。

### 4. 必须覆盖的行为检查表

以下按最终源码、合成/真实回环 TLS 测试和本机隔离数据库证据复核；不外推真实服务商/蜂窝送达。

- [x] 三业务开关及总入口全关时无真实邮箱连接 / 业务副作用；配置保存不发送测试邮件；显式启用后的自然业务与检查分开说明。
- [x] TLS 1.2+、链 / 主机名验证、SMTP STARTTLS / POP3 STLS 必须在认证前完成；无不安全降级 / plain 管理开关，实际 loopback TLS 证据与注入 fake 区分。
- [x] SMTP RCPT 任一拒绝不进入正文；原行 handoff 提交确认前不写正文 / 终止 dot；最终 250 = accepted 但 delivery unobserved；4xx / 5xx 不重试，dot 后断线 / deadline / commit unknown 不重发。
- [x] POP3 全量 UIDL + LIST、一致性、唯一 2048 上限、128 KiB 单封、16 new / poll、dot-unstuff、从不 DELE / RSET；超限阻断不截断 / LRU。
- [x] 首 poll 只基线不 RETR / 执行；每次成功保存都更新 epoch / keyId / revision 并重建基线；旧邮箱 / 旧签名 / 旧 prepared 不借新配置续跑。
- [x] From 伪造不能绕 HMAC；三行、固定数组、scope / keyId / UUID / 到期 / 未来容差 / 激活时刻、精确 From / To、严格 MIME / Unicode / 有界正文正确拒绝。
- [x] 后台生成仅返回文本、不入队 / 寄出；固定设备 / SIM、CN/HK E.164 与紧急 / 短号拒绝；签名密钥不读回。
- [x] 同 UUID 同载荷只原任务，异载荷冲突；任务与防重同事务；不明提交按原 UUID 查，缺失不冒未执行；普通 admin / api 命名空间不能伪装 email。
- [x] 原调度器最末写重核 config / ownership / device / SIM / expiry；保存开始或设备撤销退役旧 queued，不改投；无事务锁等待远端 ACK；unknown 不重新 claim。
- [x] 密码 blank 保留、null 清除、GET 只 Set 布尔、strict schema / no-store、CAS 409 草稿、401 迟到会话、503 不明写入围栏；鉴权时间在 await 后重核。
- [x] 新告警 INSERT 而非 WebSocket 驱动、无旧告警补推；仅仍 open / 同 scope / 先前 accepted 周期提醒；unknown / rejected / suppressed / ack / resolved 停止，内容无 raw detail / token / SMS body。
- [x] 0039 / 0040 additive，旧 38 文件不改，旧短信 / 告警 NULL 不回填；D08 无邮件归档、收件 / 投递历史、异常隔离、正文副本或日志。
- [x] stop 先停接纳 / abort，再排空已接纳 SQL 与原结算，再释放 pool / ownership；可选邮箱失败不冒 Core 全局故障。
- [x] `/email` 导航 / 直刷、四语键、明暗 / 移动端、秘密未回显、健康不假绿、旧短信未观测不冒排队；既有 QQ / TG / SIP / SMPP / Android 语义不改变。

### 5. 实际视觉与复现证据

| 画面 | 文件 |
| --- | --- |
| 简中／英文桌面 | [浅色](<media/email/zh-CN-light.png>) · [暗色](<media/email/en-dark.png>) |
| 繁中／俄文桌面 | [浅色](<media/email/zh-HK-light.png>) · [暗色](<media/email/ru-dark.png>) |
| 移动端 | [浅色](<media/email/mobile-light.png>) · [暗色](<media/email/mobile-dark.png>) |
| DOM核验 | [合成视觉记录](<media/email/visual-verification.json>) |

原生 Node 22.23.5 的实际父命令：在 core 使用 `node node_modules/vitest/vitest.mjs run --pool=threads --maxWorkers=1 --no-file-parallelism --testTimeout=60000 --hookTimeout=60000`；在 packages/protocol 使用 `node node_modules/typescript/bin/tsc -p tsconfig.json` 后 `node --test test/*.test.mjs`；Web 使用同 Vitest 参数、`node node_modules/typescript/bin/tsc --noEmit`、`node node_modules/eslint/bin/eslint.js src`、`node scripts/check-i18n.mjs` 和 `node node_modules/vite/bin/vite.js build`。Core 使用 tsup 构建四个现有入口。

升级实际测试库 `voipgw_test_email_final_20261203`、新装库 `voipgw_test_email_fresh_20261203`，PG16.16、127.0.0.1:57891；新装入口是 [email-fresh.integration.test.ts](<../core/test/email-fresh.integration.test.ts>)，显式 `VOIPGW_TEST_EMAIL_FRESH=1`。首轮子任务持有的PG随任务结束而中断，未计成功；父独立持有原生受管进程、保留半迁移库并新建空库重跑。测试用 SQL 时间表达式括号修正后最终升级/新装均通过。没有生产数据库操作。测试结束核验确切 postgres 进程并 `pg_ctl stop -m fast`，父受管进程 exit0。

本地 ignored 输出保留于 `.dsh-ops/email-protocol-final.txt`、`email-core-complete-final.txt`、`email-web-full.txt`、`email-pg-integration-result.txt`、`email-fresh-pg-result.txt`、`email-core-build.txt`、`email-web-build-final.txt`、`email-demo-final.txt`；不包含真实邮件或产品业务副本。

### 6. 交付边界与后续真实验收

最终仓库通过也只证明本轮实际执行的场景。需启用前另外取得**具体动作授权**，明确邮箱 / 发件人 / 收件人 / 设备 / SIM / 目标 / 费用 / 时间窗口；先确认备份和当前配置代次，记录真实发送意图。服务商连接成功、SMTP 250、实际邮箱接收、Android 接纳、蜂窝发送与独立送达分别记录，不互相外推。

一次新授权验证也不得自动重放任何旧 unknown / rejected / suppressed 邮件或短信。生产部署、发行版本、归档与手机更新均是独立操作，不由本文、测试通过或 unanswered question 自动授权。

## English

### 1. Status and scope

This is an **Unreleased** acceptance ledger for the frozen [email design](<design/20261203-邮件SMTP-POP3短信与告警扩展方案.md>). Source implementation, planned checks and executed evidence are separate. SMTP / POP3 / MIME / HMAC, dedicated configuration / APIs, fixed original-SMS / current-alert fields, runtime / dispatch guards and the independent Web page are wired in the repository; **final repository regressions, strict builds and two real local PostgreSQL acceptance runs passed**. Existing v0.1.1 versions and assets remain unchanged, with no assumed 0.1.2 release.

All features and the master gate default off. The security-options question received no choice; timeout, skip or silence is not consent. Capability is provided with strict TLS and signed commands only. There has been **no real mailbox / email / SMS / call test, production deployment, phone modification / APK installation or real QQ / TG sign-in** as part of this work. Native tools and synthetic data / local loopback TLS fixtures are the test scope; native Windows PostgreSQL 16.16 separately passed the upgrade and fresh-install tests on dedicated empty loopback databases. No Docker, WSL, Android emulator or host scheduling is used. No standalone signing CLI is available; use the admin generator.

An authenticated connection, final SMTP 250, HTTP 200, device ACK, synthetic end-to-end pass or real **loopback** TLS is not inbox delivery, live cellular SMS delivery or telephone-audio evidence. Old [v0.1.1 results](<RELEASE-0.1.1.md>) do not count as acceptance of this new feature.

### 2. Implementation and execution evidence

The source / test matrix above is an inventory, **not a pass claim**. It locates the frozen types, TLS transports, HMAC / MIME parser, write-only secret / CAS store, await-aware session authentication, runtime / repository, original ingress, original SMS final-write guards, additive migrations / alert projection, and independent Web page.

Executed on Node 22.23.5 / Vitest 3.2.7: Protocol **43/43**, Core **1681 pass / 8 conditional skip in 208 files**, Web **392/392 in 52 files**, two separately gated PostgreSQL integrations, and synthetic demo **14/14**, all exit 0. Focused transport 109, config/routes 82, runtime 39 and dispatch 46 are overlapping subsets, not additional full-suite cases. Core/Web strict builds passed; Web has 257 modules. Full Web lint/types/four-language checks passed; 41 pairing/setup regression cases also passed after minimal preexisting lint corrections. The documentation subtask alone checked **135 newly added local Markdown links, zero broken**, owned-document anchors, two parsable JSON examples and no trailing whitespace. `git diff --check -- README.md docs/IMPLEMENTATION.md CHANGELOG.md` exited 0; new untracked email documents were checked separately as full text. This was not a full historical-link audit, external fetch, business test, build or browser / screenshot run; the integrating owner reviewed final wiring and the independent reviewer closed both P2 findings (post-await session expiry and false SMTP readiness), with no known open P1/P2. Focused results must not be counted twice with full-suite totals. File creation, test discovery or successful compilation is not test execution.

The table covers focused transport / command, config / routes / auth, repo / runtime / schema, dispatch / wiring / cleanup regressions, real dedicated PostgreSQL upgrade, fresh 40-migration installation, full Protocol / Core / Web, types / Web lint / four-language checks, builds, final diff / document links and optional actual visual evidence. Six synthetic native headless-Edge views cover four languages plus light/dark mobile. Automated DOM checks verified empty passwords, no horizontal mobile overflow and correct email route; the integrating owner visually reviewed Chinese desktop and Russian dark mobile. Owned browser and demo processes were closed afterward. Real-world mail / SMS / calls, production and phone work are **NOT RUN**, not passing. `npx --no-install` uses installed tools only and grants no download permission.

The [PG integration](<../core/test/email-migration.integration.test.ts>) requires both `VOIPGW_TEST_EMAIL=1` and `VOIPGW_TEST_DATABASE_URL`; otherwise it is a **conditional skip, not a pass**. It requires a dedicated **empty** loopback `voipgw_test_*` database, no URL query / fragment, confirmed database identity and no existing public business objects. It never drops existing objects and must not use production credentials. The shell example above assumes the secret URL has already been set securely; it is neither database creation nor proof of execution. Record only nonsensitive identity, native PG version, actual command / time / output. Fresh install and 38→40 are separate claims.

### 3. Required acceptance boundaries

The checklist above was reviewed against the recorded synthetic and real-loopback/database evidence, not against real provider delivery:

- All-off means no external mail work; no test send on save. Explicit enablement is distinct from an authentication-only check.
- Verified TLS 1.2+, hostname / chain validation and mandatory SMTP STARTTLS / POP3 STLS precede authentication. Real local TLS and injected fixtures are labeled separately; no insecure administrator option.
- SMTP durable one-way handoff must precede body / dot. Final 250 is upstream acceptance only; explicit rejection or unknown never retries. Deadline / dot-disconnect / uncertain commit remains conservative.
- POP3 has full matching UIDL / LIST, 2048 / 128-KiB / 16-new bounds, no DELE / RSET, no truncation / LRU, and baseline-only first poll after every save. Epoch retirement cannot inherit old mail or commands.
- HMAC authenticates; From does not. Strict three lines / array / scope / UUID / clocks / activation / exact addresses / MIME / Unicode are covered. Generation only returns private text; explicit device / SIM and CN / HK E.164 targeting exclude emergency / short codes.
- UUID / payload deduplication is atomic on the original SMS / task; conflicts, unknown commit readback, namespace separation and no fallback target / retry must hold.
- Original dispatcher rechecks current configuration, ownership, device / SIM and expiry at final write, retires old queued work and never waits for remote ACK while holding SQL locks.
- Secrets are write-only: blank keeps, null clears, GET returns set booleans; strict no-store schema, CAS draft preservation, session retirement and unknown-write fences are verified, including expiry after await.
- Only new open alert INSERT creates intent; only prior-accepted, still-open same-scope episodes remind. Unknown / rejected / suppressed / ack / resolved stop reminders. No sensitive detail leaks or recursive email alerts.
- Additive 0039 / 0040 leave the old 38 migrations / legacy NULL unchanged; D08 adds no mail archive, inbox / delivery history, quarantine, body copy or log.
- Shutdown stops admission / aborts then drains accepted SQL / original settlements before pool / ownership release. Optional mail health is not Core global readiness.
- `/email` navigation / reload, four languages / themes / narrow screens, no secret readback / false green, and existing QQ / TG / SIP / SMPP / Android behavior remain distinct.

### 4. What a later live acceptance requires

A repository pass proves only the executed cases. Separately authorize exact host / sender / recipients / device / SIM / destination / cost / time window before any live action; confirm backups and current epoch. Record provider authentication, SMTP acceptance, actual mailbox receipt, Android admission, cellular send and independent delivery separately. A new authorized check never authorizes replaying old unknown / rejected / suppressed mail or SMS. Production deployment, release / packaging and phone updates remain independent approvals, not consequences of a test pass or an unanswered question.
