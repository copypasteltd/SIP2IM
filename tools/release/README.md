# Standalone Core/Web release tools

These tools build the application executable only. PostgreSQL remains external. Optional QQ/Telegram/Asterisk, platform clients, Python, native voice libraries and the Android APK are separate components.

Use a trusted native checkout, Node 22, reviewed Bun 1.4.5 and dependencies installed from each component's npm lock. Build protocol, Core and Web first. This builder never runs npm install, changes node_modules, starts Core or accesses a database.

~~~sh
node --test tools/release/helpers.test.mjs tools/release/inputs.test.mjs
node tools/release/check-inputs.mjs
node tools/release/build.mjs --target all --version 0.1.1 --bun /absolute/bun --out-dir /absolute/new-output
~~~

The output directory must not exist and its parent must already exist. A failed build leaves its diagnostic output for inspection; use another fresh output for retries. The version must match the root manifest. Native Argon2 packages are downloaded from the exact Core lock source, SHA-512 checked, and extracted under output/release-deps without executing package scripts. To reuse previously reviewed archives, pass --native-cache /absolute/cache with linux-x64/source.tgz and windows-x64/source.tgz; the integrity and package identity are checked again.

The Bun plugin uses a static target binding and embeds the complete reviewed Web output and migrations as base64 module data. It excludes ws optional native accelerators and pg-native. Artifact smoke runs only for the host's own OS/architecture; cross compilation does not establish target runtime compatibility. The build records this distinction in release-manifest.json and release-summary.json.

Artifacts are sip2im-0.1.1-linux-x64.tar.gz and sip2im-0.1.1-windows-x64.zip, with adjacent SHA-256 files. Each package contains its binary, real installation/quick-start guides, manual process-management scripts, configuration example, application MIT license and collected dependency/runtime notices. Relative guide links other than the two included guides resolve to the same version tag online. Resource files are not separately needed at runtime; first launch materializes hash-checked copies in the selected private data directory.

Bun itself is MIT licensed, but its runtime includes LGPL-licensed JavaScriptCore and other separately licensed linked libraries. The exact upstream 1.4.5 notice is in BUN-LICENSE.md (source: https://raw.githubusercontent.com/oven-sh/bun/bun-v1.4.5/LICENSE.md). Review the notices and upstream relinking instructions before redistribution; application MIT licensing does not replace runtime obligations.

Windows Core/Web uses an external PostgreSQL database; the project's Unix adapter IPC is not supported on Windows. The Windows script registers a current-user logon task, not an SCM service or unattended boot service, and never stores a password. The Linux script registers a systemd --user unit. Both registration commands are manual, do not immediately start Core, and their Remove actions retain data. Script syntax and synthetic tests do not establish actual service installation acceptance.

For an isolated native-addon probe, native-poc.mjs accepts the same target/version/bun/out-dir/native-cache arguments and only exercises synthetic Argon2 hashing. It does not use Core configuration or a database. No Docker, WSL or emulator is used by these tools.

## Repack reviewed binaries without compiling

Use repack.mjs with --version, --stage-dir (the build output containing linux-x64/ and windows-x64/), --outdest (a fresh final directory), repeated --verified paths for native acceptance JSON, and --bundle native|web|backend|all. Add --docs for read-only preflight without an output directory. The native reports must identify the exact binary SHA-256, successful native checks and PostgreSQL initialization; platform account acceptance is never inferred. Current README, INSTALL, QUICKSTART and notice files replace old copies in the build stage.

The Web ZIP contains dist/ and dependency notices, with Core/same-origin hosting required separately. The backend source tar contains Node dist, Core/protocol sources and locks, complete adapter sources, and opt-in deployment templates; it excludes dependency trees, Python wheels, sessions and private configuration. Refresh Core dist first: serve.js is required. Neither separate bundle is the native integrated executable.

## Prebuilt publication template

publish-prebuilt.yml is a template for the maintainer to copy into .github/workflows. It runs only for an explicit push to release-assets/**. The branch must contain release-payload/release-input.json declaring version, tag, sourceCommit (40 hexadecimal characters), apkCertSHA256, and artifacts:[{name,sha256}]. Place every listed public artifact beside it; SHA256SUMS covers those files plus release-input.json, excluding SHA256SUMS itself. The required artifacts are both native archives, Web ZIP, backend-source tar.gz, signed APK and release-apk.json. Optional docs, public DER certificate and per-archive sidecars are allowlisted by verify-prebuilt.py.

Before pushing assets, commit the verifier and a release-policy.json containing {version,apkVersionCode,apkCertificateSha256} to final main, then create the intended version tag at that exact commit. The verifier reads both the certificate and positive integer APK versionCode from the policy on main, rather than trusting self-declared values on the assets branch. The v0.1.1 policy uses APK versionCode 5 and preserves the existing official certificate. Synthetic tests create their own temporary policy and never change that identity. Both main HEAD and the existing tag must equal sourceCommit at verification and again before publishing; the workflow never creates or moves the tag and refuses an existing release. Verification has contents:read only. Only the final publication job has contents:write. It uses native preinstalled Android build tools 35.0.0 to check actual APK signing certificate, package, versionCode and debuggable status. It does not install toolchains or run packaged application code.

Run synthetic publication tests with native Python: python -B tools/release/test_verify_prebuilt.py -v. This template has been parsed locally, not executed on GitHub. GitHub repository Actions settings and permission policy remain prerequisites.

## v0.1.1 验证边界 / Verification boundaries

### 合成回归 / Synthetic regressions

先运行以下原生 Python 单测，无需数据库、Node、Docker、WSL、Android 模拟器或正式签名密钥。当前夹具还覆盖 20 个公开 payload 文件、临时可信 policy、36/38/39 份迁移、ready/auth 边界及完整 54 项模拟验收；模拟成功不是原生成品或真实账号验收。

Run the native Python regressions first. They need no database, Node, virtualized environment or official signing key. Fixtures cover the twenty-file public payload, isolated trusted policy, variable migration inventories, readiness/auth boundaries and the complete fifty-four-check simulated acceptance. Synthetic success does not establish native executable or real-account acceptance.

~~~sh
python -B tools/release/test_verify_prebuilt.py -v
~~~

### 只读归档验证 / Read-only archive verification

[verify-artifacts.py](verify-artifacts.py) 默认版本来自可信本地 [release-policy.json](release-policy.json)，也可显式指定。默认只读两个原生归档，不执行其中的程序。检查文件清单、sidecar 文件名及 SHA-256、二进制版本/摘要和两平台同一资源清单。迁移数量、最高 schema 版本和 Web 数量从 manifest 的唯一连续迁移记录动态计数，不再硬编码 36、38 或 12。仅显式传入 --offline-smoke 才在 Windows 上执行离线自测；该选项不连数据库，不证明 Linux 运行成功。

The archive verifier defaults to the trusted local policy version; an explicit version is also supported. It is read-only by default and checks both archives, exact inventories, checksum sidecar names, binary identity and identical cross-platform embedded-resource manifests. Migration count, highest schema version and Web count come from the manifest, not fixed totals. Only explicit --offline-smoke permits host Windows offline execution. It never opens a database and does not establish Linux runtime acceptance.

~~~sh
python -B tools/release/verify-artifacts.py /absolute/reviewed-output --version 0.1.1
~~~

### 专用数据库原生验收 / Dedicated-database native acceptance

[native-smoke.py](native-smoke.py) 从 stdin 接收私有 JSON：binary、全新 dataDir、port、database、admin、password 和严格布尔 dedicatedDatabase:true。可选 manifestPath；默认使用二进制旁的 release-manifest.json。在任何自测、写入、启动或网络访问之前，拒绝 production 环境、缺 marker、非本机数据库、无独立 test/smoke/acceptance 名称、已知管理员 role 和线上应用端口 47860/47862。测试应用端口可用 57860/57862；共享 PostgreSQL 端口 47861 或专用 57861 均可，但必须是新建、空、专用数据库和非特权 role。名字/marker 不能证明 role 实际权限，由维护者先确认；工具不创建或删除数据库、不更改生产配置。不得把 production 凭据或配置传给该脚本。

The native smoke runner reads private JSON from stdin: binary, fresh dataDir, port, database, admin/password and strict boolean dedicatedDatabase:true. Optional manifestPath defaults to the manifest beside the binary. Before self-tests, writes, launches or network I/O, preflight refuses production environments, missing markers, non-loopback databases, names without a separate test/smoke/acceptance component, known administrator roles and production application ports 47860/47862. Test application ports 57860/57862 and PostgreSQL ports 47861/57861 are permitted only with a newly created empty dedicated database and a nonprivileged role. Name/marker checks cannot prove actual database privileges: the maintainer must establish them. This tool never creates/deletes databases or modifies production configuration. Never supply production credentials or configuration.

全新安装和重启保留原 33 项检查，增加严格 HTTP 200 + 布尔 true + scope:core 的 /readyz；/livez 只表示进程；旧 /api/health 仍须可用并声明 legacy-db-ipc，不把旧结果当 readiness 或业务成功。新增读取均为 GET，无 GET body 或业务变更，POST 仅限安装和登录；禁止任意路径、代理继承和重定向。初始化 token 只发 setup header，管理员 token 只发 Bearer。未认证与假 token 的业务读取须 401，登录后 /api/business-health 与 /api/channels 行一致、业务响应 no-store。依照 Core 已确认契约，新库业务 lane 必须 disabled、认证 unknown/unavailable、delivery unobserved、能力严格 false；unknown 不冒充业务绿，也不把它误作 Core 故障。

Fresh installation and restart retain the original thirty-three checks and add strict HTTP-200/boolean-true/core-scope readiness. Liveness means only process availability. Deprecated health must remain available with its legacy-db-ipc scope, never substituted for readiness or business success. New probes are read-only GETs with no body; POSTs are limited to setup and login. Arbitrary routes, proxies and redirects are refused. Setup headers and administrator Bearer credentials are separated. Missing/invalid administrator tokens must receive 401; authenticated business health must match channel rows and be no-store. The confirmed Core contract requires disabled lanes, unknown/unavailable authentication, unobserved delivery and strictly false capabilities on the fresh database. Unknown is neither business green nor a Core outage.

工具按精确二进制 SHA-256 核对 manifest，并核对全部物化 Web/迁移文件的路径、大小和摘要。acceptance.json 报告动态 migrationCount/schemaVersion/webResourceCount 与固定检查名；子进程输出仅保留在专用测试目录，失败报告不回显异常正文、响应、凭据或账号。真实 PostgreSQL 安装、两平台原生运行与正式 APK 验证必须由父维护者晚些在最终 build 后独立执行，不能由合成单测冒称。

The runner binds the manifest to the exact tested binary SHA-256 and checks every materialized Web/migration path, size and digest. Its acceptance report records dynamic migration/schema/Web counts and fixed check names. Child output stays in private test state; failures do not echo exception bodies, responses, credentials or accounts. Final PostgreSQL installation, both native targets and actual APK signing validation remain separate maintainer-run acceptance after the final build.

[release.yml](../../.github/workflows/release.yml) now runs the synthetic Python guards and Core health HTTP tests. Editing this workflow does not trigger it or authorize a build, artifact upload, branch operation or publication; no workflow execution is claimed by these local tests.
