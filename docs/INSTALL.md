# Installation / 安装指南

[简体中文](#简体中文) · [English](#english) · [Quick start / 快速开始](QUICKSTART.md)

## 简体中文

### 从哪里开始

本指南面向第一次下载 SIP2IM **v0.1.0 成品**的用户。按「准备 PostgreSQL → 下载并运行 → 浏览器初始化 → 登录与绑定手机」完成安装；后续使用见[快速开始](QUICKSTART.md#简体中文)。

> **v0.1.0 验证范围：** 服务器成品已在 **Windows x64** 与原生 **Ubuntu 22.04 x86_64 / glibc 2.35** 各通过 **33 项检查**，覆盖空 PostgreSQL 数据库的 36 个迁移、初始化口令与同源限制、同端口移交、安装入口关闭、管理员登录、静态资源 MIME、私有文件 404、正常停止及编辑配置后的重启，并检查实际监听元数据、拒绝与监听不符的主机 / 端口，以及编码短信路由。验证使用独立数据库，未替换生产安装或生产数据库。该结果不包含真实 systemd / 登录任务注册、真实短信、平台账号或双向通话验收。正式 APK 的签名构建和 Lint 已通过；这不替代设备通信能力验收。

正式下载入口：[GitHub Release v0.1.0](https://github.com/copypasteltd/SIP2IM/releases/tag/v0.1.0)。选择 **Assets 中对应的成品**，并下载同页 [SHA256SUMS](https://github.com/copypasteltd/SIP2IM/releases/download/v0.1.0/SHA256SUMS) 核对摘要。GitHub 自动生成的 Source code 压缩包需要自行构建。

| 下载选择 | 包含什么 | 另行准备 |
| --- | --- | --- |
| [sip2im-0.1.0-linux-x64.tar.gz](https://github.com/copypasteltd/SIP2IM/releases/download/v0.1.0/sip2im-0.1.0-linux-x64.tar.gz) | Bun 自包含的 `sip2im`，包含管理 Web 和全部数据库迁移 | 原生 Linux x86_64 / glibc、PostgreSQL 15+；已验 Ubuntu 22.04 / glibc 2.35，不宣称更低最低版本 |
| [sip2im-0.1.0-windows-x64.zip](https://github.com/copypasteltd/SIP2IM/releases/download/v0.1.0/sip2im-0.1.0-windows-x64.zip) | 同样自包含的 `sip2im.exe`，包含管理 Web 和全部数据库迁移 | 原生 Windows、PostgreSQL 15+ |
| [SIP2IM-v0.1.0-android.apk](https://github.com/copypasteltd/SIP2IM/releases/download/v0.1.0/SIP2IM-v0.1.0-android.apk) | release 签名手机网关，0.1.0 / versionCode 4 | 真实 Android 设备、所需权限；签名构建与 Lint 已通过 |
| [sip2im-0.1.0-web.zip](https://github.com/copypasteltd/SIP2IM/releases/download/v0.1.0/sip2im-0.1.0-web.zip) | 独立管理 Web 构建 | 自定义静态托管 / 反代；普通服务器成品用户无需另下 |
| [sip2im-0.1.0-backend-source.tar.gz](https://github.com/copypasteltd/SIP2IM/releases/download/v0.1.0/sip2im-0.1.0-backend-source.tar.gz) | 后端源码 | Node.js / npm 等构建环境；不是可执行成品，见下文源码模式 |

使用成品时无需另装 Node.js、Bun、npm 或单独启动 Web。Linux 使用 Bun x64 baseline 目标，并不覆盖 musl / Alpine 或其他 CPU 架构；已验证的 Linux 环境为 Ubuntu 22.04 x86_64 / glibc 2.35；glibc 2.28 未实测，不是已验证最低版本。PostgreSQL 是外部服务，不在二进制内，也不会由安装向导自动安装。所有步骤均使用原生系统工具。

**第一版 Windows 范围：** Web、Core、外置 PostgreSQL 和直接连接 Android 设备网关；QQ / Telegram 的本地 IPC 适配器不支持 Windows。本版 Windows 不支持 SIP / Asterisk 集成；SIP 接入需独立的原生 Linux Asterisk。SMPP 监听也必须显式配置，不会因完成初始化自动开放。

### 1. 先准备 PostgreSQL 15+

为 SIP2IM 创建一个**专用角色和专用空数据库**。数据库应由该角色拥有，允许创建自身表、索引等对象；不需要把 SIP2IM 角色设为超级用户。不要选择其他应用的库、旧 SIP2IM 库或带业务表的库。连接测试不会创建角色、创建数据库或清空现有对象。

#### Ubuntu / Debian

在运行 PostgreSQL 的主机上执行：

```sh
sudo apt update
sudo apt install postgresql
sudo systemctl enable --now postgresql
sudo -u postgres psql
```

在 `psql` 内检查版本并创建角色；若发行版仓库提供的版本低于 15，先按 [PostgreSQL Ubuntu](https://www.postgresql.org/download/linux/ubuntu/) / [Debian](https://www.postgresql.org/download/linux/debian/) 官方说明安装 15 或更新版本。

```sql
SHOW server_version;
CREATE ROLE sip2im LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE;
\password sip2im
CREATE DATABASE sip2im OWNER sip2im;
\q
```

`\password sip2im` 会交互提示两次密码，避免把真实密码写进 SQL 文件或 shell 历史。上面的 `sip2im` 是示例角色名和库名，可替换为自己的名称。检查刚创建的账户能否通过 TCP 连接：

```sh
psql --host=127.0.0.1 --port=5432 --username=sip2im --dbname=sip2im --password
```

连接后执行 `SELECT 1;`，再用 `\q` 退出。这里使用 TCP 密码登录，不是 `sudo -u postgres` 的本地身份。若 PostgreSQL 不在 SIP2IM 主机上，使用实际数据库主机，并按 PostgreSQL 的访问规则仅允许必要的来源。

#### Windows

从 [PostgreSQL Windows 官方下载页](https://www.postgresql.org/download/windows/) 获取原生安装程序，手动安装 15 或更新版本。安装时自行设置 PostgreSQL 管理员密码，记录实际端口（通常为 `5432`）；本项目没有默认数据库密码。

打开随 PostgreSQL 安装的 **SQL Shell (psql)**，按安装时的服务器、端口、`postgres` 管理员及自设密码登录。运行与上文相同的 `SHOW server_version;`、`CREATE ROLE`、`\password sip2im` 和 `CREATE DATABASE` 命令。再开一个 SQL Shell，使用数据库 `sip2im`、用户 `sip2im` 及刚设置的角色密码，执行 `SELECT 1;` 验证。不要把数据库管理员 `postgres` 的密码误填为 SIP2IM 专用角色的密码。

### 2. 下载、校验并直接运行

从 [v0.1.0 Release](https://github.com/copypasteltd/SIP2IM/releases/tag/v0.1.0) 下载对应系统的成品和校验信息，核对 SHA-256 后解压到自己的应用目录。本页采用固定的五个发布资产名。使用同页 `SHA256SUMS` 核对下载文件；两个原生压缩包也可使用各自的 `.sha256` 文件。

Linux：

```sh
sha256sum --ignore-missing -c ./SHA256SUMS
tar -xzf ./sip2im-0.1.0-linux-x64.tar.gz
```

Windows PowerShell：

```powershell
Get-Content -LiteralPath .\SHA256SUMS
Get-FileHash .\sip2im-0.1.0-windows-x64.zip -Algorithm SHA256
Expand-Archive -LiteralPath .\sip2im-0.1.0-windows-x64.zip -DestinationPath .\SIP2IM-v0.1.0
```

Linux 中确认所下载的文件显示 `OK`；`--ignore-missing` 会跳过未下载的其他资产。Windows 将计算结果与 `SHA256SUMS` 中对应的文件摘要逐字比较。解压后进入包含 `sip2im` / `sip2im.exe` 的目录，用普通专用账户运行，不要使用公共可写目录。Windows 的数据目录应位于本机磁盘，并通过文件夹「安全」设置限制为运行账户和必要管理员可访问。

Linux：

```sh
chmod +x ./sip2im
./sip2im --help
./sip2im --version
./sip2im --self-test
umask 077
./sip2im serve --data-dir ./data --host 127.0.0.1 --port 47860
```

Windows PowerShell：

```powershell
.\sip2im.exe --help
.\sip2im.exe --version
.\sip2im.exe --self-test
.\sip2im.exe serve --data-dir .\data --host 127.0.0.1 --port 47860
```

`--self-test` 检查本机运行时和密码后端，不连接 PostgreSQL，不初始化数据库，也不能证明短信或通话可用。保持运行窗口打开；直接运行时用 Ctrl+C 停止，等待进程退出后再启动替代进程。

`--data-dir ./data` 适用于第一次在固定目录试用。正式运行应使用**稳定的绝对路径**，例如 Linux 的 `$HOME/.local/share/sip2im` 或 Windows 的 `C:\SIP2IM\data`；每次启动必须指向同一目录。相对路径按当前工作目录解析，移动程序或换启动目录可能误用另一个空目录。服务尤其不能依赖相对路径。数据目录及安装状态不能共享给两套 Core。

### 3. 用本机浏览器完成首次初始化

第一次启动会打印初始化地址，例如 `http://127.0.0.1:47860/setup`，并提示从数据目录读取私有初始化口令。程序不会把口令放进公开 URL。打开第二个本机终端，以运行 SIP2IM 的账户读取：

Linux：

```sh
cat ./data/setup.token
```

Windows PowerShell：

```powershell
Get-Content -LiteralPath .\data\setup.token
```

使用绝对数据目录时相应替换路径。`setup.token` 是本机私有文件；POSIX 下以 `0600` 创建，不应对其他用户开放。Windows 必须另核对目录 ACL，POSIX 模式不能代替 Windows 访问控制。只将内容粘贴到你自己打开的初始化页面，不发给他人、不截图公开、不放进命令参数或仓库。

**远程 Linux 主机：** 保持服务绑定 `127.0.0.1`，在自己的电脑建立 SSH 本地转发，再从本地浏览器访问上述地址：

```sh
ssh -N -L 47860:127.0.0.1:47860 your-user@your-server
```

通过 SSH 终端读取远程数据目录的口令。`your-user@your-server` 替换为自己的账户和服务器。不要为了首次安装把明文初始化 HTTP 直接暴露到公网。

按向导顺序操作：

1. **准备**：选择语言和外观，粘贴初始化口令。
2. **数据库**：填写下表，点击「测试数据库连接」。此测试只执行连接检查，不自动建库或修改结构；成功也不代表库一定为空。改变连接信息后重新测试。
3. **管理员与服务**：选择自己的管理员账号，输入并确认至少 **12 个字符**的密码，填写设备可达的公开主机。**监听地址与服务端口由安装状态接口提供，显示当前进程的实际监听值，只读**；首次安装沿用这组值，以便同端口移交。没有默认管理员密码。
4. **检查并安装**：核对将初始化的是正确专用空库，确认一次后提交。安装会写入全部迁移、首个管理员和私有服务配置。等待服务器确认完成；移交到正式 Core 时页面可能短暂断开，不要因此重复提交。
5. **前往登录**：使用刚创建的管理员登录。下一步按[快速开始](QUICKSTART.md#简体中文)绑定设备。

| 向导字段 | 本机示例 / 含义 |
| --- | --- |
| 数据库主机 `host` | `127.0.0.1` 表示 SIP2IM 服务所在主机，不是访问网页的电脑 |
| 数据库端口 `port` | PostgreSQL 的实际端口，示例 `5432` |
| 数据库名 `database` | 预先创建的专用空库，示例 `sip2im` |
| 数据库用户 `user` / 密码 | 该库专用角色及其自设密码，示例角色 `sip2im` |
| `sslMode` | `disable`：不使用数据库 TLS；`require`：要求 TLS，但不验证服务器证书；`verify-full`：验证证书和主机名 |
| 公开主机 `publicHost` | 设备可访问的域名或 IP；不含 `http://`、路径或端口，例如 `192.168.1.20` |
| 监听地址 `bindHost` | 来自当前安装进程的实际监听，只读；默认 `127.0.0.1` 仅本机，安装后按下节调整 |
| 服务端口 | 来自实际监听，只读；默认 `47860`，与 PostgreSQL 端口不同 |

同机隔离安装可选择数据库 `sslMode=disable`。远程数据库应按其部署选用 TLS；`verify-full` 需要服务器证书链受本机信任且主机名匹配，不会替你安装 CA。这个字段仅控制 PostgreSQL 连接，不会给管理 Web、设备 HTTP 或 SIP / SMPP 开启 TLS。

安装画面参考：[准备](media/install/setup-welcome-light.png) · [数据库](media/install/setup-database-light.png) · [管理员与服务](media/install/setup-admin-light.png) · [确认安装](media/install/setup-review-dark.png) · [手机宽度](media/install/setup-welcome-mobile.png)。这些界面素材展示合成安装信息，不包含你的实际口令或数据库。

### 4. 让手机能够访问

默认 loopback 便于安全完成安装，手机不能通过它访问服务器。安装完成后停止 Core，备份私有的 `data/config.toml`，只调整其中 `[server]` 地址。例如服务器在可信局域网中的 IP 为 `192.168.1.20`：

```toml
[server]
host = "0.0.0.0"
port = 47860
public_host = "192.168.1.20"
```

向导的 `bindHost` 对应配置键 `host`，`publicHost` 对应 `public_host`。`0.0.0.0` 是监听所有 IPv4 网卡的地址，不能作为手机访问地址；手机上使用 `http://192.168.1.20:47860`。如果配置中 `[access].host` 仍是旧地址，在准备显式启用 SIP / SMPP 时也应核对它。保留数据库及其余配置，使用原来相同的绝对数据目录重新启动。完成安装后的正常配置编辑已在两套原生环境验证；重启不会重新开放安装入口，也不需要删除或改写安装状态文件。

**已经存在配置时，启动使用配置中的主机和端口。** `--host` / `--port` 主要用于尚无配置的安装监听；不要仅更改启动参数而以为现有配置已更新。仅在防火墙中允许必要的可信设备网段 / VPN 来源和实际服务端口，并保留 WebSocket 连通性。

当前 Android 绑定使用明文 HTTP / WebSocket；项目的明文接口约定见 [D16 与相关决议](20261130冲突解决文档.md#8-补充决议2026-12-01-sip--smpp-接入)。在可信 LAN / VPN 中使用。完成初始化不代表可以安全地把管理、设备、SIP 或 SMPP 端口直接暴露到公网。

### 5. 正式 APK 与可选平台组件

**Android：** 从同一 [v0.1.0 Release](https://github.com/copypasteltd/SIP2IM/releases/tag/v0.1.0) 选择明确标注的正式签名 APK。正式 APK 使用新建的 release 签名密钥，版本为 **0.1.0 / versionCode 4**，文件名为 `SIP2IM-v0.1.0-android.apk`；签名构建和 Lint 已通过。下载摘要使用 `SHA256SUMS`；签名证书 SHA-256 为 `5bc3a78318492ee883f7175d41cff65e62082403a202413cdbffe76676c5845d`，并记录在同一发布的 `release-apk.json`。QA 使用独立安装，不替换正常运行的旧 debug 应用。不要把开发构建或 `debug` APK 当作正式升级包。

升级已有手机前先核对签名：同包名应用只有在签名兼容时才能直接升级；使用新 release 密钥签名的 APK 不能覆盖原 debug 签名安装。若系统报签名不兼容，**停止安装并保留现有应用数据**，不要卸载、清除存储或删除正常手机中的绑定和队列。先备份并核对旧服务器、设备身份和进行中任务，再由维护者给出受控迁移 / 重绑步骤。新签名不能自动继承旧绑定。全新设备可在确认 APK 来源后手动安装，再按[设备绑定步骤](QUICKSTART.md#简体中文)操作。

**QQ / Telegram：** 首发二进制提供 Core 与 Web，平台后端需要在原生 Linux 上独立安装、配置和运行，不能只在网页填账号就视为插件已安装。Python、ntgcalls、QQ 客户端、NapCat、Koishi 等独立平台组件不随服务器成品捆绑；各组件许可证与安装要求分别适用，不承诺一键包含。NapCat 如需使用，由使用者自行安装上游原版。SIP2IM 自有代码采用 MIT；成品内置 Bun 包含 LGPL 许可的 JavaScriptCore 及其他独立授权运行时组件，其许可文本与重链接说明收录于包内 `DEPENDENCY-LICENSES.txt`、[BUN-LICENSE.md](../tools/release/BUN-LICENSE.md) 等 notices，MIT 不替代这些分发义务。

平台入口在后台「平台渠道」：分别配置 QQ / Telegram、登录并绑定目标用户，根据能力读回决定能否开启短信指令、转发及通知；语音来电默认平台只选一个。Windows 第一版不支持这些适配器的本地 IPC。参见[历史原生部署模板](../deploy/README.md)、[Telegram 适配器说明](../adapters/telegram/README.md)与[QQ 适配器说明](../adapters/qq/README.md)。这些历史说明包含旧的分离 Web、构建或能力描述；首次成品安装以本指南为准，不直接套用历史部署命令。

**SIP / SMPP：** 入口在「接入管理」，用专用接入账号、权限与路由连接；Asterisk 是另行安装的 Linux 服务，SMPP 需显式启用监听。初始化默认关闭两者，不会自动安装 Asterisk 或开放相应端口。协议拓扑和端口见 [SIP / SMPP 方案](20261201SIP-SMPP接口接入适配方案.md)。

### 6. 服务方式与源码模式

先完成上面的手动运行与初始化，再考虑后台运行。必须沿用原账户可访问的**绝对程序路径、绝对数据目录和相同配置**；不要在一个手动 Core 仍在运行时再启动第二个。下方命令对应[Linux 脚本](../tools/release/install-native.sh)和[Windows 脚本](../tools/release/install-native.ps1)。Linux 脚本已通过合成测试，Windows 脚本已通过 PowerShell 语法解析；**尚未在目标系统实际注册 systemd unit 或登录任务**。服务器的 33 项原生检查不覆盖此项。成品包内脚本位于程序旁；示例中的绝对路径均须替换为自己的原路径。

Linux 使用当前账户的 `systemd --user` unit，不是系统级服务。`install` 只注册，不启动、不启用自动启动；它不安装 PostgreSQL：

```sh
bash ./install-native.sh --action install --binary /absolute/path/to/sip2im --data-dir /absolute/path/to/private-data
bash ./install-native.sh --action start
bash ./install-native.sh --action status
bash ./install-native.sh --action stop
bash ./install-native.sh --action remove
```

按需选择动作，不是把五行一次执行；`remove` 会停止并注销 unit，保留程序和数据。安装账户需有可用的 systemd 用户管理器；无人登录或系统启动时运行的策略尚须在目标主机单独核验。

Windows 使用**当前用户登录时启动的计划任务**，不是 Windows Service，也不是无人登录时的开机服务；不要求或保存登录密码。`Install` 注册任务，不立即启动，任务可在该用户下次登录时运行：

```powershell
.\install-native.ps1 -Action Install -Binary "C:\SIP2IM\sip2im.exe" -DataDir "C:\SIP2IM\data"
.\install-native.ps1 -Action Start
.\install-native.ps1 -Action Status
.\install-native.ps1 -Action Stop
.\install-native.ps1 -Action Remove
```

按需选择动作；`Remove` 注销任务并保留程序和数据。Windows `Stop` 是任务停止请求，不应把任务状态当作 Core 已排空的证明；维护前仍要确认进程退出。若本机执行策略阻止脚本，先按组织规则审阅和批准本地脚本，不为安装全局关闭执行策略。

需要源码模式时使用原生 Node.js 22（项目声明 `>=20.19 <23`），先在仓库根目录构建协议、Core 与 Web：

```sh
npm --prefix packages/protocol ci --workspaces=false
npm --prefix packages/protocol run build --workspaces=false
npm --prefix core ci --workspaces=false
npm --prefix web ci --workspaces=false
npm --prefix core run build --workspaces=false
npm --prefix web run build --workspaces=false
node core/dist/serve.js --help
node core/dist/serve.js --self-test
node core/dist/serve.js serve --data-dir ./data --host 127.0.0.1 --port 47860
```

依赖安装需要可访问的已核准 npm 源或完整本地缓存；有完整缓存时可为 `ci` 加 `--offline`。`core/dist/serve.js` 是本轮统一入口，Core 构建清单已包含该入口；不要改用历史 `main.js` 跳过首次安装流程。源码模式依赖仓库中的 Web 产物和迁移目录，不具备成品二进制的自包含性。

### 7. 安装失败、升级、恢复与卸载

| 情况 | 处理方式 |
| --- | --- |
| 数据库连接测试失败 | 核对 PG 是否启动、数据库主机 / 端口、专用角色密码、访问规则与 SSL 模式；测试不会替你创建数据库 |
| 数据库不是空库 | 停止初始化，确认没有选错库；保留现有库，不执行清表或删除。若已提交安装，再按下面阻塞恢复流程处理 |
| 安装正在进行或结果未知 | 只读取原安装状态，检查原服务终端；不要重新提交安装，也不要同时启动第二个 Core |
| 安装中途失败、`blocked` 或启动提示需恢复 | 安装状态会持久保留；重启不会自动抹掉状态。保留整个数据目录和数据库，不删除锁 / started / failed / completed 状态、配置或口令来强行重试 |
| 已安装后数据库不可达或配置无效 | 修复原数据库 / 配置或从备份恢复；这不会重新开放首次安装，也不是重置管理员的入口 |
| 端口已占用 | 先识别原进程；停止不再需要的同项目实例，或为全新安装选另一个端口；已有安装改私有配置后再启动 |

**阻塞恢复：** 先停止相关 Core，核对没有仍在运行的旧进程；制作数据库和完整数据目录的一致备份，保留原安装身份及错误阶段。由维护者在同一数据库核对迁移、安装归属、管理员和配置是否已提交，再决定受控继续或完整恢复。当前没有承诺可用的自动恢复 / 重置 CLI；提出恢复需求时只提供版本、阶段与脱敏错误，不上传口令、密码、会话或业务内容。

**每次升级前：**

1. 下载新版本及校验信息，阅读迁移说明；保留旧二进制。安排维护窗口，停止 Core 和相关适配器，等待退出和在途工作结束。一个数据库始终只运行一个 Core。
2. 用 PostgreSQL 的 `pg_dump` 做完整数据库备份，并私密保存整个数据目录、主配置、平台配置、平台 session 和录音。自定义路径或数据目录外的配置、session、录音也要单独包含。下例要求 `pg_dump` 已在 PATH，角色 / 库名按实际替换，密码在交互提示中输入：

```sh
umask 077
mkdir -p ./backup
pg_dump --host=127.0.0.1 --port=5432 --username=sip2im --dbname=sip2im --format=custom --file=./backup/sip2im-before-upgrade.dump --password
```

Windows PowerShell 可运行同样的 `pg_dump` 参数；若未加入 PATH，使用所安装 PostgreSQL 的 `bin` 目录中的完整程序路径。文件备份包含数据库密码和登录身份，请限制访问、离线保存并验证能在隔离环境恢复。

3. 在旧 Core 已完全退出后替换程序；保留原数据目录及其所有权。先运行新程序的 `--version` 与 `--self-test`，再用原来的绝对 `--data-dir` 启动。普通启动会自动应用待执行迁移，不手动复制或跳过迁移 SQL。
4. 登录核对数据、设备身份与配置；再按原方案启动可选适配器。不要为了试升级而新发短信或重拨结果未知的旧通话。

**回滚：** 数据库迁移后仅换回旧二进制通常不足以恢复。停止新旧所有写入者，把 PostgreSQL 与配置、session、录音等文件恢复到同一个升级前备份点，并使用匹配版本；先演练恢复，不让旧二进制直接连接已经升级的库。

**卸载：** 默认只停止服务并移除程序 / 服务注册，保留数据库和数据目录。删除角色、数据库、录音、平台会话或 Android 应用数据是另外的数据销毁操作；需要核对目标及备份后单独决定。

## English

### Start here

This guide takes a first-time **SIP2IM v0.1.0 binary download** through PostgreSQL preparation, first launch, browser setup and sign-in. Continue with the [quick start](QUICKSTART.md#english) to connect your phone.

> **v0.1.0 verification scope:** Server binaries have each passed **33 checks** on **Windows x64** and native **Ubuntu 22.04 x86_64 / glibc 2.35**. Coverage includes 36 migrations on an empty PostgreSQL database, token and origin checks, same-port handover, setup closure, administrator login, static MIME types, private-file 404 responses, graceful stop and restart after config edits, actual-listener metadata, rejection of mismatched hosts / ports, and encoded SMS routes. These checks used independent databases and did not replace a production installation or database. They do not establish actual systemd / logon-task registration, live SMS, platform-account or two-way-call acceptance. The signed APK build and Lint passed; these do not establish device communication capability.

Download the appropriate **Asset** from [GitHub Release v0.1.0](https://github.com/copypasteltd/SIP2IM/releases/tag/v0.1.0), together with [SHA256SUMS](https://github.com/copypasteltd/SIP2IM/releases/download/v0.1.0/SHA256SUMS) for verification. GitHub’s automatically generated Source code archives require a build.

| Download | Included | You provide |
| --- | --- | --- |
| [sip2im-0.1.0-linux-x64.tar.gz](https://github.com/copypasteltd/SIP2IM/releases/download/v0.1.0/sip2im-0.1.0-linux-x64.tar.gz) | Self-contained Bun `sip2im`, including the Web admin and all database migrations | Native Linux x86_64 / glibc and PostgreSQL 15+; verified on Ubuntu 22.04 / glibc 2.35, with no lower verified minimum |
| [sip2im-0.1.0-windows-x64.zip](https://github.com/copypasteltd/SIP2IM/releases/download/v0.1.0/sip2im-0.1.0-windows-x64.zip) | Self-contained `sip2im.exe`, including the same Web admin and migrations | Native Windows and PostgreSQL 15+ |
| [SIP2IM-v0.1.0-android.apk](https://github.com/copypasteltd/SIP2IM/releases/download/v0.1.0/SIP2IM-v0.1.0-android.apk) | Release-signed phone gateway, 0.1.0 / versionCode 4 | A physical Android device and permissions; signed build and Lint passed |
| [sip2im-0.1.0-web.zip](https://github.com/copypasteltd/SIP2IM/releases/download/v0.1.0/sip2im-0.1.0-web.zip) | Separate Web admin build | Custom static hosting / proxy; unnecessary for normal server-binary use |
| [sip2im-0.1.0-backend-source.tar.gz](https://github.com/copypasteltd/SIP2IM/releases/download/v0.1.0/sip2im-0.1.0-backend-source.tar.gz) | Backend source | Node.js / npm and build dependencies; not an executable, see source mode below |

The binaries need no separate Node.js, Bun, npm or Web server. Linux uses the Bun x64 baseline target; musl / Alpine and other CPU architectures are outside this release. The verified Linux environment is Ubuntu 22.04 x86_64 / glibc 2.35. glibc 2.28 is untested and is not a verified minimum. PostgreSQL is external: neither the executable nor the setup wizard includes or installs it. Use native operating-system tools throughout.

**First Windows release:** Web, Core, external PostgreSQL and direct Android gateway connections are supported. QQ / Telegram local IPC adapters are unsupported on Windows. This Windows release does not support SIP / Asterisk integration. SIP requires a separate native Linux Asterisk service. SMPP listening also requires explicit configuration; setup enables neither listener.

### 1. Prepare PostgreSQL 15+

Create a **dedicated role and dedicated empty database**, owned by that role, with permission to create the application’s tables and indexes. The SIP2IM role does not need superuser status. Do not select another application’s database, an old SIP2IM database or a database containing business objects. The connection test does not create a role, create a database or clear existing objects.

#### Ubuntu / Debian

On the PostgreSQL host:

```sh
sudo apt update
sudo apt install postgresql
sudo systemctl enable --now postgresql
sudo -u postgres psql
```

Inside `psql`, check the server version. If the distribution supplies an older version, use the official [Ubuntu](https://www.postgresql.org/download/linux/ubuntu/) / [Debian](https://www.postgresql.org/download/linux/debian/) instructions to install PostgreSQL 15 or later first.

```sql
SHOW server_version;
CREATE ROLE sip2im LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE;
\password sip2im
CREATE DATABASE sip2im OWNER sip2im;
\q
```

`\password sip2im` prompts for the password twice instead of putting it in a SQL file or shell history. Replace the example database and role name `sip2im` if desired. Test TCP password authentication with the new role:

```sh
psql --host=127.0.0.1 --port=5432 --username=sip2im --dbname=sip2im --password
```

Run `SELECT 1;`, then `\q`. This tests TCP password authentication rather than the local identity used by `sudo -u postgres`. For a separate database host, use its actual address and limit PostgreSQL access rules to the required sources.

#### Windows

Get the native installer from the [official PostgreSQL Windows download page](https://www.postgresql.org/download/windows/) and install version 15 or later. Choose your own PostgreSQL administrator password and note the configured port, usually `5432`. There is no project default database password.

Open the installed **SQL Shell (psql)** and sign in with the server, port, `postgres` administrator and password chosen during installation. Run the same `SHOW server_version;`, `CREATE ROLE`, `\password sip2im` and `CREATE DATABASE` commands above. Open another SQL Shell connection as database `sip2im`, user `sip2im`, using the role’s own password, and run `SELECT 1;`. The database administrator password and SIP2IM role password are separate credentials.

### 2. Download, verify and run

Download the appropriate artifact and checksum information from [Release v0.1.0](https://github.com/copypasteltd/SIP2IM/releases/tag/v0.1.0). Verify SHA-256 and extract it into your application directory. This guide uses the five fixed release asset names. Check downloaded files against the same Release’s `SHA256SUMS`; the two native archives also have individual `.sha256` files.

Linux:

```sh
sha256sum --ignore-missing -c ./SHA256SUMS
tar -xzf ./sip2im-0.1.0-linux-x64.tar.gz
```

Windows PowerShell:

```powershell
Get-Content -LiteralPath .\SHA256SUMS
Get-FileHash .\sip2im-0.1.0-windows-x64.zip -Algorithm SHA256
Expand-Archive -LiteralPath .\sip2im-0.1.0-windows-x64.zip -DestinationPath .\SIP2IM-v0.1.0
```

On Linux, confirm that each downloaded file reports `OK`; `--ignore-missing` skips other assets you did not download. On Windows, compare the calculated hash with that filename’s entry in `SHA256SUMS`. Enter the directory containing `sip2im` / `sip2im.exe`. Run under a dedicated ordinary account in a private directory. On Windows, keep the data on a local disk and restrict the folder’s Security permissions to the running account and necessary administrators.

Linux:

```sh
chmod +x ./sip2im
./sip2im --help
./sip2im --version
./sip2im --self-test
umask 077
./sip2im serve --data-dir ./data --host 127.0.0.1 --port 47860
```

Windows PowerShell:

```powershell
.\sip2im.exe --help
.\sip2im.exe --version
.\sip2im.exe --self-test
.\sip2im.exe serve --data-dir .\data --host 127.0.0.1 --port 47860
```

`--self-test` checks the local runtime and password backend. It does not connect to or initialize PostgreSQL, and does not establish SMS or call capability. Keep the terminal open. Use Ctrl+C to stop a direct launch and wait for the process to exit before starting its replacement.

A relative `--data-dir ./data` is convenient for the first run in a fixed directory. For continued operation use a **stable absolute path**, such as `$HOME/.local/share/sip2im` on Linux or `C:\SIP2IM\data` on Windows, and always select that same directory. Relative paths depend on the working directory; moving the executable or changing the launch directory can select a different empty location. Services must use absolute paths. Do not share one installation state between two Core instances.

### 3. Complete initial setup in your browser

The first launch prints a setup address, normally `http://127.0.0.1:47860/setup`, and the path to a private setup-token file. The token is not added to a public URL. Open a second local terminal as the running account:

Linux:

```sh
cat ./data/setup.token
```

Windows PowerShell:

```powershell
Get-Content -LiteralPath .\data\setup.token
```

Substitute the absolute data path when applicable. `setup.token` is private and created with POSIX mode `0600`. On Windows, check the folder ACL separately; a POSIX mode does not enforce Windows access permissions. Paste the contents only into your own setup page. Keep it out of public screenshots, messages, command-line arguments and source control.

**Remote Linux installation:** keep SIP2IM on `127.0.0.1` and create a local SSH tunnel from your computer:

```sh
ssh -N -L 47860:127.0.0.1:47860 your-user@your-server
```

Use your local browser at the address above and read the remote token through an SSH terminal. Replace `your-user@your-server` with your account and server. Do not expose the initial cleartext HTTP setup directly to the public internet.

Follow the wizard:

1. **Prepare:** choose a language and appearance, then paste the setup token.
2. **Database:** fill the fields below and select **Test database connection**. The test only checks the connection; it creates no database or schema. A successful connection does not prove the database is empty. Retest after changing any connection field.
3. **Administrator & server:** choose your administrator username, enter and confirm a password with **at least 12 characters**, and enter the device-reachable public host. **The bind host and service port come from the setup-status API and are read-only**, reflecting this process’s actual listener. Initial installation retains them for same-port handover. There is no default administrator password.
4. **Review & install:** confirm the correct dedicated empty database and submit once. Installation applies all migrations, creates the first administrator and writes private configuration. Wait for confirmed completion. Handover to Core can briefly disconnect the page; do not resubmit because of it.
5. **Go to sign in:** use the administrator you created, then follow the [quick start](QUICKSTART.md#english).

| Field | Local example / meaning |
| --- | --- |
| Database `host` | `127.0.0.1` means the SIP2IM server, not the computer displaying the browser |
| Database `port` | The actual PostgreSQL port, for example `5432` |
| `database` | Your pre-created dedicated empty database, for example `sip2im` |
| `user` / database password | The dedicated role and its chosen password |
| `sslMode` | `disable`: no database TLS; `require`: require TLS without certificate verification; `verify-full`: verify certificate and hostname |
| `publicHost` | A device-reachable DNS name or IP, without protocol, path or port, for example `192.168.1.20` |
| `bindHost` | The current setup listener, read-only; default `127.0.0.1` is local only. Adjust it after setup as below |
| Service port | The actual listener port, read-only; default `47860`, separate from the PostgreSQL port |

An isolated same-host database can use `sslMode=disable`. For a remote database, use its required TLS configuration. `verify-full` requires a certificate trusted by the host and a matching hostname; setup does not install a CA for you. This setting affects PostgreSQL only and does not enable TLS for Web, device HTTP, SIP or SMPP.

Setup references: [Prepare](media/install/setup-welcome-light.png) · [Database](media/install/setup-database-light.png) · [Administrator and server](media/install/setup-admin-light.png) · [Review](media/install/setup-review-dark.png) · [Mobile layout](media/install/setup-welcome-mobile.png). These captures use synthetic installation details, not your token or database.

### 4. Make the server reachable from your phone

The default loopback binding is suitable for initial setup, but phones cannot reach it. Stop Core, back up private `data/config.toml`, and adjust its `[server]` section. For a server at `192.168.1.20` on a trusted LAN:

```toml
[server]
host = "0.0.0.0"
port = 47860
public_host = "192.168.1.20"
```

The wizard’s `bindHost` maps to `host`; `publicHost` maps to `public_host`. `0.0.0.0` is a listening address for all IPv4 interfaces, not an address for the phone to open. The phone uses `http://192.168.1.20:47860`. If `[access].host` still contains the old address, review it when preparing explicit SIP / SMPP access. Preserve the database and other configuration, then restart with the same absolute data directory. Normal post-install configuration edits have been verified on both native systems. Restart does not reopen setup and requires no deletion or rewriting of installation-state files.

**An existing installation uses the configured host and port.** `--host` / `--port` primarily select the initial setup listener; changing launch flags alone does not update existing configuration. Allow only the necessary trusted device subnet / VPN sources through the host firewall and preserve WebSocket connectivity.

Android currently binds over cleartext HTTP / WebSocket. The project’s transport decisions are recorded in [D16 and related decisions](20261130冲突解决文档.md#8-补充决议2026-12-01-sip--smpp-接入). Use a trusted LAN / VPN. Successful setup is not approval to expose management, device, SIP or SMPP ports directly to the public internet.

### 5. Signed APK and optional platform components

**Android:** select an explicitly signed release APK from [Release v0.1.0](https://github.com/copypasteltd/SIP2IM/releases/tag/v0.1.0). The APK uses a new release signing key, version **0.1.0 / versionCode 4**, and filename `SIP2IM-v0.1.0-android.apk`. The signed build and Lint passed. Verify download bytes with `SHA256SUMS`; its certificate SHA-256 is `5bc3a78318492ee883f7175d41cff65e62082403a202413cdbffe76676c5845d`, also recorded in the same release’s `release-apk.json`. QA uses a separate installation and does not replace the working debug-signed App. A development or debug APK is not a release upgrade.

Before upgrading an existing phone, check signing compatibility. A new release key cannot overwrite an installation signed with a debug key, even with the same package name. If Android reports an incompatible signature, **stop and preserve the existing app data**. Do not uninstall, clear storage or delete the phone’s normal binding and queues. Back up and reconcile the old server, device identity and active tasks before following a maintainer-provided migration / rebinding procedure. A new signature does not inherit the old binding automatically. A fresh device can install the verified APK manually, then follow the [binding steps](QUICKSTART.md#english).

**QQ / Telegram:** install and run platform backends separately on native Linux before configuring accounts in **Platform channels**. Entering account details in Web does not install a plugin. Python, ntgcalls, the QQ client, NapCat, Koishi and other separate platform backends are not bundled with the server binary. Each component has its own installation and license terms; no bundled one-click platform stack is promised. If needed, install the original upstream NapCat separately. SIP2IM’s own code uses MIT; the included Bun runtime contains LGPL-licensed JavaScriptCore and other separately licensed libraries. Their texts and relinking guidance are collected in the package’s `DEPENDENCY-LICENSES.txt`, [BUN-LICENSE.md](../tools/release/BUN-LICENSE.md) and related notices; MIT does not replace those distribution obligations.

Configure each platform, sign in and pair the intended user, then use the capability readback before enabling SMS commands, forwarding or notifications. Select only one default inbound voice platform. The first Windows release does not support these adapters’ local IPC. See the [historical native deployment templates](../deploy/README.md), [Telegram adapter notes](../adapters/telegram/README.md) and [QQ adapter notes](../adapters/qq/README.md). These historical guides contain older separate-Web / build / capability descriptions. Use this guide for the first binary installation instead of applying historical deployment commands directly.

**SIP / SMPP:** use **Access** to configure dedicated accounts, permissions and routing. Asterisk is a separate Linux service and SMPP requires an explicit listener configuration. Both are off after initialization; setup does not install Asterisk or open their ports. See the [SIP / SMPP plan](20261201SIP-SMPP接口接入适配方案.md) for topology and ports.

### 6. Services and source mode

Complete the manual launch and setup before registering background operation. Use **absolute executable and data paths**, the same configuration and the account that can access them. Stop a manual Core before starting another instance. The commands below match the [Linux helper](../tools/release/install-native.sh) and [Windows helper](../tools/release/install-native.ps1). The Linux helper passed synthetic tests and the Windows helper passed PowerShell parsing, but **neither actual systemd-unit nor logon-task registration has been performed on a target system**. The 33 native server checks do not cover registration. The package places helpers beside the executable. Replace the example absolute paths with your original paths.

Linux registers a current-user `systemd --user` unit, not a system-wide service. `install` registers only; it neither starts nor enables automatic startup and does not install PostgreSQL:

```sh
bash ./install-native.sh --action install --binary /absolute/path/to/sip2im --data-dir /absolute/path/to/private-data
bash ./install-native.sh --action start
bash ./install-native.sh --action status
bash ./install-native.sh --action stop
bash ./install-native.sh --action remove
```

Select the action you need rather than running all five lines in sequence. `remove` stops and unregisters the unit while retaining program files and data. A working systemd user manager is required; unattended or boot-time behavior requires separate verification on the target host.

Windows registers a **current-user logon task**, not a Windows Service or an unattended boot service. It requests and stores no login password. `Install` registers without starting immediately; the task may run at that user’s next logon:

```powershell
.\install-native.ps1 -Action Install -Binary "C:\SIP2IM\sip2im.exe" -DataDir "C:\SIP2IM\data"
.\install-native.ps1 -Action Start
.\install-native.ps1 -Action Status
.\install-native.ps1 -Action Stop
.\install-native.ps1 -Action Remove
```

Select the action you need. `Remove` unregisters the task while retaining program files and data. Windows `Stop` requests task termination; its status is not proof of graceful Core draining, so confirm process exit before maintenance. If local execution policy blocks the script, review and approve it according to your organization’s policy rather than disabling execution policy globally.

For source mode, use native Node.js 22; the declared range is `>=20.19 <23`. From the repository root, build protocol, Core and Web:

```sh
npm --prefix packages/protocol ci --workspaces=false
npm --prefix packages/protocol run build --workspaces=false
npm --prefix core ci --workspaces=false
npm --prefix web ci --workspaces=false
npm --prefix core run build --workspaces=false
npm --prefix web run build --workspaces=false
node core/dist/serve.js --help
node core/dist/serve.js --self-test
node core/dist/serve.js serve --data-dir ./data --host 127.0.0.1 --port 47860
```

Dependency installation needs an approved reachable npm registry or a complete local cache; add `--offline` to `ci` when using a complete cache. `core/dist/serve.js` is the new unified entry point and is included in the Core build. Do not bypass initial setup with the historical `main.js` entry. Source mode uses the repository’s Web build and migration files and is not self-contained like the binary.

### 7. Failure, upgrade, recovery and removal

| Situation | Action |
| --- | --- |
| Database test fails | Check PostgreSQL service, host / port, role password, access rules and SSL mode. The test will not create a missing database |
| Database is not empty | Stop and verify the selected database. Preserve its objects. If installation has already been submitted, use the blocked-recovery procedure below |
| Installation running or result unknown | Read the original installation status and inspect its server terminal. Do not resubmit or start a second Core |
| Interrupted installation, `blocked`, or recovery-required startup | State persists across restarts. Preserve the full data directory and database; do not delete lock / started / failed / completed state, config or token to force a retry |
| Database unavailable or invalid configuration after installation | Repair the original database / config or restore a backup. This does not reopen initial setup or reset an administrator |
| Port already in use | Identify the old process first. Stop an unneeded instance of this project, or choose another port for a fresh installation. Existing installations use their private configuration |

**Blocked recovery:** stop the relevant Core and verify that the old process is no longer running. Make consistent backups of the database and full data directory, preserving the original installation identity and failure stage. A maintainer must inspect database ownership, migrations, administrator creation and config commits before deciding to continue under controlled recovery or restore the full backup. No automatic recovery / reset CLI is currently promised. Include only version, stage and redacted errors in a recovery request; do not upload tokens, passwords, sessions or business content.

**Before every upgrade:**

1. Download and verify the new release, read its migration notes, and keep the old binary. Plan a maintenance window, stop Core and relevant adapters, and wait for exit and in-flight work to finish. Run only one Core per database.
2. Use PostgreSQL `pg_dump` for a full database backup. Privately preserve the entire data directory, main and platform configuration, platform sessions and recordings, including any configured paths outside the data directory. This example requires `pg_dump` on PATH; substitute the actual database and role, and enter the password at its prompt:

```sh
umask 077
mkdir -p ./backup
pg_dump --host=127.0.0.1 --port=5432 --username=sip2im --dbname=sip2im --format=custom --file=./backup/sip2im-before-upgrade.dump --password
```

On Windows PowerShell, use the same `pg_dump` arguments, or invoke the installed PostgreSQL `bin` executable by its full path if it is not on PATH. File backups contain database passwords and account identities. Restrict access, keep them privately offline and verify restoration in an isolated environment.

3. After the old Core has fully exited, replace the program while preserving data and ownership. Run the new `--version` and `--self-test`, then start with the original absolute `--data-dir`. Startup automatically applies pending migrations; do not copy or skip migration SQL manually.
4. Sign in and check data, device identity and configuration before restarting optional adapters. Do not send new SMS or redial an unknown call as an upgrade check.

**Rollback:** replacing only the binary is insufficient after a database migration. Stop all old and new writers and restore PostgreSQL, configuration, sessions and recordings to the same pre-upgrade backup point with the matching application version. Rehearse restoration; do not attach an old binary directly to an upgraded database.

**Removal:** stop the service and remove the program / service registration while retaining the database and data directory by default. Dropping roles or databases, deleting recordings or platform sessions, or clearing Android app data is a separate data-destruction decision requiring verified targets and backups.
