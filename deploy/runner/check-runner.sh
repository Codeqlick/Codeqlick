#!/bin/sh
# Proves the isolation of the apps' machine (architecture 8.5, "Network of an app" and "Disk of
# an app"). Run it as root on the apps' machine:
#
#   sudo sh deploy/runner/check-runner.sh [--vps-ip IP] [--with-docker-restart] [--local]
#   sudo sh check-runner.sh --vm [--with-docker-restart]     (inside a guest of the production server)
#
# One line per check, PASS or FAIL; the exit status is non-zero when any check fails or could not
# run. A check that couldn't run is a FAIL, never a pass.
#   --vps-ip IP            the production VPS's public IP (default: the one run.sh saved)
#   --with-docker-restart  also restart Docker once and run the isolation checks again
#   --local                only what needs no tunnel and no VPS (run.sh's playbook uses it); the run
#                          says PARTIAL, and is not the proof the slice needs.
#   --vm                   the mode of a guest of the production server (runner_mode=vm): no tunnel and
#                          no VPS to reach; Caddy on the guest's address, the disk with quotas, and an
#                          app's limits of memory, CPU and disk are checked as well. It is complete
#                          (not PARTIAL). deploy/production/check-apps.sh sends it into the guest and
#                          adds, from the host, what only the host can see.
#
# Every "blocked" result has a control: the same destination is reached from the host, so the
# app's timeout can only be a dropped packet, never an address nobody listens on. Only a timeout
# counts as blocked: a refusal means the packet arrived. The destinations are real listeners, in
# this machine's own network namespace stand-ins (addresses in the private ranges, and a public
# test address), so the firewall's forwarding rules are exercised with live traffic.
# Temporary: one network namespace (cqchk), two containers, a folder in the quota filesystem.
set -eu

HERE=$(cd "$(dirname "$0")" && pwd)
# shellcheck source=check-lib.sh
. "$HERE/check-lib.sh"

ENV_FILE=${CQ_RUNNER_ENV:-/etc/codeqlick-runner/runner.env}
IMAGE=${CQ_CHECK_IMAGE:-node:24-bookworm-slim}
PORT=39731
NS=cqchk
PUBLIC_STANDIN=198.51.100.7
LOCAL=0
VM=0
RESTART=0
ARG_VPS_IP=''

usage() {
  sed -n '3,11p' "$0" | sed 's/^# \{0,1\}//' >&2
  exit 2
}
while [ $# -gt 0 ]; do
  case "$1" in
    --vps-ip) [ $# -ge 2 ] || usage; ARG_VPS_IP=$2; shift 2 ;;
    --with-docker-restart) RESTART=1; shift ;;
    --local) LOCAL=1; shift ;;
    --vm) VM=1; LOCAL=1; shift ;;
    *) usage ;;
  esac
done
[ "$(id -u)" -eq 0 ] || { echo "Run it as root (sudo)." >&2; exit 2; }
[ -r "$ENV_FILE" ] || { echo "Missing $ENV_FILE: has run.sh run?" >&2; exit 2; }
# shellcheck source=/dev/null
. "$ENV_FILE"
VPS_IP=${ARG_VPS_IP:-${CQ_VPS_IP:-}}
if [ "$VM" = 1 ]; then
  # A guest has no VPS to reach: it is told its own address and the host's end of its network.
  [ "${CQ_MODE:-}" = vm ] || { echo "$ENV_FILE is not that of a guest of the production server (CQ_MODE=vm): run the playbook with runner_mode=vm." >&2; exit 2; }
  if ! valid_ipv4 "${CQ_VM_ADDRESS:-}" || ! valid_ipv4 "${CQ_VM_HOST:-}"; then
    echo "CQ_VM_ADDRESS and CQ_VM_HOST are not addresses in $ENV_FILE." >&2
    exit 2
  fi
else
  valid_ipv4 "$VPS_IP" || { echo "--vps-ip is required." >&2; exit 2; }
fi
MNT=${CQ_APPS_DIR:-/var/lib/codeqlick-runner}
WG=${CQ_WG_IF:-wg0}
BR=${CQ_BRIDGE:-docker0}

WORK=$(mktemp -d)
CONTAINERS=''
PIDS=''

stop_listeners() {
  for p in $PIDS; do kill "$p" 2>/dev/null || true; done
  PIDS=''
}

cleanup() {
  for c in $CONTAINERS; do docker rm -f "$c" >/dev/null 2>&1 || true; done
  stop_listeners
  standins_down
  rm -rf "$MNT/.check-quota-$$" "$MNT/.check-noquota-$$" 2>/dev/null || true
  rm -rf "$WORK"
}

# ---------------------------------------------------------------- stand-ins for far networks
STANDINS='10.254.254.2 172.31.254.2 192.168.254.2 100.64.254.2 169.254.254.2 198.18.254.2 192.0.0.9'

standins_down() {
  for a in $STANDINS $PUBLIC_STANDIN; do ip route del "$a/32" 2>/dev/null || true; done
  ip link del "$NS-h" 2>/dev/null || true
  ip netns del "$NS" 2>/dev/null || true
}

standins_up() {
  standins_down
  ip netns add "$NS"
  ip link add "$NS-h" type veth peer name "$NS-n"
  ip link set "$NS-n" netns "$NS"
  ip addr add 10.254.254.1/30 dev "$NS-h"
  ip link set "$NS-h" up
  ip netns exec "$NS" ip link set lo up
  ip netns exec "$NS" ip addr add 10.254.254.2/30 dev "$NS-n"
  ip netns exec "$NS" ip link set "$NS-n" up
  # A way back for everything, so a dropped packet is the firewall's doing, not a missing route.
  ip netns exec "$NS" ip route add default via 10.254.254.1
  for a in 172.31.254.2 192.168.254.2 100.64.254.2 169.254.254.2 198.18.254.2 192.0.0.9 "$PUBLIC_STANDIN"; do
    ip netns exec "$NS" ip addr add "$a/32" dev lo
    ip route add "$a/32" via 10.254.254.2 dev "$NS-h"
  done
}

# listen_bg LABEL [NETNS] ADDRESS:PORT...  starts a listener that accepts and closes.
listen_bg() {
  label=$1
  ns=$2
  shift 2
  if [ "$ns" = - ]; then prefix=''; else prefix="ip netns exec $ns"; fi
  # shellcheck disable=SC2086
  $prefix python3 -I -c '
import selectors, socket, sys
sel = selectors.DefaultSelector()
for spec in sys.argv[1:]:
    host, port = spec.rsplit(":", 1)
    s = socket.socket()
    s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    s.bind((host, int(port)))
    s.listen(16)
    sel.register(s, selectors.EVENT_READ)
print("ready", flush=True)
while True:
    for key, _ in sel.select():
        conn, _ = key.fileobj.accept()
        conn.close()
' "$@" >"$WORK/$label.out" 2>&1 &
  PIDS="$PIDS $!"
  i=0
  while ! grep -qx ready "$WORK/$label.out" 2>/dev/null; do
    i=$((i + 1))
    [ "$i" -lt 50 ] || return 1
    sleep 0.1
  done
}

# ---------------------------------------------------------------- the container's probe
# JavaScript for node, passed as it is: the shell must not expand anything in it.
# shellcheck disable=SC2016
PROBE='
const net = require("node:net");
const fs = require("node:fs");
const os = require("node:os");
const one = (t) => new Promise((done) => {
  const i = t.lastIndexOf(":");
  const s = net.connect({ host: t.slice(0, i), port: Number(t.slice(i + 1)) });
  const timer = setTimeout(() => { s.destroy(); done("timeout"); }, 4000);
  s.on("connect", () => { clearTimeout(timer); s.destroy(); done("open"); });
  s.on("error", (e) => { clearTimeout(timer); done(e.code === "ECONNREFUSED" ? "refused" : "error:" + e.code); });
});
(async () => {
  const targets = (process.env.TARGETS || "").split(" ").filter(Boolean);
  const results = await Promise.all(targets.map(one));
  targets.forEach((t, i) => console.log(t + " " + results[i]));
  const v6 = Object.values(os.networkInterfaces()).flat().filter((a) => a.family === "IPv6" && !a.internal).length;
  console.log("META ipv6 " + v6);
  const ns = fs.readFileSync("/etc/resolv.conf", "utf8").split("\n").filter((l) => l.startsWith("nameserver ")).map((l) => l.split(" ")[1]);
  console.log("META dns " + ns.join(","));
})();'
# shellcheck disable=SC2016
LISTENER='require("node:net").createServer((s) => s.end()).listen(9000, "0.0.0.0");'

sandbox_args() {
  printf '%s' "--runtime runsc --network bridge --cap-drop ALL --security-opt no-new-privileges"
}

result() { awk -v t="$1" '$1 == t { print $2 }' "$WORK/probe.out"; }

blocked() { # NAME TARGET
  c=$(result "$2")
  h=$(probe_host "${2%:*}" "${2##*:}")
  if [ "$h" != open ]; then
    fail "$1" "control failed: from the host, $2 gave '$h' (wanted open), so a timeout from an app would prove nothing"
  elif [ "$c" = timeout ]; then
    pass "$1 (app: timeout; control from the host: open)"
  else
    fail "$1" "from an app, $2 gave '${c:-nothing}' (wanted timeout: dropped, not answered)"
  fi
}

reached() { # NAME TARGET
  expect "$1" open "$(result "$2")"
}

# ---------------------------------------------------------------- the sections
section_config() {
  echo "-- Docker and gVisor"
  if docker info >/dev/null 2>&1; then pass "Docker answers"; else fail "Docker answers"; fi
  rt=$(docker info --format '{{json .Runtimes}}' 2>/dev/null || true)
  case "$rt" in
    *'"runsc"'*'--platform=systrap'*) pass "runsc is registered with the Systrap platform" ;;
    *) fail "runsc is registered with the Systrap platform" "$rt" ;;
  esac
  v=$(docker run --rm --runtime runsc --cap-drop ALL "$IMAGE" cat /proc/version 2>&1 | head -n 1 || true)
  # gVisor answers with a kernel of its own, whose name says so (its number changes with the version).
  case "$v" in
    "$(head -n 1 /proc/version)") fail "containers run under gVisor" "they see the machine's own kernel: $v" ;;
    'Linux version '*-gvisor*) pass "containers run under gVisor ($v)" ;;
    *) fail "containers run under gVisor" "/proc/version says: $v" ;;
  esac
  expect "traffic between containers is off (icc)" false \
    "$(docker network inspect bridge --format '{{index .Options "com.docker.network.bridge.enable_icc"}}' 2>/dev/null || echo unknown)"
  expect "the default bridge has no IPv6" false "$(docker network inspect bridge --format '{{.EnableIPv6}}' 2>/dev/null || echo unknown)"

  echo "-- What listens"
  ssh_re=$(printf '%s' "$CQ_SSH_PORTS" | tr ' ' '|')
  if [ "$VM" = 1 ]; then
    caddy_addr=$CQ_VM_ADDRESS
  else
    caddy_addr=$CQ_TUNNEL_RUNNER
  fi
  open=$(ss -H -lntu 2>/dev/null | awk '{ print $1 " " $5 }' |
    grep -Ev ' (127\.|\[::1\]|localhost)' |
    grep -Ev '^udp .*:(68|546)$' |
    grep -Ev "^tcp .*:($ssh_re)\$" |
    { if [ "$VM" = 1 ]; then cat; else grep -Ev "^udp .*:${CQ_TUNNEL_PORT}\$"; fi; } |
    grep -Ev "^tcp ${caddy_addr}:${CQ_CADDY_PORT}\$" | tr '\n' ';' || true)
  if [ "$VM" = 1 ]; then
    expect "only SSH and Caddy (on this machine's own address) listen on the network" "" "$open"
  else
    expect "only SSH, WireGuard and Caddy (on the tunnel address) listen on the network" "" "$open"
  fi
  caddy=$(ss -H -lntp 2>/dev/null | grep '"caddy"' | awk '{ print $4 }' | sort | tr '\n' ' ' | sed 's/ $//')
  want=$(printf '%s\n%s\n' "127.0.0.1:2019" "${caddy_addr}:${CQ_CADDY_PORT}" | sort | tr '\n' ' ' | sed 's/ $//')
  expect "Caddy listens only on $([ "$VM" = 1 ] && echo "this machine's own address" || echo "the tunnel address") and its admin port on localhost" "$want" "$caddy"
  if [ "$VM" = 1 ]; then
    cfg=$(curl -fsS --max-time 5 http://127.0.0.1:2019/config/apps/http/servers 2>/dev/null | tr -d ' \n' || true)
    ranges=$(printf '%s' "$cfg" | grep -o '"ranges":\[[^]]*\]' | tr '\n' ' ' | sed 's/ $//')
    expect "Caddy trusts the proxy headers of the host's end of the network and of nobody else" "\"ranges\":[\"${CQ_VM_HOST}/32\"]" "${ranges:-none}" \
      "its running configuration: $(printf '%s' "$cfg" | head -c 200)"
    body=$(curl -fsS --max-time 5 "http://${CQ_VM_ADDRESS}:${CQ_CADDY_PORT}/__cq_runner" 2>/dev/null || echo unreachable)
    expect "Caddy answers on this machine's own address" ok "$body"
    expect "Caddy answers an unknown route with 404 and says no app runs" "404 No app is running here." \
      "$(curl -sS --max-time 5 -o "$WORK/caddy404" -w '%{http_code}' "http://${CQ_VM_ADDRESS}:${CQ_CADDY_PORT}/x" 2>/dev/null || echo unreachable) $(cat "$WORK/caddy404" 2>/dev/null || true)"
  fi

  echo "-- Firewall"
  if systemctl is-enabled --quiet nftables.service && systemctl is-active --quiet nftables.service; then
    pass "the firewall service is enabled (it loads the rules at boot, before the network) and active"
  else
    fail "the firewall service is enabled (it loads the rules at boot, before the network) and active"
  fi
  # In a guest the rules that drop have counters and names (which the host's checks read): the lines
  # are compared without them, as the playbook wrote them.
  fw_in=$(nft list chain inet codeqlick input 2>/dev/null || true)
  fw_in_n=$(printf '%s\n' "$fw_in" | sed -E 's/^[[:space:]]+//; s/ counter packets [0-9]+ bytes [0-9]+//; s/ comment "[^"]*"//')
  fw_fwd=$(nft list chain inet codeqlick forward 2>/dev/null | sed -E 's/^[[:space:]]+//; s/ counter packets [0-9]+ bytes [0-9]+//; s/ comment "[^"]*"//' || true)
  if printf '%s\n' "$fw_in" | grep -Eq 'hook input priority (filter - 10|-10); policy drop;'; then
    pass "INPUT drops what it does not accept, and its chain runs before Docker's rules"
  else
    fail "INPUT drops what it does not accept, and its chain runs before Docker's rules" "$fw_in"
  fi
  if printf '%s\n' "$fw_fwd" | grep -Eq 'hook forward priority (filter - 10|-10);'; then pass "the forwarding chain runs before Docker's rules"; else fail "the forwarding chain runs before Docker's rules" "$fw_fwd"; fi
  docker_unit=$(systemctl cat docker.service 2>/dev/null || true)
  if [ "$(systemctl show docker.service -p Requires --value 2>/dev/null | tr ' ' '\n' | grep -cx nftables.service)" = 1 ] &&
    [ "$(systemctl show docker.service -p After --value 2>/dev/null | tr ' ' '\n' | grep -cx nftables.service)" = 1 ] &&
    printf '%s\n' "$docker_unit" | grep -qxF 'ExecStartPre=/usr/sbin/nft --file /etc/nftables.conf' &&
    printf '%s\n' "$docker_unit" | grep -qxF 'ExecStartPre=/usr/sbin/nft list table inet codeqlick'; then
    pass "Docker refuses to start without the firewall (its unit requires the service, loads the rules and needs the table to exist)"
  else
    fail "Docker refuses to start without the firewall (its unit requires the service, loads the rules and needs the table to exist)" "the docker.service drop-in is missing or incomplete: run run.sh again"
  fi
  expect "stopping the firewall service does not remove the rules (no ExecStop)" "" "$(systemctl show nftables.service -p ExecStop --value 2>/dev/null || echo unknown)"
  if [ "$VM" = 1 ]; then
    # Every rule that accepts, whole, as nft prints it (it always writes the default burst): nothing
    # else lets a packet in.
    ports=$(printf '%s' "$CQ_SSH_PORTS" | sed 's/ /, /g')
    want_acc=$(printf '%s\n' 'iifname "lo" accept' 'ct state established,related accept' \
      "ip saddr ${CQ_VM_HOST} tcp dport { ${ports}, ${CQ_CADDY_PORT} } accept" \
      'icmp type echo-request limit rate 5/second burst 5 packets accept' 'meta l4proto ipv6-icmp accept' \
      'ip6 saddr fe80::/10 udp dport 546 accept' | sort | tr '\n' ';')
    got_acc=$(printf '%s\n' "$fw_in_n" | grep ' accept$' | sort | tr '\n' ';')
    expect "the input chain accepts exactly these: loopback, replies, SSH and Caddy's port from the host's end (${CQ_VM_HOST}), ping at a bounded rate, IPv6's own messages" "$want_acc" "$got_acc"
    expect "the input chain drops what comes from the apps' bridges" 2 "$(printf '%s\n' "$fw_in_n" | grep -Ec '^iifname "(docker0|br-\*)" drop$')"
  elif printf '%s\n' "$fw_in" | sed 's/^[[:space:]]*//' | grep -qxF "iifname \"$WG\" drop"; then
    pass "nothing but the VPS's connection to Caddy gets in through the tunnel interface, in IPv4 or IPv6"
  else
    fail "nothing but the VPS's connection to Caddy gets in through the tunnel interface, in IPv4 or IPv6" "no 'iifname \"$WG\" drop' in the input chain"
  fi
  missing=''
  if [ "$VM" = 1 ]; then rules="iifname \"$BR\" oifname \"$BR\" drop|oifname \"$BR\" ct state new drop|iifname \"$BR\" tcp dport 25 drop"
  else rules="iifname \"$BR\" oifname \"$BR\" drop|iifname \"$WG\" drop|oifname \"$WG\" drop|oifname \"$BR\" ct state new drop|iifname \"$BR\" tcp dport 25 drop"; fi
  oldifs=$IFS
  IFS='|'
  for r in $rules; do
    printf '%s\n' "$fw_fwd" | grep -qxF "$r" || missing="$missing [$r]"
  done
  IFS=$oldifs
  for net in 10.0.0.0/8 172.16.0.0/12 192.168.0.0/16 100.64.0.0/10 169.254.0.0/16 198.18.0.0/15 192.0.0.0/24 224.0.0.0/4 240.0.0.0/4; do
    printf '%s\n' "$fw_fwd" | grep -qxF "iifname \"$BR\" ip daddr $net drop" || missing="$missing [to $net]"
  done
  if [ "$VM" = 1 ]; then
    expect "the forwarding chain has these 21 rules and no other" 21 "$(printf '%s\n' "$fw_fwd" | grep -Ec ' drop$|accept$')"
    # What all the apps together may take, a little below the host's caps for the machine (architecture 8.5, slice 2).
    lim=''
    for r in \
      "iifname \"$BR\" oifname != \"$BR\" ip daddr ${CQ_SERVER_ADDRESS} ct state new add @app_srv_conns { ip saddr ct count over ${CQ_APP_SERVER_MAX_CONNECTIONS} } drop" \
      "iifname \"$BR\" oifname != \"$BR\" ip daddr ${CQ_SERVER_ADDRESS} ct state new meter app_srv_new size 65535 { ip saddr timeout 5m limit rate over ${CQ_APP_NEW_PER_SECOND}/second burst $((CQ_APP_NEW_PER_SECOND * 2)) packets } drop" \
      "iifname \"$BR\" oifname != \"$BR\" ct state new add @app_conns { ip saddr ct count over ${CQ_APP_MAX_CONNECTIONS} } drop" \
      "iifname \"$BR\" oifname != \"$BR\" ct state new meter app_new size 65535 { ip saddr timeout 5m limit rate over ${CQ_APP_NEW_PER_SECOND}/second burst $((CQ_APP_NEW_PER_SECOND * 2)) packets } drop" \
      "iifname \"$BR\" oifname != \"$BR\" ip daddr ${CQ_SERVER_ADDRESS} ct state new add @srv_conns { ip daddr ct count over ${CQ_SERVER_MAX_CONNECTIONS} } drop" \
      "iifname \"$BR\" oifname != \"$BR\" ip daddr ${CQ_SERVER_ADDRESS} ct state new limit rate over ${CQ_SERVER_NEW_PER_SECOND}/second burst $((CQ_SERVER_NEW_PER_SECOND * 2)) packets drop" \
      "iifname \"$BR\" oifname != \"$BR\" ct state new add @all_conns { iifname ct count over ${CQ_TOTAL_MAX_CONNECTIONS} } drop" \
      "iifname \"$BR\" oifname != \"$BR\" ct state new limit rate over ${CQ_TOTAL_NEW_PER_SECOND}/second burst $((CQ_TOTAL_NEW_PER_SECOND * 2)) packets drop" \
      "iifname \"$BR\" oifname != \"$BR\" limit rate over ${CQ_OUT_MBYTES_PER_SECOND} mbytes/second drop"; do
      printf '%s\n' "$fw_fwd" | grep -qxF "$r" || lim="$lim [$r]"
    done
    expect "the apps' limits are all there (per app and shared: connections and new ones a second to the server's address and in all, and the bandwidth)" "" "$lim"
    # Each app's own limit is evaluated before the shared one, so one app's excess never reaches what the others share.
    o_app=$(printf '%s\n' "$fw_fwd" | grep -n '@app_conns' | head -n 1 | cut -d: -f1)
    o_all=$(printf '%s\n' "$fw_fwd" | grep -n '@all_conns' | head -n 1 | cut -d: -f1)
    if [ -n "$o_app" ] && [ -n "$o_all" ] && [ "$o_app" -lt "$o_all" ]; then
      pass "each app's own limits come before the limits all the apps share"
    else
      fail "each app's own limits come before the limits all the apps share" "per app at '${o_app:-none}', shared at '${o_all:-none}'"
    fi
  fi
  expect "the forwarding rules (bridge to bridge, tunnel, new connections into the bridge, port 25, private and reserved ranges) are all there" "" "$missing"

  echo "-- Disk quotas"
  if findmnt -no OPTIONS "$MNT" 2>/dev/null | grep -q prjquota; then pass "$MNT is a filesystem mounted with project quotas"; else fail "$MNT is a filesystem mounted with project quotas"; fi
  q="$MNT/.check-quota-$$"
  n="$MNT/.check-noquota-$$"
  rm -rf "$q" "$n"
  mkdir "$q" "$n"
  if ! /usr/local/sbin/codeqlick-runner-quota set "$q" 3999999001 8; then
    fail "a quota of 8 MB can be set on an instance's folder"
  else
    if dd if=/dev/zero of="$q/within" bs=1M count=4 conv=fsync 2>/dev/null; then pass "an instance writes 4 MB inside an 8 MB quota"; else fail "an instance writes 4 MB inside an 8 MB quota"; fi
    if dd if=/dev/zero of="$q/over" bs=1M count=16 conv=fsync 2>/dev/null; then fail "an instance can't write 16 MB over an 8 MB quota" "the write succeeded"; else pass "an instance can't write 16 MB over an 8 MB quota"; fi
    if dd if=/dev/zero of="$n/free" bs=1M count=16 conv=fsync 2>/dev/null; then pass "a folder without a quota takes the same 16 MB (control)"; else fail "a folder without a quota takes the same 16 MB (control)"; fi
    /usr/local/sbin/codeqlick-runner-quota clear "$q" 3999999001 || fail "the quota can be removed again"
  fi
  rm -rf "$q" "$n"
}

section_sandbox_body() {
  echo "-- Apps (containers under gVisor on the default bridge)"
  standins_up
  gw=$(docker network inspect bridge --format '{{(index .IPAM.Config 0).Gateway}}')
  pubhost=$(ip -4 route get 1.1.1.1 | awk '{ for (i = 1; i < NF; i++) if ($i == "src") print $(i + 1) }')
  [ -n "$gw" ] && [ -n "$pubhost" ] || { fail "the bridge and the public address of this machine are known" "gateway '$gw', address '$pubhost'"; return 0; }
  # The control for the SSH lines is the first saved SSH port that answers from the host itself
  # (a saved port that nothing listens on would make the control fail for the wrong reason).
  ssh1=""
  for p in $CQ_SSH_PORTS; do
    if [ "$(probe_host "$pubhost" "$p")" = open ]; then
      ssh1=$p
      break
    fi
  done
  [ -n "$ssh1" ] || { fail "a saved SSH port ($CQ_SSH_PORTS) answers from the host at $pubhost (control)" "nothing listens on it: is sshd on another port? run run.sh again"; return 0; }

  listen_bg host - "0.0.0.0:$PORT" || { fail "a test listener starts on the host"; return 0; }
  listen_bg far "$NS" "0.0.0.0:$PORT" "0.0.0.0:25" "0.0.0.0:2525" || { fail "test listeners start in the stand-in namespace"; return 0; }

  b="cqcheck-b-$$"
  CONTAINERS="$CONTAINERS $b"
  # shellcheck disable=SC2046
  docker run -d --rm --name "$b" $(sandbox_args) "$IMAGE" node -e "$LISTENER" >/dev/null
  b_ip=''
  i=0
  while [ -z "$b_ip" ] && [ "$i" -lt 30 ]; do
    b_ip=$(docker inspect "$b" --format '{{.NetworkSettings.Networks.bridge.IPAddress}}' 2>/dev/null || true)
    i=$((i + 1))
    sleep 0.5
  done
  # Docker 29 (API 1.52) no longer fills NetworkSettings.IPAddress: the address is under Networks.
  [ -n "$b_ip" ] || { fail "the second app has an address on the bridge" "docker inspect gave none (NetworkSettings.Networks.bridge.IPAddress)"; docker rm -f "$b" >/dev/null 2>&1 || true; return 0; }
  j=0
  while [ "$(probe_host "$b_ip" 9000)" != open ] && [ "$j" -lt 20 ]; do
    j=$((j + 1))
    sleep 0.5
  done

  targets="registry.npmjs.org:443 $PUBLIC_STANDIN:$PORT $PUBLIC_STANDIN:2525 $PUBLIC_STANDIN:25"
  targets="$targets $gw:$PORT $gw:$ssh1 $pubhost:$PORT $pubhost:$ssh1 $b_ip:9000"
  [ "$VM" = 1 ] || targets="$targets ${CQ_TUNNEL_RUNNER}:$PORT"
  # Caddy's admin API is on 127.0.0.1 only; from an app its port, at the bridge's and the machine's addresses, is dropped.
  [ "$VM" = 0 ] || targets="$targets $gw:2019 ${CQ_VM_ADDRESS}:2019"
  for a in $STANDINS; do targets="$targets $a:$PORT"; done
  [ "$LOCAL" = 1 ] || targets="$targets $VPS_IP:443"
  # shellcheck disable=SC2046
  docker run --rm $(sandbox_args) -e "TARGETS=$targets" "$IMAGE" node -e "$PROBE" >"$WORK/probe.out" 2>"$WORK/probe.err" ||
    fail "the sandboxed probe ran" "$(head -c 300 "$WORK/probe.err")"
  [ -s "$WORK/probe.out" ] || fail "the sandboxed probe printed results" "no output: nothing below can pass"

  echo "-- An app reaches the internet"
  reached "DNS and HTTPS to the npm registry" registry.npmjs.org:443
  reached "a public address (the test address $PUBLIC_STANDIN, a real listener)" "$PUBLIC_STANDIN:$PORT"
  reached "a public port other than 25 ($PUBLIC_STANDIN:2525)" "$PUBLIC_STANDIN:2525"
  if [ "$LOCAL" = 0 ]; then reached "the production VPS's public address ($VPS_IP:443)" "$VPS_IP:443"; fi
  dns=$(awk '$1 == "META" && $2 == "dns" { print $3 }' "$WORK/probe.out")
  expect "an app resolves names through public resolvers" "1.1.1.1,9.9.9.9" "$dns"
  expect "an app has no IPv6 address" 0 "$(awk '$1 == "META" && $2 == "ipv6" { print $3 }' "$WORK/probe.out")"

  echo "-- An app reaches nothing else"
  blocked "an app can't open port 25" "$PUBLIC_STANDIN:25"
  blocked "an app can't reach the host at the bridge address ($gw:$PORT)" "$gw:$PORT"
  blocked "an app can't reach the host's SSH at the bridge address ($gw:$ssh1)" "$gw:$ssh1"
  blocked "an app can't reach the host at its public address ($pubhost:$PORT)" "$pubhost:$PORT"
  blocked "an app can't reach the host's SSH at its public address ($pubhost:$ssh1)" "$pubhost:$ssh1"
  if [ "$VM" = 0 ]; then blocked "an app can't reach the host at the tunnel address (${CQ_TUNNEL_RUNNER}:$PORT)" "${CQ_TUNNEL_RUNNER}:$PORT"; fi
  if [ "$VM" = 1 ]; then
    expect "Caddy's admin API answers on this machine's localhost (control)" open "$(probe_host 127.0.0.1 2019)"
    # Nothing listens there, so a refusal would show the packet arrived and was answered by the kernel: only a drop is a timeout.
    expect "an app can't reach Caddy's admin port at the bridge address ($gw:2019)" timeout "$(result "$gw:2019")"
    expect "an app can't reach Caddy's admin port at the machine's own address (${CQ_VM_ADDRESS}:2019)" timeout "$(result "${CQ_VM_ADDRESS}:2019")"
  fi
  blocked "an app can't reach another app ($b_ip:9000)" "$b_ip:9000"
  blocked "an app can't reach 10.0.0.0/8 (10.254.254.2)" "10.254.254.2:$PORT"
  blocked "an app can't reach 172.16.0.0/12 (172.31.254.2)" "172.31.254.2:$PORT"
  blocked "an app can't reach 192.168.0.0/16 (192.168.254.2)" "192.168.254.2:$PORT"
  blocked "an app can't reach 100.64.0.0/10 (100.64.254.2)" "100.64.254.2:$PORT"
  blocked "an app can't reach 169.254.0.0/16 (169.254.254.2)" "169.254.254.2:$PORT"
  blocked "an app can't reach 198.18.0.0/15 (198.18.254.2)" "198.18.254.2:$PORT"
  blocked "an app can't reach 192.0.0.0/24 (192.0.0.9)" "192.0.0.9:$PORT"

  docker rm -f "$b" >/dev/null 2>&1 || true
  standins_down
}

# The listeners and stand-ins of a section are stopped when it ends, whichever way it ends.
section_sandbox() {
  section_sandbox_body
  stop_listeners
  standins_down
}

section_tunnel() {
  echo "-- The tunnel (this machine's end; the production VPS runs its own check)"
  if ip link show "$WG" >/dev/null 2>&1; then pass "$WG is up"; else fail "$WG is up"; return 0; fi
  peers=$(wg show "$WG" allowed-ips | awk '{ print $2 }' | tr '\n' ' ' | sed 's/ $//')
  expect "AllowedIPs is one address, the production VPS's" "${CQ_TUNNEL_VPS}/32" "${peers:-none}" "has the VPS's public key been given to run.sh?"
  hs=0
  i=0
  while [ "$i" -lt 30 ]; do
    hs=$(wg show "$WG" latest-handshakes | awk '{ print $2 }' | head -n 1)
    [ -n "${hs:-}" ] && [ "$hs" != 0 ] && break
    i=$((i + 1))
    sleep 1
  done
  now=$(date +%s)
  if [ -n "${hs:-}" ] && [ "$hs" != 0 ] && [ $((now - hs)) -lt 180 ]; then pass "handshake with the production VPS $((now - hs)) s ago"; else fail "handshake with the production VPS in the last 3 minutes" "is vps-tunnel.sh installed on the VPS?"; fi
  # This machine can't open a connection through the tunnel: the VPS drops it. The control is the
  # same ports at the VPS's public address, where they answer.
  expect "SSH answers at the VPS's public address (control)" open "$(probe_host "$VPS_IP" 22)"
  expect "HTTPS answers at the VPS's public address (control)" open "$(probe_host "$VPS_IP" 443)"
  expect "this machine can't open a connection to the VPS through the tunnel (${CQ_TUNNEL_VPS}:22)" timeout "$(probe_host "$CQ_TUNNEL_VPS" 22)"
  expect "this machine can't open a connection to the VPS through the tunnel (${CQ_TUNNEL_VPS}:443)" timeout "$(probe_host "$CQ_TUNNEL_VPS" 443)"
  # The half of the guard that sits in DOCKER-USER: a port that Docker publishes on every address
  # skips INPUT, so only a rule in DOCKER-USER can close it on wg0. The control is the same port at
  # the public address. (5432 is cloud-pg, the teams' databases; CQ_CHECK_DOCKER_PORT picks another one.)
  dbp=${CQ_CHECK_DOCKER_PORT:-5432}
  expect "a port published by Docker on the VPS answers at its public address (control, $VPS_IP:$dbp)" open "$(probe_host "$VPS_IP" "$dbp")" "this check needs a Docker-published port on the VPS: set CQ_CHECK_DOCKER_PORT"
  expect "...and is closed through the tunnel (${CQ_TUNNEL_VPS}:$dbp): the DOCKER-USER half of the guard" timeout "$(probe_host "$CQ_TUNNEL_VPS" "$dbp")"
  body=$(curl -fsS --max-time 5 "http://${CQ_TUNNEL_RUNNER}:${CQ_CADDY_PORT}/__cq_runner" 2>/dev/null || echo unreachable)
  expect "Caddy answers on the tunnel address" ok "$body"
}

# What an app can't take from the others: memory, CPU and disk. The limits are the ones Docker puts
# on a container (the runner will pass its instance's); the controls are the same containers
# without them, which do take what the limited ones are refused.
LIMIT_APP='--runtime runsc --cap-drop ALL --security-opt no-new-privileges --network none'
# shellcheck disable=SC2016
MEM_JS='const n = Number(process.argv[1]); const a = []; for (let i = 0; i < n; i++) { a.push(Buffer.alloc(1 << 20, 1)); } console.log("held " + a.length);'
# shellcheck disable=SC2016
CPU_JS='const t = Date.now(); let x = 0; for (let i = 0; i < 6e8; i++) { x += i % 7; } console.log("MS " + (Date.now() - t) + " " + (x > 0));'
# shellcheck disable=SC2016
DISK_JS='const fs = require("node:fs"); const b = Buffer.alloc(1 << 20, 1); const fd = fs.openSync("/data/f", "w"); let n = 0; try { for (let i = 0; i < 16; i++) { fs.writeSync(fd, b); fs.fsyncSync(fd); n++; } console.log("wrote " + n); } catch (e) { console.log("failed " + e.code + " " + n); }'

section_limits() {
  echo "-- An app can't take more than its share"
  # Memory: a container allowed 128 MiB must first hold 40 (so it did run, under this limit), then be
  # killed (status 137) when it asks for 400. The control with no limit holds the 400.
  # shellcheck disable=SC2086
  free=$(docker run --rm $LIMIT_APP "$IMAGE" node -e "$MEM_JS" 400 2>&1 | tail -n 1 || true)
  # shellcheck disable=SC2086
  small=$(docker run --rm $LIMIT_APP --memory 128m --memory-swap 128m "$IMAGE" node -e "$MEM_JS" 40 2>&1 | tail -n 1 || true)
  rc=0
  # shellcheck disable=SC2086
  out=$(docker run --rm $LIMIT_APP --memory 128m --memory-swap 128m "$IMAGE" node -e "$MEM_JS" 400 2>&1) || rc=$?
  if [ "$free" != "held 400" ]; then
    fail "an app takes 400 MiB when nothing limits it (control)" "it printed '$free'"
  elif [ "$small" != "held 40" ]; then
    fail "an app limited to 128 MiB holds 40 MiB (it ran, under the limit)" "it printed '$small'"
  elif [ "$rc" = 137 ] && ! printf '%s\n' "$out" | grep -q '^held 400'; then
    pass "an app limited to 128 MiB holds 40 MiB, and is killed (status 137) when it asks for 400; with no limit it holds the 400 (control)"
  else
    fail "an app limited to 128 MiB can't take 400 MiB" "status $rc (wanted 137: killed), it printed '$(printf '%s' "$out" | tail -n 1)'"
  fi
  # CPU: the same fixed work with a quarter of a core takes several times longer.
  # shellcheck disable=SC2086
  fast=$(docker run --rm $LIMIT_APP "$IMAGE" node -e "$CPU_JS" 2>&1 | awk '/^MS / && $3 == "true" { print $2 }' || true)
  # shellcheck disable=SC2086
  slow=$(docker run --rm $LIMIT_APP --cpus 0.25 "$IMAGE" node -e "$CPU_JS" 2>&1 | awk '/^MS / && $3 == "true" { print $2 }' || true)
  if [ -z "$fast" ] || [ -z "$slow" ]; then
    fail "an app limited to a quarter of a core is slowed down" "no time came back (no limit: '${fast:-none}', limited: '${slow:-none}')"
  elif awk -v f="$fast" -v s="$slow" 'BEGIN { exit !(s >= 2.5 * f) }'; then
    pass "an app limited to a quarter of a core does the same work in ${slow} ms, against ${fast} ms with no limit (control)"
  else
    fail "an app limited to a quarter of a core is slowed down" "${slow} ms limited against ${fast} ms with no limit (wanted at least 2.5 times)"
  fi
  # Disk: a container writing in a folder with a quota of 8 MB; the control is a folder without one.
  q="$MNT/.check-quota-$$"
  n="$MNT/.check-noquota-$$"
  rm -rf "$q" "$n"
  mkdir "$q" "$n"
  if /usr/local/sbin/codeqlick-runner-quota set "$q" 3999999001 8; then
    # shellcheck disable=SC2086
    over=$(docker run --rm $LIMIT_APP -v "$q:/data" "$IMAGE" node -e "$DISK_JS" 2>&1 | tail -n 1 || true)
    # shellcheck disable=SC2086
    free=$(docker run --rm $LIMIT_APP -v "$n:/data" "$IMAGE" node -e "$DISK_JS" 2>&1 | tail -n 1 || true)
    if [ "$free" != "wrote 16" ]; then
      fail "an app writes 16 MB in a folder with no quota (control)" "it printed '$free'"
    else
      # It must have written inside the quota first, then be refused for the quota (not for anything else).
      done_mb=${over##* }
      case "$over" in
        "failed EDQUOT "[0-9]* | "failed ENOSPC "[0-9]*)
          if [ "$done_mb" -ge 4 ]; then
            pass "an app writes $done_mb MB in its folder, then can't write more under an 8 MB quota (${over%% [0-9]*}); with no quota it writes 16 (control)"
          else
            fail "an app can't write 16 MB in its folder under an 8 MB quota" "it was refused after only $done_mb MB: '$over'"
          fi
          ;;
        *) fail "an app can't write 16 MB in its folder under an 8 MB quota" "it printed '${over:-nothing}' (wanted a refusal for the quota, EDQUOT or ENOSPC)" ;;
      esac
    fi
    /usr/local/sbin/codeqlick-runner-quota clear "$q" 3999999001 || fail "the quota can be removed again"
  else
    fail "a quota of 8 MB can be set on an instance's folder"
  fi
  rm -rf "$q" "$n"
}

# ---------------------------------------------------------------- the runner
# The program that starts and watches apps (codeqlick-runner/, architecture 8.5, slice 2): its files, the
# Node that runs it, its unit, its slice, its token, its images and what it says. This proves the
# machine's configuration; the host does not take the guest's word for the isolation.
unit_prop() { systemctl show codeqlick-runner.service -p "$1" --value 2>/dev/null || true; }

section_agent() {
  echo "-- The runner (the program that starts and watches apps)"
  prog=${CQ_PROGRAM_DIR:-/opt/codeqlick-runner}
  nodedir=${CQ_NODE_DIR:-/opt/codeqlick-runner-node}
  node="$nodedir/node-v${CQ_NODE_VERSION}-linux-x64/bin/node"
  token=/etc/codeqlick-runner/token
  svcenv=${CQ_SERVICE_ENV:-/etc/codeqlick-runner/service.env}

  echo "   Program and Node"
  if [ -f "$prog/src/runner.ts" ] && [ -f "$prog/package.json" ]; then pass "the runner's program is installed ($prog)"; else fail "the runner's program is installed ($prog)"; return 0; fi
  expect "the program's files are root's and nobody else can write them" "" "$(find "$prog" \( ! -user root -o ! -group root -o -perm /022 \) 2>/dev/null | head -n 5 | tr '\n' ' ')"
  expect "no test or fixture of the program is installed" "" "$(find "$prog" \( -name '*.test.ts' -o -name testing \) 2>/dev/null | head -n 5 | tr '\n' ' ')"
  expect "Node is the official build at the pinned version" "v${CQ_NODE_VERSION}" "$("$node" --version 2>/dev/null || echo missing)"
  expect "the downloaded Node archive has the pinned SHA-256" "$CQ_NODE_SHA256" "$(sha256sum "/var/cache/node-v${CQ_NODE_VERSION}-linux-x64.tar.xz" 2>/dev/null | cut -d' ' -f1)"
  expect "only that build of Node is installed for the runner" "node-v${CQ_NODE_VERSION}-linux-x64" "$(find "$nodedir" -mindepth 1 -maxdepth 1 -printf '%f\n' 2>/dev/null | sort | tr '\n' ' ' | sed 's/ $//')"
  # A link's own mode is always 777 and means nothing: what it points to is in the same folder.
  expect "Node's files are root's and nobody else can write them" "" "$(find "$nodedir" \( ! -user root -o ! -type l -perm /022 \) 2>/dev/null | head -n 3 | tr '\n' ' ')"

  echo "   The three images"
  want_imgs=$(sed -n "s/^ *\(20\|22\|24\): '\(node:[0-9]*-bookworm-slim@sha256:[0-9a-f]\{64\}\)',\$/\2/p" "$prog/src/limits.ts" 2>/dev/null | sort)
  expect "the runner's own code pins three images by digest" 3 "$(printf '%s\n' "$want_imgs" | grep -c .)"
  expect "the image the playbook pins is the runner's one for Node 24" "$(printf '%s\n' "$want_imgs" | grep '^node:24-')" "${CQ_NODE_IMAGE:-none}"
  for img in $want_imgs; do
    digest=${img#*@}
    have=$(docker image inspect --format '{{range .RepoDigests}}{{.}} {{end}}' "$img" 2>/dev/null || true)
    case "$have" in
      *"$digest"*) pass "the image $img is pulled" ;;
      *) fail "the image $img is pulled" "docker has: ${have:-nothing}" ;;
    esac
  done

  echo "   The unit and the apps' share of the machine"
  if systemctl is-enabled --quiet codeqlick-runner.service && systemctl is-active --quiet codeqlick-runner.service; then
    pass "the runner's service is enabled and running"
  else
    fail "the runner's service is enabled and running" "$(systemctl is-active codeqlick-runner.service 2>&1 | head -n 1)"
  fi
  expect "the unit has no private-device, clock, hostname or kernel-log access" "yes yes yes yes" \
    "$(unit_prop PrivateDevices) $(unit_prop ProtectClock) $(unit_prop ProtectHostname) $(unit_prop ProtectKernelLogs)"
  expect "the unit's files are private to root by default (UMask 0077)" "0077" "$(unit_prop UMask)"
  expect "the unit is started again however often it stops" "0" "$(unit_prop StartLimitIntervalUSec)"
  expect "the unit's file system is read-only except the apps' disk and the runner's state" "strict" "$(unit_prop ProtectSystem)"
  expect "the unit's writable folders are those two" "$MNT /var/lib/codeqlick-runner-state" "$(unit_prop ReadWritePaths | tr ' ' '\n' | sort | tr '\n' ' ' | sed 's/ $//')"
  expect "the unit hides /home" yes "$(unit_prop ProtectHome)"
  expect "the unit has a /tmp of its own" yes "$(unit_prop PrivateTmp)"
  expect "the unit can't gain privileges" yes "$(unit_prop NoNewPrivileges)"
  expect "the unit keeps only CHOWN, FOWNER and DAC_OVERRIDE" "cap_chown cap_dac_override cap_fowner" "$(unit_prop CapabilityBoundingSet | tr ' ' '\n' | sort | tr '\n' ' ' | sed 's/ $//')"
  expect "stopping the unit leaves the apps running (only its own process is stopped)" process "$(unit_prop KillMode)"
  expect "the unit is always started again" always "$(unit_prop Restart)"
  expect "the unit wants the apps' slice" 1 "$(unit_prop Wants | tr ' ' '\n' | grep -cx codeqlick-apps.slice)"
  expect "the unit starts after the slice, Docker and Caddy" 3 "$(unit_prop After | tr ' ' '\n' | grep -cxE 'codeqlick-apps.slice|docker.service|caddy.service')"
  expect "the unit does not depend on Docker or Caddy (a change of the firewall restarts Docker)" 0 \
    "$({ unit_prop Requires; unit_prop BindsTo; unit_prop PartOf; unit_prop Wants; } | tr ' ' '\n' | grep -cxE 'docker.service|caddy.service' || true)"
  # systemd adds the folders of its other settings to the same list.
  expect "the unit requires the apps' disk to be mounted" 1 "$(unit_prop RequiresMountsFor | tr ' ' '\n' | grep -cxF "$MNT" || true)"
  expect "the unit's program is the pinned Node on the installed program" "$node $prog/src/runner.ts" \
    "$(systemctl cat codeqlick-runner.service 2>/dev/null | sed -n 's/^ExecStart=//p' | head -n 1)"
  expect "the apps' slice has its memory limit (4 GiB)" 4294967296 "$(systemctl show codeqlick-apps.slice -p MemoryMax --value 2>/dev/null || echo unknown)"
  expect "...and no swap" 0 "$(systemctl show codeqlick-apps.slice -p MemorySwapMax --value 2>/dev/null || echo unknown)"
  cg=/sys/fs/cgroup/codeqlick.slice/codeqlick-apps.slice
  expect "the slice's group has the limit the kernel enforces ($cg/memory.max)" 4294967296 "$(cat "$cg/memory.max" 2>/dev/null || echo missing)"
  expect "...and no swap ($cg/memory.swap.max)" 0 "$(cat "$cg/memory.swap.max" 2>/dev/null || echo missing)"

  echo "   Settings and token"
  expect "the settings have no test-only switch" 0 "$(grep -c 'RUNNER_TEST_ONLY_' "$svcenv" 2>/dev/null || true)"
  pid=$(unit_prop MainPID)
  if [ -n "$pid" ] && [ "$pid" != 0 ] && [ -r "/proc/$pid/environ" ]; then
    expect "the running runner has no test-only switch in its environment" 0 "$(tr '\0' '\n' <"/proc/$pid/environ" | grep -c '^RUNNER_TEST_ONLY_' || true)"
    expect "the running runner opens no port" 0 "$(ss -H -lntup 2>/dev/null | grep -c "pid=$pid," || true)"
  else
    fail "the runner's process can be inspected" "no running process: $(systemctl is-active codeqlick-runner.service 2>&1 | head -n 1)"
  fi
  expect "the runner's Caddy address is this machine's own" "RUNNER_CADDY_ADDRESS=${CQ_VM_ADDRESS}" "$(grep '^RUNNER_CADDY_ADDRESS=' "$svcenv" 2>/dev/null || echo none)"
  expect "the runner's Caddy port is the playbook's" "RUNNER_CADDY_PORT=${CQ_CADDY_PORT}" "$(grep '^RUNNER_CADDY_PORT=' "$svcenv" 2>/dev/null || echo none)"
  expect "the only proxy the runner trusts is the host's end of the network" "RUNNER_TRUSTED_PROXY=${CQ_VM_HOST}" "$(grep '^RUNNER_TRUSTED_PROXY=' "$svcenv" 2>/dev/null || echo none)"
  expect "the runner calls the API over https" "RUNNER_API_URL=${CQ_API_URL}" "$(grep '^RUNNER_API_URL=' "$svcenv" 2>/dev/null || echo none)"
  case "$CQ_API_URL" in https://*) pass "the API's address is https" ;; *) fail "the API's address is https" "$CQ_API_URL" ;; esac
  # A run pointed at another API would pass every line above: only Codeqlick's own is allowed, unless the run
  # says it is a test with a stand-in (the same switch that allows its certificate authority).
  if [ "${CQ_CHECK_ALLOW_API_CA:-0}" = 1 ]; then
    pass "the API is not Codeqlick's own (allowed by this run: a stand-in API in tests)"
  else
    expect "the API is Codeqlick's own" "https://api.codeqlick.com/v1" "$CQ_API_URL"
  fi
  if [ "${CQ_CHECK_ALLOW_API_CA:-0}" = 1 ]; then
    pass "a certificate authority besides the system's is trusted (allowed by this run: a stand-in API in tests)"
  else
    expect "no certificate authority besides the system's is trusted" 0 "$(grep -c 'NODE_EXTRA_CA_CERTS' "$svcenv" 2>/dev/null || true)"
  fi
  expect "the token's owner and mode are root and 600" "root:root 600" "$(stat -c '%U:%G %a' "$token" 2>/dev/null || echo missing)"
  expect "the token's folder is root's and not writable by others" "root:root 755" "$(stat -c '%U:%G %a' /etc/codeqlick-runner 2>/dev/null || echo missing)"
  if grep -Eqx 'cqr_[0-9a-f]{64}' "$token" 2>/dev/null; then pass "the token is cqr_ and 32 random bytes in hex"; else fail "the token is cqr_ and 32 random bytes in hex"; fi
  # The token is looked for by its own file as the pattern, so it is never printed or put in an argument.
  expect "the token is in no other file of the settings" "$token" "$(grep -rlF -f "$token" /etc/codeqlick-runner 2>/dev/null | tr '\n' ' ' | sed 's/ $//')"
  expect "the token is nowhere in the runner's log" 0 "$(journalctl -u codeqlick-runner.service --no-pager 2>/dev/null | grep -cF -f "$token" || true)"
  if [ -n "${pid:-}" ] && [ "$pid" != 0 ]; then
    expect "the token is not on the runner's command line" 0 "$(tr '\0' ' ' <"/proc/$pid/cmdline" 2>/dev/null | grep -cF -f "$token" || true)"
  fi

  echo "   What the runner says"
  # A fresh runner has not been added in Admin -> Cloud yet: the API refuses it (401) once a minute, and that is
  # the normal state until the owner gives the panel its address and fingerprint. Anything else is a fault.
  # The runner logs one line when a round with the API goes well after a start or a failure, and one for every
  # round that fails: whichever is newest, since this start, is its state. A failure gets time to end (an API
  # being released, or a refusal that ended: it is asked again after a minute); a first refusal does not need it.
  since=$(unit_prop ActiveEnterTimestamp)
  run=$(unit_prop InvocationID)
  started=$(date -d "$since" +%s 2>/dev/null || echo 0)
  i=0
  state=''
  line=''
  while [ "$i" -lt 100 ]; do
    line=$(journalctl "_SYSTEMD_INVOCATION_ID=${run:-none}" --no-pager -o cat 2>/dev/null | grep -E 'the API accepts the runner|does not accept the runner|sync failed|invalid list:|the saved list is not valid|cannot be kept|tick failed' | tail -n 1 || true)
    case "$line" in
      'the API accepts the runner'*) state=accepted; break ;;
      *'does not accept the runner (401)'*)
        state=problem
        if [ ! -f "$CQ_STATE_DIR/list.json" ]; then break; fi ;;
      '')
        # A log cleaned since then: with a list held, and no failure logged in longer than any round takes.
        if [ -f "$CQ_STATE_DIR/list.json" ] && [ "$started" -gt 0 ] && [ $(($(date +%s) - started)) -gt 100 ]; then state=accepted; break; fi ;;
      *) state=problem ;;
    esac
    i=$((i + 1))
    sleep 1
  done
  case "$state:$line" in
    problem:*"does not accept the runner (401)"*)
      if [ -f "$CQ_STATE_DIR/list.json" ]; then
        fail "the API accepted this runner before, and now refuses it (401)" "the token is a new one, or the machine is no longer trusted in Admin -> Cloud -> Apps' machines (its address or the token's fingerprint changed)"
      else
        pass "the API does not accept this runner yet (401): normal until the owner adds this machine, with its address and the token's fingerprint, in Admin -> Cloud -> Apps' machines; the runner waits, asks again once a minute and starts nothing"
      fi ;;
    problem:*)
      fail "the runner talks to the API without a refusal or a failure" "$(printf '%s' "$line" | gtext_line)" ;;
    accepted:*)
      pass "the API accepts the runner (its last round with the API went well)" ;;
    *) fail "the runner has talked to the API" "after 100 seconds it logged neither a round that went well nor a failure" ;;
  esac
  expect "the saved list, if there is one, is root's and mode 600 (it holds the apps' variables)" "" \
    "$(if [ -f "$CQ_STATE_DIR/list.json" ]; then [ "$(stat -c '%U:%G %a' "$CQ_STATE_DIR/list.json")" = 'root:root 600' ] || echo wrong; fi)"
  expect "the runner logs no test-only warning" 0 "$(journalctl -u codeqlick-runner.service --no-pager --since "$since" 2>/dev/null | grep -c 'UNSAFE TEST-ONLY' || true)"
}

# What a line of the runner's log is allowed to look like in a report: printable, and short.
gtext_line() { tr -cd '[:print:]' | head -c 200; }

run_all() {
  section_config
  section_sandbox
  if [ "$VM" = 1 ]; then section_limits; section_agent; fi
  if [ "$LOCAL" = 0 ]; then section_tunnel; fi
}

begin_checks
if [ "$VM" = 1 ]; then
  echo "Checks of the apps' machine, as a guest of the production server (its own address: $CQ_VM_ADDRESS, the host's end: $CQ_VM_HOST)"
else
  echo "Checks of the apps' machine (production VPS: $VPS_IP)"
fi
echo
for t in docker ip nft python3 ss xfs_quota curl; do
  command -v "$t" >/dev/null 2>&1 || { fail "$t is installed"; }
done
if [ "$VM" = 0 ]; then command -v wg >/dev/null 2>&1 || fail "wg is installed"; fi
if [ "$FAILS" -gt 0 ]; then
  finish 99 || true
  exit 1
fi
docker image inspect "$IMAGE" >/dev/null 2>&1 || docker pull -q "$IMAGE" >/dev/null
run_all
if [ "$RESTART" = 1 ]; then
  echo
  echo "== After restarting Docker"
  systemctl restart docker
  i=0
  until docker info >/dev/null 2>&1 || [ "$i" -ge 30 ]; do
    i=$((i + 1))
    sleep 1
  done
  sleep 3
  run_all
fi
if [ "$VM" = 1 ]; then
  echo
  finish 40
elif [ "$LOCAL" = 1 ]; then
  echo
  echo "PARTIAL: the tunnel and the production VPS were not checked (--local). Run it without --local."
  finish 30
else
  finish 40
fi
