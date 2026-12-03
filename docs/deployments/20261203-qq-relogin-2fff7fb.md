# QQ relogin repair / QQ 重新登录修复与部署

2026-12-03 · Asia/Taipei · 线上版本 0.1.1-qqfix.2fff7fb

## 1. 现象与原因 / Problem and causes

用户在后台点击QQ“重新登录”看似无反应。实际存在多个独立问题：

| 层 | 已确认原因 | 修复 |
| --- | --- | --- |
| 横幅入口 | 原“重新登录”只是跳到/channels，同页点击没有定位反馈 | 改为明确的导航文案，并定位/聚焦QQ登录区域，不暗中发起POST |
| 主接线 | Core的最终接纳包装丢弃durable operationId，适配器拿不到businessContext，提前拒绝 | [参数保留包装](<../../core/src/channels/login-admission.ts>)完整传递ID及late evidence，主程序使用同一被测入口 |
| 恢复状态 | 认证阻断覆盖login_pending，并重播旧kernel失败，Core因此拒收QR或清除恢复关联 | [QQ适配器](<../../adapters/qq/src/napcat-backend.mjs>)保持pending与原accountId，发新的关联reauthentication观测，不重播强负面；Core只认严格同scope/operation的公开离线证据 |
| 页面反馈 | 长等待/unknown无可操作读回，导致按钮持续不可用 | 10秒截止、明确等待/unknown反馈、只读操作状态及精确终态release/audit读回；不靠idle或刷新清除unknown |
| 缓存在线 | 原提示会把已生成QR覆盖成空，离线后也不恢复显示 | 保留当前QR、提示未确证，真实离线后恢复提示；缓存在线不算认证成功 |
| 当前上游状态 | 实装NapCat仍报告isLogin=true/coreReady=true，公开RefreshQRcode返回QQ Is Logined，不能生成新QR | 将精确拒绝映射为固定QQ_SESSION_STILL_ONLINE；重连为空映射为QQ_SESSION_RECONNECTING；四语给出官方客户端退出桌面会话后手动刷新步骤 |

**软件链路已修复，QQ尚未由用户重新认证。** 未伪造在线、未自动退出/重启官方QQ、未扫码、未试发消息。页面明确区分“控制请求收到”和“账号认证有效”。

## 2. 操作占用与安全边界 / Operation fence

原unknown请求93681418-eec8-45c9-a33b-3de00ecdbe77于02:42:50.446592Z创建。现存数据不足以把它重分类为ACK或确定未执行。停止旧Core与旧adapter、退役全部旧控制连接并确认无Core ownership后，仅对这个精确UUID＋created_at＋terminal仍NULL写retired_unknown，随后通过已鉴权的现有精确release API原子释放并写审计。原执行结果仍unknown，不冒称invalid/成功，也不清认证latch。

[0041迁移](<../../core/migrations/0041_login_retired_unknown.sql>)只扩终态约束，不自动更改或释放任何旧行。正常运行不会自动生成retired_unknown；它是经维护确证控制连接已退役后的记录。UI仅对服务器确认的同ID终态、经明确确认后释放，再按同ID查询恢复审计；没有证据则继续围栏。

认证恢复仍要求同原操作、同账号/连接、真实公开离线证据与新认证epoch。普通online、二维码生成、HTTP200、ACK、连接重启都不能清已知w21/-10003认证阻断。旧短信不回放、不改收件人。

## 3. 实际验证 / Executed validation

| 验证 | 实际结果 |
| --- | --- |
| 运行环境 | 本机原生Node22.23.5；生产Node20.20.2及Bun1.4.5 Linux x64 baseline；无Docker/WSL/模拟器 |
| Core全套 | 204 files通过、6 files条件skip；1687 pass、8 skip；随后新增迁移静态用例及最终真实adapter/Core桥接2项通过 |
| Core聚焦 | 54 pass，含真实AdapterManager＋真实NapCatBackend＋内存public API，证明操作ID保留、QR读回、false/true严格恢复 |
| QQ适配器最终全套 | 111 pass，0 fail/skip，exit0；只合成API/本机回环，无真实消息 |
| Protocol | 43 pass，exit0 |
| Web全套 | 53 files / 407 pass；最终新增online提示后4 files / 42 pass，均exit0，不能重复相加 |
| 静态与构建 | Core/Web类型检查、全站Web lint、四语键、Vite259modules、Linux原生构建与--self-test通过 |
| PG14.24克隆 | 用生产备份恢复，40→41、邮件配置/秘密摘要不变、unknown不自动更新；clone-only禁用邮件后实际二进制启动，retired_unknown读回/release/audit均通过 |
| 生产UI | 独立临时Edge实际点击“重新登录”，看到即时请求、随后固定online提示；操作读回idle。另一次只读读取步骤确认完整文案；浏览器/临时profile已关闭 |
| 生产资源与数据 | 12个公网Web资源摘要匹配；7个实际adapter模块匹配；设备在线；原凭据/配对/7短信/4任务/13通话/API账号摘要匹配 |

首次克隆pg_restore触发既有邮件函数search_path问题，未计成功；改为克隆内pre-data→限定public函数search_path→data→post-data后验证通过。这个路径仅作用于隔离库，未改生产邮件函数或配置。早期部署脚本参数/路径错误均在门禁处终止，核对状态后修正，不作为通过证据。

实际请求验证未生成二维码：NapCat在线拒绝是本次被验证的返回结果，不能写成真实扫码通过。官方QQ原PID762012保留，邮件revision3及已启用状态/凭据摘要保留；不恢复为此前的默认关闭配置。

## 4. 线上身份、备份与回滚 / Deployment

| 项目 | 最终身份 |
| --- | --- |
| 入口 | https://sip.mwm.mom/channels#channel-login-qq |
| 线上版本 | 0.1.1-qqfix.2fff7fb |
| 功能提交 | b79071a43337caddcbb8da948348c743128b5c6e |
| 测试计数提交 | a0d22a609ebb24b918bce22dac4471bef70cc7af |
| 最终反馈/构建提交 | 2fff7fb2d3c95e3b525c5dfeb4d6bc08a734907b |
| 二进制SHA256 | 4d1629d1d3de37149988b4b46dfe74701b028af8ac691b30a8cef6ac648c440a |
| 私有包SHA256 | f7130dd3a6e0e393a6e35e9016a5a1059f886dd12bda2cb32b7cf937bfb943b4 |
| 数据库 | PostgreSQL14.24，41迁移 |

服务器路径（非本地工作区路径）：

~~~text
/home/carzygod/sip2im/releases/qq-relogin-2fff7fb/
/home/carzygod/sip2im-backups/before-qq-relogin-b79071a-20261203T1220/
/home/carzygod/sip2im-backups/before-qq-relogin-b79071a-20261203T1220/final-feedback-2fff7fb/
~~~

备份含逻辑数据库、私有安装/配置/会话、旧email及v0.1.1运行发行、systemd设置；后续反馈切换前另存当时数据库与服务设置。官方QQ保持原进程，其文件是crash-consistent备份，不冒称账号应用级一致性。回滚须先停写、保留新增业务，再按同点恢复数据库/程序/配置/服务，不只换旧二进制连接新schema，不直接回灌丢弃新消息。

## 5. 用户下一步 / Next step

1. 刷新[渠道页](https://sip.mwm.mom/channels#channel-login-qq)；若本地旧页面显示待确认，使用“读取登录操作状态”看确切终态/证据，不连续重发登录。
2. 在手机QQ的登录设备管理，或服务器官方QQ客户端，退出这台桌面QQ会话。后台“登出”当前适配器不支持，不能代替官方退出。
3. 回后台点“刷新二维码”，按提示扫码。没有新二维码时读取当前登录步骤查看具体原因，不复用旧二维码或自动重试。
4. 新认证被观测后先显示“恢复待验证”，不是历史短信补发或消息送达证明。

完整线上提示截图：[QQ会话仍在线](<../media/qq-relogin/online-session-guidance.png>)。

## English

The apparent no-op had several causes: the banner was navigation only; production admission dropped the durable login operation ID; a latched authentication failure overwrote login_pending and caused Core to reject QR steps; cached-online feedback erased the code; and the installed public NapCat API rejects fresh QR generation while it considers QQ logged in. These are now separated with correlated recovery, strict offline proof, visible request/operation feedback and fixed four-language online/reconnecting guidance.

Production runs 0.1.1-qqfix.2fff7fb with schema41. The exact old unknown operation was marked retired_unknown only after both old control processes stopped, then released through an authenticated audited API. Its original execution outcome remains unknown. No QQ logout, restart, scan, message, mail or call probe was performed. Existing enabled mail configuration and secrets, device identity and business records were preserved. The actual public UI click showed the correct online-session refusal and left the operation idle; successful account reauthentication was not claimed. The user must sign out of the desktop session through official QQ before manually refreshing and scanning a new QR.
