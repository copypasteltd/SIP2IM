# Development status / 开发缺项台账

[简体中文](#简体中文) · [English](#english)

## 简体中文

编号沿用对 `0dce1ff` 的开发缺项盘点，与[原任务总表](开发约束文档/14-TODO总表.md)不是同一套编号。下表按当前工作区源码记录已接入的部分、未接入的部分和范围决定，不用旧标签或历史结果代替当前状态。

| 编号 | 已接入的源码 | 剩余或限制 |
| --- | --- | --- |
| A01–A03 | 按用户操作申请权限；前台通知回到状态页。原绑定的开机启动结果与连接分开读回；Android 标准电池优化及后台限制为只读诊断；活动状态页空闲时按当前绑定更新语言；可按需读回本应用异常退出。 | 独立引导、主动崩溃采集与完整诊断仍有缺口；厂商后台行为未验收。 |
| A04 | `voipgw://bind` 在冷／暖启动只预填；用户确认才走原 v2，不覆盖在途或历史绑定。 | 仅现行链接形式，不引入额外扫码或相机权限。 |
| A05 | 保留原尝试恢复；可在前台明确退役可重放待确认记录、无所有者 OPEN 或终止绑定，再用新码确认绑定。 | 不清除不可读或未归属旧版身份，不替代 Core 撤销；迁移、故障和真机路径尚未验收。 |
| A06 | 稳定的卡槽／订阅采样、订阅变动读回、可选号码权限及发送前复核已接入。 | API 22–25 的多卡缺乏可靠逐槽状态时仍保留未知；号码及部分网络字段可能不可见。 |
| A07 | 按原绑定读回短信权限／服务及电话硬件、Telecom 可见性和当前应用拨号器角色，后台三语说明。 | 不发短信或电话，不申请角色，不开放通话控制；早期媒体仍未观测。 |
| A08 | Android 24+ 前台按用户操作请求 Shizuku 授权，按 Binder 和请求码核对并读回。 | 只显示库报告状态；不启动服务，不提供设备通话控制。 |
| A09 | 保留可选入站广播观察，精确重放和托管保留字段。 | 不推断卡实例，`sim_id` 仍为空。 |
| A10 | 同广播分段落盘后，已有服务接收通知；可按当前绑定开启一次受限唤醒，默认关闭。 | 不跨广播拼接；Android 可拒绝，原队列不迁移、不补发。未做真机验收。 |
| A11 | 新提交默认关闭、可本机显式启用的独立投递证据；原尝试分段 `sent` 后才判 `delivered`。 | 仅支持可精确匹配的 `3gpp` 最终报告；不读回已读，不重发。 |
| A12 | Android 使用有界类型化命令解码与统一分流，保留原绑定、连接和任务 ACK 围栏；两端共用 v1 示例。 | 通话仍只拒绝执行；账本合并仍为 D03，未运行验证。 |
| C01–C04 | 默认对象检查及退役清理、SIM 号码的无／唯一／多匹配查询、SIM 与能力时效、提交后读回提示。 | Telegram 短信指令已接入唯一号码选卡；QQ 和电话指令尚未接。实时提示不是持久、可重放的事件流。 |
| C05 | 共用 v2 绑定、SIM 条件写入、登录挑战及管理端错误。 | 其余 DTO 和错误统一未完成。 |
| C06 | 设置、来电平台选择、设备改名与撤销、SIM 号码写入与复核在事务内复核原管理员会话。 | 按 D08 不再写操作审计，`audit_log` 由迁移 0029 删除，审计页已移除。 |
| C07–C08 | 绑定筛选的分页游标与索引（审计筛选随审计一并移除）；运行日志已按 D03／D08 关闭（`[log]` 仅兼容读取、不再生效）。 | 新迁移及运行行为未执行，未得出查询性能结论。 |
| V01–V11 | 保留部分通话事件归属、浏览器信令和媒体基础。 | 系统来电监听、通话执行、端到端代次、双向音频、拒接派发、平台转接／回拨及提示语音均未接通。 |
| P01 | QQ 仍有 IPC 壳、后端接口及替身；另有未接入的 NapCat WebUI 登录观察基础。 | 正式后端未实现，保持关闭。注入方案按 [20261130 决议](20261130冲突解决文档.md) C01 允许，尚未接入；路线见 [21 号方案](21-可实现性优先方案-20261130.md)。 |
| P02 | Telegram 可选私有 TOML、内存默认、Linux 同 UID IPC 和预期账号绑定的可选本地会话，以及带退出围栏的登出。 | Windows 不提供持久会话；未知登出保留记录并阻止自动恢复。 |
| P03–P07 | 固定 Telegram 桥账号、版本化消息身份；受控配对和短信指令使用持久结论与三语答复。 | 非指令消息、一般出站、持续账号上报和其他通知未接。 |
| P08–P09 | Telegram 默认关闭的后台签发审计、私聊一次性码兑换、配对更新读回和作用域内答复；新兑换要求入站携带明确联系人观测，未知或非联系人不消耗配对码；旧版已完成事件仅按完整回执确认精确重放，不重做操作。旧记录不自动取得新权限。 | 联系人值来自消息时的缓存观测，不证明事务提交时关系仍有效；QQ 正式后端和配对闭环未接，未访问真实账号。 |
| P10 | 管理端按平台分页读取既有配对与撤销记录，游标不跨平台复用，返回前复核原管理员会话。 | 只读历史，不改变当前配对，不接收平台消息。 |
| P11–P12 | Telegram 私聊短信另行显式启用；按原配对和 SIM 派发，后台读回任务状态、仅向原配对派发带请求编号的三语答复。 | 不是通用指令框架；QQ、任意外部目的地、电话指令未接，未做实机验收。 |
| P13–P14 | Telegram 转发正常的新入站短信，按当前原配对推送开放告警和间隔提醒；分别默认关闭，后台读回台账状态。 | QQ 不支持。未知尝试不重发，运营商与平台实测未做。 |
| P15–P17 | 保留平台语音协议、音频编码和声道组件。 | 正式后端、0x02 双向音频和语音资格操作未接线。 |
| W01 | 设备硬件、当前默认 SIM、权限、探测原因、近期事件元数据和启用通话确认。 | 不展示原事件正文；确认不是设备语音能力。 |
| W02–W03 | 旧会话按原身份直达；展示设备／SIM、方向、时间、分段预估和 Telegram 原短信转发状态。 | 不补造入站 SIM 归属；QQ 转发未接。 |
| W04 | 通话详情核对原会话，展示摘要、各腿时间及结束原因；事件仅按确切分腿 ID 跳转。 | 只读，不以历史状态证明实时通话；无新控制或音频权限。 |
| W05 | 分别读回适配器、账号、配对、短信指令、转发、告警和语音边界。 | 本地前提不是送达或已读，不开放新平台权限。 |
| W06 | 基本／更多设置以有效条件写入响应与原会话的新读回确认保存，区分值不同、读回失败及未知。 | 不自动重写，不以设置状态证明设备应用。 |
| W07 | 保留告警间隔校验、转发授权提示与现有拨号操作边界。 | 其余操作反馈仍有缺口。 |
| W08 | 顶栏与账户页共享同一标签页的语言写入门闩；仅原会话接受服务端确认，未知需重新登录读回。 | 不串行其他标签页；保留登录倒计时，未做运行时验证。 |
| W09 | 保留既有三语词条。 | 共用错误、状态呈现仍待收口。 |
| W10 | 告警时间与 Telegram 最新投递状态读回；导航显示原会话的新鲜开放计数，超过 99 显示 `99+`，未观测为未知。 | 不等于未读或故障解除；短信未读、QQ 推送未接。 |
| W11 | 窄屏使用默认收起的可键盘操作导航，保留原路由及单一告警徽标；宽屏不变。 | 未做浏览器及无障碍实测。 |
| W12 | 保留现有共用呈现。 | 更广的共用组件仍待补。 |
| E01 | 保留原生 Gradle 配置。 | 固定 Gradle wrapper 尚未交付。 |
| E02 | Android 显示版本由仓库版本提供，可显式开启本机 release 签名；默认未签名。 | versionCode 单独维护；未生成或验证 APK。 |
| E03–E04 | 版本化白名单打包与 SHA-256、回环配置、Core 和可选 TG 服务模板、受限离线 Core 安装入口。 | 不交付签名 APK、QQ 服务、预置依赖材料或生产 Web/TLS，本批未生成包。 |
| E05 | 原生单组件离线检查入口默认仅列计划；补直接 npm 声明盘点。 | 无远程流水线；不是完整测试、跨生态或发布许可证审核。本轮未执行。 |
| E06 | 离线 WAV 对比提供电平、静音、削波迹象和有界相对偏移，未知时不估。 | 实时采集、播放、回环和 G0 证据仍缺；未运行。 |
| E07 | 保留现有软件设备和内存夹具。 | 完整软件设备语音场景未接。 |
| E08 | 重整首页、同步本批实现说明和编号台账。 | 继续随代码修订计划与现状不一致的历史说明。 |
| D01–D06 | 保留外置 Web 静态入口和单库单 Core。 | 旧 Android 电话范围、统一账本、跨重启账号对账、最终主题和多 Core 架构仍须单列。 |

Telegram 已接入配对、单条短信指令，以及各自可关闭的入站短信与告警通知。QQ 后端及电话仍需独立方案；通话先补设备目标和媒体腿。

## English

IDs refer to the development gap inventory for `0dce1ff`, not the [original task IDs](开发约束文档/14-TODO总表.md). These are source changes and remaining implementation, not runtime results.

| IDs | Authoring status |
| --- | --- |
| A01–A04, A07 | Added user-requested permissions, foreground status entry, connection phases, binding-link prefill, and binding-scoped read-only SMS and call prerequisite observations. Added binding-scoped boot-start readback and read-only Android power-policy reports. The idle Android status screen can reread and apply the current binding’s locale. Added on-demand readback of bounded app exit history, not crash capture. No call or audio actions were enabled. |
| A05–A06, A08–A12 | Added conservative SIM observation, local Shizuku permission handling, inbound broadcast evidence and opt-in per-part delivery reports. Added explicit local retirement of eligible bindings and separate confirmation of a replacement. Added bounded typed Android command dispatch without enabling calls. Added default-off binding-scoped wake requests after SMS commit. Card attribution, cross-broadcast multipart handling and ledger consolidation remain open. |
| C01–C08 | Added guarded defaults, bounded SIM-number lookup, freshness and refresh hints, scoped audit filtering; runtime logging is now disabled per D03/D08. Added shared binding/SIM/challenge contracts and transaction-bound settings, device rename/revocation, and manual SIM number/review audit. Other contract and audit coverage remains incomplete. |
| V01–V11 | Android call action, end-to-end identity and audio, production rejection, and platform bridging remain open. |
| P01–P02 | QQ has no live backend. Telegram supports opt-in private configuration and guarded Linux session persistence; Account control is available in source, with text pairing separately gated. |
| P03–P09, P11–P12 | Default-off Telegram pairing and single-SMS commands use the pinned account, durable decisions, localized feedback and linked admin readback. General messaging, QQ commands and live acceptance remain open. |
| P13–P14 | Added default-off Telegram incoming SMS and alert notifications, including reminders after acceptance and durable admin readback. QQ delivery and live acceptance remain open. |
| P15–P17 | Live platform voice, cellular controls and bidirectional audio remain open. |
| P10 | Added authenticated, platform-scoped read-only pairing history. It neither authorizes nor changes a pairing. |
| W01–W12 | Added device detail fields, alert timestamps, SMS segment estimates, sign-in countdown and locale readback, audit controls, direct SMS conversation lookup, and read-only leg details with exact event links, and independent channel capability readback. Added shared per-tab locale writeback and exact post-commit settings feedback. The Alerts link reads a bounded open count, and compact navigation collapses without remounting it. Call controls, remaining settings feedback, and shared navigation/components remain open. |
| E01–E08 | Added versioned packaging and isolated templates, reorganized the README, and updated implementation notes. Added a shared Android display version and opt-in local release signing. Added plan-by-default native checks and direct npm license declarations. Added offline WAV analysis, not G0 acceptance. A pinned wrapper, APK and signer acceptance, full license/CI coverage, live audio diagnostics and simulator tooling, and further documentation alignment remain open. |
| D01–D06 | Product and architecture choices are tracked separately. The external static Web entry and one Core per PostgreSQL database remain the defaults. |

See [Implementation](IMPLEMENTATION.md), [Usage](USAGE.md), [Changelog](../CHANGELOG.md), and [Native release assets](../deploy/README.md).
