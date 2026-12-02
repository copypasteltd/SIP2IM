# Standalone Core/Web release tools

These tools build the application executable only. PostgreSQL remains external. Optional QQ/Telegram/Asterisk, platform clients, Python, native voice libraries and the Android APK are separate components.

Use a trusted native checkout, Node 22, reviewed Bun 1.4.5 and dependencies installed from each component's npm lock. Build protocol, Core and Web first. This builder never runs npm install, changes node_modules, starts Core or accesses a database.

~~~sh
node --test tools/release/helpers.test.mjs tools/release/inputs.test.mjs
node tools/release/check-inputs.mjs
node tools/release/build.mjs --target all --version 0.1.0 --bun /absolute/bun --out-dir /absolute/new-output
~~~

The output directory must not exist and its parent must already exist. A failed build leaves its diagnostic output for inspection; use another fresh output for retries. The version must match the root manifest. Native Argon2 packages are downloaded from the exact Core lock source, SHA-512 checked, and extracted under output/release-deps without executing package scripts. To reuse previously reviewed archives, pass --native-cache /absolute/cache with linux-x64/source.tgz and windows-x64/source.tgz; the integrity and package identity are checked again.

The Bun plugin uses a static target binding and embeds the complete reviewed Web output and migrations as base64 module data. It excludes ws optional native accelerators and pg-native. Artifact smoke runs only for the host's own OS/architecture; cross compilation does not establish target runtime compatibility. The build records this distinction in release-manifest.json and release-summary.json.

Artifacts are sip2im-0.1.0-linux-x64.tar.gz and sip2im-0.1.0-windows-x64.zip, with adjacent SHA-256 files. Each package contains its binary, real installation/quick-start guides, manual process-management scripts, configuration example, application MIT license and collected dependency/runtime notices. Relative guide links other than the two included guides resolve to the same version tag online. Resource files are not separately needed at runtime; first launch materializes hash-checked copies in the selected private data directory.

Bun itself is MIT licensed, but its runtime includes LGPL-licensed JavaScriptCore and other separately licensed linked libraries. The exact upstream 1.4.5 notice is in BUN-LICENSE.md (source: https://raw.githubusercontent.com/oven-sh/bun/bun-v1.4.5/LICENSE.md). Review the notices and upstream relinking instructions before redistribution; application MIT licensing does not replace runtime obligations.

Windows Core/Web uses an external PostgreSQL database; the project's Unix adapter IPC is not supported on Windows. The Windows script registers a current-user logon task, not an SCM service or unattended boot service, and never stores a password. The Linux script registers a systemd --user unit. Both registration commands are manual, do not immediately start Core, and their Remove actions retain data. Script syntax and synthetic tests do not establish actual service installation acceptance.

For an isolated native-addon probe, native-poc.mjs accepts the same target/version/bun/out-dir/native-cache arguments and only exercises synthetic Argon2 hashing. It does not use Core configuration or a database. No Docker, WSL or emulator is used by these tools.

## Repack reviewed binaries without compiling

Use repack.mjs with --version, --stage-dir (the build output containing linux-x64/ and windows-x64/), --outdest (a fresh final directory), repeated --verified paths for native acceptance JSON, and --bundle native|web|backend|all. Add --docs for read-only preflight without an output directory. The native reports must identify the exact binary SHA-256, successful native checks and PostgreSQL initialization; platform account acceptance is never inferred. Current README, INSTALL, QUICKSTART and notice files replace old copies in the build stage.

The Web ZIP contains dist/ and dependency notices, with Core/same-origin hosting required separately. The backend source tar contains Node dist, Core/protocol sources and locks, complete adapter sources, and opt-in deployment templates; it excludes dependency trees, Python wheels, sessions and private configuration. Refresh Core dist first: serve.js is required. Neither separate bundle is the native integrated executable.

## Prebuilt publication template

publish-prebuilt.yml is a template for the maintainer to copy into .github/workflows. It runs only for an explicit push to release-assets/**. The branch must contain release-payload/release-input.json declaring version, tag, sourceCommit (40 hexadecimal characters), apkCertSHA256, and artifacts:[{name,sha256}]. Place every listed public artifact beside it; SHA256SUMS covers those files plus release-input.json, excluding SHA256SUMS itself. The required artifacts are both native archives, Web ZIP, backend-source tar.gz, signed APK and release-apk.json. Optional docs, public DER certificate and per-archive sidecars are allowlisted by verify-prebuilt.py.

Before pushing assets, commit the verifier and a release-policy.json containing {version,apkCertificateSha256} to final main, then create the intended version tag at that exact commit. The verifier reads the policy from main, rather than trusting a self-declared official fingerprint on the assets branch. Both main HEAD and the existing tag must equal sourceCommit at verification and again before publishing; the workflow never creates or moves the tag and refuses an existing release. Verification has contents:read only. Only the final publication job has contents:write. It uses native preinstalled Android build tools 35.0.0 to check actual APK signing certificate, package, versionCode and debuggable status. It does not install toolchains or run packaged application code.

Run synthetic publication tests with native Python: python -B tools/release/test_verify_prebuilt.py -v. This template has been parsed locally, not executed on GitHub. GitHub repository Actions settings and permission policy remain prerequisites.
