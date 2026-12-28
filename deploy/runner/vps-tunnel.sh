#!/bin/sh
# The production VPS's end of the apps tunnel (architecture 8.5, "Where it runs"). Run by the
# owner as root on the production VPS, after setup-runner.sh has run on the apps' machine:
#
#   sudo sh /srv/codeqlick/deploy/runner/vps-tunnel.sh install --runner-ip <ip> --runner-public-key <key>
#   sudo sh /srv/codeqlick/deploy/runner/vps-tunnel.sh check   --runner-ip <ip>
#   sudo sh /srv/codeqlick/deploy/runner/vps-tunnel.sh status
#   sudo sh /srv/codeqlick/deploy/runner/vps-tunnel.sh remove  [--purge-key]
#
# The private key is generated here and never leaves this server or gets printed; only the
# public key is shown, to be given to the apps' machine.
#
# This server also hosts other projects (/srv/domfeliu, /srv/circlesfera*) and the build agent's
# firewall. This script changes nothing of theirs: it installs wireguard-tools, creates
# wg0 (refusing to continue when a wg0 or the tunnel's addresses already exist and are not ours),
# and adds the guard rules of wg0-guard.sh, which only match traffic of wg0. It never flushes or
# replaces an existing firewall chain and never restarts or reloads Docker. `remove` undoes it.
set -eu

HERE=$(cd "$(dirname "$0")" && pwd)
# shellcheck source=check-lib.sh
. "$HERE/check-lib.sh"

IF=wg0
CONF=/etc/wireguard/$IF.conf
KEY=/etc/wireguard/$IF.key
MARK='# Managed by codeqlick deploy/runner/vps-tunnel.sh. Remove it with: vps-tunnel.sh remove'
GUARD=/usr/local/sbin/codeqlick-wg0-guard
UNIT=/etc/systemd/system/codeqlick-wg0-guard.service
DROPIN_DIR=/etc/systemd/system/wg-quick@$IF.service.d
DROPIN=$DROPIN_DIR/codeqlick-guard.conf
TUNNEL_VPS=${CQ_TUNNEL_VPS:-10.77.0.1}
TUNNEL_RUNNER=${CQ_TUNNEL_RUNNER:-10.77.0.2}
TUNNEL_PORT=${CQ_TUNNEL_PORT:-51820}
CADDY_PORT=${CQ_CADDY_PORT:-8080}

die() {
  echo "$*" >&2
  exit 1
}
log() { printf '\n==> %s\n' "$*"; }
need_root() { [ "$(id -u)" -eq 0 ] || die "Run it as root (sudo)."; }
valid_key() {
  case "$1" in *'
'*) return 1 ;; esac
  printf '%s\n' "$1" | grep -Eq '^[A-Za-z0-9+/]{43}=$'
}

on_exit() {
  rc=$?
  [ "$rc" -eq 0 ] || [ "$rc" -eq 2 ] || printf "\nError: the step above failed (exit %s). It is safe to run the command again, and vps-tunnel.sh remove undoes what was done.\n" "$rc" >&2
}

usage() {
  sed -n '3,9p' "$0" | sed 's/^# \{0,1\}//' >&2
  exit 2
}

parse() {
  RUNNER_IP=''
  RUNNER_KEY=''
  PURGE=0
  while [ $# -gt 0 ]; do
    case "$1" in
      --runner-ip) [ $# -ge 2 ] || usage; RUNNER_IP=$2; shift 2 ;;
      --runner-public-key) [ $# -ge 2 ] || usage; RUNNER_KEY=$2; shift 2 ;;
      --purge-key) PURGE=1; shift ;;
      *) usage ;;
    esac
  done
}

ours() { [ -f "$CONF" ] && head -n 1 "$CONF" | grep -qxF "$MARK"; }

install_tunnel() {
  need_root
  trap on_exit EXIT
  valid_ipv4 "$RUNNER_IP" || die "--runner-ip must be the apps' machine's public IPv4 address."
  valid_key "$RUNNER_KEY" || die "--runner-public-key must be the public key setup-runner.sh printed (44 characters, ends in =)."

  log "Checks before touching anything"
  if [ -e "$CONF" ] && ! ours; then
    die "$CONF exists and is not ours: another tunnel uses $IF. Nothing changed."
  fi
  if ! ours && ip link show "$IF" >/dev/null 2>&1; then
    die "An interface $IF already exists and is not ours. Nothing changed."
  fi
  if ! ours && { ip -4 addr show | grep -q 'inet 10\.77\.0\.'; ip -4 route show | grep -q '^10\.77\.0\.'; } 2>/dev/null; then
    die "Addresses of 10.77.0.0/30 are already in use on this server. Nothing changed."
  fi
  command -v iptables >/dev/null || die "iptables is missing."

  log "wireguard-tools"
  if ! command -v wg >/dev/null || ! command -v wg-quick >/dev/null; then
    # Other projects' services live here: no questions, and no restarts of services by needrestart.
    export DEBIAN_FRONTEND=noninteractive NEEDRESTART_SUSPEND=1
    apt-get update -qq
    apt-get install -y -qq wireguard-tools >/dev/null
  fi

  log "Key (private, stays here)"
  install -d -m 0700 /etc/wireguard
  if [ ! -s "$KEY" ]; then
    (umask 077 && wg genkey >"$KEY")
  fi
  chmod 600 "$KEY"

  log "Guard of $IF (replies only)"
  install -m 0755 "$HERE/wg0-guard.sh" "$GUARD"
  install -m 0644 "$HERE/codeqlick-wg0-guard.service" "$UNIT"
  install -d -m 0755 "$DROPIN_DIR"
  cat >"$DROPIN" <<'DROPIN'
# wg0 comes up only after its guard rules are in place, and after Docker (whose DOCKER-USER chain
# the guard needs). The guard is Wants=, not Requires=, so a Docker restart never takes wg0 down.
[Unit]
Wants=codeqlick-wg0-guard.service
After=codeqlick-wg0-guard.service docker.service
DROPIN

  log "Configuration: $CONF"
  tmp=$(mktemp "$CONF.XXXXXX")
  (
    umask 077
    {
      echo "$MARK"
      echo "[Interface]"
      echo "Address = $TUNNEL_VPS/30"
      echo "PrivateKey = $(cat "$KEY")"
      echo "PreUp = $GUARD apply"
      echo
      echo "[Peer]"
      echo "PublicKey = $RUNNER_KEY"
      echo "AllowedIPs = $TUNNEL_RUNNER/32"
      echo "Endpoint = $RUNNER_IP:$TUNNEL_PORT"
      echo "PersistentKeepalive = 25"
    } >"$tmp"
  )
  chmod 600 "$tmp"
  mv "$tmp" "$CONF"

  log "Starting"
  systemctl daemon-reload
  systemctl enable codeqlick-wg0-guard.service
  # restart, not start: a guard that was already active (and a stale copy of its script) is applied again.
  systemctl restart codeqlick-wg0-guard.service
  # Enabled in both cases: a tunnel that was brought up by hand must also come back after a reboot.
  systemctl enable "wg-quick@$IF"
  if ip link show "$IF" >/dev/null 2>&1; then
    # Already up: apply the new peer without taking the interface down.
    strip=$(mktemp)
    wg-quick strip "$IF" >"$strip"
    wg syncconf "$IF" "$strip"
    rm -f "$strip"
  else
    systemctl start "wg-quick@$IF"
  fi

  pub=$(wg pubkey <"$KEY")
  echo
  echo "Done. This server's PUBLIC key (give it to the apps' machine; the private one never leaves):"
  echo
  echo "  $pub"
  echo
  echo "On the apps' machine:"
  echo "  sudo sh deploy/runner/setup-runner.sh --vps-ip <this server's public IP> --vps-public-key $pub"
  echo "Then, here, in about a minute: sudo sh $HERE/vps-tunnel.sh check --runner-ip $RUNNER_IP"
}

remove_tunnel() {
  need_root
  trap on_exit EXIT
  if [ -e "$CONF" ] && ! ours; then
    die "$CONF is not ours: left alone."
  fi
  log "Removing the tunnel"
  systemctl disable --now "wg-quick@$IF" >/dev/null 2>&1 || true
  # The guard goes only after the interface is gone: wg0 must never be up without it.
  if ip link show "$IF" >/dev/null 2>&1; then
    if ours; then
      ip link delete "$IF" || true
    fi
  fi
  if ip link show "$IF" >/dev/null 2>&1; then
    die "$IF is still up and could not be taken down: the guard rules were kept. Stop what uses $IF, then run remove again."
  fi
  if [ -x "$GUARD" ]; then "$GUARD" remove; fi
  systemctl disable --now codeqlick-wg0-guard.service >/dev/null 2>&1 || true
  rm -f "$CONF" "$UNIT" "$DROPIN" "$GUARD"
  rmdir "$DROPIN_DIR" 2>/dev/null || true
  if [ "$PURGE" = 1 ]; then
    rm -f "$KEY"
    echo "Private key deleted."
  else
    echo "Private key kept in $KEY (use --purge-key to delete it)."
  fi
  systemctl daemon-reload
  echo "Done. Nothing else on this server was touched."
}

status_tunnel() {
  need_root
  wg show "$IF" 2>/dev/null | grep -v 'private key' || echo "$IF is not up"
  if [ -x "$GUARD" ]; then "$GUARD" status; else echo "guard not installed"; fi
}

cleanup() { :; }

check_tunnel() {
  need_root
  valid_ipv4 "$RUNNER_IP" || die "--runner-ip must be the apps' machine's public IPv4 address."
  begin_checks
  echo "Tunnel checks on the production VPS (the apps' machine runs its own: check-runner.sh)"
  echo

  if ip link show "$IF" >/dev/null 2>&1; then pass "$IF is up"; else fail "$IF is up" "start it with: vps-tunnel.sh install"; fi
  allowed=$(wg show "$IF" allowed-ips 2>/dev/null | awk '{print $2}' | tr '\n' ' ' | sed 's/ $//')
  expect "AllowedIPs is one address, the apps' machine's" "$TUNNEL_RUNNER/32" "${allowed:-none}"

  hs=0
  i=0
  while [ "$i" -lt 30 ]; do
    hs=$(wg show "$IF" latest-handshakes 2>/dev/null | awk '{print $2}' | head -n 1)
    [ -n "${hs:-}" ] && [ "$hs" != 0 ] && break
    i=$((i + 1))
    sleep 1
  done
  now=$(date +%s)
  if [ -n "${hs:-}" ] && [ "$hs" != 0 ] && [ $((now - hs)) -lt 180 ]; then
    pass "the apps' machine answered a handshake $((now - hs)) s ago"
  else
    fail "handshake with the apps' machine in the last 3 minutes" "has the apps' machine been given this server's public key and been set up?"
  fi

  # The guard: present, with nothing above it that could accept wg0's traffic, and in both chains.
  if iptables -w -C INPUT -i "$IF" -j CQ-WG0-INPUT 2>/dev/null; then pass "INPUT jumps to the guard for $IF"; else fail "INPUT jumps to the guard for $IF"; fi
  expect "no rule above the guard in INPUT can accept $IF's traffic" "" "$(rules_above_guard iptables INPUT "$IF" | tr '\n' ';')"
  if iptables -w -C DOCKER-USER -j CQ-WG0-FWD 2>/dev/null; then pass "DOCKER-USER jumps to the guard"; else fail "DOCKER-USER jumps to the guard"; fi
  expect "no rule above the guard in DOCKER-USER can accept $IF's traffic" "" "$(rules_above_guard iptables DOCKER-USER "$IF" | tr '\n' ';')"
  rules=$(iptables -w -S CQ-WG0-INPUT | sed -n '2,$p' | tr '\n' ';')
  expect "CQ-WG0-INPUT accepts replies and drops the rest" \
    "-A CQ-WG0-INPUT -m conntrack --ctstate RELATED,ESTABLISHED -j ACCEPT;-A CQ-WG0-INPUT -j DROP;" "$rules"
  rules=$(iptables -w -S CQ-WG0-FWD | sed -n '2,$p' | tr '\n' ';')
  expect "CQ-WG0-FWD lets replies through, drops the rest and nothing leaves through $IF" \
    "-A CQ-WG0-FWD -i $IF -m conntrack --ctstate RELATED,ESTABLISHED -j RETURN;-A CQ-WG0-FWD -i $IF -j DROP;-A CQ-WG0-FWD -o $IF -j DROP;" "$rules"
  # Through the tunnel this server may open one connection: to Caddy.
  expect "Caddy answers through the tunnel ($TUNNEL_RUNNER:$CADDY_PORT)" open "$(probe_host "$TUNNEL_RUNNER" "$CADDY_PORT")"
  expect "the tunnel reaches nothing else of the apps' machine ($TUNNEL_RUNNER:22)" timeout "$(probe_host "$TUNNEL_RUNNER" 22)"
  # Controls: the same machine answers at its public address, so the timeouts above are drops.
  expect "the apps' machine's SSH is reachable at its public address (control)" open "$(probe_host "$RUNNER_IP" 22)"
  expect "Caddy is not reachable at the public address ($RUNNER_IP:$CADDY_PORT)" timeout "$(probe_host "$RUNNER_IP" "$CADDY_PORT")"

  finish 12
}

[ $# -ge 1 ] || usage
cmd=$1
shift
parse "$@"
case "$cmd" in
  install) install_tunnel ;;
  remove) remove_tunnel ;;
  status) status_tunnel ;;
  check) check_tunnel ;;
  *) usage ;;
esac
