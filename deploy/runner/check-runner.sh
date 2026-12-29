#!/bin/sh
# Proves the isolation of the apps' machine (architecture 8.5, "Network of an app" and "Disk of
# an app"). Run it as root on the apps' machine:
#
#   sudo sh deploy/runner/check-runner.sh [--vps-ip IP] [--with-docker-restart] [--local]
#
# One line per check, PASS or FAIL; the exit status is non-zero when any check fails or could not
# run. A check that couldn't run is a FAIL, never a pass.
#   --vps-ip IP            the production VPS's public IP (default: the one run.sh saved)
#   --with-docker-restart  also restart Docker once and run the isolation checks again
#   --local                only what needs no tunnel and no VPS (run.sh's playbook uses it); the run
#                          says PARTIAL, and is not the proof the slice needs.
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
    *) usage ;;
  esac
done
[ "$(id -u)" -eq 0 ] || { echo "Run it as root (sudo)." >&2; exit 2; }
[ -r "$ENV_FILE" ] || { echo "Missing $ENV_FILE: has run.sh run?" >&2; exit 2; }
# shellcheck source=/dev/null
. "$ENV_FILE"
VPS_IP=${ARG_VPS_IP:-${CQ_VPS_IP:-}}
valid_ipv4 "$VPS_IP" || { echo "--vps-ip is required." >&2; exit 2; }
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
  open=$(ss -H -lntu 2>/dev/null | awk '{ print $1 " " $5 }' |
    grep -Ev ' (127\.|\[::1\]|localhost)' |
    grep -Ev '^udp .*:(68|546)$' |
    grep -Ev "^tcp .*:($ssh_re)\$" |
    grep -Ev "^udp .*:${CQ_TUNNEL_PORT}\$" |
    grep -Ev "^tcp ${CQ_TUNNEL_RUNNER}:${CQ_CADDY_PORT}\$" | tr '\n' ';' || true)
  expect "only SSH, WireGuard and Caddy (on the tunnel address) listen on the network" "" "$open"
  caddy=$(ss -H -lntp 2>/dev/null | grep '"caddy"' | awk '{ print $4 }' | sort | tr '\n' ' ' | sed 's/ $//')
  want=$(printf '%s\n%s\n' "127.0.0.1:2019" "${CQ_TUNNEL_RUNNER}:${CQ_CADDY_PORT}" | sort | tr '\n' ' ' | sed 's/ $//')
  expect "Caddy listens only on the tunnel address and its admin port on localhost" "$want" "$caddy"

  echo "-- Firewall"
  if systemctl is-enabled --quiet nftables.service && systemctl is-active --quiet nftables.service; then
    pass "the firewall service is enabled (it loads the rules at boot, before the network) and active"
  else
    fail "the firewall service is enabled (it loads the rules at boot, before the network) and active"
  fi
  fw_in=$(nft list chain inet codeqlick input 2>/dev/null || true)
  fw_fwd=$(nft list chain inet codeqlick forward 2>/dev/null | sed 's/^[[:space:]]*//' || true)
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
  if printf '%s\n' "$fw_in" | sed 's/^[[:space:]]*//' | grep -qxF "iifname \"$WG\" drop"; then
    pass "nothing but the VPS's connection to Caddy gets in through the tunnel interface, in IPv4 or IPv6"
  else
    fail "nothing but the VPS's connection to Caddy gets in through the tunnel interface, in IPv4 or IPv6" "no 'iifname \"$WG\" drop' in the input chain"
  fi
  missing=''
  for r in "iifname \"$BR\" oifname \"$BR\" drop" "iifname \"$WG\" drop" "oifname \"$WG\" drop" "oifname \"$BR\" ct state new drop" "iifname \"$BR\" tcp dport 25 drop"; do
    printf '%s\n' "$fw_fwd" | grep -qxF "$r" || missing="$missing [$r]"
  done
  for net in 10.0.0.0/8 172.16.0.0/12 192.168.0.0/16 100.64.0.0/10 169.254.0.0/16 198.18.0.0/15 192.0.0.0/24 224.0.0.0/4 240.0.0.0/4; do
    printf '%s\n' "$fw_fwd" | grep -qxF "iifname \"$BR\" ip daddr $net drop" || missing="$missing [to $net]"
  done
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
  targets="$targets $gw:$PORT $gw:$ssh1 $pubhost:$PORT $pubhost:$ssh1 ${CQ_TUNNEL_RUNNER}:$PORT $b_ip:9000"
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
  blocked "an app can't reach the host at the tunnel address (${CQ_TUNNEL_RUNNER}:$PORT)" "${CQ_TUNNEL_RUNNER}:$PORT"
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

run_all() {
  section_config
  section_sandbox
  if [ "$LOCAL" = 0 ]; then section_tunnel; fi
}

begin_checks
echo "Checks of the apps' machine (production VPS: $VPS_IP)"
echo
for t in docker ip nft python3 ss wg xfs_quota curl; do
  command -v "$t" >/dev/null 2>&1 || { fail "$t is installed"; }
done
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
if [ "$LOCAL" = 1 ]; then
  echo
  echo "PARTIAL: the tunnel and the production VPS were not checked (--local). Run it without --local."
  finish 30
else
  finish 40
fi
