#!/usr/bin/env bash
# Explicit user-service management. Never provisions PostgreSQL or deletes application data.
set -euo pipefail
action=; binary=; data_dir=; service_name=sip2im
while (($#)); do
  case "$1" in
    --action) action="${2:?}"; shift 2;;
    --binary) binary="${2:?}"; shift 2;;
    --data-dir) data_dir="${2:?}"; shift 2;;
    --name) service_name="${2:?}"; shift 2;;
    *) echo 'Usage: bash install-native.sh --action install|start|stop|status|remove [--binary /absolute/sip2im --data-dir /absolute/data] [--name sip2im]' >&2; exit 2;;
  esac
done
[[ "$service_name" =~ ^[a-zA-Z0-9_-]+$ ]] || { echo 'Invalid unit name' >&2; exit 2; }
unit_dir="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user"
unit="$unit_dir/$service_name.service"
case "$action" in
  install)
    [[ "$binary" == /* && "$data_dir" == /* && -f "$binary" && -x "$binary" ]] || { echo 'Choose an executable and absolute data directory.' >&2; exit 2; }
    [[ "$binary" != *$'\n'* && "$data_dir" != *$'\n'* && "$binary" != *$'\r'* && "$data_dir" != *$'\r'* ]] || exit 2
    [[ ! -e "$unit" && ! -L "$unit" ]] || { echo 'Unit exists; remove it explicitly before replacing it.' >&2; exit 1; }
    umask 077
    mkdir -p -- "$unit_dir" "$data_dir"
    chmod 700 -- "$data_dir"
    # systemd uses its own quoting and percent expansion; shell quoting is not sufficient.
    escape_unit() { local v="$1"; v="${v//\\/\\\\}"; v="${v//\"/\\\"}"; v="${v//%/%%}"; v="${v//\$/\$\$}"; printf '%s' "$v"; }
    binary_escaped="$(escape_unit "$binary")"; data_escaped="$(escape_unit "$data_dir")"
    (set -o noclobber; printf '%s\n' '[Unit]' 'Description=SIP2IM Core and Web (external PostgreSQL)' 'After=network.target' '' '[Service]' 'Type=exec' "ExecStart=\"$binary_escaped\" serve --data-dir \"$data_escaped\" --host 127.0.0.1 --port 47860" 'Restart=no' 'UMask=0077' 'NoNewPrivileges=yes' 'StandardOutput=null' 'StandardError=null' 'TimeoutStopSec=40' '' '[Install]' 'WantedBy=default.target' > "$unit")
    systemctl --user daemon-reload
    echo "Registered $service_name.service; not started or enabled. Use --action start after reviewing setup."
    ;;
  start) systemctl --user start "$service_name.service";;
  stop) systemctl --user stop "$service_name.service";;
  status) systemctl --user status "$service_name.service" --no-pager;;
  remove)
    [[ -f "$unit" && ! -L "$unit" ]] || { echo 'Expected an existing regular user unit.' >&2; exit 1; }
    systemctl --user disable --now "$service_name.service"
    rm -- "$unit"
    systemctl --user daemon-reload
    echo 'User unit removed. Data was retained.'
    ;;
  *) echo 'Select --action install|start|stop|status|remove.' >&2; exit 2;;
esac
