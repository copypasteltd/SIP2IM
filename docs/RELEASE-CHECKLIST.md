# Release checklist / 发布检查清单

[简体中文](#简体中文) · [English](#english)

## 简体中文

### v0.1.5 最终证据

v0.1.5 修复设备秒级快钟导致 probe / 必需权限状态投影陈旧：≤5 秒偏差仅截断当前投影时间，保留原始设备时间、原权限数组、排序和同时间 first-wins；大幅未来、重复和延迟不洗新，不回放旧短信。Core1734通过/9条件跳过，Web428、Protocol43、QQ与演示148通过；真实PG时差矩阵、新装/升级，Linux/Windows各61项、同Linux38项业务检查通过。正式Android0.1.5/code9本轮177测试通过，Lint0错误/51警告，原证书签名；仅版本元数据，手机保持已授权更新的0.1.4/code8同签名调试修复版。本轮未再更新手机或发送真实短信。 [验收 / Acceptance](<RELEASE-0.1.5.md>)。

v0.1.5 fixes stale probe/required-permission projections caused by a slightly fast device clock. At most5s skew clamps projection time only, retaining raw device times, permission arrays, ordering and first-wins ties; large-future timestamps, duplicates and delay never launder freshness or replay SMS. Core1734 passed/9 conditional skips; Web428, Protocol43, QQ/demo148, real-PG clock matrices/fresh/upgrade, native Linux/Windows61 each and Linux business38 passed. Official Android0.1.5/code9 passed177 tests and Lint0errors/51warnings with the original signer; version metadata only. The phone remains on the approved same-signer debug repair0.1.4/code8; no further phone update or real SMS probe occurred. [验收 / Acceptance](<RELEASE-0.1.5.md>)。

v0.1.5 的精确测试与资产范围见[本版验收](<RELEASE-0.1.5.md>)和[发行说明](<RELEASE-NOTES-0.1.5.md>)；源码以不可变 tag / release-input.json、归档以 SHA256SUMS 识别，生产与正式资产身份分别核对，历史发行保留。

- [ ] 五个 v0.1.5 主资产及 SHA256SUMS / release-input.json / release-apk.json / notices 同源、摘要与下载复核；保留旧 v0.1.1 immutable 资产。
- [x] 原生 PostgreSQL 42 迁移新装 / 旧版本升级各通过，保留用户启用的邮件 revision3 / 代次和秘密摘要。
- [x] 有界快钟规范化当前probe及必需权限投影，保留原始时间 / 数组、first receipt / 原始排序 / 同时间first-wins；超界 / duplicate / 缓存不洗新，原SMS不补发。
- [x] 新正式APK0.1.5/code9重新构建、同证书签名/Lint/包名和版本核验通过；仅版本元数据变化、沿用原正式证书；本轮未再次更新手机，手机保持0.1.4/code8。
- [ ] 核对最终生产源码 / schema42 / 备份 / 线上读回与正式资产身份后记录发布及部署；自动退出失效 QQ 旧会话无需手动解绑，扫码由用户完成，不声明真实消息 / SMS / 电话通过。

### v0.1.1 历史基线（不作为 v0.1.2 最终验收）

0.1.1 的[验收报告](<RELEASE-0.1.1.md>)已回填确认的实际 Node 22.23.5、真实 PG、最终原生二进制各 54 检查、同 Linux 二进制 38 合成业务检查和八张新图。Web 最终 49 files / 339 cases 全通过，exit 0，类型与四语检查通过；正式 APK 构建、Lint、签名及独立 code 4→5 原位升级 QA 已通过；最终源码与归档以 v0.1.1 tag / SHA256SUMS 为准；[发布说明](<RELEASE-NOTES-0.1.1.md>)同步标注。旧[0.1.0 验收](<RELEASE-0.1.0.md>)与资产保留历史，未勾选门槛不自动通过。


### 仓库与演示

- [x] 双语变更说明、受影响的文档、演示和媒体对应同一份源码。核对中英文入口、相对链接和界面词汇。[接入](../AGENTS.md) · [变更记录](../CHANGELOG.md)
- [x] 在原生本机通过正式演示入口检验登录、仪表盘、绑定码状态和短信。核对截图、MP4 和 GIF 的实际路径、可读性、操作结果及合成数据标识。记录捕获时的代码版本与生成步骤。[演示](../README.md#development)
- [x] 审核源文件、历史资料、产物、截图和媒体中的私有标识、凭据、二维码、号码、对话内容与机器路径。审核依赖、打包文件与许可证告知。[贡献指南](../CONTRIBUTING.md)
- [x] 记录各项测试的命令、退出码或用例数、使用的工具版本、夹具边界、跳过项和限制。经审核的变更由获授权的维护者推送。[构建与测试](USAGE.md#native-builds-and-checks)

### 升级与生产验收

- [ ] 在专用原生 PostgreSQL 空库执行首次安装，核对所有迁移版本和应用启动。使用合成备份分别验证受支持的历史版本升级与恢复。模拟提交回复丢失、事务回滚和清理故障，核对权威主库及 `schema_migration`。验证同时启动另一 Core 时只有原实例可继续工作，演练停止与锁释放。[实现说明](IMPLEMENTATION.md#迁移和运行拓扑)
- [ ] 验证 Android SQLite v4/v5/v6 与命令账本 v5 及受支持的旧版本迁移，核对待确认字段、身份与队列归属。验证 v1 兼容、v2 响应丢失后同请求恢复、取消与重放并发、撤销后的晚到结果，以及退役提交不明确、进程重启与旧队列隔离。[绑定实现](IMPLEMENTATION.md#v2-绑定与设备所有权)
- [x] 验证默认未签名 release 与可选签名，检查升级所需签名身份及 versionCode。[签名约定](USAGE.md#android-release-signing)
- [ ] 在使用托管前确认 PostgreSQL 的持久化前提、隔离与访问审计。验证精确重放、跨设备冲突和导出完整性，并验证保留模式继续阻塞队头、托管 ACK 模式按预期推进。演练原始证据的授权恢复。[托管模式](IMPLEMENTATION.md#异常短信托管)
- [ ] 在接入敏感数据前验证经过认证的传输、来源限制、凭据处理、最小权限、备份与恢复、以及清理后的日志。当前 Android 绑定地址使用 HTTP。未经目标部署评审的版本只用于隔离、合成场景。[配置与恢复](USAGE.md)
- [ ] 在分别授权的原生真机、SIM 和账号上验收权限、SIM 切换、后台恢复、短信回执及平台能力。电话桥接需要实际双向音频和项目人工听测证据。发布材料准确标注已完成门槛及仍待验收的能力。[G0 验收计划](08-测试与验收计划.md) · [历史交接](18-开发部署与交接现状-2026-11-21.md)

## English

### v0.1.5 final gates (release owner updates)

See [v0.1.5 acceptance](<RELEASE-0.1.5.md>) and [notes](<RELEASE-NOTES-0.1.5.md>) for exact verified scope. Identify source with the immutable tag / release-input.json and assets with SHA256SUMS; verify final production and formal asset identity separately, preserving historical releases.

- [ ] Verify five v0.1.5 main assets, SHA256SUMS / release-input.json / release-apk.json / notices, exact hashes and downloads; retain immutable v0.1.1 assets.
- [x] Native PostgreSQL 42-migration fresh install / old-version upgrade each passed; preserve enabled mail config, revision3 / generation and secret-set state.
- [x] Verify one automatic public worker rebuild / fresh QR, operationId / latch, startup exact retirement audit, locally unsent claim races and no uncertain-handoff repeat; live browser automatically displayed a fresh 256×256 PNG.
- [x] Official Android 0.1.5 / code9 passed unchanged-certificate signing / Lint / package / version checks; metadata only, no phone install or upgrade.
- [ ] Confirm final production source / schema42 / backup / live readback and formal asset identity before recording publication and deployment; invalid-session retirement needs no manual logout or unpairing, scanning remains the user’s action, and no real message / SMS / call claim follows.

### v0.1.1 historical baseline (not v0.1.2 final acceptance)

[v0.1.1 acceptance](<RELEASE-0.1.1.md>) records confirmed actual Node 22.23.5, real PG, 54 checks per final native binary, 38 synthetic business checks on the same Linux binary and eight new views. Final Web passed 49 files / 339 cases, exit 0, with types and four-language checks passing; official APK build, Lint, signature and isolated code 4→5 in-place upgrade QA passed; final source/archive identity is the v0.1.1 tag and SHA256SUMS; [notes](<RELEASE-NOTES-0.1.1.md>) match. [v0.1.0](<RELEASE-0.1.0.md>) stays historical; unchecked gates do not pass automatically.


### Repository and demo

- [x] Match both languages of the release notes, affected docs, demo and media to the same source revision. Check both language entry points, relative links and UI terminology. [Intake](../AGENTS.md) · [Changelog](../CHANGELOG.md)
- [x] Use the native demo entry point to verify login, dashboard, binding-code status and SMS. Check that the screenshots, MP4 and GIF exist, are readable, show the observed flow, and identify synthetic data. Record the source revision and capture procedure. [Demo](../README.md#development)
- [x] Review source, historical material, artifacts, screenshots and media for private identifiers, credentials, QR codes, phone numbers, message content and machine paths. Review dependencies, archive contents and license notices. [Contributing](../CONTRIBUTING.md)
- [x] Record exact commands, exit status or test counts, tool versions, fixture coverage, skips and limits. An authorized maintainer pushes reviewed changes. [Build and test commands](USAGE.md#native-builds-and-checks)

### Upgrade and production acceptance

- [x] Install on a dedicated, empty native PostgreSQL database. Verify migrations and startup. Rehearse upgrade and restore from synthetic snapshots of supported older versions. Simulate lost commit replies, rollback and cleanup failure, then read back `schema_migration` and authoritative records. Verify contention between two Core processes and rehearse shutdown and lock release. [Topology and migrations](IMPLEMENTATION.md#migrations-and-runtime-topology)
- [ ] Verify Android SQLite v4/v5/v6, command ledger v5, and upgrades from supported older versions. Check pending fields, identity and queue ownership. Exercise v1 compatibility, exact v2 replay after response loss, cancellation races, late events after revocation and retirement with uncertain commit, process restart, and old queue isolation. [Binding implementation](IMPLEMENTATION.md#v2-binding-and-device-ownership)
- [ ] Verify both the default unsigned and opt-in release paths, including upgrade signing identity and versionCode. [Signing contract](USAGE.md#android-release-signing)
- [ ] Before using custody, check durable PostgreSQL settings, isolation and access auditing. Verify exact replay, cross-device conflicts and export integrity. Confirm that retain holds the original event and custody ACK can advance it. Rehearse authorized recovery of the original evidence. [Custody modes](IMPLEMENTATION.md#exceptional-sms-custody)
- [ ] Before introducing sensitive data, verify authenticated transport, origin restrictions, credential handling, least privilege, backup and restore, and log redaction. Current Android binding URLs use HTTP. Use isolated synthetic scenarios until the target setup passes review. [Configuration and recovery](USAGE.md)
- [ ] Obtain separate authorization and acceptance on native devices, SIMs, and accounts for permissions, SIM changes, background restoration, SMS receipts and platform capabilities. A call bridge requires actual two-way audio and the project’s human listening gate. Report each accepted and outstanding capability accurately. [G0 verification plan](08-测试与验收计划.md) · [Historical handoff](18-开发部署与交接现状-2026-11-21.md)

### 0.1.1 历史聚焦门槛 / Historical focused gates

以下复选项在最终证据到达前保持未勾选。Keep these unchecked until final evidence arrives.

- [ ] 核对 legacy `/api/health`、process `/livez`、Core DB / ownership `/readyz` 的 200 / 503、鉴权 `/api/business-health` / `/api/channels` 同投影与 no-store，不发真实消息。 / Check layered endpoints, auth / no-store and common projection without real sends.
- [ ] 覆盖 w21 结构化分类、同账号重启 / 重连 / online 不清 latch、持久化不明围栏、旧代 / 账号 / 连接结果隔离、可信 fresh-QR 恢复及 start ACK 不绿。 / Cover structured w21, durable sticky blocking, uncertainty, stale scope and trusted recovery rather than start ACK.
- [ ] 使用独立原生 PG 核对 **38 迁移**，0037 固定 channel 健康与 0038 原 SMS QQ / TG 结果，不新增日志 / 台账；旧 NULL 未观测不回填，新意图 single handoff / noRetry，重启不补发。 / Verify 38 migrations, D08 fixed projections, legacy NULL and no resend on real isolated PostgreSQL.
- [ ] 四语 / 明暗 / 手机宽度检查 header / banner / dashboard / channels 同语义，旧 enabled QQ 缺业务证据 unknown / legacy，不绿；短信受理不当送达，展示无 retry 控件。 / Verify UI consistency, legacy unknown and acceptance-versus-delivery without retry actions.
- [x] 已回填实际 Node 22.23.5 的 Protocol 41/41、QQ 94/94、Core 1383 pass / 6 条件 skip，以及最终 Web 49 files / 339 cases 全通过、exit 0；Web 类型 / 四语检查通过，不把重叠子集相加。 / Actual Node 22.23.5 results, including final Web 49 files / 339 cases, exit 0 and type / four-language checks are recorded; overlapping subsets are not added.
- [ ] 核对五个 0.1.1 资产名、Bun Linux / Windows 内嵌 38 迁移、最终摘要 / notices，保留 v0.1.0 资产不覆盖。 / Check all five artifact names, embedded migrations, hashes / notices and untouched historical assets.
- [ ] 正式 APK 0.1.1 / code 5 与旧正式证书 `5bc3a78318492ee883f7175d41cff65e62082403a202413cdbffe76676c5845d` 一致；原位升级独立正式 code 4 QA 并核对数据，不覆盖正常 debug、不卸载 / 清数据。 / Check same-certificate code-5 build and isolated data-preserving code-4 upgrade, never the working debug App.
- [ ] 最后采集八张 `docs/media/health-0.1.1/{light,dark}-{channels,dashboard,sms-thread,mobile}.png`，登记源码 / 合成数据 / 脱敏；旧 13 张 App code 4 不冒充 code 5 新图，补新 QA 或明确同 UI 对照。 / Capture eight final health views and source / privacy evidence; retain code-4 images as history, with new code-5 QA or unchanged-UI comparison.
- [ ] 区分仓库修复、发布与生产运维；本轮不宣称真实 QQ 账号恢复、真实短信或双向通话通过。 / Keep repository repair, publication and production operations separate; no live-recovery or communication claim.

## Focused offline verification / 聚焦离线验证

- [ ] 分开核对撤销落盘与清理未确认、窄屏键盘焦点及断点切换、Android 退出记录的进程和时间边界。 / Check revoke commit versus cleanup, compact-navigation focus and breakpoint behavior, and the process and date limits for Android exit history.

- [ ] 核对开页语言变更时的原绑定、保存状态和对话框边界；核对告警徽标的零、溢出、断线及退役会话；核对 SIM 写入与审计同事务及不明提交时不重送。 / Check Activity locale ownership and deferral, alert badge zero/overflow/disconnect/session retirement, and atomic SIM auditing without resubmission on an uncertain commit.

- [ ] 用合成夹具覆盖开机记录丢失或不可读、旧绑定、系统拒绝和重投；区分系统请求和当前连接。 / Cover missing or unreadable boot records, a different binding, framework denial and redelivery; distinguish a request from the current connection.
- [ ] 用合成夹具核对设置提交后的匹配、不同及读取失败，以及改名拒绝、审计回滚、混合停用与审计去重。 / Check settings readback match, mismatch and failure; check rename refusal, audit rollback, mixed disable and audit deduplication.

- [ ] 分开验收 Android 默认关闭、选择开启、暂停、拒绝启动、换绑和旧事件不重投。确认通话诊断不会提升能力等级。 / Check Android default-off, opt-in, pause, denied start, rebind and no old-event redelivery separately. Confirm that call diagnostics cannot raise capability.
- [ ] 单独运行 [WAV 合成用例](../tools/audio-probe/README.md)，不能作为实时音频验收。 / Treat the WAV synthetic fixtures as offline analysis, not live audio acceptance.

预先只查看 `npm run check:offline`；组件检查和直接许可证声明盘点见[离线工具](../tools/README-offline-checks.md)。组件通过不替代真实验收，也不代表发布许可证完整。 / Start with the plan. A component check or direct-declaration inventory is not live acceptance or a complete release-license review.

From the repository root, using pre-provisioned Node.js and package dependencies, run the focused Core and Web groups in the usage guide. Run the following model and SQLite fixtures on native Python. They cover source wiring, uncertain pending intents and migration predicates with synthetic data. The SQLite fixture creates temporary databases in the current directory and removes them after the run.

从仓库根目录使用预置的 Node.js 及包依赖，按使用手册运行 Core 与 Web 聚焦测试。以下原生 Python 夹具覆盖源码接线、待确认意图和 SQLite 迁移查询，使用合成数据。SQLite 夹具在当前目录建立临时数据库并在完成后清理。

```sh
python -B -m unittest discover -s tools -p test_binding_guard_model.py -v
python -B android/app/src/test/test_binding_fence_sqlite.py -v
python -B -m unittest discover -s tools -p test_sms_intent_model.py -v
```

[Native checks](USAGE.md#native-builds-and-checks) · [Binding model](../tools/test_binding_guard_model.py) · [SQLite fixtures](../android/app/src/test/test_binding_fence_sqlite.py) · [SMS intent model](../tools/test_sms_intent_model.py)

### Demo capture / 演示录制

For an authorized capture, use a fresh synthetic demo on port `41730`, a same-origin Web build, the installed local `ws` package, native Chrome and FFmpeg. Run the capture from the repository root with the Chrome executable and a new project-relative directory. Compare the captured states with the expected dashboard, second alert history page and return to Latest, channel acknowledgement and audit readback, open device alert, binding cancellation and simulated send before replacing published files. [Capture script](../tools/demo/capture.mjs) · [Demo commands](../README.md#development)

经授权录制时，使用 `41730` 端口上新启动的合成演示、同源 Web 构建、本地 `ws` 包、原生 Chrome 和 FFmpeg。在仓库根目录向录制脚本传入 Chrome 程序路径和新的仓库相对目录。检查仪表盘、告警第二页与返回最新、渠道告警已确认与审计核对、设备告警仍未处理、绑定取消和模拟发送的结果后，再更新发布素材。[录制脚本](../tools/demo/capture.mjs) · [演示命令](../README.md#development)

```sh
node tools/demo/capture.mjs "path/to/chrome" docs/media-review
```

### Documentation check / 文档检查

From the repository root, run `python -B -m doctest docs/RELEASE-CHECKLIST.md`. This checks both language headings, plain relative Markdown links, heading fragments and embedded NUL bytes in the twelve listed documents, plus the current install / quickstart / release references in README. Pending screenshot targets are code literals, not claims of existing media. Playback, pixels, binaries and external URLs require separate checks.

在仓库根目录运行 `python -B -m doctest docs/RELEASE-CHECKLIST.md`，检查下列十二份文档的双语标题、相对链接、标题锚点与 NUL 字符，并核对首页安装 / 快速开始 / 本版验收链接。待截图路径以代码目标列出，不是假称素材已存在。播放、像素、二进制及外部 URL 单独核验。

```pycon
>>> import re
>>> from pathlib import Path
>>> from urllib.parse import unquote, urlsplit
>>> root = Path.cwd().resolve()
>>> docs = ("README.md", "AGENTS.md", "CONTRIBUTING.md", "CHANGELOG.md",
...         "docs/IMPLEMENTATION.md", "docs/USAGE.md", "docs/VERIFICATION.md", "docs/RELEASE-CHECKLIST.md",
...         "docs/INSTALL.md", "docs/QUICKSTART.md", "docs/RELEASE-0.1.5.md", "docs/RELEASE-NOTES-0.1.5.md")
>>> link_pattern = re.compile(r"\[[^]\n]+\]\(([^()\n]+)\)")
>>> heading_pattern = re.compile(r"^#{1,6} (.+)$", re.M)
>>> def slug(heading):
...     return re.sub(r"[^\w -]", "", heading.lower()).replace(" ", "-")
>>> issues = []
>>> for name in docs:
...     source = root / name
...     text = source.read_text(encoding="utf-8")
...     if "\x00" in text or not {"## English", "## 简体中文"}.issubset(text.splitlines()):
...         issues.append((name, "language headings or encoding"))
...     for relative in link_pattern.findall(text):
...         link = urlsplit(relative.strip("<>"))
...         if link.scheme or link.netloc:
...             continue
...         target = (source.parent / unquote(link.path)).resolve() if link.path else source
...         if not target.is_relative_to(root) or not target.exists():
...             issues.append((name, relative))
...             continue
...         if link.fragment and target.suffix == ".md":
...             headings = heading_pattern.findall(target.read_text(encoding="utf-8"))
...             anchors = set(re.findall(r'<a\s+id="(.+?)"', target.read_text(encoding="utf-8")))
...             if unquote(link.fragment) not in {slug(heading) for heading in headings} | anchors:
...                 issues.append((name, relative))
>>> issues
[]
>>> readme = (root / "README.md").read_text(encoding="utf-8")
>>> references = {"docs/INSTALL.md", "docs/QUICKSTART.md", "docs/RELEASE-0.1.5.md", "docs/RELEASE-NOTES-0.1.5.md"}
>>> targets = {urlsplit(link.strip("<>" )).path for link in link_pattern.findall(readme)}
>>> references.issubset(targets)
True

```
