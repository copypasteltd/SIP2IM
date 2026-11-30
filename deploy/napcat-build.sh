#!/bin/sh
# Build NapCat for the QQ adapter (I6) from community-archived source, on the operator's server.
# Source: RainChan0721/NapCatQQ 3cd35664 = upstream NapCatQQ 72912f29 (the last commit before upstream
# was emptied) + QQ 3.2.35-54395 version tables. The only local change adds the KoishiRTC voice bridge
# plugin ID to NapCat's plugin allowlist. The result stays on this server and is not redistributed.
# Downloads use the LAN HTTP proxy when direct access is slow (07 文档).
set -eu
T="$HOME/sip2im/third_party"; S="$T/src/napcat-rc-3cd35664"; PNPM="$T/tools/node_modules/.bin/pnpm"
export HTTPS_PROXY="${HTTPS_PROXY:-http://192.168.1.57:7890}" HTTP_PROXY="${HTTP_PROXY:-http://192.168.1.57:7890}"
[ -x "$PNPM" ] || (mkdir -p "$T/tools" && cd "$T/tools" && [ -f package.json ] || echo '{"private":true}' > package.json; npm install --no-audit --no-fund pnpm@9 >/dev/null 2>&1)
if [ ! -f "$S/package.json" ]; then
  rm -rf "$S"; mkdir -p "$S"
  curl -s -m 600 -fL -x "$HTTPS_PROXY" "https://codeload.github.com/RainChan0721/NapCatQQ/tar.gz/3cd35664fb" | tar -xz -C "$S" --strip-components=1
fi
L="$S/packages/napcat-onebot/network/plugin/loader.ts"
grep -q "'napcat-plugin-koishi-rtc-qq'" "$L" || sed -i "s/  'napcat-plugin-builtin',/  'napcat-plugin-builtin',\n  'napcat-plugin-koishi-rtc-qq',/" "$L"
cd "$S"
export NAPCAT_VERSION=4.18.42
"$PNPM" install --no-frozen-lockfile >/dev/null 2>&1
"$PNPM" run build:webui >/dev/null 2>&1 || true
"$PNPM" run build:shell >/dev/null 2>&1
cd packages/napcat-shell/dist && npm install --omit=dev --no-audit --no-fund --no-package-lock >/dev/null 2>&1
rm -rf "$HOME/.npm/_logs"
echo built
