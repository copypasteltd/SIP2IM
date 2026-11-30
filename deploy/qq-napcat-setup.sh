#!/bin/sh
# QQ (I6) on Local-server: official Linux QQ 3.2.28-48517 + NapCat built from upstream source
# commit b253fd82 (the last version supporting this QQ build). Nothing here is vendored in the
# repository; the operator installs both on their own server. Everything stays under
# ~/sip2im, runs as user services, and listens on 127.0.0.1 only (47864 WebUI, 47865 OneBot,
# 47866 adapter events). No logs are written (D03/D08).
set -eu
BASE="$HOME/sip2im"; T="$BASE/third_party"; QQ="$BASE/qq"; DATA="$BASE/napcat-data"; S="$BASE/secrets"
DEB="$T/linuxqq_3.2.28-48517_amd64.deb"
# SHA-512 published independently by AUR linuxqq (commit 723646d) and gentoo-zh (commit 9a86844).
echo "0f91db286b25915adfd57dbd66365f11f4e8d0614a5ce4eef659ee757e3c6464cefa8b290a1f74fa3c875e8c03d94a8fa873e88fe3b1b26c59e02fec5a8daeab  $DEB" | sha512sum -c - >/dev/null
NAPCAT="$T/src/napcat-b253fd82/packages/napcat-shell/dist"
[ -f "$NAPCAT/napcat.mjs" ] || { echo "NapCat shell is not built" >&2; exit 1; }
# The built shell imports express and ws at runtime.
[ -d "$NAPCAT/node_modules/express" ] || (cd "$NAPCAT" && npm install --omit=dev --no-audit --no-fund --no-package-lock >/dev/null 2>&1 && rm -rf "$HOME/.npm/_logs")

rm -rf "$QQ.new" && mkdir -p "$QQ.new" && dpkg-deb -x "$DEB" "$QQ.new"
APP="$QQ.new/opt/QQ/resources/app"
mkdir -p "$APP/app_launcher" && cp -r "$NAPCAT" "$APP/app_launcher/napcat"
cat > "$APP/loadNapCat.js" <<'EOF'
const path = require('path');
(async () => { await import('file://' + path.join(__dirname, './app_launcher/napcat/napcat.mjs')); })();
EOF
python3 - "$APP/package.json" <<'EOF'
import json, sys
p = sys.argv[1]; d = json.load(open(p)); d['main'] = './loadNapCat.js'; json.dump(d, open(p, 'w'), indent=2)
EOF
rm -rf "$QQ" && mv "$QQ.new" "$QQ"

umask 077
mkdir -p "$DATA/config" "$BASE/qq-home"
for f in napcat-webui-token napcat-onebot-token; do [ -s "$S/$f" ] || head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \n' > "$S/$f"; done
WEBUI=$(cat "$S/napcat-webui-token"); ONEBOT=$(cat "$S/napcat-onebot-token")
cat > "$DATA/config/webui.json" <<EOF
{ "host": "127.0.0.1", "port": 47864, "token": "$WEBUI", "loginRate": 10, "autoLoginAccount": "", "theme": {}, "disableWebUI": false }
EOF
cat > "$DATA/config/napcat.json" <<'EOF'
{ "fileLog": false, "consoleLog": false, "fileLogLevel": "error", "consoleLogLevel": "error", "packetBackend": "auto", "packetServer": "" }
EOF
cat > "$DATA/config/onebot11.json" <<EOF
{ "network": {
    "httpServers": [{ "name": "sip2im-api", "enable": true, "port": 47865, "host": "127.0.0.1", "enableCors": false, "enableWebsocket": false,
                      "messagePostFormat": "array", "token": "$ONEBOT", "debug": false }],
    "httpSseServers": [],
    "httpClients": [{ "name": "sip2im-events", "enable": true, "url": "http://127.0.0.1:47866/", "messagePostFormat": "array",
                      "reportSelfMessage": false, "token": "", "debug": false }],
    "websocketServers": [], "websocketClients": [], "plugins": [] },
  "musicSignUrl": "", "enableLocalFile2Url": false, "parseMultMsg": false }
EOF

U="$HOME/.config/systemd/user"
cat > "$U/sip2im-napcat.service" <<EOF
[Unit]
Description=SIP2IM QQ (official Linux QQ + NapCat, loopback only)
[Service]
Type=simple
LogLevelMax=emerg
Environment=HOME=$BASE/qq-home
Environment=NAPCAT_WORKDIR=$DATA
# QQ writes its own diagnostic logs under its profile; remove them at every start (D03).
ExecStartPre=/bin/sh -c 'find $BASE/qq-home -type d -iname "log*" -prune -exec rm -rf {} + 2>/dev/null; true'
ExecStart=/usr/bin/xvfb-run -a $QQ/opt/QQ/qq --no-sandbox --disable-gpu
Restart=always
RestartSec=10
StandardOutput=null
StandardError=null
[Install]
WantedBy=default.target
EOF
cat > "$U/sip2im-adapter-qq.service" <<EOF
[Unit]
Description=SIP2IM QQ adapter
After=sip2im-core.service sip2im-napcat.service
[Service]
Type=simple
LogLevelMax=emerg
WorkingDirectory=$BASE/adapters/qq
Environment=NAPCAT_WEBUI_URL=http://127.0.0.1:47864
Environment=NAPCAT_ONEBOT_URL=http://127.0.0.1:47865
Environment=NAPCAT_WEBUI_TOKEN_FILE=$S/napcat-webui-token
Environment=NAPCAT_ONEBOT_TOKEN_FILE=$S/napcat-onebot-token
Environment=QQ_EVENT_PORT=47866
ExecStart=/usr/bin/node $BASE/adapters/qq/src/main.mjs $BASE/runtime/adapter-qq.sock
Restart=always
RestartSec=3
StandardOutput=null
StandardError=null
[Install]
WantedBy=default.target
EOF
systemctl --user daemon-reload
echo ok
