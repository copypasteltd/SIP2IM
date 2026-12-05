# Changelog / 变更记录

[简体中文](#简体中文) · [English](#english)

## 简体中文

### 0.1.5 · 2026-12-05 · 秒级时差与当前收信状态

- 修复自然快照已receive=ok但投影仍陈旧：小幅正时差≤5秒仅规范当前probe与必需权限投影，原始时间 / 数组 / 历史不改。首次接收锚与入口约束防等待洗白，保留乱序、同时间first-wins、legacy poison修复及超界拒绝。
- v0.1.5 修复设备秒级快钟导致 probe / 必需权限状态投影陈旧：≤5 秒偏差仅截断当前投影时间，保留原始设备时间、原权限数组、排序和同时间 first-wins；大幅未来、重复和延迟不洗新，不回放旧短信。Core1734通过/9条件跳过，Web428、Protocol43、QQ与演示148通过；真实PG时差矩阵、新装/升级，Linux/Windows各61项、同Linux38项业务检查通过。正式Android0.1.5/code9本轮177测试通过，Lint0错误/51警告，原证书签名；仅版本元数据，手机保持已授权更新的0.1.4/code8同签名调试修复版。本轮未再更新手机或发送真实短信。
- 线上新自然快照已验证：原始快钟约0.77秒保留，probe / permissions规范时间≤原接收时间且当前fresh；邮件revision4及业务配对数据保留，不重启QQ/NapCat。[验收](<docs/RELEASE-0.1.5.md>) · [发行说明](<docs/RELEASE-NOTES-0.1.5.md>)。

### 0.1.4 · 2026-12-05 · 服务短信权限与 QQ 首次转发竞态

- 区分普通 RECEIVE_SMS 与 MIUI OP_READ_NOTIFICATION_SMS：仅实际映射匹配才定点读后修、有效回读，未知不冒绿；四语当前权限与接收解析固定诊断，无正文日志、READ_SMS、角色切换或旧短信补抓。
- QQ 分离短暂 busy 与硬围栏，同 scope 普通状态报告不使当前新短信永久 suppressed；有界等待后精确重核原配对 / 策略 / 设备，没有显式重验的回复不进入新等待。强认证失败、断线、身份变化和提交未知仍阻断，不补发旧验证码。
- 实际 Node 22.23.5：Core 1718 通过 / 8 条件跳过，Web 428、Protocol 43、QQ + 演示 148 通过；最终 Linux / Windows 各 61 原生检查、同 Linux 38 合成业务检查、PostgreSQL 42 迁移新装 / 升级通过。正式 Android 0.1.4 / code8 共 177 测试通过，Lint 0 errors / 51 warnings，原证书签名及版本核验通过。 生产已部署，邮件 revision4、配对和业务数据保留；手机旧调试包未更新，未主动发送真实短信 / 邮件 / 电话探测。
- [根因证据](<docs/incidents/20261205-sms-receive-forwarding.md>) · [发行说明](<docs/RELEASE-NOTES-0.1.4.md>) · [验收](<docs/RELEASE-0.1.4.md>)。

### 0.1.3 · 2026-12-03 · QQ 失效会话全自动重建

- QQ 确认认证失效后，系统自动退出失效旧登录态并通过公开 NapCat worker 重建新二维码，无需手动退出或解绑；配对、账号、session 和业务数据保留，用户只需扫码确认。每个确认失败自动重建一次，API ACK 不算登录成功。
- 0042 增加固定当前失败标记；独占 ownership 下先精确退役旧 QQ 操作并落审计再监听。原 unknown 不捏造成功；明确未派发的本地竞争可精确清 claim 后继续，不重复不明 handoff。
- 新 worker 待扫码 / 新 URL，与扫码后同账号 ready / 新 authEpoch / 原操作分开核对。私有身份缓存仅 accountId，不存票据；不补发旧消息，邮件 revision3 保留。
- 实际 Node 22：Core 1697 pass / 8 条件 skip、Web 428 全过、QQ 134、Protocol 43；Linux / Windows 最终原生检查各 61 项及 PostgreSQL 42 迁移新装 / 升级各通过。正式 APK 0.1.3 / code7 构建、Lint 与原证书签名通过，业务 UI 不变。 线上新 QR 与浏览器自动显示 256×256 PNG 已验证，扫码仍由用户完成，无真实消息 / 电话探测。[发行说明](<docs/RELEASE-NOTES-0.1.3.md>) · [验收](<docs/RELEASE-0.1.3.md>)。

### 0.1.2 · SMTP / POP3 / HMAC 与 QQ 重登（正式成品验收完成）

- SMTP 新短信转发、POP3 HMAC 短信指令与告警邮件纳入 v0.1.2。新安装 / 新配置四开关默认关闭；当前生产已由用户启用的配置、revision / 代次及秘密摘要保留，不恢复默认值。
- QQ durable operationId 全程保留，login_pending 与认证 latch 分离；retired_unknown 只在确认旧控制连接退役后记录，原执行结果仍未知。公开 online / reconnecting 提示不算登录成功。
- 目标为 41 迁移与五个主资产加元数据；新正式 APK 0.1.2 / code 6 仅版本元数据，必须重新构建签名，不复用旧包。
- 当前线上仍是 0.1.2（含已部署邮件能力）；真实 QQ 仍待用户通过官方 QQ 退出桌面会话后手动刷新扫码。未做真实消息、SMS 或电话探测；最终测试、正式APK签名/Lint和生产同步已通过。[发布说明](<docs/RELEASE-NOTES-0.1.2.md>) · [验收记录](<docs/RELEASE-0.1.2.md>)。

### 2026-12-03 · 修复QQ重新登录无反馈并部署

- 修复Core接纳包装丢失登录operationId、认证阻断覆写pending使QR被拒收、缓存在线提示清空二维码。强认证latch保持，只有同操作真实离线/新认证证据可恢复。
- 横幅精确定位QQ区域、10秒请求反馈、只读操作状态与精确审计释放；新增0041的retired_unknown仅记录旧连接退役，不自动清unknown，不代表成功或未执行。
- 精确展示公开NapCat在线拒绝/重连提示，官方QQ退出桌面会话后手动刷新，不自动logout/restart或取缓存二维码。已部署0.1.2，用户已配置的邮件及业务记录保留。[实测与部署](<docs/deployments/20261203-qq-relogin-2fff7fb.md>)。

### 2026-12-03 · 持续交付包含生产部署，邮件扩展上线

- 用户要求后续需求同步部署与线上验证，已写入AGENTS双语长期指令；阻塞须说明原因及版本差异，不以仅本地实现冒交付。真实探测、账号操作、破坏性变更等仍单独授权。
- 邮件快照 0.1.1-email.b59280f 已部署（功能b59280f、构建baede82）；PG14.24备份克隆迁移演练后生产38→40，邮件默认全关、无凭据。业务记录、QQ原认证阻断保留，公网12资源、接口及设备重连已验证。[部署记录](<docs/deployments/20261203-email-b59280f.md>)。公开v0.1.1资产未覆盖。

### Unreleased · SMTP / POP3 邮件短信与告警（源码与隔离验收完成）

- 新增独立 `/email` 管理页与 `/api/email` 配置 / 连接检查 / 签名生成接口；总入口及新短信转发、邮件短信指令、告警三个开关全部默认关闭，不是 QQ/TG 语音平台，不改 Android 协议。四语、明暗 / 移动端、短信 / 告警固定结果读回随现有后台。
- 邮件只提供证书与主机名校验的 TLS≥1.2 / 强制 STARTTLS，无 plain / 降级。From 白名单非鉴权，邮件发短信使用绑定安装 / epoch / keyId / UUID / 到期 / 设备 / SIM 的三行 HMAC；后台生成只返回文本、不寄出 / 入队，无独立签名 CLI。
- POP3 UIDL / LIST 全量一致，首轮仅基线不取旧信；最多 2048 封、单封 128 KiB、每轮 16 new，无 DELE / RSET / LRU。SMTP 原行 handoff 确认后一次交接；final 250 仅上游受理，送达未观测，unknown / 拒绝不自动重试。
- 专属配置秘密只写，Web blank 保留 / null 清除，GET 只返 Set 布尔；严格管理员会话 / CAS / ownership 围栏。每次成功保存新 epoch / keyId、重建基线并退役旧 queued 授权；未知写入先读回 / 调查，不盲重提。
- additive 0039 / 0040 为原短信、原 SMS/task 和活动告警保存固定当前状态 / 防重，无旧 NULL 回填、邮件档案 / 投递历史 / 正文副本 / 日志（D08）。告警只新 open INSERT，同 scope 先前 accepted 且仍活动才提醒，unknown / 拒绝 / 跳过 / 确认 / 解决停止。
- 完整使用与 API 见[邮件说明](<docs/EMAIL.md>)；Protocol 43、Core 1681 pass/8条件skip、Web 392全过，两项本机真实PG新装/升级与构建通过，详见[邮件验收](<docs/EMAIL-ACCEPTANCE.md>)，不借 0.1.1 历史数字宣称新功能通过。安全选项无回复不是授权；未做真实邮箱 / 邮件 / 短信 / 电话测试、未部署生产、未改手机、不改发行版本 / 旧资产。

### 0.1.1 · 2026-12-03 · 业务健康修复（集成待验）

- 分层健康接口：旧 `/api/health` 仅保留 DB / IPC 兼容并标明 legacy scope，不作为业务监控总绿；`/livez` 看进程，`/readyz` 看 Core DB / ownership（200 / 503）。鉴权 `/api/business-health` 与 `/api/channels` 的 `businessHealth` 使用同一投影。
- QQ 结果保留有界结构化错误；确认 w21 / kernel -10003 在当前渠道持久阻断同账号新外发，重启、普通 online、旧成功或登录 / 启动 ACK 不清除。恢复要求匹配原操作 / 账号 / 连接的新鲜公开 QR 完成证据，之后仍业务待验证；无定期真实探测、无自动补发，真实账号恢复属单独运维。
- 迁移 0037 为每渠道固定当前健康，0038 为原收信 QQ / Telegram 固定结果投影，迁移总数 **38**。旧 NULL 是未观测、不是待发；新意图 single handoff / noRetry，不新增日志、投递台账或消息副本（D08）。
- 顶栏、全局提示、仪表盘、渠道页和短信详情对齐四语 Graphite 明暗 / 移动端语义；旧已启用 QQ adapter 缺业务证据为 unknown / legacy，不绿。受理不等于送达、文本不外推语音。
- 成品目标统一 0.1.1：Bun Linux / Windows、Web、后端源码和正式 APK **versionCode 5**。APK 仅版本元数据变化，沿用正式证书，可升级同证书正式 code 4；debug 不兼容，不卸载 / 清数据。v0.1.0 报告与资产保留历史。
- 已确认实际 Node 22.23.5：Protocol **41/41**、QQ **94/94**；Core **193 files / 1389 cases = 1383 pass / 6 条件 skip，exit 0**。真实专用 PG 新装与 36→38 升级各 1 integration 通过（不重复加主套件）；最终 Linux / Windows 二进制各 **54** 原生检查、同 Linux 二进制 **38** 合成业务端到端检查通过。8 个 Web 健康画面已采集。Web 最终 **49 files / 339 cases 全通过，exit 0**，类型 / 四语检查通过；**APK 与归档 / 发布仍待确认**；见[本版验收](<docs/RELEASE-0.1.1.md>)与[发布说明](<docs/RELEASE-NOTES-0.1.1.md>)，不宣称真实 QQ 或生产恢复。

### 0.1.0 · 2026-12-02 · 首次正式发行

- 新增四语首次安装向导与内置安装指南：本机初始化口令、只读数据库连接测试、空库迁移、Argon2id 管理员初始化及持久完成围栏。首次安装沿用实际监听地址和端口，完成后关闭所有安装写入口；配置故障与数据库故障不重开安装。
- 新增内嵌 Web、36 个迁移及原生密码模块的 Linux x86-64 二进制和 Windows x64 ZIP；无需 Node/npm，PostgreSQL 和平台组件单独安装。另提供独立 Web 和完整后端源码/Node dist 包、安装脚本、依赖许可证、哈希清单与受校验的发布工作流。
- 重写双语 How to start、安装、升级、备份、卸载与排障。更新 49 张 Admin、13 张正式签名 QA 真机截图及 8 张实际安装页截图；合成记录与真实业务验收明确区分。
- Android 0.1.0 / versionCode 4 使用专用正式发布证书，签名与 Lint 验证通过；QA 包独立安装，不替换现有 debug 网关、不清绑定或队列。最终 Linux 与 Windows 成品各 33 项原生专用空库检查通过。验证范围与限制见 [发行验收](docs/RELEASE-0.1.0.md)。


### 2026-12-02 · 全平台采用 02 Soft Pillow

- 用户定稿的 `02-soft-pillow.png` 成为 App、管理后台、favicon、README 和品牌素材的统一来源；通用母版及 Android 别名哈希一致。原 T13 仅存于归档。
- 重建 mdpi–xxxhdpi 五套桌面、圆形、自适应前景和 App 标志；通知增加同源彩色大图。平台要求的自适应/Apple 底色与单色通知小图保留，其他 PNG 外缘及底部保持透明。
- 后台侧栏与登录标志使用 contain，去除二次圆角裁切；品牌 URL 带版本参数避免旧缓存。附两套可复现导出脚本、APK 像素校验和资源哈希清单。versionCode 升为 3，沿用现有安装签名；业务与绑定数据不变。Android 构建、123 项测试和包内 16 张图片像素校验通过；覆盖安装后握手在线，当前实机截图已遮挡 SIM 号码，旧绑定/记录合成图移至历史归档。

### 2026-12-02 · App 方案 2 交付

- 补齐状态环、服务器/心跳/设备名、今日统计、SIM 列表、最近通话/短信、设置快捷入口、固定暂停/恢复、六格码与 App 内扫码；扫码仅预填并须确认。检查页改为汇总环、三张计数卡和可展开的逐项列表，含 MIUI/HyperOS 提示。
- 明暗三态主题与简中/繁中/英/俄资源保持一致，修复俄语长度、自绘字体缩放、旧 Android 系统栏对比和横屏操作栏布局；使用指定黏土图生成启动/自适应/圆形及界面图标。
- 新设备只读概览接口仅返回认证设备的数据，处理禁用/撤销、在途撤销、时区半开范围、20 条上限与 no-store；App 取消迟到请求并隔离换绑数据，失败及过期显示未知。
- 123 项 Android JVM、59 项接口测试、23 项相关后台会话/导航测试通过；实机独立 QA 安装验证未绑定、主题语言、权限相机、记录、1.3 倍字体及横屏；最终覆盖安装保留原绑定并在线。完整验收与未实测边界见 [交付记录](docs/design/20261202-App方案2交付验收.md)。

### 未发布 · Admin 视觉方案

- 标志定稿为方案 T13（黏土风：电话听筒 → Telegram 纸飞机），产品统一命名 SIP2IM。后台新增网页图标（favicon、Apple 触控图标、192/512 图标），侧栏和登录页使用该标志；页面标题改为 SIP2IM。素材与原始概念图放在 `docs/media/brand/`。
- 后台新增俄语界面（Русский），共 854 条文案，补充俄语复数形式；顶栏、登录页和 设置 → 界面 均可切换。Core 的 `PUT /api/auth/locale` 接受 `ru`。多语言检查脚本改为同时核对四种语言的键和 `{{占位符}}`，并要求俄语复数齐全。机器人回复语言仍为简中、繁中、英文三种。
- 合成演示开放品牌图标路径、支持俄语；截图脚本新增 3 张俄语截图；README 加入标志、俄语截图和四语言说明。
- Android 网关应用按选定的“浅色大状态环”方案改版，应用名改为 **SIP2IM**：
  - 三个标签页：**状态**（大状态环、连接 / 权限 / Shizuku 小卡片、绑定、暂停开关）、**检查**（汇总“N 项正常 · M 项需处理”，并按权限、后台与电池、Shizuku、结束记录分卡显示，每行带状态点）、**设置**（外观、语言、短信、绑定、关于）。
  - 新增明暗主题：跟随系统 / 浅色 / 深色，状态栏和导航栏随主题变色。
  - 新增俄语：设置中可选“自动 / 简体中文 / English / Русский”。“自动”保持原逻辑，即后台下发的语言，未设置时跟随系统。全部 157 条界面文案已有俄文。
  - 设置中所选的语言优先于后台下发的语言，且只影响这台手机的界面。
  - 控件全部按 Graphite 令牌重绘（按钮、输入框、开关、单选、分段控件），仍是原生控件，支持 Android 4.4 起。
  - 绑定、启动、撤销等业务逻辑和安全判断不变。
- 按设计稿逐项复查后修正后台：
  - 顶栏：显示页面标题，详情页显示“设备 / 详情”路径；右侧依次为搜索、适配器状态、实时连接、语言和“发送短信”。
  - 侧栏：品牌改为 SIP2IM，底部放账号、主题和退出。
  - 仪表盘：按设计稿重排为告警条、六个指标卡（含小趋势线）、趋势图加平台通道（QQ / Telegram / SIP / SMPP）、最近短信与最近通话表格。
  - 设备详情改为左右两栏；设置页左侧加分组目录。
- 组件样式重做：下拉框统一箭头与边框；复选框、单选框、开关按设计令牌重绘；按钮高度、间距和危险按钮样式统一；表单在宽卡片中限制宽度。
- 平台通道页重新排布：
  - 顶部“来电平台”改为两张选择卡。
  - QQ、Telegram 各一张卡片，分“运行状态 / 登录与配对 / 设置”三栏。
  - 原来混在一起的“平台账号配置”拆进各自卡片：QQ 只有启用和私聊功能开关，Telegram 有桥接账号参数和私聊功能。两者分开保存，保存时另一平台的设置按服务器当前值原样回传，不会误改。
- 移动端适配（≤ 860px）：
  - 侧栏收为顶部“导航”菜单，账号、主题和退出也在菜单里；顶栏精简为图标。
  - 指标卡两列，表格横向滚动，标签页横向滑动。
  - 输入框 16px，避免 iOS 自动缩放；触控目标不小于 40px；支持安全区。
- README 新增手机端截图与说明，并更新平台通道、仪表盘、设置的操作说明；截图脚本新增 14 张手机截图。
- 管理后台按 Graphite 设计规范改版：替换全部设计令牌，提供深色、浅色两套主题，并可选择跟随系统（侧栏按钮或 设置 → 账号 → 主题）；侧栏导航加入线性图标与 `G` 前缀快捷键；新增 `Ctrl/⌘ K` 命令面板；按钮、表单、卡片、表格、状态、标签页、对话框、短信气泡和登录页按规范重绘；支持“减少动态效果”与打印样式。现有页面结构与业务逻辑不变。
- 仪表盘新增“短信与通话趋势”图（24 小时 / 7 天 / 30 天，附读屏数据表）和“SIP / SMPP 接入”面板。Core 新增只读接口 `GET /api/dashboard/series`，从现有短信与通话记录按小时或按天汇总，可按时区对齐，不新增存储。
- 合成演示补充接入管理、录音、平台账号配置和趋势数据；新增 `tools/demo/screens.mjs`，可自动截取深色、浅色两套主题共 32 张后台截图。README 新增“管理后台”一节，包含全部截图和各页面操作说明。
- 新增 [Graphite 设计规范](docs/design/20261201-Graphite设计规范.md)：在 20 个风格方向中选定“极简暗色 Linear 风”，并补齐亮色主题。内容包括主题机制（系统 / 亮 / 暗）、色阶与语义令牌、状态色与图表色、逐项对比度核验、字体、间距、动效、布局、组件、页面应用、无障碍要求、实施阶段与旧令牌映射。附可直接使用的令牌文件 `docs/design/graphite-tokens.css`、参考页及明暗两张渲染截图；尚未改动前端代码。
### 未发布 · SIP 外呼修复

- README（中英文）新增“SIP 与 SMPP 接入”一节：接入参数、拨号规则与 SIP 响应码、SIP 标准支持表（RFC 3261、Digest、SDP、100rel、会话定时器、rport、RFC 4733、MESSAGE 等支持项，以及 TLS / SRTP、REFER、SUBSCRIBE、ICE、T.38、视频、IPv6 等不支持项）、SMPP v3.4 支持表、互通情况、音频链路与已知限制；同步更新状态、功能、部署（`sip2im-frpc`）、常见问题与风险。
- 因无权限或账号停用而拒绝的 SIP 呼叫，现在返回 403（此前按普通挂断处理）；手机侧拒接、未接、忙、不可达分别映射为 403、480、486、503。
- Android：桥接通话时不再切换到 `MODE_CALL_REDIRECT`。在该模式下，送往对方的音轨虽已接到 Telephony Tx，但本机（高通平台）的音频 HAL 并不把它混入通话，对方仍然听不到。现在通话保持 `MODE_IN_CALL`，音轨固定到 Telephony Tx，由 HAL 的“通话中音乐上行”（incall_music_uplink）通路混入通话；对方听到的是网关送来的声音加上网关手机麦克风采到的声音。
- Android：送往对方的声音此前从手机听筒播出，而不是进入通话上行。手机音频策略记录显示，送往对方的音轨在切换到 `MODE_CALL_REDIRECT` 之前就已创建，因而被分配到听筒（之后又转到扬声器）。现在先切换模式再创建音轨，将其固定到 Telephony Tx；如果仍未走 Telephony Tx，则重建一次。
- Android：桥接通话时不再把通话设为静音。电话系统的静音会作用到基带上行，连同经通话重定向注入的声音一起被静音，导致对方听不到网关一侧的声音（手机系统记录显示每次桥接都执行了 `MUTE_ON`）。重定向模式下手机麦克风本身已被注入的音轨取代。新 APK 已安装到网关手机。
- 修复网关送往 Asterisk 的通话声音全部丢失：Asterisk 18.10 的外部媒体通道不接收 slin16（没有任何负载类型能被识别为 slin16），而“slin”通道实际按 μ-law 传输。Core 改为与 Asterisk 以 G.711 μ-law（负载类型 0，8 kHz，20 ms）交换音频，并按 20 ms 重组收到的数据包；已用 `*44` 经 Core 回声实测 440 Hz 测试音原样返回。
- 后台“接入管理 → 设置”中的通话录音已在服务器上开启。
- 修复 SIP 通话接通后 SIP 一侧完全听不到声音：Asterisk 18.10 的 `bridge_simple` 在外部媒体通道与 PJSIP 通道之间桥接时丢弃写往 PJSIP 的语音帧。现不再加载该模块，桥接改用 `bridge_softmix`；同时停用 `transmit_silence`，并以单一编码应答来电（`incoming_call_offer_pref = local_first`），避免客户端为锁定编码再发 re-INVITE。
- 新增无需拨打真实电话的诊断号码：`*43` 在 Asterisk 内回声，`*44` 经 Core 媒体通路回声，`*45` 播放 1 kHz 测试音；后台接口 `GET /api/access/diagnostics` 返回进行中与最近 10 通通话的媒体计数（仅在内存中，不写入任何文件或数据库）。
- 修复 SIP 外呼一律失败（调用记录为 `MEDIA_FAILED`）：Asterisk 的外部媒体通道模块 `chan_rtp` 依赖 `res_rtp_multicast`，后者未加载导致 `chan_rtp` 未能加载。
- Core 重启后立即从 Asterisk 读取当前注册，SIP 账号不必等到下次注册刷新才被视为在线。

### 未发布 · 公网接入与发短信路径

- 新增 `deploy/frpc-setup.sh`：在服务器上以用户级服务 `sip2im-frpc` 运行 frpc 0.72.0（按发布校验和校验，无日志），把 SMPP、SIP 与 RTP 端口经 FRP 同号转发到公网；SIP 保活间隔改为 25 秒，以维持 FRP 的 UDP 映射。
- Android：只有在小米 MIUI / HyperOS 且“系统优化”开启时才用 Shizuku 身份发短信；关闭时走普通发送路径（上一版无条件优先 Shizuku 身份）。

### 未发布 · SIP / SMPP 对外接入

- 新增后台“接入管理”：多个接入账号，分别开通 SMPP 与 SIP 凭据（系统生成、只显示一次）；按账号设置发短信、收短信、外呼、接听来电、SIP 短信五项权限，可用 SIM、默认发送 SIM、可选 IP 白名单与有效期；在线会话可强制断开；每张 SIM 的来电目标（语音平台或某个 SIP 账号）；接入短信队列上限与调用记录保留期可调。
- 新增 SMPP v3.4 服务端（端口 47870，明文）：绑定鉴权、发送、长短信拼接、GSM 7 位 / Latin-1 / UCS-2、定时发送与有效期、批量发送、查询、撤回与替换排队中的短信、收到短信与投递回执的推送（对方离线时保留 24 小时）、PROXY 协议获取真实来源地址。
- 新增 SIP 接入：服务器上的 Asterisk 18.10（`sip2im-asterisk`，端口 47880 UDP/TCP，RTP 47900–47939）负责协议，Core 编排通话；支持注册、SIP 呼出到蜂窝（`1*` / `2*` 前缀选卡）、蜂窝来电转给指定 SIP 账号、RFC 4733 按键与 SIP MESSAGE 收发短信。通话改为每台设备各一通，不同设备可同时通话。
- 所有 SIP / SMPP 调用（连接、认证失败、发送、查询、推送、注册、拨号、挂断）记录在“调用记录”中，可筛选与导出 CSV，按保留期清理（D15）。
- 新增可选的通话录音（WAV 16 kHz 双声道），在“录音管理”中播放、下载与删除，不自动删除（D18、D25）。
- 已在服务器上部署并实测注册、绑定、鉴权失败与拒绝路径；按 D24 未进行真实短信与通话测试。

### 未发布 · SIP / SMPP 方案第四轮界定

- 记录 D30–D33：接入短信队列上限在后台可调（默认 10）；录音不做磁盘空间检测；接入软件暂定各类排名第 2、3 的方案并附接入参数说明；FRPC 在 Local-server 由用户运行，语音平台被占用且无 SIP 目标时来电留给手机。

### 未发布 · SIP / SMPP 方案第三轮界定

- 记录 D25–D29：录音不设保留期，由管理员在“录音管理”中删除或保留；FRPS 在用户公网服务器、FRPC 在本地；语音平台被占用时转 SIP；每张 SIM 待发队列上限 10 条；其余问题按建议默认。方案新增剩余问题 R1–R4，以及按使用广泛程度排序、附 GitHub 或官网地址的接入软件选单。

### 未发布 · SIP / SMPP 方案第二轮界定

- 方案文档按用户界定更新：通话录音可选（D18）；不设额度、不限号码、不做封禁（D19）；按设备并发通话（D20）；支持定时发送（D21）；经 FRP 转发到 `sip-core.mwm.mom`（D22）；端口改为 SMPP 47870、SIP 47880、RTP 47900–47939（D23）；不做真实测试（D24）。新增第 16 节待界定事项与接入软件选单。

### 未发布 · SIP / SMPP 接入方案

- 新增 [20261201 SIP / SMPP 接口接入适配方案](docs/20261201SIP-SMPP接口接入适配方案.md)：接入账号与权限、SMPP v3.4 服务端、经 Asterisk 的 SIP 接入、调用记录、端口与转发、安全措施、开发路径与验收。冲突解决文档新增 D15（SIP / SMPP 调用记录不受 D08 约束）、D16（不启用 TLS）、D17（对外提供 SIP 与 SMPP 接口）。仅为方案，尚未实现。

### 未发布 · 经 Shizuku 发送短信（未在设备上验证）

- Android 发送短信时优先通过 Shizuku 的 shell 身份（uid 2000）调用系统短信服务，以避开 MIUI / HyperOS 对第三方应用逐条弹出的发送确认；应用自己的发送与投递回执照常收到。只有确定请求没有到达系统时才改走原来的发送方式；调用结果不明时按“结果未知”处理，不重发。已编译并通过单元测试，尚未在手机上安装或用真实短信验证。

### 未发布 · README 重写与配套图表

- 中英双语 README 按当前实现重写：当前状态、功能、架构、部署拓扑、核心流程、记录与隐私、快速开始、手机准备（MIUI / HyperOS）、QQ / Telegram 指令、常见问题、路线图与文档导航。
- 新增 `docs/diagrams/`：系统总览（Archify，带源码位置）、部署拓扑（可编辑的 draw.io）、来电桥接时序与短信任务状态（Archify），以及 README 内的 Mermaid 能力地图、短信指令流程、外呼时序和甘特路线图。

### 未发布 · 显示 QQ 拒绝登录的原因

- 扫码后 QQ 拒绝登录（例如风控错误码 168）时，立即结束本次登录并在后台提醒条与 QQ 卡片显示 QQ 给出的原文，而不是等到二维码过期。

### 未发布 · QQ 指令更宽容

- QQ 短信指令除“短信”外也接受“发送”“发短信”；配对用户发来无法识别的内容时回复可用指令，短信指令被关闭时也会说明，不再静默忽略。

### 未发布 · QQ 二维码刷新

- QQ 登录二维码旁新增“刷新二维码”按钮；每次登录或刷新都向 NapCat 申请一张新二维码。二维码过期后账号回到“未登录”并说明原因，可直接再次登录（此前过期后状态停在“错误”，登录按钮无法再点）。

### 未发布 · QQ 在线状态可见与掉线原因

- QQ 适配器每 10 秒用 NapCat 的 `get_status`（QQ 内核在线标志）做心跳；OneBot 未开启时改问 NapCat WebUI，区分“未登录”和“NapCat 无响应”。收到 NapCat 的 `bot_offline`（QQ 强制下线通知）时，把 QQ 给出的标题和说明作为原因上报。
- Core 在平台通道上保存当前状态的说明与开始时间（迁移 0032，原位覆盖，不是日志）；QQ 的账号登录、配对、短信指令和转发状态不再显示为“不支持”。
- 后台每个页面顶部新增提醒条：已启用平台的账号掉线或适配器未连接时显示状态、开始时间和原因，并链接到平台通道。

### 未发布 · MIUI 隐藏 SIM 修复

- MIUI 的“读取 SIM 卡信息”开关（app-op 10032）为“忽略”时，系统向网关返回空的 SIM 列表，网关因此上报无 SIM、无法发短信。Shizuku 端的定期检查现在发现该开关被关闭时把它打开。短信能力探测和发送前检查都改为接受 `FEATURE_TELEPHONY`（MIUI 14 未声明 Android 13 新增的短信特性，但短信可用；此前发送被设备以 `CAPABILITY_UNSUPPORTED` 拒绝）。QQ 短信指令排队后，会再把设备的最终结果（已发出、已送达、失败或结果未知）回复给发送人，不重发。

### 未发布 · 短信权限自动修复

- 网关手机的接收短信权限曾被系统（MIUI）撤销，导致入站短信未被网关收到、未转发。Shizuku 端现在每 5 分钟检查一次短信、电话、通知权限，短信 app-ops 和伴侣通话设置；只有发现缺失时才补上，正常状态不做任何改动（通话中也不会重设伴侣通话）。

### 未发布 · 配对码显示修复

- 后台“生成配对码”此前因有效期时间戳带小数被页面判为“签发结果未知”而不显示；现改为整毫秒。新增 `deploy/napcat-build.sh`（NapCat 源码构建，加入语音桥插件白名单）。

### 未发布 · QQ 私聊语音（I6 语音，重新选型）

- QQ 适配器新增私聊语音：经服务器上单独安装的 KoishiRTC QQ 桥（NapCat 插件 + 官方 AVSDK 宿主）按 QQ 号外呼，只有桥报告原生房间已连通才上报接通；通话音频经私有 PulseAudio 的两个虚拟设备以 48 kHz/20 ms 与 Core 交换。服务器改用官方 QQ 3.2.35-54395 与源码构建的 NapCat，安装脚本改为 `deploy/qq-setup.sh`。真实通话尚未验证。

### 未发布 · QQ 私聊文字与记录收敛收尾（I6、T1.4、T1.8）

- QQ 适配器新增 NapCat（OneBot 11）后端：二维码登录、私聊收发；Core 新增 QQ 私聊配对、短信指令、拨号请求与收信转发，后台可分别开关。新增服务器安装脚本 `deploy/qq-napcat-setup.sh`（仅本机端口、不写日志）。保留期清理删除过期的平台消息回执、旧版收件表与登录恢复记录。QQ 语音本版不提供。

### 未发布 · 平台发起外呼与通话记录（T7.2）

- 语音平台的配对用户私聊发送“拨打 号码”（或“电话”“call”）后，网关先呼叫该用户，接通后才用默认设备的默认 SIM 拨出并桥接；对方 30 秒未接或拒接则不拨出。来电、外呼的平台、接通时间与结束原因写入通话记录。

### 未发布 · Telegram 语音与来电桥接（I5、T7.1）

- Telegram 适配器新增基于 NTgCalls 的私聊语音呼叫：只有媒体真正连通后才报告已接通，音频以 48 kHz/20 ms 帧经 IPC 与 Core 双向交换。Core 新增来电桥接：蜂窝来电时先呼叫语音平台的配对用户，对方真实接通后才接听蜂窝并桥接音频；拒接或 30 秒未接则拒接蜂窝来电，主叫先挂则取消平台呼叫，平台未就绪时不干预来电。真实通话尚未验证。

### 未发布 · Android 通话控制与通话音频（I4）

- Android 13+ 以 Telecom 伴侣 InCallService 上报来电、通话状态，并执行接听、拒接、挂断、拨号与 DTMF，不替换系统拨号器；Shizuku shell 进程截取通话下行、注入上行，经 `/ws/media` 设备腿与 Core 交换 16 kHz 音频，桥接期间本机静音。shell 进程自动完成通话权限、伴侣覆盖与 MIUI 短信权限修复。真实通话尚未验证。

### 未发布 · 后台配置平台账号（D10）

- 渠道页新增“平台账号配置”：填写 Telegram 的 API ID、API Hash（只写）、桥接账号数字 ID 与各项功能开关，以及 QQ 启用开关。设置保存在与主配置同目录的私有 `platforms.toml`，保存后 Core 与适配器自动重启生效。服务器新增 Telegram 适配器用户级服务。

### 未发布 · 进程被杀后自动恢复绑定

- Android 进程被系统杀掉时，本地绑定记录会停在“连接中”，此前会永久锁定为“需要核查”。现在每个新进程在打开任何连接前，把这种遗留状态恢复为空闲并重新连接；终止与待确认状态保持不变。

### 未发布 · 取消异常短信隔离（D08 第五步）

- 入站短信不再进入隔离：PostgreSQL 无法存储的字符替换为 U+FFFD、分段数截到 255、超长发件人截短，按普通收信记录保存并确认，避免一条异常短信阻塞设备队列。删除隔离表（迁移 0031）、托管模式、导出接口与短信页面板；设备事件清理后的精确重放仍判定为重复。

### 未发布 · 事件只在可对账期间保留（D08 第四步）

- 保留期清理删除超过 3 小时的设备事件，以及已结束 1 小时以上且结果明确的通话事件；通话会话与腿摘要保留。

### 未发布 · 配对只保留当前状态（D08 第三步）

- 删除配对历史接口与渠道页的配对历史；保留期清理删除 1 小时前的配对尝试、已用或过期配对码，以及未被指令记录引用的已撤销配对。

### 未发布 · 告警与通知只保留当前状态（D08 第二步）

- 新增每 10 秒的保留期清理：删除已恢复超过 10 分钟的告警、已确认的通话失败告警，以及已结算的 Telegram 短信通知、配对答复与短信指令答复。迁移 0030 让通话记录自带“已告警”标记，删除告警不会重复提醒；告警通知随告警级联删除。

### 未发布 · 20261130 迭代更新文档集

- 新增 `docs/20261130迭代/` 文档集：决议与需求映射、基线与差距、开发细则、I0–I7 任务级开发路径、接口与数据变更、测试与验收（含既有失败清单与拨号审批清单草案）、Local-server 部署与日志清除、进度与风险。只改文档。

### 未发布 · 移除操作审计（D08 第一步）

- 删除设置、设备改名与撤销、SIM 号码与复核、告警确认、Telegram 配对签发等写入中的审计记录，以及响应后审计钩子、`GET /api/audit-logs` 和后台审计页；管理员会话复核保留。迁移 0029 删除 `audit_log`。相关测试改为验证无审计写入。

### 未发布 · 20261130 系统更新迭代方案

- 新增 22 号执行方案：记录仓库、网关设备与 Local-server 实测基线，划分 I0–I7 迭代、D08 数据表处理清单、部署与测试流程；真实通话验证合并到最后一次性申请。只改文档。

### 未发布 · G0 设备探针

- 新增一次性 shell 探针：当前设备（Android 13）`isPstnCallAudioInterceptable()` 为真，一次真实通话中下行截取到语音电平、上行写入被接受；未验证对端听感。记录 D12：此后对外拨号须逐次批准。

### 未发布 · 关闭运行日志

- 按 D03／D08 关闭 Core 请求与诊断日志，移除启动、停机失败的标准错误输出（以退出码表示）；`[log]` 配置仅兼容读取。Android 去掉短信入库失败日志，systemd 模板丢弃标准输出与错误。顺带修复 Core 类型检查错误。审计与历史记录的删除另行进行。

### 未发布 · 可实现性优先方案

- 新增 21 号方案提案：汇总 Telegram、Android 13+ 通话音频截取与 QQ AVSDK 桥的公开可行性证据，重排探针优先的里程碑，提出简单路径准则，并以表格列出 24 项冲突及待裁定事项。只改文档，未访问设备、账号或服务器。

### 未发布 · NapCat 登录观察基础

- 新增仅使用注入传输的 NapCat WebUI 二维码和登录状态观察客户端、qrcode PNG 工具及独立登录控制器；尚未接入适配器、验证扫码或访问真实账号。

### 未发布 · Telegram PCM 离线分帧

- 新增独立的 48 kHz 单声道 S16LE 字节流分帧工具，处理 10 / 20 毫秒分帧与截断；未接入平台音频，也未开启语音能力。

### 未发布 · Telegram 联系人前提

- Telegram 新配对仅在入站消息附带明确联系人观测时处理；非联系人或观测未知不消耗配对码，旧版已完成事件可按精确回执确认重放。启动能力声明与实际 IPC 作用域权限分开验证；未做真实账号验收。

### 未发布 · 20261130 冲突解决纲领

- 记录用户对 QQ/TG、群聊、服务器、设备、来电和日志的最新决议及适用指令边界；区分目标、现状与验收。

### 未发布 · 构建修复

- 修复短信历史 SQL 字符串和设置页面 JSX 语法，以及设置写入和 Telegram 通知状态的类型检查错误。已在隔离 Linux 环境构建协议、Core 和 Web，并运行相关聚焦测试。

### 未发布 · 设备撤销审计、窄屏导航与退出记录

- 设备撤销与原管理员审计同事务提交；提交或连接清理未确认时提示核对，不重发撤销。窄屏可折叠导航，保留同一组链接和告警徽标。Android 状态页可按需读取有限的本应用异常退出记录；不捕获、上传或显示堆栈。本轮只做源码回读和差异审查。

### 未发布 · 页面语言、开放告警与 SIM 审计

- 普通与条件号码登记、SIM 复核接入事务内审计，不记录号码或字段值。Android 活动状态页从原绑定读回语言，仅在空闲时重建，不重放原启动或绑定。开放告警徽标只显示经原会话确认的有界计数，失去证据时保留未知。本轮未运行验证。

### 未发布 · 开机读回、设置反馈与改名审计

- Android 显示原绑定的开机启动记录及只读后台／电池限制；请求接纳不是在线。后台对条件设置保存区分读回相符、已提交但当前值不同、读回失败及结果不明。两个设备改名入口的变更与最小审计同事务提交；未把其他旧审计路径改成原子写。本轮只读源码及差异。

### 未发布 · 短信唤醒、通话前提和离线音频

- Android 新增默认关闭、按绑定授权的已落盘入站短信唤醒，仅请求一次受 Android 政策限制的启动；通话探测增加只读电话／Telecom／角色前提，不开放控制。离线工具可对比两份本地 WAV 的电平、削波迹象与样本偏移；不接入实时媒体或真机验收。只做源码回读。

### 未发布 · 设备命令、语言写回和离线检查

- Android 启用有界类型化设备命令解码和统一分流，保留原绑定的队列与 ACK 边界；不启用语音。后台两处语言设置共用原会话写入门闩。新增默认仅显示计划的离线检查，以及直接 npm 许可证声明盘点；未运行检查、构建或真实验收。

### 未发布 · 安卓绑定退役、渠道状态和签名

- 新增 Android 前台本机绑定退役，原队列和启动意图不转移；渠道页只读展示独立功能状态；Android 显示版本对齐仓库，release 新增默认关闭的本机签名入口。未执行测试、构建、迁移、签名或实机验证。

### 未发布 · Telegram 入站短信和告警通知

- 后台通话详情补充已保存的摘要、各分腿时间与结束原因；事件仅链接确切分腿。此页不请求音频或发送命令。

- 分别新增默认关闭的入站短信转发和告警推送；短信另需管理端授权版本，告警提醒只在上一条获平台确认时创建。
- 新增原配对投递台账和后台状态读回。未知不重发，接收方已读不可推断。QQ 不支持；未运行构建、测试、迁移或实机验证。

### 未发布 · Telegram 私聊短信指令

- 新增默认关闭的私聊发短信：当前配对核对、默认或指定 SIM、持久去重、原短信队列派发、带请求编号的三语结果答复及后台状态读回。
- 解绑后阻止尚未交给设备的任务；原结果不明不自动重试。未开放入站短信／告警转发、QQ 和语音。只改源码和文档，未执行测试、构建或迁移。

### 未发布 · Telegram 文本配对闭环

- 接通默认关闭的 Telegram 私聊配对：管理端签发和审计、账号绑定的私聊兑换、持久去重、配对读回与三语答复。
- 仅受控 Linux 持久账号和当前 IPC 连接可用；没有通用平台消息、短信转发、QQ 正式后端或语音。答复结果不明不自动重发。
- 仅修改当前工作区的源码和文档，未运行构建、测试、迁移或真实平台。 [开发台账](docs/DEVELOPMENT-STATUS.md)

### 未发布 · 短信与设备开发补全

- Android 补 SIM 采样与订阅变化、发送前复核、按需号码／Shizuku 权限；入站只保留可观察广播证据，不推断卡实例。
- 增加默认关闭的本机投递报告开关。只对原发送尝试独立核对合格的 3GPP 最终报告；未取得报告不重发。后台支持按原会话身份直达。
- 共用绑定、SIM 条件写和登录挑战校验；设置及来电平台选择事务内复核会话和记录审计。只做源码与文档，未运行后续验证。 [开发台账](docs/DEVELOPMENT-STATUS.md)

### 未发布 · 开发缺项第一批

- Android 新增扫码链接预填、前台连接阶段、按需权限入口、按原绑定保留的只读短信能力探测。不发送探测短信，不启用电话控制。
- Core 补齐默认设备与 SIM 引用、状态时效和提交后刷新提示；管理后台新增只读配对历史、审计筛选、登录锁定倒计时、设备与告警详情和短信分段估算。
- Telegram 增加可选私有配置和受限 Linux 持久会话；添加版本化打包、回环配置和隔离服务模板。平台消息、配对兑换、转发和语音的默认关闭不变。
- 重写双语首页。按本阶段要求只写代码和文档，未运行构建、测试、迁移或验收。[开发台账](docs/DEVELOPMENT-STATUS.md)

### 2026-11-21 · QQ 与 Telegram 的 IPC 上报回执截止

- 两端从开始本地写入起，共用各自的 10 秒单调时钟窗口。只接受在截止前处理的、当前连接与原上报 ID 均匹配的 ACK；定时回调晚到也不接受过期的正向或负向回执。超时保留结果未知，不重放原上报。 [QQ 客户端](adapters/qq/src/main.mjs) · [Telegram 客户端](adapters/telegram/src/voipgw_tg/client.py)
- Telegram 的写入缓冲排空与回执等待使用同一窗口；背压不会另开计时。连接关闭或启动取消时清理该连接的在途记录与本地等待；旧连接不会结算新连接。Core 账号写入、IPC 格式与平台能力不变。
- 复验原生离线测试与此前的合成实录；无真实平台、真机、数据库或部署验收。 [验证记录](docs/VERIFICATION.md)

### 2026-11-21 · Core 适配器账号命令回执截止

- Core 从本地 IPC 写入开始计 10 秒。即使超时回调尚未执行，到达截止的 ACK 也只能按超时处理原请求。迟到存证窗口固定在首次截止后 30 秒结束，不因定时回调延迟而延长。 [适配器会话](core/src/channels/adapter-manager.ts)
- 窗口内，同一有效连接上同一命令的首个匹配正 ACK 只为原操作存证，仍需管理员显式释放。迟到负 ACK 不存证；过期或换代后不接纳旧证据。不自动重发，报文和平台能力不变。 [平台登录恢复](docs/platform-login-recovery.md)
- 合成演示、截图和录屏未改动，不展示真实平台登录或迟到回执。 [验证记录](https://github.com/copypasteltd/SIP2IM/blob/ace8893b12f4925003a96cd98f740978da93ec90/docs/VERIFICATION.md)

### 2026-11-21 · Core 设备命令回执截止

- 从开始向本地设备连接提交命令起，Core 用单调时钟计 10 秒。只有当前连接处理的匹配 ACK 且尚未截止，才结算该命令；即使超时回调尚未执行，到期的正向和负向 ACK 都按超时处理。旧计时器或发送清理不能影响替换后的命令。[设备命令](core/src/ws-device/commands.ts)
- 生产短信由传输层统一裁定 ACK，不另设一条竞争的派发计时。无有效 ACK 的已申领尝试按原身份保留 `unknown`，不重发；独立、匹配的设备结果仍可用于对账。ACK 不证明短信送达或通话完成。[短信派发](core/src/sms/dispatch.ts)
- Core、Web 和现有合成演示已复验；原素材未改动，不展示真实终端命令结果。[验证记录](https://github.com/copypasteltd/SIP2IM/blob/7ff9726ff2a45572fe65ccce9da2014335fab85b/docs/VERIFICATION.md)

### 2026-11-21 · Core 设备握手与接管截止

- Core 接管 `/ws/device` 连接后，使用同一个 5 秒单调时钟窗口接收 `hello`、验证令牌、读取当前配置并进入设备接管。超时的候选连接不发送 `hello.ok`、不注册为命令目标；到接管时已经过期的候选不会替换现有连接。[设备会话](core/src/ws-device/session.ts)
- 令牌核验及时通过的较新候选仍会阻止更早的候选接管；后续超时不回退这条代次约束。关停不再放宽截止，仍等待已接纳的查询与设备队列。关闭码、报文格式和设备 ACK 语义不变。
- 本轮复验 Core、Web 和原合成演示，未改动截图或录屏；不替代真机和实际代理链路验收。[验证记录](https://github.com/copypasteltd/SIP2IM/blob/7b658f2d1f8c1e42298a05df076e7d586fe0131a/docs/VERIFICATION.md)

### 2026-11-21 · Core 管理连接首条鉴权截止

- Core 从接管 `/ws/admin` 连接起计 5 秒，按单调时钟在接收、排队处理、发起查询前及鉴权结果返回时复核。到期未完成的鉴权返回关闭码 `4401`，即使定时回调延迟也不会登记订阅或发送排队的 `pong`。[管理会话](core/src/ws-admin/session.ts)
- 关停冻结新消息，但保留首条鉴权时限并等待已接纳的查询返回。及时完成首条鉴权后，已接纳的心跳仍正常复核会话；撤权或已观察到的连接关闭不被迟到结果覆盖。没有更改报文格式、客户端退避或写入语义。
- 本轮复验 Core、Web 与合成演示，原录屏未改动，不展示服务端鉴权竞态。[验证记录](https://github.com/copypasteltd/SIP2IM/blob/94e19f318277d495fc984be5dd88bb108b3fdc80/docs/VERIFICATION.md)

### 2026-11-21 · Web 管理连接超时恢复

- WebSocket 打开与首个 `pong` 分别限时 10 秒；后续心跳以 60 秒单调时钟窗口判断是否有效，只允许一个未应答的 `ping`。超时、错误或发送失败即在本地淘汰连接，不等旧连接的关闭回调，仍按 1–30 秒退避。[管理连接](web/src/realtime/admin-socket.ts)
- 只有当前管理员会话与当前连接可以接纳提示。恢复后发起一次查询刷新，不重发写入；迟到的旧提示不能复用，已经提交但结果不明的操作仍需按原请求核对。协议、演示界面和原录屏未更改。[验证记录](https://github.com/copypasteltd/SIP2IM/blob/4bc8c3624cc9969d9edcffa2f755ed16ac4aa3e2/docs/VERIFICATION.md)

### 2026-11-21 · Android 队头确认超时退避

- 握手只重置连接失败退避，不重置同一持久绑定和队头事件的确认超时。重复超时按 1、2、4、8、16、30 秒递增，封顶 30 秒；重连取连接退避与队头退避中较长的一个。只有确认删除原事件，或读到该绑定的队头已变或为空，才清除对应的队头退避。[退避实现](android/app/src/main/kotlin/io/voipgw/gateway/core/OutboxReconnectBackoff.kt)
- 只有当前连接的匹配正向 ACK 且本地删除恰好一条记录，才推进队列。当前事件的超时回调主动退出原连接，仍需确认释放持久代次才重连；旧回调不能操作新连接。事件 ID、载荷、时间与 FIFO 不变。不跳过短信队头，不重复下发发送短信的命令。
- 本轮 Core、Web、演示和录屏未改动，离线复验不等于真机接入。[验证记录](https://github.com/copypasteltd/SIP2IM/blob/7ebe4bdfddb0d32bf2465844879c91bbe8cd2d4d/docs/VERIFICATION.md)

### 2026-11-21 · Android 握手超时恢复

- Android 在当前 WebSocket 打开后最多等待 10 秒接纳 `hello.ok`，按单调时钟判断。即使定时回调还没执行，过期应答也不能应用配置或开启心跳和队列发送。[握手时限](android/app/src/main/kotlin/io/voipgw/gateway/core/HelloDeadline.kt)
- 超时只退出当前连接。确认持久绑定的原代次已释放才按现有退避重连，不依赖旧 socket 再回调。旧定时任务不能影响新连接；已有终止状态或释放结果不明时仍停止并保留核对依据。不清空待发事件，不改变设备协议。[前台服务](android/app/src/main/kotlin/io/voipgw/gateway/core/GatewayService.kt)
- 原生离线 JVM 测试、lint 和调试构建已复验；未安装真机。现有合成演示及录屏未变。[验证记录](https://github.com/copypasteltd/SIP2IM/blob/c5c96f31a4eb4252c006032f1d61a3845585b707/docs/VERIFICATION.md)

### 2026-11-21 · 入站短信通知与数据库连接隔离

- Core 先读取已提交的通知标记并归还连接，再认证管理订阅者并广播，避免广播等待期间占用读事务的连接和行锁。短信历史与通知标记仍在同一事务入库，设备事件 ACK 不等待广播。[入站通知队列](core/src/sms/incoming-outbox.ts)
- 广播调用成功返回后，在另一个短事务中按原事件 ID 和精确到微秒的标记创建时间清理。找不到原标记时不删除替换记录。清理回执不明确时，后续按持久标记重查，可能重复提示；这不是浏览器签收。停止或启动失败不再开启新通知，正常停机等待已开始的工作，所有权丢失时停止发送和清理尚未发出的操作。[关停协调](core/src/signal-handling.ts)
- Web、适配器、演示和录屏未改动；复验了原合成流程。[验证记录](https://github.com/copypasteltd/SIP2IM/blob/0b6a05107e36034543076ddf82c80619edd8ed86/docs/VERIFICATION.md)

### 2026-11-21 · 平台登录挑战绑定与只读恢复

- 错过登录提示后，管理员可点击「读取当前登录步骤」；只发鉴权、禁止缓存的 GET，不重新触发登录或自动提交资料。结果为空或操作未结时不能据此判断登录成败。[恢复说明](docs/platform-login-recovery.md)
- Core 为每个已接纳的新提示生成一次性挑战标识，提交必须匹配该平台、连接和当前挑战。同名步骤更换也会使旧资料失效。管理 API 需要同步升级；适配器 IPC 请求体不变。[Core 接口](core/src/channels/control-routes.ts) · [Web 控制](web/src/features/channels/channel-actions.tsx)
- 演示读回返回空挑战，仍禁用平台登录、消息、配对启用和通话。既有实录不展示平台登录。[验证记录](https://github.com/copypasteltd/SIP2IM/blob/98d480237c73b7ceaae97a492fc7f08b2eebea7c/docs/VERIFICATION.md)

### 2026-11-21 · 平台适配器握手与管理通知

- Core 将初始账号状态、有效登录能力和对应渠道告警写入同一事务。初始能力报告的 ACK 只确认内存暂存；最终状态的正向 ACK 才表示本次写入已确认。被替换或已断开的连接不再有写入资格；已发出而回执不明的提交不当作回滚。[渠道存储](core/src/channels/repo.ts) · [适配器运行时](core/src/channels/adapter-runtime.ts)
- 管理通知与 IPC 回执分离。每平台最多一个发送任务和每类一个最新待处理提示；发送前复核连接代次或当前登录挑战。慢读回或推送失败不让已提交的报告收到失败 ACK。通知可以合并或丢失，不能当作账号结果。[管理广播](core/src/ws-admin/hub.ts) · [登录读回](docs/platform-login-recovery.md)
- 不改变 IPC 格式，不启用平台消息、配对启用或通话。Web 演示和实录未变并已复验。[验证记录](https://github.com/copypasteltd/SIP2IM/blob/275c8c50dc06007dc04f34ee1a7c49da82891a75/docs/VERIFICATION.md)

### 2026-11-21 · 浏览器挂断与音频背压

- 同一管理员会话在断开本地音频或返回拨号页之后，可以先读回原通话，再明确确认挂断；只有仍符合条件的原通话才提交请求。已受理或未知的挂断保留防重锁，不自动重发。挂断受理不等于通话结束。[浏览器拨号](web/src/features/calls/browser-dialer.tsx)
- 浏览器送入 WebSocket 的媒体应用数据以 4 KiB 为检查上限。超过上限的新块丢弃、不缓存重放；后续收到的序号可反映中间的缺帧。音频连接出错时只通知一次，不自动重连。[浏览器媒体传输](web/src/audio/media-transport.ts)
- Core 权限、设备能力与协议不变。合成演示仍只提供通话记录，不开放拨号或挂断；既有录屏不展示新的挂断流程。[验证记录](https://github.com/copypasteltd/SIP2IM/blob/d01c01f3816b0ed3eb44bd4c94d517c74b99a89e/docs/VERIFICATION.md)

### 2026-11-21 · 媒体收帧时序与断流诊断

- Core 保存接收端单调时钟上的到达时间。鉴权等待不刷新旧帧；等待期间和播放时超过 300 ms 的帧均丢弃。[媒体传输](core/src/media/transport.ts) · [抖动缓冲](core/src/media/jitter.ts)
- 被拒绝的重复或迟到帧不会推迟断流诊断。长间隔后用向前推进的序号重新缓冲，保留 uint32 回绕。已认证且仍获授权的腿满 2 秒没有新帧入队时记录 `media_stalled`，不凭此挂断或标记通话结束。[媒体腿](core/src/media/leg.ts) · [通话协调](core/src/calls/web-calls.ts)
- 本轮不更改帧格式、设备能力或 Web 界面。原合成演示和实录保留并复验。[验证记录](https://github.com/copypasteltd/SIP2IM/blob/a28f74201a16b4ef4254d972b20782fb35b70980/docs/VERIFICATION.md)

### 2026-11-21 · 通话启动对账与过期预约

- Core 在对外监听前分批核对通话，每个事务最多锁定 64 条会话，只处理未结记录及未结证据。提交未确认时停止后续批次；不重拨、不自动挂断。[启动对账](core/src/calls/reconcile.ts)
- 浏览器拨号认领按数据库时钟检查 30 秒预约期限。后台独立巡检，在复核原始身份事件、两条未使用的腿和无拨号尝试后，才关闭过期预约。有矛盾或缺少证据的未知 Web 会话仍阻止再次拨号。[预约证明与回收](core/src/calls/web-reservations.ts) · [通话存储](core/src/calls/web-call-store.ts)
- 本轮不启用蜂窝或平台通话能力。Web、合成演示和实录素材未变，已复验。[本轮验证](https://github.com/copypasteltd/SIP2IM/blob/6c1d7053b67b4db881213fef4a3725e29f2a3511/docs/VERIFICATION.md)

### 2026-11-21 · 短信跨设备调度

- Core 每次发现最多 32 台有排队任务的设备，按设备 ID 续扫和回环；设备派发最多并发 4 轮，重复唤醒合并。关停取消尚未开始的普通唤醒，已开始的发送和结果对账仍排空。[扫描](core/src/sms/queue-repo.ts) · [派发](core/src/sms/dispatch.ts)
- 有其他设备等待时，慢 ACK 结束本次处理后会让位。下一轮继续轮转 SIM，保持各 SIM 自身 FIFO。结果不确定时仍不重发，持久化重试只核对原尝试。[调度回归](core/test/sms-device-admission.test.ts)
- 当前连接的新 SIM 快照提交后可以提前唤醒重新检查，心跳和周期扫描仍为兜底。快照不授予发送资格。[事件投影](core/src/devices/event-producer.ts)
- 本轮未改动 Web、演示和已发布的合成素材；复验了现有流程。[本轮验证](https://github.com/copypasteltd/SIP2IM/blob/9e69883fbc04f1d04c2c56e7f600910b52e4724f/docs/VERIFICATION.md)

### 2026-11-21 · 告警分页与确认审计

- 告警页分批读取，支持上一页、下一页和返回最新；自动刷新只请求当前页。游标保留数据库微秒时间并绑定筛选状态。旧客户端未传分页参数时行为不变。[告警接口](core/src/http/operations.ts)
- 确认仅修改开放告警。写入前复核管理员会话，状态和审计一并提交；响应不确定时读回，不自动补发确认。[告警仓库](core/src/alerts/admin-repo.ts)
- 合成演示增加告警历史第二页，回到最新后确认渠道告警并核对操作日志。[历史截图](docs/media/alerts-history.png) · [本轮验证](https://github.com/copypasteltd/SIP2IM/blob/96d6c026e9366316bdcf7ac289de1c8f91a61784/docs/VERIFICATION.md)

### 2026-11-21 · 设备配置对账与权限证据

- Core 按数据库已提交设置对账设备的心跳周期和语言。丢失 ACK 后只重试当前设置；旧连接的回执不结算新连接。限量轮转和关停排空不影响短信与通话的禁止自动重试规则。[配置任务](core/src/settings/device-config.ts)
- 仪表盘和短信权限告警采用同一套时效与判定规则。冲突观测不计入短信就绪。软件模拟器按握手和配置命令更新当前连接的心跳周期。[权限证据](core/src/devices/sms-permissions.ts) · [模拟器](tools/device-simulator/README.md)
- 本轮未改变录屏所展示的操作。保留此前合成实录，并复验演示接口。[本轮验证](https://github.com/copypasteltd/SIP2IM/blob/64940ec7edab5d06387571e0ff836ad68009a2b2/docs/VERIFICATION.md)

### 2026-11-21 · 运维告警闭环

- 补齐渠道掉线、通话失败或结果未知、设备协议不兼容及 Shizuku 自启失败告警。告警来自已有的状态证据；已确认的记录不会在同一故障内反复打开。[告警规则](docs/IMPLEMENTATION.md#设备健康与运维告警)
- 通话告警单独扫描，不阻塞命令发送或 ACK。协议告警核验设备及原凭据，不改变连接准入。[通话投影](core/src/calls/failure-alerts.ts) · [协议观察](core/src/devices/protocol-alerts.ts)
- Web 三语显示告警原因与状态。合成演示录制渠道告警确认，并保留独立的设备离线告警。[确认截图](docs/media/alerts.png) · [本轮验证](https://github.com/copypasteltd/SIP2IM/blob/291548b6af0f27229518b59a12472145928ff972/docs/VERIFICATION.md)

### 2026-11-21 · 短信回执与设备告警

- Android 以原申领的绑定、连接代次、任务和分段匹配发送回执。部分成功保留为未知，同一分段的矛盾回执由 Core 保留为冲突。精确事件重放可以补回旧投影。[Android 回执](android/app/src/main/kotlin/io/voipgw/gateway/sms/SmsSendEvidence.kt) · [Core 对账](core/src/sms/results.ts)
- 接通设备离线、SIM 未就绪、Shizuku 不可用和短信权限告警。Web 支持三语显示和定期回读。确认保留历史，恢复后可记录下一次故障。[告警规则](core/src/devices/health-alerts.ts) · [合成告警实录](docs/media/alerts.png)
- QQ 与 Telegram IPC 对齐共享 ACK、时间戳和 UTF-8 校验。内存通话夹具可以核对通话代次、精确挂断和媒体失败。真实平台业务和蜂窝音频仍待实现及验收。[QQ 适配器](adapters/qq/README.md) · [Telegram 适配器](adapters/telegram/README.md) · [测试夹具](tools/device-simulator/README.md)
- 更新中英说明、四张合成截图、MP4 和 GIF。[本轮验证](https://github.com/copypasteltd/SIP2IM/blob/f5fc23fb6ddf3e8edfc0ae924009058d3b69365e/docs/VERIFICATION.md) · [演示](README.md#快速演示)

### 2026-11-21 · 首次源码发布

- Android 将 v2 绑定请求和凭据保存在 SQLite v5 中。用户可恢复原尝试。Core 提供关联尝试的绑定结果、绑定码清单和按记录 ID 取消的管理接口。设备页新增 v2 签发、绑定记录和逐条复核取消。[Android 绑定](android/app/src/main/kotlin/io/voipgw/gateway/core/BindingReplay.kt) · [Core 绑定接口](core/src/http/binding-routes.ts) · [Web 绑定界面](web/src/features/devices/binding.tsx)
- 短信任务使用持久化调度尝试、ACK 证据、结果对账和管理员失效通知。队列按各 SIM 的可用速率重新唤醒。已确认的速率设置即时生效，提交未知时停止新的下发，直到核对并重启。短信页面支持检查待确认请求和读取已提交结果。异常入站短信提供关闭、保留和托管确认三种模式。[调度](core/src/sms/dispatch.ts) · [待确认短信](web/src/features/sms/send-sms.tsx) · [托管](core/src/devices/inbound-sms.ts)
- 管理员修改密码时，错误的原密码以 `403 OLD_PASSWORD_INVALID` 返回并保留当前会话。成功修改会使旧会话失效。通话控制在发送前复核操作会话，挂断按会话串行化。[账户接口](core/src/http/server.ts) · [通话控制](core/src/calls/web-calls.ts)
- 增加双语接入、实现说明、使用与恢复手册及发布检查。合成演示使用同一个 Web 后台构建和内存夹具，并首次提供仪表盘、绑定取消和模拟短信的合成实录。[接入](AGENTS.md) · [演示](README.md#快速演示) · [发布检查](docs/RELEASE-CHECKLIST.md)

### 验证范围

发布记录以本次构建和测试证据为准。跨版本迁移、真机、真实平台与电话音频分别验收。[本版实测记录](docs/VERIFICATION.md) · [验收清单](docs/RELEASE-CHECKLIST.md)

## English

### 0.1.5 · 2026-12-05 · Small clock skew and current receive status

- Fix fresh receive=ok snapshots leaving stale projections. Bounded positive skew≤5s normalizes probe/required-permission projections only; raw times/arrays/history remain intact. Ingress and first receipt prevent delayed freshness laundering; ordering, first-wins, legacy-poison recovery and out-of-bound refusal remain.
- v0.1.5 fixes stale probe/required-permission projections caused by a slightly fast device clock. At most5s skew clamps projection time only, retaining raw device times, permission arrays, ordering and first-wins ties; large-future timestamps, duplicates and delay never launder freshness or replay SMS. Core1734 passed/9 conditional skips; Web428, Protocol43, QQ/demo148, real-PG clock matrices/fresh/upgrade, native Linux/Windows61 each and Linux business38 passed. Official Android0.1.5/code9 passed177 tests and Lint0errors/51warnings with the original signer; version metadata only. The phone remains on the approved same-signer debug repair0.1.4/code8; no further phone update or real SMS probe occurred.
- A new natural production snapshot retained about0.77s raw skew while projected probe/permissions were receipt-bounded and fresh; mailrevision4, pairing/business data preserved. QQ/NapCat not restarted. [Acceptance](<docs/RELEASE-0.1.5.md>) · [Notes](<docs/RELEASE-NOTES-0.1.5.md>).

### 0.1.4 · 2026-12-05 · Service-SMS access and QQ first-forward races

- Distinguish general RECEIVE_SMS from verified MIUI OP_READ_NOTIFICATION_SMS. Read before targeted repair, verify effective access, never claim unknown as ready; current four-language diagnostics contain no message bodies. No READ_SMS, role changes or inbox backfill.
- Separate QQ transient busy from hard fences. Ordinary same-scope reports do not permanently suppress a new SMS; bounded settling revalidates the original pair / policy / device. Replies without explicit revalidation cannot use the new wait. Strong auth failures, disconnect, identity changes and uncertain commits stay blocked; old OTPs are never replayed.
- Actual Node 22.23.5: Core 1718 passed / 8 conditional skips; Web 428, Protocol 43 and QQ + demo 148 passed. Final Linux / Windows binaries passed 61 native checks each; the same Linux binary passed 38 synthetic business checks, and PostgreSQL 42-migration fresh install / upgrade passed. Official Android 0.1.4 / code8 passed 177 tests, Lint (0 errors / 51 warnings), original-certificate signing and version verification. Production deployed with mail revision4 and pairing/business data preserved. The phone was not updated; no real SMS / email / call probe was sent.
- [Evidence](<docs/incidents/20261205-sms-receive-forwarding.md>) · [Notes](<docs/RELEASE-NOTES-0.1.4.md>) · [Acceptance](<docs/RELEASE-0.1.4.md>).

### 0.1.3 · 2026-12-03 · Automatic invalid QQ session rebuild

- After confirmed QQ authentication failure, SIP2IM automatically retires the invalid session and rebuilds the public NapCat worker to display a fresh QR. No manual logout or unpairing is required; pairing, account, session and business data remain. The user only scans and confirms. Each confirmed failure gets one automatic rebuild; API ACK is not login.
- Migration 0042 adds one current failure marker. Under exclusive ownership, retire and audit exact old controls before listening; original unknown remains unknown. Release only an exact locally unsent claim, never repeat uncertain handoff.
- Verify fresh-worker waiting / new URL separately from same-account ready / new authEpoch / matching recovery after scanning. Private cache stores accountId only, not tickets; no old-message replay. Enabled mail revision3 remains.
- Actual Node 22: Core 1697 pass / 8 conditional skips, Web 428, QQ 134 and Protocol 43; final Linux / Windows native checks each passed 61, and PostgreSQL 42-migration fresh install / upgrade each passed. Official Android 0.1.3 / code7 passed build / Lint / unchanged-certificate signing; business UI is unchanged. Live fresh QR and automatic browser 256×256 PNG verified; scanning remains the user’s action, with no real message / call probe. [Notes](<docs/RELEASE-NOTES-0.1.3.md>) · [Acceptance](<docs/RELEASE-0.1.3.md>).

### 2026-12-03 · Repair and deploy QQ relogin feedback

- Preserve durable operation IDs through final admission, keep pending QR flow separate from authentication failure, and retain the QR during cached-online warnings. Correlated fresh offline/authentication proof remains required.
- Add precise banner navigation, bounded request feedback and exact operation/audit reconciliation. Migration0041 adds retired_unknown for explicitly retired old transports, without automatically changing unknown work or claiming success/nonexecution.
- Show fixed actionable public NapCat online/reconnecting refusals; no implicit logout, restart or cached-QR fallback. Deployed0.1.2 while preserving enabled email settings and business records. [Validation and deployment](<docs/deployments/20261203-qq-relogin-2fff7fb.md>).

### 2026-12-03 · Deployment-complete delivery and online email extension

- Persisted the user’s standing instruction: future project delivery includes verified production deployment, with backups and live checks. Report blockers and local/production revision differences. Sensitive real-message/account/destructive actions still require specific authorization.
- Deployed private source snapshot 0.1.1-email.b59280f (feature b59280f, build baede82) after a PG14.24 backup-clone rehearsal, applying production migrations38→40. Email remains disabled and unconfigured; existing records and QQ authentication block are preserved. Public assets, endpoints and device reconnect were verified. [Deployment record](<docs/deployments/20261203-email-b59280f.md>). Historical v0.1.1 assets remain unchanged.

### Unreleased · SMTP / POP3 email SMS and alerts (repository and isolated acceptance completed)

- Add independent `/email` admin and `/api/email` configuration / connection-check / signed-generator APIs. Master and all three features (new-SMS forwarding, mail-to-SMS commands, alerts) default off. Email is not a QQ/TG voice platform and does not change Android protocol. Existing four-language / theme / narrow-screen UI shows fixed original-SMS / current-alert results.
- Require hostname / certificate-validated TLS≥1.2 or mandatory STARTTLS, no plain / downgrade. From is a filter, not authentication; three-line HMAC binds installation / epoch / keyId / UUID / expiry / device / SIM. Admin generation returns text only, no send / enqueue; no standalone signing CLI exists.
- Require complete matching POP3 UIDL / LIST, baseline-only first poll, maximum 2048 mail / 128 KiB each / 16 new per poll, no DELE / RSET / LRU. SMTP confirms durable original-row handoff before a single write; final 250 is upstream acceptance, delivery unobserved, no unknown / rejection retry.
- Dedicated write-only secrets: Web blank keeps / null clears, GET returns set booleans only. Admin-session / CAS / ownership guards apply. Every successful save changes epoch / keyId, resets baseline and retires old queued authority; uncertain write requires original readback / investigation, never blind resubmit.
- Additive 0039 / 0040 retain fixed current state / deduplication on original SMS / task / active alert, no old-NULL backfill, mail archive / delivery history / body copy / log (D08). Only new open alert INSERT creates intent; same-scope, prior-accepted active episodes may remind. Unknown / rejection / suppression / acknowledgement / resolution stop reminders.
- See [operations / API](<docs/EMAIL.md>) and the [separate acceptance ledger](<docs/EMAIL-ACCEPTANCE.md>): Protocol 43, Core 1681 pass/8 conditional skips, Web 392, two real local PG tests and strict builds passed; historical 0.1.1 counts are not email proof. No reply to a security question is not consent. No real mailbox / mail / SMS / call test, production deployment, phone change or release / old-asset replacement is claimed.

### 0.1.1 · 2026-12-03 · Business health repair (integration pending)

- Layer health: legacy `/api/health` stays DB / IPC-only with a legacy scope, not all-business monitoring; `/livez` is process-only and `/readyz` checks Core DB / ownership (200 / 503). Authenticated `/api/business-health` and per-channel `businessHealth` share one projection.
- QQ keeps bounded structured results. Confirmed w21 / kernel -10003 durably blocks same-account new outbound actions; restart, online, old success and login / start ACK cannot clear it. Recovery requires fresh public-QR completion for the original operation / account / connection and remains business-unverified. No periodic real-message probe or old-message resend; live account recovery is separate operations.
- 0037 stores fixed current channel health; 0038 adds fixed QQ / Telegram results to original received SMS, totaling **38 migrations**. Legacy NULL is unobserved, not queued; new intents are single handoff / noRetry. No new log, delivery ledger or body copy (D08).
- Header, banner, dashboard, channels and SMS details align four-language Graphite light / dark / mobile semantics. An enabled old QQ adapter without evidence is unknown / legacy, never green. Acceptance is not delivery and text does not establish voice.
- Version 0.1.1 aligns Bun Linux / Windows, Web, backend source and release APK **code 5**. Android changes version metadata only, retains the release certificate and can upgrade same-certificate release code 4. Debug is incompatible: never uninstall or clear data. v0.1.0 reports and assets remain historical.
- Confirmed actual Node 22.23.5: Protocol 41/41, QQ 94/94; Core 193 files / 1389 cases: 1383 pass / 6 conditional skips, exit 0. Two real-PG integrations passed separately; final Linux / Windows binaries each passed 54 checks, and the same Linux binary passed 38 synthetic business checks. Eight Web health views were captured. Final Web passed 49 files / 339 cases, exit 0, with types and four-language checks passing. APK and archives / publication remain pending; see [acceptance](<docs/RELEASE-0.1.1.md>). No production recovery is claimed.

### 0.1.0 · 2026-12-02 · First formal release

- Add a four-language first-run wizard and embedded installation guide with a local initialization key, read-only database test, empty-database migrations, Argon2id administrator creation and durable completion fencing. Initial configuration keeps the actual listener; installed or broken configurations never reopen setup writes.
- Ship Linux x86-64 and Windows x64 self-contained Core/Web binaries with 36 migrations and the native password module. Node/npm is not required; PostgreSQL and platform components remain separate. Include independent Web and complete backend source/Node dist bundles, install scripts, dependency licenses, hashes and verified release automation.
- Rewrite How to start, install, upgrade, backup, removal and troubleshooting in both languages. Refresh 49 Admin, 13 release-signed isolated QA physical-device and eight actual installer screenshots; distinguish synthetic records from real communications acceptance.
- Sign Android 0.1.0 / versionCode 4 with a dedicated release certificate and pass signature/Lint checks. The QA install is separate from the existing debug gateway and preserves its binding and queue. Final Linux and Windows artifacts each pass 33 native dedicated-database checks. See [release acceptance](docs/RELEASE-0.1.0.md) for scope and limits.


### 2026-12-02 · 02 Soft Pillow across all platforms

- The approved `02-soft-pillow.png` now supplies Android, console, favicon, README and shared branding. The canonical master and Android alias have the same hash; the original T13 remains archived only.
- Regenerated all five density sets of legacy, round and adaptive launcher icons plus the in-app mark, and added the colour notification large icon. Platform-required adaptive/Apple backings and the monochrome notification small icon remain; other PNG exteriors including the bottom stay transparent.
- Console sidebar/sign-in use contain without another corner mask; brand URLs are versioned for cache refresh. Includes reproducible exporters, APK pixel verification and a derivative hash manifest. versionCode is 3 with the existing signing identity; business behaviour and binding data are preserved. The Android build, 123 tests and all 16 packaged raster pixel checks passed; in-place upgrade is online. Current native captures redact SIM numbers, while pre-pillow binding/history examples are explicitly archived.

### 2026-12-02 · App scheme 2 delivery

- Completed the status ring, server/heartbeat/name, today’s counts, SIMs, recent calls/SMS, settings shortcuts, fixed pause/resume, six-box code and in-app scanner; scanning only prefills a draft and still requires confirmation. Checks now has a ring summary, count tiles and expandable rows including MIUI/HyperOS guidance.
- System/light/dark and Simplified/Traditional Chinese, English and Russian resources are aligned; fixed long labels, custom text scaling, legacy system-bar contrast and landscape actions. The chosen clay artwork supplies launcher, adaptive, round and in-app icons.
- The read-only device overview is restricted to the authenticated device, with disabled/revoked/in-flight revocation checks, half-open local-day bounds, 20-row limits and no-store. The app cancels late reads and fences replaced bindings; failed/expired data stays unknown.
- Passed 123 Android JVM, 59 endpoint and 23 related Web session/navigation tests. An isolated native QA install covered unbound views, themes/locales, camera permissions, history, 1.3× text and landscape. The final APK upgraded the existing phone without clearing its binding and is online. See [delivery evidence and limits](docs/design/20261202-App方案2交付验收.md) (Chinese).

### Unreleased · Admin visual direction

- The logo is concept T13 (clay style: phone handset → Telegram paper plane), and the product is named SIP2IM throughout. The console gains a favicon, Apple touch icon and 192/512 icons, uses the mark in the sidebar and on the sign-in page, and its page title is now SIP2IM. Assets and the original concept are in `docs/media/brand/`.
- The console adds a Russian interface (Русский): 854 strings with Russian plural forms, selectable in the top bar, on the sign-in page and under Settings → Interface. Core's `PUT /api/auth/locale` accepts `ru`. The locale check now compares keys and `{{placeholders}}` across all four languages and requires the Russian plural forms. The bot reply language stays Simplified Chinese, Traditional Chinese or English.
- The synthetic demo serves the brand icons and supports Russian; the capture script adds 3 Russian screenshots; README adds the logo, Russian screenshots and the four-language note.
- The Android gateway app follows the chosen "light status ring" scheme and is renamed **SIP2IM**:
  - Three tabs: **Status** (large status ring, connection / permission / Shizuku tiles, binding, pause switch), **Checks** (an "N OK · M need attention" summary, then cards for permissions, background and battery, Shizuku and exit history, each row with a status dot) and **Settings** (appearance, language, SMS, binding, about).
  - New light and dark themes: System / Light / Dark, with matching status and navigation bars.
  - Russian added: Settings offers Automatic / 简体中文 / English / Русский. Automatic keeps the previous behaviour (the console-provided language, otherwise the system); all 157 interface strings are translated.
  - A language chosen in Settings takes precedence over the console-provided one and affects only this phone.
  - All controls (buttons, fields, switches, radios, segmented controls) are redrawn with the Graphite tokens on native widgets, still from Android 4.4.
  - Binding, start, retirement logic and safety checks are unchanged.
- Reviewed the console against the design reference and fixed the gaps:
  - Top bar: shows the page title (a "Devices / Detail" trail on detail pages), then search, adapters, live connection, language and Send SMS.
  - Sidebar: the brand reads SIP2IM, with account, theme and sign-out at the bottom.
  - Dashboard: now follows the reference with an alert strip, six KPI tiles with sparklines, the activity chart beside the channel list (QQ / Telegram / SIP / SMPP), and recent SMS and call tables.
  - Device detail uses two columns; settings gain a section index.
- Controls redrawn:
  - Selects share one chevron and border.
  - Checkboxes, radios and switches follow the design tokens.
  - Buttons share one height, spacing and danger style.
  - Form fields keep a readable width in wide cards.
- Channels page reorganised:
  - Inbound-platform choice cards sit at the top.
  - QQ and Telegram each get one card with Status, Sign-in and pairing, and Settings columns.
  - The former mixed "platform account settings" form is split into each platform's card, with separate saves: QQ has its enable and private-chat switches, Telegram its bridge account and features. A save sends the other platform back exactly as the server stored it, so it is never changed by accident.
- Phones (≤ 860 px):
  - The sidebar becomes a Navigation menu that also holds account, theme and sign-out; the top bar is reduced to icons.
  - KPI tiles use two columns; tables and tabs scroll sideways.
  - Fields use 16 px text so iOS does not zoom; touch targets are at least 40 px; safe areas are respected.
- README adds phone screenshots and updated Channels, Dashboard and Settings instructions; the capture script adds 14 phone screenshots.
- The admin console now follows the Graphite specification: all design tokens are replaced, with dark and light themes plus a follow-the-system option (sidebar button or Settings → Account → Theme); sidebar navigation gains line icons and `G`-prefixed shortcuts; a `Ctrl/⌘ K` command palette is added; buttons, forms, cards, tables, status, tabs, dialogs, SMS bubbles and the sign-in page are redrawn to the specification; reduced motion and print styles are supported. Page structure and business logic are unchanged.
- The dashboard has a new "SMS and call activity" chart (24 h / 7 days / 30 days, with a data table for screen readers) and a "SIP / SMPP access" panel. Core adds the read-only `GET /api/dashboard/series`, which aggregates the existing SMS and call records by hour or day, aligned to a requested time zone, with no new storage.
- The synthetic demo now covers access management, recordings, platform account settings and chart data; the new `tools/demo/screens.mjs` captures 32 console screenshots in both themes. README gains an "Admin console" section with every screenshot and how to use each page.
- Added the [Graphite design specification](docs/design/20261201-Graphite设计规范.md) (Chinese): "minimal dark, Linear-like" was chosen from 20 directions and given a matching light theme. It covers the theme mechanism (system / light / dark), color scales and semantic tokens, status and chart colors, a contrast check for every pairing, type, spacing, motion, layout, components, page patterns, accessibility, implementation phases and the mapping from the old tokens. A ready-to-use token file `docs/design/graphite-tokens.css`, a reference page and light and dark renders are included; front-end code is not changed yet.
### Unreleased · SIP outbound fix

- README (both languages) has a new "SIP and SMPP access" section: connection settings, dialing rules and SIP responses, a SIP standards table (supported: RFC 3261, Digest, SDP, 100rel, session timers, rport, RFC 4733, MESSAGE and more; not supported: TLS / SRTP, REFER, SUBSCRIBE, ICE, T.38, video, IPv6), SMPP v3.4 support, interoperability results, the audio path and known limits; status, features, deployment (`sip2im-frpc`), troubleshooting and risks are updated.
- SIP calls refused for missing permission or a disabled account now get 403 (previously a normal clearing); rejected, unanswered, busy and unreachable cellular outcomes map to 403, 480, 486 and 503.
- Android: bridged calls no longer switch to `MODE_CALL_REDIRECT`. In that mode the track reached Telephony Tx, but this phone's (Qualcomm) audio HAL did not mix it into the call, so the far end still heard nothing. The call now stays in `MODE_IN_CALL` with the track pinned to Telephony Tx, which the HAL serves through its in-call music uplink path; the far end hears the gateway audio together with the gateway phone's own microphone.
- Android: audio for the far end played out of the phone earpiece instead of the call uplink. The phone's audio policy log shows the track was created before switching to `MODE_CALL_REDIRECT` and was therefore assigned to the earpiece (and later the speaker). The mode is now switched first, the track is pinned to Telephony Tx, and it is rebuilt once if it still does not use Telephony Tx.
- Android: bridged calls are no longer muted. Telecom mute reaches the modem uplink and silenced the audio injected through call redirection as well, so the far end heard nothing from the gateway side (the phone's telecom log shows `MUTE_ON` on every bridge). In redirection mode the phone microphone is already replaced by the injected track. The new APK is installed on the gateway phone.
- Fixed all gateway audio towards Asterisk being lost: Asterisk 18.10 external media does not accept slin16 (no payload type maps back to it), and a "slin" channel is actually carried as μ-law. Core now exchanges G.711 μ-law (payload type 0, 8 kHz, 20 ms) with Asterisk and regroups received packets into 20 ms frames; a 440 Hz tone echoed through Core via `*44` returns unchanged.
- Call recording is switched on in the server's Access settings.
- Fixed SIP calls being silent on the SIP side after connecting: Asterisk 18.10's `bridge_simple` dropped voice frames written to the PJSIP channel when bridged with an external media channel. That module is no longer loaded and bridges use `bridge_softmix`; `transmit_silence` is off, and inbound calls are answered with a single codec (`incoming_call_offer_pref = local_first`) so clients do not re-INVITE to lock one.
- New diagnostic numbers that place no real call: `*43` echoes inside Asterisk, `*44` echoes through the Core media path and `*45` plays a 1 kHz tone; `GET /api/access/diagnostics` returns media counters for live and the last 10 calls (in memory only, never written to files or the database).
- Fixed SIP outbound calls always failing (`MEDIA_FAILED` in call records): Asterisk's external media module `chan_rtp` depends on `res_rtp_multicast`, which was not loaded, so `chan_rtp` did not load.
- After a Core restart the current registrations are read from Asterisk at once, so SIP accounts count as online without waiting for their next registration refresh.

### Unreleased · Public access and SMS send path

- New `deploy/frpc-setup.sh`: runs frpc 0.72.0 on the server as the user service `sip2im-frpc` (checksum-verified, no logs) and forwards the SMPP, SIP and RTP ports through FRP with identical public ports; SIP keep-alives now run every 25 seconds to hold FRP's UDP mappings.
- Android: SMS is sent as the Shizuku shell identity only on Xiaomi MIUI / HyperOS while "system optimization" is on; otherwise the normal send path is used (the previous build always preferred the shell identity).

### Unreleased · External SIP / SMPP access

- New console Access page: multiple access accounts with separate SMPP and SIP credentials (generated, shown once); per-account permissions to send SMS, receive SMS, call out, answer inbound calls and use SIP MESSAGE; allowed SIMs, default sending SIM, optional IP allow list and expiry; live sessions can be disconnected; a per-SIM inbound call target (voice platform or a SIP account); adjustable access SMS queue limit and call record retention.
- New SMPP v3.4 server (port 47870, plain TCP): bind authentication, submit, concatenation, GSM 7-bit / Latin-1 / UCS-2, scheduled delivery and validity, submit_multi, query, cancel and replace of queued messages, push of inbound SMS and delivery receipts (kept 24 hours while the client is offline), PROXY protocol for the real source address.
- New SIP access: Asterisk 18.10 on the server (`sip2im-asterisk`, port 47880 UDP/TCP, RTP 47900–47939) handles the protocol while Core orchestrates calls; registration, SIP calls to cellular (`1*` / `2*` prefixes pick the SIM), cellular calls to a chosen SIP account, RFC 4733 DTMF and SIP MESSAGE. Calls are now one per device, so different devices can call at the same time.
- Every SIP / SMPP call (connections, authentication failures, submits, queries, pushes, registrations, dials, hang-ups) is kept in Call records, filterable and exportable as CSV, and purged by the retention setting (D15).
- Optional call recording (WAV, 16 kHz stereo), played, downloaded and deleted under Recordings and never deleted automatically (D18, D25).
- Deployed on the server; registration, binds, authentication failures and refusal paths were checked. Per D24 no real SMS or calls were tested.

### Unreleased · SIP / SMPP plan, fourth round

- Records D30–D33: the API SMS queue limit is adjustable in the console (default 10); recordings get no disk-space checks; client software is provisionally the second and third ranked options in each category, with connection parameters; FRPC runs on Local-server under the user’s control, and a busy voice platform without a SIP target leaves the call to the phone.

### Unreleased · SIP / SMPP plan, third round

- Records D25–D29: recordings have no retention period and are kept or deleted by the administrator under Recordings; FRPS runs on the user’s public server and FRPC locally; a busy voice platform hands the call to SIP; each SIM queues at most 10 pending messages; all other questions take the suggested defaults. The plan adds remaining questions R1–R4 and a client software menu ranked by adoption, with GitHub or official links.

### Unreleased · SIP / SMPP plan, second round

- The plan reflects the user’s second-round decisions: optional call recording (D18); no quotas, destination limits or lockout (D19); concurrent calls per device (D20); scheduled delivery (D21); FRP forwarding to `sip-core.mwm.mom` (D22); ports SMPP 47870, SIP 47880, RTP 47900–47939 (D23); no live testing (D24). Section 16 adds open questions and a client software menu.

### Unreleased · SIP / SMPP access plan

- Added the [20261201 SIP / SMPP access adaptation plan](docs/20261201SIP-SMPP接口接入适配方案.md) (Chinese): access accounts and permissions, an SMPP v3.4 server, SIP access through Asterisk, call records, ports and forwarding, security measures, development path and acceptance. The resolution charter adds D15 (SIP / SMPP call records are outside D08), D16 (no TLS) and D17 (offer SIP and SMPP interfaces). Plan only; not implemented.

### Unreleased · SMS through Shizuku (not verified on the device)

- Android now prefers sending SMS through the system SMS service as Shizuku’s shell identity (uid 2000), avoiding the per-message consent screen MIUI / HyperOS shows for third-party apps; the app’s own sent and delivery callbacks still arrive. It falls back to the original path only when the request provably never reached the system; an uncertain call is treated as an unknown outcome and never resent. Compiled and unit-tested; not yet installed on the phone or verified with a real SMS.

### Unreleased · README rewrite and diagrams

- The bilingual README is rewritten for the current implementation: status, features, architecture, deployment topology, core flows, records and privacy, getting started, phone setup (MIUI / HyperOS), QQ / Telegram commands, troubleshooting, roadmap and documentation map.
- New `docs/diagrams/`: system overview (Archify, with source locations), deployment topology (editable draw.io), inbound call sequence and SMS task states (Archify), plus Mermaid capability map, SMS command flow, outbound call sequence and Gantt roadmap in the README.

### Unreleased · Show why QQ refused a login

- When QQ refuses a scanned login (for example risk-control error 168), the attempt ends at once and the console banner and QQ card show QQ’s own message instead of waiting for the code to expire.

### Unreleased · Friendlier QQ commands

- QQ SMS commands also accept “发送” and “发短信” besides “短信”; the paired user now gets the list of commands for unrecognized text, and an explanation when SMS commands are disabled, instead of silence.

### Unreleased · QQ QR refresh

- A Refresh QR code button now sits next to the QQ sign-in code, and every sign-in or refresh asks NapCat for a new code. An expired code returns the account to logged out with a reason, so sign-in can start again (previously the state stuck at error and the button stayed disabled).

### Unreleased · QQ online state and offline reason

- The QQ adapter heartbeats every 10 seconds with NapCat `get_status` (the QQ kernel online flag); when OneBot is closed it asks the NapCat WebUI to tell “not logged in” from “NapCat not responding”. A NapCat `bot_offline` notice (QQ forced logout) is reported with QQ’s own title and description as the reason.
- Core keeps the current state’s detail and start time on each channel (migration 0032, overwritten in place, not a log); QQ account login, pairing, SMS commands and forwarding no longer read as “unsupported”.
- Every console page now shows a banner when an enabled platform account is down or its adapter is not connected, with state, start time and reason, linking to Channels.

### Unreleased · MIUI hidden SIM fix

- When MIUI’s “read SIM info” switch (app-op 10032) is set to ignore, the system returns an empty SIM list to the gateway, so it reported no SIM and could not send SMS. The periodic Shizuku check now turns that switch back on when it finds it off. The SMS capability probe and the pre-send check now also accept `FEATURE_TELEPHONY` (MIUI 14 omits the Android 13 messaging feature although SMS works; sends were previously refused with `CAPABILITY_UNSUPPORTED`). After queueing a QQ SMS command, the device’s final result (sent, delivered, failed or unknown) is now replied to the sender, without resending.

### Unreleased · SMS permission self-repair

- The gateway phone’s RECEIVE_SMS permission had been revoked by the system (MIUI), so inbound SMS never reached the gateway or got forwarded. Every five minutes the Shizuku side now checks the SMS, phone and notification permissions, SMS app-ops and the call companion setting, and repairs only what is missing; a healthy state is left untouched (the companion setting is never cycled during a call).

### Unreleased · Pairing code display fix

- The console’s Generate pairing code showed “issuance result unknown” because the expiry timestamp had a fractional millisecond; it is now whole milliseconds. Adds `deploy/napcat-build.sh` (source-built NapCat with the voice bridge plugin allowed).

### Unreleased · QQ private voice (I6 voice, re-sourced)

- The QQ adapter gains private voice through the separately installed KoishiRTC QQ bridge (NapCat plugin plus the official AVSDK host): it dials by QQ number and reports connected only when the bridge reports the native room connected; call audio is exchanged with Core as 48 kHz/20 ms frames through two virtual devices of a private PulseAudio. The server now runs official QQ 3.2.35-54395 with a source-built NapCat; the setup script becomes `deploy/qq-setup.sh`. Real calls are not yet verified.

### Unreleased · QQ private text and record cleanup (I6, T1.4, T1.8)

- The QQ adapter gains a NapCat (OneBot 11) backend for QR login and private messages; Core gains QQ private pairing, SMS commands, call requests and SMS forwarding, each switchable in the console. A server setup script `deploy/qq-napcat-setup.sh` is added (loopback ports only, no logs). The retention sweep removes stale platform message receipts, legacy inbox tables and login recovery rows. QQ voice is not offered in this release.

### Unreleased · Platform-initiated outbound calls and call records (T7.2)

- When the voice platform’s paired user privately sends “拨打 <number>” (or “电话”/“call”), the gateway rings that user first and only after they answer places the cellular call on the default device’s default SIM and bridges it; nothing is dialed if they decline or do not answer within 30 seconds. Inbound and outbound calls record platform, answer time and end cause.

### Unreleased · Telegram voice and inbound call bridge (I5, T7.1)

- The Telegram adapter gains NTgCalls private voice calls: connected is reported only once media is up, and audio is exchanged with Core as 48 kHz/20 ms IPC frames. Core gains the inbound bridge: a cellular call first rings the voice platform’s paired user and is answered only after a real connection, then audio is bridged; a decline or 30-second timeout rejects the cellular call, an early caller hangup cancels the platform call, and calls are left alone while the platform is not ready. Real calls are not yet verified.

### Unreleased · Android call control and call audio (I4)

- On Android 13+, a Telecom companion InCallService reports incoming calls and call state and answers, rejects, hangs up, dials and sends DTMF without replacing the default dialer. A Shizuku shell process captures call downlink and injects uplink, exchanging 16 kHz audio with Core over the `/ws/media` device leg, with the handset muted while bridged. The shell process grants call permissions, sets the companion override and repairs MIUI SMS app-ops. Real calls are not yet verified.

### Unreleased · Platform accounts configured in the console (D10)

- The Channels page gains Platform accounts: Telegram API ID, write-only API hash, the bridge account’s numeric ID and feature switches, plus the QQ switch. Settings go to a private `platforms.toml` next to the main configuration, and the Core and adapters restart to apply them. The server gains a user-level Telegram adapter service.

### Unreleased · Binding recovers after the process is killed

- When Android killed the process, the local binding stayed OPEN and locked the gateway for manual reconciliation. Each new process now returns such a leftover OPEN row to IDLE before opening any connection and reconnects; terminal and pending rows are unchanged.

### Unreleased · Inbound SMS quarantine removed (D08 step 5)

- Inbound SMS is no longer quarantined: characters PostgreSQL cannot store become U+FFFD, part counts are capped at 255 and oversized senders are shortened, and the message is stored and acknowledged as an ordinary received record, so one unusual SMS cannot block the device queue. Migration 0031 drops the custody tables; custody modes, export endpoints and the SMS-page panel are removed. Exact replays after device-event cleanup are still duplicates.

### Unreleased · Events kept only while reconcilable (D08 step 4)

- The retention sweep deletes device events older than three hours and call events of calls that ended over an hour ago with a definite outcome; call sessions and leg summaries remain.

### Unreleased · Pairing keeps current state only (D08 step 3)

- Remove the pairing history endpoint and channel-page history; the retention sweep deletes pairing attempts older than an hour, used or expired codes, and revoked pairs no longer referenced by a command record.

### Unreleased · Alerts and notifications keep current state only (D08 step 2)

- Add a 10-second retention sweep that deletes alerts resolved for more than ten minutes, acknowledged call-failure alerts, and settled Telegram SMS notifications, pairing replies and SMS-command replies. Migration 0030 stores the failure-alerted flag on the call record so deleting an alert cannot re-alert, and cascades alert notifications.

### Unreleased · 20261130 iteration documentation set

- Add the `docs/20261130迭代/` set: decision-to-requirement mapping, baseline and gaps, development rules, task-level paths for I0–I7, interface and data changes, testing and acceptance (known failures and a draft dial approval list), Local-server deployment and log removal, and progress and risks. Documentation only.

### Unreleased · Operation audit removed (D08 step 1)

- Remove audit writes from settings, device rename and revocation, SIM number and review, alert acknowledgement and Telegram pairing issuance, plus the after-response audit hook, `GET /api/audit-logs` and the admin audit page; administrator session rechecks remain. Migration 0029 drops `audit_log`. Tests now assert that no audit is written.

### Unreleased · 20261130 system iteration plan

- Add execution plan 22: measured baseline of the repository, gateway device and Local-server, iterations I0–I7, the D08 table disposition list, deployment and test flow; live call validation is batched into one final approval. Documentation only.

### Unreleased · G0 device probe

- Add a disposable shell probe: on the current Android 13 device `isPstnCallAudioInterceptable()` is true, and during one real call downlink capture showed speech levels while uplink writes were accepted; far-end audibility is unverified. Record D12: every outbound call now needs separate approval.

### Unreleased · Runtime logging disabled

- Per D03/D08, Core request and diagnostic logging is off and startup/shutdown failures no longer write to stderr (exit codes only); the `[log]` setting is accepted but ignored. Android SMS persistence failure logs are removed and the systemd templates discard stdout/stderr. Also fixes the Core typecheck errors. Removal of audit and history records follows separately.

### Unreleased · Feasibility-first plan

- Add plan proposal 21: public feasibility evidence for Telegram calls, Android 13+ call audio interception and the QQ AVSDK bridge, a spike-first milestone order, simple-path rules, and a table of 24 conflicts and pending decisions. Documentation only; no device, account or server was accessed.

### Unreleased · NapCat login observation foundation

- Add a transport-injected NapCat WebUI QR and login-status observer, standalone qrcode PNG encoder and login controller; none is wired into the adapter, and scanning or actual accounts have not been verified.

### Unreleased · Offline Telegram PCM framing

- Add a standalone 48 kHz mono S16LE byte-stream framing utility for 10 / 20 ms frames and truncation detection; no platform audio wiring or voice capability is enabled.

### Unreleased · Telegram contact prerequisite

- Process new Telegram pairing only when inbound contact evidence is explicitly true; non-contacts and unknown observations do not consume a pairing code, while exact previously completed receipts remain replayable. Test startup capability negotiation separately from live IPC scope authority; no real-account acceptance was performed.

### Unreleased · 20261130 resolution charter

- Record current user decisions on QQ/TG, groups, hosting, devices, incoming calls, and logging, alongside applicable instruction boundaries; distinguish objectives from implementation and verification.

### Unreleased · Build fixes

- Fix SMS history SQL string and settings JSX syntax, plus settings write and Telegram notification state type errors. Built protocol, Core and Web in an isolated Linux environment and ran focused tests.

### Unreleased · Revocation audit, compact navigation and Android exits

- Device revocation and its audit commit together under the original administrator session. Unconfirmed commit or cleanup requires reconciliation, not a repeated DELETE. Compact screens use a collapsible navigation with the same routes and alert badge. Android can show a bounded, on-demand read of its own abnormal exits without stack traces, crash capture or upload. Source review only.

### Unreleased · Screen locale, open alerts and SIM audit

- Manual and conditional SIM number updates and SIM review now record audit entries in the write transaction without logging numbers or field values. Android refreshes the status screen language from its current binding when idle without replaying startup or binding. The open-alert badge uses a bounded read scoped to the original session and leaves unavailable counts unknown. No runtime checks ran.

### Unreleased · Boot readback, settings feedback and rename audit

- Android shows a binding-scoped boot-request record and read-only power-policy hints; framework acceptance is not a connection. Conditional settings feedback distinguishes matching readback, a confirmed commit with different current values, failed readback, and an uncertain write. Both device-rename paths commit a minimal audit record in the rename transaction; unrelated legacy audit paths are unchanged. Source review only.

### Unreleased · SMS wake, call prerequisites and offline audio

- Android can opt in per binding to one restricted foreground-start request after storing an incoming SMS. Read-only call prerequisites now distinguish voice support, Telecom visibility, and dialer-role observations without enabling controls. The offline WAV tool reports level, clipping indicators and relative sample offset without live media or device acceptance. Source readback only.

### Unreleased · Device commands, locale writeback and offline checks

- Added bounded typed Android command ingress and dispatch without enabling calls or changing the original SMS/ACK authority. Header and account settings share the session-scoped locale write gate. Added a plan-by-default native component check entry and direct npm license-declaration inventory. No checks, builds or live acceptance were run.

### Unreleased · Android binding retirement, channel status and signing

- Added explicit Android foreground retirement without queue or start-intent transfer, independent read-only channel status, the repository display version, and opt-in local release signing. No tests, builds, migrations, signing or live verification ran.

### Unreleased · Telegram incoming SMS and alert notifications

- Admin call detail now shows stored summary fields, each leg’s times and cause, and exact event-to-leg links. It makes no audio request and sends no command.

- Added separate default-off SMS forwarding and alert pushes. SMS requires newly recorded admin consent; reminders require a prior confirmed platform acceptance.
- Added a pairing-scoped delivery ledger and admin readback. Unknown attempts are not replayed and acceptance does not prove reading. No QQ delivery, tests, builds, migrations or live acceptance.

### Unreleased · Telegram private SMS commands

- Added default-off private SMS commands with current-pair authorization, default or explicit SIM selection, durable deduplication, existing SMS dispatch, localized replies with request IDs, and admin task readback.
- Revocation fences tasks not yet handed to the device; uncertain original outcomes are not replayed. No incoming SMS or alert forwarding, QQ backend or voice. Source and docs only; no tests, builds or migration runs.

### Unreleased · Telegram text pairing loop

- Added default-off Telegram private-chat pairing: admin issuance and audit, account-bound redemption, durable deduplication, pairing readback and localized replies.
- Requires a controlled Linux persistent account and the current IPC link. General platform messages, SMS forwarding, the live QQ backend and voice remain open work. Unknown reply outcomes are not replayed.
- Source and documentation only in this working tree. No build, tests, migrations or live platform access. [Development status](docs/DEVELOPMENT-STATUS.md)

### Unreleased · SMS and device development

- Android adds conservative SIM observation and change hints, a final slot/subscription recheck and optional number/Shizuku grants. Inbound broadcasts retain observed evidence without inferring card identity.
- Local carrier reporting is off by default and uses independent eligible 3GPP final evidence for the original attempt. No report causes no replay. Web can open the original SMS conversation directly.
- Shared binding, conditional SIM and login challenge validation now back the routes. Settings and inbound-platform updates recheck the session and write audit in the transaction. Source and documentation only; no subsequent verification. [Development status](docs/DEVELOPMENT-STATUS.md)

### Unreleased · First development backlog slice

- Android adds binding-link prefill, foreground connection phases, on-demand permissions and read-only SMS capability observations tied to the original binding. It does not send a probe SMS or enable call control.
- Core adds guarded default devices and SIMs, freshness and post-commit read hints. The console adds read-only pairing history, audit filtering, sign-in lockout countdown, device and alert detail, and SMS segment estimates.
- Telegram adds opt-in private configuration and guarded Linux persistence. Added versioned packaging, a loopback config and isolated-service templates. Core platform messaging, pairing redemption, forwarding and voice remain disabled.
- Reorganized the bilingual README. This source and documentation pass did not run builds, tests, migrations or acceptance. [Development status](docs/DEVELOPMENT-STATUS.md)

### 2026-11-21 · QQ and Telegram IPC report ACK deadlines

- Each client starts a ten-second monotonic window at its local write. Only an ACK processed before expiry and matching the report ID and current connection settles the report; a delayed timer cannot admit a late positive or negative ACK. Timeout leaves the outcome unknown and does not replay the report. [QQ client](adapters/qq/src/main.mjs) · [Telegram client](adapters/telegram/src/voipgw_tg/client.py)
- Telegram shares the window between write-buffer draining and ACK handling rather than starting a second countdown. Connection closure or startup cancellation cleans up that connection’s pending reports and local waits. Retired connections cannot settle a replacement. Core account operations, framing, and platform capabilities are unchanged.
- Native offline checks and the retained synthetic walkthrough were reverified. No live platform, handset, database, or deployment acceptance was performed. [Verification](docs/VERIFICATION.md)

### 2026-11-21 · Core adapter account command ACK deadlines

- Core allows ten seconds on a monotonic clock from the start of the local IPC write. A matching ACK processed at or after that deadline cannot change the original timeout outcome, even if the timer has not run. The evidence window ends 30 seconds after the original cutoff, not 30 seconds after the callback. [Adapter sessions](core/src/channels/adapter-manager.ts)
- Within the evidence window, a positive first matching ACK on the same live link can only record evidence for the original operation. An administrator must still release it explicitly. A late NACK does not record evidence; expiry or link replacement ends admission. No automatic replay, wire change, or new capability. [Platform login recovery](docs/platform-login-recovery.md)
- The demo, screenshots, and recording are unchanged and do not show live platform sign-in or late ACKs. [Verification](https://github.com/copypasteltd/SIP2IM/blob/ace8893b12f4925003a96cd98f740978da93ec90/docs/VERIFICATION.md)

### 2026-11-21 · Core device command ACK deadline

- A ten-second monotonic window starts at local command submission to the device socket. Only a matching ACK processed on the current attachment before the deadline settles the command. At expiry, positive and negative ACKs both time out even if the watchdog has not run. A retired timer or send cleanup cannot settle a replacement attempt. [Device commands](core/src/ws-device/commands.ts)
- Production SMS uses the transport ACK deadline instead of a competing dispatch timer. Without an eligible ACK, the original claimed attempt remains `unknown` and is not resent; a separate matching device result can still reconcile it. An ACK does not establish SMS delivery or call completion. [SMS dispatch](core/src/sms/dispatch.ts)
- Core, Web, and the existing synthetic demo were rechecked. The retained media are unchanged and do not show real device command outcomes. [Verification](https://github.com/copypasteltd/SIP2IM/blob/7ff9726ff2a45572fe65ccce9da2014335fab85b/docs/VERIFICATION.md)

### 2026-11-21 · Core device handshake and takeover deadline

- One five-second monotonic window starts when Core accepts `/ws/device` and covers `hello`, token verification, the current configuration read, and the serialized takeover. A candidate that has expired before takeover cannot evict the incumbent, send `hello.ok`, or register as a command target. [Device sessions](core/src/ws-device/session.ts)
- A newer timely authentication still fences older candidates even if its later work expires. Shutdown retains the deadline and joins admitted lookups and device-lane work. Close codes, wire format, and device ACK semantics are unchanged.
- Core, Web, and the existing synthetic demo were rechecked. Screenshots and recordings are unchanged and do not substitute for handset or deployed proxy acceptance. [Verification](https://github.com/copypasteltd/SIP2IM/blob/7b658f2d1f8c1e42298a05df076e7d586fe0131a/docs/VERIFICATION.md)

### 2026-11-21 · Core admin first-auth deadline

- Core starts a five-second monotonic deadline when it takes ownership of an admin WebSocket. It checks the deadline at message admission, queued processing, before the auth lookup, and when it settles. Expired first auth closes with `4401`; a delayed timer cannot turn an expired result into a subscription or a queued `pong`. [Admin sessions](core/src/ws-admin/session.ts)
- Shutdown freezes new work but retains the deadline and joins admitted lookups. When first auth finishes on time, admitted heartbeats still recheck the session. Revocation or a previously observed close is not overwritten by a late result. The wire format, client retry, and write semantics are unchanged.
- Core, Web, and the synthetic demo were rechecked. The retained recording is unchanged and does not show the server-side timing race. [Verification](https://github.com/copypasteltd/SIP2IM/blob/94e19f318277d495fc984be5dd88bb108b3fdc80/docs/VERIFICATION.md)

### 2026-11-21 · Web admin connection timeout recovery

- WebSocket open and the first `pong` have separate ten-second deadlines. Subsequent liveness uses a 60-second monotonic window with at most one unanswered `ping`. Timeout, error, or send failure retires the attempt locally without waiting for a close callback, then retries with 1–30 second backoff. [Admin socket](web/src/realtime/admin-socket.ts)
- Only the current admin session and socket can accept hints. On recovery, Web asks for a query refresh once and never replays writes. Retired hints cannot be reused, and uncertain requests still require reconciliation under the original operation. The wire protocol, demo interface, and recording are unchanged. [Verification](https://github.com/copypasteltd/SIP2IM/blob/4bc8c3624cc9969d9edcffa2f755ed16ac4aa3e2/docs/VERIFICATION.md)

### 2026-11-21 · Android backoff for unacknowledged queue heads

- A successful hello resets only transport backoff. Repeated ACK timeouts for the same durable binding and event ratchet the queue-head delay through 1, 2, 4, 8, 16, and 30 seconds, capped at 30. Reconnect uses the longer delay. Confirmed deletion of the original event or a successful read of a different or empty head clears the streak. [Backoff policy](android/app/src/main/kotlin/io/voipgw/gateway/core/OutboxReconnectBackoff.kt)
- Only a matching positive ACK on the current connection and a confirmed one-row deletion advance the queue. The live watchdog retires its own connection; retry still requires confirmed release of the durable generation. Stale callbacks cannot affect a replacement. FIFO, event ID, payload, and timestamp are unchanged. This does not skip a blocked SMS head or resubmit SMS commands.
- Core, Web, and the existing synthetic demo and recording are unchanged. Offline checks do not establish handset behavior. [Verification](https://github.com/copypasteltd/SIP2IM/blob/7ebe4bdfddb0d32bf2465844879c91bbe8cd2d4d/docs/VERIFICATION.md)

### 2026-11-21 · Android handshake timeout recovery

- After the current WebSocket opens, Android has ten seconds on a monotonic clock to admit `hello.ok`. Even if the timeout callback has not run, a late reply cannot apply configuration or start heartbeats and queue dispatch. [Hello deadline](android/app/src/main/kotlin/io/voipgw/gateway/core/HelloDeadline.kt)
- Expiry retires only the current connection. Reconnect uses the existing backoff and requires confirmed release of the original durable generation; it does not depend on a later socket callback. Old timers cannot affect a replacement connection. A prior terminal observation or unconfirmed release still prevents reconnect. Pending events and the wire format are unchanged. [Foreground service](android/app/src/main/kotlin/io/voipgw/gateway/core/GatewayService.kt)
- Native offline JVM tests, lint, and the debug build were rechecked; nothing was installed on a handset. The synthetic demo and recording are unchanged. [Verification](https://github.com/copypasteltd/SIP2IM/blob/c5c96f31a4eb4252c006032f1d61a3845585b707/docs/VERIFICATION.md)

### 2026-11-21 · Incoming SMS notification and pool isolation

- Core releases the checkout used to read a committed notification marker before authorizing administrator subscribers and broadcasting. Fanout no longer holds that read connection or a marker row lock. SMS history and the marker still commit together; the device event ACK does not wait for fanout. [Incoming SMS outbox](core/src/sms/incoming-outbox.ts)
- A separate short transaction clears only the original event ID and microsecond-precision marker timestamp after the broadcast call resolves. A replacement marker is not deleted on a mismatch. Uncertain cleanup can repeat the hint on a later read; neither cleanup nor broadcast establishes browser receipt. Stop or startup failure freezes new attempts, graceful shutdown drains admitted work, and observed ownership loss fences sends and cleanup not yet issued. [Shutdown coordinator](core/src/signal-handling.ts)
- Web, the adapters, the demo, and its recording are unchanged. The existing synthetic workflow was rechecked. [Verification](https://github.com/copypasteltd/SIP2IM/blob/0b6a05107e36034543076ddf82c80619edd8ed86/docs/VERIFICATION.md)

### 2026-11-21 · Bound login challenges and read-only recovery

- An administrator who misses a prompt can select Read current login step. This sends an authenticated, no-store GET, not a new login or a submission. An empty readback does not settle the login outcome. [Recovery guide](docs/platform-login-recovery.md)
- Core assigns an opaque ID to each newly accepted prompt. Submissions must match the platform, attachment, and current challenge; even a replacement with the same step name retires the older one. Upgrade Core and Web together for this management API change. Adapter IPC payloads are unchanged. [Core routes](core/src/channels/control-routes.ts) · [Web controls](web/src/features/channels/channel-actions.tsx)
- The demo returns no challenge and keeps platform sign-in, messaging, new pairing, and calling disabled. The existing recording does not show a platform sign-in. [Verification](https://github.com/copypasteltd/SIP2IM/blob/98d480237c73b7ceaae97a492fc7f08b2eebea7c/docs/VERIFICATION.md)

### 2026-11-21 · Adapter handshake and admin notifications

- Core writes the initial account state, effective login capability, and applicable channel alert in one transaction. The initial capability ACK confirms in-memory staging only; the final positive state ACK follows confirmed persistence. Obsolete attachments lose write authority. An unconfirmed COMMIT is not treated as a rollback. [Channel repository](core/src/channels/repo.ts) · [Adapter runtime](core/src/channels/adapter-runtime.ts)
- Admin notifications no longer gate IPC acknowledgements. Each platform has at most one notification in flight and a latest slot per kind. The sender rechecks attachment generation or current prompt before delivery. Slow or failed notification work does not turn a committed report into a negative ACK. These hints may be coalesced or missed. [Admin broadcast](core/src/ws-admin/hub.ts) · [Login readback](docs/platform-login-recovery.md)
- This does not change the wire format or enable platform messaging, new pairing, or calling. Web, the demo, and the recording are unchanged and were rechecked. [Verification](https://github.com/copypasteltd/SIP2IM/blob/275c8c50dc06007dc04f34ee1a7c49da82891a75/docs/VERIFICATION.md)

### 2026-11-21 · Browser hangup and audio backpressure

- In the same administrator session, an operator can read back the original call and explicitly confirm a hangup after local audio disconnects or the dialer is reopened. An accepted or uncertain hangup is not resubmitted. Acceptance does not mean the call has ended. [Browser dialer](web/src/features/calls/browser-dialer.tsx)
- Browser media checks a 4 KiB WebSocket application-byte limit before admitting each PCM chunk. It drops new chunks that would exceed the limit, without buffering or replaying them. Later sequences can expose intervening drops. Media failure is reported once without reconnecting. [Browser media transport](web/src/audio/media-transport.ts)
- Core authorization, device capabilities, and the wire format are unchanged. The synthetic demo still exposes call records only, not dialing or hangup; the existing recording does not show the new hangup flow. [Verification](https://github.com/copypasteltd/SIP2IM/blob/d01c01f3816b0ed3eb44bd4c94d517c74b99a89e/docs/VERIFICATION.md)

### 2026-11-21 · Media frame timing and stall diagnostics

- Core records arrival using a receiver-side monotonic clock. Authentication does not refresh queued frames; frames older than 300 ms are discarded after authentication and at playout. [Media transport](core/src/media/transport.ts) · [Jitter buffer](core/src/media/jitter.ts)
- Rejected duplicates and late frames do not reset the stall clock. After a gap, a forward sequence can re-prime playout across uint32 wrap. An authorized attached leg with no newly accepted frame for two seconds logs `media_stalled`; the diagnostic does not hang up or mark the call ended. [Media leg](core/src/media/leg.ts) · [Call coordination](core/src/calls/web-calls.ts)
- Frame format, device capabilities, and the Web UI are unchanged. The existing demo and recording were retained and rechecked. [Verification](https://github.com/copypasteltd/SIP2IM/blob/a28f74201a16b4ef4254d972b20782fb35b70980/docs/VERIFICATION.md)

### 2026-11-21 · Call restart recovery and expired reservations

- Before accepting traffic, Core reconciles call records in transactions of at most 64 locked sessions. It touches only unsettled call state and evidence. An unconfirmed commit stops subsequent batches. Recovery does not redial or automatically hang up. [Startup reconciliation](core/src/calls/reconcile.ts)
- Durable browser dial admission checks the 30-second reservation cutoff using the database clock. A separate sweep closes expired reservations only after confirming the original identity event, two unused legs, and no dial attempt. A Web call with contradictory or missing evidence stays busy when its outcome is unknown. [Reservation proof and sweep](core/src/calls/web-reservations.ts) · [Call store](core/src/calls/web-call-store.ts)
- This does not enable cellular or platform calling. Web, the synthetic demo, and the recording were unchanged and rechecked. [Verification](https://github.com/copypasteltd/SIP2IM/blob/6c1d7053b67b4db881213fef4a3725e29f2a3511/docs/VERIFICATION.md)

### 2026-11-21 · SMS scheduling across devices

- Core discovers up to 32 devices with queued work per scan, advancing and wrapping by device ID. It allows four active device turns and coalesces repeated wakes. Shutdown cancels unstarted ordinary wakes and drains admitted sends and result writes. [Discovery](core/src/sms/queue-repo.ts) · [Dispatcher](core/src/sms/dispatch.ts)
- After a slow ACK settles, another waiting device can take the slot. A later turn resumes SIM rotation without changing each SIM's FIFO. An uncertain action is never resent; a persistence retry reconciles only the original attempt. [Scheduling regressions](core/test/sms-device-admission.test.ts)
- A newly committed SIM snapshot on the current attachment can wake an eligibility recheck. Heartbeats and periodic scans remain fallbacks. A snapshot does not authorize a send. [Event producer](core/src/devices/event-producer.ts)
- Web, the demo, and the published synthetic media are unchanged; the existing workflow was rechecked. [Verification](https://github.com/copypasteltd/SIP2IM/blob/9e69883fbc04f1d04c2c56e7f600910b52e4724f/docs/VERIFICATION.md)

### 2026-11-21 · Alert history and acknowledgement audit

- Alerts support Previous, Next and Latest. Polling fetches only the displayed page. The cursor preserves database microseconds and is bound to the state filter. Existing unpaged requests behave as before. [Alert API](core/src/http/operations.ts)
- Acknowledgement only changes open alerts. Core rechecks the administrator session and commits the transition and audit together. An uncertain response requires readback, not an automatic retry. [Alert repository](core/src/alerts/admin-repo.ts)
- The synthetic walkthrough opens the second history page, then returns to the latest page to acknowledge a channel alert and confirm its audit entry. [History screenshot](docs/media/alerts-history.png) · [Verification](https://github.com/copypasteltd/SIP2IM/blob/96d6c026e9366316bdcf7ac289de1c8f91a61784/docs/VERIFICATION.md)

### 2026-11-21 · Device configuration and permission evidence

- Core reconciles the heartbeat interval and locale against committed settings. After a missing ACK it retries only the current configuration; previous connections cannot settle a new attachment. Bounded rotation and shutdown drain leave the no-automatic-retry policy for SMS and calls unchanged. [Configuration reconciler](core/src/settings/device-config.ts)
- Dashboard and SMS permission alerts now use the same evidence and freshness rules. Contradictory grants no longer count as ready. The simulator applies hello and configuration changes to its current heartbeat schedule. [Permission evidence](core/src/devices/sms-permissions.ts) · [Simulator](tools/device-simulator/README.md)
- The demonstrated Web flows were unchanged. The existing synthetic recording remains applicable and its fixture was retested. [Verification](https://github.com/copypasteltd/SIP2IM/blob/64940ec7edab5d06387571e0ff836ad68009a2b2/docs/VERIFICATION.md)

### 2026-11-21 · Operational alert lifecycle

- Added alerts for channel loss, failed or uncertain calls, incompatible device protocols, and repeated Shizuku autostart failure. Alerts use existing state evidence, and acknowledgement suppresses duplicates within the same incident. [Alert rules](docs/IMPLEMENTATION.md#device-health-and-operational-alerts)
- Call alert scanning runs separately from command sends and ACKs. Protocol diagnostics verify the device and its original credential without changing connection admission. [Call projection](core/src/calls/failure-alerts.ts) · [Protocol observations](core/src/devices/protocol-alerts.ts)
- Web shows alert types and states in all three languages. The synthetic walkthrough acknowledges a channel warning while leaving the independent device warning open. [Acknowledgement screenshot](docs/media/alerts.png) · [Verification](https://github.com/copypasteltd/SIP2IM/blob/291548b6af0f27229518b59a12472145928ff972/docs/VERIFICATION.md)

### 2026-11-21 · SMS results and device health alerts

- Android matches each send callback to the original claim's binding, connection generation, task and part. Partial success remains unknown. Core preserves contradictory callbacks for the same part as a conflict. Exact event replay can repair an older projection. [Android send evidence](android/app/src/main/kotlin/io/voipgw/gateway/sms/SmsSendEvidence.kt) · [Core reconciliation](core/src/sms/results.ts)
- Added alerts for device timeout, SIM unavailability, Shizuku unavailability and missing SMS permission. The Web console localizes their labels and periodically refetches. Acknowledgement preserves history and observed recovery allows a future warning. [Alert rules](core/src/devices/health-alerts.ts) · [Recorded synthetic alert](docs/media/alerts.png)
- QQ and Telegram IPC now share ACK, timestamp and UTF-8 validation. An in-memory call fixture exercises call generation, exact hangup matching and failed media setup. Actual platform workflows and cellular audio still need implementation and acceptance. [QQ adapter](adapters/qq/README.md) · [Telegram adapter](adapters/telegram/README.md) · [Call fixture](tools/device-simulator/README.md)
- Updated both languages of the documentation, four synthetic screenshots, the MP4 and the GIF. [Verification](https://github.com/copypasteltd/SIP2IM/blob/f5fc23fb6ddf3e8edfc0ae924009058d3b69365e/docs/VERIFICATION.md) · [Demo](README.md#quick-demo)

### 2026-11-21 · Initial source publication

- Android stores v2 binding requests and credentials in SQLite v5 and supports explicit resume of the original attempt. Core exposes correlated binding results, an admin binding-code inventory, and cancellation by record ID. The Devices page adds v2 issuance, inventory, and cancellation with a record review step. [Android binding](android/app/src/main/kotlin/io/voipgw/gateway/core/BindingReplay.kt) · [Core binding routes](core/src/http/binding-routes.ts) · [Web binding UI](web/src/features/devices/binding.tsx)
- SMS tasks use durable dispatch attempts, ACK evidence, result reconciliation, and admin invalidation. Queue wakeups follow each SIM’s available rate. Confirmed rate changes take effect immediately. An unknown commit suspends new dispatch until reconciliation and restart. The SMS page can check a pending intent against committed state. Exceptional inbound SMS supports disabled, retain, and acknowledge custody modes. [Dispatch](core/src/sms/dispatch.ts) · [Pending SMS](web/src/features/sms/send-sms.tsx) · [Custody](core/src/devices/inbound-sms.ts)
- A wrong current administrator password returns `403 OLD_PASSWORD_INVALID` and leaves the active session in place. A successful update invalidates the old sessions. Call controls recheck session ownership before sending, and hangups serialize per call session. [Account API](core/src/http/server.ts) · [Call controls](core/src/calls/web-calls.ts)
- Added bilingual intake, implementation, usage and recovery guides, and release checks. The synthetic demo uses the Web console build with in-memory fixtures. This revision introduced the first synthetic dashboard, binding cancellation and simulated SMS walkthrough. [Intake](AGENTS.md) · [Demo](README.md#quick-demo) · [Release checks](docs/RELEASE-CHECKLIST.md)

### Verification scope

Record the evidence for each release build and test run. Cross-version migrations, physical devices, real platforms and call audio have separate acceptance criteria. [Observed verification](docs/VERIFICATION.md) · [Acceptance checklist](docs/RELEASE-CHECKLIST.md)
