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
#  - creates two chains of its own, CQ-WG0-INPUT and CQ-WG0-FWD, and empties only those;
#  - adds one jump to each at the top of INPUT or DOCKER-USER; every rule inside them matches only wg0,
#    so no packet of any other interface is affected (they return to the rules that follow);
#  - never flushes, deletes or replaces any other chain, and never touches Docker.
# DOCKER-USER is created here when it is missing (Docker only makes sure it exists and is called
# first, as the build agent's firewall also assumes), so the tunnel never comes up unguarded.
set -eu
IF=${CQ_WG_IF:-wg0}
case "$IF" in *[!a-zA-Z0-9_.-]*) echo "Bad interface name: $IF" >&2; exit 1 ;; esac

# ensure_first CMD CHAIN MATCH...: the jump is the first rule of CHAIN and appears once. A new
# jump goes in at position 1 first and only then are older copies removed, so there is no moment
# without the rule (something that runs later, like the build agent's firewall, may have put
# its own rules above an older copy).
ensure_first() {
  cmd=$1
  chain=$2
  shift 2
  want="-A $chain $*"
  [ "$($cmd -w -S "$chain" | sed -n 2p)" = "$want" ] || $cmd -w -I "$chain" 1 "$@"
  while [ "$($cmd -w -S "$chain" | grep -cxF -- "$want")" -gt 1 ]; do
    # Line 1 of -S is the chain's header, so rule N is line N+1; delete the lowest copy.
    n=$($cmd -w -S "$chain" | grep -nxF -- "$want" | tail -n 1 | cut -d: -f1)
    $cmd -w -D "$chain" $((n - 1))
  done
}

apply() {
  # Our chains, emptied and refilled in one step (only these three are declared).
  iptables-restore -w --noflush <<RULES
*filter
:CQ-WG0-INPUT - [0:0]
:CQ-WG0-FWD - [0:0]
-A CQ-WG0-INPUT -m conntrack --ctstate ESTABLISHED,RELATED -j ACCEPT
-A CQ-WG0-INPUT -j DROP
-A CQ-WG0-FWD -i $IF -m conntrack --ctstate ESTABLISHED,RELATED -j RETURN
-A CQ-WG0-FWD -i $IF -j DROP
-A CQ-WG0-FWD -o $IF -j DROP
COMMIT
RULES
  ensure_first iptables INPUT -i "$IF" -j CQ-WG0-INPUT
  iptables -w -n -L DOCKER-USER >/dev/null 2>&1 || iptables -w -N DOCKER-USER
  # Containers of the other projects must not reach the apps' machine through wg0 (their traffic
  # would leave masqueraded as this server's tunnel address): nothing is forwarded out of wg0.
  ensure_first iptables DOCKER-USER -j CQ-WG0-FWD
  if command -v ip6tables >/dev/null 2>&1; then
    # wg0 carries IPv4 only; make sure nothing arrives over it as IPv6 either.
    ip6tables -w -N CQ-WG0-INPUT 2>/dev/null || true
    ip6tables -w -F CQ-WG0-INPUT
    ip6tables -w -A CQ-WG0-INPUT -m conntrack --ctstate ESTABLISHED,RELATED -j ACCEPT
    ip6tables -w -A CQ-WG0-INPUT -j DROP
    ensure_first ip6tables INPUT -i "$IF" -j CQ-WG0-INPUT
  fi
  echo "wg0 guard applied."
}

remove() {
  for cmd in iptables ip6tables; do
    command -v "$cmd" >/dev/null 2>&1 || continue
    for spec in "INPUT -i $IF -j CQ-WG0-INPUT" "DOCKER-USER -j CQ-WG0-FWD"; do
      # shellcheck disable=SC2086
      set -- $spec
      chain=$1
      shift
      while "$cmd" -w -C "$chain" "$@" 2>/dev/null; do
        "$cmd" -w -D "$chain" "$@"
      done
    done
    for chain in CQ-WG0-INPUT CQ-WG0-FWD; do
      if "$cmd" -w -n -L "$chain" >/dev/null 2>&1; then
        "$cmd" -w -F "$chain"
        "$cmd" -w -X "$chain"
      fi
    done
  done
  echo "wg0 guard removed."
}

status() {
  for chain in CQ-WG0-INPUT CQ-WG0-FWD; do
    iptables -w -S "$chain" 2>/dev/null || echo "$chain: absent"
  done
  iptables -w -S INPUT | grep -e "CQ-WG0" || echo "INPUT: no jump"
  iptables -w -S DOCKER-USER 2>/dev/null | grep -e "CQ-WG0" || echo "DOCKER-USER: no jump"
}

case "${1:-}" in
  apply) apply ;;
  remove) remove ;;
  status) status ;;
  *) echo "Usage: $0 apply|remove|status" >&2; exit 2 ;;
esac
