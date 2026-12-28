#!/bin/sh
# Firewall of the apps' machine (architecture 8.5, "Network of an app"). Installed as
# /usr/local/sbin/codeqlick-runner-firewall and run by codeqlick-runner-firewall.service before
# Docker starts and again whenever Docker restarts.
#
# Only SSH and WireGuard are open. Apps (containers on Docker's default bridge) reach the
# internet and nothing else: not the host, not each other, not private or link-local networks,
# not the tunnel, and not port 25.
#
# It owns four chains of its own (CQR-INPUT, CQR-FORWARD, CQR6-INPUT) and rebuilds them in one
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
ipv4() { printf '%s\n' "$1" | grep -Eq '^([0-9]{1,3}\.){3}[0-9]{1,3}$'; }
port() { printf '%s\n' "$1" | grep -Eq '^[0-9]{1,5}$'; }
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

# Declaring a chain in the restore input empties it first; --noflush keeps everything else.
iptables-restore --noflush <<RULES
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
-A CQR-FORWARD -i $CQ_BRIDGE -p tcp --dport 25 -j DROP
-A CQR-FORWARD -i $CQ_BRIDGE -d 10.0.0.0/8 -j DROP
-A CQR-FORWARD -i $CQ_BRIDGE -d 172.16.0.0/12 -j DROP
-A CQR-FORWARD -i $CQ_BRIDGE -d 192.168.0.0/16 -j DROP
-A CQR-FORWARD -i $CQ_BRIDGE -d 100.64.0.0/10 -j DROP
-A CQR-FORWARD -i $CQ_BRIDGE -d 169.254.0.0/16 -j DROP
-A CQR-FORWARD -j RETURN
COMMIT
RULES

# DOCKER-USER is Docker's own chain for rules like these. Docker creates it when it starts and
# only makes sure it is called first; creating it here (before Docker starts at boot) is safe.
iptables -n -L DOCKER-USER >/dev/null 2>&1 || iptables -N DOCKER-USER
iptables -C INPUT -j CQR-INPUT 2>/dev/null || iptables -I INPUT 1 -j CQR-INPUT
iptables -C DOCKER-USER -j CQR-FORWARD 2>/dev/null || iptables -I DOCKER-USER 1 -j CQR-FORWARD

# IPv6: Docker has none here (no addresses on the bridge); the host answers SSH and the
# neighbour and router messages IPv6 needs, and nothing else.
if command -v ip6tables-restore >/dev/null 2>&1; then
  ip6tables-restore --noflush <<RULES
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
  ip6tables -C INPUT -j CQR6-INPUT 2>/dev/null || ip6tables -I INPUT 1 -j CQR6-INPUT
fi
echo "Firewall of the apps' machine applied."
