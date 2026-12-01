#!/bin/sh
# FRP client for external SIP / SMPP access (docs/20261201 §10.2, D22, D26).
# Forwards SMPP 47870/TCP (PROXY protocol v2), SIP 47880/TCP+UDP and RTP 47900-47939/UDP from the
# FRP server to this host, with identical remote and local ports. frpc 0.72.0 is verified against the
# release checksums and runs as the user service sip2im-frpc without logs.
#
#   FRPS_ADDR   FRP server address (required)
#   FRPS_PORT   FRP server bind port (default 7000)
#   The FRP token is read from ~/sip2im/secrets/frps-token (0600); it is never passed on a command line.
set -eu
BASE="$HOME/sip2im"; T="$BASE/third_party/frp"; S="$BASE/secrets"; U="$HOME/.config/systemd/user"
: "${FRPS_ADDR:?set FRPS_ADDR}"; FRPS_PORT="${FRPS_PORT:-7000}"; V=0.72.0
[ -s "$S/frps-token" ] || { echo "missing $S/frps-token" >&2; exit 1; }
if [ ! -x "$T/frpc" ] || ! "$T/frpc" --version | grep -qx "$V"; then
  mkdir -p "$T" && cd "$T"
  B=https://github.com/fatedier/frp/releases/download/v$V
  curl -sfL -o "frp_${V}_linux_amd64.tar.gz" "$B/frp_${V}_linux_amd64.tar.gz"
  curl -sfL -o checksums.txt "$B/frp_sha256_checksums.txt"
  grep " frp_${V}_linux_amd64.tar.gz\$" checksums.txt | sha256sum -c - >/dev/null
  tar -xzf "frp_${V}_linux_amd64.tar.gz" "frp_${V}_linux_amd64/frpc" && mv -f "frp_${V}_linux_amd64/frpc" frpc && rmdir "frp_${V}_linux_amd64"
fi
umask 077
TOKEN=$(cat "$S/frps-token")
{
  cat <<EOF
serverAddr = "$FRPS_ADDR"
serverPort = $FRPS_PORT
auth.method = "token"
auth.token = "$TOKEN"
transport.tls.enable = true
loginFailExit = false
log.to = "console"
log.level = "error"

[[proxies]]
name = "sip2im-smpp"
type = "tcp"
localIP = "127.0.0.1"
localPort = 47870
remotePort = 47870
transport.proxyProtocolVersion = "v2"

[[proxies]]
name = "sip2im-sip-tcp"
type = "tcp"
localIP = "127.0.0.1"
localPort = 47880
remotePort = 47880

[[proxies]]
name = "sip2im-sip-udp"
type = "udp"
localIP = "127.0.0.1"
localPort = 47880
remotePort = 47880
EOF
  p=47900
  while [ $p -le 47939 ]; do
    printf '\n[[proxies]]\nname = "sip2im-rtp-%s"\ntype = "udp"\nlocalIP = "127.0.0.1"\nlocalPort = %s\nremotePort = %s\n' $p $p $p
    p=$((p + 1))
  done
} > "$S/frpc.toml"
"$T/frpc" verify -c "$S/frpc.toml" >/dev/null
mkdir -p "$U"
cat > "$U/sip2im-frpc.service" <<EOF
[Unit]
Description=SIP2IM FRP client (external SIP / SMPP)
After=network-online.target

[Service]
ExecStart=$T/frpc -c $S/frpc.toml
Restart=always
RestartSec=5
StandardOutput=null
StandardError=null
LogLevelMax=emerg

[Install]
WantedBy=default.target
EOF
systemctl --user daemon-reload
systemctl --user enable sip2im-frpc.service >/dev/null
systemctl --user restart sip2im-frpc.service
echo "frpc started"
