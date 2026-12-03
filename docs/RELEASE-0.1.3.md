# v0.1.3 release acceptance / 发行验收

[简体中文](#简体中文) · [English](#english) · [发行说明 / Notes](<RELEASE-NOTES-0.1.3.md>) · [安装 / Installation](<INSTALL.md>)

## 简体中文

2026-12-03（Asia/Taipei）。本版为 QQ 失效会话的单次自动公开 worker 重建与新 QR 流程，目标 0.1.3 / schema42；此前 0.1.2 邮件能力延续。最终源码由不可变 v0.1.3 tag / release-input.json 识别，归档以同 Release 的 SHA256SUMS 核对；历史发行与验收不覆盖。

| 实际验证 | 结果及边界 |
| --- | --- |
| Protocol / QQ | 实际 Node 22，Protocol 43、QQ 134 通过，无真实账号发送 |
| Core | 1697 pass / 8 条件 skip；聚焦结果与全套重叠，不叠加 |
| Web | 428 全通过；包括自动恢复与状态反馈 |
| 最终 Linux / Windows 二进制 | 原生验收各 61 项通过；同 Linux 二进制另 38 项合成业务检查通过，含自动恢复控制接纳但不授予认证、旧短信不补发 |
| 原生 PostgreSQL | 42 迁移新装及旧版本增量升级各通过 |
| 正式 APK | 0.1.3 / versionCode7、io.voipgw.gateway；构建 / Lint / apksigner / aapt exit0，原证书、单签名、v1 / v2、非 debug；min19 / target34 / compile35；Lint 0 errors / 47 warnings |
| 公开 worker 实测 | 一次公开重建约 6 秒产生新 QR；不删除 pair / data / session |
| 真实浏览器 | 自动显示新 256×256 PNG，无需手动退出 / 解绑 / 额外读取步骤；未由 AI 扫码 |
| 数据保留 | 配对、账号、session、业务记录及已启用邮件 revision3 / 代次 / 秘密摘要保留 |

QQ 自动流程先持久申领，每个确认失败一次；0042 仅固定当前失败标记，无恢复队列 / 历史日志。独占 ownership 下，启动精确退役旧 QQ 控制操作并写退役审计后才监听。retired_unknown 仅证明旧控制退役，原执行结果仍未知；本地明确未派发的竞争可按原 claim / 账号 / 失败证据精确释放后继续，交接不明不重放。身份缓存仅 accountId，不存票据或认证证明。

新 worker 必须有 waiting_qrcode、isLogin=false、isOffline=false、coreReady=false、qrLoginAccepted=false 与新 QR URL；普通 false/false、旧 QR 或 API ACK 不够。扫码后须同账号 ready / coreReady=true、新 authEpoch、原操作 / 连接及期限匹配才能进入“认证完成，业务待验证”。用户完成扫码，未执行真实消息、SMS、邮件或电话探测，不声明实际 QQ 登录、送达或双向音频通过。

### 核对命令与成品

~~~sh
# packages/protocol
node node_modules/typescript/bin/tsc -p tsconfig.json
node --test test/*.test.mjs
# core / web (each package)
node node_modules/vitest/vitest.mjs run --pool=threads --maxWorkers=1 --no-file-parallelism --testTimeout=60000 --hookTimeout=60000
# root
node --test adapters/qq/test/*.test.mjs
# native artifact acceptance, isolated configuration via stdin
python tools/release/native-smoke.py < <private-dedicated-config>
~~~

正式 APK 摘要、证书与构建命令记录于生成元数据 release-apk.json（本地完整元数据为 `output/release013-apk.json`）；APK 业务 UI 不变，未安装或升级手机。五个主资产为 Linux x64、Windows x64、独立 Web、后端源码及 Android APK；签名身份 / 递增 code 仅是升级前提，不能替代原位保数据验收。

升级先停止旧 Core / 适配器并备份 PostgreSQL、原绝对数据目录、私有配置与 session，再更换成品。保留当前启用邮件配置，不保存默认值来升级。迁移后回滚须匹配数据库 / 文件 / 程序备份，不能仅换回旧程序；不回填或补发旧短信。生产最终二进制与公开归档的身份分别以对应记录核对。

## English

2026-12-03 (Asia/Taipei). Version 0.1.3 / schema42 adds one automatic public worker rebuild per confirmed QQ authentication failure and retains 0.1.2 mail capability. Immutable tag / release-input.json identify source; same-Release SHA256SUMS identify archives. Historical releases and acceptance remain unchanged.

| Actual verification | Result and scope |
| --- | --- |
| Node 22 | Protocol 43, QQ 134, Core 1697 pass / 8 conditional skips, Web 428; overlapping focused results are not added |
| Final Linux / Windows binaries | 61 native acceptance checks each passed; the same Linux binary passed 38 synthetic business checks, including automatic-control admission without authentication and no old-SMS replay |
| Native PostgreSQL | 42-migration fresh install and additive old-version upgrade each passed |
| Official Android | 0.1.3 / code7; build / Lint / signature / package / version checks exit0, unchanged single release signer, v1 / v2, non-debug; min19 / target34 / compile35; Lint 0 errors / 47 warnings |
| Live public worker / browser | One rebuild produced a fresh QR in about six seconds; browser automatically displayed a 256×256 PNG without manual logout / unpairing / extra reads |
| Preservation | Pairing / account / session / business records and enabled mail revision3 / generation / secret-set state remain |

Migration 0042 stores only the current failure marker. Startup owns the exclusive lock and retires / audits exact old controls before listening; retired_unknown preserves original uncertainty. Only a claim proven locally unsent can be released against its exact account / failure / claim; uncertain handoff is never repeated. Identity cache holds accountId only, not tickets or login proof.

Fresh-worker waiting_qrcode, isLogin=false, isOffline=false, coreReady=false, qrLoginAccepted=false and a changed QR URL establish waiting for scan. After the user scans, same-account ready / coreReady=true, changed authEpoch and matching operation / connection / deadline establish authenticated-but-business-unverified. ACK / online / cached QR are insufficient. No AI scan, real message / SMS / mail / call probe, phone install or upgrade was performed; no real login / delivery / two-way audio claim follows.

Commands above record package tests and isolated native acceptance. APK metadata release-apk.json records its digest / signer / build commands; business UI is unchanged. Verify all five main assets and archive hashes against the same Release. Stop old processes and back up the database, original private data / config / sessions before upgrade. Preserve enabled mail configuration; rollback after migration requires the matching database / files / program backup, never just an old binary.
