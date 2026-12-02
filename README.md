<p align="center"><img src="docs/media/brand/sip2im-logo.png" width="200" alt="SIP2IM"></p>

# SIP2IM · 安卓短信与电话网关

[简体中文](#简体中文) · [English](#english)

![系统总览：管理员、Android 网关、Core、PostgreSQL 与 QQ / Telegram 适配器](docs/diagrams/architecture.png)

## 简体中文

把一台插着 SIM 卡的 Android 手机变成自己掌控的**短信与电话网关**：在网页后台收发短信；手机收到的短信自动转发到你的 QQ 或 Telegram；在 QQ / Telegram 里发一句指令就能让手机代发短信或拨号；有人打进手机时，先在 QQ / Telegram 上呼叫你，你接听后才接通，再把双方声音互相转发。外部系统还可以通过标准的 **SMPP v3.4** 与 **SIP（RFC 3261）** 接口收发短信、拨打和接听电话。项目不依赖任何外接硬件。

> 项目决议见 [20261130 冲突解决文档](docs/20261130冲突解决文档.md)，当前迭代的计划、进度与风险见 [20261130 迭代目录](docs/20261130迭代/00-索引.md)。下文的“状态”以 [进度台账](docs/20261130迭代/08-进度变更控制与风险.md) 为准。

**目录**：[当前状态](#当前状态) · [功能一览](#功能一览) · [系统架构](#系统架构) · [部署拓扑](#部署拓扑) · [核心流程](#核心流程) · [记录与隐私](#记录与隐私) · [快速开始](#快速开始) · [管理后台](#管理后台) · [手机准备](#手机准备android--miui--hyperos) · [QQ 与 Telegram 指令](#qq-与-telegram-指令) · [SIP 与 SMPP 接入](#sip-与-smpp-接入) · [常见问题](#常见问题) · [路线图](#路线图) · [目录结构](#目录结构) · [开发与测试](#开发与测试) · [文档导航](#文档导航)

### 当前状态

截至 2026-12-01 的情况：

| 方面 | 状态 |
| --- | --- |
| 部署 | 服务器上已经运行 Core、Web、PostgreSQL 和两个平台适配器，对外入口为 `sip.mwm.mom`（Cloudflare 反代）；网关手机已绑定并在线 |
| 短信接收 | 已验证：手机收到的短信能进入后台，并转发到已配对的 QQ |
| 短信发送 | 代码与设备权限都已就绪；真实发送待用户确认 MIUI / HyperOS 是否还会逐条弹窗 |
| QQ | 文字（配对、指令、转发）与语音代码已上线；桥接账号当前被 QQ 风控（错误码 168），需要在手机 QQ 上恢复后再登录 |
| Telegram | 文字与语音代码已上线；尚未在后台配置账号 |
| 真实通话 | 来电桥接与外呼的代码已完成；按 D12，每次对外拨号都需用户单独批准，体系测试（S1–S7）尚未执行 |
| SIP 接入 | 已上线：经 FRP（JP01）对外开放在 `sip-core.mwm.mom:47880`。2026-12-01 用户用 MicroSIP 3.23.6 实测注册、经网关拨打手机号码，双方都能听到。蜂窝来电转 SIP 的代码已完成，尚未实测。支持范围见 [SIP 与 SMPP 接入](#sip-与-smpp-接入) |
| SMPP 接入 | 已上线：`sip-core.mwm.mom:47870`。已用 node-smpp 做互通测试，并经公网实测绑定与鉴权；尚未发送真实短信 |

### 功能一览

```mermaid
mindmap
  root((SIP2IM))
    短信
      后台收发与会话
      每张 SIM 按序发送并限速
      收信转发到 QQ / Telegram
      私聊指令代发
      结果未知不重发
    通话
      来电：平台用户接听后才接通
      外呼：先呼你，再拨出
      20 ms PCM 双向桥接
      语音平台二选一
    平台
      QQ：NapCat + KoishiRTC
      Telegram：Telethon + NTgCalls
      后台配置账号与扫码登录
      心跳、掉线原因与提醒条
    设备
      v2 绑定码与二维码
      Shizuku 自动补授权限
      SIM 与能力探测
    运维
      只保留五类记录
      服务不写日志
      用户级 systemd 自动重启
```

| 模块 | 能力 | 边界 |
| --- | --- | --- |
| 短信 | 后台收发与会话；每张 SIM 按顺序发送并限速；收到的短信转发给已配对的 QQ / Telegram 用户；配对用户可在私聊中用指令让手机代发，并收到最终结果 | 结果不明时一律不重发，避免重复短信；只有开启投递报告才显示“已送达” |
| 通话 | 来电时先在语音平台呼叫配对用户，对方真正接听后才接起蜂窝电话；外呼时先呼叫用户，接听后再用默认 SIM 拨出；双方声音以 20 ms PCM 帧互相转发 | 一次只处理一通电话；平台不可用时不接管，来电照常在手机上响；紧急号码不会拨出 |
| QQ | NapCat（OneBot）收发私聊；KoishiRTC 桥接 QQ 语音；后台扫码登录、刷新二维码；心跳每 10 秒检查在线状态，掉线或被拒绝登录时显示 QQ 给出的原因 | QQ 账号可能被风控；建议用专用小号并固定登录在一台手机上 |
| Telegram | Telethon 收发私聊；NTgCalls 私聊语音；后台填写 API ID / Hash 与手机号后登录 | 需要专用账号；会话文件保存在服务器 `secrets/` 中 |
| 设备 | 绑定码与二维码绑定；前台服务常驻；Shizuku 每 5 分钟检查并只补缺失的权限与系统开关；SIM、短信与通话能力探测 | 设备重启后需手动启动 Shizuku（D14） |
| 后台 | 设备、短信、通话记录、平台通道、平台账号配置、设置；每页顶部显示平台掉线提醒 | 单库单 Core，不是多副本架构 |
| 对外接入 | SMPP v3.4 短信中心（发送、长短信、定时、查询、撤回、替换、收信与回执推送）；SIP 注册、经网关拨打手机号码、蜂窝来电转 SIP、按键、SIP MESSAGE 收发短信；多账号、分项权限、可选 IP 白名单（仅 SMPP）；全部调用记录；可选通话录音并在后台管理 | 不加密（D16）；每台手机同一时间一通电话；语音为 8 kHz 窄带；详见 [SIP 与 SMPP 接入](#sip-与-smpp-接入) |

### 系统架构

管理员通过 Cloudflare 访问服务器上的 nginx，nginx 把 `/api` 与 `/ws` 转给 Core。Android 网关通过同一入口的 `/ws/device` 上报状态与事件，并在通话时通过 `/ws/media` 传输音频。Core 把业务记录保存在 PostgreSQL 中，并通过本地 IPC 指挥 QQ 与 Telegram 两个适配器。

- 交互版：[docs/diagrams/architecture.html](docs/diagrams/architecture.html)（下载后用浏览器打开，可缩放、查看路径与源码位置）
- 图源：[architecture.archify.json](docs/diagrams/architecture.archify.json)

### 部署拓扑

服务器上的每个组件都是 `~/sip2im` 下的一个用户级 systemd 服务。除 nginx 外全部只监听 127.0.0.1，服务全部设为 `Restart=always` 与 `LogLevelMax=emerg`。

![部署拓扑：服务器上的 sip2im 用户级服务、端口与外部平台](docs/diagrams/deployment.png)

| 服务 | 作用 | 端口 |
| --- | --- | --- |
| `sip2im-postgres` | 数据库 | 127.0.0.1:47861 |
| `sip2im-core` | 管理 API、设备会话、任务调度、通话编排 | 127.0.0.1:47862 |
| `sip2im-web` | nginx：静态后台 + 反代 | 47863（局域网） |
| `sip2im-napcat` | 官方 Linux QQ 3.2.35 + NapCat + KoishiRTC 桥 | 47864 WebUI · 47865 OneBot · 47867 语音桥 |
| `sip2im-adapter-qq` | QQ 适配器 | 47866 事件 |
| `sip2im-qq-avhost` · `sip2im-qq-pulse` | QQ 语音的 AVSDK 宿主与私有 PulseAudio | 47868 |
| `sip2im-adapter-telegram` | Telegram 适配器 | 本地 IPC |
| `sip2im-qq-logclean.timer` | 每 5 分钟删除 QQ 自带的诊断日志 | — |
| `sip2im-asterisk` | Asterisk 18.10：对外 SIP 接入（ARI、AMI 仅本机） | 47880 SIP（UDP+TCP）· 47900–47939 RTP · 47881 ARI · 47883 AMI |
| （Core 内） | SMPP v3.4 服务端；与 Asterisk 交换通话音频 | 47870（TCP）· 127.0.0.1:47882（UDP） |
| `sip2im-frpc` | frpc 0.72.0：把 SMPP、SIP、RTP 端口经 JP01 的 frps 同号转发到公网 | 出站连接 |

可在 draw.io 中编辑的图源：[deployment.drawio](docs/diagrams/deployment.drawio)。

### 核心流程

#### QQ / Telegram 私聊发短信

```mermaid
flowchart LR
    A["配对用户私聊：<br/>短信 13800000000 你好"] --> B{"是已配对用户?"}
    B -- 否 --> X["忽略（配对码除外）"]
    B -- 是 --> C{"能识别的指令?"}
    C -- 否 --> H["回复可用指令"]
    C -- 是 --> D{"号码有效、SIM 可用?"}
    D -- 否 --> R["回复：未获受理及原因"]
    D -- 是 --> E["Core 建立短信任务<br/>回复：已排队"]
    E --> F["设备在线后下发到手机"]
    F --> G{"手机回报结果"}
    G -- 已发出 / 已送达 --> OK["回复：短信已发出"]
    G -- 失败 --> NG["回复：失败原因，未重发"]
    G -- 不明 --> UK["回复：结果未知，未重发"]
```

#### 短信任务状态

![短信任务状态：已排队、已下发、设备已受理、已发出、已送达，以及失败与结果未知](docs/diagrams/sms-task.png)

交互版：[sms-task.html](docs/diagrams/sms-task.html) · 图源：[sms-task.archify.json](docs/diagrams/sms-task.archify.json)

#### 来电桥接

![来电桥接时序：蜂窝来电先呼叫平台用户，接听后才接通并双向转发音频](docs/diagrams/inbound-call.png)

交互版：[inbound-call.html](docs/diagrams/inbound-call.html) · 图源：[inbound-call.archify.json](docs/diagrams/inbound-call.archify.json)

#### 外呼

```mermaid
sequenceDiagram
    autonumber
    actor U as 配对用户（QQ / TG）
    participant A as 语音适配器
    participant C as Core
    participant P as Android 网关
    participant T as 被叫号码
    U->>A: 私聊“拨打 13800000000”
    A->>C: 平台消息
    C->>A: call.dial（先呼叫用户，30 秒）
    A->>U: 平台来电
    U-->>A: 接听
    A-->>C: call.state connected
    C->>P: call.dial（默认设备、默认 SIM）
    P->>T: 蜂窝外呼（回铃音经桥接传给用户）
    T-->>P: 接听
    P-->>C: call.state active
    C-)A: 20 ms PCM 双向转发
    Note over U,T: 任一方挂断，Core 结束另一方
```

### 记录与隐私

按决议 D03 / D08，系统**只保留五类记录**：来电记录、去电记录、通话记录、收信记录、发信记录。操作审计、告警历史、配对历史、平台消息存档、通知投递台账等一律不保留：Core 每 10 秒清理过期的运行状态，服务端不写运行日志，QQ 自带的诊断日志每 5 分钟删除一次。

- 平台账号的机密字段（Telegram API Hash 等）只写不读，保存在服务器的 `secrets/` 中（权限 0600）。
- 网关手机目前通过明文 HTTP 接入（已知风险，见 [风险表](docs/20261130迭代/08-进度变更控制与风险.md#3-风险)）；后台建议通过 HTTPS 访问。
- 不要把真实凭据、会话文件、短信正文、号码或二维码提交到仓库。

### 快速开始

#### 先看界面：合成演示

不需要数据库或手机：

```sh
npm --prefix web run build --workspaces=false
node tools/demo/server.mjs
```

打开 [127.0.0.1:41730](http://127.0.0.1:41730/)，用演示账号 `demo / demo` 登录。演示数据全部为合成数据，保存在内存中，重启后恢复初始状态。[演示说明](tools/demo/README.md)

![合成演示：仪表盘（深色主题）](docs/media/admin/dark-dashboard.png)

各页面截图与操作说明见 [管理后台](#管理后台)。

#### 部署到服务器

| 步骤 | 说明 |
| --- | --- |
| 1. 构建 | 依次构建 `packages/protocol`、`core`、`web`（见 [开发与测试](#开发与测试)） |
| 2. 打包与安装 | `npm run release:pack -- --version 0.1.0` 生成归档；安装与服务模板见 [deploy/README.md](deploy/README.md) |
| 3. 配置 | 按 [配置结构](docs/USAGE.md#shared-configuration-example) 编写私有 TOML；运行 `migrate` 与 `admin:create`（见 [CLI](docs/USAGE.md#shared-cli-commands)） |
| 4. QQ 组件 | `deploy/napcat-build.sh` 从源码构建 NapCat，`deploy/qq-setup.sh` 安装官方 QQ、KoishiRTC 与服务单元；网络慢时可使用 HTTP 代理 |
| 5. 运维 | 端口、服务清单、自动重启和日志清理见 [部署与运维](docs/20261130迭代/07-部署与运维.md) |
| 6. 平台账号 | 在后台 **平台通道 → 平台账号配置** 填写；QQ 扫码登录，Telegram 输入验证码 |

> 注意：重新运行 `qq-setup.sh` 会替换 `~/sip2im/qq`，而 NapCat 的配置就保存在这个目录里。

### 管理后台

管理后台采用 [Graphite 设计规范](docs/design/20261201-Graphite设计规范.md)：灰阶界面配一个石灰绿强调色，提供深色、浅色两套主题，默认跟随系统。下面的截图来自合成演示（`tools/demo/screens.mjs` 自动截取），号码与记录均为虚构数据。

#### 界面截图

<details open><summary>展开 / 收起全部截图（深色 · 浅色）</summary>

| 页面 | 深色 | 浅色 |
| --- | --- | --- |
| 登录 | <a href="docs/media/admin/dark-login.png"><img src="docs/media/admin/dark-login.png" width="420" alt="登录 深色"></a> | <a href="docs/media/admin/light-login.png"><img src="docs/media/admin/light-login.png" width="420" alt="登录 浅色"></a> |
| 仪表盘 | <a href="docs/media/admin/dark-dashboard.png"><img src="docs/media/admin/dark-dashboard.png" width="420" alt="仪表盘 深色"></a> | <a href="docs/media/admin/light-dashboard.png"><img src="docs/media/admin/light-dashboard.png" width="420" alt="仪表盘 浅色"></a> |
| 设备列表 | <a href="docs/media/admin/dark-devices.png"><img src="docs/media/admin/dark-devices.png" width="420" alt="设备列表 深色"></a> | <a href="docs/media/admin/light-devices.png"><img src="docs/media/admin/light-devices.png" width="420" alt="设备列表 浅色"></a> |
| 设备详情 | <a href="docs/media/admin/dark-device-detail.png"><img src="docs/media/admin/dark-device-detail.png" width="420" alt="设备详情 深色"></a> | <a href="docs/media/admin/light-device-detail.png"><img src="docs/media/admin/light-device-detail.png" width="420" alt="设备详情 浅色"></a> |
| 短信 | <a href="docs/media/admin/dark-sms.png"><img src="docs/media/admin/dark-sms.png" width="420" alt="短信 深色"></a> | <a href="docs/media/admin/light-sms.png"><img src="docs/media/admin/light-sms.png" width="420" alt="短信 浅色"></a> |
| 短信会话 | <a href="docs/media/admin/dark-sms-thread.png"><img src="docs/media/admin/dark-sms-thread.png" width="420" alt="短信会话 深色"></a> | <a href="docs/media/admin/light-sms-thread.png"><img src="docs/media/admin/light-sms-thread.png" width="420" alt="短信会话 浅色"></a> |
| 通话 | <a href="docs/media/admin/dark-calls.png"><img src="docs/media/admin/dark-calls.png" width="420" alt="通话 深色"></a> | <a href="docs/media/admin/light-calls.png"><img src="docs/media/admin/light-calls.png" width="420" alt="通话 浅色"></a> |
| 平台通道 | <a href="docs/media/admin/dark-channels.png"><img src="docs/media/admin/dark-channels.png" width="420" alt="平台通道 深色"></a> | <a href="docs/media/admin/light-channels.png"><img src="docs/media/admin/light-channels.png" width="420" alt="平台通道 浅色"></a> |
| 接入管理 · 账号 | <a href="docs/media/admin/dark-access-accounts.png"><img src="docs/media/admin/dark-access-accounts.png" width="420" alt="接入管理 · 账号 深色"></a> | <a href="docs/media/admin/light-access-accounts.png"><img src="docs/media/admin/light-access-accounts.png" width="420" alt="接入管理 · 账号 浅色"></a> |
| 接入管理 · 调用记录 | <a href="docs/media/admin/dark-access-records.png"><img src="docs/media/admin/dark-access-records.png" width="420" alt="接入管理 · 调用记录 深色"></a> | <a href="docs/media/admin/light-access-records.png"><img src="docs/media/admin/light-access-records.png" width="420" alt="接入管理 · 调用记录 浅色"></a> |
| 接入管理 · 录音管理 | <a href="docs/media/admin/dark-access-recordings.png"><img src="docs/media/admin/dark-access-recordings.png" width="420" alt="接入管理 · 录音管理 深色"></a> | <a href="docs/media/admin/light-access-recordings.png"><img src="docs/media/admin/light-access-recordings.png" width="420" alt="接入管理 · 录音管理 浅色"></a> |
| 接入管理 · 来电分配 | <a href="docs/media/admin/dark-access-routes.png"><img src="docs/media/admin/dark-access-routes.png" width="420" alt="接入管理 · 来电分配 深色"></a> | <a href="docs/media/admin/light-access-routes.png"><img src="docs/media/admin/light-access-routes.png" width="420" alt="接入管理 · 来电分配 浅色"></a> |
| 接入管理 · 接入信息 | <a href="docs/media/admin/dark-access-info.png"><img src="docs/media/admin/dark-access-info.png" width="420" alt="接入管理 · 接入信息 深色"></a> | <a href="docs/media/admin/light-access-info.png"><img src="docs/media/admin/light-access-info.png" width="420" alt="接入管理 · 接入信息 浅色"></a> |
| 告警 | <a href="docs/media/admin/dark-alerts.png"><img src="docs/media/admin/dark-alerts.png" width="420" alt="告警 深色"></a> | <a href="docs/media/admin/light-alerts.png"><img src="docs/media/admin/light-alerts.png" width="420" alt="告警 浅色"></a> |
| 设置 | <a href="docs/media/admin/dark-settings.png"><img src="docs/media/admin/dark-settings.png" width="420" alt="设置 深色"></a> | <a href="docs/media/admin/light-settings.png"><img src="docs/media/admin/light-settings.png" width="420" alt="设置 浅色"></a> |
| 命令面板 Ctrl K | <a href="docs/media/admin/dark-palette.png"><img src="docs/media/admin/dark-palette.png" width="420" alt="命令面板 Ctrl K 深色"></a> | <a href="docs/media/admin/light-palette.png"><img src="docs/media/admin/light-palette.png" width="420" alt="命令面板 Ctrl K 浅色"></a> |

</details>

#### 手机浏览器

宽度不超过 860px 时，侧栏收进顶部的“导航”菜单，账号、主题和退出也在这个菜单里；顶栏只保留页面标题、搜索、实时连接状态、语言和“发送短信”按钮；指标卡改为两列，表格可左右滑动，输入框放大到 16px，避免 iPhone 自动缩放。下图依次为：登录、仪表盘、导航菜单、短信、接入管理、设置、设备详情。

<a href="docs/media/admin/mobile-light-login.png"><img src="docs/media/admin/mobile-light-login.png" width="180" alt="手机 登录"></a> <a href="docs/media/admin/mobile-light-dashboard.png"><img src="docs/media/admin/mobile-light-dashboard.png" width="180" alt="手机 仪表盘"></a> <a href="docs/media/admin/mobile-light-navigation.png"><img src="docs/media/admin/mobile-light-navigation.png" width="180" alt="手机 导航菜单"></a> <a href="docs/media/admin/mobile-dark-sms.png"><img src="docs/media/admin/mobile-dark-sms.png" width="180" alt="手机 短信"></a> <a href="docs/media/admin/mobile-dark-access.png"><img src="docs/media/admin/mobile-dark-access.png" width="180" alt="手机 接入管理"></a> <a href="docs/media/admin/mobile-dark-settings.png"><img src="docs/media/admin/mobile-dark-settings.png" width="180" alt="手机 设置"></a> <a href="docs/media/admin/mobile-light-device-detail.png"><img src="docs/media/admin/mobile-light-device-detail.png" width="180" alt="手机 设备详情"></a>

#### 俄语界面

后台支持简体中文、繁體中文（香港）、English、Русский 四种界面语言。俄语界面示例（仪表盘、平台通道、设置）：

<a href="docs/media/admin/ru-dark-dashboard.png"><img src="docs/media/admin/ru-dark-dashboard.png" width="280" alt="Русский dashboard"></a> <a href="docs/media/admin/ru-dark-channels.png"><img src="docs/media/admin/ru-dark-channels.png" width="280" alt="Русский channels"></a> <a href="docs/media/admin/ru-dark-settings.png"><img src="docs/media/admin/ru-dark-settings.png" width="280" alt="Русский settings"></a>

#### 标志

产品与应用统一命名为 **SIP2IM**，当前标志全面采用用户定稿的 **02 Soft Pillow（饱满软枕圆角）**：粉色电话听筒 → 白色箭头 → 蓝色纸飞机圆牌。App、后台侧栏、登录页、favicon 和本文页首标志全部来自同一张 [透明母版](docs/media/brand/sip2im-soft-pillow-master.png)。原 T13 概念图仅存于 [历史归档](docs/media/brand/archive/T13-original-concept.png)，不再用于当前界面。

图标外侧及底部为真实 Alpha 透明；不再叠加网页圆角裁切。Android 多密度资源由 `python tools/export-android-brand.py` 导出，Web/文档资源由 `python tools/build-brand-assets.py` 导出（加 `--check` 校验）；[Android 母版别名](docs/media/brand/android-soft-pillow-master.png)与通用母版字节一致，附 [启动器遮罩预览](docs/media/brand/android-soft-pillow-preview.png)。Android 自适应图标及 Apple 触控图标按平台规范添加匹配紫色底，通知大图使用彩色标志，小通知图维持系统要求的单色。

#### 通用操作

| 操作 | 方法 |
| --- | --- |
| 登录 | 打开后台地址，输入管理员账号与密码；连续输错会临时锁定并显示倒计时 |
| 切换主题 | 侧栏左下角按钮依次切换 跟随系统 → 浅色 → 深色；或在 **设置 → 主题** 中选择。选择保存在本浏览器 |
| 退出 / 账号 | 侧栏左下角显示当前管理员，旁边是主题与退出按钮（手机上在“导航”菜单里） |
| 切换语言 | 顶栏地球图标旁的语言菜单：简体中文、繁體中文（香港）、English、Русский；也可在 **设置 → 界面** 或登录页切换。登录后的选择会保存到账号 |
| 命令面板 | `Ctrl K`（macOS 为 `⌘ K`）或点击顶栏搜索框：输入页面名称跳转，或执行“发送短信”“切换主题” |
| 快捷键 | 先按 `G` 再按：`D` 仪表盘、`V` 设备、`S` 短信、`C` 通话、`P` 平台通道、`A` 接入管理、`M` 指令记录、`L` 告警、`,` 设置。在输入框里不触发 |
| 连接状态 | 顶栏右侧显示 QQ、Telegram 适配器与实时连接状态；实时连接断开时页面数据标记为“未知”，不会显示过期数字 |
| 修改密码 | **设置 → 修改密码**；修改后所有会话失效 |

#### 各页面操作

| 页面 | 能做什么 | 操作要点 |
| --- | --- | --- |
| 仪表盘 | 告警条；六个指标（设备在线、SIM 就绪、今日短信、今日通话、SIP 注册、SMPP 绑定）；短信与通话趋势；平台通道（QQ、Telegram、SIP、SMPP）；最近短信与最近通话；进行中的通话、未处理告警；设备与能力明细 | 趋势图可切换 24 小时 / 7 天 / 30 天，鼠标悬停看单时段数值；数据每 30–60 秒刷新 |
| 设备 | 设备卡片列表（在线状态、最后心跳、卡槽与号码） | **绑定新设备** 签发绑定码（二维码 + 文本码，有效期内单次使用）；**绑定记录** 查看与撤销；可按名称和连接状态筛选 |
| 设备详情 | 设备信息、心跳观测、SIM 卡、通话开关、暂停与解绑 | 为每张 SIM 填写本机号码并 **保存号码**；**设为默认卡** 决定外呼和短信默认用哪张卡；解绑在页面底部，需二次确认 |
| 短信 | 会话列表与会话内容；新建短信；搜索历史记录 | **新建短信** 选择设备与 SIM、填写号码与内容，下方实时显示字数与分段；任务状态以“已发送 / 发送失败 / 结果未知”显示，结果未知的短信不会自动重发 |
| 通话 | 通话记录与详情（通话腿、事件、结束原因）；浏览器通话 | **浏览器通话** 在管理员浏览器与手机之间建立语音（需设备开启通话功能）；详情页显示每条通话腿的接通与挂断时间 |
| 平台通道 | 顶部选择 **来电平台**；下面 QQ、Telegram 各一张卡片，分三栏：**运行状态**（适配器、登录、配对和各项功能是否可用）、**登录与配对**（登录 / 登出 / 解除配对、配对码）、**设置**（这个平台自己的开关和账号参数） | QQ：在“设置”里打开 **启用 QQ** 并保存，再点“登录”扫码。Telegram：在“设置”里填写 API ID / Hash 和桥接账号数字 ID、打开 **启用 Telegram** 并保存，服务重启约 5 秒后点“登录”输入验证码。**配对码** 发给要接收短信与来电的私聊用户 |
| 接入管理 · 账号 | 管理对外 SIP / SMPP 接入账号 | **新建账号** 后分别 **开通并生成密码**（SMPP、SIP 各一套，密码只显示一次）；**编辑** 设置权限、可用 SIM、默认 SIM、有效期、IP 白名单；**重置密码 / 撤销** 立即生效 |
| 接入管理 · 在线会话 | 当前 SIP 注册与 SMPP 绑定 | 可 **强制下线** 某个会话 |
| 接入管理 · 调用记录 | 所有 SIP / SMPP 调用（连接、认证失败、发送、推送、注册、拨号、挂断） | 按协议、结果、账号、号码、操作筛选；**导出 CSV**；按保留期自动清理 |
| 接入管理 · 录音管理 | 通话录音（WAV，左声道手机侧、右声道 SIP 侧） | **播放 / 下载 / 删除**，可多选批量删除；录音不会自动删除 |
| 接入管理 · 来电分配 | 每张 SIM 的来电转给哪个 SIP 账号 | 选择账号即生效；不分配时来电按平台通道设置处理 |
| 接入管理 · 设置 / 接入信息 | 录音开关、每 SIM 短信排队上限、记录保留天数；对外地址与端口 | 接入信息可直接抄给客户端配置（详见 [SIP 与 SMPP 接入](#sip-与-smpp-接入)） |
| 指令记录 | QQ / Telegram 私聊指令的执行记录 | 用于核对谁在何时让网关发了什么短信或拨了什么号 |
| 告警 | 设备离线、权限缺失、平台不可用等告警 | 按状态筛选，**确认告警**；侧栏显示未处理数量 |
| 设置 | 短信转发与限速；心跳与离线判定；机器人回复语言；默认设备；通话与告警计时；界面语言；主题；修改密码 | 左侧目录可直接跳到分组；每个分组单独 **保存**；与其他管理员同时修改时会提示冲突，不会覆盖对方的更改 |

#### 重新截取截图

```sh
npm --prefix web run build --workspaces=false
node tools/demo/server.mjs                     # 另开一个终端
node tools/demo/screens.mjs "<Chrome 或 Edge 可执行文件路径>"   # 输出到 docs/media/admin/（桌面 32 张 + 俄语 3 张 + 手机 14 张）
```

### 手机准备（Android / MIUI / HyperOS）

网关应用名为 **SIP2IM**，采用方案 2 的大状态环和 Graphite 明暗主题。主导航为 **状态 / 检查 / 设置**：状态页显示服务器与心跳、后台设备名、今日收/发短信及通话数量、SIM 卡和设置入口，并可切换最近通话/短信记录；检查页为环形汇总、三张汇总卡和逐项展开的权限/后台列表；设置可选 **跟随系统 / 浅色 / 深色**，以及 **自动 / 简体中文 / 繁體中文（香港）/ English / Русский**。未绑定时支持 App 内扫码或手输六格码，核对服务器后显式确认。下图为升级后的真实页面，SIM 号码已遮挡；未打开真实短信/通话内容页，记录示例保留为明确标注的历史合成 QA 截图。完整范围、验证和未实测边界见 [App 交付验收](docs/design/20261202-App方案2交付验收.md)。

<img src="docs/media/app/light-status-zh.png" width="200" alt="SIP2IM 网关应用 light-status-zh"> <img src="docs/media/app/dark-status-zh.png" width="200" alt="SIP2IM 网关应用 dark-status-zh"> <img src="docs/media/app/dark-status-ru.png" width="200" alt="SIP2IM 网关应用 dark-status-ru">

| 编号 | App 页面 | 操作 |
| --- | --- | --- |
| A1 | 状态 | 圆环只在服务器接受当前连接握手后显示在线；服务器记录读取失败时统计显示“—”，不将旧数据冒充当前。底部暂停/恢复不等于解绑 |
| A2 | 最近通话 / 短信 | 仅读本设备最近 20 条，短信为 80 字符预览；进行中、未接通与结束时长分别展示。完整历史在后台 |
| A3 | 检查 | 接收与发送短信分开；点击列表行展开说明与授权按钮。未知不计正常，可选号码权限不影响必需检查汇总 |
| A4 | 绑定 | 点扫码框申请相机权限；拒绝可返回手输。扫码只预填，始终保留地址核对和确认，不覆盖有效绑定 |
| A5 | 设置 | 主题与界面语言仅保存在本机；手选语言优先于后台下发。⋮ 菜单含刷新、后台入口、关于和连接详情 |

<details><summary>更多 App 截图（检查为当前实机；绑定/记录为旧图标历史合成示例）</summary>

<img src="docs/media/app/archive/scheme2-before-pillow/light-bind-zh.png" width="200" alt="未绑定手输与扫码"> <img src="docs/media/app/light-checks-zh.png" width="200" alt="权限检查汇总"> <img src="docs/media/app/light-checks-detail-zh.png" width="200" alt="权限检查列表"> <img src="docs/media/app/archive/scheme2-before-pillow/light-calls-zh.png" width="200" alt="最近通话记录"> <img src="docs/media/app/archive/scheme2-before-pillow/light-sms-zh.png" width="200" alt="最近短信记录"> <img src="docs/media/app/dark-settings-ru.png" width="200" alt="俄语设置">

</details>

> 当前交付沿用已部署安装的 Android **debug 签名**，可覆盖升级保留绑定；不是商店发布签名。原生 UI 的 minSdk 为 19，蜂窝通话音频仍要求 Android 13/API33+ 及兼容的设备环境。未在旧机型上实测。

| 项目 | 做法 |
| --- | --- |
| 系统要求 | Android 13 及以上（通话音频截取需要 API 33） |
| Shizuku | 安装并启动 Shizuku，授权给“SIP2IM”。之后网关每 5 分钟自动检查并补齐短信、电话、通知权限，以及伴侣通话、省电白名单和读取 SIM 信息等设置，只补缺失的项 |
| 绑定 | 后台 **设备 → 绑定码** 签发绑定码，手机扫码或手动输入服务器地址与绑定码 |
| 发送短信不弹窗 | 小米系统会对第三方应用发短信逐条弹窗确认。在开发者选项中关闭 **“启用系统优化”**（MIUI 上叫“启用 MIUI 优化”），并在 **手机管家 → 应用管理 → SIP2IM → 权限** 中把短信设为“始终允许” |
| 常驻后台 | 允许自启动、省电策略设为“无限制”；修改应用权限后系统会关闭网关，需要手动重新打开一次 |
| 设备重启后 | 手动启动 Shizuku，再打开网关（D14） |

### QQ 与 Telegram 指令

先在后台 **平台通道** 生成配对码，再用你自己的 QQ / Telegram 私聊桥接账号，发送这串 8 位数字完成配对。之后可以用这些指令：

| 指令 | 作用 |
| --- | --- |
| `短信 号码 内容`（也可写 `发送` / `发短信`） | 用默认 SIM 代发短信；先回复“已排队”，再回复最终结果 |
| `短信 本机号码/对方号码 内容` | 指定用哪张卡发送 |
| `拨打 号码`（也可写 `打电话` / `电话` / `call`） | 先在平台上呼叫你，接听后再用手机拨出并桥接（需把该平台设为语音平台） |
| 其他内容 | 回复可用指令列表 |

手机收到短信时，会以“【短信】来自 号码（设备名）”的形式转发给你；漏接的来电也会提醒。

### SIP 与 SMPP 接入

网关自身就是 SIP 注册服务器和 SMPP 短信中心：软电话、IP 电话机、IP-PBX 或短信平台连到网关，再由网关通过手机的 SIM 卡拨打电话、收发短信。网关不会再向运营商的 SIP 中继注册。

账号在后台 **接入管理 → 账号** 创建，SMPP 与 SIP 凭据分别开通，密码由系统生成且只显示一次。每个账号可单独开关五项权限：发短信、收短信、外呼、接听来电、SIP 短信。还可以限定可用的 SIM 卡，并设置有效期；SMPP 另可设 IP 白名单。手机来电要转到哪个 SIP 账号，在 **接入管理 → 来电分配** 中按 SIM 卡设置。

#### 接入参数

| 项目 | SIP | SMPP |
| --- | --- | --- |
| 地址 | `sip-core.mwm.mom:47880`（服务器与域都填这个） | `sip-core.mwm.mom:47870` |
| 传输 | UDP、TCP；不支持 TLS（D16） | TCP；不支持 TLS（D16） |
| 认证 | Digest（MD5），realm 为 `sip-core.mwm.mom` | `system_id` 最多 15 个字符，密码 8 个字符 |
| 媒体 | RTP，端口 47900–47939；不支持 SRTP | — |
| 编码 | PCMU（G.711 μ-law）、PCMA（G.711 A-law）、G.722；网关以单一编码应答 | GSM 7 位、IA5、Latin-1、UCS-2 |
| 客户端 NAT | 不需要 STUN、ICE 或公网地址；服务器使用 rport、联系地址改写和对称 RTP | 经 PROXY 协议 v1 / v2 取得客户端真实地址 |
| 同一账号 | 最多 5 个注册地址，服务器每 25 秒发 OPTIONS 保活 | 可同时绑定多个连接 |

#### 拨号与响应

| 拨号 | 含义 |
| --- | --- |
| `13800138000`、`+8613800138000`、`008613800138000` | 用账号的默认 SIM 卡拨出；没有默认卡时自动选择可用卡 |
| `1*号码` / `2*号码` | 指定用卡槽 1 / 卡槽 2 拨出 |
| `*43` / `*44` / `*45` | 诊断号码，不拨真实电话：Asterisk 内回声 / 经网关媒体通路回声 / 1 kHz 测试音 |
| 紧急号码（110、112、119、120 等） | 不拨出 |

| SIP 响应 | 何时出现 |
| --- | --- |
| `401` | 认证质询（正常流程） |
| `183` → `200` | 手机开始拨号后先回 183，并把手机听到的回铃音转给客户端；被叫接听后回 200 |
| `403` | 账号停用、过期或没有外呼权限；被叫拒接 |
| `480` | 被叫未接听 |
| `484` | 号码无效或是紧急号码 |
| `486` | 这台手机正在通话，或被叫忙 |
| `503` | 没有可用 SIM 卡、手机离线，或通话音频建立失败 |

蜂窝来电转给 SIP 账号时，网关向该账号已注册的客户端发 INVITE，主叫号码就是来电号码，最多响铃 30 秒。客户端接听后，网关才接起手机来电；未接或拒接时，网关挂断这通来电。

#### SIP 标准支持

| 规范 | 内容 | 支持情况 |
| --- | --- | --- |
| RFC 3261 | REGISTER、INVITE、ACK、BYE、CANCEL、OPTIONS | 支持，UDP 与 TCP |
| RFC 2617 / RFC 7616 | Digest 认证 | 支持 MD5；不支持 SHA-256 |
| RFC 3264 / RFC 4566 | SDP 协商（offer/answer） | 支持，仅音频 |
| RFC 3262 | 可靠临时响应（100rel / PRACK） | 支持 |
| RFC 4028 | 会话定时器 | 支持 |
| RFC 3581 | 对称响应路由（rport） | 支持 |
| RFC 3550 | RTP / RTCP | 支持 |
| RFC 4733 | 按键（telephone-event，即 RFC 2833） | 支持，按键会转到手机通话；也接受 SIP INFO 按键 |
| RFC 3428 | MESSAGE 即时消息 | 支持：客户端发 MESSAGE 即用手机发短信；手机收到的短信以 MESSAGE 推给在线的客户端（需“SIP 短信”权限，客户端离线时不保存） |
| RFC 3326 | Reason 头 | 支持 |
| 呼叫保持（re-INVITE sendonly / inactive） | — | 可以协商，但不播放保持音乐，对方听到的是静音 |
| RFC 3711 SRTP、RFC 5246 / 8446 TLS（SIPS） | 加密 | 不支持（D16） |
| RFC 3515 REFER | 呼叫转接 | 不支持 |
| RFC 6665 SUBSCRIBE / NOTIFY | 在线状态、BLF、语音信箱提示 | 不支持 |
| RFC 8445 ICE、STUN、TURN | NAT 穿越 | 不需要，也不支持 |
| T.38、视频 | 传真、视频通话 | 不支持 |
| 向外注册 | 把网关注册到运营商或其他 PBX | 不适用：网关本身就是注册服务器；PBX 应把网关配置为可注册的中继或分机 |
| IPv6 | — | 不支持 |

#### SMPP v3.4 支持

| 类别 | 支持 |
| --- | --- |
| 绑定 | `bind_transmitter`、`bind_receiver`、`bind_transceiver`、`unbind`、`enquire_link`、`generic_nack`；以 v5.0 绑定的客户端也接受，应答版本为 0x34。不支持 `outbind` |
| 发送 | `submit_sm`、`data_sm`、`submit_multi`（逐个号码返回成败） |
| 管理 | `query_sm`、`cancel_sm`、`replace_sm`（只能处理尚未下发给手机的短信） |
| 推送 | `deliver_sm`：收到的短信、投递回执（`registered_delivery`）；客户端离线时保留 24 小时 |
| 编码 | `data_coding` 0（GSM 7 位）、1（IA5）、3（Latin-1）、8（UCS-2）；二进制短信（2、4）不支持 |
| 长短信 | UDH 8 位与 16 位拼接、SAR TLV、`message_payload`；60 秒内凑齐 |
| 定时与有效期 | `schedule_delivery_time`、`validity_period`，支持绝对与相对时间，最长 30 天 |
| 队列 | 每张 SIM 的接入短信排队上限默认 10 条，后台可调到 1–10000；超出时返回 `ESME_RMSGQFUL` |

#### 互通情况

| 客户端 | 结果 |
| --- | --- |
| MicroSIP 3.23.6（Windows） | 已实测（2026-12-01）：经公网注册，诊断号码，经网关拨打手机号码，双方都能听到 |
| 自研 SIP 测试客户端 | 已实测：注册、认证失败记录、484、MESSAGE 权限拒绝、经网关回声音频内容 |
| node-smpp 0.6 | 已实测：绑定、发送（中文、长短信、定时、群发）、查询、收信与回执推送 |
| Linphone、Fanvil 话机、3CX、FreeSWITCH / FusionPBX、Jasmin、PlaySMS | 按标准应可接入，尚未实测 |

#### 通话音频与已知限制

- 音频经过的环节：SIP 客户端 ⇄ Asterisk（PCMU / PCMA / G.722）⇄ Core（G.711 μ-law，8 kHz）⇄ 网关手机（16 kHz PCM）。整条链路的语音是 8 kHz 窄带，选用 G.722 也不会变成宽带。
- 手机一侧：对方的声音从通话下行采集；你的声音经高通平台的“通话中音乐上行”通道（Telephony Tx）送进通话。因此对方同时会听到网关手机麦克风收到的声音，建议把网关手机放在安静处。
- 每台手机同一时间只有一通电话；不同手机互不影响。
- 可选的通话录音在后台 **接入管理 → 设置** 开关，保存为 WAV（16 kHz 双声道：左声道为手机一侧，右声道为 SIP 一侧），不会自动删除，在 **录音管理** 中播放、下载和删除。
- 所有 SIP / SMPP 调用（连接、认证失败、发送、查询、推送、注册、拨号、挂断）都记录在 **接入管理 → 调用记录**，可导出 CSV，按保留期清理。
- Asterisk 18.10 的两处兼容性处理：不加载 `bridge_simple`（它会丢弃发往 SIP 的声音），转接改由 `bridge_softmix` 完成；网关与 Asterisk 之间使用 μ-law（Asterisk 不接收 slin16 外部媒体）。

### 常见问题

| 现象 | 原因与处理 |
| --- | --- |
| QQ 发了指令没有任何回复 | 桥接账号可能已掉线，后台顶部会显示提醒和原因。若显示 **“QQ 拒绝登录……安全风险（错误码 168）”**，需要在最新版手机 QQ 上按提示恢复账号，再在后台重新扫码 |
| 二维码扫了没反应或已过期 | 点 **“刷新二维码”** 获取新码；扫码后要在手机上点“确认登录” |
| QQ 回复“结果未知，为避免重复未重发” | 手机可能弹出了“是否允许发送短信”的确认框，见上面的 [手机准备](#手机准备android--miui--hyperos) |
| 后台显示无 SIM，或短信能力“不支持” | 小米系统的“读取 SIM 卡信息”开关被关闭；网关会在 5 分钟内自动打开，也可以重新打开网关应用 |
| 收不到短信转发 | 检查后台 **设置** 里的短信转发是否开启、是否已配对；网关会自动补授接收短信权限 |
| 设备离线 | 网关应用被系统关闭了：打开一次“语音网关”；如果手机重启过，先启动 Shizuku |
| SIP 客户端注册失败 | 核对服务器与域是否为 `sip-core.mwm.mom:47880`、账号是否启用、SIP 凭据是否已开通；后台 **调用记录** 会记下认证失败与来源地址 |
| SIP 通话接通但没有声音 | 先拨 `*45` 听测试音，再拨 `*44` 听自己的回声：前者不通说明客户端到服务器的 RTP 被阻断（检查防火墙和 FRP 的 47900–47939/UDP）；后者不通说明网关音频通路有问题。真实通话可开启录音，按左右声道判断是哪一侧没有声音 |
| SIP 拨号返回 403 / 484 / 486 / 503 | 见 [拨号与响应](#拨号与响应) |

更详细的恢复步骤见 [使用与运维手册](docs/USAGE.md) 与 [平台登录恢复](docs/platform-login-recovery.md)。

### 路线图

图中已完成部分的时间取自提交记录；带“预计”的项目是计划估计，不是承诺。

```mermaid
gantt
    title SIP2IM 20261130 迭代
    dateFormat YYYY-MM-DD HH:mm
    axisFormat %m-%d %H:%M
    section I0 基线
        关闭日志 修复编译与探针        :done, i0, 2026-11-30 14:00, 2h
    section I1 记录收敛
        只保留五类记录（迁移 0029-0031） :done, i1, 2026-11-30 16:00, 90m
    section I2 设备接入
        公网二维码与绑定恢复          :done, i2, 2026-11-30 16:30, 60m
        服务器部署上线               :milestone, m1, 2026-11-30 17:20, 0m
    section I3 账号后台
        后台配置平台账号              :done, i3, 2026-11-30 17:00, 40m
    section I4-I6 语音与平台
        Android 伴侣通话与音频桥       :done, i4, 2026-11-30 17:00, 60m
        Telegram 语音与来电编排        :done, i5, after i4, 15m
        外呼与通话记录                :done, i5b, after i5, 10m
        QQ 文字（配对 指令 转发）       :done, i6, 2026-11-30 18:20, 30m
        QQ 语音重新选型与部署          :done, i6v, 2026-11-30 19:15, 4h
        QQ 配对成功                   :milestone, m2, 2026-11-30 23:27, 0m
    section 稳定化
        短信收发与 QQ 可见性修复        :done, st, 2026-12-01 00:00, 210m
    section I7 编排与体系测试（预计）
        恢复 QQ 账号并重新登录         :crit, a1, 2026-12-01 09:00, 1d
        配置 Telegram 账号            :a2, 2026-12-01 09:00, 1d
        真实短信发送确认               :crit, a3, after a1, 4h
        S1-S7 拨号批准与执行           :crit, a4, after a3, 1d
        I7 验收                      :milestone, m3, after a4, 0m
```

**关键路径**：恢复 QQ 账号 → 重新登录 → 真实短信发送确认 → 拨号清单批准 → S1–S7 体系测试。

**风险**：QQ 账号风控会直接卡住关键路径（建议同时配置 Telegram 作为备用语音平台）；手机上行声音依赖高通的“通话中音乐上行”通道，换用其他手机型号时需要重新验证，且会混入网关手机麦克风的声音；经 Cloudflare 或 FRP 中转可能增加通话时延。完整风险表见 [进度、变更控制与风险](docs/20261130迭代/08-进度变更控制与风险.md)。

### 目录结构

| 目录 | 用途 |
| --- | --- |
| [android/](android/) | Kotlin 网关应用：前台服务、绑定、SIM 与短信观察、伴侣 InCallService、Shizuku 用户服务（权限维护与通话音频）、本地 SQLite 队列 |
| [core/](core/) · [core/migrations/](core/migrations/) | Fastify 管理 API、设备会话、短信调度、通话编排、媒体与保留期清理；启动前执行数据库迁移 |
| [web/](web/) | React 管理后台 |
| [packages/protocol/](packages/protocol/) | 共享协议：设备信封、后台 DTO、适配器 IPC 与媒体帧格式 |
| [adapters/qq/](adapters/qq/) | QQ 适配器（Node）：NapCat 登录与消息、KoishiRTC 语音 |
| [adapters/telegram/](adapters/telegram/) | Telegram 适配器（Python）：Telethon 消息与 NTgCalls 语音 |
| [deploy/](deploy/) | 发布、安装脚本，NapCat 构建与 QQ 组件安装，服务模板 |
| [tools/](tools/) | 合成演示、设备模拟器、音频诊断、离线检查与打包 |
| [docs/](docs/) | 需求、设计、迭代计划、使用手册与图表（[docs/diagrams/](docs/diagrams/)） |

### 开发与测试

使用原生工具链：Node.js 22（服务端支持 20.19–22）、Python 3.10+、JDK 17 + Android SDK 35 + Gradle 8.x。不使用 Docker、WSL 或 Android 模拟器。

```sh
npm --prefix packages/protocol run build --workspaces=false
npm --prefix core run build --workspaces=false
npm --prefix web run build --workspaces=false
gradle --offline -p android :app:assembleDebug

npm --prefix core test          # Core（vitest）
npm --prefix web test           # Web（vitest）
node --test adapters/qq/test/   # QQ 适配器
```

已知的既有测试失败及其原因记录在 [测试与验收](docs/20261130迭代/06-测试与验收.md#3-既有失败清单2026-11-30)。真实短信、拨号与部署须按任务授权执行；按 D12，每次对外拨号都需单独批准。提交前请同步双语 [变更记录](CHANGELOG.md)。

### 文档导航

| 目的 | 入口 |
| --- | --- |
| 决议与本轮迭代 | [冲突解决文档](docs/20261130冲突解决文档.md) · [迭代索引](docs/20261130迭代/00-索引.md) · [开发路径](docs/20261130迭代/04-开发路径.md) · [进度台账](docs/20261130迭代/08-进度变更控制与风险.md) |
| SIP / SMPP 对外接入 | 本文 [SIP 与 SMPP 接入](#sip-与-smpp-接入) · [20261201 接入适配方案](docs/20261201SIP-SMPP接口接入适配方案.md)（第 17 节为实施记录） · [部署与运维](docs/20261130迭代/07-部署与运维.md) |
| 使用与运维 | [使用与运维手册](docs/USAGE.md) · [部署与运维](docs/20261130迭代/07-部署与运维.md) · [平台登录恢复](docs/platform-login-recovery.md) |
| 前端设计 | [Graphite 设计规范](docs/design/20261201-Graphite设计规范.md)（明暗双主题，[参考页](docs/design/graphite-preview.html)） |
| 开发 | [仓库接入](AGENTS.md) · [贡献指南](CONTRIBUTING.md) · [实现说明](docs/IMPLEMENTATION.md) · [接口与数据变更](docs/20261130迭代/05-接口与数据变更.md) |
| 测试与发布 | [测试与验收](docs/20261130迭代/06-测试与验收.md) · [发布检查清单](docs/RELEASE-CHECKLIST.md) · [变更记录](CHANGELOG.md) |
| 图表 | [docs/diagrams/](docs/diagrams/)：系统总览、部署拓扑（draw.io）、来电时序、短信状态 |

## English

Turn an Android phone with a SIM card into an **SMS and phone gateway you control**. Send and receive SMS from a web console. Forward incoming SMS to your QQ or Telegram. Send a private command on QQ / Telegram to make the phone send an SMS or place a call. When someone calls the phone, you are rung on QQ / Telegram first; the cellular call is answered only after you pick up, and audio is relayed both ways. External systems can also send and receive SMS and place or answer calls through standard **SMPP v3.4** and **SIP (RFC 3261)** interfaces. No external hardware is needed.

> Decisions are in the [20261130 resolution charter](docs/20261130冲突解决文档.md); the current iteration's plan, progress and risks are in the [20261130 iteration folder](docs/20261130迭代/00-索引.md). The “status” below follows the [progress ledger](docs/20261130迭代/08-进度变更控制与风险.md).

**Contents**: [Status](#status) · [Features](#features) · [Architecture](#architecture) · [Deployment topology](#deployment-topology) · [Core flows](#core-flows) · [Records and privacy](#records-and-privacy) · [Getting started](#getting-started) · [Admin console](#admin-console) · [Phone setup](#phone-setup-android--miui--hyperos) · [QQ and Telegram commands](#qq-and-telegram-commands) · [SIP and SMPP access](#sip-and-smpp-access) · [Troubleshooting](#troubleshooting) · [Roadmap](#roadmap) · [Repository layout](#repository-layout) · [Development and testing](#development-and-testing) · [Documentation map](#documentation-map)

### Status

As of 2026-12-01:

| Area | Status |
| --- | --- |
| Deployment | Core, Web, PostgreSQL and both platform adapters run on the server behind `sip.mwm.mom` (Cloudflare proxy); the gateway phone is bound and online |
| Receiving SMS | Verified: incoming SMS reach the console and are forwarded to the paired QQ user |
| Sending SMS | Code and device permissions are ready; a real send is pending confirmation that MIUI / HyperOS no longer asks for per-message approval |
| QQ | Text (pairing, commands, forwarding) and voice are deployed; the bridge account is currently restricted by QQ risk control (error 168) and must be recovered in mobile QQ before signing in again |
| Telegram | Text and voice are deployed; no account is configured in the console yet |
| Real calls | Inbound bridging and outbound calls are implemented; per D12 every outbound dial needs separate approval, and the system tests (S1–S7) have not run |
| SIP access | Live at `sip-core.mwm.mom:47880`, exposed through FRP (JP01). On 2026-12-01 the user tested registration and a call from MicroSIP 3.23.6 through the gateway to a mobile number; both parties heard each other. Cellular calls to SIP are implemented but not yet tested. See [SIP and SMPP access](#sip-and-smpp-access) |
| SMPP access | Live at `sip-core.mwm.mom:47870`. Interoperability tested with node-smpp; binds and authentication verified over the public address; no real SMS sent yet |

### Features

```mermaid
mindmap
  root((SIP2IM))
    SMS
      Console send and receive
      Ordered, rate-limited per SIM
      Forward to QQ / Telegram
      Send by private command
      Unknown results never resent
    Calls
      Inbound: answered after you pick up
      Outbound: rings you, then dials
      20 ms PCM relay both ways
      One voice platform at a time
    Platforms
      QQ: NapCat + KoishiRTC
      Telegram: Telethon + NTgCalls
      Accounts and QR sign-in in the console
      Heartbeat, offline reasons, banner
    Device
      v2 binding codes and QR
      Shizuku repairs permissions
      SIM and capability probes
    Operations
      Five record kinds only
      No service logs
      User systemd units, auto restart
```

| Module | Capability | Limits |
| --- | --- | --- |
| SMS | Console send/receive and threads; ordered, rate-limited sending per SIM; incoming SMS forwarded to the paired QQ / Telegram user; the paired user can make the phone send an SMS by private command and receives the final result | Unknown outcomes are never resent, to avoid duplicate SMS; “delivered” appears only with delivery reports enabled |
| Calls | Inbound: the paired user is rung on the voice platform and the cellular call is answered only after a real pick-up. Outbound: the user is rung first, then the phone dials with the default SIM. Audio is relayed as 20 ms PCM frames | One call at a time; when the platform is unavailable the call is left to the phone; emergency numbers are never dialed |
| QQ | NapCat (OneBot) private messages; KoishiRTC bridge for QQ voice; QR sign-in and QR refresh in the console; a 10-second heartbeat shows QQ's own reason when the account goes offline or a login is refused | QQ accounts can be restricted by risk control; use a dedicated account that stays signed in on one phone |
| Telegram | Telethon private messages; NTgCalls private voice; sign in after entering API ID / hash and phone number in the console | Use a dedicated account; the session file stays in the server's `secrets/` |
| Device | Binding codes and QR; foreground service; Shizuku checks every 5 minutes and repairs only missing permissions and system switches; SIM, SMS and call capability probes | After a phone reboot, start Shizuku by hand (D14) |
| Console | Devices, SMS, call records, channels, platform accounts and settings; a banner on every page when a platform account is offline | One Core per database; not a multi-replica design |
| External access | SMPP v3.4 message centre (submit, long SMS, scheduling, query, cancel, replace, inbound SMS and receipts); SIP registration, calls through the gateway to mobile numbers, cellular calls to SIP, DTMF, SMS over SIP MESSAGE; multiple accounts, per-feature permissions, optional IP allow list (SMPP only); complete call records; optional call recording managed in the console | Unencrypted (D16); one call per phone at a time; narrowband 8 kHz voice; see [SIP and SMPP access](#sip-and-smpp-access) |

### Architecture

The administrator reaches nginx on the server through Cloudflare; nginx forwards `/api` and `/ws` to Core. The Android gateway reports state and events over `/ws/device` through the same entry and streams call audio over `/ws/media`. Core stores business records in PostgreSQL and drives the QQ and Telegram adapters over local IPC.

The overview image at the top of this page is the same diagram.

- Interactive version: [docs/diagrams/architecture.html](docs/diagrams/architecture.html) (download and open in a browser to zoom, trace paths and see source locations)
- Source: [architecture.archify.json](docs/diagrams/architecture.archify.json)

### Deployment topology

Each server component is a user-level systemd service under `~/sip2im`. Everything except nginx listens on 127.0.0.1, and every unit uses `Restart=always` and `LogLevelMax=emerg`.

![Deployment topology: sip2im user services, ports and external platforms](docs/diagrams/deployment.png)

| Service | Role | Ports |
| --- | --- | --- |
| `sip2im-postgres` | Database | 127.0.0.1:47861 |
| `sip2im-core` | Admin API, device sessions, dispatch, call orchestration | 127.0.0.1:47862 |
| `sip2im-web` | nginx: static console + reverse proxy | 47863 (LAN) |
| `sip2im-napcat` | Official Linux QQ 3.2.35 + NapCat + KoishiRTC bridge | 47864 WebUI · 47865 OneBot · 47867 voice bridge |
| `sip2im-adapter-qq` | QQ adapter | 47866 events |
| `sip2im-qq-avhost` · `sip2im-qq-pulse` | AVSDK host and private PulseAudio for QQ voice | 47868 |
| `sip2im-adapter-telegram` | Telegram adapter | local IPC |
| `sip2im-qq-logclean.timer` | Deletes QQ's own diagnostic logs every 5 minutes | — |
| `sip2im-asterisk` | Asterisk 18.10 for external SIP access (ARI and AMI local only) | 47880 SIP (UDP+TCP) · 47900–47939 RTP · 47881 ARI · 47883 AMI |
| (in Core) | SMPP v3.4 server; exchanges call audio with Asterisk | 47870 (TCP) · 127.0.0.1:47882 (UDP) |
| `sip2im-frpc` | frpc 0.72.0: forwards the SMPP, SIP and RTP ports through the frps on JP01 with identical public ports | outbound only |

Editable draw.io source: [deployment.drawio](docs/diagrams/deployment.drawio).

### Core flows

#### Sending SMS from a QQ / Telegram chat

```mermaid
flowchart LR
    A["Paired user sends:<br/>sms 13800000000 hello"] --> B{"Paired user?"}
    B -- no --> X["Ignored (except pairing codes)"]
    B -- yes --> C{"Known command?"}
    C -- no --> H["Reply with command list"]
    C -- yes --> D{"Valid number, SIM available?"}
    D -- no --> R["Reply: not accepted, with reason"]
    D -- yes --> E["Core creates SMS task<br/>reply: queued"]
    E --> F["Dispatched when the phone is online"]
    F --> G{"Phone reports result"}
    G -- sent / delivered --> OK["Reply: SMS sent"]
    G -- failed --> NG["Reply: failure reason, not resent"]
    G -- unclear --> UK["Reply: outcome unknown, not resent"]
```

#### SMS task states

![SMS task states: queued, dispatched, accepted, sent, delivered, plus failed and unknown](docs/diagrams/sms-task.png)

Interactive: [sms-task.html](docs/diagrams/sms-task.html) · Source: [sms-task.archify.json](docs/diagrams/sms-task.archify.json). Labels are in Chinese; each state also shows its stored name (`queued`, `dispatched`, …).

#### Inbound call bridge

![Inbound call sequence: the platform user is rung first; the cellular call is answered only after pick-up, then audio is relayed](docs/diagrams/inbound-call.png)

Interactive: [inbound-call.html](docs/diagrams/inbound-call.html) · Source: [inbound-call.archify.json](docs/diagrams/inbound-call.archify.json)

#### Outbound call

```mermaid
sequenceDiagram
    autonumber
    actor U as Paired user (QQ / TG)
    participant A as Voice adapter
    participant C as Core
    participant P as Android gateway
    participant T as Callee
    U->>A: "call 13800000000"
    A->>C: platform message
    C->>A: call.dial (ring the user first, 30 s)
    A->>U: platform call
    U-->>A: pick up
    A-->>C: call.state connected
    C->>P: call.dial (default device and SIM)
    P->>T: cellular call (ringback is bridged to the user)
    T-->>P: answer
    P-->>C: call.state active
    C-)A: 20 ms PCM both ways
    Note over U,T: When either side hangs up, Core ends the other
```

### Records and privacy

Per decisions D03 / D08 the system keeps **only five record kinds**: incoming calls, outgoing calls, call records, received SMS and sent SMS. Operation audits, alert history, pairing history, platform message archives and notification ledgers are not kept. Core purges expired runtime state every 10 seconds, services write no runtime logs, and QQ's own diagnostic logs are deleted every 5 minutes.

- Secret platform fields (such as the Telegram API hash) are write-only and stored in the server's `secrets/` (mode 0600).
- The gateway phone currently connects over plain HTTP (a known risk, see the [risk table](docs/20261130迭代/08-进度变更控制与风险.md#3-风险)); use HTTPS for the console.
- Never commit real credentials, session files, SMS bodies, phone numbers or QR codes.

### Getting started

#### See the console: synthetic demo

No database or phone needed:

```sh
npm --prefix web run build --workspaces=false
node tools/demo/server.mjs
```

Open [127.0.0.1:41730](http://127.0.0.1:41730/) and sign in with `demo / demo`. All data is synthetic, kept in memory and reset on restart. [Demo walkthrough](tools/demo/README.md)

#### Deploy to a server

| Step | Notes |
| --- | --- |
| 1. Build | Build `packages/protocol`, then `core` and `web` (see [Development and testing](#development-and-testing)) |
| 2. Package and install | `npm run release:pack -- --version 0.1.0` produces the archive; install steps and unit templates are in [deploy/README.md](deploy/README.md) |
| 3. Configure | Write a private TOML from the [configuration schema](docs/USAGE.md#shared-configuration-example); run `migrate` and `admin:create` (see [CLI](docs/USAGE.md#shared-cli-commands)) |
| 4. QQ components | `deploy/napcat-build.sh` builds NapCat from source; `deploy/qq-setup.sh` installs official QQ, KoishiRTC and the units; an HTTP proxy can be used for slow downloads |
| 5. Operations | Ports, units, auto restart and log cleanup: [deployment and operations](docs/20261130迭代/07-部署与运维.md) |
| 6. Platform accounts | Fill them in under **Channels → Platform accounts**; scan a QR code for QQ, enter the login code for Telegram |

> Note: rerunning `qq-setup.sh` replaces `~/sip2im/qq`, which also holds NapCat's configuration.

### Admin console

The console follows the [Graphite design specification](docs/design/20261201-Graphite设计规范.md) (Chinese): a grayscale interface with a single lime accent, in dark and light themes that follow the system by default. The screenshots come from the synthetic demo (captured by `tools/demo/screens.mjs`); every number and record is fictitious. They show the Simplified Chinese interface; English and Traditional Chinese are available from the language menu.

#### Screenshots

<details open><summary>Show / hide all screenshots (dark · light)</summary>

| Page | Dark | Light |
| --- | --- | --- |
| Sign-in | <a href="docs/media/admin/dark-login.png"><img src="docs/media/admin/dark-login.png" width="420" alt="Sign-in Dark"></a> | <a href="docs/media/admin/light-login.png"><img src="docs/media/admin/light-login.png" width="420" alt="Sign-in Light"></a> |
| Dashboard | <a href="docs/media/admin/dark-dashboard.png"><img src="docs/media/admin/dark-dashboard.png" width="420" alt="Dashboard Dark"></a> | <a href="docs/media/admin/light-dashboard.png"><img src="docs/media/admin/light-dashboard.png" width="420" alt="Dashboard Light"></a> |
| Devices | <a href="docs/media/admin/dark-devices.png"><img src="docs/media/admin/dark-devices.png" width="420" alt="Devices Dark"></a> | <a href="docs/media/admin/light-devices.png"><img src="docs/media/admin/light-devices.png" width="420" alt="Devices Light"></a> |
| Device detail | <a href="docs/media/admin/dark-device-detail.png"><img src="docs/media/admin/dark-device-detail.png" width="420" alt="Device detail Dark"></a> | <a href="docs/media/admin/light-device-detail.png"><img src="docs/media/admin/light-device-detail.png" width="420" alt="Device detail Light"></a> |
| SMS | <a href="docs/media/admin/dark-sms.png"><img src="docs/media/admin/dark-sms.png" width="420" alt="SMS Dark"></a> | <a href="docs/media/admin/light-sms.png"><img src="docs/media/admin/light-sms.png" width="420" alt="SMS Light"></a> |
| SMS thread | <a href="docs/media/admin/dark-sms-thread.png"><img src="docs/media/admin/dark-sms-thread.png" width="420" alt="SMS thread Dark"></a> | <a href="docs/media/admin/light-sms-thread.png"><img src="docs/media/admin/light-sms-thread.png" width="420" alt="SMS thread Light"></a> |
| Calls | <a href="docs/media/admin/dark-calls.png"><img src="docs/media/admin/dark-calls.png" width="420" alt="Calls Dark"></a> | <a href="docs/media/admin/light-calls.png"><img src="docs/media/admin/light-calls.png" width="420" alt="Calls Light"></a> |
| Channels | <a href="docs/media/admin/dark-channels.png"><img src="docs/media/admin/dark-channels.png" width="420" alt="Channels Dark"></a> | <a href="docs/media/admin/light-channels.png"><img src="docs/media/admin/light-channels.png" width="420" alt="Channels Light"></a> |
| Access · accounts | <a href="docs/media/admin/dark-access-accounts.png"><img src="docs/media/admin/dark-access-accounts.png" width="420" alt="Access · accounts Dark"></a> | <a href="docs/media/admin/light-access-accounts.png"><img src="docs/media/admin/light-access-accounts.png" width="420" alt="Access · accounts Light"></a> |
| Access · call records | <a href="docs/media/admin/dark-access-records.png"><img src="docs/media/admin/dark-access-records.png" width="420" alt="Access · call records Dark"></a> | <a href="docs/media/admin/light-access-records.png"><img src="docs/media/admin/light-access-records.png" width="420" alt="Access · call records Light"></a> |
| Access · recordings | <a href="docs/media/admin/dark-access-recordings.png"><img src="docs/media/admin/dark-access-recordings.png" width="420" alt="Access · recordings Dark"></a> | <a href="docs/media/admin/light-access-recordings.png"><img src="docs/media/admin/light-access-recordings.png" width="420" alt="Access · recordings Light"></a> |
| Access · inbound calls | <a href="docs/media/admin/dark-access-routes.png"><img src="docs/media/admin/dark-access-routes.png" width="420" alt="Access · inbound calls Dark"></a> | <a href="docs/media/admin/light-access-routes.png"><img src="docs/media/admin/light-access-routes.png" width="420" alt="Access · inbound calls Light"></a> |
| Access · connection info | <a href="docs/media/admin/dark-access-info.png"><img src="docs/media/admin/dark-access-info.png" width="420" alt="Access · connection info Dark"></a> | <a href="docs/media/admin/light-access-info.png"><img src="docs/media/admin/light-access-info.png" width="420" alt="Access · connection info Light"></a> |
| Alerts | <a href="docs/media/admin/dark-alerts.png"><img src="docs/media/admin/dark-alerts.png" width="420" alt="Alerts Dark"></a> | <a href="docs/media/admin/light-alerts.png"><img src="docs/media/admin/light-alerts.png" width="420" alt="Alerts Light"></a> |
| Settings | <a href="docs/media/admin/dark-settings.png"><img src="docs/media/admin/dark-settings.png" width="420" alt="Settings Dark"></a> | <a href="docs/media/admin/light-settings.png"><img src="docs/media/admin/light-settings.png" width="420" alt="Settings Light"></a> |
| Command palette Ctrl K | <a href="docs/media/admin/dark-palette.png"><img src="docs/media/admin/dark-palette.png" width="420" alt="Command palette Ctrl K Dark"></a> | <a href="docs/media/admin/light-palette.png"><img src="docs/media/admin/light-palette.png" width="420" alt="Command palette Ctrl K Light"></a> |

</details>

#### Phone browsers

At 860 px or narrower the sidebar folds into the "Navigation" menu at the top, which also holds the account, theme and sign-out buttons; the top bar keeps only the page title, search, live connection, language and Send SMS; KPI tiles use two columns, tables scroll sideways, and fields use 16 px text so iPhones do not zoom in. Shown: sign-in, dashboard, navigation menu, SMS, access, settings, device detail.

<a href="docs/media/admin/mobile-light-login.png"><img src="docs/media/admin/mobile-light-login.png" width="180" alt="Phone Sign-in"></a> <a href="docs/media/admin/mobile-light-dashboard.png"><img src="docs/media/admin/mobile-light-dashboard.png" width="180" alt="Phone Dashboard"></a> <a href="docs/media/admin/mobile-light-navigation.png"><img src="docs/media/admin/mobile-light-navigation.png" width="180" alt="Phone Navigation menu"></a> <a href="docs/media/admin/mobile-dark-sms.png"><img src="docs/media/admin/mobile-dark-sms.png" width="180" alt="Phone SMS"></a> <a href="docs/media/admin/mobile-dark-access.png"><img src="docs/media/admin/mobile-dark-access.png" width="180" alt="Phone Access"></a> <a href="docs/media/admin/mobile-dark-settings.png"><img src="docs/media/admin/mobile-dark-settings.png" width="180" alt="Phone Settings"></a> <a href="docs/media/admin/mobile-light-device-detail.png"><img src="docs/media/admin/mobile-light-device-detail.png" width="180" alt="Phone Device detail"></a>

#### Russian interface

The console supports four interface languages: 简体中文, 繁體中文（香港）, English and Русский. Russian examples (dashboard, channels, settings):

<a href="docs/media/admin/ru-dark-dashboard.png"><img src="docs/media/admin/ru-dark-dashboard.png" width="280" alt="Russian dashboard"></a> <a href="docs/media/admin/ru-dark-channels.png"><img src="docs/media/admin/ru-dark-channels.png" width="280" alt="Russian channels"></a> <a href="docs/media/admin/ru-dark-settings.png"><img src="docs/media/admin/ru-dark-settings.png" width="280" alt="Russian settings"></a>

#### Logo

Product and app are both named **SIP2IM**. The approved **02 Soft Pillow** icon is now used throughout: Android, console sidebar, sign-in, favicon and this README share the same [transparent master](docs/media/brand/sip2im-soft-pillow-master.png). The pink handset, white arrow and blue paper-plane badge retain their clay material. The [original T13 concept](docs/media/brand/archive/T13-original-concept.png) is an archive, not a current UI asset.

The exterior including the bottom is real alpha transparency, with no additional CSS corner mask. Reproduce Android assets with `python tools/export-android-brand.py` and Web/document assets with `python tools/build-brand-assets.py` (use `--check` to verify). The [Android master alias](docs/media/brand/android-soft-pillow-master.png) is byte-identical to the shared master; see the [launcher mask preview](docs/media/brand/android-soft-pillow-preview.png). Android adaptive and Apple touch icons use a matching lavender backing where the platform requires it. Notifications use the colour logo as the large icon and retain a monochrome system small icon.

#### Everyday use

| Task | How |
| --- | --- |
| Sign in | Open the console URL and enter the administrator account; repeated failures lock sign-in briefly with a countdown |
| Theme | The button at the bottom left cycles System → Light → Dark; or choose under **Settings → Theme**. The choice is kept in this browser |
| Account / sign out | The bottom of the sidebar shows the administrator with the theme and sign-out buttons (inside the Navigation menu on phones) |
| Language | The language menu next to the globe in the top bar: 简体中文, 繁體中文（香港）, English, Русский; also under **Settings → Interface** and on the sign-in page. After sign-in the choice is saved to the account |
| Command palette | `Ctrl K` (`⌘ K` on macOS) or the search box in the top bar: type a page name to jump, or run "Send SMS" / "Toggle theme" |
| Shortcuts | Press `G` then: `D` dashboard, `V` devices, `S` SMS, `C` calls, `P` channels, `A` access, `M` commands, `L` alerts, `,` settings. Ignored while typing in a field |
| Connection state | The top bar shows the QQ and Telegram adapters and the live connection; while it is down, page data is marked unknown instead of showing stale numbers |
| Change password | **Settings → Change password**; this ends every session |

#### Pages

| Page | What it does | Notes |
| --- | --- | --- |
| Dashboard | Alert strip; six KPIs (devices online, SIMs ready, SMS today, calls today, SIP registered, SMPP bound); SMS and call activity; channels (QQ, Telegram, SIP, SMPP); recent SMS and calls; live calls and open alerts; device and readiness details | The chart switches between 24 h / 7 days / 30 days; hover for a single period; data refreshes every 30–60 s |
| Devices | Device cards (online state, last heartbeat, slots and numbers) | **Bind new device** issues a one-time binding code (QR + text); **Binding records** lists and revokes them; filter by name and connection |
| Device detail | Device facts, heartbeat observations, SIMs, calling switch, pause and unbind | Enter each SIM's number and **Save number**; **Set as default** picks the SIM for outbound calls and SMS; unbinding sits at the bottom and needs confirmation |
| SMS | Threads and messages; new SMS; history search | **New SMS** picks device and SIM, shows characters and segments live; task states are sent / failed / outcome unknown, and unknown outcomes are never resent |
| Calls | Call records and detail (legs, events, end cause); browser calling | **Browser call** connects the administrator's browser with the phone (calling must be enabled on the device) |
| Channels | **Inbound platform** at the top; below it one card each for QQ and Telegram, in three columns: **Status** (adapter, sign-in, pairing and feature readiness), **Sign-in and pairing** (sign in / out, unpair, pairing code) and **Settings** (that platform's own switches and account fields) | QQ: turn on **Enable QQ** under Settings and save, then sign in with Login and scan the QR code. Telegram: enter API ID / hash and the bridge account's numeric ID, turn on **Enable Telegram** and save; after the roughly 5-second restart, sign in with Login and enter the code. **Pairing code** links the private-chat user who receives SMS and calls |
| Access · accounts | External SIP / SMPP accounts | **New account**, then **issue a password** for SMPP and SIP separately (shown once); **Edit** permissions, allowed SIMs, default SIM, expiry, IP allow list; **Reset / revoke** apply immediately |
| Access · sessions | Current SIP registrations and SMPP binds | **Disconnect** a session |
| Access · call records | Every SIP / SMPP operation (connects, authentication failures, submits, pushes, registrations, dials, hang-ups) | Filter by protocol, result, account, number and operation; **Export CSV**; purged by the retention setting |
| Access · recordings | Call recordings (WAV, left = phone side, right = SIP side) | **Play / download / delete**, with multi-select delete; never deleted automatically |
| Access · inbound calls | Which SIP account receives each SIM's inbound calls | Takes effect on selection; unassigned SIMs follow the channel settings |
| Access · settings / connection info | Recording switch, per-SIM SMS queue limit, record retention; public address and ports | Copy connection info straight into a client (see [SIP and SMPP access](#sip-and-smpp-access)) |
| Commands | QQ / Telegram private-chat commands | Shows who asked the gateway to send which SMS or dial which number, and when |
| Alerts | Device offline, missing permissions, platform unavailable and more | Filter by state, **Acknowledge**; the sidebar shows the open count |
| Settings | SMS forwarding and rate limit; heartbeat and offline thresholds; bot reply language; default device; call and alert timers; interface language; theme; password | The index on the left jumps to a group; each group has its own **Save**; concurrent edits by another administrator are reported as conflicts, never overwritten |

#### Recapturing the screenshots

```sh
npm --prefix web run build --workspaces=false
node tools/demo/server.mjs                     # in another terminal
node tools/demo/screens.mjs "<path to Chrome or Edge>"   # writes docs/media/admin/ (32 desktop + 3 Russian + 14 phone)
```

### Phone setup (Android / MIUI / HyperOS)

The **SIP2IM** gateway app implements scheme 2 with a large status ring and Graphite light/dark themes. **Status** shows server/heartbeat, the console device name, today’s SMS-in/out and call counts, SIMs, settings links and the latest call/SMS records. **Checks** has a ring summary, three count tiles and expandable permission/background rows. **Settings** offers **System / Light / Dark** and **Automatic / 简体中文 / 繁體中文（香港）/ English / Русский**. Before binding, scan in the app or enter a six-box code, then explicitly confirm the server. These current physical-device screenshots have private SIM numbers redacted. Binding/history examples are explicitly archived synthetic QA captures from before the pillow icon; real message/call content views were not opened. See [App delivery verification](docs/design/20261202-App方案2交付验收.md) (Chinese) for scope, evidence and untested limits.

<img src="docs/media/app/light-status-zh.png" width="200" alt="SIP2IM gateway app light-status-zh"> <img src="docs/media/app/dark-status-zh.png" width="200" alt="SIP2IM gateway app dark-status-zh"> <img src="docs/media/app/dark-status-ru.png" width="200" alt="SIP2IM gateway app dark-status-ru">

| ID | App page | Use |
| --- | --- | --- |
| A1 | Status | Online means the server accepted the current handshake. Failed record reads show “—”, not old data as current; pausing does not unbind |
| A2 | Recent calls / SMS | Read-only latest 20 records for this device; SMS previews are 80 characters. Active, unanswered and completed calls are distinguished |
| A3 | Checks | SMS send and receive are separate; tap a row for details and grant actions. Unknown is not OK; optional number access is excluded from required counts |
| A4 | Binding | Tap the scanner to request camera access, or return to manual input when denied. A QR code only prefills a draft; address review and confirmation are still required |
| A5 | Settings | Theme and interface language are device-local; a manual choice takes precedence over the console. The ⋮ menu contains refresh, console, about and connection details |

More screens (binding/calls/SMS are historical synthetic examples with the former icon; checks/settings are current): [binding](docs/media/app/archive/scheme2-before-pillow/light-bind-zh.png), [checks](docs/media/app/light-checks-zh.png), [check details](docs/media/app/light-checks-detail-zh.png), [calls](docs/media/app/archive/scheme2-before-pillow/light-calls-zh.png), [SMS](docs/media/app/archive/scheme2-before-pillow/light-sms-zh.png), [Russian settings](docs/media/app/dark-settings-ru.png).

> This delivery keeps the deployed Android **debug signing certificate** for an in-place upgrade without losing binding data; it is not a store-signed release. The native UI targets minSdk19; cellular call audio still requires Android13/API33+ and compatible device capabilities. Older physical devices have not been tested.

| Item | What to do |
| --- | --- |
| Requirement | Android 13 or later (call-audio capture needs API 33) |
| Shizuku | Install and start Shizuku and authorize the gateway. The gateway then checks every 5 minutes and restores only what is missing: SMS, phone and notification permissions, the call-companion setting, the battery whitelist and the SIM-info switch |
| Binding | Issue a code under **Devices → Binding codes**; scan it on the phone or type the server address and code |
| SMS without pop-ups | Xiaomi systems ask for approval before every SMS sent by a third-party app. In Developer options turn off **“Enable system optimization”** (“MIUI optimization” on MIUI), and under **Security → Apps → Gateway → Permissions** set SMS to “Always allow” |
| Stay running | Allow autostart and set battery saver to “No restrictions”. Changing app permissions makes the system stop the gateway; open it once afterwards |
| After a reboot | Start Shizuku by hand, then open the gateway (D14) |

### QQ and Telegram commands

Generate a pairing code under **Channels**, then send those 8 digits from your own QQ / Telegram account to the bridge account in a private chat. After pairing:

| Command | Effect |
| --- | --- |
| `短信 number text` (or `发送` / `发短信` / `sms`) | Send an SMS from the default SIM; replies “queued” first, then the final result |
| `短信 own-number/destination text` | Choose which SIM sends |
| `拨打 number` (or `打电话` / `电话` / `call`) | Rings you on the platform first, then dials from the phone and bridges the call (that platform must be the voice platform) |
| Anything else | Replies with the command list |

Incoming SMS arrive as “【短信】来自 number (device)”; missed calls are reported too.

### SIP and SMPP access

The gateway is itself the SIP registrar and the SMPP message centre: softphones, IP phones, IP-PBXs and SMS platforms connect to the gateway, which places calls and sends or receives SMS through the phone's SIM cards. The gateway does not register to a carrier SIP trunk.

Accounts are created under **Access → Accounts**, with separate SMPP and SIP credentials; passwords are generated and shown once. Each account has five permissions (send SMS, receive SMS, call out, answer inbound calls, SMS over SIP), allowed SIM cards and an optional expiry; SMPP accounts may also have an IP allow list. Which SIP account receives a phone's inbound calls is set per SIM under **Access → Inbound calls**.

#### Connection settings

| Item | SIP | SMPP |
| --- | --- | --- |
| Address | `sip-core.mwm.mom:47880` (use it as both server and domain) | `sip-core.mwm.mom:47870` |
| Transport | UDP and TCP; no TLS (D16) | TCP; no TLS (D16) |
| Authentication | Digest (MD5), realm `sip-core.mwm.mom` | `system_id` up to 15 characters, 8-character password |
| Media | RTP on ports 47900–47939; no SRTP | — |
| Codecs | PCMU (G.711 μ-law), PCMA (G.711 A-law), G.722; the gateway answers with a single codec | GSM 7-bit, IA5, Latin-1, UCS-2 |
| Client NAT | No STUN, ICE or public address needed; the server uses rport, contact rewriting and symmetric RTP | The real client address is taken from PROXY protocol v1 / v2 |
| Per account | Up to 5 registered contacts, kept alive by OPTIONS every 25 seconds | Several concurrent binds |

#### Dialing and responses

| Dial | Meaning |
| --- | --- |
| `13800138000`, `+8613800138000`, `008613800138000` | Dial with the account's default SIM, or any allowed SIM when none is set |
| `1*number` / `2*number` | Dial with the SIM in slot 1 / slot 2 |
| `*43` / `*44` / `*45` | Diagnostics that place no real call: echo inside Asterisk / echo through the gateway media path / 1 kHz tone |
| Emergency numbers (110, 112, 119, 120, …) | Never dialed |

| SIP response | When |
| --- | --- |
| `401` | Authentication challenge (normal) |
| `183` → `200` | 183 as soon as the phone dials, carrying the ringback the phone hears; 200 when the callee answers |
| `403` | Account disabled, expired or without call-out permission; the callee rejected the call |
| `480` | The callee did not answer |
| `484` | Invalid or emergency number |
| `486` | The phone is already on a call, or the callee is busy |
| `503` | No usable SIM, phone offline, or call audio could not be set up |

For a cellular call routed to a SIP account, the gateway sends an INVITE to that account's registered clients with the caller's number as caller ID and rings for up to 30 seconds. The phone answers the cellular call only after a client answers; otherwise the cellular call is ended.

#### SIP standards

| Standard | Scope | Support |
| --- | --- | --- |
| RFC 3261 | REGISTER, INVITE, ACK, BYE, CANCEL, OPTIONS | Supported over UDP and TCP |
| RFC 2617 / RFC 7616 | Digest authentication | MD5 supported; SHA-256 not supported |
| RFC 3264 / RFC 4566 | SDP offer/answer | Supported, audio only |
| RFC 3262 | Reliable provisional responses (100rel / PRACK) | Supported |
| RFC 4028 | Session timers | Supported |
| RFC 3581 | Symmetric response routing (rport) | Supported |
| RFC 3550 | RTP / RTCP | Supported |
| RFC 4733 | DTMF (telephone-event, formerly RFC 2833) | Supported and passed to the phone call; SIP INFO DTMF is also accepted |
| RFC 3428 | MESSAGE | Supported: a MESSAGE from a client is sent as SMS; SMS received by the phone is pushed to online clients as MESSAGE (requires the SMS over SIP permission; nothing is stored for offline clients) |
| RFC 3326 | Reason header | Supported |
| Hold (re-INVITE sendonly / inactive) | — | Negotiated, but there is no music on hold; the other party hears silence |
| RFC 3711 SRTP, RFC 5246 / 8446 TLS (SIPS) | Encryption | Not supported (D16) |
| RFC 3515 REFER | Call transfer | Not supported |
| RFC 6665 SUBSCRIBE / NOTIFY | Presence, BLF, message waiting | Not supported |
| RFC 8445 ICE, STUN, TURN | NAT traversal | Not needed and not supported |
| T.38, video | Fax, video calls | Not supported |
| Outbound registration | Registering the gateway to a carrier or another PBX | Not applicable: the gateway is the registrar; configure it in a PBX as a registering trunk or extension |
| IPv6 | — | Not supported |

#### SMPP v3.4 support

| Area | Support |
| --- | --- |
| Session | `bind_transmitter`, `bind_receiver`, `bind_transceiver`, `unbind`, `enquire_link`, `generic_nack`; clients binding as v5.0 are accepted and answered with 0x34. `outbind` is not supported |
| Submit | `submit_sm`, `data_sm`, `submit_multi` (per-destination results) |
| Manage | `query_sm`, `cancel_sm`, `replace_sm` (only for messages not yet handed to the phone) |
| Push | `deliver_sm` for received SMS and delivery receipts (`registered_delivery`); kept for 24 hours while the client is offline |
| Encoding | `data_coding` 0 (GSM 7-bit), 1 (IA5), 3 (Latin-1), 8 (UCS-2); binary messages (2, 4) are not supported |
| Long SMS | 8- and 16-bit UDH concatenation, SAR TLVs, `message_payload`; parts are collected for 60 seconds |
| Scheduling | `schedule_delivery_time` and `validity_period`, absolute and relative, up to 30 days |
| Queue | Up to 10 queued access messages per SIM by default, adjustable from 1 to 10000; beyond that `ESME_RMSGQFUL` |

#### Interoperability

| Client | Result |
| --- | --- |
| MicroSIP 3.23.6 (Windows) | Tested 2026-12-01: registration over the public address, diagnostic numbers, a call through the gateway to a mobile number with audio both ways |
| In-house SIP test client | Tested: registration, recorded authentication failures, 484, MESSAGE permission refusal, echoed audio content |
| node-smpp 0.6 | Tested: binds, submit (Chinese, long SMS, scheduled, submit_multi), query, inbound SMS and receipt push |
| Linphone, Fanvil phones, 3CX, FreeSWITCH / FusionPBX, Jasmin, PlaySMS | Expected to work by standard; not yet tested |

#### Call audio and known limits

- Audio path: SIP client ⇄ Asterisk (PCMU / PCMA / G.722) ⇄ Core (G.711 μ-law, 8 kHz) ⇄ gateway phone (16 kHz PCM). Voice is narrowband 8 kHz end to end; choosing G.722 does not make it wideband.
- On the phone, the far end's voice is captured from the call downlink, and your voice enters the call through the Qualcomm in-call music uplink path (Telephony Tx). The far end therefore also hears the gateway phone's microphone; keep the phone somewhere quiet.
- One call per phone at a time; different phones are independent.
- Optional call recording is switched under **Access → Settings** and saved as WAV (16 kHz stereo: left is the phone side, right is the SIP side). Recordings are never deleted automatically and are played, downloaded and deleted under **Recordings**.
- Every SIP / SMPP operation (connections, authentication failures, submits, queries, pushes, registrations, dials, hang-ups) is listed under **Access → Call records**, exportable as CSV and purged by the retention setting.
- Two Asterisk 18.10 workarounds: `bridge_simple` is not loaded (it dropped audio towards SIP) and `bridge_softmix` bridges instead; the gateway exchanges μ-law with Asterisk because Asterisk does not accept slin16 external media.

### Troubleshooting

| Symptom | Cause and fix |
| --- | --- |
| No reply to a QQ command | The bridge account may be offline; the console banner shows the reason. If it says **“QQ 拒绝登录……安全风险（错误码 168）”**, recover the account in the latest mobile QQ, then scan a new code in the console |
| QR scan does nothing or the code expired | Click **Refresh QR code**; after scanning, confirm the login on the phone |
| QQ replies “outcome unknown, not resent” | The phone probably showed a “allow sending SMS?” prompt; see [Phone setup](#phone-setup-android--miui--hyperos) |
| No SIM, or SMS capability “unsupported” | Xiaomi's “read SIM info” switch was turned off; the gateway turns it back on within 5 minutes, or reopen the app |
| Incoming SMS not forwarded | Check that SMS forwarding is on under **Settings** and that pairing exists; the gateway re-grants the receive permission automatically |
| Device offline | The system stopped the gateway: open it once; after a reboot start Shizuku first |
| SIP client cannot register | Check that server and domain are `sip-core.mwm.mom:47880`, the account is enabled and a SIP credential was issued; **Call records** lists authentication failures with the source address |
| SIP call connects but is silent | Dial `*45` for a test tone, then `*44` to hear your own echo: if `*45` is silent, RTP between the client and the server is blocked (check firewalls and FRP for 47900–47939/UDP); if only `*44` is silent, the gateway media path is at fault. For real calls, turn on recording and check which channel is silent |
| SIP dialing returns 403 / 484 / 486 / 503 | See [Dialing and responses](#dialing-and-responses) |

See [Usage and operations](docs/USAGE.md) and [Platform login recovery](docs/platform-login-recovery.md) for detailed recovery.

### Roadmap

Completed bars use commit times; items marked “planned” are estimates, not commitments.

```mermaid
gantt
    title SIP2IM 20261130 iteration
    dateFormat YYYY-MM-DD HH:mm
    axisFormat %m-%d %H:%M
    section I0 Baseline
        Logs off, build and probe fixes   :done, e0, 2026-11-30 14:00, 2h
    section I1 Records
        Five record kinds (migrations 0029-0031) :done, e1, 2026-11-30 16:00, 90m
    section I2 Device access
        Public QR and binding recovery     :done, e2, 2026-11-30 16:30, 60m
        Server deployment                  :milestone, n1, 2026-11-30 17:20, 0m
    section I3 Accounts
        Platform accounts in the console   :done, e3, 2026-11-30 17:00, 40m
    section I4-I6 Voice and platforms
        Android companion and audio bridge :done, e4, 2026-11-30 17:00, 60m
        Telegram voice and inbound bridge  :done, e5, after e4, 15m
        Outbound calls and records         :done, e5b, after e5, 10m
        QQ text (pairing, commands, forwarding) :done, e6, 2026-11-30 18:20, 30m
        QQ voice reselection and deployment :done, e6v, 2026-11-30 19:15, 4h
        QQ paired                          :milestone, n2, 2026-11-30 23:27, 0m
    section Stabilization
        SMS and QQ visibility fixes        :done, est, 2026-12-01 00:00, 210m
    section I7 Orchestration and system tests (planned)
        Recover QQ account and sign in     :crit, b1, 2026-12-01 09:00, 1d
        Configure Telegram account         :b2, 2026-12-01 09:00, 1d
        Confirm a real SMS send            :crit, b3, after b1, 4h
        S1-S7 approval and execution       :crit, b4, after b3, 1d
        I7 acceptance                      :milestone, n3, after b4, 0m
```

**Critical path**: recover the QQ account → sign in again → confirm a real SMS send → approve the dial list → S1–S7 system tests.

**Risks**: QQ risk control blocks the critical path directly (configuring Telegram as a fallback voice platform is recommended); uplink audio relies on the Qualcomm in-call music uplink path, must be re-verified on other phone models and also carries the gateway phone's microphone; relaying through Cloudflare or FRP may add call latency. Full list: [progress, change control and risks](docs/20261130迭代/08-进度变更控制与风险.md).

### Repository layout

| Directory | Purpose |
| --- | --- |
| [android/](android/) | Kotlin gateway app: foreground service, binding, SIM and SMS observation, companion InCallService, Shizuku user service (permission upkeep and call audio), local SQLite queue |
| [core/](core/) · [core/migrations/](core/migrations/) | Fastify admin API, device sessions, SMS dispatch, call orchestration, media and retention cleanup; migrations run before listening |
| [web/](web/) | React admin console |
| [packages/protocol/](packages/protocol/) | Shared protocol: device envelopes, admin DTOs, adapter IPC and media frames |
| [adapters/qq/](adapters/qq/) | QQ adapter (Node): NapCat login and messages, KoishiRTC voice |
| [adapters/telegram/](adapters/telegram/) | Telegram adapter (Python): Telethon messages and NTgCalls voice |
| [deploy/](deploy/) | Release and install scripts, NapCat build and QQ component setup, unit templates |
| [tools/](tools/) | Synthetic demo, device simulator, audio probe, offline checks and packaging |
| [docs/](docs/) | Requirements, design, iteration plans, manuals and diagrams ([docs/diagrams/](docs/diagrams/)) |

### Development and testing

Native toolchain: Node.js 22 (server supports 20.19–22), Python 3.10+, JDK 17 + Android SDK 35 + Gradle 8.x. No Docker, WSL or Android emulator.

```sh
npm --prefix packages/protocol run build --workspaces=false
npm --prefix core run build --workspaces=false
npm --prefix web run build --workspaces=false
gradle --offline -p android :app:assembleDebug

npm --prefix core test          # Core (vitest)
npm --prefix web test           # Web (vitest)
node --test adapters/qq/test/   # QQ adapter
```

Known pre-existing test failures and their causes are listed in [testing and acceptance](docs/20261130迭代/06-测试与验收.md#3-既有失败清单2026-11-30). Real SMS, calls and deployment follow the task's authorization; per D12 every outbound dial needs separate approval. Update both languages of the [changelog](CHANGELOG.md) with each change.

### Documentation map

| Purpose | Entry |
| --- | --- |
| Decisions and this iteration | [Resolution charter](docs/20261130冲突解决文档.md) · [Iteration index](docs/20261130迭代/00-索引.md) · [Development path](docs/20261130迭代/04-开发路径.md) · [Progress ledger](docs/20261130迭代/08-进度变更控制与风险.md) |
| External SIP / SMPP access | [SIP and SMPP access](#sip-and-smpp-access) on this page · [20261201 access adaptation plan](docs/20261201SIP-SMPP接口接入适配方案.md) (Chinese; section 17 is the implementation record) · [Deployment and operations](docs/20261130迭代/07-部署与运维.md) (Chinese) |
| Usage and operations | [Usage and operations](docs/USAGE.md) · [Deployment and operations](docs/20261130迭代/07-部署与运维.md) · [Platform login recovery](docs/platform-login-recovery.md) |
| Front-end design | [Graphite design specification](docs/design/20261201-Graphite设计规范.md) (Chinese; light and dark themes, [reference page](docs/design/graphite-preview.html)) |
| Development | [Repository intake](AGENTS.md) · [Contributing](CONTRIBUTING.md) · [Implementation](docs/IMPLEMENTATION.md) · [Interface and data changes](docs/20261130迭代/05-接口与数据变更.md) |
| Testing and release | [Testing and acceptance](docs/20261130迭代/06-测试与验收.md) · [Release checklist](docs/RELEASE-CHECKLIST.md) · [Changelog](CHANGELOG.md) |
| Diagrams | [docs/diagrams/](docs/diagrams/): overview, deployment topology (draw.io), inbound call sequence, SMS states |

[MIT 许可证 / MIT license](LICENSE) · [第三方声明 / Third-party notices](THIRD_PARTY_NOTICES.md)
