# SIP2IM · 安卓短信与电话网关

[简体中文](#简体中文) · [English](#english)

![系统总览：管理员、Android 网关、Core、PostgreSQL 与 QQ / Telegram 适配器](docs/diagrams/architecture.png)

## 简体中文

把一台插着 SIM 卡的 Android 手机变成自己掌控的**短信与电话网关**：在网页后台收发短信；手机收到的短信自动转发到你的 QQ 或 Telegram；在 QQ / Telegram 里发一句指令就能让手机代发短信或拨号；有人打进手机时，先在 QQ / Telegram 上呼叫你，你接听后才接通，再把双方声音互相转发。外部系统还可以通过标准的 **SMPP v3.4** 与 **SIP（RFC 3261）** 接口收发短信、拨打和接听电话。项目不依赖任何外接硬件。

> 项目决议见 [20261130 冲突解决文档](docs/20261130冲突解决文档.md)，当前迭代的计划、进度与风险见 [20261130 迭代目录](docs/20261130迭代/00-索引.md)。下文的“状态”以 [进度台账](docs/20261130迭代/08-进度变更控制与风险.md) 为准。

**目录**：[当前状态](#当前状态) · [功能一览](#功能一览) · [系统架构](#系统架构) · [部署拓扑](#部署拓扑) · [核心流程](#核心流程) · [记录与隐私](#记录与隐私) · [快速开始](#快速开始) · [手机准备](#手机准备android--miui--hyperos) · [QQ 与 Telegram 指令](#qq-与-telegram-指令) · [常见问题](#常见问题) · [路线图](#路线图) · [目录结构](#目录结构) · [开发与测试](#开发与测试) · [文档导航](#文档导航)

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
| SMPP / SIP 接入 | 已部署：SMPP 47870、SIP 47880（经 Asterisk），后台“接入管理”可管理账号、权限、调用记录与录音；已实测注册、绑定、鉴权失败和拒绝路径。按 D24 未做真实短信与通话测试；对外转发（FRP 到 `sip-core.mwm.mom`）由用户配置 |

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
| 对外接入 | SMPP v3.4 短信中心（发送、长短信、定时、查询、撤回、替换、收信与回执推送）；SIP 注册、呼出到蜂窝、蜂窝来电转 SIP、按键、SIP MESSAGE；多账号、权限、IP 白名单（可选）、全部调用记录；通话录音可开关、在后台管理 | 不加密（D16）；每台手机同一时间一通电话；每张 SIM 的接入短信队列有上限（后台可调） |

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
| （Core 内） | SMPP v3.4 服务端 | 47870（TCP） |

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

![合成演示：仪表盘、告警、绑定码与模拟短信](docs/media/walkthrough.gif)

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

### 手机准备（Android / MIUI / HyperOS）

| 项目 | 做法 |
| --- | --- |
| 系统要求 | Android 13 及以上（通话音频截取需要 API 33） |
| Shizuku | 安装并启动 Shizuku，授权给“语音网关”。之后网关每 5 分钟自动检查并补齐短信、电话、通知权限，以及伴侣通话、省电白名单和读取 SIM 信息等设置，只补缺失的项 |
| 绑定 | 后台 **设备 → 绑定码** 签发绑定码，手机扫码或手动输入服务器地址与绑定码 |
| 发送短信不弹窗 | 小米系统会对第三方应用发短信逐条弹窗确认。在开发者选项中关闭 **“启用系统优化”**（MIUI 上叫“启用 MIUI 优化”），并在 **手机管家 → 应用管理 → 语音网关 → 权限** 中把短信设为“始终允许” |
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

### 常见问题

| 现象 | 原因与处理 |
| --- | --- |
| QQ 发了指令没有任何回复 | 桥接账号可能已掉线，后台顶部会显示提醒和原因。若显示 **“QQ 拒绝登录……安全风险（错误码 168）”**，需要在最新版手机 QQ 上按提示恢复账号，再在后台重新扫码 |
| 二维码扫了没反应或已过期 | 点 **“刷新二维码”** 获取新码；扫码后要在手机上点“确认登录” |
| QQ 回复“结果未知，为避免重复未重发” | 手机可能弹出了“是否允许发送短信”的确认框，见上面的 [手机准备](#手机准备android--miui--hyperos) |
| 后台显示无 SIM，或短信能力“不支持” | 小米系统的“读取 SIM 卡信息”开关被关闭；网关会在 5 分钟内自动打开，也可以重新打开网关应用 |
| 收不到短信转发 | 检查后台 **设置** 里的短信转发是否开启、是否已配对；网关会自动补授接收短信权限 |
| 设备离线 | 网关应用被系统关闭了：打开一次“语音网关”；如果手机重启过，先启动 Shizuku |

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

**风险**：QQ 账号风控会直接卡住关键路径（建议同时配置 Telegram 作为备用语音平台）；真实通话中可能出现上行注入听不到或混入本机麦克风；经 Cloudflare 中转可能增加通话时延。完整风险表见 [进度、变更控制与风险](docs/20261130迭代/08-进度变更控制与风险.md)。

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
| SIP / SMPP 对外接入 | [20261201 SIP / SMPP 接口接入适配方案](docs/20261201SIP-SMPP接口接入适配方案.md) |
| 使用与运维 | [使用与运维手册](docs/USAGE.md) · [部署与运维](docs/20261130迭代/07-部署与运维.md) · [平台登录恢复](docs/platform-login-recovery.md) |
| 开发 | [仓库接入](AGENTS.md) · [贡献指南](CONTRIBUTING.md) · [实现说明](docs/IMPLEMENTATION.md) · [接口与数据变更](docs/20261130迭代/05-接口与数据变更.md) |
| 测试与发布 | [测试与验收](docs/20261130迭代/06-测试与验收.md) · [发布检查清单](docs/RELEASE-CHECKLIST.md) · [变更记录](CHANGELOG.md) |
| 图表 | [docs/diagrams/](docs/diagrams/)：系统总览、部署拓扑（draw.io）、来电时序、短信状态 |

## English

Turn an Android phone with a SIM card into an **SMS and phone gateway you control**. Send and receive SMS from a web console. Forward incoming SMS to your QQ or Telegram. Send a private command on QQ / Telegram to make the phone send an SMS or place a call. When someone calls the phone, you are rung on QQ / Telegram first; the cellular call is answered only after you pick up, and audio is relayed both ways. External systems can also send and receive SMS and place or answer calls through standard **SMPP v3.4** and **SIP (RFC 3261)** interfaces. No external hardware is needed.

> Decisions are in the [20261130 resolution charter](docs/20261130冲突解决文档.md); the current iteration's plan, progress and risks are in the [20261130 iteration folder](docs/20261130迭代/00-索引.md). The “status” below follows the [progress ledger](docs/20261130迭代/08-进度变更控制与风险.md).

**Contents**: [Status](#status) · [Features](#features) · [Architecture](#architecture) · [Deployment topology](#deployment-topology) · [Core flows](#core-flows) · [Records and privacy](#records-and-privacy) · [Getting started](#getting-started) · [Phone setup](#phone-setup-android--miui--hyperos) · [QQ and Telegram commands](#qq-and-telegram-commands) · [Troubleshooting](#troubleshooting) · [Roadmap](#roadmap) · [Repository layout](#repository-layout) · [Development and testing](#development-and-testing) · [Documentation map](#documentation-map)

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
| SMPP / SIP access | Deployed: SMPP on 47870 and SIP on 47880 (through Asterisk); the console's Access page manages accounts, permissions, call records and recordings. Registration, binds, authentication failures and refusal paths were checked on the server; per D24 no real SMS or calls were tested. Public forwarding (FRP to `sip-core.mwm.mom`) is configured by the user |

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
| External access | SMPP v3.4 message centre (submit, long SMS, scheduling, query, cancel, replace, inbound SMS and receipts); SIP registration, calls to cellular, cellular calls to SIP, DTMF and SIP MESSAGE; multiple accounts, permissions, optional IP allow lists and complete call records; optional call recording managed in the console | Unencrypted (D16); one call per phone at a time; an adjustable per-SIM queue limit for access SMS |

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
| (in Core) | SMPP v3.4 server | 47870 (TCP) |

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

### Phone setup (Android / MIUI / HyperOS)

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

### Troubleshooting

| Symptom | Cause and fix |
| --- | --- |
| No reply to a QQ command | The bridge account may be offline; the console banner shows the reason. If it says **“QQ 拒绝登录……安全风险（错误码 168）”**, recover the account in the latest mobile QQ, then scan a new code in the console |
| QR scan does nothing or the code expired | Click **Refresh QR code**; after scanning, confirm the login on the phone |
| QQ replies “outcome unknown, not resent” | The phone probably showed a “allow sending SMS?” prompt; see [Phone setup](#phone-setup-android--miui--hyperos) |
| No SIM, or SMS capability “unsupported” | Xiaomi's “read SIM info” switch was turned off; the gateway turns it back on within 5 minutes, or reopen the app |
| Incoming SMS not forwarded | Check that SMS forwarding is on under **Settings** and that pairing exists; the gateway re-grants the receive permission automatically |
| Device offline | The system stopped the gateway: open it once; after a reboot start Shizuku first |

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

**Risks**: QQ risk control blocks the critical path directly (configuring Telegram as a fallback voice platform is recommended); uplink injection may be inaudible or mixed with the phone microphone; relaying through Cloudflare may add call latency. Full list: [progress, change control and risks](docs/20261130迭代/08-进度变更控制与风险.md).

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
| External SIP / SMPP access | [20261201 SIP / SMPP access adaptation plan](docs/20261201SIP-SMPP接口接入适配方案.md) (Chinese) |
| Usage and operations | [Usage and operations](docs/USAGE.md) · [Deployment and operations](docs/20261130迭代/07-部署与运维.md) · [Platform login recovery](docs/platform-login-recovery.md) |
| Development | [Repository intake](AGENTS.md) · [Contributing](CONTRIBUTING.md) · [Implementation](docs/IMPLEMENTATION.md) · [Interface and data changes](docs/20261130迭代/05-接口与数据变更.md) |
| Testing and release | [Testing and acceptance](docs/20261130迭代/06-测试与验收.md) · [Release checklist](docs/RELEASE-CHECKLIST.md) · [Changelog](CHANGELOG.md) |
| Diagrams | [docs/diagrams/](docs/diagrams/): overview, deployment topology (draw.io), inbound call sequence, SMS states |

[MIT 许可证 / MIT license](LICENSE) · [第三方声明 / Third-party notices](THIRD_PARTY_NOTICES.md)
