# v0.1.2 release acceptance / 发行验收

[简体中文](#简体中文) · [English](#english) · [发布说明 / Notes](<RELEASE-NOTES-0.1.2.md>) · [安装 / Installation](<INSTALL.md>)

## 简体中文

2026-12-03（Asia/Taipei）。本版成品和生产核验已完成；源码身份以不可变v0.1.2标签及同Release的release-input.json为准，最终归档摘要以SHA256SUMS为准。发布与下载核对是负责人最后执行的外部步骤，不能由本文或本地构建替代。v0.1.1及其验收保留历史，不覆盖。

本版包含邮件SMTP/POP3/HMAC、安全默认和QQ重新登录反馈/关联修复，41迁移；Android0.1.2/code6为版本元数据及一处空白修正。新配置全部关闭，现有生产明确开启的邮件revision/epoch/secrets在升级中保持不变。QQ认证仍需用户完成官方退出与扫码，未宣称恢复成功。

| 实际验证 | 结果及范围 |
| --- | --- |
| Protocol | 实际Node22.23.5，tsc后node --test，43/43通过，exit0 |
| QQ与演示 | 同Node，QQ111/111、demo14/14，合计125；无真实账号发送 |
| Core完整 | 205files通过/6files条件skip；1688通过/8skip，共1696，exit0；严格tsc通过 |
| Web完整 | 53files/408cases通过，exit0；严格tsc、全站eslint、四语键通过 |
| 构建 | Core tsup四入口、Web Vite259modules、Bun1.4.5 Linux/Windows baseline通过；依赖版本不升级 |
| 真实PostgreSQL | 原生PG14.24独立非管理员测试角色/空库，新装41迁移与旧38基线升级到41，各1integration通过；旧NULL不补排、配置和防重验证 |
| 最终Linux二进制 | 61/61原生新装/鉴权/资源/邮件默认关闭/重启检查，ok:true，exit0 |
| 最终Windows二进制 | 同范围61/61，ok:true，exit0；通过SSH loopback专用测试库，不连接生产业务库 |
| 同Linux二进制业务 | 38/38合成业务检查，exit0；w21、online/重启不清latch、旧NULL与重复不发、固定原短信结果 |
| 发行工具 | Python55/55；Node打包/服务/归档guard31通过/1平台skip（总32），exit0 |
| 正式APK | 原生Gradle8.14.3/AGP8.7.3，Lint0errors/47warnings、正式重构建、apksigner、aapt全部exit0；同证书v1/v2、单签名、非debug、包名io.voipgw.gateway、0.1.2/code6、min19/target34/compile35 |
| 生产 | 官方Linux字节匹配、41迁移、1fresh在线设备/1Core锁、12Web资源匹配；原7短信/4任务/13通话及设备凭据/配对/API账号摘要保持，邮件revision3启用配置/秘密保持；QQ原进程与reauth_required保留 |

Core主套件8skip包括6个显式opt-in数据库用例及2个Windows不支持的POSIX用例；其中本版两项邮件PG已单独执行。聚焦结果与全套重叠，不叠加。native报告明确platformAccounts=false；合成通过不等于真实邮箱送达、QQ恢复、蜂窝短信或双向音频。

## 二进制与APK身份

| 文件内容 | SHA256 |
| --- | --- |
| Linux sip2im | fc85587c5c3059209d3e616b1ff5a90c44db68ee5a3d40ad0f71947929b498e0 |
| Windows sip2im.exe | 7f97aa29ba2159ee7e7c81e925b5b8409654f9e8fd6ea7f5bf753b06ab84c982 |
| SIP2IM-v0.1.2-android.apk（1,871,479bytes） | a1ca7be95d62b40e781d26ea0d3cceeb243954ffd9e6ea8b622ab9417638d7e2 |
| APK正式证书 | 5bc3a78318492ee883f7175d41cff65e62082403a202413cdbffe76676c5845d |

归档包含最终文档，故tar/ZIP摘要与表中二进制摘要不同。以同Release的SHA256SUMS及release-input.json精确核对5主资产和辅助文件。文档重打包不改变受验收的二进制或内嵌Web/迁移字节。

## 已执行命令与证据

node指本轮实际22.23.5，Python为预置原生运行时。数据库URL和管理员/签名秘密只通过私有环境或stdin传入，不印入报告。

~~~sh
# packages/protocol
node node_modules/typescript/bin/tsc -p tsconfig.json
node --test test/*.test.mjs
# core
node node_modules/typescript/bin/tsc --noEmit
node node_modules/vitest/vitest.mjs run --pool=threads --maxWorkers=1 --no-file-parallelism --testTimeout=60000 --hookTimeout=60000
# root
node --test adapters/qq/test/*.test.mjs tools/demo/*.test.mjs
# web
node node_modules/vitest/vitest.mjs run --pool=threads --maxWorkers=1 --no-file-parallelism --testTimeout=60000 --hookTimeout=60000
node node_modules/typescript/bin/tsc --noEmit
node node_modules/eslint/bin/eslint.js src
node scripts/check-i18n.mjs
node node_modules/vite/bin/vite.js build
# official native artifacts and acceptance
node tools/release/build.mjs --target all --version 0.1.2 --bun <reviewed-bun-1.4.5> --out-dir <fresh-output> --native-cache <verified-cache>
python tools/release/native-smoke.py < <private-dedicated-config>
python3 native-business-smoke.py --dedicated < <private-dedicated-config>
~~~

最终证据本地ignored输出：.dsh-ops/release012-{protocol-final,core-full,web-full,qq-demo}.txt、release012-pg-{fresh,email_upgrade}.txt、release012-{linux,windows}-acceptance.json、release012-linux-business.json及output/release012-apk.json。正式报告只含结果与摘要，不含私钥/密码/QR/邮件正文。APK初次Lint发现Credentials.kt多缩进，做空白修正后Lint与正式构建重新通过，没有baseline/suppress；没有手机安装/原位升级QA，不复用旧code5验收。

## 生产部署与回滚

正式版本已用相同受验收Linux二进制部署，保留原绝对data-dir、配置和平台会话。部署前确认无在途SMS/通话并备份；现有schema41无需再迁移或重置配置。外部QQ进程未退出/重启/扫码，未进行真实消息探测。

服务器路径（host paths）：

~~~text
/home/carzygod/sip2im/releases/v0.1.2/native/sip2im
/home/carzygod/sip2im/releases/v0.1.2/backend/adapters/qq/
/home/carzygod/sip2im-backups/before-v0.1.2-20261203T1400/
~~~

回滚必须先停写、保存升级后新增业务，再恢复同一数据库/私有文件/程序/服务备份点，不能用旧二进制直接连接新schema。旧QQ认证阻断保留，邮件配置不恢复默认off。公开v0.1.1资产/tag不覆盖。本轮不安装APK到用户手机；同证书/递增code是升级前提，不能代替实际保数据升级验收。

## English

Actual Node22.23.5 passed Protocol43, QQ111/demo14, Core1688 with8conditional skips, and Web408/53files; strict types, lint, locale keys and builds passed. Dedicated native PG14.24 install/upgrade integrations each passed. Final Linux and Windows binaries each passed61checks, and the same Linux binary passed38synthetic business checks. Release guards passed Python55 and Node31 with1platform skip. Official Android0.1.2/code6 rebuilt with the unchanged certificate, v1/v2 single signature, non-debug metadata; Lint0errors/47warnings and static signature/version checks passed. No phone install/upgrade, live mail/message/SMS/call/voice or successful QQ reauthentication is claimed.

Production now runs the same accepted Linux binary with schema41, existing enabled mail settings/secrets and business records preserved. Native verification uses isolated databases and marks platformAccounts=false. The immutable v0.1.2 tag and same-release release-input.json identify final source; SHA256SUMS identifies final archives. Publication/download verification is a separate final action, not implied by local compilation. Prior releases stay immutable. Rollback requires a matched database/files/service backup after preserving later writes. The user still owns actual QQ sign-out and scan.
