# SIP2IM 0.1.0 · 发行验收 / Release acceptance

## 交付 / Delivery

| 成品 / Artifact | 运行前提 / Requirement |
| --- | --- |
| sip2im-0.1.0-linux-x64.tar.gz | 原生 x86-64 Linux；Ubuntu 22.04 / glibc 2.35 已验，未声明更低 glibc 最低值 / native Linux; Ubuntu 22.04 / glibc 2.35 verified, older versions unverified |
| sip2im-0.1.0-windows-x64.zip | 原生 Windows x64；当前用户登录任务不是系统服务 / native Windows x64; optional logon task, not SCM service |
| SIP2IM-v0.1.0-android.apk | Android 4.4+；版本 0.1.0 / code 4；新 release 签名 / new release signer |
| sip2im-0.1.0-web.zip | 静态 Web 成品，需同版本 Core / built static Web; same-version Core required |
| sip2im-0.1.0-backend-source.tar.gz | 完整 Core/协议/适配器源文件和 Node dist；Node 22/npm 与依赖单独安装 / source and Node dist, not a standalone executable |

原生整合服务内含 Web、36 个迁移及 Argon2id 原生模块，不依赖外置 Node/npm；PostgreSQL 15+ 外置。QQ/TG 后端、QQ/NapCat/Koishi、Python/ntgcalls、Asterisk 及其平台账号均不捆绑。Windows 第一版不支持 Linux Unix IPC 平台桥接或 Asterisk。Bun/JavaScriptCore 第三方许可随包保留，不把运行时声明为全部 MIT。

Native integrated binaries include Web, all 36 migrations and the target Argon2id module, without an external Node/npm runtime. PostgreSQL 15+ is external. QQ/TG, native voice/platform runtimes and Asterisk are separate optional installations. Windows does not support the Linux Unix-IPC platform bridge or Asterisk. Runtime notices include Bun/JavaScriptCore terms.

## 原生成品验收 / Native artifact acceptance

使用最终发布二进制、独立空数据库和非特权专用数据库账号，无 Docker、WSL 或 Android 模拟器。Windows 通过仅回环 SSH 隧道连接测试 PostgreSQL；Linux 在原生服务器本地连接。未修改生产数据库的业务表。每份成品 **33 项通过**，脚本为 [native-smoke.py](../tools/release/native-smoke.py)。

Both final binaries passed **33 checks** using dedicated empty databases and non-superuser roles. Windows used a loopback SSH database tunnel; Linux connected locally on the native host. No production business tables were changed.

- 无配置及无数据库启动参数检查：version、help、Argon2id hash/verify self-test。 / Version, help and native hash/verify without configuration.
- 首次启动安装页；实际自定义端口与监听主机回执；无口令与跨站请求拒绝。 / First-run setup, actual listener metadata, unauthorized/cross-origin rejection.
- 数据库只读连通性测试；监听端口/主机错配在写入前拒绝；专用空库初始化、36 个迁移、管理员创建。 / Read-only DB test, mismatch rejection before writes, empty-database initialization and administrator creation.
- 同端口移交、关闭 setup 写接口、管理员登录、SPA 与品牌 MIME、含冒号/加号/斜线编码的短信链接、私有路径 404。 / Same-port handoff, closed setup writes, login, static MIME, encoded SMS deep links and private-path rejection.
- 删除初始化口令、优雅退出、合法配置改动后重启和管理员再次登录。 / Key removal, graceful shutdown, restart after a legitimate configuration edit and persistent login identity.

## 源码与构建检查 / Source and build checks

- Core TypeScript typecheck；setup 路由 46/46，setup 文件与数据库合成组已通过（Windows 不运行 POSIX-only 权限项）。/ Core typecheck and 46 route cases pass; file/DB fixtures pass, with the POSIX-only mode check skipped on Windows.
- Web TypeScript、四语键与 production build；安装 UI 29/29。/ Web typecheck, four-language keys, production build and 29 installer UI cases pass.
- 静态集成与启动参数 11/11；资源提取、打包图、归档与发布验证器另有聚焦测试。/ Eleven static/launch cases plus focused resource, bundle and publisher checks.
- Android 正式 Release build 与 Lint 通过；apksigner 验证 v1/v2、非 debug、包名与版本。 / Release build/Lint and APK signature/package/nondebuggable checks pass.
- 证书 SHA-256：`5bc3a78318492ee883f7175d41cff65e62082403a202413cdbffe76676c5845d`。私钥不进源码和发布包。 / Private signing material is excluded.

## 截图来源 / Screenshot provenance

- 49 张 [Admin](media/admin/)：当前 production Web build + 本机合成演示。 / Current production Web and synthetic local data.
- 13 张 [App](media/app/)：同源码、同发布证书的独立 QA package，在原生真机安装；本机合成后端提供记录，不读取生产业务。 / Isolated release-signed QA package on a physical device with synthetic records.
- 8 张 [安装](media/install/)：最终 Windows 二进制、独立第三套空库，真实浏览器表单从口令到完成与内置指南。 / Actual final binary, third dedicated DB and real browser wizard.
- 4 张历史旧图标页面只保留在明确标记的 archive。 / Four older UI examples remain explicitly archived.

## 未外推的结论 / Limits

这些检查不等于所有机型、所有 Linux ABI、真实 SIM 短信、平台账号登录、SIP/SMPP 端到端或双向电话音频的全面验收。本轮没有发送真实短信或拨号。未实机注册 systemd 与 Windows 登录任务；脚本有合成/语法验证。旧 debug 安装不能被新证书覆盖，本轮不卸载旧 App、不清数据。生产升级、管理员恢复与数据迁移须按 [安装指南](INSTALL.md) 和目标环境另行验收。

These checks do not certify every device/ABI, real SIM messages, platform accounts, external SIP/SMPP or two-way voice. No real SMS/call was sent. Service-manager registration was not exercised; scripts have fixture/syntax checks. The new certificate cannot replace a debug-signed install; existing gateway data was preserved. Follow the [installation guide](INSTALL.md) and validate upgrades/recovery in the target environment.
