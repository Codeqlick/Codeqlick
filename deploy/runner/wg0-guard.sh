#!/bin/sh
# The production VPS's end of the apps tunnel (architecture 8.5, "Where it runs"): wg0 accepts
# only replies to connections this server opened, and drops everything else, in INPUT and in
# DOCKER-USER (ports published by Docker skip UFW, and traffic wg0 forwards to a container goes
# through DOCKER-USER). Installed as /usr/local/sbin/codeqlick-wg0-guard by vps-tunnel.sh.
#
#   codeqlick-wg0-guard apply    add the rules (idempotent)
#   codeqlick-wg0-guard remove   take them out again
#   codeqlick-wg0-guard status   show them
#
# This server hosts other projects and the build agent's firewall, so this script:
#  - creates two chains of its own, CQ-WG0-INPUT and CQ-WG0-FWD, and flushes only those;
#  - adds one jump to each at the top of INPUT and DOCKER-USER, matching only `-i wg0`, so no
#    packet of any other interface is affected;
#  - never flushes, deletes or replaces any other chain, and never touches Docker.
set -eu
IF=${CQ_WG_IF:-wg0}
case "$IF" in *[!a-zA-Z0-9_.-]*) echo "Bad interface name: $IF" >&2; exit 1 ;; esac

have_chain() { iptables -n -L "$1" >/dev/null 2>&1; }

apply() {
  iptables -n -L INPUT >/dev/null
  # Our chains: replies in, everything else dropped. Declaring a chain empties it (only ours).
  iptables-restore --noflush <<RULES
*filter
:CQ-WG0-INPUT - [0:0]
:CQ-WG0-FWD - [0:0]
-A CQ-WG0-INPUT -m conntrack --ctstate ESTABLISHED,RELATED -j ACCEPT
-A CQ-WG0-INPUT -j DROP
-A CQ-WG0-FWD -m conntrack --ctstate ESTABLISHED,RELATED -j RETURN
-A CQ-WG0-FWD -j DROP
COMMIT
RULES
  iptables -C INPUT -i "$IF" -j CQ-WG0-INPUT 2>/dev/null || iptables -I INPUT 1 -i "$IF" -j CQ-WG0-INPUT
  if have_chain DOCKER-USER; then
    iptables -C DOCKER-USER -i "$IF" -j CQ-WG0-FWD 2>/dev/null ||
      iptables -I DOCKER-USER 1 -i "$IF" -j CQ-WG0-FWD
  elif systemctl is-active --quiet docker 2>/dev/null; then
    # Docker is running but its chain is missing: do not bring the tunnel up unguarded.
    echo "Docker is running but DOCKER-USER does not exist." >&2
    exit 1
  else
    echo "Docker is not running: the DOCKER-USER rule is added when the guard runs after it starts." >&2
  fi
  if command -v ip6tables-restore >/dev/null 2>&1; then
    # wg0 carries IPv4 only; make sure nothing arrives over it as IPv6 either.
    ip6tables -N CQ-WG0-INPUT 2>/dev/null || true
    ip6tables -F CQ-WG0-INPUT
    ip6tables -A CQ-WG0-INPUT -m conntrack --ctstate ESTABLISHED,RELATED -j ACCEPT
    ip6tables -A CQ-WG0-INPUT -j DROP
    ip6tables -C INPUT -i "$IF" -j CQ-WG0-INPUT 2>/dev/null || ip6tables -I INPUT 1 -i "$IF" -j CQ-WG0-INPUT
  fi
  echo "wg0 guard applied."
}

remove() {
  for cmd in iptables ip6tables; do
    command -v "$cmd" >/dev/null 2>&1 || continue
    while "$cmd" -C INPUT -i "$IF" -j CQ-WG0-INPUT 2>/dev/null; do
      "$cmd" -D INPUT -i "$IF" -j CQ-WG0-INPUT
    done
    while "$cmd" -C DOCKER-USER -i "$IF" -j CQ-WG0-FWD 2>/dev/null; do
      "$cmd" -D DOCKER-USER -i "$IF" -j CQ-WG0-FWD
    done
    for chain in CQ-WG0-INPUT CQ-WG0-FWD; do
      if "$cmd" -n -L "$chain" >/dev/null 2>&1; then
        "$cmd" -F "$chain"
        "$cmd" -X "$chain"
      fi
    done
  done
  echo "wg0 guard removed."
}

status() {
  iptables -S CQ-WG0-INPUT 2>/dev/null || echo "CQ-WG0-INPUT: absent"
  iptables -S CQ-WG0-FWD 2>/dev/null || echo "CQ-WG0-FWD: absent"
  iptables -S INPUT | grep -e "CQ-WG0" || echo "INPUT: no jump"
  iptables -S DOCKER-USER 2>/dev/null | grep -e "CQ-WG0" || echo "DOCKER-USER: no jump"
}

case "${1:-}" in
  apply) apply ;;
  remove) remove ;;
  status) status ;;
  *) echo "Usage: $0 apply|remove|status" >&2; exit 2 ;;
esac
