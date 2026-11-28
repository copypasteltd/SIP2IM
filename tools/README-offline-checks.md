# Native offline checks

From the source checkout root, `npm run check:offline` (or `node tools/offline-check.mjs --plan`) prints the plan and starts no child processes. It does not inspect the toolchain, read credentials, or report pass/fail for components.

Later, in a trusted, pre-provisioned native workspace, select exactly one component. Nothing runs automatically on pushes and there is no live-job mode.

```sh
npm run check:offline -- --run core
npm run check:offline -- --run web
npm run check:offline -- --run android
npm run check:offline -- --run telegram
npm run check:offline -- --run qq
```

The direct equivalent is `node tools/offline-check.mjs --run <component>`. Node checks use this Node executable and component-local CLI files; there is no `npx`, npm lifecycle dispatch, install, or shell interpolation inside the runner. Child environments admit only basic OS variables plus the specific toolchain settings needed for Android. Database URLs, adapter configuration, tokens, proxy overrides, and runtime preload environment variables are not forwarded. This is not a network sandbox: use an offline host, trusted local dependencies, and a trusted configuration.

- **Core:** Node `>=20.19 <23`, installed Core workspace dependencies, and current prebuilt shared protocol (both JS and declarations) with its dependencies resolvable. Runs the existing typecheck and a fixed list of synthetic Vitest suites. No real PostgreSQL, migrations, or Core startup. It does not build or refresh protocol artifacts.
- **Web:** same Node range and locally installed Web workspace dependencies. Runs ESLint, typecheck, Web locale-key parity and selected jsdom/fake-transport Vitest suites, not a real browser, server or production Web build. Web locale-key parity is not a cross-component locale audit.
- **Android:** set absolute native `JAVA_HOME` (JDK 17), `ANDROID_HOME` (Platform 35 SDK and applicable licenses already accepted), `GRADLE_HOME` (trusted unpacked Gradle 8.x, at least 8.9) and `GRADLE_USER_HOME` (prepared offline cache). The installed launcher JAR is invoked directly through Java, without a repository wrapper or Windows batch shell. Gradle homes must not have init scripts. The plan runs JVM unit tests, debug lint and debug assembly only, with Gradle offline, SDK/JDK auto-download disabled, and release signing off. A cache miss can fail. A debug build is not an install or verification on Android hardware.
- **Telegram:** set `VOIP_OFFLINE_PYTHON` to the absolute local Python 3.10+ executable (3.11+ for stdlib TOML). The runner isolates Python from installed/user packages and loads the allowlisted unittest modules with local source only. Existing POSIX/TOML fixtures may skip on unsupported hosts. No optional backend, actual session or platform access is exercised.
- **QQ:** Node 22.6+ in the 22.x line, including native TypeScript stripping for the IPC tests. Only the in-memory/fake-backend fixtures run, not the adapter entry point.

Status is 0 for a plan or when the selected commands exit zero, 1 for preflight/child failures and 2 for invalid usage. The selected check stops on the first failed step. Inspect the native tool output for fixture counts and skips. No plan or selected success is evidence for unselected suites, release packaging, deployed services, real accounts or physical-device acceptance.

## Direct npm notice inventory

`npm run license:check` (or `node tools/license-inventory.mjs`) reads the listed npm manifests and matching lockfile-v3 package entries and prints JSON only. It includes direct runtime/dev/optional/peer declarations, attributes the known local protocol link as internal, and leaves missing declarations or lock evidence unknown. It does not re-resolve package versions or consult installed packages or historical license values in the [third-party notices](../THIRD_PARTY_NOTICES.md). A directly declared GPL/AGPL token, including in a compound declaration, or malformed/drifted input returns 1. Unknown rows remain unresolved even when the command exits 0. This is not a license approval: it does not resolve transitive/installed artifacts, Android or Python dependencies, shipped assets, or full copyright and license text obligations.

## Runner regression source

Later, `node --test tools/offline-check.test.mjs tools/license-inventory.test.mjs` exercises the plan, selection, argument handling and license classification using synthetic data and stubbed child execution. This is opt-in and does not require the component toolchains.
