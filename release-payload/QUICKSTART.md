# Quick start / 快速开始

[简体中文](#简体中文) · [English](#english) · [Installation / 安装指南](INSTALL.md)

## 简体中文

### 先让服务跑起来

面向首次下载 [v0.1.4 Release](https://github.com/copypasteltd/SIP2IM/releases/tag/v0.1.4) 的用户：先准备 PostgreSQL 15+ 的专用角色和专用空库，再下载适合本机的 Linux x86_64 baseline 成品或 Windows ZIP。成品包含 Core、Web 和全部迁移；不需要另装 Bun / Node.js，也不包含 PostgreSQL。原生建库和完整初始化步骤见[安装指南](INSTALL.md#简体中文)。

> **v0.1.4：** v0.1.4 修复 MIUI 服务短信权限漏检与 QQ 新短信首次转发的健康探测竞态；不补发旧验证码。实际 Node 22.23.5：Core 1718 通过 / 8 条件跳过，Web 428、Protocol 43、QQ + 演示 148 通过；最终 Linux / Windows 各 61 原生检查、同 Linux 38 合成业务检查、PostgreSQL 42 迁移新装 / 升级通过。正式 Android 0.1.4 / code8 共 177 测试通过，Lint 0 errors / 51 warnings，原证书签名及版本核验通过。 生产邮件 revision4、配对及业务记录保持；当前手机旧 debug code3 未更新，新自然服务短信端到端仍待观察。 [验收](<RELEASE-0.1.4.md>) · [发行说明](<RELEASE-NOTES-0.1.4.md>)。

在解压后包含程序的目录中运行：

```sh
./sip2im --self-test
./sip2im serve --data-dir ./data --host 127.0.0.1 --port 47860
```

Windows PowerShell：

```powershell
.\sip2im.exe --self-test
.\sip2im.exe serve --data-dir .\data --host 127.0.0.1 --port 47860
```

打开终端打印的 `http://127.0.0.1:47860/setup`，在另一个本机终端用 `cat ./data/setup.token`，或 PowerShell 的 `Get-Content -LiteralPath .\data\setup.token` 读取私有初始化口令。将它填入向导，依次测试数据库连接，创建至少 12 字符密码的管理员，填写公开主机后初始化；监听地址和端口由安装状态读回实际值，只读并沿用当前进程的监听。连接测试只读，不替你创建数据库。远程主机先用 SSH 本地转发，不把初装 HTTP 暴露到公网。

已安装后继续使用原来的数据目录；数据库故障不会重新开启初始化。安装结果未知或被阻塞时保留数据库和数据目录，按[安装恢复说明](INSTALL.md#简体中文)核对，不清空状态重来。长期运行请把 `--data-dir` 改为稳定绝对路径。

### 1. 登录管理后台

初始化确认完成后点击「前往登录」，或打开服务地址的 `/login`，使用**自己刚创建的管理员**。没有默认用户名或密码。登录后在「设备」管理 Android 网关，「短信」查看和发送短信，「平台渠道」配置 QQ / Telegram，「接入管理」管理 SIP / SMPP。窄屏可先展开导航菜单。

![设备页与绑定新设备入口，合成演示数据](media/admin/light-devices.png)

上图为界面演示，设备、号码和在线状态不是你的安装结果。更多参考：[后台登录](media/admin/light-login.png) · [短信会话](media/admin/light-sms.png) · [0.1.1 健康渠道](<media/health-0.1.1/light-channels.png>)。向导参考：[准备](media/install/setup-welcome-light.png) · [数据库](media/install/setup-database-light.png) · [管理员与服务](media/install/setup-admin-light.png) · [确认安装](media/install/setup-review-dark.png)。

### 2. 确认手机能访问，再安装 APK

**手机上的 `127.0.0.1` 指手机自己。** 初装默认 loopback，先按[安装指南的手机网络步骤](INSTALL.md#简体中文)停止 Core、备份配置并设置：监听地址 `0.0.0.0`，公开主机为手机可达的服务器 IP / 域名，端口示例 `47860`。安装后可按上述流程编辑 `data/config.toml`，重启仍保持安装入口关闭。用原绝对数据目录重启，在手机浏览器打开例如 `http://192.168.1.20:47860/login`，先确认网络可达，再签发绑定码。当前使用明文 HTTP / WebSocket，请使用可信局域网或 VPN，保留 WebSocket 通路。

正式SIP2IM-v0.1.4-android.apk已重新构建，0.1.4/code8，Lint和同证书签名核验通过；本轮不执行手机原位升级。下载后核对SHA256SUMS/release-apk.json，签名不兼容时停止，不卸载或清数据。

### 3. 绑定一台 Android 网关

1. 在后台「设备 → 绑定新设备」签发绑定码。保留本次绑定记录；六位码通常在十分钟内有效。
2. 在 Android 打开 SIP2IM 的「绑定设备」。扫描当前后台二维码，或手动填写**手机可达的 HTTP 服务地址**和六位码。扫码只预填信息，仍需核对服务器并确认绑定。
3. 等待绑定持久保存与服务器确认；在 App「状态」查看连接，在后台「设备」核对同一设备身份、最近心跳和 SIM。
4. 若绑定已完成但系统未启动网关，使用 App 的「请求启动网关」，再查看握手状态。「已请求启动」不等于在线。

不要把三个口令混用：

| 内容 | 用途 |
| --- | --- |
| 初始化口令 `setup.token` | 只用于首次安装向导 |
| 管理员账号与密码 | 登录管理后台 |
| 六位设备绑定码 / 二维码 | 将一台手机绑定到当前服务器，与平台配对码不同 |

码过期且确定未提交时可以重新签发；若 App 提示「结果未知」，保留应用数据和原绑定记录，使用「继续同一次绑定」核对，不能以新码替代一个结果未知的提交。已使用码取消可能撤销对应设备，先核对关联记录再操作。

### 4. 按用途授予权限

在 App「检查」逐项查看权限，点击对应操作后按 Android 提示授权：

| 用途 | 需要核对 |
| --- | --- |
| 接收短信 | 接收短信权限和当前绑定 / 网关连接 |
| 发送短信 | 发送短信权限、可用 SIM、设备未暂停 |
| SIM 识别 | SIM / 电话状态权限；「读取 SIM 号码」另为可选，不影响短信 |
| 前台运行 | 网关通知、系统后台及电池限制；厂商系统还可能有自己的限制 |
| 通话相关能力 | 真实设备系统能力、所需权限、Shizuku 状态及后台能力读回；在线不能证明可通话 |

Shizuku 需在手机上单独安装并按 [Shizuku 官方指南](https://shizuku.rikka.app/guide/setup/)启动，随后回到 App 的「检查」请求授权。它是本机可选权限，**不是基本短信收发的前提**；「已授权」也不能证明通话控制或双向音频可用。设备重启后按实际状态手动恢复 Shizuku 与网关，不假设它会自动恢复。

历史 v0.1.0 / code 4 UI 参考（非本版 code8 新 QA）：[App 状态](media/app/light-status-zh.png) · [权限与后台检查](media/app/light-checks-zh.png) · [检查明细](media/app/light-checks-detail-zh.png) · [App 设置](media/app/light-settings-zh.png)。截图中出现的服务器、权限或能力仅用于展示界面，不是新设备的默认配置。

### 5. 从短信开始使用

在后台「短信」查看会话和接收记录。需要发送时点击「发送短信」，选择当前设备及 SIM，填写自己获授权的目标号码和内容，核对后只提交一次。实际发送使用手机 SIM，可能产生运营商费用。

| 状态 | 应如何理解 |
| --- | --- |
| 排队 / 已接纳 | Core 已记录请求或设备接受任务；尚不等于发送或送达 |
| 已发送 | 有系统发送结果；不自动等于收件人已收到 |
| 已送达 | 需要独立、匹配的最终投递证据 |
| 未知 / 待确认 | 读回原任务或同一待确认意图，不能换一次新发送来试探 |

App 的投递报告默认关闭，开启只影响之后的新任务。没有投递报告不能当作失败重发。短信没出现时先刷新原会话，检查设备、权限和原记录；不要通过清空队列或应用存储解决。

### 6. 按需启用平台或外部协议

| 入口 | 下一步 |
| --- | --- |
| 平台渠道 → QQ / Telegram | 先在原生 Linux 独立安装后端，再填平台配置、登录和配对用户；分别核对短信指令、转发、通知与语音能力，开启需要的开关 |
| 平台渠道 → 来电平台 | 默认语音来电渠道只选一个；选择本身不证明后端与设备双向通话已可用 |
| 接入管理 → 账号 / 路由 / 接入信息 | 为 SIP / SMPP 设置专用账号与权限，核对实际监听和路由；SIP 另需 Linux Asterisk，SMPP 监听显式启用 |
| 通话 | 查看当前通话及记录；发起真实通话前确认目标授权、所选设备能力与可用音频路径 |

QQ / Telegram 后端、Python、ntgcalls、QQ、NapCat、Koishi 等独立平台组件不随服务器成品捆绑。SIP2IM 自有代码采用 MIT，内置 Bun 包含 LGPL 许可 JavaScriptCore 等独立授权组件，随包 notices（含 `DEPENDENCY-LICENSES.txt` 与 [Bun 许可说明](../tools/release/BUN-LICENSE.md)）保留各自许可。第一版 Windows 仅支持 Web + Core + 外置 PostgreSQL + 直接设备网关，QQ / TG 本地 IPC 及本版 SIP / Asterisk 集成不支持。原生独立组件资料见[安装指南](INSTALL.md#简体中文)，历史 [deploy 说明](../deploy/README.md)包含旧部署入口，首次安装以本指南为准，不把旧说明当成全部功能已验证。

### 邮件与 QQ 重登

邮件位于独立 `/email`，新配置四开关默认关闭；当前 0.1.4 / schema42 保留用户已启用的邮件配置（含 revision3）。HMAC 生成只返回文本，SMTP 250 不证明送达。QQ 确认认证失效后，系统自动退出失效旧登录态并通过公开 NapCat worker 重建新二维码，无需手动退出或解绑；配对、账号、session 和业务数据保留，用户只需扫码确认。每个确认失败自动重建一次，API ACK 不算登录成功。 详见[邮件说明](<EMAIL.md>)与[本版验收](<RELEASE-0.1.4.md>)，不执行真实消息 / SMS / 电话探测。

### 7. 看懂健康状态再恢复

顶栏、仪表盘和平台渠道共用 `businessHealth`。`/livez` 只看进程，`/readyz` 看 Core 的 DB / ownership（200 / 503）；旧 `/api/health` 只兼容 DB / IPC，不能监控平台业务。管理员鉴权的 `/api/business-health` 与 `/api/channels` 读同一业务投影；旧 QQ adapter 缺业务证据为 unknown / legacy，不冒绿。

QQ w21 / kernel -10003 表示该次认证拒绝：新外发被阻断，重启、online 或登录 ACK 不清除；仅当前恢复操作的新鲜公开 QR 完成证据可进入“认证完成，业务待验”。已授权自动重建公开登录流程，扫码由用户完成，不靠探测消息刷绿。

在原短信详情分别读 QQ / TG 的“未观测、跳过、拒绝、未知、上游受理（送达未确认）”；旧 NULL 不是待发。本版目标总计 42 个迁移（0042 增加 QQ 当前失败的单次自动恢复标记），不回填旧意图，新意图 single handoff / noRetry，恢复后也不自动补发。完整[健康与恢复说明](<INSTALL.md#简体中文>)。

### 停止、升级或遇到问题

直接运行用 Ctrl+C，等待退出后再启动；同一数据库只能有一个 Core。升级前停止 Core / 适配器，备份 PostgreSQL 以及完整私有数据、配置、session 和录音，再换二进制、运行 `--self-test`、用原绝对数据路径启动。迁移后回滚需要成套恢复，不能只换回旧程序。卸载默认保留数据。具体步骤与阻塞恢复见[安装指南](INSTALL.md#简体中文)。

如果卡住，先区分服务是否在运行、手机网络是否可达、绑定是否确认、权限 / SIM 是否就绪和平台能力是否具备。已知结果不明的绑定、短信、通话和安装沿用原身份核对；不要反复提交、清数据或重新拨号。更详细的运行边界可查[当前实现说明](IMPLEMENTATION.md)；旧[运维手册](USAGE.md)含历史入口，首次成品启动以本页和安装指南为准。

## English

### Start the service

For your first [v0.1.4 Release](https://github.com/copypasteltd/SIP2IM/releases/tag/v0.1.4) download, prepare a PostgreSQL 15+ dedicated role and empty database, then choose the Linux x86_64 baseline binary or Windows ZIP. The executable includes Core, Web and all migrations; it needs no separately installed Bun / Node.js and does not include PostgreSQL. Follow the [installation guide](INSTALL.md#english) for native database creation and complete setup.

> **v0.1.4:** v0.1.4 fixes missing MIUI service-SMS prerequisite checks and QQ health-observation races during first forwarding of new SMS; old OTPs are never resent. Actual Node 22.23.5: Core 1718 passed / 8 conditional skips; Web 428, Protocol 43 and QQ + demo 148 passed. Final Linux / Windows binaries passed 61 native checks each; the same Linux binary passed 38 synthetic business checks, and PostgreSQL 42-migration fresh install / upgrade passed. Official Android 0.1.4 / code8 passed 177 tests, Lint (0 errors / 51 warnings), original-certificate signing and version verification. Production mail revision4, pairing and business records remain; the phone still runs old debug code3, and future natural service-SMS end-to-end delivery remains unverified.

From the extracted program directory:

```sh
./sip2im --self-test
./sip2im serve --data-dir ./data --host 127.0.0.1 --port 47860
```

Windows PowerShell:

```powershell
.\sip2im.exe --self-test
.\sip2im.exe serve --data-dir .\data --host 127.0.0.1 --port 47860
```

Open the printed address, normally `http://127.0.0.1:47860/setup`. In another local terminal, read the private setup token with `cat ./data/setup.token`, or PowerShell `Get-Content -LiteralPath .\data\setup.token`. Enter it in the wizard, test your database connection, create an administrator with a password of at least 12 characters, and enter the public host before installing. The bind host and port are read-only values from setup status and retain the current process’s actual listener. The connection test is read-only and does not create your database. Use an SSH local tunnel for a remote host instead of exposing initial HTTP setup publicly.

An existing installation must keep using its original data directory. Database failure does not reopen setup. If installation is blocked or unknown, preserve the database and data directory and use the [recovery instructions](INSTALL.md#english). For continued operation, select a stable absolute `--data-dir`.

### 1. Sign in to Web admin

After confirmed setup, select **Go to sign in**, or open `/login` on the service address, and use **the administrator you created**. There is no default username or password. Use **Devices** for Android gateways, **Messages** for conversations and sending, **Platform channels** for QQ / Telegram, and **Access** for SIP / SMPP. Expand navigation first on narrow screens.

The [Devices screenshot](media/admin/light-devices.png) uses synthetic demonstration data; its devices, numbers and online states are not your installation results. Other references: [Sign-in](media/admin/light-login.png) · [SMS](media/admin/light-sms.png) · [0.1.1 channel health](<media/health-0.1.1/light-channels.png>). Setup references: [Prepare](media/install/setup-welcome-light.png) · [Database](media/install/setup-database-light.png) · [Administrator and server](media/install/setup-admin-light.png) · [Review](media/install/setup-review-dark.png).

### 2. Check phone reachability, then install the APK

**On a phone, `127.0.0.1` refers to that phone.** Setup defaults to loopback. Follow the [installation guide’s device-network steps](INSTALL.md#english): stop Core, back up configuration and select bind host `0.0.0.0`, a server IP / DNS name reachable by the phone, and the service port, for example `47860`. After setup, editing `data/config.toml` while Core is stopped is supported; setup remains closed after restart. Restart using the original absolute data directory. Open an address such as `http://192.168.1.20:47860/login` in the phone browser before issuing a binding code. HTTP / WebSocket is currently cleartext; use a trusted LAN or VPN and preserve WebSocket connectivity.

The rebuilt SIP2IM-v0.1.4-android.apk is0.1.4/code8 with verified Lint and unchanged release signing identity. No phone upgrade was tested this round. Verify SHA256SUMS/release-apk.json; never uninstall or clear data to force a signature mismatch.

### 3. Bind an Android gateway

1. In **Devices → Bind new device**, issue a code and keep the corresponding binding record. A six-digit code normally expires after ten minutes.
2. Open SIP2IM’s binding screen on Android. Scan the current Web QR code or enter the **phone-reachable HTTP service address** and six-digit code manually. Scanning only prefills details; review the server and confirm binding.
3. Wait for durable binding and server confirmation. Check the App status and the same device identity, recent heartbeat and SIM in Web **Devices**.
4. If binding completed but Android did not start the gateway, use **Request gateway start**, then check the handshake status. A requested start is not proof the gateway is online.

Keep these credentials separate:

| Item | Purpose |
| --- | --- |
| Private `setup.token` | First-installation wizard only |
| Administrator username and password | Web admin sign-in |
| Six-digit device code / QR | Bind a phone to this server; separate from platform pairing codes |

If a code expired before any submission, issue a replacement. If the App reports an unknown outcome, preserve its data and original binding record and use **Continue the same binding**. Do not replace an unresolved submission with a new code. Cancelling a used code can revoke its linked device; verify that record first.

### 4. Grant permissions for the intended use

Open the App’s checks screen, inspect each permission and use the corresponding Android grant controls:

| Use | Check |
| --- | --- |
| Receive SMS | Receive permission and the current binding / gateway connection |
| Send SMS | Send permission, available SIM and an unpaused device |
| SIM identification | SIM / phone-state permission; reading the SIM number is optional and does not gate SMS |
| Foreground operation | Gateway notifications, background and battery restrictions; vendor rules can also apply |
| Calls | The physical device’s capabilities, necessary permissions, Shizuku state and Web capability readback; online does not establish call support |

Install and start Shizuku separately on the phone using its [official setup guide](https://shizuku.rikka.app/guide/setup/), then return to the App checks to request access. Shizuku is an optional local permission, **not a prerequisite for basic SMS**. Granted access does not prove call control or two-way audio. Check and restore Shizuku and gateway operation manually after a device reboot.

Historical v0.1.0 / code-4 UI references (not new code-7 QA): [App status](media/app/light-status-zh.png) · [Permission and background checks](media/app/light-checks-zh.png) · [Check details](media/app/light-checks-detail-zh.png) · [App settings](media/app/light-settings-zh.png). These screenshots show interface examples; their servers, permissions and capabilities are not defaults for a new device.

### 5. Begin with SMS

Use Web **Messages** to read conversations and incoming records. To send, select **Send message**, choose the current device and SIM, enter an authorized recipient and message, review and submit once. Sending uses the phone SIM and can incur carrier charges.

| State | Meaning |
| --- | --- |
| Queued / accepted | Core recorded the request or the device accepted the task; this is not yet sent or delivered |
| Sent | A system sending result exists; it does not imply recipient delivery |
| Delivered | Requires independent matching final delivery evidence |
| Unknown / pending confirmation | Read back the original task or pending intent; do not submit a new message to test its outcome |

Delivery reports are off by default in the App and enabling them affects future tasks only. A missing report does not justify resending. If SMS is missing, refresh the original thread and inspect device, permissions and records; do not clear queues or app storage.

### 6. Enable platforms or external protocols as needed

| Entry | Next step |
| --- | --- |
| Platform channels → QQ / Telegram | Install the backend separately on native Linux, configure and sign in, then pair the intended user. Check each capability before enabling SMS commands, forwarding or notifications |
| Platform channels → Inbound-call platform | Select one default voice platform; the selection alone does not establish two-way calling on the backend or device |
| Access → Accounts / Inbound calls / Connection info | Configure dedicated SIP / SMPP accounts and permissions, then verify listeners and routing. SIP needs Linux Asterisk; SMPP listening is an explicit opt-in |
| Calls | Inspect active calls and records. Confirm recipient authorization, device capability and an available audio path before any live call |

The server binary does not bundle QQ / Telegram backends, Python, ntgcalls, QQ, NapCat, Koishi or other separate platform components. SIP2IM’s own code uses MIT; the included Bun runtime contains LGPL-licensed JavaScriptCore and other separately licensed libraries, whose notices are retained with the package, including `DEPENDENCY-LICENSES.txt` and the [Bun license notes](../tools/release/BUN-LICENSE.md). The first Windows release supports Web + Core + external PostgreSQL + direct device gateways; QQ / TG local IPC and this release’s SIP / Asterisk integration are unsupported. See the [installation guide](INSTALL.md#english) for native components. The historical [deployment guide](../deploy/README.md) contains older entry points; use this guide for the first installation and do not treat historical instructions as acceptance of every function.

### Mail and QQ re-login

Mail has an independent `/email` page; fresh configuration defaults off. Current 0.1.4 / schema42 preserves enabled mail configuration, including revision3. HMAC generation returns text and SMTP 250 is not delivery. After confirmed QQ authentication failure, SIP2IM automatically retires the invalid session and rebuilds the public NapCat worker to display a fresh QR. No manual logout or unpairing is required; pairing, account, session and business data remain. The user only scans and confirms. Each confirmed failure gets one automatic rebuild; API ACK is not login. See [mail operations](<EMAIL.md>) and [acceptance](<RELEASE-0.1.4.md>); no real message / SMS / call probe was run.

### 7. Read health before recovery

The top bar, dashboard and channels share `businessHealth`. `/livez` is process-only; `/readyz` checks Core DB / ownership (200 / 503). Legacy `/api/health` is DB / IPC compatibility, not platform-business monitoring. Admin-authenticated `/api/business-health` and `/api/channels` read the same business projection. A legacy QQ adapter without evidence is unknown / legacy, never business-green.

QQ w21 / kernel -10003 is authentication rejecting that send. The outbound block survives restart, online and login ACK; only fresh public-QR completion for the current recovery operation permits authenticated-but-unverified. Public worker rebuild is authorized and automatic; the user confirms the scan. No probe messages turn the UI green.

Original SMS details show separate QQ / TG unobserved, suppressed, rejected, unknown or upstream-accepted (delivery unconfirmed) results. Legacy NULL is not pending. This version targets 42 migrations, with 0042 adding the current QQ failure marker without backfilling old intents; new intents are single handoff / noRetry and are not automatically resent after recovery. See [health and recovery](<INSTALL.md#english>).

### Stop, upgrade or troubleshoot

For a direct launch, use Ctrl+C and wait for exit before restarting. Run one Core per database. Before an upgrade, stop Core / adapters and back up PostgreSQL plus private data, configuration, sessions and recordings. Replace the binary, run `--self-test` and restart using the original absolute data path. A rollback after migration requires a matching full backup, not just the old executable. Uninstall retains data by default. See the [installation guide](INSTALL.md#english) for the full procedure and blocked recovery.

When troubleshooting, distinguish service availability, phone reachability, confirmed binding, permission / SIM readiness and platform capabilities. Reconcile unknown binding, SMS, call and installation results under their original identity instead of repeatedly submitting, clearing data or redialing. See the [current implementation guide](IMPLEMENTATION.md) for technical boundaries. The older [operations manual](USAGE.md) contains historical entry points; use this guide and Installation for the first binary release.
