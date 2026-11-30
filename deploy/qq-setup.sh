#!/bin/sh
# QQ text + voice on Local-server (I6). Nothing here is vendored in the repository; the operator
# installs the official Linux QQ, a NapCat build and the KoishiRTC QQ bridge on their own server.
#
#   QQ      official Linux QQ 3.2.35-54395 x64 (SHA-512 below = gentoo-zh Manifest; size 188287504)
#   NapCat  built from source: RainChan0721/NapCatQQ 3cd35664 = upstream NapCatQQ 72912f29 (the last
#           commit before upstream was emptied) + version tables for QQ 3.2.35-54395
#   Voice   KoishiRTC QQ bridge (GPL-3.0, Touch-Night/KoishiRTC): NapCat plugin + a second QQ process
#           as the AVSDK host; call audio through a private user-level PulseAudio (extracted from
#           Ubuntu packages, not installed system-wide). A local profile entry adds QQ 3.2.35-54395
#           x64 with audio-only capabilities (no video, screen, room-idle query or roster layouts).
#
# Everything stays under ~/sip2im, runs as user services, listens on 127.0.0.1 only
# (47864 WebUI, 47865 OneBot, 47866 adapter events, 47867 bridge, 47868 AV host) and writes no logs.
set -eu
BASE="$HOME/sip2im"; T="$BASE/third_party"; QQ="$BASE/qq"; S="$BASE/secrets"; U="$HOME/.config/systemd/user"
DEB="$T/linuxqq_3.2.35-54395_amd64.deb"
echo "c1dc085f2b50702a7c408aa6b89754ea5588c0646cf259fdf5c34a63f9883e0617008d6503469e6ae25e85bd1fd4063b56d8479dcd86529587c21a7f7316e95c  $DEB" | sha512sum -c - >/dev/null
NAPCAT="$T/src/napcat-rc-3cd35664/packages/napcat-shell/dist"
[ -f "$NAPCAT/napcat.mjs" ] || { echo "NapCat shell is not built" >&2; exit 1; }
[ -d "$NAPCAT/node_modules/express" ] || (cd "$NAPCAT" && npm install --omit=dev --no-audit --no-fund --no-package-lock >/dev/null 2>&1 && rm -rf "$HOME/.npm/_logs")
KR="$T/src/koishirtc/bridge/qq"; PULSE="$T/pulse/root"
[ -f "$KR/scripts/install.py" ] || { echo "KoishiRTC source missing" >&2; exit 1; }
if [ ! -x "$PULSE/usr/bin/pulseaudio" ] || [ ! -f "$PULSE/usr/lib/x86_64-linux-gnu/libEGL.so.1" ]; then
  # Ubuntu packages are extracted under ~/sip2im only; nothing is installed system-wide.
  mkdir -p "$T/pulse/debs" && (cd "$T/pulse/debs" && apt-get download pulseaudio pulseaudio-utils libspeexdsp1 libtdb1 \
    libwebrtc-audio-processing1 libfftw3-single3 libpulse-mainloop-glib0 libegl1 libopengl0 libglvnd0 >/dev/null 2>&1)
  mkdir -p "$PULSE" && for d in "$T"/pulse/debs/*.deb; do dpkg-deb -x "$d" "$PULSE"; done
fi

systemctl --user stop sip2im-adapter-qq sip2im-qq-avhost sip2im-napcat sip2im-qq-pulse 2>/dev/null || true

# --- user-level PulseAudio wrappers -------------------------------------------------------
M=$(ls -d "$PULSE"/usr/lib/pulse-*/modules)
LIB="$PULSE/usr/lib/x86_64-linux-gnu:$PULSE/usr/lib/x86_64-linux-gnu/pulseaudio:$M"
mkdir -p "$BASE/bin"
for tool in pactl parec pacat; do
  printf '#!/bin/sh\nexec env LD_LIBRARY_PATH="%s" "%s/usr/bin/%s" "$@"\n' "$LIB" "$PULSE" "$tool" > "$BASE/bin/$tool"; chmod 755 "$BASE/bin/$tool"
done
printf '#!/bin/sh\nexec env LD_LIBRARY_PATH="%s" "%s/usr/bin/pulseaudio" --dl-search-path="%s" "$@"\n' "$LIB" "$PULSE" "$M" > "$BASE/bin/pulseaudio"; chmod 755 "$BASE/bin/pulseaudio"

# --- QQ + NapCat -------------------------------------------------------------------------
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
umask 077
CFG="$APP/app_launcher/napcat/config"; mkdir -p "$CFG" "$BASE/qq-home"
for f in napcat-webui-token napcat-onebot-token; do [ -s "$S/$f" ] || head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \n' > "$S/$f"; done
WEBUI=$(cat "$S/napcat-webui-token"); ONEBOT=$(cat "$S/napcat-onebot-token")
cat > "$CFG/webui.json" <<EOF
{ "host": "127.0.0.1", "port": 47864, "token": "$WEBUI", "loginRate": 10, "autoLoginAccount": "", "theme": {}, "disableWebUI": false }
EOF
cat > "$CFG/napcat.json" <<'EOF'
{ "fileLog": false, "consoleLog": false, "fileLogLevel": "error", "consoleLogLevel": "error", "packetBackend": "auto", "packetServer": "" }
EOF
cat > "$CFG/onebot11.json" <<EOF
{ "network": {
    "httpServers": [{ "name": "sip2im-api", "enable": true, "port": 47865, "host": "127.0.0.1", "enableCors": false, "enableWebsocket": false,
                      "messagePostFormat": "array", "token": "$ONEBOT", "debug": false }],
    "httpSseServers": [],
    "httpClients": [{ "name": "sip2im-events", "enable": true, "url": "http://127.0.0.1:47866/", "messagePostFormat": "array",
                      "reportSelfMessage": false, "token": "", "debug": false }],
    "websocketServers": [], "websocketClients": [], "plugins": [] },
  "musicSignUrl": "", "enableLocalFile2Url": false, "parseMultMsg": false }
EOF
umask 022
# Keep the previous QQ profile (login) when replacing the program directory.
rm -rf "$QQ.old"; [ -d "$QQ" ] && mv "$QQ" "$QQ.old"; mv "$QQ.new" "$QQ"; rm -rf "$QQ.old" "$BASE/napcat-data"
QQDIR="$QQ/opt/QQ"; NCDIR="$QQDIR/resources/app/app_launcher/napcat"

# --- KoishiRTC bridge with a local audio-only profile for QQ 3.2.35-54395 x64 -------------
AVSDK_SHA=$(sha256sum "$QQDIR/resources/app/avsdk/libAVSDKPlugin.so" | cut -d' ' -f1)
KW="$T/koishirtc-work"; rm -rf "$KW"; cp -r "$T/src/koishirtc" "$KW"; KQ="$KW/bridge/qq"
python3 - "$KQ" "$AVSDK_SHA" <<'EOF'
import sys, pathlib
root, sha = pathlib.Path(sys.argv[1]), sys.argv[2]
entry = ("{ id: 'qq-linux-3.2.35-54395-x64', platform: 'linux', arch: 'x64', qqVersion: '3.2.35-54395', "
         "participants: false, roomIdleQuery: false, video: false, privateScreen: false, librarySHA256: '%s' }" % sha)
p = root / 'av-host/profiles.cjs'; s = p.read_text()
if '3.2.35-54395' not in s: s = s.replace('module.exports = Object.freeze([', 'module.exports = Object.freeze([\n  ' + entry + ',', 1); p.write_text(s)
p = root / 'napcat-plugin/native-profile.mjs'; s = p.read_text()
if '3.2.35-54395' not in s:
    s = s.replace('export const PROFILES = Object.freeze([PROFILE,', "export const LINUX_X64_3235_PROFILE = Object.freeze(" + entry + ");\nexport const PROFILES = Object.freeze([LINUX_X64_3235_PROFILE, PROFILE,", 1)
    p.write_text(s)
EOF
KI="$BASE/koishi-rtc-qq"
PATH="$BASE/bin:$PATH" python3 "$KQ/scripts/install.py" install --qq-dir "$QQDIR" --napcat-dir "$NCDIR" --install-dir "$KI" --port 47867 --av-port 47868 >/dev/null
chmod 600 "$KI/runtime/control.token"; ln -sf "$KI/runtime/control.token" "$S/koishi-rtc-qq-token"
mkdir -p "$KI/runtime/pulse"; chmod 700 "$KI/runtime" "$KI/runtime/pulse"
cat > "$KI/runtime/pulse.pa" <<EOF
.nofail
load-module module-native-protocol-unix socket=$KI/runtime/pulse/native auth-anonymous=1
load-module module-null-sink sink_name=koishi_rtc_qq_speaker rate=48000 channels=2
load-module module-null-sink sink_name=koishi_rtc_qq_mic rate=48000 channels=2
load-module module-remap-source master=koishi_rtc_qq_mic.monitor source_name=koishi_rtc_qq_mic_source channels=1
set-default-sink koishi_rtc_qq_speaker
set-default-source koishi_rtc_qq_mic_source
EOF
rm -rf "$KI/logs"

# --- units --------------------------------------------------------------------------------
COMMON="Environment=KOISHI_RTC_QQ_BRIDGE_DIR=$KI
Environment=KOISHI_RTC_QQ_QQ_DIR=$QQDIR
Environment=KOISHI_RTC_QQ_AVSDK_PATH=$QQDIR/resources/app/avsdk/libAVSDKPlugin.so
Environment=KOISHI_RTC_QQ_BRIDGE_TOKEN_FILE=$KI/runtime/control.token
Environment=KOISHI_RTC_QQ_BRIDGE_PORT=47867
Environment=KOISHI_RTC_QQ_AV_HOST_PORT=47868
Environment=PULSE_SERVER=unix:$KI/runtime/pulse/native
Environment=HOME=$BASE/qq-home"
CLEAN="ExecStartPre=/bin/sh -c 'find $BASE/qq-home $NCDIR $KI -type d -iname \"log*\" -prune -exec rm -rf {} + 2>/dev/null; find $BASE/qq-home $KI/runtime -type f -name LOG -delete 2>/dev/null; find $BASE/qq-home $KI/runtime -type f -name LOG.old -delete 2>/dev/null; true'"
cat > "$U/sip2im-qq-pulse.service" <<EOF
[Unit]
Description=SIP2IM QQ call audio (private PulseAudio)
[Service]
Type=simple
LogLevelMax=emerg
Environment=HOME=$BASE/qq-home
Environment=PULSE_RUNTIME_PATH=$KI/runtime/pulse
ExecStart=$BASE/bin/pulseaudio -n --daemonize=no --exit-idle-time=-1 --use-pid-file=no --disable-shm=yes --file=$KI/runtime/pulse.pa --log-target=stderr --log-level=0
Restart=always
RestartSec=3
StandardOutput=null
StandardError=null
[Install]
WantedBy=default.target
EOF
cat > "$U/sip2im-qq-avhost.service" <<EOF
[Unit]
Description=SIP2IM QQ AVSDK host (KoishiRTC)
After=sip2im-qq-pulse.service
Requires=sip2im-qq-pulse.service
[Service]
Type=simple
LogLevelMax=emerg
$COMMON
Environment=KOISHI_RTC_QQ_AV_HOST=1
Environment=KOISHI_RTC_QQ_AV_HOST_SUPERVISED=1
Environment=KOISHI_RTC_QQ_AV_HOST_ENTRY=$KI/av-host/host.cjs
# libAVSDKPlugin.so also needs libpulse-mainloop-glib, libEGL and libOpenGL (extracted beside PulseAudio).
Environment=LD_LIBRARY_PATH=$QQDIR/resources/app/avsdk:$QQDIR/resources/app/avsdk/bugly:$PULSE/usr/lib/x86_64-linux-gnu
Environment=LD_PRELOAD=$KI/audio/qq-pulse-guard.so
Environment=KOISHI_RTC_QQ_PULSE_SOURCE=koishi_rtc_qq_mic_source
Environment=KOISHI_RTC_QQ_PULSE_SINK=koishi_rtc_qq_speaker
$CLEAN
ExecStart=/usr/bin/xvfb-run -a $QQDIR/qq --no-sandbox --disable-gpu --user-data-dir=$KI/runtime/av-host-profile
Restart=always
RestartSec=5
StandardOutput=null
StandardError=null
[Install]
WantedBy=default.target
EOF
cat > "$U/sip2im-napcat.service" <<EOF
[Unit]
Description=SIP2IM QQ (official Linux QQ + NapCat + KoishiRTC plugin, loopback only)
After=sip2im-qq-avhost.service
Wants=sip2im-qq-avhost.service
[Service]
Type=simple
LogLevelMax=emerg
$COMMON
Environment=KOISHI_RTC_QQ_DATA_DIR=$KI/runtime/qq-data
$CLEAN
ExecStart=/usr/bin/xvfb-run -a $QQDIR/qq --no-sandbox --disable-gpu --user-data-dir=$KI/runtime/qq-electron-profile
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
Environment=KOISHI_RTC_QQ_BRIDGE_URL=http://127.0.0.1:47867
Environment=KOISHI_RTC_QQ_BRIDGE_TOKEN_FILE=$KI/runtime/control.token
Environment=QQ_PULSE_SERVER=unix:$KI/runtime/pulse/native
Environment=QQ_PAREC=$BASE/bin/parec
Environment=QQ_PACAT=$BASE/bin/pacat
ExecStart=/usr/bin/node $BASE/adapters/qq/src/main.mjs $BASE/runtime/adapter-qq.sock
Restart=always
RestartSec=3
StandardOutput=null
StandardError=null
[Install]
WantedBy=default.target
EOF
# QQ keeps writing its own (encrypted) xlog/mmap diagnostics while running; remove them every
# five minutes so nothing accumulates (D03). Open mmap files are unlinked and released on restart.
cat > "$U/sip2im-qq-logclean.service" <<EOF
[Unit]
Description=SIP2IM remove QQ diagnostic logs
[Service]
Type=oneshot
LogLevelMax=emerg
ExecStart=/bin/sh -c 'for p in "*/log/*" "*/log-cache/*" "*/Log/*"; do find $BASE/qq-home -type f -path "\$\$p" -delete; done 2>/dev/null; find $NCDIR/logs -type f -delete 2>/dev/null; true'
StandardOutput=null
StandardError=null
EOF
cat > "$U/sip2im-qq-logclean.timer" <<EOF
[Unit]
Description=SIP2IM remove QQ diagnostic logs every five minutes
[Timer]
OnBootSec=2min
OnUnitActiveSec=5min
[Install]
WantedBy=timers.target
EOF
systemctl --user daemon-reload
systemctl --user enable sip2im-qq-pulse sip2im-qq-avhost sip2im-napcat sip2im-adapter-qq >/dev/null 2>&1
systemctl --user enable --now sip2im-qq-logclean.timer >/dev/null 2>&1
echo ok
