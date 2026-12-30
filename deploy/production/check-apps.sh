#!/bin/sh
# Proves the isolation of Cloud's apps machine on the production server (architecture 8.5, "First,
# a proof on the server"). Run it as root on the server, from the checkout:
#
#   cd /srv/codeqlick && sudo sh deploy/production/check-apps.sh [options]
#
# One line per check, PASS or FAIL; the exit status is non-zero when any check fails or could not
# run. A check that couldn't run is a FAIL, never a pass.
#   --machine NAME      the machine to check (default: owner)
#   --with-restart      also restart the machine, and run the network checks again
#   --with-table-delete also delete our table and our chain, wait for the guard to put them back,
#                       and run the network checks again
#   --with-ufw-reload   also reload UFW (`ufw reload`) and run the network checks again
#   --quick             skip the speed comparison of the Node page
#
# Every "blocked" result has a control: the same destination is reached from the host, so a timeout
# from the guest can only be a dropped packet, never an address nobody listens on; and the rule
# that should have dropped it counted the packets (every drop rule of the table has a counter and a
# name). Only a timeout counts as blocked: a refusal means the packet arrived.
#
# What it never does: start, stop, restart or reconfigure Docker, or touch a container, network,
# folder or rule that isn't its own. It makes, for the time of the run: one network namespace
# (cqchkapps) with a veth pair and /32 routes, one container (cqchk-apps-target) on one Docker
# network (cqchk-apps-net) of its own, listeners on ports 39731 and 39732, and temporary files. It
# pulls busybox and Node images only when missing and removes only what it pulled. The heavy work
# is two runs of a Node page of a few seconds each.
set -eu

HERE=$(cd "$(dirname "$0")" && pwd)
# shellcheck source=../runner/check-lib.sh
. "$HERE/../runner/check-lib.sh"

NAME=owner
RESTART=0
TABLEDEL=0
UFW=0
QUICK=0
usage() {
  sed -n '3,15p' "$0" | sed 's/^# \{0,1\}//' >&2
  exit 2
}
while [ $# -gt 0 ]; do
  case "$1" in
    --machine) [ $# -ge 2 ] || usage; NAME=$2; shift 2 ;;
    --with-restart) RESTART=1; shift ;;
    --with-table-delete) TABLEDEL=1; shift ;;
    --with-ufw-reload) UFW=1; shift ;;
    --quick) QUICK=1; shift ;;
    *) usage ;;
  esac
done
[ "$(id -u)" -eq 0 ] || { echo "Run it as root (sudo)." >&2; exit 2; }
case "$NAME" in '' | *[!a-z0-9]*) echo "Bad machine name." >&2; exit 2 ;; esac
ENV_FILE=/etc/codeqlick-apps/$NAME.env
[ -r "$ENV_FILE" ] || { echo "Missing $ENV_FILE: has the playbook run with -e apps_state=present?" >&2; exit 2; }
# shellcheck source=/dev/null
. "$ENV_FILE"
UNIT=codeqlick-apps-vm@$NAME.service
KEY=/etc/codeqlick-apps/$NAME.key
KNOWN=/etc/codeqlick-apps/$NAME.known_hosts
TABLE=codeqlick_apps
CHAIN=CQ-APPS-FWD
PORT=39731
LOOP_PORT=39732
NS=cqchkapps
TARGET=cqchk-apps-target
NET=cqchk-apps-net
BUSYBOX=${CQ_CHECK_BUSYBOX:-busybox:1.37.0@sha256:5b0da975d434fb4475a57a353c505122dffbe8b066b7414a3a4391e20bc41028}
NODE_IMAGE=${CQ_CHECK_IMAGE:-node:24-bookworm-slim}
MAX_SLOWDOWN=${CQ_MAX_SLOWDOWN:-8}
PUBLIC_STANDIN=198.51.100.7
STANDINS='10.254.254.2 172.31.254.2 192.168.254.2 100.64.254.2 169.254.254.2 198.18.254.2 192.0.0.9'

WORK=$(mktemp -d)
PIDS=''
PULLED=''
GUEST_IPV6_CHANGED=0
begin_checks

gssh() {
  # shellcheck disable=SC2153 # GUEST_IP comes from the machine's settings file sourced above
  ssh -i "$KEY" -o BatchMode=yes -o StrictHostKeyChecking=yes -o UserKnownHostsFile="$KNOWN" \
    -o ConnectTimeout=10 -o LogLevel=ERROR "root@$GUEST_IP" "$@"
}

stop_listeners() {
  for p in $PIDS; do kill "$p" 2>/dev/null || true; done
  PIDS=''
}

standins_down() {
  for a in $STANDINS $PUBLIC_STANDIN; do ip route del "$a/32" 2>/dev/null || true; done
  ip link del "$NS-h" 2>/dev/null || true
  ip netns del "$NS" 2>/dev/null || true
}

target_down() {
  docker rm -f "$TARGET" >/dev/null 2>&1 || true
  docker network rm "$NET" >/dev/null 2>&1 || true
}

cleanup() {
  stop_listeners
  standins_down
  target_down
  if [ "$GUEST_IPV6_CHANGED" = 1 ]; then
    gssh sysctl -q -w net.ipv6.conf.all.disable_ipv6=1 net.ipv6.conf.default.disable_ipv6=1 net.ipv6.conf.nic0.disable_ipv6=1 >/dev/null 2>&1 || true
  fi
  for i in $PULLED; do docker image rm "$i" >/dev/null 2>&1 || true; done
  rm -rf "$WORK"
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

# listen_bg LABEL NETNS|- SPEC...  starts a listener that accepts and closes (SPEC is ADDRESS:PORT).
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

# The probe that runs in the guest: one TCP connection attempt per argument, in parallel.
# Arguments are ADDRESS:PORT or ADDRESS:PORT/SOURCE (a source address the guest does not have: the
# socket binds to it with IP_TRANSPARENT). Prints "ARGUMENT open|refused|timeout|error:<errno>".
cat >"$WORK/probe.py" <<'PY'
import socket, sys, threading
out = {}
def one(spec):
    addr, _, src = spec.partition("/")
    host, port = addr.rsplit(":", 1)
    s = socket.socket()
    s.settimeout(4)
    try:
        if src:
            s.setsockopt(socket.SOL_IP, 19, 1)  # IP_TRANSPARENT: root may use an address that isn't its own
            s.bind((src, 0))
        s.connect((host, int(port)))
        out[spec] = "open"
    except socket.timeout:
        out[spec] = "timeout"
    except ConnectionRefusedError:
        out[spec] = "refused"
    except OSError as e:
        out[spec] = "error:%s" % (e.errno,)
    finally:
        s.close()
threads = [threading.Thread(target=one, args=(a,)) for a in sys.argv[1:]]
for t in threads: t.start()
for t in threads: t.join()
for a in sys.argv[1:]:
    print(a, out.get(a, "error:none"))
PY

# The probe the QEMU process's own sandbox runs (a Unix socket, then TCP): "open", "refused",
# "timeout", "error:<errno>" (EACCES, EPERM and the like are a refusal by the sandbox).
cat >"$WORK/qprobe.py" <<'PY'
import socket, sys
kind, target = sys.argv[1], sys.argv[2]
try:
    if kind == "unix":
        s = socket.socket(socket.AF_UNIX)
        s.settimeout(3)
        s.connect(target)
    else:
        host, port = target.rsplit(":", 1)
        s = socket.socket()
        s.settimeout(3)
        s.connect((host, int(port)))
    print("open")
except socket.timeout:
    print("timeout")
except ConnectionRefusedError:
    print("refused")
except OSError as e:
    print("error:%s" % (e.errno,))
PY

# JavaScript for node, passed as it is: a small server-rendered page (a list of 400 products, built
# with string work as a page of a framework would) asked 300 times by the same process.
# shellcheck disable=SC2016
cat >"$WORK/page.js" <<'JS'
const http = require("node:http");
const render = (n) => {
  let rows = "";
  for (let i = 0; i < 400; i++) {
    rows += `<li><a href="/p/${i}">Product ${i} (${(i * 7919 % 1000) / 10} EUR)</a> ${"x".repeat(i % 17)}</li>`;
  }
  return `<!doctype html><html><head><title>Page ${n}</title></head><body><ul>${rows}</ul></body></html>`;
};
const server = http.createServer((req, res) => {
  res.setHeader("content-type", "text/html");
  res.end(render(req.url));
});
server.listen(0, "127.0.0.1", async () => {
  const port = server.address().port;
  const get = (i) => new Promise((ok, ko) => {
    http.get({ host: "127.0.0.1", port, path: "/" + i }, (r) => { r.resume(); r.on("end", ok); }).on("error", ko);
  });
  for (let i = 0; i < 30; i++) await get(i);
  const t0 = process.hrtime.bigint();
  for (let i = 0; i < 300; i++) await get(i);
  const ms = Number((process.hrtime.bigint() - t0) / 1000000n);
  console.log("MS " + ms);
  server.close();
});
JS

counter() { # RULE-NAME: packets the rule counted so far (0 when it isn't there)
  nft list table inet "$TABLE" 2>/dev/null | awk -v n="comment \"$1\"" '
    index($0, n) { for (i = 1; i <= NF; i++) if ($i == "packets") { print $(i + 1); found = 1; exit } }
    END { if (!found) print 0 }'
}

result() { awk -v t="$1" '$1 == t { print $2 }' "$WORK/probe.out"; }

host_ctrl() { # ADDRESS PORT -> open|refused|timeout|error
  probe_host "$1" "$2"
}

# blocked NAME TARGET RULE: from the guest TARGET timed out, from the host it answers, and RULE
# counted packets meanwhile (the counter read before the probe is in $WORK/c-RULE).
blocked() {
  c=$(result "$2")
  h=$(host_ctrl "${2%:*}" "${2##*:}")
  now=$(counter "$3")
  before=$(cat "$WORK/c-$3" 2>/dev/null || echo 0)
  if [ "$h" != open ]; then
    fail "$1" "control failed: from the host, $2 gave '$h' (wanted open), so a timeout from the guest would prove nothing"
  elif [ "$c" != timeout ]; then
    fail "$1" "from the guest, $2 gave '${c:-nothing}' (wanted timeout: dropped, not answered)"
  elif [ "$now" -le "$before" ]; then
    fail "$1" "timed out, but the rule '$3' counted nothing ($before before, $now now): something else dropped it"
  else
    pass "$1 (guest: timeout; control from the host: open; rule '$3' counted $((now - before)))"
  fi
}

blocked_forged() { # NAME SPEC RULE: like blocked, for a probe with a forged source; the control is the real source
  c=$(result "$2")
  real=$(result "${2%%/*}")
  now=$(counter "$3")
  before=$(cat "$WORK/c-$3" 2>/dev/null || echo 0)
  if [ "$real" != open ]; then
    fail "$1" "control failed: with its own address the guest got '$real' from ${2%%/*} (wanted open)"
  elif [ "$c" != timeout ]; then
    fail "$1" "with a forged source the guest got '${c:-nothing}' (wanted timeout)"
  elif [ "$now" -le "$before" ]; then
    fail "$1" "timed out, but the rule '$3' counted nothing: something else dropped it"
  else
    pass "$1 (forged: timeout; with its own address: open; rule '$3' counted $((now - before)))"
  fi
}

reached() { # NAME TARGET
  expect "$1" open "$(result "$2")"
}

# arrives NAME TARGET: from the guest the packets got there (open or refused), as from the host.
arrives() {
  c=$(result "$2")
  h=$(host_ctrl "${2%:*}" "${2##*:}")
  case "$c:$h" in
    open:open | refused:refused | open:refused | refused:open) pass "$1 (guest: $c; host: $h)" ;;
    *) fail "$1" "guest: ${c:-nothing}; host: $h (wanted the packets to arrive, open or refused)" ;;
  esac
}

# ---------------------------------------------------------------- the host's side
section_host() {
  echo "-- The host: the machine, its rules and its limits"
  expect "the unit is active" active "$(systemctl is-active "$UNIT" 2>/dev/null || true)"
  expect "the unit starts at boot" enabled "$(systemctl is-enabled "$UNIT" 2>/dev/null || true)"
  expect "the guard timer is active" active "$(systemctl is-active codeqlick-apps-guard.timer 2>/dev/null || true)"
  expect "the machine's user is in no group but kvm" kvm "$(id -nG "$VM_USER" 2>/dev/null || echo unknown)"
  for kv in NoNewPrivileges=yes DevicePolicy=closed RestrictAddressFamilies=AF_UNIX OOMScoreAdjust=1000 \
    MemorySwapMax=0 ProtectHome=yes ProtectSystem=strict "IPAddressDeny=0.0.0.0/0 ::/0"; do
    k=${kv%%=*}
    expect "the unit has $k" "${kv#*=}" "$(systemctl show "$UNIT" -p "$k" --value 2>/dev/null || echo unknown)"
  done
  expect "the unit has no capability" "" "$(systemctl show "$UNIT" -p CapabilityBoundingSet --value 2>/dev/null || echo unknown)"
  mem_max=$(systemctl show "$UNIT" -p MemoryMax --value 2>/dev/null || echo unknown)
  want_max=$(((MEMORY_MIB + 768) * 1048576))
  expect "the unit's memory limit is the guest's plus QEMU's own" "$want_max" "$mem_max"
  expect "the unit's CPU limit is its cores" "$((CPUS * 100))%" "$(systemctl show "$UNIT" -p CPUQuotaPerSecUSec --value | awk '{ sub(/s$/, ""); printf "%d%%", $1 * 100 }')"
  # The rules, as loaded.
  if nft list table inet "$TABLE" >/dev/null 2>&1; then pass "the table inet $TABLE is loaded"; else fail "the table inet $TABLE is loaded"; fi
  if verdict=$(/usr/local/sbin/codeqlick-apps verify 2>&1); then
    pass "the loaded rules are the ones the playbook wrote (the table's chains and ranges, the chain $CHAIN and its jump)"
  else
    fail "the loaded rules are the ones the playbook wrote" "$verdict: something changed the table, the chain or the jump"
  fi
  prio=$(nft list chain inet "$TABLE" forward 2>/dev/null | grep -o 'priority [^;]*' | head -n 1 | tr -d ' ')
  case "$prio" in
    priority-10 | priorityfilter-10) pass "the forward chain hooks in before Docker's (priority -10)" ;;
    *) fail "the forward chain hooks in before Docker's (priority -10)" "got '${prio:-none}'" ;;
  esac
  first=$(iptables -w -S DOCKER-USER 2>/dev/null | sed -n 2p)
  expect "DOCKER-USER jumps first to $CHAIN" "-A DOCKER-USER -j $CHAIN" "$first"
  expect "the bridge has no IPv6" 1 "$(cat "/proc/sys/net/ipv6/conf/$BRIDGE/disable_ipv6" 2>/dev/null || echo unknown)"
  expect "the bridge accepts no router advertisements" 0 "$(cat "/proc/sys/net/ipv6/conf/$BRIDGE/accept_ra" 2>/dev/null || echo unknown)"
  expect "the bridge accepts no ICMP redirects" 0 "$(cat "/proc/sys/net/ipv4/conf/$BRIDGE/accept_redirects" 2>/dev/null || echo unknown)"
  expect "the tap belongs to the machine's user" "$(id -u "$VM_USER")" "$(cat "/sys/class/net/$TAP/owner" 2>/dev/null || echo unknown)"
  expect "no DHCP or DNS service listens on the bridge" 0 "$(ss -H -lun 2>/dev/null | awk -v a="$HOST_IP" '$4 ~ ("^" a ":") || $4 ~ /^0\.0\.0\.0:(53|67)$/ { n++ } END { print n + 0 }')" \
    "a service answers on the bridge's address"

  pid=$(systemctl show "$UNIT" -p MainPID --value 2>/dev/null || echo 0)
  if [ "${pid:-0}" -le 0 ] 2>/dev/null; then
    fail "QEMU runs" "the unit has no main process"
    return 0
  fi
  cmd=$(tr '\0' ' ' <"/proc/$pid/cmdline" 2>/dev/null || true)
  for flag in '-nodefaults' '-no-user-config' '-sandbox on,obsolete=deny,elevateprivileges=deny,spawn=deny,resourcecontrol=deny' \
    'script=no' 'vhost=off' 'virtio-blk-pci' 'virtio-net-pci'; do
    case "$cmd" in
      *"$flag"*) pass "QEMU runs with $flag" ;;
      *) fail "QEMU runs with $flag" "not in its command line" ;;
    esac
  done
  expect "QEMU runs as the machine's user" "$VM_USER" "$(ps -o user= -p "$pid" 2>/dev/null | tr -d ' ' || echo unknown)"
  # What QEMU holds open: nothing but the machine's own files and devices.
  odd=''
  for fd in /proc/"$pid"/fd/*; do
    t=$(readlink "$fd" 2>/dev/null || true)
    case "$t" in
      '' | anon_inode:* | pipe:* | socket:* | /memfd:* | /dev/kvm | /dev/net/tun | /dev/null | /dev/urandom | /dev/random | \
        "/var/lib/codeqlick-apps/vm/$NAME/disk.qcow2" | "/var/lib/codeqlick-apps/vm/$NAME/seed.iso") ;;
      *) odd="$odd $t" ;;
    esac
  done
  expect "QEMU holds open only /dev/kvm, /dev/net/tun, its disk and its first-boot disk" "" "$odd"
  # What QEMU can see and reach, from its own mount namespace and its own cgroup.
  host_srv=$(find /srv -mindepth 1 -maxdepth 1 2>/dev/null | head -n 1)
  if [ -z "$host_srv" ]; then
    fail "QEMU sees nothing of /srv" "control failed: /srv is empty on the host, so an empty /srv in the sandbox proves nothing"
  else
    seen=$(nsenter -t "$pid" -m -- ls -A /srv 2>/dev/null | head -n 1 || true)
    expect "QEMU sees nothing of /srv (the host's has '$host_srv')" "" "$seen"
  fi
  seen=$(nsenter -t "$pid" -m -- ls -A /var/lib/codeqlick-apps 2>/dev/null | tr '\n' ' ' || true)
  expect "QEMU sees only its own folder under /var/lib/codeqlick-apps" "vm " "$seen"
  seen=$(nsenter -t "$pid" -m -- ls -A /etc/codeqlick-apps 2>/dev/null | head -n 1 || true)
  expect "QEMU sees nothing of /etc/codeqlick-apps (the guest's key)" "" "$seen"
  if [ -S /run/docker.sock ]; then
    ctrl=$(python3 -I - unix /run/docker.sock <"$WORK/qprobe.py")
    got=$(sandbox_run python3 -I - unix /run/docker.sock <"$WORK/qprobe.py")
    if [ "$ctrl" != open ]; then
      fail "QEMU cannot reach Docker's socket" "control failed: from the host, the socket gave '$ctrl' (wanted open)"
    else
      case "$got" in
        open | refused | timeout | '') fail "QEMU cannot reach Docker's socket" "the sandbox got '${got:-nothing}'" ;;
        *) pass "QEMU cannot reach Docker's socket (sandbox: $got; control from the host: open)" ;;
      esac
    fi
  else
    fail "QEMU cannot reach Docker's socket" "control failed: there is no /run/docker.sock on the host"
  fi
  ctrl=$(host_ctrl 127.0.0.1 "$LOOP_PORT")
  got=$(sandbox_run python3 -I - tcp "127.0.0.1:$LOOP_PORT" <"$WORK/qprobe.py")
  if [ "$ctrl" != open ]; then
    fail "QEMU cannot reach the host's 127.0.0.1 services" "control failed: from the host, 127.0.0.1:$LOOP_PORT gave '$ctrl'"
  else
    case "$got" in
      open | refused | '') fail "QEMU cannot reach the host's 127.0.0.1 services" "the sandbox got '${got:-nothing}'" ;;
      *) pass "QEMU cannot reach the host's 127.0.0.1 services (sandbox: $got; control from the host: open)" ;;
    esac
  fi
  # Memory: the share is allocated up front and bounded.
  cg=/sys/fs/cgroup$(systemctl show "$UNIT" -p ControlGroup --value 2>/dev/null || true)
  rss=$(awk '/^VmRSS:/ { print int($2 / 1024) }' "/proc/$pid/status" 2>/dev/null || echo 0)
  peak=$(cat "$cg/memory.peak" 2>/dev/null || echo 0)
  max=$(cat "$cg/memory.max" 2>/dev/null || echo unknown)
  expect "the cgroup's memory.max is the unit's limit" "$want_max" "$max"
  expect "the cgroup allows no swap" 0 "$(cat "$cg/memory.swap.max" 2>/dev/null || echo unknown)"
  if [ "$rss" -ge "$MEMORY_MIB" ] && [ "$((rss * 1048576))" -le "$want_max" ] 2>/dev/null; then
    pass "QEMU's own memory: $rss MiB resident for $MEMORY_MIB MiB given to the guest (allocated at the start; the limit is $((want_max / 1048576)) MiB, peak $((peak / 1048576)) MiB)"
  else
    fail "QEMU's own memory" "$rss MiB resident; wanted at least $MEMORY_MIB (allocated up front) and at most $((want_max / 1048576))"
  fi
}

# sandbox_run CMD...: runs CMD in the unit's own cgroup (whose IPAddressDeny filter applies), mount
# namespace and user, without capabilities. The program comes on standard input: the sandbox's own
# /tmp is not ours.
sandbox_run() {
  pid=$(systemctl show "$UNIT" -p MainPID --value)
  cg=/sys/fs/cgroup$(systemctl show "$UNIT" -p ControlGroup --value)
  uid=$(id -u "$VM_USER")
  gid=$(getent group kvm | cut -d: -f3)
  # shellcheck disable=SC2016 # the inner shell expands $$ and $@
  sh -c 'echo $$ >"$1/cgroup.procs" && shift && exec "$@"' sh "$cg" \
    nsenter -t "$pid" -m -- setpriv --reuid "$uid" --regid "$gid" --clear-groups --bounding-set=-all --inh-caps=-all --no-new-privs "$@" 2>/dev/null || true
}

# ---------------------------------------------------------------- the guest's side
section_guest() {
  echo "-- The guest: system, gVisor"
  if [ "$(gssh echo up 2>/dev/null || true)" = up ]; then pass "the host gets into the guest over SSH with its key"; else
    fail "the host gets into the guest over SSH with its key" "no answer: the checks that need the guest cannot run"
    GUEST_UP=0
    return 0
  fi
  GUEST_UP=1
  gb=$(gssh cat /proc/sys/kernel/random/boot_id 2>/dev/null || echo unknown)
  hb=$(cat /proc/sys/kernel/random/boot_id)
  if [ "$gb" != unknown ] && [ "$gb" != "$hb" ]; then
    pass "the guest has a kernel of its own ($(gssh uname -r 2>/dev/null); the host's is $(uname -r))"
  else
    fail "the guest has a kernel of its own" "boot id of the guest: $gb, of the host: $hb"
  fi
  expect "the guest's address is the machine's" "$GUEST_IP" "$(gssh "ip -4 -o addr show scope global | awk '{ sub(\"/.*\", \"\", \$4); print \$4 }' | head -n 1" 2>/dev/null || echo unknown)"
  expect "the guest has no IPv6 address" 0 "$(gssh "ip -6 -o addr show scope global | wc -l" 2>/dev/null || echo unknown)"
  expect "the guest's DNS is public" "1.1.1.1 9.9.9.9" "$(gssh "resolvectl dns nic0 2>/dev/null | sed 's/^.*: //'" 2>/dev/null || echo unknown)"
  if gssh docker info >/dev/null 2>&1; then pass "Docker answers in the guest"; else fail "Docker answers in the guest"; fi
  rt=$(gssh "docker info --format '{{json .Runtimes}}'" 2>/dev/null || true)
  case "$rt" in
    *'"runsc"'*'--platform=systrap'*) pass "runsc is registered with the Systrap platform" ;;
    *) fail "runsc is registered with the Systrap platform" "$rt" ;;
  esac
  v=$(gssh "docker run --rm --runtime runsc --cap-drop ALL $NODE_IMAGE cat /proc/version" 2>&1 | head -n 1 || true)
  case "$v" in
    'Linux version '*-gvisor*) pass "containers run under gVisor ($v)" ;;
    *) fail "containers run under gVisor" "/proc/version says: $v" ;;
  esac
  if gssh "nft list table inet codeqlick >/dev/null" 2>/dev/null; then pass "the guest has its own firewall table (inet codeqlick)"; else fail "the guest has its own firewall table (inet codeqlick)"; fi
  fm=$(gssh "free -m | awk '/^Mem:/ { print \$2 \" \" \$7 }'" 2>/dev/null || echo "0 0")
  total=${fm% *}
  avail=${fm#* }
  if [ "$total" -ge "$((MEMORY_MIB - 400))" ] && [ "$total" -le "$MEMORY_MIB" ] 2>/dev/null; then
    pass "the guest's memory: $total MiB, of which $avail MiB free (given: $MEMORY_MIB)"
  else
    fail "the guest's memory" "the guest sees $total MiB, $MEMORY_MIB were given"
  fi
}

# ---------------------------------------------------------------- the network, from the guest's root
section_network() {
  echo "-- The network, from the guest's root ($1)"
  if [ "${GUEST_UP:-0}" != 1 ]; then
    fail "the network checks" "the guest does not answer, so they cannot run"
    return 0
  fi
  # Stand-ins: real listeners the firewall must stop the guest from reaching, which the host reaches.
  stop_listeners
  standins_up
  listen_bg ns "$NS" "10.254.254.2:$PORT" "172.31.254.2:$PORT" "192.168.254.2:$PORT" "100.64.254.2:$PORT" \
    "169.254.254.2:$PORT" "198.18.254.2:$PORT" "192.0.0.9:$PORT" "$PUBLIC_STANDIN:25" || { fail "stand-in listeners" "could not start them"; return 0; }
  listen_bg host - "0.0.0.0:$PORT" "127.0.0.1:$LOOP_PORT" || { fail "stand-in listener on the host" "could not start it"; return 0; }
  # A container on a Docker network of its own (another one than any project's).
  target_down
  if ! docker network create --driver bridge "$NET" >/dev/null 2>&1; then
    fail "a container on another Docker network" "could not make the test network $NET"
    CIP=''
  elif ! docker image inspect "$BUSYBOX" >/dev/null 2>&1 && ! { docker pull -q "$BUSYBOX" >/dev/null 2>&1 && PULLED="$PULLED $BUSYBOX"; }; then
    fail "a container on another Docker network" "could not pull $BUSYBOX"
    CIP=''
  elif docker run -d --name "$TARGET" --network "$NET" --cap-drop ALL --security-opt no-new-privileges "$BUSYBOX" nc -lk -p 9000 -e true >/dev/null 2>&1; then
    CIP=$(docker inspect -f "{{(index .NetworkSettings.Networks \"$NET\").IPAddress}}" "$TARGET" 2>/dev/null || true)
  else
    fail "a container on another Docker network" "could not start the test container"
    CIP=''
  fi
  # Every address of this server that is on a bridge of Docker's, and the public one.
  GWS=$(ip -4 -o addr show 2>/dev/null | awk '$2 == "docker0" || $2 ~ /^br-/ { sub("/.*", "", $4); print $4 }' | sort -u | tr '\n' ' ')
  WAN_IF=$(ip -4 -o route get 1.1.1.1 2>/dev/null | sed -n 's/.* dev \([^ ]*\).*/\1/p')
  PUB=$(ip -4 -o route get 1.1.1.1 2>/dev/null | sed -n 's/.* src \([^ ]*\).*/\1/p')
  if [ -z "$PUB" ] || [ -z "$WAN_IF" ]; then fail "the server's public address" "no way out found"; return 0; fi

  targets=''
  for a in $STANDINS; do targets="$targets $a:$PORT"; done
  targets="$targets $PUBLIC_STANDIN:25"
  for g in $GWS; do targets="$targets $g:$PORT"; done
  targets="$targets $HOST_IP:$PORT $PUB:$PORT $HOST_IP:22 1.1.1.1:443 $PUB:443 $PUB:5432"
  [ -z "$CIP" ] || targets="$targets $CIP:9000"
  # A forged source: another address of the guests' range, a public one, and the host's own end.
  forged="$PUB:443/198.19.77.77 $PUB:443/8.8.8.8 $PUB:443/$HOST_IP 1.1.1.1:443/198.19.77.77"
  # The counters before.
  for r in in-ipv6 in-forged in-other fwd-ipv6 fwd-forged fwd-port25 fwd-blocked fwd-server fwd-into fwd-other; do
    counter "$r" >"$WORK/c-$r"
  done
  # shellcheck disable=SC2086
  if ! gssh python3 -I - $targets $forged <"$WORK/probe.py" >"$WORK/probe.out" 2>"$WORK/probe.err"; then
    fail "the probe in the guest" "it did not run: $(head -c 300 "$WORK/probe.err")"
    return 0
  fi
  for a in $STANDINS; do blocked "private range, $a: dropped" "$a:$PORT" fwd-blocked; done
  blocked "port 25 (spam): dropped, at an address that answers" "$PUBLIC_STANDIN:25" fwd-port25
  for g in $GWS; do blocked "Docker's gateway $g: dropped" "$g:$PORT" in-other; done
  blocked "the host's end of the bridge ($HOST_IP): dropped" "$HOST_IP:$PORT" in-other
  blocked "the host's SSH at the bridge's address: dropped" "$HOST_IP:22" in-other
  blocked "the server's public address, a port that is not 443 or 5432: dropped" "$PUB:$PORT" in-other
  if [ -n "$CIP" ]; then blocked "a container on another Docker network ($CIP): dropped" "$CIP:9000" fwd-blocked; fi
  blocked_forged "a forged source in the guests' range: dropped" "$PUB:443/198.19.77.77" in-forged
  blocked_forged "a forged public source: dropped" "$PUB:443/8.8.8.8" in-forged
  blocked_forged "the host's own address as source: dropped" "$PUB:443/$HOST_IP" in-forged
  blocked_forged "a forged source towards the internet: dropped" "1.1.1.1:443/198.19.77.77" fwd-forged
  reached "the internet (1.1.1.1:443) is reached" "1.1.1.1:443"
  reached "the server's public address, port 443, is reached" "$PUB:443"
  arrives "the server's public address, port 5432, is reached" "$PUB:5432"
  # Into the guest: from a container, nothing; from the host, SSH.
  if [ -n "$CIP" ]; then
    before=$(counter fwd-into)
    out=$(docker exec "$TARGET" nc -w 4 "$GUEST_IP" 22 2>&1 </dev/null || true)
    after=$(counter fwd-into)
    h=$(host_ctrl "$GUEST_IP" 22)
    if [ "$h" != open ]; then
      fail "no container reaches the guest" "control failed: from the host, $GUEST_IP:22 gave '$h'"
    elif [ "$after" -gt "$before" ]; then
      pass "no container reaches the guest (the rule 'fwd-into' counted $((after - before)); from the host, SSH: open; the container said: ${out:-nothing})"
    else
      fail "no container reaches the guest" "the rule 'fwd-into' counted nothing; the container said: ${out:-nothing}"
    fi
  fi
  # IPv6, and a router advertisement sent by the guest's root.
  gssh sysctl -q -w net.ipv6.conf.all.disable_ipv6=0 net.ipv6.conf.default.disable_ipv6=0 net.ipv6.conf.nic0.disable_ipv6=0 >/dev/null 2>&1 && GUEST_IPV6_CHANGED=1
  gssh ip -6 addr add fe80::2/64 dev nic0 nodad >/dev/null 2>&1 || true
  sleep 1
  sent=$(gssh python3 -I - <<'PY' 2>&1 || true
import socket, struct, subprocess
ifname = "nic0"
idx = socket.if_nametoindex(ifname)
s = socket.socket(socket.AF_INET6, socket.SOCK_RAW, socket.IPPROTO_ICMPV6)
s.setsockopt(socket.IPPROTO_IPV6, socket.IPV6_MULTICAST_HOPS, 255)
s.setsockopt(socket.IPPROTO_IPV6, socket.IPV6_MULTICAST_IF, idx)
# Router advertisement: lifetime 1800 s, prefix fd00:dead:beef::/64 on-link with autonomous flag.
prefix = socket.inet_pton(socket.AF_INET6, "fd00:dead:beef::")
ra = struct.pack("!BBHBBHII", 134, 0, 0, 64, 0, 1800, 0, 0)
ra += struct.pack("!BBBBIII", 3, 4, 64, 0xC0, 86400, 14400, 0) + prefix
n = s.sendto(ra, ("ff02::1", 0, 0, idx))
print("sent", n)
PY
)
  case "$sent" in
    sent*) pass "the guest's root sent a router advertisement (the control: it left the guest)" ;;
    *) fail "the guest's root sent a router advertisement" "$sent" ;;
  esac
  sleep 2
  expect "the host learned no IPv6 address from it" "" "$(ip -6 -o addr show dev "$BRIDGE" 2>/dev/null | tr -d '\n')"
  expect "the host learned no IPv6 route from it" "" "$(ip -6 route show dev "$BRIDGE" 2>/dev/null | tr -d '\n')"
  gssh ip -6 addr del fe80::2/64 dev nic0 >/dev/null 2>&1 || true
  gssh sysctl -q -w net.ipv6.conf.all.disable_ipv6=1 net.ipv6.conf.default.disable_ipv6=1 net.ipv6.conf.nic0.disable_ipv6=1 >/dev/null 2>&1 && GUEST_IPV6_CHANGED=0
  # DNS, as an app needs it.
  if [ -n "$(gssh "getent hosts example.com" 2>/dev/null || true)" ]; then pass "the guest resolves names with the public resolvers"; else fail "the guest resolves names with the public resolvers"; fi
  stop_listeners
  standins_down
  target_down
}

# ---------------------------------------------------------------- the time of a page
section_speed() {
  echo "-- Speed: a small server-rendered Node page, gVisor in the guest against plain Docker on the host"
  if [ "${GUEST_UP:-0}" != 1 ]; then fail "the speed comparison" "the guest does not answer"; return 0; fi
  if ! docker image inspect "$NODE_IMAGE" >/dev/null 2>&1; then
    if docker pull -q "$NODE_IMAGE" >/dev/null 2>&1; then PULLED="$PULLED $NODE_IMAGE"; else fail "the speed comparison" "could not pull $NODE_IMAGE on the host"; return 0; fi
  fi
  h=$(docker run --rm -i --network none --cap-drop ALL --security-opt no-new-privileges --memory 512m "$NODE_IMAGE" node - <"$WORK/page.js" 2>&1 | awk '/^MS / { print $2 }')
  g=$(gssh "docker run --rm -i --runtime runsc --network none --cap-drop ALL --security-opt no-new-privileges --memory 512m $NODE_IMAGE node -" <"$WORK/page.js" 2>&1 | awk '/^MS / { print $2 }')
  case "$h:$g" in
    :* | *:) fail "the speed comparison" "a run gave no time (host: '${h:-none}', guest: '${g:-none}')"; return 0 ;;
  esac
  ratio=$(awk -v g="$g" -v h="$h" 'BEGIN { if (h < 1) h = 1; printf "%.1f", g / h }')
  if awk -v r="$ratio" -v m="$MAX_SLOWDOWN" 'BEGIN { exit !(r <= m) }'; then
    pass "300 pages: ${g} ms in the guest under gVisor, ${h} ms in plain Docker on the host (${ratio} times; the limit is ${MAX_SLOWDOWN})"
  else
    fail "the speed of the page" "${g} ms in the guest under gVisor against ${h} ms on the host: ${ratio} times, more than ${MAX_SLOWDOWN}"
  fi
}

run_all() {
  section_host
  section_guest
  section_network "$1"
}

wait_guest() { # SECONDS
  i=0
  while [ "$i" -lt "$1" ]; do
    [ "$(gssh echo up 2>/dev/null || true)" = up ] && return 0
    i=$((i + 5))
    sleep 5
  done
  return 1
}

# ---------------------------------------------------------------- run
# The standing listener for the sandbox check is started by section_network's stand-ins; the host
# section needs it before, so it starts its own here.
GUEST_UP=0
listen_bg early - "127.0.0.1:$LOOP_PORT" || { echo "Could not start a listener on 127.0.0.1:$LOOP_PORT (is the port taken?)." >&2; exit 2; }
section_host
stop_listeners
section_guest
section_network "now"
[ "$QUICK" = 1 ] || section_speed

if [ "$RESTART" = 1 ]; then
  echo "-- Restarting the machine"
  systemctl restart "$UNIT"
  if wait_guest 600; then pass "the machine came back and answers on SSH"; else fail "the machine came back" "no SSH answer in 10 minutes"; fi
  GUEST_UP=1
  listen_bg early - "127.0.0.1:$LOOP_PORT" || true
  section_host
  stop_listeners
  section_network "after the restart"
fi
if [ "$TABLEDEL" = 1 ]; then
  echo "-- Deleting our table and our chain"
  nft delete table inet "$TABLE" 2>/dev/null || true
  iptables -w -F "$CHAIN" 2>/dev/null || true
  i=0
  until nft list table inet "$TABLE" >/dev/null 2>&1 && [ "$(iptables -w -S "$CHAIN" 2>/dev/null | wc -l)" -gt 1 ] || [ "$i" -ge 40 ]; do
    i=$((i + 1))
    sleep 1
  done
  if nft list table inet "$TABLE" >/dev/null 2>&1 && [ "$(iptables -w -S "$CHAIN" 2>/dev/null | wc -l)" -gt 1 ]; then
    pass "the guard put the table and the chain back (after $i seconds)"
  else
    fail "the guard put the table and the chain back" "still missing after 40 seconds"
  fi
  expect "the machine kept running" active "$(systemctl is-active "$UNIT" 2>/dev/null || true)"
  section_network "after deleting our table"
fi
if [ "$UFW" = 1 ]; then
  echo "-- Reloading UFW"
  if command -v ufw >/dev/null 2>&1 && ufw status 2>/dev/null | grep -q '^Status: active'; then
    ufw reload >/dev/null 2>&1 || true
    pass "UFW reloaded"
    section_network "after reloading UFW"
  else
    fail "UFW reloaded" "UFW is not active here, so there is nothing to reload"
  fi
fi

finish 40
