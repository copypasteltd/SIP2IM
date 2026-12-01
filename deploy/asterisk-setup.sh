#!/bin/sh
# SIP access on Local-server (docs/20261201SIP-SMPP接口接入适配方案.md §7.1).
# Asterisk 18.10 from the Ubuntu 22.04 archive is extracted under ~/sip2im (no root, nothing installed
# system-wide) and runs as the user service sip2im-asterisk. It writes no logs, loads no TLS/SRTP
# modules (D16) and exposes only SIP on 0.0.0.0:47880 (UDP+TCP) and RTP 47900-47939; ARI 47881 and
# AMI 47883 listen on 127.0.0.1.
#
#   EXTERNAL_HOST  public name forwarded by FRP (default sip-core.mwm.mom); its address goes into
#                  external_signaling_address / external_media_address. Rerun after DNS changes.
#   http_proxy     optional, for apt-get download.
set -eu
BASE="$HOME/sip2im"; T="$BASE/third_party/asterisk"; ROOT="$T/root"; S="$BASE/secrets"; U="$HOME/.config/systemd/user"
ETC="$BASE/runtime/asterisk/etc"; VAR="$BASE/runtime/asterisk/var"
SRC="$(cd "$(dirname "$0")" && pwd)/asterisk"
EXTERNAL_HOST="${EXTERNAL_HOST:-sip-core.mwm.mom}"
SIP_PORT=47880 RTP_START=47900 RTP_END=47939 ARI_PORT=47881 AMI_PORT=47883

if [ ! -x "$ROOT/usr/sbin/asterisk" ]; then
  mkdir -p "$T/debs" "$ROOT"
  (cd "$T/debs" && apt-get download asterisk asterisk-modules asterisk-config libsrtp2-1 liburiparser1 >/dev/null)
  (cd "$T/debs" && sha256sum -c - >/dev/null) <<'EOF'
46a07aadfadea867777bc5b8d9db6120e32453814e1d67c50437dd24f83088a6  asterisk_1%3a18.10.0~dfsg+~cs6.10.40431411-2_amd64.deb
a84713d03db1bdbe9ad61b45c5c531276bd8cb999846a563949652afc962f764  asterisk-config_1%3a18.10.0~dfsg+~cs6.10.40431411-2_all.deb
1e21239e34e308eb74d1e94f75b5e3cd3a2feb0fcdb030b776f3cf407bd54e17  asterisk-modules_1%3a18.10.0~dfsg+~cs6.10.40431411-2_amd64.deb
9d495d7a5668e4ba40357cf4a965ff61958068345ce57574ab5f0f1c497653cc  libsrtp2-1_2.4.2-2_amd64.deb
f43eb7e8fd376ac30612eb55e3b0e9ce35ffd73912d8fc25c3738b8408ff03c5  liburiparser1_0.9.6+dfsg-1_amd64.deb
EOF
  for d in "$T"/debs/*.deb; do dpkg-deb -x "$d" "$ROOT"; done
fi

umask 077
mkdir -p "$ETC" "$VAR/lib" "$VAR/spool" "$VAR/run" "$VAR/log" "$S"
for f in asterisk-ari-password asterisk-ami-password; do [ -s "$S/$f" ] || head -c 24 /dev/urandom | od -An -tx1 | tr -d ' \n' > "$S/$f"; done
ARI_PASSWORD=$(cat "$S/asterisk-ari-password"); AMI_PASSWORD=$(cat "$S/asterisk-ami-password")
IP=$(getent ahostsv4 "$EXTERNAL_HOST" 2>/dev/null | awk 'NR==1{print $1}')
if [ -n "$IP" ]; then
  EXTERNAL="external_signaling_address = $IP\nexternal_signaling_port = $SIP_PORT\nexternal_media_address = $IP"
else
  echo "warning: $EXTERNAL_HOST does not resolve; SIP will advertise the server address until this script is rerun" >&2
  EXTERNAL="; external address unset: $EXTERNAL_HOST did not resolve"
fi
for f in "$SRC"/*.conf; do
  sed -e "s|@ROOT@|$ROOT|g" -e "s|@ETC@|$ETC|g" -e "s|@VAR@|$VAR|g" -e "s|@SIP_PORT@|$SIP_PORT|g" \
      -e "s|@RTP_START@|$RTP_START|g" -e "s|@RTP_END@|$RTP_END|g" -e "s|@ARI_PORT@|$ARI_PORT|g" -e "s|@AMI_PORT@|$AMI_PORT|g" \
      -e "s|@ARI_USER@|sip2im|g" -e "s|@AMI_USER@|sip2im|g" -e "s|@ARI_PASSWORD@|$ARI_PASSWORD|g" -e "s|@AMI_PASSWORD@|$AMI_PASSWORD|g" \
      -e "s|@REALM@|$EXTERNAL_HOST|g" -e "s|@EXTERNAL@|$EXTERNAL|g" "$f" > "$ETC/$(basename "$f")"
done
[ -f "$ETC/pjsip_accounts.conf" ] || : > "$ETC/pjsip_accounts.conf"
chmod 700 "$ETC"; chmod 600 "$ETC"/*.conf

mkdir -p "$U"
cat > "$U/sip2im-asterisk.service" <<EOF
[Unit]
Description=SIP2IM Asterisk (external SIP access)
After=network-online.target

[Service]
Environment=LD_LIBRARY_PATH=$ROOT/usr/lib/x86_64-linux-gnu
ExecStart=$ROOT/usr/sbin/asterisk -f -n -q -C $ETC/asterisk.conf
Restart=always
RestartSec=3
StandardOutput=null
StandardError=null
LogLevelMax=emerg

[Install]
WantedBy=default.target
EOF
systemctl --user daemon-reload
systemctl --user enable --now sip2im-asterisk.service >/dev/null
systemctl --user restart sip2im-asterisk.service
echo "Asterisk ready. Add to the Core [access] section: sip_enabled = true, ari_password and ami_password from $S/asterisk-*-password"
