<p align="center"><img src="docs/media/brand/sip2im-logo.png" width="160" alt="SIP2IM"></p>

# SIP2IM v0.1.5

**把 Android 手机变成自己掌控的短信与电话网关。** [v0.1.5 正式发行](https://github.com/copypasteltd/SIP2IM/releases/tag/v0.1.5)，按[五分钟快速开始](#五分钟快速开始)运行 Core 与管理后台，再绑定手机；短信可直接使用，QQ / Telegram 与 SIP 语音需要另装可选组件。

**Turn an Android phone into an SMS and call gateway you control.** [v0.1.5 release](https://github.com/copypasteltd/SIP2IM/releases/tag/v0.1.5), follow the [five-minute start](#five-minute-start) to run Core and Web admin, then bind your phone. Direct SMS is available without platform adapters; QQ / Telegram and SIP voice need separate components.

[简体中文](#简体中文) · [English](#english) · [完整截图 / Screenshots](#screenshots) · [SIP / SMPP](#protocols) · [源码开发 / Development](#development) · [文档 / Docs](#references)

> v0.1.5 修复设备秒级快钟导致 probe / 必需权限状态投影陈旧：≤5 秒偏差仅截断当前投影时间，保留原始设备时间、原权限数组、排序和同时间 first-wins；大幅未来、重复和延迟不洗新，不回放旧短信。Core1734通过/9条件跳过，Web428、Protocol43、QQ与演示148通过；真实PG时差矩阵、新装/升级，Linux/Windows各61项、同Linux38项业务检查通过。正式Android0.1.5/code9本轮177测试通过，Lint0错误/51警告，原证书签名；仅版本元数据，手机保持已授权更新的0.1.4/code8同签名调试修复版。本轮未再更新手机或发送真实短信。 [验收 / Acceptance](<docs/RELEASE-0.1.5.md>)。

> **生产邮件身份（2026-12-03）：** 邮件扩展已部署到 [线上邮件管理](https://sip.mwm.mom/email)，其邮件功能来源快照为 0.1.1-email.b59280f，现包含于 0.1.5 生产版本；当前生产用户已明确启用的配置、revision / 代次与秘密已设置摘要必须保留。四个开关默认关闭只适用于新安装 / 新配置，不覆盖现有生产配置；未执行真实邮箱、短信或电话探测。[生产部署记录](<docs/deployments/20261203-email-b59280f.md>)。The deployed production configuration is preserved; default-off is for fresh configuration only.

> **v0.1.5 邮件范围 / mail scope：** SMTP / POP3 / HMAC 由 0.1.2 延续至本版；新安装 / 新配置的总入口与三个业务开关默认关闭，生产已启用配置保留。当前不声明真实邮件、短信、电话或 QQ 登录成功；旧版测试数字不是 v0.1.5 最终资产证据。完整限制见[邮件说明](<docs/EMAIL.md>)与[v0.1.5 发行说明](<docs/RELEASE-NOTES-0.1.5.md>)。

## 简体中文

### 下载与功能边界

从 [GitHub Release v0.1.5](https://github.com/copypasteltd/SIP2IM/releases/tag/v0.1.5) 的 **Assets** 选择对应成品，以同页 [SHA256SUMS](https://github.com/copypasteltd/SIP2IM/releases/download/v0.1.5/SHA256SUMS) 与 release-input.json 核对最终文件。

| 成品 | 用途 |
| --- | --- |
| [Linux x64](https://github.com/copypasteltd/SIP2IM/releases/download/v0.1.5/sip2im-0.1.5-linux-x64.tar.gz) | `sip2im-0.1.5-linux-x64.tar.gz`：原生 Linux x86_64 / glibc |
| [Windows x64](https://github.com/copypasteltd/SIP2IM/releases/download/v0.1.5/sip2im-0.1.5-windows-x64.zip) | `sip2im-0.1.5-windows-x64.zip`：原生 Windows x64 |
| [Android APK](https://github.com/copypasteltd/SIP2IM/releases/download/v0.1.5/SIP2IM-v0.1.5-android.apk) | `SIP2IM-v0.1.5-android.apk`：正式手机网关，versionCode9，同正式证书 |
| [独立 Web](https://github.com/copypasteltd/SIP2IM/releases/download/v0.1.5/sip2im-0.1.5-web.zip) | `sip2im-0.1.5-web.zip`：供自定义部署使用；普通二进制用户无需另下 |
| [后端源码](https://github.com/copypasteltd/SIP2IM/releases/download/v0.1.5/sip2im-0.1.5-backend-source.tar.gz) | `sip2im-0.1.5-backend-source.tar.gz`：供审阅和自行构建，不是可执行成品 |

两个服务器成品目标均由 Bun 编译，包含 **Core、管理 Web、42 个数据库迁移、Argon2 原生模块及运行时**，使用时不需要安装 Node.js、Bun、npm 或另起 Web 服务。首次启动会把内置资源写入所选私有数据目录。

**PostgreSQL 15+ 必须另外安装。** 先准备专用角色及其拥有的专用空库；向导不会安装 PostgreSQL、创建角色或创建数据库。从零安装及建库命令见[安装指南](<docs/INSTALL.md#简体中文>)。一个数据库只运行一个 Core，不支持多副本或事务池代理。

v0.1.5 修复设备秒级快钟导致 probe / 必需权限状态投影陈旧：≤5 秒偏差仅截断当前投影时间，保留原始设备时间、原权限数组、排序和同时间 first-wins；大幅未来、重复和延迟不洗新，不回放旧短信。Core1734通过/9条件跳过，Web428、Protocol43、QQ与演示148通过；真实PG时差矩阵、新装/升级，Linux/Windows各61项、同Linux38项业务检查通过。正式Android0.1.5/code9本轮177测试通过，Lint0错误/51警告，原证书签名；仅版本元数据，手机保持已授权更新的0.1.4/code8同签名调试修复版。本轮未再更新手机或发送真实短信。 [验收 / Acceptance](<docs/RELEASE-0.1.5.md>)。

| 功能 | 可以做什么 | 使用前提 / 限制 |
| --- | --- | --- |
| 短信 | 后台收发、会话、分段、每 SIM 顺序与限速、结果对账 | 真实 Android、SIM、系统权限；未知结果不自动重发；送达需要独立回执 |
| 设备 | 六位码 / 二维码绑定、心跳、SIM、暂停、权限和后台检查 | 在线只说明当前握手，不证明短信或通话能力 |
| 后台 | 仪表盘、设备、短信、通话、平台渠道、接入管理、告警与设置 | 简中 / 繁中（香港）/ 英文 / 俄文；明暗主题和手机浏览器适配 |
| QQ / Telegram | 可选的账号登录、配对、短信指令、转发、通知与语音路径 | 后端独立安装，默认关闭；各项能力分别核对，不能仅凭“已登录”认定可用 |
| SIP / SMPP | 接入账号、权限、路由；标准电话 / 短信系统使用手机 SIM | 默认关闭；SIP 另需原生 Linux Asterisk；[协议与音频限制](#protocols) |
| Windows | Core、Web、外置 PostgreSQL、直接 Android 设备连接 | 不支持 QQ / TG Unix IPC 适配器，也不支持本版 SIP / Asterisk 集成 |

### 五分钟快速开始

**前提：外置 PostgreSQL 15+ 已就绪，已有专用空库和密码。** 五分钟目标是完成服务与首个管理员初始化；手机、SIM、可选平台的准备时间另计。完整步骤见[安装](<docs/INSTALL.md#简体中文>)与[快速上手](<docs/QUICKSTART.md#简体中文>)。

**1. 校验、解压，在含程序的目录运行。** Linux 下载对应归档与校验清单后：

```sh
sha256sum --ignore-missing -c SHA256SUMS
tar -xzf sip2im-0.1.5-linux-x64.tar.gz
chmod +x ./sip2im
./sip2im --self-test
./sip2im serve --data-dir ./data
```

Windows PowerShell：先将计算出的 SHA-256 与清单中对应 ZIP 的一行比较，再解压运行。

```powershell
Get-Content -LiteralPath .\SHA256SUMS
Get-FileHash .\sip2im-0.1.5-windows-x64.zip -Algorithm SHA256
Expand-Archive -LiteralPath .\sip2im-0.1.5-windows-x64.zip -DestinationPath .\SIP2IM-v0.1.5
Set-Location .\SIP2IM-v0.1.5
.\sip2im.exe --self-test
.\sip2im.exe serve --data-dir .\data
```

也可直接运行 `.\sip2im.exe`：默认命令为 `serve`、数据目录为当前目录下的 `data`、地址为 `127.0.0.1:47860`。`--self-test` 只检查运行时与 Argon2，不访问数据库。保持终端打开，Ctrl+C 停止后等待退出。

**2. 打开 [http://127.0.0.1:47860/setup](http://127.0.0.1:47860/setup)。** 程序只打印地址及口令文件的位置，**不会打印口令本身，也不会把它放进 URL**。在第二个本机终端读取 `data/setup.token`，只粘贴到自己的向导中：

| 系统 | 读取命令 |
| --- | --- |
| Linux | `cat ./data/setup.token` |
| PowerShell | `Get-Content -LiteralPath .\data\setup.token` |

**3. 完成四步向导。** 安装会写入所选数据库，核对目标后提交一次。

| 步骤 | 填写与核对 |
| --- | --- |
| 准备 | 选择语言 / 外观，输入本机初始化口令 |
| 数据库 | 主机、端口（通常 `5432`）、库、专用用户、密码和 SSL 模式；测试连接只读，不替你建库 |
| 管理员与服务 | 自选管理员及至少 **12 字符**密码；公开主机只填域名 / IP，监听地址默认 `127.0.0.1`，端口默认 `47860` |
| 检查并安装 | 确认专用空库、管理员与地址，安装 41 个迁移；确认完成后前往登录，没有默认账号密码 |

服务内置 [`/install-guide`](http://127.0.0.1:47860/install-guide) 四语安装页，可在初始化前后阅读。[向导全套截图](#setup-gallery)覆盖准备、数据库、管理员、确认、完成与安装说明。页面短暂断线时只查看原安装状态，不再次提交。

远程 Linux 安装时保持 loopback，在自己电脑执行 `ssh -N -L 47860:127.0.0.1:47860 your-user@gateway.example.com`，再打开本机向导；通过 SSH 读取服务器上的口令。不要把初装明文 HTTP 直接暴露到公网。

### 部署与后台运行

长期运行请固定**绝对数据目录**，例如 Linux `$HOME/.local/share/sip2im` 或 Windows `C:\SIP2IM\data`；每次使用原目录。相对路径按工作目录解析。数据包含数据库密码、安装状态及运行资源，POSIX 应仅账户可读写；Windows 需用本机目录 ACL 限制访问。

手机上的 `127.0.0.1` 指手机自己。先停 Core 并备份私有 `data/config.toml`，把现有 `[server]` 中的地址调整为手机可达的 LAN / VPN 配置，再用原数据目录启动：

```toml
[server]
host = "0.0.0.0"
port = 47860
public_host = "192.168.1.20"
```

手机访问 `http://192.168.1.20:47860/login`；`0.0.0.0` 是监听地址，不能作为访问地址。已有安装以配置中的地址 / 端口为准，单改 `--host` / `--port` 不会更新配置。只放行可信网段 / VPN，并保持 WebSocket 连通；Android 当前使用明文 HTTP / WebSocket。可自建 HTTPS 管理反代，但不能据此认定设备或 SIP / SMPP 也已加密。

先手动完成初始化并停止原进程，再选用程序旁的[原生 Linux 脚本](<tools/release/install-native.sh>)。它注册 **systemd 用户服务**，不安装数据库，`install` 不启动、不启用自启，默认不自动重启：

```sh
bash ./install-native.sh --action install --binary /absolute/path/to/sip2im --data-dir /absolute/path/to/private-data
bash ./install-native.sh --action start
bash ./install-native.sh --action status
```

按需使用 `--action stop` / `--action remove`；移除保留数据。要随用户管理器启动，可在确认配置后自行 `systemctl --user enable sip2im.service`；无人登录运行需另核对该主机的用户管理器 / linger 策略。脚本不替你配置这些策略。

Windows 使用[原生 PowerShell 脚本](<tools/release/install-native.ps1>)，注册**当前用户登录任务**，不是 Windows 系统服务，不保证无人登录时运行，也不保存登录密码。`Install` 只注册；`Start` 才请求立即运行：

```powershell
.\install-native.ps1 -Action Install -Binary "C:\SIP2IM\sip2im.exe" -DataDir "C:\SIP2IM\data"
.\install-native.ps1 -Action Start
.\install-native.ps1 -Action Status
```

按需使用 `-Action Stop` / `-Action Remove`。任务停止状态不等于 Core 已排空；维护前确认原进程退出。Linux 的 `--name` 与 Windows 的 `-Name` 可自定义名称，后续动作须使用同名。脚本的全部当前参数及恢复说明见[安装指南](<docs/INSTALL.md#简体中文>)。

### 连接手机并开始使用

正式 APK 为 **0.1.5 / versionCode9**，已重新构建并通过Lint、签名、版本和非debug核验，沿用原正式证书。本轮不安装或升级用户手机；遇debug签名不兼容停止，不卸载或清除绑定/队列。[验收](<docs/RELEASE-0.1.5.md>)。

1. 在手机浏览器确认服务可达；后台 **设备 → 绑定新设备** 签发十分钟有效的六位码 / 二维码。
2. App 扫码或手输服务地址与码；扫码只预填，核对服务器后明确确认。
3. 等待绑定持久保存，后台核对同一设备身份、最近心跳与 SIM；必要时在 App 点击“请求启动网关”，再核对握手。
4. 若结果未知，保留原绑定记录和 App 数据，继续同一次绑定核对；不要换码重复提交。已用绑定码被取消可能撤销设备。

| 用途 | 手机准备 |
| --- | --- |
| 短信接收 / 发送 | 分别授予接收 / 发送短信权限；有可用 SIM，设备未暂停 |
| SIM 与后台 | 检查电话状态、通知、电池与厂商后台限制；读取 SIM 号码是可选权限 |
| Shizuku | 另按[官方指南](https://shizuku.rikka.app/guide/setup/)安装启动，再在 App 请求授权；基本短信不以它为前提；重启后核对并手动恢复 |
| 蜂窝通话音频 | Android 13 / API 33+、兼容的设备与音频路径；Shizuku 已授权或设备在线均不等于可通话 |

App 主导航为**状态 / 检查 / 设置**，显示自身设备的统计及最近 20 条短信 / 通话预览；不新增手机发短信或回拨按钮。原生 UI 的 minSdk 为 19，不能据此推断 Android 4.4–12 的通话能力；更多机型仍需单独验证。[App 图库](#app-gallery)中的 13 张 code 4 图是 v0.1.0 历史 UI 参考；code9仅版本元数据更新，UI未改；本轮未安装/升级手机，旧图不作新版本验收。

| 后台入口 | 日常操作 |
| --- | --- |
| 仪表盘 / 设备 | 查看设备、SIM 和新鲜能力读回；绑定、改名、默认卡、暂停与撤销 |
| 短信 | 读会话；发送时选择设备 / SIM、核对号码正文后只提交一次 |
| 通话 | 查看分腿、事件、结束原因；浏览器通话默认受已验证设备名单限制 |
| 平台渠道 | 分别配置账号、登录、配对、短信 / 通知开关与单一来电平台 |
| 接入管理 | 独立的 SIP / SMPP 凭据、权限、在线会话、调用记录、录音与来电分配 |
| 告警 / 设置 | 确认告警、主题语言及运行参数；确认告警不代表故障已恢复 |

**排队 / 已接纳 ≠ 已发送 ≠ 已送达。** 投递报告默认关闭，仅在独立匹配证据齐备时显示送达。未知任务沿用原身份读回，不自动重发。MIUI / HyperOS 等可能另弹短信确认或限制后台，按 App 检查页核对实际权限，不把一次授权当永久保证。

后台侧栏或手机“导航”菜单可切换主题 / 退出；顶栏选择语言，`Ctrl+K`（macOS `⌘K`）打开命令面板。首次安装用初始化口令，登录用管理员密码，手机绑定用六位码，平台配对另用八位码，四者不能混用。

### 按需启用 QQ / Telegram

二进制不捆绑 QQ / Telegram 后端、QQ 客户端、NapCat、Koishi、Python、ntgcalls 或 Asterisk。可选平台需在**原生 Linux** 独立安装、配置并运行；在网页填入账号不会安装依赖。QQ 使用上游原版 NapCat，第三方组件的许可单独适用。

| 平台 | 接入方式与限制 |
| --- | --- |
| QQ | NapCat / OneBot 文字后端，KoishiRTC 等独立语音组件；后台扫码登录，再配对目标用户；账号风控受上游平台控制 |
| Telegram | Telethon 登录及持久会话；固定账号与私有 IPC，文本、指令、转发、通知分别启用；语音还需独立后端，不能从文本登录推定 |
| 语音 | 来电平台只选一个；配对、设备控制、双向音频都具备后才使用。平台不可用时不会自动改转另一平台 |

在“平台渠道”签发八位配对码，用自己的私聊发送给桥接账号；仅在相应功能已启用且能力读回可用时使用以下指令：

| 指令（号码为占位示例） | 行为 |
| --- | --- |
| `短信 +12025550123 你好`（或 `发送` / `发短信`） | 默认 SIM 发送，先排队，再反馈原任务结果 |
| `短信 本机号码/对方号码 内容` | 指定允许使用的 SIM |
| `拨打 号码`（或 `打电话` / `电话` / `call`） | 仅支持此能力的语音后端；先呼叫你，接听后再拨蜂窝号码 |

入站短信可转发给配对用户，通知和短信指令各有开关。[平台登录恢复](<docs/platform-login-recovery.md>)与[部署模板](<deploy/README.md>)含既有组件资料；其中旧端口、分离 Web 和能力说明应结合当前代码核对，不是首发二进制的一键全功能安装器。

### 邮件 SMTP / POP3 / HMAC（v0.1.5，新配置默认关闭）

邮件是独立 `/email` 管理页和 `/api/email` 文本能力，不是 QQ / Telegram 语音平台或来电目标。三个开关 `smsForwardEnabled`、`smsCommandsEnabled`、`alertsEnabled` 与总入口 `enabled` 均默认 `false`。仅支持校验证书的 TLS / 强制 STARTTLS，无 plain、无降级；管理台自身 HTTP 不会因此加密，输入凭据前须使用可信网络或既有安全反代。

- **收信转发：** 只处理启用后的新蜂窝短信；还受通用“转发短信”策略及设备资格约束。SMTP 最终 250 仅上游受理，不是邮箱收到、已读或 SMS 送达。旧 NULL = 未观测，不补发；unknown 不重试。
- **邮件发短信：** From 白名单不是鉴权；先等专用 POP3 邮箱基线 ready，再在后台选择确切设备 / SIM 生成三行 HMAC 命令，人工用纯文本寄出。生成 / 复制不寄信、不入队。首 poll 仅基线，最多 2048 封 / 单封 128 KiB / 每轮 16 new，不 DELE；只接纳有效 CN/HK E.164 目标，排除短号和紧急号。无独立签名 CLI。
- **告警邮件：** 只捕获新 open 周期；先前 accepted 且仍活动的同 scope 周期才按间隔提醒。unknown / rejected / suppressed / 确认 / 解决停止提醒，无旧告警补推。D08 仅原短信与活动告警固定当前结果，无邮件归档 / 投递历史。
- **保存与秘密：** 密码留空保留，明确 null 清除，GET 只返回 Set 布尔；CAS 冲突须读回合并，不自动重提。每次成功保存均换 epoch / keyId、重建基线并退役旧 queued 授权；保存不发测试邮件，但明确启用会允许后续业务。连接检查仅认证 / 能力，不 DATA / RETR / 发短信。

安全选项未收到答复不代表新增启用授权。邮件当前已有生产配置与启用状态必须保留；本版不执行真实邮箱、邮件、短信或电话探测，也不声明 QQ 登录成功。完整双语步骤和限制见[邮件操作说明](<docs/EMAIL.md>)；v0.1.5 的精确验证范围见[发行验收](<docs/RELEASE-0.1.5.md>)，不要套用历史 0.1.1 测试数。

### 健康状态与 QQ 故障恢复

“进程活着”“Core 就绪”“适配器连上”“账号在线”和“平台受理了这条消息”不是同一结论。顶栏、仪表盘与平台渠道使用同一份 `businessHealth` 业务投影；明暗 Graphite 和简中 / 繁中（香港）/ 英文 / 俄文保持同一语义。已启用的旧 QQ adapter 缺少业务证据时显示 **unknown / legacy（未验证）**，不显示业务绿色。

| 接口 | 用途 | 不能证明 |
| --- | --- | --- |
| `GET /api/health` | 兼容旧 DB / IPC 检查；响应头 `X-SIP2IM-Health-Scope: legacy-db-ipc` | 不作为平台业务总绿灯或业务监控 |
| `GET /livez` | 进程响应 / 停机状态 | 不代表数据库或 QQ 可用 |
| `GET /readyz` | Core 的 DB、独占所有权与停止接纳状态；就绪 `200`，否则 `503` | 可选平台故障不等于整个 Core 应重启 |
| 需管理员鉴权的 `GET /api/business-health` 与 `GET /api/channels` | 前者汇集各渠道，后者逐渠道返回 `businessHealth`；同一投影、`no-store` | HTTP `200` 是读回成功，不是业务成功或送达 |

QQ 的 **w21 / kernel -10003** 表示该次发送被上游认证校验拒绝，需要重新认证；不能据此推断拉黑、删好友或具体票据原因。确认的 `reauth_required` 会阻止该账号新外发并持久保留；重启、IPC 重连、普通 online、点登录 / 启动的 ACK 或确认告警都不能解除。只有与当前账号、连接和原恢复操作匹配的**新鲜公开 QR 认证完成证据**才能进入“认证完成，业务待验证”；仅缓存 online 则继续保留阻断。不要为刷绿定时发送真实探测消息。 QQ 确认认证失效后，系统自动退出失效旧登录态并通过公开 NapCat worker 重建新二维码，无需手动退出或解绑；配对、账号、session 和业务数据保留，用户只需扫码确认。每个确认失败自动重建一次，API ACK 不算登录成功。

转发结果附在原收信记录中，QQ / Telegram 分开显示“未观测 / 跳过 / 拒绝 / 结果未知 / 上游已受理（送达未确认）”。旧 `NULL` 是未观测，不是待发；新意图最多一次 handoff，`noRetry`，升级、恢复或重新登录都不会补发旧短信。**本轮仓库修复不代表真实 QQ 账号已恢复**；自动公开 worker 重建已获授权，扫码仍由用户完成。详见[实现与验收边界](<docs/RELEASE-0.1.5.md>)。

### 升级、恢复与排障

1. 升级前停止 Core 与相关适配器，等待退出；备份 PostgreSQL（`pg_dump`）及完整私有数据、配置、平台 session、录音和数据目录外的自定义路径。
2. 校验 v0.1.5 目标成品，运行 `--version` / `--self-test`，用**原绝对数据目录**先升级 Core + Web，再升级 QQ adapter；目标迁移总数为 **42**，0042 只增加当前 QQ 失败的单次自动恢复标记，既有邮件与退役未知状态保留。一个库只留一个 Core，不回填或补发旧短信；新版资产和迁移证据见本版验收。
3. 登录读回记录、设备身份与配置，再启动可选组件。迁移后回滚须成套恢复同一时间点的数据库与文件，不能只换旧二进制。卸载默认保留数据。

| 问题 | 下一步 |
| --- | --- |
| 数据库连接失败 | 检查 PostgreSQL 15+、主机 / 端口、角色密码、访问规则与 SSL 模式；“连接成功”不证明库为空 |
| 无法打开页面 / 端口占用 | 确认进程、原配置地址及实际端口；已有安装修改配置，不并起第二个实例 |
| 安装 blocked / 结果未知 | 保留原库及全部安装状态，检查原状态；不要删锁、标记、配置来强行重试；[受控恢复](<docs/INSTALL.md#简体中文>) |
| 手机离线 / 无 SIM | 检查手机可达地址、WebSocket、当前绑定、权限和网关服务；未知 SIM 清单不等于缺卡 |
| 短信未知 / 平台无回复 | 读回原任务与能力、账号、配对、开关；检查系统弹窗，不重复发送 |
| SIP 无法注册 / 无声音 | 先检查显式启用、Asterisk、凭据和 realm；`*45` 测 SIP RTP，`*44` 测网关媒体回声；[端口与响应](#protocols) |
| APK 签名不兼容 | 停止覆盖，保留运行中的旧 App 与数据，等待明确迁移方案 |

短信和通话会使用真实 SIM 并可能收费；只向自己有权联系的目标操作。服务不以业务内容写运行日志，业务记录和可选录音仍是敏感数据。平台业务保留来电、去电、通话、收信、发信五类记录；SIP / SMPP 调用记录适用独立保留规则，录音不会自动清理。详见[协议说明](#protocols)。

## English

### Downloads and scope

Choose the matching assets from the [v0.1.5 Release](https://github.com/copypasteltd/SIP2IM/releases/tag/v0.1.5) and verify [SHA256SUMS](https://github.com/copypasteltd/SIP2IM/releases/download/v0.1.5/SHA256SUMS) plus release-input.json.

| Artifact | Purpose |
| --- | --- |
| [Linux x64](https://github.com/copypasteltd/SIP2IM/releases/download/v0.1.5/sip2im-0.1.5-linux-x64.tar.gz) | `sip2im-0.1.5-linux-x64.tar.gz`: native Linux x86_64 / glibc |
| [Windows x64](https://github.com/copypasteltd/SIP2IM/releases/download/v0.1.5/sip2im-0.1.5-windows-x64.zip) | `sip2im-0.1.5-windows-x64.zip`: native Windows x64 |
| [Android APK](https://github.com/copypasteltd/SIP2IM/releases/download/v0.1.5/SIP2IM-v0.1.5-android.apk) | `SIP2IM-v0.1.5-android.apk`: release-signed phone gateway, versionCode9 |
| [Separate Web build](https://github.com/copypasteltd/SIP2IM/releases/download/v0.1.5/sip2im-0.1.5-web.zip) | `sip2im-0.1.5-web.zip`: for custom deployments; unnecessary for normal binary use |
| [Backend source](https://github.com/copypasteltd/SIP2IM/releases/download/v0.1.5/sip2im-0.1.5-backend-source.tar.gz) | `sip2im-0.1.5-backend-source.tar.gz`: for review and source builds, not an executable |

Both server binaries are compiled with Bun and include **Core, Web admin, 41 SQL migrations, native Argon2 and the runtime**. You need no separate Node.js, Bun, npm or Web server. First launch materializes the embedded resources in the selected private data directory.

**Install PostgreSQL 15+ separately.** Provide a dedicated role and an empty database owned by that role. Setup does not install PostgreSQL or create roles / databases. Native installation and database commands are in the [installation guide](<docs/INSTALL.md#english>). Run one Core per database; multiple replicas and transaction-pooling proxies are unsupported.

v0.1.5 fixes stale probe/required-permission projections caused by a slightly fast device clock. At most5s skew clamps projection time only, retaining raw device times, permission arrays, ordering and first-wins ties; large-future timestamps, duplicates and delay never launder freshness or replay SMS. Core1734 passed/9 conditional skips; Web428, Protocol43, QQ/demo148, real-PG clock matrices/fresh/upgrade, native Linux/Windows61 each and Linux business38 passed. Official Android0.1.5/code9 passed177 tests and Lint0errors/51warnings with the original signer; version metadata only. The phone remains on the approved same-signer debug repair0.1.4/code8; no further phone update or real SMS probe occurred. [验收 / Acceptance](<docs/RELEASE-0.1.5.md>)。

| Feature | What it provides | Requirements / limits |
| --- | --- | --- |
| SMS | Web conversations, send / receive, segmentation, ordered rate limits per SIM and result tracking | Physical Android, SIM and permissions; unknown results are not resent; delivery needs independent evidence |
| Devices | Six-digit / QR binding, heartbeat, SIM, pause, permission and background checks | Online confirms the current handshake, not SMS or call capability |
| Web admin | Dashboard, devices, messages, calls, channels, access, alerts and settings | Simplified Chinese / Traditional Chinese (HK) / English / Russian; light, dark and phone layouts |
| QQ / Telegram | Optional account login, pairing, SMS commands, forwarding, notifications and voice paths | Separate backends, disabled by default; verify each capability rather than relying on a signed-in label |
| SIP / SMPP | Dedicated accounts, permissions and routes for phone / SMS systems to use your SIMs | Disabled by default; SIP requires native Linux Asterisk; [protocol and audio limits](#protocols) |
| Windows | Core, Web, external PostgreSQL and direct Android device connections | No QQ / TG Unix IPC adapters or this release’s SIP / Asterisk integration |

### Five-minute start

**Prerequisite: PostgreSQL 15+ is running, with a dedicated empty database and role password ready.** The five-minute path initializes the service and first administrator; phone, SIM and optional-platform preparation take additional time. See [Installation](<docs/INSTALL.md#english>) and [Quick start](<docs/QUICKSTART.md#english>) for the full procedure.

**1. Verify, extract and run from the executable’s directory.** On Linux, download the matching archive and checksum list:

```sh
sha256sum --ignore-missing -c SHA256SUMS
tar -xzf sip2im-0.1.5-linux-x64.tar.gz
chmod +x ./sip2im
./sip2im --self-test
./sip2im serve --data-dir ./data
```

Windows PowerShell: compare the calculated SHA-256 with the ZIP’s entry in the list before extracting and running.

```powershell
Get-Content -LiteralPath .\SHA256SUMS
Get-FileHash .\sip2im-0.1.5-windows-x64.zip -Algorithm SHA256
Expand-Archive -LiteralPath .\sip2im-0.1.5-windows-x64.zip -DestinationPath .\SIP2IM-v0.1.5
Set-Location .\SIP2IM-v0.1.5
.\sip2im.exe --self-test
.\sip2im.exe serve --data-dir .\data
```

Running `.\sip2im.exe` alone also works: the default command is `serve`, data lives under the current directory’s `data`, and the initial listener is `127.0.0.1:47860`. `--self-test` checks runtime / Argon2 without connecting to PostgreSQL. Keep the terminal open; use Ctrl+C and wait for exit to stop.

**2. Open [http://127.0.0.1:47860/setup](http://127.0.0.1:47860/setup).** The program prints the address and token-file location, **never the token itself or a URL containing it**. Read `data/setup.token` in a second local terminal, then paste it only into your own wizard:

| System | Read command |
| --- | --- |
| Linux | `cat ./data/setup.token` |
| PowerShell | `Get-Content -LiteralPath .\data\setup.token` |

**3. Complete the four-step wizard.** Installation writes to the selected database; review the target and submit once.

| Step | Enter and verify |
| --- | --- |
| Prepare | Language / appearance and the local setup token |
| Database | Host, port (usually `5432`), database, dedicated user, password and SSL mode; the connection test is read-only and does not create a database |
| Administrator & server | Your administrator with a password of **at least 12 characters**; public DNS / IP host only, bind host default `127.0.0.1`, port default `47860` |
| Review & install | Confirm the empty database, administrator and address; apply 42 migrations, then sign in after confirmed completion; there are no default credentials |

The embedded [`/install-guide`](http://127.0.0.1:47860/install-guide) provides four-language instructions before and after setup. The [setup gallery](#setup-gallery) covers preparation, database, administrator, review, completion and the guide. If handover briefly disconnects the page, check the original installation state instead of submitting again.

For a remote Linux host, leave the listener on loopback and run `ssh -N -L 47860:127.0.0.1:47860 your-user@gateway.example.com` on your computer. Open the local wizard and read the remote token through SSH. Keep initial cleartext setup off the public Internet.

### Deployment and background operation

For continued operation choose a stable **absolute data directory**, such as Linux `$HOME/.local/share/sip2im` or Windows `C:\SIP2IM\data`, and reuse it on every start. Relative paths depend on the working directory. This directory contains the database password, installation state and runtime resources; keep it owner-only on POSIX and restrict the local Windows directory ACL.

On a phone, `127.0.0.1` means the phone itself. Stop Core, back up the private `data/config.toml`, and adjust its existing `[server]` to a reachable LAN / VPN address. Restart using the original data directory:

```toml
[server]
host = "0.0.0.0"
port = 47860
public_host = "192.168.1.20"
```

The phone opens `http://192.168.1.20:47860/login`; `0.0.0.0` is a bind address, not a destination. Existing installations use the configured host / port; changing `--host` / `--port` alone does not update configuration. Allow only the required trusted subnet / VPN and preserve WebSocket connectivity. Android currently uses cleartext HTTP / WebSocket. An HTTPS admin reverse proxy does not encrypt device, SIP or SMPP traffic automatically.

Finish manual setup and stop the original process before using the [native Linux helper](<tools/release/install-native.sh>) beside the binary. It registers a **systemd user service**, does not install PostgreSQL, and neither starts nor enables autostart on `install`. Automatic restart is off by default:

```sh
bash ./install-native.sh --action install --binary /absolute/path/to/sip2im --data-dir /absolute/path/to/private-data
bash ./install-native.sh --action start
bash ./install-native.sh --action status
```

Use `--action stop` / `--action remove` as needed; removal retains data. After reviewing configuration you can enable it with `systemctl --user enable sip2im.service`. Operation without an active login requires separate verification of the host’s user-manager / linger policy; the helper does not configure that policy.

The [native PowerShell helper](<tools/release/install-native.ps1>) creates a **current-user logon task**, not a Windows Service. It does not guarantee unattended boot operation or store a login password. `Install` only registers; `Start` requests an immediate run:

```powershell
.\install-native.ps1 -Action Install -Binary "C:\SIP2IM\sip2im.exe" -DataDir "C:\SIP2IM\data"
.\install-native.ps1 -Action Start
.\install-native.ps1 -Action Status
```

Use `-Action Stop` / `-Action Remove` as needed. A stopped task is not proof Core drained its work; confirm process exit before maintenance. Linux `--name` and Windows `-Name` customize the registration name; use the same name for later actions. Full current arguments and recovery instructions are in [Installation](<docs/INSTALL.md#english>).

### Connect a phone and use the gateway

The official APK is **0.1.5 / versionCode9**, rebuilt and verified with the unchanged release certificate, passing Lint/signature/version/non-debug checks. No phone install or upgrade was performed. Preserve data on any debug/release signature mismatch; see [acceptance](<docs/RELEASE-0.1.5.md>).

1. Verify the phone can open the server. In Web **Devices → Bind new device**, issue a six-digit / QR code valid for ten minutes.
2. Scan in the App or enter the service address and code. Scanning only prefills; review the server and explicitly confirm.
3. Wait for durable binding, then compare the device identity, recent heartbeat and SIM in Web admin. If needed, select **Request gateway start** and check the handshake afterward.
4. If the outcome is unknown, retain the original binding record and App data and continue the same attempt. Do not submit a new code. Cancelling a consumed code can revoke its device.

| Use | Phone preparation |
| --- | --- |
| Receive / send SMS | Grant receive and send permissions separately; provide a usable SIM and keep the device unpaused |
| SIM and background | Check phone-state / notification permissions, battery and vendor background limits; reading the SIM number is optional |
| Shizuku | Install and start separately using the [official guide](https://shizuku.rikka.app/guide/setup/), then authorize in the App; basic SMS does not require it; check and restore it after reboot |
| Cellular call audio | Android 13 / API 33+ with compatible device and audio paths; Shizuku authorization and online status alone do not establish calls |

v0.1.5 fixes stale probe/required-permission projections caused by a slightly fast device clock. At most5s skew clamps projection time only, retaining raw device times, permission arrays, ordering and first-wins ties; large-future timestamps, duplicates and delay never launder freshness or replay SMS. Core1734 passed/9 conditional skips; Web428, Protocol43, QQ/demo148, real-PG clock matrices/fresh/upgrade, native Linux/Windows61 each and Linux business38 passed. Official Android0.1.5/code9 passed177 tests and Lint0errors/51warnings with the original signer; version metadata only. The phone remains on the approved same-signer debug repair0.1.4/code8; no further phone update or real SMS probe occurred. [验收 / Acceptance](<docs/RELEASE-0.1.5.md>)。

| Admin area | Everyday use |
| --- | --- |
| Dashboard / Devices | Inspect current devices, SIMs and capability readback; bind, rename, choose defaults, pause and revoke |
| Messages | Read conversations; choose the device / SIM and review recipient / text before submitting once |
| Calls | Inspect legs, events and end reasons; browser calls are restricted to verified devices by default |
| Platform channels | Configure accounts, login, pairing, SMS / notification switches and one inbound voice platform |
| Access | Separate SIP / SMPP credentials, permissions, sessions, operation records, recordings and inbound routing |
| Alerts / Settings | Acknowledge alerts and adjust language, theme and runtime options; acknowledgement is not fault recovery |

**Queued / accepted ≠ sent ≠ delivered.** Delivery reports are off by default; delivery requires independent matching evidence. Read unknown tasks under the original identity instead of resending. MIUI / HyperOS and other vendors may require per-SMS approval or restrict background operation; use App checks to inspect actual permissions.

Theme and sign-out controls are in the sidebar or mobile navigation. Choose language in the top bar; `Ctrl+K` (macOS `⌘K`) opens the command palette. Setup uses a local token, admin login uses its password, phone binding uses six digits, and platform pairing uses eight digits; these are different credentials.

### Optional QQ / Telegram

The binary does not bundle QQ / Telegram backends, the QQ client, NapCat, Koishi, Python, ntgcalls or Asterisk. Install and run optional backends separately on **native Linux**. Entering an account in Web admin does not install its dependencies. Use the upstream original NapCat for QQ; each third-party component retains its own license.

| Platform | Backend and limits |
| --- | --- |
| QQ | NapCat / OneBot text backend and separate voice components such as KoishiRTC; QR sign-in and target-user pairing; upstream account risk controls still apply |
| Telegram | Telethon login and persistent session; pinned account / private IPC; text, commands, forwarding and notifications enabled separately; voice needs its own backend and is not implied by text login |
| Voice | Select one inbound platform; pairing, device control and two-way audio must all be available. An unavailable platform is not automatically replaced by another |

Issue an eight-digit pairing code in **Platform channels** and send it privately to the bridge account. Use commands only when the corresponding feature is enabled and capability readback is available:

| Command (placeholder numbers) | Behavior |
| --- | --- |
| `短信 +12025550123 hello` (also `发送` / `发短信`) | Send using the default SIM; first queue, then report the original task result |
| `短信 your-number/recipient-number text` | Select an allowed SIM |
| `拨打 number` (also `打电话` / `电话` / `call`) | Requires a backend exposing that voice capability; ring you first, then dial through the phone after you answer |

Incoming SMS can be forwarded to the paired user; notifications and SMS commands have separate switches. [Login recovery](<docs/platform-login-recovery.md>) and [deployment templates](<deploy/README.md>) describe existing components. Reconcile historical ports, separate-Web instructions and capability notes with current code; these are not an all-feature installer for the standalone release.

### Email SMTP / POP3 / HMAC (v0.1.5; fresh configuration defaults off)

Email is an independent `/email` admin page / `/api/email` **text** capability, not a QQ / Telegram voice platform or incoming-call target. The three switches `smsForwardEnabled`, `smsCommandsEnabled`, `alertsEnabled` and master `enabled` all default to `false`. Only certificate-validated TLS or mandatory STARTTLS is offered, without plaintext / downgrade. This does not encrypt admin HTTP: use a trusted network or existing secure reverse proxy before entering secrets.

- **Forward received SMS:** NEW ingress only, also requiring the shared Forward SMS policy and eligible device. Final SMTP 250 means upstream acceptance, not inbox / read / SMS delivery. Legacy NULL is unobserved, never backfilled; unknown never retries.
- **Mail-to-SMS command:** From is only an allowlist filter, not authentication. Wait for a dedicated POP3 baseline, then select an exact device / SIM in the admin generator and manually mail its three-line HMAC envelope as plain text. Generation / copy does not send or enqueue. First poll baselines only; maximum 2048 mail / 128 KiB each / 16 new per poll, no DELE. Valid CN / HK E.164 only, excluding short / emergency codes. No standalone signing CLI exists.
- **Alerts:** Only new open episodes capture an intent. Same-scope, still-active episodes may remind only after a previous accepted attempt. Unknown / rejected / suppressed / acknowledgement / resolution stop reminders; old alerts are not backfilled. D08 keeps fixed current outcomes on original SMS / active alerts, no mail archive / delivery history.
- **Save and secrets:** Blank keeps, explicit null clears, GET returns set booleans only. Read back / reconcile CAS conflicts; no automatic resubmit. Every successful save changes epoch / keyId, resets baseline and retires old queued authority. Save sends no test mail, but explicit enablement permits later business work. Connection check is authentication / capability-only, never DATA / RETR / SMS.

Mail is already deployed in the current 0.1.5 production runtime; the existing user-enabled mail configuration and secrets are preserved. Default-off applies only to fresh configuration. No real mailbox / mail / SMS / call probe or successful QQ reauthentication is claimed. See [operations / API](<docs/EMAIL.md>) and [v0.1.5 acceptance](<docs/RELEASE-0.1.5.md>).

### Health and QQ recovery

A live process, ready Core, connected adapter, reported-online account and upstream acceptance of one message are different facts. The top bar, dashboard and channels share the same `businessHealth` projection, with consistent Graphite light / dark and four-language semantics. An enabled legacy QQ adapter without business evidence is **unknown / legacy (unverified)**, never business-green.

| Endpoint | Purpose | Does not establish |
| --- | --- | --- |
| `GET /api/health` | Legacy DB / IPC compatibility; `X-SIP2IM-Health-Scope: legacy-db-ipc` | Not an all-business health or monitoring signal |
| `GET /livez` | Process response / shutdown state | Database or QQ availability |
| `GET /readyz` | Core DB, exclusive ownership and shutdown admission; `200` when ready, otherwise `503` | An optional-platform failure is not a reason to restart Core |
| Admin-authenticated `GET /api/business-health` and `GET /api/channels` | The former aggregates channels; the latter returns each channel’s `businessHealth`; one projection, `no-store` | HTTP `200` confirms readback, not business success or delivery |

QQ **w21 / kernel -10003** means upstream authentication rejected that send and reauthentication is required; it does not establish blocking, unfriending or a specific ticket cause. Confirmed `reauth_required` is durably latched and blocks new outbound actions for that account. Restart, IPC reconnect, ordinary online, a login / start ACK or alert acknowledgement cannot clear it. Only **fresh public-QR authentication completion**, matched to the current account, connection and recovery operation, permits “authenticated, business unverified”; cached online alone keeps the block. No periodic real-message probe is introduced. After confirmed QQ authentication failure, SIP2IM automatically retires the invalid session and rebuilds the public NapCat worker to display a fresh QR. No manual logout or unpairing is required; pairing, account, session and business data remain. The user only scans and confirms. Each confirmed failure gets one automatic rebuild; API ACK is not login.

The original received-SMS record shows separate QQ / Telegram outcomes: unobserved, suppressed, rejected, unknown or upstream accepted (delivery unconfirmed). Legacy `NULL` means unobserved, not pending. A new intent permits at most one handoff with `noRetry`; upgrade, recovery and login never resend old SMS. **This repository fix does not mean the real QQ account has recovered**; automatic public worker rebuild is authorized, while scanning remains the user’s action. See [implementation and acceptance boundaries](<docs/RELEASE-0.1.5.md>).

### Upgrade, recovery and troubleshooting

1. Stop Core and relevant adapters and wait for exit. Back up PostgreSQL with `pg_dump` plus all private data, configuration, platform sessions, recordings and any custom paths outside the data directory.
2. Verify the v0.1.5 artifacts, run `--version` / `--self-test`, and use the **original absolute data directory**. Upgrade Core + Web before the QQ adapter. The target is **42 migrations**, with 0042 adding a fixed current QQ failure marker for one automatic rebuild. Run one Core per database; never backfill or resend old SMS.
3. Read back records, device identities and configuration before restarting optional components. After migration, rollback requires a matching database-and-files backup, not just the previous binary. Uninstall retains data by default.

| Problem | Next check |
| --- | --- |
| Database connection fails | PostgreSQL 15+, host / port, dedicated role password, access rules and SSL; a successful connection does not establish an empty database |
| Page unavailable / port occupied | Process, configured address and actual port; edit existing configuration instead of starting a second instance |
| Setup blocked / unknown | Preserve the database and all installation state; read the original result. Do not delete locks, markers or configuration to retry; use [controlled recovery](<docs/INSTALL.md#english>) |
| Phone offline / SIM unavailable | Reachable server address, WebSocket, original binding, permissions and gateway service; unknown SIM inventory is not proof of no SIM |
| SMS unknown / platform silent | Read the original task and check capability, account, pairing and switches; inspect system prompts, do not resend |
| SIP registration / audio fails | Explicit enablement, Asterisk, credential and realm; `*45` checks SIP RTP and `*44` the gateway echo path; [ports / responses](#protocols) |
| APK signature mismatch | Stop the overwrite and retain the existing working App and data until a migration plan is defined |

SMS and calls use real SIMs and may incur charges; use targets you are authorized to contact. Services do not write business content to runtime logs, but stored records and optional audio remain sensitive. Platform business records cover incoming calls, outgoing calls, calls, received SMS and sent SMS. SIP / SMPP operation records have separate retention rules; recordings are not automatically removed.

<a id="screenshots"></a>

## 完整截图 / Screenshots

下方 0.1.1 专区新增 **8 个独立健康画面**，由原生 headless Edge 采集合成演示；顶栏 / 渠道 / 仪表盘显示 IPC 在线但 w21 业务阻断，短信详情区分拒绝与未观测。已逐图核对，见[本版验收](<docs/RELEASE-0.1.1.md>)。其余后台 **49 张**、App **13 张 code 4** 及安装图保留 **v0.1.0 历史 UI 参考**；不冒充 code 5 新 QA，不证明生产恢复。

The v0.1.1 section adds **eight distinct health views**, captured in native headless Edge with synthetic demo data and read visually. Header / channels / dashboard distinguish online IPC from a w21 business block; SMS details distinguish rejection from unobserved. See [acceptance](<docs/RELEASE-0.1.1.md>). The other **49 Admin, 13 code-4 App and setup images remain v0.1.0 historical UI**, not new code-5 QA or production recovery.

### 0.1.1 健康界面 / Health UI — 合成演示 / Synthetic demo

以下 8 图已实际产出并逐图读回，另有两张 mobile 别名，不重复计数；均为合成场景，不含真实业务。手机两张是**浅色渠道 / 深色仪表盘两个不同页面**，不是同页主题对照。Eight distinct captures exist and were reviewed; two mobile aliases are not extra views. Mobile shows **light Channels / dark Dashboard**, not a same-page theme pair.

| 页面 / View | 浅色 / Light | 深色 / Dark |
| --- | --- | --- |
| 渠道 / Channels | <a href="docs/media/health-0.1.1/light-channels.png"><img src="docs/media/health-0.1.1/light-channels.png" width="360" alt="Synthetic light channels health"></a> | <a href="docs/media/health-0.1.1/dark-channels.png"><img src="docs/media/health-0.1.1/dark-channels.png" width="360" alt="Synthetic dark channels health"></a> |
| 仪表盘 / Dashboard | <a href="docs/media/health-0.1.1/light-dashboard.png"><img src="docs/media/health-0.1.1/light-dashboard.png" width="360" alt="Synthetic light dashboard health"></a> | <a href="docs/media/health-0.1.1/dark-dashboard.png"><img src="docs/media/health-0.1.1/dark-dashboard.png" width="360" alt="Synthetic dark dashboard health"></a> |
| 短信详情 / SMS thread | <a href="docs/media/health-0.1.1/light-sms-thread.png"><img src="docs/media/health-0.1.1/light-sms-thread.png" width="360" alt="Synthetic light sms-thread health"></a> | <a href="docs/media/health-0.1.1/dark-sms-thread.png"><img src="docs/media/health-0.1.1/dark-sms-thread.png" width="360" alt="Synthetic dark sms-thread health"></a> |
| 手机浏览器 / Mobile Web | <a href="docs/media/health-0.1.1/light-mobile.png"><img src="docs/media/health-0.1.1/light-mobile.png" width="180" alt="Synthetic light mobile Channels"></a> | <a href="docs/media/health-0.1.1/dark-mobile.png"><img src="docs/media/health-0.1.1/dark-mobile.png" width="180" alt="Synthetic dark mobile Dashboard"></a> |

<a id="setup-gallery"></a>

### 首次安装 / First-run setup

| 准备 / Prepare | 数据库 / Database | 管理员与服务 / Administrator & server |
| --- | --- | --- |
| <a href="docs/media/install/setup-welcome-light.png"><img src="docs/media/install/setup-welcome-light.png" width="280" alt="Setup preparation"></a> | <a href="docs/media/install/setup-database-light.png"><img src="docs/media/install/setup-database-light.png" width="280" alt="PostgreSQL connection"></a> | <a href="docs/media/install/setup-admin-light.png"><img src="docs/media/install/setup-admin-light.png" width="280" alt="Administrator and server"></a> |
| 检查 / Review | 完成 / Complete | 四语安装指南 / Four-language install guide |
| <a href="docs/media/install/setup-review-dark.png"><img src="docs/media/install/setup-review-dark.png" width="280" alt="Review installation"></a> | <a href="docs/media/install/setup-complete-light.png"><img src="docs/media/install/setup-complete-light.png" width="280" alt="Confirmed setup completion"></a> | <a href="docs/media/install/install-guide-light.png"><img src="docs/media/install/install-guide-light.png" width="280" alt="Embedded install guide"></a> |

### Admin · 桌面明暗主题 / Desktop light and dark

<details open><summary>16 个页面，32 张 / 16 pages, 32 screenshots</summary>

| 页面 / Page | 深色 / Dark | 浅色 / Light |
| --- | --- | --- |
| 登录 / Sign-in | <a href="docs/media/admin/dark-login.png"><img src="docs/media/admin/dark-login.png" width="360" alt="Dark sign-in"></a> | <a href="docs/media/admin/light-login.png"><img src="docs/media/admin/light-login.png" width="360" alt="Light sign-in"></a> |
| 仪表盘 / Dashboard | <a href="docs/media/admin/dark-dashboard.png"><img src="docs/media/admin/dark-dashboard.png" width="360" alt="Dark dashboard"></a> | <a href="docs/media/admin/light-dashboard.png"><img src="docs/media/admin/light-dashboard.png" width="360" alt="Light dashboard"></a> |
| 设备 / Devices | <a href="docs/media/admin/dark-devices.png"><img src="docs/media/admin/dark-devices.png" width="360" alt="Dark devices"></a> | <a href="docs/media/admin/light-devices.png"><img src="docs/media/admin/light-devices.png" width="360" alt="Light devices"></a> |
| 设备详情 / Device detail | <a href="docs/media/admin/dark-device-detail.png"><img src="docs/media/admin/dark-device-detail.png" width="360" alt="Dark device detail"></a> | <a href="docs/media/admin/light-device-detail.png"><img src="docs/media/admin/light-device-detail.png" width="360" alt="Light device detail"></a> |
| 短信 / Messages | <a href="docs/media/admin/dark-sms.png"><img src="docs/media/admin/dark-sms.png" width="360" alt="Dark messages"></a> | <a href="docs/media/admin/light-sms.png"><img src="docs/media/admin/light-sms.png" width="360" alt="Light messages"></a> |
| 短信会话 / Conversation | <a href="docs/media/admin/dark-sms-thread.png"><img src="docs/media/admin/dark-sms-thread.png" width="360" alt="Dark conversation"></a> | <a href="docs/media/admin/light-sms-thread.png"><img src="docs/media/admin/light-sms-thread.png" width="360" alt="Light conversation"></a> |
| 通话 / Calls | <a href="docs/media/admin/dark-calls.png"><img src="docs/media/admin/dark-calls.png" width="360" alt="Dark calls"></a> | <a href="docs/media/admin/light-calls.png"><img src="docs/media/admin/light-calls.png" width="360" alt="Light calls"></a> |
| 平台渠道 / Channels | <a href="docs/media/admin/dark-channels.png"><img src="docs/media/admin/dark-channels.png" width="360" alt="Dark channels"></a> | <a href="docs/media/admin/light-channels.png"><img src="docs/media/admin/light-channels.png" width="360" alt="Light channels"></a> |
| 接入账号 / Access accounts | <a href="docs/media/admin/dark-access-accounts.png"><img src="docs/media/admin/dark-access-accounts.png" width="360" alt="Dark access accounts"></a> | <a href="docs/media/admin/light-access-accounts.png"><img src="docs/media/admin/light-access-accounts.png" width="360" alt="Light access accounts"></a> |
| 调用记录 / Access records | <a href="docs/media/admin/dark-access-records.png"><img src="docs/media/admin/dark-access-records.png" width="360" alt="Dark access records"></a> | <a href="docs/media/admin/light-access-records.png"><img src="docs/media/admin/light-access-records.png" width="360" alt="Light access records"></a> |
| 录音 / Recordings | <a href="docs/media/admin/dark-access-recordings.png"><img src="docs/media/admin/dark-access-recordings.png" width="360" alt="Dark recordings"></a> | <a href="docs/media/admin/light-access-recordings.png"><img src="docs/media/admin/light-access-recordings.png" width="360" alt="Light recordings"></a> |
| 来电分配 / Inbound routes | <a href="docs/media/admin/dark-access-routes.png"><img src="docs/media/admin/dark-access-routes.png" width="360" alt="Dark inbound routes"></a> | <a href="docs/media/admin/light-access-routes.png"><img src="docs/media/admin/light-access-routes.png" width="360" alt="Light inbound routes"></a> |
| 接入信息 / Access information | <a href="docs/media/admin/dark-access-info.png"><img src="docs/media/admin/dark-access-info.png" width="360" alt="Dark access information"></a> | <a href="docs/media/admin/light-access-info.png"><img src="docs/media/admin/light-access-info.png" width="360" alt="Light access information"></a> |
| 告警 / Alerts | <a href="docs/media/admin/dark-alerts.png"><img src="docs/media/admin/dark-alerts.png" width="360" alt="Dark alerts"></a> | <a href="docs/media/admin/light-alerts.png"><img src="docs/media/admin/light-alerts.png" width="360" alt="Light alerts"></a> |
| 设置 / Settings | <a href="docs/media/admin/dark-settings.png"><img src="docs/media/admin/dark-settings.png" width="360" alt="Dark settings"></a> | <a href="docs/media/admin/light-settings.png"><img src="docs/media/admin/light-settings.png" width="360" alt="Light settings"></a> |
| 命令面板 / Command palette | <a href="docs/media/admin/dark-palette.png"><img src="docs/media/admin/dark-palette.png" width="360" alt="Dark palette"></a> | <a href="docs/media/admin/light-palette.png"><img src="docs/media/admin/light-palette.png" width="360" alt="Light palette"></a> |

</details>

<details><summary>手机浏览器 14 张 + 俄语桌面 3 张 / 14 mobile + 3 Russian desktop screenshots</summary>

| 手机页面 / Mobile page | 深色 / Dark | 浅色 / Light |
| --- | --- | --- |
| 登录 / Sign-in | <a href="docs/media/admin/mobile-dark-login.png"><img src="docs/media/admin/mobile-dark-login.png" width="170" alt="Mobile dark sign-in"></a> | <a href="docs/media/admin/mobile-light-login.png"><img src="docs/media/admin/mobile-light-login.png" width="170" alt="Mobile light sign-in"></a> |
| 仪表盘 / Dashboard | <a href="docs/media/admin/mobile-dark-dashboard.png"><img src="docs/media/admin/mobile-dark-dashboard.png" width="170" alt="Mobile dark dashboard"></a> | <a href="docs/media/admin/mobile-light-dashboard.png"><img src="docs/media/admin/mobile-light-dashboard.png" width="170" alt="Mobile light dashboard"></a> |
| 导航 / Navigation | <a href="docs/media/admin/mobile-dark-navigation.png"><img src="docs/media/admin/mobile-dark-navigation.png" width="170" alt="Mobile dark navigation"></a> | <a href="docs/media/admin/mobile-light-navigation.png"><img src="docs/media/admin/mobile-light-navigation.png" width="170" alt="Mobile light navigation"></a> |
| 短信 / Messages | <a href="docs/media/admin/mobile-dark-sms.png"><img src="docs/media/admin/mobile-dark-sms.png" width="170" alt="Mobile dark messages"></a> | <a href="docs/media/admin/mobile-light-sms.png"><img src="docs/media/admin/mobile-light-sms.png" width="170" alt="Mobile light messages"></a> |
| 接入管理 / Access | <a href="docs/media/admin/mobile-dark-access.png"><img src="docs/media/admin/mobile-dark-access.png" width="170" alt="Mobile dark access"></a> | <a href="docs/media/admin/mobile-light-access.png"><img src="docs/media/admin/mobile-light-access.png" width="170" alt="Mobile light access"></a> |
| 设置 / Settings | <a href="docs/media/admin/mobile-dark-settings.png"><img src="docs/media/admin/mobile-dark-settings.png" width="170" alt="Mobile dark settings"></a> | <a href="docs/media/admin/mobile-light-settings.png"><img src="docs/media/admin/mobile-light-settings.png" width="170" alt="Mobile light settings"></a> |
| 设备详情 / Device detail | <a href="docs/media/admin/mobile-dark-device-detail.png"><img src="docs/media/admin/mobile-dark-device-detail.png" width="170" alt="Mobile dark device detail"></a> | <a href="docs/media/admin/mobile-light-device-detail.png"><img src="docs/media/admin/mobile-light-device-detail.png" width="170" alt="Mobile light device detail"></a> |

<a href="docs/media/admin/ru-dark-dashboard.png"><img src="docs/media/admin/ru-dark-dashboard.png" width="280" alt="Русский: dashboard"></a> <a href="docs/media/admin/ru-dark-channels.png"><img src="docs/media/admin/ru-dark-channels.png" width="280" alt="Русский: channels"></a> <a href="docs/media/admin/ru-dark-settings.png"><img src="docs/media/admin/ru-dark-settings.png" width="280" alt="Русский: settings"></a>

</details>

<a id="app-gallery"></a>

### Android · v0.1.0 / code 4 历史 QA / Historical physical-device QA

Android 0.1.1 / code 5 只更新版本元数据。以下旧 13 图仅供同 UI 参考；新 QA 或同 UI 的明确复核说明仍待[本版验收](<docs/RELEASE-0.1.1.md>)回填。Android code 5 changes version metadata only; the 13 images below remain historical UI references pending new QA or an explicit unchanged-UI review.

| 状态 · 浅色 / Light status | 状态 · 深色 / Dark status | English · dark |
| --- | --- | --- |
| <a href="docs/media/app/light-status-zh.png"><img src="docs/media/app/light-status-zh.png" width="180" alt="App light status, SIM redacted"></a> | <a href="docs/media/app/dark-status-zh.png"><img src="docs/media/app/dark-status-zh.png" width="180" alt="App dark status, SIM redacted"></a> | <a href="docs/media/app/dark-status-en.png"><img src="docs/media/app/dark-status-en.png" width="180" alt="App English status, SIM redacted"></a> |
| 检查 / Checks | 明细 / Check details | 检查 · 深色 / Dark checks |
| <a href="docs/media/app/light-checks-zh.png"><img src="docs/media/app/light-checks-zh.png" width="180" alt="App checks"></a> | <a href="docs/media/app/light-checks-detail-zh.png"><img src="docs/media/app/light-checks-detail-zh.png" width="180" alt="App check details"></a> | <a href="docs/media/app/dark-checks-zh.png"><img src="docs/media/app/dark-checks-zh.png" width="180" alt="App dark checks"></a> |
| 设置 / Settings | Русский · status | Русский · settings |
| <a href="docs/media/app/light-settings-zh.png"><img src="docs/media/app/light-settings-zh.png" width="180" alt="App settings"></a> | <a href="docs/media/app/dark-status-ru.png"><img src="docs/media/app/dark-status-ru.png" width="180" alt="App Russian status, SIM redacted"></a> | <a href="docs/media/app/dark-settings-ru.png"><img src="docs/media/app/dark-settings-ru.png" width="180" alt="App Russian settings"></a> |

| 未绑定 / Unbound | 绑定 / Binding | 合成通话 / Synthetic calls | 合成短信 / Synthetic SMS |
| --- | --- | --- | --- |
| <img src="docs/media/app/light-unbound-zh.png" width="170" alt="Release QA unbound"> | <img src="docs/media/app/light-bind-zh.png" width="170" alt="Release QA binding"> | <img src="docs/media/app/light-calls-zh.png" width="170" alt="Release QA synthetic calls"> | <img src="docs/media/app/light-sms-zh.png" width="170" alt="Release QA synthetic SMS"> |

<details><summary>历史合成示例：旧图标的未绑定、绑定、通话、短信 / Archived synthetic examples with the previous icon</summary>

这些是历史 QA 页面，仅说明流程，不是当前正式 APK 的界面或真实通信记录。These are historical QA examples, not the current release APK or real communications.

<a href="docs/media/app/archive/scheme2-before-pillow/light-unbound-zh.png"><img src="docs/media/app/archive/scheme2-before-pillow/light-unbound-zh.png" width="170" alt="Archived unbound example"></a> <a href="docs/media/app/archive/scheme2-before-pillow/light-bind-zh.png"><img src="docs/media/app/archive/scheme2-before-pillow/light-bind-zh.png" width="170" alt="Archived binding example"></a> <a href="docs/media/app/archive/scheme2-before-pillow/light-calls-zh.png"><img src="docs/media/app/archive/scheme2-before-pillow/light-calls-zh.png" width="170" alt="Archived synthetic call list"></a> <a href="docs/media/app/archive/scheme2-before-pillow/light-sms-zh.png"><img src="docs/media/app/archive/scheme2-before-pillow/light-sms-zh.png" width="170" alt="Archived synthetic SMS list"></a>

</details>

### 组件与流程 / Components and flows

```mermaid
flowchart LR
  Admin["Web admin / 管理后台"] --> Core["SIP2IM Core + embedded Web<br/>:47860"]
  Phone["Android + SIM"] <-->|"HTTP / WebSocket"| Core
  Core --> PG[("External PostgreSQL 15+")]
  Core -. "Optional Linux IPC" .-> QQ["QQ backend"]
  Core -. "Optional Linux IPC" .-> TG["Telegram backend"]
  SMS["SMPP client :47870"] -. "Enable explicitly" .-> Core
  SIP["SIP client :47880"] -.-> AST["Separate Linux Asterisk"]
  AST -. "ARI / AMI / RTP" .-> Core
```

短信排队、设备接纳与最终发送 / 送达是不同阶段。SMS queuing, device acceptance and final send / delivery are distinct stages.

![短信任务状态 / SMS task states](<docs/diagrams/sms-task.png>)

[交互短信图 / Interactive SMS diagram](<docs/diagrams/sms-task.html>) · [来电桥接图 / Inbound call diagram](<docs/diagrams/inbound-call.png>) · [交互来电图 / Interactive inbound flow](<docs/diagrams/inbound-call.html>)。来电图描述可选平台路径，须满足前述能力条件；旧[系统总览](<docs/diagrams/architecture.html>)与[部署拓扑](<docs/diagrams/deployment.png>)保留作分组件部署参考，其中端口与反代不代表本版默认。The inbound diagram assumes the optional platform capabilities; older architecture / deployment diagrams describe a separated deployment, not release defaults.

<a id="protocols"></a>

## SIP / SMPP 使用与限制 / Usage and limits

SIP2IM 是 SIP 注册网关及 SMPP 短信中心，外部客户端通过它使用手机 SIM；它不向运营商 SIP 中继注册。**两种监听默认关闭**；SIP 另装原生 Linux Asterisk，本版 Windows 不支持该集成。先在私有配置显式启用，完成后端与端口部署，再在 **接入管理** 创建账号。

SIP2IM acts as a SIP registrar gateway and SMPP message centre using the phone’s SIMs, not an outbound carrier SIP trunk. **Both listeners default to off.** Install Asterisk separately on native Linux; this integration is unsupported on Windows. Explicitly enable the private configuration and deploy the backend / ports before creating accounts in **Access**.

账号分别开通 SIP / SMPP 凭据，生成密码只显示一次；五项权限为发信、收信、外呼、接听、SIP 短信，并可限制 SIM 与有效期。SMPP 可设 IP 白名单；来电按 SIM 分配到 SIP 账号。Separate SIP / SMPP credentials have passwords shown once, five permissions (SMS send / receive, call out / in, SIP MESSAGE), SIM scope and expiry. IP allow lists apply to SMPP; inbound calls are routed per SIM.

### 接入参数 / Connection settings

`gateway.example.com` 是占位域名，请替换为自己的实际地址和 realm；以后台“接入信息”读回为准。It is a placeholder; use your deployed address and realm from **Access information**.

| 参数 / Setting | SIP | SMPP |
| --- | --- | --- |
| 服务器 / Server | `gateway.example.com:47880`；客户端域 / domain 与实际部署匹配 | `gateway.example.com:47870` |
| 传输 / Transport | UDP + TCP；无 TLS / no TLS | TCP；无 TLS / no TLS |
| 认证 / Authentication | Digest MD5，realm 示例 `gateway.example.com`；24 字符生成密码 / generated password | `system_id` 最长 15 字符 / max 15 chars；8 字符生成密码 / generated password |
| 媒体 / Media | RTP UDP `47900–47939`；无 SRTP / no SRTP | — |
| 编码 / Encoding | PCMU、PCMA、G.722；应答单一编码 / single-codec answer | GSM 7-bit、IA5、Latin-1、UCS-2 |
| NAT / Proxy | rport、contact 改写 / rewriting、对称 / symmetric RTP；无 STUN / ICE 要求 | 已配置的 PROXY v1 / v2 转发可携带真实地址 / configured proxy can convey the client IP |
| 单账号 / Per account | 最多 5 个 contact，25 秒 OPTIONS / up to 5 contacts, OPTIONS every 25 s | 多连接绑定 / concurrent binds |
| 本地控制 / Local control | ARI `127.0.0.1:47881`、媒体 / media UDP `47882`、AMI `47883`，不对客户端开放 / keep private | Core 内置 / built into Core |

### 拨号与响应 / Dialing and responses

| 拨号 / Dial | 行为 / Behavior |
| --- | --- |
| `+12025550123` / `0012025550123` | 占位示例，使用账号默认 SIM 或允许的可用卡 / placeholders; account default or an allowed usable SIM |
| `1*号码` / `2*号码` | 指定槽位 1 / 2；例 `1*+12025550123` / select SIM slot 1 / 2 |
| `*43` / `*44` / `*45` | 不拨蜂窝电话：Asterisk 回声 / 网关通路回声 / 1 kHz 音 / no cellular call: Asterisk echo, gateway echo, test tone |
| 紧急号码 / Emergency numbers | `110`、`112`、`119`、`120` 等禁止拨出 / blocked |

| SIP 响应 / Response | 含义 / Meaning |
| --- | --- |
| `401` | 正常鉴权质询 / normal authentication challenge |
| `183` → `200` | 手机拨号时早期媒体 / 回铃，接听后确认 / early media and ringback, then answered |
| `403` | 停用、过期、无权限或拒接 / disabled, expired, forbidden or rejected |
| `480` | 未接听 / unanswered |
| `484` | 无效或紧急号码 / invalid or emergency number |
| `486` | 手机或被叫忙 / gateway phone or callee busy |
| `503` | 无可用 SIM、离线或媒体建立失败 / no usable SIM, offline or media setup failed |

蜂窝来电路由到 SIP 时，已注册客户端最多响铃 30 秒；客户端接听后才接手机来电，未接 / 拒接则结束此路由来电。A routed cellular call rings registered SIP clients for up to 30 seconds; the phone answers only after a client answers, otherwise that routed call ends.

### SIP 标准 / Standards

| 规范 / Standard | 支持范围 / Scope |
| --- | --- |
| RFC 3261 | REGISTER、INVITE、ACK、BYE、CANCEL、OPTIONS；UDP / TCP |
| RFC 2617 / 7616 | Digest MD5；不支持 SHA-256 / no SHA-256 |
| RFC 3264 / 4566 | SDP offer / answer，仅音频 / audio only |
| RFC 3262 / 4028 | 100rel / PRACK、会话定时器 / session timers |
| RFC 3581 / 3550 | rport、RTP / RTCP |
| RFC 4733 | telephone-event DTMF 转手机；也接受 SIP INFO / DTMF to phone; SIP INFO also accepted |
| RFC 3428 | MESSAGE 转短信；收信推给在线客户端，需 SIP 短信权限，离线不保存 / SMS via MESSAGE; inbound to online permitted clients, no offline storage |
| RFC 3326 | Reason header |
| re-INVITE hold | sendonly / inactive 可协商，无保持音乐 / negotiates hold, silence without music |
| TLS / SIPS / SRTP | 不支持 / unsupported（D16） |
| REFER、SUBSCRIBE / NOTIFY | 无转接、presence、BLF、语音信箱提示 / no transfer, presence, BLF or message waiting |
| ICE / STUN / TURN、T.38、视频 / video、IPv6 | 不支持 / unsupported |

SIP 协议层由 Asterisk 提供；这里列出功能范围，不宣称完整 RFC 3261 符合性，特别是未提供其 TLS 能力要求。Asterisk supplies the SIP protocol layer; this is a feature scope, not a claim of full RFC 3261 conformance, notably its TLS capability requirement.

### SMPP v3.4

| 类别 / Area | 支持 / Support |
| --- | --- |
| 会话 / Session | `bind_transmitter`、`bind_receiver`、`bind_transceiver`、`unbind`、`enquire_link`、`generic_nack`；v5.0 bind 回答 `0x34`；无 `outbind` / no outbind |
| 发送 / Submit | `submit_sm`、`data_sm`、`submit_multi`（逐目标结果 / per-destination results） |
| 管理 / Manage | `query_sm`、`cancel_sm`、`replace_sm`；撤回 / 替换仅限未下发手机的短信 / cancel and replace before phone handoff only |
| 推送 / Push | `deliver_sm` 收信与 `registered_delivery` 回执；离线保留 24 小时 / inbound SMS and receipts retained 24 hours offline |
| 编码 / Encoding | `data_coding` 0 GSM 7-bit、1 IA5、3 Latin-1、8 UCS-2；不支持二进制 2 / 4 / no binary 2 or 4 |
| 长短信 / Concatenation | 8 / 16-bit UDH、SAR TLV、`message_payload`；60 秒拼接窗口 / 60-second assembly window |
| 定时 / Scheduling | `schedule_delivery_time`、`validity_period`；绝对 / 相对时间，最长 30 天 / absolute or relative, up to 30 days |
| 队列 / Queue | 每 SIM 默认 10，可调 1–10000；满时 `ESME_RMSGQFUL` / default 10 per SIM, adjustable 1–10000 |

### 音频、记录与验证 / Audio, records and evidence

- SIP 客户端 ⇄ Asterisk ⇄ Core 的 G.711 μ-law 8 kHz ⇄ 手机 16 kHz PCM；端到端仍为 **8 kHz 窄带**，G.722 不会消除瓶颈。The Core link remains **8 kHz narrowband**, even if the SIP codec is G.722.
- 每台手机同时一通电话，不同设备独立。已知手机音频路径依赖高通 Telephony Tx，远端也可能听到网关麦克风，换机型须验证。One call per phone; phones are independent. The known Qualcomm Telephony Tx path may mix the gateway microphone; validate other devices separately.
- 可选录音为 16 kHz 双声道 WAV，左手机 / 右 SIP，在“录音管理”播放、下载、删除；**不自动删除**。Optional WAV recordings are 16 kHz stereo, phone left / SIP right, manually managed and **not automatically purged**.
- SIP / SMPP 调用含连接、鉴权、发送、查询、推送、注册、拨号与挂断，保存在“调用记录”，可筛选 / CSV 导出及按保留期清理。Access operation records include connection, authentication and protocol actions, with filtering, CSV export and configured retention.

历史互通证据包含 MicroSIP 3.23.6 的注册、诊断和一次双向通话，以及 node-smpp 0.6 的协议用例；不代表本次独立成品、蜂窝来电或所有真实短信均已复验。Linphone、Fanvil、3CX、FreeSWITCH / FusionPBX、Jasmin、PlaySMS 未实测。Historical MicroSIP and node-smpp observations are not a complete acceptance of these artifacts, inbound cellular calls or real SMS. Other listed clients remain untested. 详见 / See the [SIP / SMPP implementation record](<docs/20261201SIP-SMPP接口接入适配方案.md>)。

<a id="development"></a>

## 源码开发 / Source development

普通用户使用二进制即可。源码模式使用原生 Node.js 22（声明范围 `>=20.19 <23`）及 npm；Android 使用 JDK 17、Android SDK 35 与 Gradle 8.x。平台 Python 依赖按具体后端准备。项目不使用 Docker、WSL 或 Android 模拟器。

Binary users do not need this toolchain. Source builds use native Node.js 22 (declared range `>=20.19 <23`) and npm; Android uses JDK 17, Android SDK 35 and Gradle 8.x. Python dependencies depend on the optional backend. This project uses no Docker, WSL or Android emulators.

从仓库根目录按顺序执行 / Run in order from the repository root:

```sh
npm --prefix packages/protocol ci --workspaces=false
npm --prefix packages/protocol run build --workspaces=false
npm --prefix core ci --workspaces=false
npm --prefix web ci --workspaces=false
npm --prefix core run build --workspaces=false
npm --prefix web run build --workspaces=false
node core/dist/serve.js serve --data-dir ./data
```

[源码统一入口](<core/src/serve.ts>)使用同一首次安装流程，但仍依赖仓库内的 Web 产物和迁移，不具备成品自包含性。依赖安装需已核准源或完整本地缓存。The [source launcher](<core/src/serve.ts>) uses the same setup flow, but source mode still needs the repository Web output and migrations. Use approved registries or a complete local cache.

```sh
npm --prefix core test
npm --prefix web test
node --test tools/release/helpers.test.mjs tools/release/inputs.test.mjs
gradle --offline -p android :app:assembleDebug :app:testDebugUnitTest
```

真实短信、拨号、账号登录和部署按授权执行，合成测试不能替代真机验收。`assembleDebug` 不生成正式签名 APK。Native tests do not authorize real calls, SMS, account login or deployment; `assembleDebug` does not produce the release-signed APK. 当前证据与限制见[发布检查单](<docs/RELEASE-CHECKLIST.md>)，自包含构建见[发布工具说明](<tools/release/README.md>)。

<a id="quick-demo"></a>
<a id="快速演示"></a>

<details><summary>仅看界面的合成演示 / UI-only synthetic demo</summary>

Web 构建后运行 `node tools/demo/server.mjs`，打开 [127.0.0.1:41730](http://127.0.0.1:41730/)，演示账号 `demo / demo`。全部数据在内存，重启复原，不连接真实手机或数据库。After building Web, start the demo, open that local URL and sign in with `demo / demo`. Data is synthetic and in memory, not a live gateway. 详见 / See [Demo](<tools/demo/README.md>)。

重新采集后台：`node tools/demo/screens.mjs "<Chrome or Edge executable>"`；输出桌面 32 + 俄语 3 + 手机 14 张。Capture Admin using that script; 32 desktop, three Russian and 14 mobile images. App 素材来源与遮挡见[隐私说明](<docs/media/app/privacy-notes.json>)。

</details>

<a id="references"></a>

## 文档导航 / Documentation

| 目的 / Task | 入口 / Reference |
| --- | --- |
| 安装、PostgreSQL、恢复 / Installation, PostgreSQL, recovery | [INSTALL](<docs/INSTALL.md>) · [QUICKSTART](<docs/QUICKSTART.md>) |
| 使用与可选平台 / Operations and optional platforms | [使用手册 / Usage](<docs/USAGE.md>) · [登录恢复 / Login recovery](<docs/platform-login-recovery.md>) · [部署模板 / Deployment](<deploy/README.md>) |
| 当前代码与边界 / Current implementation and limits | [Implementation](<docs/IMPLEMENTATION.md>) · [SIP / SMPP](<docs/20261201SIP-SMPP接口接入适配方案.md>) |
| 邮件扩展 / Email extension | [Email 操作与 API / Operations and API](<docs/EMAIL.md>) · [Email 验收 / Acceptance](<docs/EMAIL-ACCEPTANCE.md>) · [冻结设计 / Frozen design](<docs/design/20261203-邮件SMTP-POP3短信与告警扩展方案.md>) |
| 开发与发布 / Development and release | [AGENTS](<AGENTS.md>) · [Contributing](<CONTRIBUTING.md>) · [Changelog](<CHANGELOG.md>) · [Release checklist](<docs/RELEASE-CHECKLIST.md>) · [0.1.5 acceptance](<docs/RELEASE-0.1.5.md>) · [0.1.5 release notes](<docs/RELEASE-NOTES-0.1.5.md>) · [Release tools](<tools/release/README.md>) |
| 界面与素材 / UI and media | [Graphite](<docs/design/20261201-Graphite设计规范.md>) · [App UI record](<docs/design/20261202-App方案2交付验收.md>) · [Brand](<docs/media/brand/README.md>) |

历史开发、部署和 App debug 验收文档记录各自当时的版本；首次正式安装以本 README、安装指南及 v0.1.5 资产为准。Historical development, deployment and debug-App reports describe their own versions; use this README, Installation and v0.1.5 assets for a new release installation.

## 许可 / Licenses

SIP2IM 项目代码采用 [MIT](<LICENSE>)。[第三方声明](<THIRD_PARTY_NOTICES.md>)是依赖资料，不代表所有成品均只适用 MIT。成品中的完整依赖 / 运行时声明与各上游许可仍须保留。

SIP2IM application code is [MIT licensed](<LICENSE>). The [third-party inventory](<THIRD_PARTY_NOTICES.md>) is not a claim that every distributed component is MIT; retain the artifact’s complete dependency / runtime notices and applicable upstream licenses.

Bun 本体为 MIT，但静态链接的 JavaScriptCore / WebKit 含 LGPL，其他运行库各有许可；完整内容及重新链接说明见 [Bun 声明](<tools/release/BUN-LICENSE.md>)。另装的 Asterisk、NapCat、Koishi、ntgcalls 等按各自许可使用，不因与 SIP2IM 配合而改为 MIT。

Bun itself is MIT, while its statically linked JavaScriptCore / WebKit includes LGPL components and other runtime libraries have separate licenses. See the [Bun notices and relinking instructions](<tools/release/BUN-LICENSE.md>). Separately installed Asterisk, NapCat, Koishi, ntgcalls and other backends keep their own licenses.
