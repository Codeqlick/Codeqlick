#!/bin/sh
# Firewall of the apps' machine (architecture 8.5, "Network of an app"). Installed as
# /usr/local/sbin/codeqlick-runner-firewall and run by codeqlick-runner-firewall.service before
# Docker starts and again whenever Docker restarts.
#
# Only SSH and WireGuard are open. Apps (containers on Docker's default bridge) reach the
# internet and nothing else: not the host, not each other, not private or link-local networks,
# not the tunnel, and not port 25.
#
# It owns three chains of its own (CQR-INPUT, CQR-FORWARD, CQR6-INPUT) and rebuilds them in one
# atomic step; it never touches any other chain except to add one jump at the top of INPUT and
# of DOCKER-USER. Idempotent: run it as often as you like.
set -eu

ENV_FILE=${CQ_RUNNER_ENV:-/etc/codeqlick-runner/runner.env}
[ -r "$ENV_FILE" ] || {
  echo "Missing $ENV_FILE (setup-runner.sh writes it)." >&2
  exit 1
}
# shellcheck source=/dev/null
. "$ENV_FILE"
: "${CQ_VPS_IP:?CQ_VPS_IP is not set in $ENV_FILE}"
: "${CQ_TUNNEL_VPS:?}" "${CQ_TUNNEL_RUNNER:?}" "${CQ_TUNNEL_PORT:?}" "${CQ_CADDY_PORT:?}"
: "${CQ_SSH_PORTS:?}" "${CQ_WG_IF:?}" "${CQ_BRIDGE:?}"

# Values go into firewall rules: refuse anything that is not exactly an address or a number.
# Four octets, 0 to 255, no leading zeros, a single line: root sources this file.
ipv4() {
  case "$1" in
    '' | *[!0-9.]*) return 1 ;;
  esac
  printf '%s\n' "$1" | awk -F. '
    { ok = (NF == 4) }
    { for (i = 1; i <= 4; i++) if ($i !~ /^(0|[1-9][0-9]{0,2})$/ || $i + 0 > 255) ok = 0 }
    END { exit !ok }'
}
port() {
  case "$1" in
    '' | *[!0-9]*) return 1 ;;
  esac
  [ "$1" -ge 1 ] && [ "$1" -le 65535 ]
}
for a in "$CQ_VPS_IP" "$CQ_TUNNEL_VPS" "$CQ_TUNNEL_RUNNER"; do
  ipv4 "$a" || { echo "Not an IPv4 address: $a" >&2; exit 1; }
done
for p in $CQ_SSH_PORTS "$CQ_TUNNEL_PORT" "$CQ_CADDY_PORT"; do
  port "$p" || { echo "Not a port: $p" >&2; exit 1; }
done
case "$CQ_WG_IF$CQ_BRIDGE" in *[!a-zA-Z0-9_.-]*) echo "Bad interface name" >&2; exit 1 ;; esac

ssh4=''
ssh6=''
for p in $CQ_SSH_PORTS; do
  ssh4="$ssh4-A CQR-INPUT -p tcp --dport $p -j ACCEPT
"
  ssh6="$ssh6-A CQR6-INPUT -p tcp --dport $p -j ACCEPT
"
done

# ensure_first CMD CHAIN RULE...: the jump described by RULE is the first rule of CHAIN and appears
# once. One transaction of CMD-restore deletes every existing copy by content and inserts the jump
# at position 1, so there is no moment without it, and nothing is ever deleted by position (the
# build agent's firewall or Docker may insert rules at any moment, and a number read a moment ago
# would then point at somebody else's rule). When the copies change between the read and the
# commit the whole transaction is refused and left undone; it is counted again and retried a few
# times, and then the script fails loudly with the old rule still in place.
ensure_first() {
  cmd=$1
  chain=$2
  shift 2
  want="-A $chain $*"
  tries=0
  errf=$(mktemp)
  while :; do
    rules=$($cmd -w -S "$chain")
    copies=$(printf '%s\n' "$rules" | grep -cxF -- "$want" || true)
    if [ "$copies" = 1 ] && [ "$(printf '%s\n' "$rules" | sed -n 2p)" = "$want" ]; then
      rm -f "$errf"
      return 0
    fi
    {
      echo "*filter"
      i=0
      while [ "$i" -lt "$copies" ]; do
        echo "-D $chain $*"
        i=$((i + 1))
      done
      echo "-I $chain 1 $*"
      echo "COMMIT"
    } | "$cmd-restore" -w --noflush >/dev/null 2>"$errf" && { rm -f "$errf"; return 0; }
    tries=$((tries + 1))
    if [ "$tries" -ge 5 ]; then
      echo "Could not put the jump '$*' first in $chain after $tries tries; the old rules are unchanged. Last error of $cmd-restore: $(cat "$errf")" >&2
      rm -f "$errf"
      return 1
    fi
    sleep 1
  done
}

# Declaring a chain in the restore input empties it first; --noflush keeps everything else.
iptables-restore -w --noflush <<RULES
*filter
:CQR-INPUT - [0:0]
:CQR-FORWARD - [0:0]
-A CQR-INPUT -i lo -j ACCEPT
-A CQR-INPUT -m conntrack --ctstate ESTABLISHED,RELATED -j ACCEPT
-A CQR-INPUT -i $CQ_BRIDGE -j DROP
-A CQR-INPUT -i br-+ -j DROP
-A CQR-INPUT -i $CQ_WG_IF -p tcp -s $CQ_TUNNEL_VPS -d $CQ_TUNNEL_RUNNER --dport $CQ_CADDY_PORT -m conntrack --ctstate NEW -j ACCEPT
-A CQR-INPUT -i $CQ_WG_IF -j DROP
${ssh4}-A CQR-INPUT -p udp -s $CQ_VPS_IP --dport $CQ_TUNNEL_PORT -j ACCEPT
-A CQR-INPUT -p icmp --icmp-type echo-request -m limit --limit 5/second -j ACCEPT
-A CQR-INPUT -j DROP
-A CQR-FORWARD -i $CQ_BRIDGE -o $CQ_BRIDGE -j DROP
-A CQR-FORWARD -i $CQ_WG_IF -j DROP
-A CQR-FORWARD -o $CQ_WG_IF -j DROP
-A CQR-FORWARD -o $CQ_BRIDGE -m conntrack --ctstate NEW -j DROP
-A CQR-FORWARD -i $CQ_BRIDGE -p tcp --dport 25 -j DROP
-A CQR-FORWARD -i $CQ_BRIDGE -d 10.0.0.0/8 -j DROP
-A CQR-FORWARD -i $CQ_BRIDGE -d 172.16.0.0/12 -j DROP
-A CQR-FORWARD -i $CQ_BRIDGE -d 192.168.0.0/16 -j DROP
-A CQR-FORWARD -i $CQ_BRIDGE -d 100.64.0.0/10 -j DROP
-A CQR-FORWARD -i $CQ_BRIDGE -d 169.254.0.0/16 -j DROP
-A CQR-FORWARD -i $CQ_BRIDGE -d 198.18.0.0/15 -j DROP
-A CQR-FORWARD -i $CQ_BRIDGE -d 192.0.0.0/24 -j DROP
-A CQR-FORWARD -i $CQ_BRIDGE -d 224.0.0.0/4 -j DROP
-A CQR-FORWARD -i $CQ_BRIDGE -d 240.0.0.0/4 -j DROP
-A CQR-FORWARD -j RETURN
COMMIT
RULES

# DOCKER-USER is Docker's own chain for rules like these. Docker creates it when it starts and
# only makes sure it is called first; creating it here (before Docker starts at boot) is safe.
iptables -w -n -L DOCKER-USER >/dev/null 2>&1 || iptables -w -N DOCKER-USER
ensure_first iptables INPUT -j CQR-INPUT
ensure_first iptables DOCKER-USER -j CQR-FORWARD

# IPv6: Docker has none here (no addresses on the bridge); the host answers SSH and the
# neighbour and router messages IPv6 needs, and nothing else.
if command -v ip6tables-restore >/dev/null 2>&1; then
  ip6tables-restore -w --noflush <<RULES
*filter
:CQR6-INPUT - [0:0]
-A CQR6-INPUT -i lo -j ACCEPT
-A CQR6-INPUT -m conntrack --ctstate ESTABLISHED,RELATED -j ACCEPT
-A CQR6-INPUT -i $CQ_BRIDGE -j DROP
-A CQR6-INPUT -i br-+ -j DROP
-A CQR6-INPUT -p ipv6-icmp -j ACCEPT
-A CQR6-INPUT -p udp -s fe80::/10 --dport 546 -j ACCEPT
${ssh6}-A CQR6-INPUT -j DROP
COMMIT
RULES
  ensure_first ip6tables INPUT -j CQR6-INPUT
fi
echo "Firewall of the apps' machine applied."
