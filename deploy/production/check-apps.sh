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
#   --with-load         also fill the guest's memory, CPU, disk and connections for about 30
#                       seconds while a listener on the host is timed: stops by itself, and stops
#                       at once when the host's free memory falls below 2 GiB, its load is high or its disk is slow
#   --quick             skip the speed comparison of the Node page
#   --skip-guest-config skip the guest's own check of its configuration (some minutes), for a run
#                       that only looks for a deliberate break of the host's rules
#
# Every "blocked" result has a control: the same destination is reached from the host, so a timeout
# from the guest can only be a dropped packet, never an address nobody listens on; and the rule
# that should have dropped it counted packets while that one probe ran (the counter is read before
# and after each probe, one probe at a time). Only a timeout counts as blocked: a refusal means the
# packet arrived. The rules that drop carry a counter and a name, the rules that limit too; only the
# ones that accept have neither, and are proved by what they allow. It never reloads UFW: that
# turns the firewall of a server with other people's projects off and on again.
#
# What it never does: start, stop, restart or reconfigure Docker, or touch a container, network,
# folder or rule that isn't its own. It makes, for the time of the run: one network namespace
# (cqchkapps) with a veth pair and /32 routes, one container (cqchk-apps-target) on one Docker
# network (cqchk-apps-net) of its own, listeners on ports 39731 and 39732 (and, with --with-load,
# one on the server's own address, port 5432 or 443, whichever nothing listens on or redirects),
# a small file in /var/tmp, and temporary files. It
# pulls busybox and Node images only when missing and removes only what it pulled. The heavy work
# is two runs of a Node page of a few seconds each. A run killed in the middle leaves nothing that
# blocks the next one: its listeners end with it.
set -eu

HERE=$(cd "$(dirname "$0")" && pwd)
# shellcheck source=../runner/check-lib.sh
. "$HERE/../runner/check-lib.sh"

NAME=owner
RESTART=0
TABLEDEL=0
LOAD=0
QUICK=0
SKIPGUEST=0
usage() {
  sed -n '3,19p' "$0" | sed 's/^# \{0,1\}//' >&2
  exit 2
}
while [ $# -gt 0 ]; do
  case "$1" in
    --machine) [ $# -ge 2 ] || usage; NAME=$2; shift 2 ;;
    --with-restart) RESTART=1; shift ;;
    --with-table-delete) TABLEDEL=1; shift ;;
    --with-load) LOAD=1; shift ;;
    --quick) QUICK=1; shift ;;
    --skip-guest-config) SKIPGUEST=1; shift ;;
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
L2TABLE=codeqlick_apps_l2
CHAIN=CQ-APPS-FWD
PORT=39731
LOOP_PORT=39732
LOAD_PORT=39733
ABSTRACT=cqchk-apps-probe
NS=cqchkapps
TARGET=cqchk-apps-target
NET=cqchk-apps-net
BUSYBOX=${CQ_CHECK_BUSYBOX:-busybox:1.37.0@sha256:5b0da975d434fb4475a57a353c505122dffbe8b066b7414a3a4391e20bc41028}
NODE_IMAGE=${CQ_CHECK_IMAGE:-node:24-bookworm-slim@sha256:57701ab7c5e907b8a28c043c4ae5dad66156fc2016bc05602f07d688cf2c0202}
MAX_SLOWDOWN=${CQ_MAX_SLOWDOWN:-8}
PUBLIC_STANDIN=198.51.100.7
STANDINS='10.254.254.2 172.31.254.2 192.168.254.2 100.64.254.2 169.254.254.2 198.18.254.2 192.0.0.9'

WORK=$(mktemp -d)
PIDS=''
PULLED=''
GUEST_IPV6_CHANGED=0
begin_checks

# shellcheck disable=SC2153 # GUEST_IP comes from the machine's settings file
gssh_reset() { ssh -F /dev/null -o ControlPath="$WORK/cm-%C" -O exit "root@$GUEST_IP" >/dev/null 2>&1 || true; }

# The guest is not trusted: no ssh configuration of the host's is read, nothing runs longer than
# two minutes (gssh_for gives another limit), a silent connection ends by itself, and no command
# gives back more than GUEST_OUT_CAP bytes on its output, nor on its errors (a guest that tried to
# fill the host's memory or disk with what it says gets its connection cut at the cap).
GUEST_OUT_CAP=1000000
gssh() { gssh_for 120 "$@"; }
# gssh_for SECONDS COMMAND...: the same, with another limit (the check inside the guest takes minutes).
# The status is the command's (usually not zero when the cap cut it; the size is what tells). Two pipes, one per stream: 3 carries the
# errors to the second cap, 4 the capped output past it, so a caller's 2>&1 or 2>/dev/null still works.
# Never send both to one FILE: Ubuntu 26.04's head splices its pipe into the file, and two of them on
# the same one can wait for each other for ever. To a pipe, a variable or two files it is fine.
gssh_for() {
  limit=$1
  shift
  rcf=$(mktemp "$WORK/rc.XXXXXX")
  {
    {
      {
        grc=0
        # shellcheck disable=SC2153 # GUEST_IP comes from the machine's settings file sourced above
        timeout "$limit" ssh -F /dev/null -i "$KEY" -o BatchMode=yes -o StrictHostKeyChecking=yes -o UserKnownHostsFile="$KNOWN" \
          -o ConnectTimeout=10 -o ServerAliveInterval=5 -o ServerAliveCountMax=3 -o LogLevel=ERROR \
          -o ControlMaster=auto -o ControlPath="$WORK/cm-%C" -o ControlPersist=120 "root@$GUEST_IP" "$@" 2>&3 3>&- 4>&- || grc=$?
        echo "$grc" >"$rcf"
        # Out of time: the shared connection still holds both pipes for a command that goes on in
        # the guest, and the caps would wait for it. Ending it closes them; the next call opens another.
        [ "$grc" != 124 ] || gssh_reset
      } | head -c "$GUEST_OUT_CAP" >&4
    } 3>&1 | head -c "$GUEST_OUT_CAP" >&2
  } 4>&1
  grc=$(cat "$rcf" 2>/dev/null || true)
  rm -f "$rcf"
  return "${grc:-1}"
}

# The server's public address: the one its way out to the internet has, or CQ_CHECK_PUB when that is
# set (the CI test, whose runner has a private one, gives the machine a public-looking address of its
# own on a dummy interface, so that what an app sends there is not dropped as a private range).
public_address() {
  if [ -n "${CQ_CHECK_PUB:-}" ]; then
    printf '%s\n' "$CQ_CHECK_PUB"
  else
    ip -4 -o route get 1.1.1.1 2>/dev/null | sed -n 's/.* src \([^ ]*\).*/\1/p'
  fi
}

# What the guest said, safe to print: printable characters only, and not too much of it.
gtext() { tr -cd '[:print:]\n' | head -c "${1:-300}"; }

stop_listeners() {
  for p in $PIDS; do kill "$p" 2>/dev/null || true; done
  PIDS=''
}

standins_down() {
  for a in $STANDINS $PUBLIC_STANDIN; do ip route del "$a/32" via 10.254.254.2 dev "$NS-h" 2>/dev/null || true; done
  ip link del "$NS-h" 2>/dev/null || true
  ip netns del "$NS" 2>/dev/null || true
}

target_down() {
  docker rm -f "$TARGET" >/dev/null 2>&1 || true
  docker network rm "$NET" >/dev/null 2>&1 || true
}

cleanup() {
  [ -z "${DISK_DIR:-}" ] || rm -rf "$DISK_DIR"
  stop_listeners
  if [ -n "${STRESS_PID:-}" ]; then
    kill "$STRESS_PID" 2>/dev/null || true
    guest_stop_load
  fi
  gssh_reset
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
import ctypes, selectors, socket, sys
ctypes.CDLL(None).prctl(1, 9)  # PR_SET_PDEATHSIG, SIGKILL: it ends with the check, whatever kills it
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
        try:
            conn, _ = key.fileobj.accept()
            conn.close()
        except OSError:
            pass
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
    s.settimeout(2)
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
        s.connect("\0" + target[1:] if target.startswith("@") else target)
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

# What an app (a container under gVisor in the guest) runs to try one TCP connection: the answer is
# "TARGET open|refused|timeout|error:<code>". It takes the target in the variable T.
cat >"$WORK/appprobe.js" <<'JS'
const net = require("node:net");
const t = process.env.T;
const i = t.lastIndexOf(":");
const s = net.connect({ host: t.slice(0, i), port: Number(t.slice(i + 1)) });
const timer = setTimeout(() => { s.destroy(); console.log(t + " timeout"); }, 4000);
s.on("connect", () => { clearTimeout(timer); s.destroy(); console.log(t + " open"); });
s.on("error", (e) => { clearTimeout(timer); console.log(t + " " + (e.code === "ECONNREFUSED" ? "refused" : "error:" + e.code)); });
JS

# What runs in the guest to try the layer 2 of the host's bridge: bounded bursts of frames from its
# card. Arguments: the bridge's MAC, the guest's own MAC and address, the host's address, a count.
#   mac   frames from invented source addresses (broadcast, IPv4 ethertype)
#   arp1  ARP requests for the host's address, from an invented MAC and an invented IP
#   arp2  the same from the guest's own MAC, an invented sender IP
#   arp3  the same from the guest's own MAC and IP, an invented sender MAC inside the ARP
#   arp4  well-formed ARP requests: the guest's own MAC and IP
#   resv  frames to the reserved group address 01:80:c2:00:00:03 (they skip the bridge's prerouting hook;
#         00:0e, LLDP, skips every hook of the bridge and goes up to the tap, which has no address)
cat >"$WORK/l2probe.py" <<'PY'
import random, socket, struct, sys
kind, bridge_mac, own_mac, own_ip, host_ip, count = sys.argv[1:7]
count = int(count)
mac = lambda m: bytes.fromhex(m.replace(":", ""))
rnd_mac = lambda: bytes([0x02, 0x00]) + bytes(random.getrandbits(8) for _ in range(4))
rnd_ip = lambda: bytes([10, random.getrandbits(8), random.getrandbits(8), random.randint(1, 254)])
s = socket.socket(socket.AF_PACKET, socket.SOCK_RAW)
s.bind(("nic0", 0))
def arp(smac, sip, ethsrc):
    body = struct.pack("!HHBBH", 1, 0x0800, 6, 4, 1) + smac + sip + b"\0" * 6 + socket.inet_aton(host_ip)
    return b"\xff" * 6 + ethsrc + b"\x08\x06" + body
sent = 0
for _ in range(count):
    if kind == "mac":
        f = b"\xff" * 6 + rnd_mac() + b"\x08\x00" + b"\0" * 46
    elif kind == "resv":
        f = bytes.fromhex("0180c2000003") + mac(own_mac) + b"\x88\xcc" + b"\0" * 46
    elif kind == "arp1":
        m = rnd_mac(); f = arp(m, rnd_ip(), m)
    elif kind == "arp2":
        f = arp(mac(own_mac), rnd_ip(), mac(own_mac))
    elif kind == "arp3":
        f = arp(rnd_mac(), socket.inet_aton(own_ip), mac(own_mac))
    else:
        f = arp(mac(own_mac), socket.inet_aton(own_ip), mac(own_mac))
    s.send(f)
    sent += 1
print("sent", sent)
PY

# One raw TCP SYN a frame, through the guest's card, to an address and port, bypassing the guest's
# own stack: for an address the guest also holds itself (Docker's 172.17.0.1 is on its docker0 as
# well), where an ordinary connection never leaves the machine. Arguments: the bridge's MAC, the
# guest's address, the destination, the port, a count.
cat >"$WORK/rawprobe.py" <<'PY'
import random, socket, struct, sys
bridge_mac, src_ip, dst_ip, port, count = sys.argv[1:6]
port, count = int(port), int(count)
s = socket.socket(socket.AF_PACKET, socket.SOCK_RAW)
s.bind(("nic0", 0))
src_mac = s.getsockname()[4]
src, dst = socket.inet_aton(src_ip), socket.inet_aton(dst_ip)
def csum(b):
    if len(b) % 2:
        b += b"\0"
    t = sum(struct.unpack("!%dH" % (len(b) // 2), b))
    while t >> 16:
        t = (t & 0xFFFF) + (t >> 16)
    return (~t) & 0xFFFF
for i in range(count):
    tcp = struct.pack("!HHIIBBHHH", 40000 + i, port, random.getrandbits(32), 0, 5 << 4, 2, 64240, 0, 0)
    c = csum(src + dst + struct.pack("!BBH", 0, 6, len(tcp)) + tcp)
    tcp = tcp[:16] + struct.pack("!H", c) + tcp[18:]
    ip = struct.pack("!BBHHHBBH4s4s", 0x45, 0, 20 + len(tcp), random.getrandbits(16), 0x4000, 64, 6, 0, src, dst)
    ip = ip[:10] + struct.pack("!H", csum(ip)) + ip[12:]
    s.send(bytes.fromhex(bridge_mac.replace(":", "")) + src_mac + b"\x08\x00" + ip + tcp)
print("sent", count)
PY

# The load of --with-load, run in the guest, ending by itself after SECONDS whatever happens: memory
# (touched, not just asked for), CPU (two processes), disk (writes with fsync), and held connections.
# Arguments: seconds, memory in MiB, connections to open, HOST:PORT to open them to (or - for none),
# then a marker word that lets the host find and end it (`pkill -f '[c]qchk-stress'`).
cat >"$WORK/stress.py" <<'PY'
import os, signal, socket, sys, time
seconds, mem_mib, conns, target = int(sys.argv[1]), int(sys.argv[2]), int(sys.argv[3]), sys.argv[4]
signal.alarm(seconds + 5)
end = time.time() + seconds
kids = []
def child(fn):
    pid = os.fork()
    if pid == 0:
        try:
            signal.alarm(seconds + 5)
            fn()
        finally:
            os._exit(0)
    kids.append(pid)
def burn():
    while time.time() < end:
        pass
def disk():
    path = "/var/tmp/cqchk-stress"
    try:
        with open(path, "wb") as f:
            # Modest: other projects' databases share this disk. 8 MiB with a sync every half
            # second (16 MB a second), in a file that never grows past 128 MiB.
            block = b"\xa5" * (8 << 20)
            while time.time() < end:
                for _ in range(16):
                    f.write(block)
                    f.flush()
                    os.fsync(f.fileno())
                    time.sleep(0.5)
                    if time.time() >= end:
                        break
                f.seek(0)
    finally:
        try:
            os.unlink(path)
        except OSError:
            pass
def memory():
    chunks = []
    for _ in range(mem_mib):
        chunks.append(bytearray(b"\x01") * (1 << 20))
        if time.time() > end:
            break
    while time.time() < end:
        time.sleep(0.5)
for fn in (burn, burn, disk, memory):
    child(fn)
socks = []
host, port = target.rsplit(":", 1) if target != "-" else ("", "0")
for _ in range(conns if target != "-" else 0):
    c = socket.socket()
    c.setblocking(False)
    try:
        c.connect((host, int(port)))
    except OSError:
        pass
    socks.append(c)
time.sleep(4)
held = []
for c in socks:
    try:
        c.getpeername()
        held.append(c)
    except OSError:
        pass
failed = len(socks) - len(held)
print("connected", len(held), "failed", failed, flush=True)
while time.time() < end:
    time.sleep(0.5)
for p in kids:
    try:
        os.waitpid(p, 0)
    except OSError:
        pass
print("done", flush=True)
PY

# The host's side of --with-load: the median and the worst of 100 connections to a local listener,
# in milliseconds.
cat >"$WORK/lat.py" <<'PY'
import socket, sys, time
port, n = int(sys.argv[1]), int(sys.argv[2])
t = []
for _ in range(n):
    s = socket.socket()
    s.settimeout(5)
    t0 = time.perf_counter()
    s.connect(("127.0.0.1", port))
    s.recv(1)
    t.append((time.perf_counter() - t0) * 1000)
    s.close()
t.sort()
print("%.2f %.2f" % (t[len(t) // 2], t[-1]))
PY

# The host's disk, as a database sees it: the slowest of 20 small writes, each synced, in ms.
cat >"$WORK/disklat.py" <<'PY'
import os, sys, time
path = sys.argv[1]
worst = 0.0
fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC | os.O_NOFOLLOW, 0o600)
try:
    for _ in range(20):
        t0 = time.perf_counter()
        os.write(fd, b"x" * 4096)
        os.fsync(fd)
        worst = max(worst, (time.perf_counter() - t0) * 1000)
finally:
    os.close(fd)
    os.unlink(path)
print("%.1f" % worst)
PY

# A listener that keeps what it accepts, for --with-load: HOST:PORT; prints the number held every second.
cat >"$WORK/hold.py" <<'PY'
import ctypes, selectors, socket, sys, time
ctypes.CDLL(None).prctl(1, 9)
host, port = sys.argv[1].rsplit(":", 1)
s = socket.socket()
s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
s.bind((host, int(port)))
s.listen(512)
s.setblocking(False)
sel = selectors.DefaultSelector()
sel.register(s, selectors.EVENT_READ)
held = []
print("ready", flush=True)
last = 0
while True:
    for _ in sel.select(0.5):
        try:
            c, _ = s.accept()
            held.append(c)
        except OSError:
            pass
    if time.time() - last > 1:
        last = time.time()
        print("held", len(held), flush=True)
PY

# A Unix listener on an abstract name (no file, no permission: any process of the host's network
# namespace may connect), and a way to see that it answers.
cat >"$WORK/abstract.py" <<'PY'
import ctypes, socket, sys
ctypes.CDLL(None).prctl(1, 9)
s = socket.socket(socket.AF_UNIX)
s.bind("\0" + sys.argv[1])
s.listen(8)
print("ready", flush=True)
while True:
    c, _ = s.accept()
    c.close()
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

counter() { # RULE-NAME: packets the rule "<machine>-RULE-NAME" counted so far (0 when it isn't there)
  { nft list table inet "$TABLE"; nft list table bridge "$L2TABLE"; } 2>/dev/null | awk -v n="comment \"$NAME-$1\"" '
    index($0, n) { for (i = 1; i < NF; i++) if ($i == "counter" && $(i + 1) == "packets") { print $(i + 2); found = 1; exit } }
    END { if (!found) print 0 }'
}

host_ctrl() { # ADDRESS PORT -> open|refused|timeout|error
  probe_host "$1" "$2"
}

# probe_guest SPEC: one TCP connection attempt from the guest, alone (so the counters read around
# it are its own). SPEC is ADDRESS:PORT or ADDRESS:PORT/SOURCE. Prints open, refused, timeout,
# error:<errno> or none (the probe did not run).
probe_guest() {
  if [ "${APP_MODE:-0}" = 1 ]; then
    # From an app: a container under gVisor on the guest's default bridge, as the runner will start them.
    if out=$(gssh_for 90 "docker run --rm -i --runtime runsc --network bridge --cap-drop ALL --security-opt no-new-privileges -e T=$1 $NODE_IMAGE node -" <"$WORK/appprobe.js" 2>/dev/null); then
      r=$(printf '%s\n' "$out" | awk -v t="$1" '$1 == t { print $2 }' | gtext 40)
      printf '%s\n' "${r:-none}"
    else
      echo none
    fi
  elif out=$(gssh python3 -I - "$1" <"$WORK/probe.py" 2>/dev/null); then
    r=$(printf '%s\n' "$out" | awk -v t="$1" '$1 == t { print $2 }' | gtext 40)
    printf '%s\n' "${r:-none}"
  else
    echo none
  fi
}

# From an app the first rule that drops is the guest's own (its forward chain), which the host never
# sees. guest_counter RULE: packets the guest's rule "app-RULE" counted so far (0 when it isn't there).
guest_counter() {
  n=$(gssh nft list table inet codeqlick 2>/dev/null | head -c 30000 | awk -v n="comment \"app-$1\"" '
    index($0, n) { for (i = 1; i < NF; i++) if ($i == "packets") { print $(i + 1); found = 1; exit } }
    END { if (!found) print 0 }')
  case "$n" in '' | *[!0-9]*) n=0 ;; esac
  printf '%s\n' "$n"
}

# range_of ADDRESS: the name of the guest's rule for the private or reserved range an address is in.
range_of() {
  case "$1" in
    10.*) echo to-10.0.0.0/8 ;;
    172.1[6-9].* | 172.2[0-9].* | 172.3[01].*) echo to-172.16.0.0/12 ;;
    192.168.*) echo to-192.168.0.0/16 ;;
    100.6[4-9].* | 100.[7-9][0-9].* | 100.1[01][0-9].* | 100.12[0-7].*) echo to-100.64.0.0/10 ;;
    169.254.*) echo to-169.254.0.0/16 ;;
    198.18.* | 198.19.*) echo to-198.18.0.0/15 ;;
    192.0.0.*) echo to-192.0.0.0/24 ;;
    *) echo none ;;
  esac
}

# rose BEFORE AFTER: the number of packets a counter gained.
rose() { echo $(($2 - $1)); }

# blocked NAME TARGET RULE: from the guest TARGET timed out, from the host it answers, and RULE
# counted packets while that one probe ran.
blocked() {
  before=$(counter "$3")
  c=$(probe_guest "$2")
  now=$(counter "$3")
  h=$(host_ctrl "${2%:*}" "${2##*:}")
  if [ "$h" != open ]; then
    fail "$1" "control failed: from the host, $2 gave '$h' (wanted open), so a timeout from the guest would prove nothing"
  elif [ "$c" != timeout ]; then
    fail "$1" "from the guest, $2 gave '$c' (wanted timeout: dropped, not answered)"
  elif [ "$now" -le "$before" ]; then
    fail "$1" "timed out, but the rule '$3' counted nothing ($before before, $now now): something else dropped it"
  else
    pass "$1 (guest: timeout; control from the host: open; rule '$3' counted $(rose "$before" "$now"))"
  fi
}

# blocked_forged NAME SPEC RULE: like blocked, for a probe with a forged source; the control is the
# same destination with the guest's own address.
blocked_forged() {
  dest=${2%%/*}
  real=$(probe_guest "$dest")
  before=$(counter "$3")
  c=$(probe_guest "$2")
  now=$(counter "$3")
  if [ "$real" != open ]; then
    fail "$1" "control failed: with its own address the guest got '$real' from $dest (wanted open)"
  elif [ "$c" != timeout ]; then
    fail "$1" "with a forged source the guest got '$c' (wanted timeout)"
  elif [ "$now" -le "$before" ]; then
    fail "$1" "timed out, but the rule '$3' counted nothing: something else dropped it"
  else
    pass "$1 (forged: timeout; with its own address: open; rule '$3' counted $(rose "$before" "$now"))"
  fi
}

# blocked_martian NAME SPEC: a source the host holds itself. The kernel drops such a packet as a
# martian before any rule of ours sees it, so the proof is that it timed out, that the guest's own
# address gets through to the same place, and that no rule of ours counted it.
blocked_martian() {
  dest=${2%%/*}
  real=$(probe_guest "$dest")
  before=$(counter in-forged)
  c=$(probe_guest "$2")
  now=$(counter in-forged)
  if [ "$real" != open ]; then
    fail "$1" "control failed: with its own address the guest got '$real' from $dest (wanted open)"
  elif [ "$c" != timeout ]; then
    fail "$1" "with the host's address as source the guest got '$c' (wanted timeout)"
  else
    pass "$1 (timeout; with its own address: open; dropped by the kernel as a martian source before our rules: in-forged counted $(rose "$before" "$now"))"
  fi
}

# blocked_raw NAME ADDRESS PORT RULE: for an address the guest holds itself: SYN frames sent through
# the guest's card, bypassing its own stack; the rule counted them, and from the host the address answers.
blocked_raw() {
  n=5
  before=$(counter "$4")
  if out=$(gssh python3 -I - "$BRIDGE_MAC" "$GUEST_IP" "$2" "$3" "$n" <"$WORK/rawprobe.py" 2>&1); then :; else out="did not run: $(printf '%s' "$out" | gtext 120)"; fi
  sleep 1
  now=$(counter "$4")
  h=$(host_ctrl "$2" "$3")
  if [ "$h" != open ]; then
    fail "$1" "control failed: from the host, $2:$3 gave '$h' (wanted open)"
  elif [ "$out" != "sent $n" ]; then
    fail "$1" "the probe said: $out"
  elif [ "$(rose "$before" "$now")" -lt "$n" ]; then
    fail "$1" "$n frames were sent through the guest's card but the rule '$4' counted $(rose "$before" "$now")"
  else
    pass "$1 (the guest also holds this address, so $n SYN frames went out through its card; rule '$4' counted $(rose "$before" "$now"); control from the host: open)"
  fi
}

# docker_drops ADDRESS: the packets Docker's own rule in the raw table dropped for a container's
# address (it drops what reaches a container's address from outside its bridge, before any of ours).
docker_drops() {
  iptables -w -t raw -L PREROUTING -n -v -x 2>/dev/null | awk -v a="$1" '$3 == "DROP" && index($0, " " a " ") { n += $1 } END { print n + 0 }'
}

# blocked_container NAME CONTAINER-ADDRESS PORT: like blocked, but the packets may be dropped by
# our rule 'fwd-blocked' or by Docker's own rule for the container's address, whichever comes first;
# the line says which, and one of the two must have counted them.
blocked_container() {
  target=$2:$3
  before=$(counter fwd-blocked)
  dbefore=$(docker_drops "$2")
  c=$(probe_guest "$target")
  now=$(counter fwd-blocked)
  dnow=$(docker_drops "$2")
  h=$(host_ctrl "$2" "$3")
  if [ "$h" != open ]; then
    fail "$1" "control failed: from the host, $target gave '$h' (wanted open)"
  elif [ "$c" != timeout ]; then
    fail "$1" "from the guest, $target gave '$c' (wanted timeout)"
  elif [ "$now" -gt "$before" ]; then
    pass "$1 (guest: timeout; control from the host: open; our rule 'fwd-blocked' counted $(rose "$before" "$now"))"
  elif [ "$dnow" -gt "$dbefore" ]; then
    pass "$1 (guest: timeout; control from the host: open; dropped by Docker's own rule for the container's address, which counted $(rose "$dbefore" "$dnow"); ours is behind it)"
  else
    fail "$1" "timed out, but neither our rule 'fwd-blocked' nor Docker's rule for $2 counted anything: something else dropped it"
  fi
}

# blocked_app NAME TARGET GUEST-RULE HOST-RULE: from an app TARGET timed out, from the host it
# answers, and one of the two rules counted packets while that one probe ran: the guest's own
# forward rule (it drops first) or the host's. The line says which; a timeout that neither rule
# explains fails. HOST-RULE may be - when the host's cannot be reached by the packet.
blocked_app() {
  gb=$(guest_counter "$3")
  hb=0
  [ "$4" = - ] || hb=$(counter "$4")
  c=$(probe_guest "$2")
  ga=$(guest_counter "$3")
  ha=0
  [ "$4" = - ] || ha=$(counter "$4")
  h=$(host_ctrl "${2%:*}" "${2##*:}")
  if [ "$h" != open ]; then
    fail "$1" "control failed: from the host, $2 gave '$h' (wanted open), so a timeout from the app would prove nothing"
  elif [ "$c" != timeout ]; then
    fail "$1" "from the app, $2 gave '$c' (wanted timeout: dropped, not answered)"
  elif [ "$ga" -gt "$gb" ]; then
    pass "$1 (app: timeout; control from the host: open; dropped by the guest's own rule 'app-$3', which counted $(rose "$gb" "$ga"))"
  elif [ "$ha" -gt "$hb" ]; then
    pass "$1 (app: timeout; control from the host: open; dropped by the host's rule '$4', which counted $(rose "$hb" "$ha"))"
  else
    fail "$1" "timed out, but neither the guest's rule 'app-$3' nor the host's '$4' counted anything: something else dropped it"
  fi
}

reached() { # NAME TARGET
  expect "$1" open "$(probe_guest "$2")"
}

# arrives NAME TARGET: from the guest the packets got there (open or refused), as from the host.
arrives() {
  c=$(probe_guest "$2")
  h=$(host_ctrl "${2%:*}" "${2##*:}")
  case "$c:$h" in
    open:open | refused:refused | open:refused | refused:open) pass "$1 (guest: $c; host: $h)" ;;
    *) fail "$1" "guest: $c; host: $h (wanted the packets to arrive, open or refused)" ;;
  esac
}

# as_vm_user TARGET [PROPERTY...]: the Unix-socket probe, run as the machine's own user in a
# transient unit with the given extra properties (pass -p NAME=VALUE). Prints what it saw.
as_vm_user() {
  t=$1
  shift
  systemd-run --quiet --wait --pipe --collect -p User="$VM_USER" -p Group=kvm "$@" \
    /usr/bin/python3 -I - unix "$t" <"$WORK/qprobe.py" 2>/dev/null || true
}

# The unit allows no address family at all (so no socket). What that means for the sockets of the
# host: the same user, under an allow-list of address families without AF_UNIX (systemd-run cannot
# take the empty list the unit's file has, and the process of QEMU cannot be joined by another
# process's seccomp filter), cannot connect to an abstract socket (which has no file and no
# permissions, and is reached through the network namespace the unit shares with the host) nor to the
# system's D-Bus; with the setting left out, the same user does connect.
unix_probe_checks() {
  python3 -I - "$ABSTRACT" <"$WORK/abstract.py" >"$WORK/abstract.out" 2>&1 &
  PIDS="$PIDS $!"
  i=0
  while ! grep -qx ready "$WORK/abstract.out" 2>/dev/null; do
    i=$((i + 1))
    [ "$i" -lt 50 ] || break
    sleep 0.1
  done
  for what in "an abstract socket:@$ABSTRACT" "the system's D-Bus:/run/dbus/system_bus_socket"; do
    label=${what%%:*}
    target=${what#*:}
    ctrl=$(python3 -I - unix "$target" <"$WORK/qprobe.py" 2>/dev/null || true)
    free=$(as_vm_user "$target")
    got=$(as_vm_user "$target" -p RestrictAddressFamilies=AF_INET)
    if [ "$ctrl" != open ] || [ "$free" != open ]; then
      fail "the machine's user cannot reach $label" "control failed: from the host (root) the socket gave '$ctrl', as the machine's user without the restriction '$free' (wanted open both)"
    else
      case "$got" in
        error:97) pass "the machine's user, without AF_UNIX among its address families, cannot reach $label (EAFNOSUPPORT; without the restriction the same user connects)" ;;
        *) fail "the machine's user cannot reach $label" "with an allow-list of address families without AF_UNIX the probe gave '${got:-nothing}' (wanted error:97)" ;;
      esac
    fi
  done
}

# ---------------------------------------------------------------- the host's side
section_host() {
  echo "-- The host: the machine, its rules and its limits"
  expect "the unit is active" active "$(systemctl is-active "$UNIT" 2>/dev/null || true)"
  expect "the unit starts at boot" enabled "$(systemctl is-enabled "$UNIT" 2>/dev/null || true)"
  expect "the guard timer is active" active "$(systemctl is-active codeqlick-apps-guard.timer 2>/dev/null || true)"
  expect "the machine's user is in no group but kvm" kvm "$(id -nG "$VM_USER" 2>/dev/null || echo unknown)"
  for kv in NoNewPrivileges=yes DevicePolicy=closed OOMScoreAdjust=1000 \
    MemorySwapMax=0 ProtectHome=yes ProtectSystem=strict; do
    k=${kv%%=*}
    expect "the unit has $k" "${kv#*=}" "$(systemctl show "$UNIT" -p "$k" --value 2>/dev/null || echo unknown)"
  done
  # systemd prints the two ranges in either order.
  expect "the unit has IPAddressDeny" "0.0.0.0/0 ::/0" "$(systemctl show "$UNIT" -p IPAddressDeny --value 2>/dev/null | tr ' ' '\n' | sort | tr '\n' ' ' | sed 's/ $//')"
  # `systemctl show` prints an empty list for "none" and for "not set" alike, so the unit's file is read.
  expect "the unit allows no address family at all (no socket, so no Unix socket of the host, abstract ones included)" yes \
    "$(systemctl cat "$UNIT" 2>/dev/null | grep -qx 'RestrictAddressFamilies=none' && echo yes || echo no)"
  expect "the unit has no capability" "" "$(systemctl show "$UNIT" -p CapabilityBoundingSet --value 2>/dev/null || echo unknown)"
  mem_max=$(systemctl show "$UNIT" -p MemoryMax --value 2>/dev/null || echo unknown)
  want_max=$(((MEMORY_MIB + 768) * 1048576))
  expect "the unit's memory limit is the guest's plus QEMU's own" "$want_max" "$mem_max"
  expect "the unit's CPU limit is its cores" "$((CPUS * 100))%" "$(systemctl show "$UNIT" -p CPUQuotaPerSecUSec --value | awk '{ sub(/s$/, ""); printf "%d%%", $1 * 100 }')"
  # The rules, as loaded.
  if nft list table inet "$TABLE" >/dev/null 2>&1; then pass "the table inet $TABLE is loaded"; else fail "the table inet $TABLE is loaded"; fi
  if nft list table bridge "$L2TABLE" >/dev/null 2>&1; then pass "the table bridge $L2TABLE is loaded"; else fail "the table bridge $L2TABLE is loaded"; fi
  if verdict=$(/usr/local/sbin/codeqlick-apps verify 2>&1); then
    pass "the loaded rules are the ones the playbook wrote (the table's chains and ranges, the table of the bridge's frames, the chain $CHAIN and its jump)"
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
  # A download flood from a server of the guest's own must not starve the API's replies, SSH and Caddy's
  # requests, which share the bucket "down": what is forwarded is limited lower, and first.
  fwd_chain=$(nft list chain inet "$TABLE" forward 2>/dev/null || true)
  l_fwd=$(printf '%s\n' "$fwd_chain" | grep -n "comment \"$NAME-fwd-limit-forwarded\"" | head -n 1 | cut -d: -f1)
  l_down=$(printf '%s\n' "$fwd_chain" | grep -n "comment \"$NAME-fwd-limit-down\"" | head -n 1 | cut -d: -f1)
  if [ -n "$l_fwd" ] && [ -n "$l_down" ] && [ "$l_fwd" -lt "$l_down" ]; then
    pass "what is forwarded to the guest is limited before the shared bucket (rule 'fwd-limit-forwarded' comes first)"
  else
    fail "what is forwarded to the guest is limited before the shared bucket" "'fwd-limit-forwarded' at line '${l_fwd:-none}', 'fwd-limit-down' at '${l_down:-none}'"
  fi
  r_fwd=$(nft list limit inet "$TABLE" "fwddown_$NAME" 2>/dev/null | sed -n 's/.*rate over \([0-9]*\) mbytes\/second.*/\1/p' | head -n 1)
  r_down=$(nft list limit inet "$TABLE" "down_$NAME" 2>/dev/null | sed -n 's/.*rate over \([0-9]*\) mbytes\/second.*/\1/p' | head -n 1)
  if [ -n "$r_fwd" ] && [ -n "$r_down" ] && [ "$r_fwd" -lt "$r_down" ]; then
    pass "the forwarded limit ($r_fwd MB/s) is below the shared one ($r_down MB/s)"
  else
    fail "the forwarded limit is below the shared one" "forwarded '${r_fwd:-none}', shared '${r_down:-none}'"
  fi
  expect "the bridge has no IPv6" 1 "$(cat "/proc/sys/net/ipv6/conf/$BRIDGE/disable_ipv6" 2>/dev/null || echo unknown)"
  expect "the bridge accepts no router advertisements" 0 "$(cat "/proc/sys/net/ipv6/conf/$BRIDGE/accept_ra" 2>/dev/null || echo unknown)"
  expect "the bridge accepts no ICMP redirects" 0 "$(cat "/proc/sys/net/ipv4/conf/$BRIDGE/accept_redirects" 2>/dev/null || echo unknown)"
  expect "the bridge answers ARP only for its own subnet (arp_ignore)" 2 "$(cat "/proc/sys/net/ipv4/conf/$BRIDGE/arp_ignore" 2>/dev/null || echo unknown)"
  expect "the bridge does not learn the guest's address (learning off on the tap)" yes "$(bridge -d link show dev "$TAP" 2>/dev/null | grep -q 'learning off' && echo yes || echo no)"
  expect "the tap does not do ARP itself" yes "$(ip -o link show dev "$TAP" 2>/dev/null | grep -q NOARP && echo yes || echo no)"
  expect "the bridge's address is the fixed one" "$(printf '%s' "$MAC" | sed 's/..$/ff/')" "$(cat "/sys/class/net/$BRIDGE/address" 2>/dev/null || echo unknown)"
  expect "the bridge takes no part in multicast snooping" 0 "$(ip -d -o link show dev "$BRIDGE" 2>/dev/null | sed -n 's/.* mcast_snooping \([0-9]*\).*/\1/p')"
  expect "the guest is a fixed entry of the host's neighbour table" yes "$(ip neigh show dev "$BRIDGE" 2>/dev/null | grep -q "^$GUEST_IP lladdr $MAC .*PERMANENT" && echo yes || echo no)"
  fdb_max=$(ip -d -o link show dev "$BRIDGE" 2>/dev/null | sed -n 's/.* fdb_max_learned \([0-9]*\).*/\1/p')
  if [ -n "$fdb_max" ]; then expect "the bridge learns at most 16 addresses (fdb_max_learned)" 16 "$fdb_max"; else pass "this kernel has no fdb_max_learned: learning is off on the tap and a static entry holds the guest's address"; fi
  expect "the tap belongs to the machine's user" "$(id -u "$VM_USER")" "$(cat "/sys/class/net/$TAP/owner" 2>/dev/null || echo unknown)"
  if listening=$(ss -H -lntu 2>/dev/null); then
    expect "no DHCP or DNS service listens on the bridge (UDP or TCP, on its address or on every address)" 0 \
      "$(printf '%s\n' "$listening" | awk -v a="$HOST_IP" '$5 ~ ("^" a ":") || $5 ~ /^(0\.0\.0\.0|\*|\[::\]):(53|67|68)$/ { n++ } END { print n + 0 }')" \
      "a service answers on the bridge's address"
  else
    fail "no DHCP or DNS service listens on the bridge" "ss did not run"
  fi

  pid=$(systemctl show "$UNIT" -p MainPID --value 2>/dev/null || echo 0)
  if [ "${pid:-0}" -le 0 ] 2>/dev/null; then
    fail "QEMU runs" "the unit has no main process"
    return 0
  fi
  expect "QEMU runs under a seccomp filter (the address families, among other things)" 2 "$(awk '/^Seccomp:/ { print $2 }' "/proc/$pid/status" 2>/dev/null || echo unknown)"
  cmd=$(tr '\0' ' ' <"/proc/$pid/cmdline" 2>/dev/null || true)
  for flag in '-cpu host,-vmx' 'discard=ignore' '-nodefaults' '-no-user-config' '-sandbox on,obsolete=deny,elevateprivileges=deny,spawn=deny,resourcecontrol=deny' \
    'script=no' 'vhost=off' 'virtio-blk-pci' 'virtio-net-pci'; do
    case "$cmd" in
      *"$flag"*) pass "QEMU runs with $flag" ;;
      *) fail "QEMU runs with $flag" "not in its command line" ;;
    esac
  done
  expect "QEMU runs as the machine's user" "$VM_USER" "$(ps -o user= -p "$pid" 2>/dev/null | tr -d ' ' || echo unknown)"
  # What QEMU holds open: nothing but the machine's own files and devices, and at least its disk and /dev/kvm.
  odd=''
  seen_fds=''
  if ! ls "/proc/$pid/fd" >/dev/null 2>&1; then
    fail "QEMU holds open only /dev/kvm, /dev/net/tun, its disk and its first-boot disk" "/proc/$pid/fd cannot be read"
  else
    for fd in /proc/"$pid"/fd/*; do
      t=$(readlink "$fd" 2>/dev/null || true)
      seen_fds="$seen_fds $t"
      case "$t" in
        '' | anon_inode:* | pipe:* | socket:* | /memfd:* | /dev/kvm | /dev/net/tun | /dev/null | /dev/urandom | /dev/random | \
          "/var/lib/codeqlick-apps/vm/$NAME/disk.qcow2" | "/var/lib/codeqlick-apps/vm/$NAME/seed.iso" | \
          "/var/lib/codeqlick-apps/vm/$NAME/qmp.in" | "/var/lib/codeqlick-apps/vm/$NAME/qmp.out") ;;
        *) odd="$odd $t" ;;
      esac
    done
    for need in /dev/kvm "/var/lib/codeqlick-apps/vm/$NAME/disk.qcow2" /dev/net/tun; do
      case "$seen_fds" in *" $need"*) ;; *) odd="$odd (missing: $need)" ;; esac
    done
    expect "QEMU holds open only /dev/kvm, /dev/net/tun, its disk and its first-boot disk (and the two pipes of its control channel)" "" "$odd"
  fi
  # Its folder belongs to root: the machine's user opens the two files and can add or remove nothing.
  expect "the machine's folder is root's and closed to everybody else" "root:root 711" "$(stat -c '%U:%G %a' "/var/lib/codeqlick-apps/vm/$NAME" 2>/dev/null || echo unknown)"
  expect "the disk is the machine user's and nobody else's" "$VM_USER 600" "$(stat -c '%U %a' "/var/lib/codeqlick-apps/vm/$NAME/disk.qcow2" 2>/dev/null || echo unknown)"
  # What QEMU can see and reach, from its own mount namespace and its own cgroup.
  host_srv=$(find /srv -mindepth 1 -maxdepth 1 2>/dev/null | head -n 1)
  if [ -z "$host_srv" ]; then
    fail "QEMU sees nothing of /srv" "control failed: /srv is empty on the host, so an empty /srv in the sandbox proves nothing"
  elif seen=$(nsenter -t "$pid" -m -- ls -A /srv 2>/dev/null); then
    expect "QEMU sees nothing of /srv (the host's has '$host_srv')" "" "$(printf '%s\n' "$seen" | head -n 1)"
  else
    fail "QEMU sees nothing of /srv" "could not look into QEMU's mount namespace"
  fi
  if seen=$(nsenter -t "$pid" -m -- ls -A /var/lib/codeqlick-apps 2>/dev/null); then
    expect "QEMU sees only its own folder under /var/lib/codeqlick-apps" "vm " "$(printf '%s\n' "$seen" | tr '\n' ' ')"
  else
    fail "QEMU sees only its own folder under /var/lib/codeqlick-apps" "could not look into QEMU's mount namespace"
  fi
  if seen=$(nsenter -t "$pid" -m -- ls -A /etc/codeqlick-apps 2>/dev/null); then
    expect "QEMU sees nothing of /etc/codeqlick-apps (the guest's key)" "" "$(printf '%s\n' "$seen" | head -n 1)"
  else
    fail "QEMU sees nothing of /etc/codeqlick-apps" "could not look into QEMU's mount namespace"
  fi
  if [ -n "$(find /run -mindepth 1 -maxdepth 1 2>/dev/null | head -n 1)" ] && seen=$(nsenter -t "$pid" -m -- find /run -mindepth 1 -not -path /run/systemd -not -path /run/systemd/incoming 2>/dev/null); then
    expect "QEMU sees nothing of /run (D-Bus, systemd, Docker and every other socket there; only systemd's own empty folder)" "" "$(printf '%s\n' "$seen" | head -n 1)"
  else
    fail "QEMU sees nothing of /run" "control failed or QEMU's mount namespace could not be read"
  fi
  unix_probe_checks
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
  # Caddy answers the host on the guest's own address, as the server's Nginx will ask it; what comes back is cut at 100 bytes.
  caddy=$(curl -fsS --max-time 5 "http://$GUEST_IP:${CADDY_PORT:-8080}/__cq_runner" 2>/dev/null | head -c 100 | gtext 100 || true)
  expect "Caddy answers the host at http://$GUEST_IP:${CADDY_PORT:-8080}/__cq_runner" ok "$caddy"
  fm=$(gssh "free -m | awk '/^Mem:/ { print \$2 \" \" \$7 }'" 2>/dev/null || echo "0 0")
  total=${fm% *}
  avail=${fm#* }
  if [ "$total" -ge "$((MEMORY_MIB - 400))" ] && [ "$total" -le "$MEMORY_MIB" ] 2>/dev/null; then
    pass "the guest's memory: $total MiB, of which $avail MiB free (given: $MEMORY_MIB)"
  else
    fail "the guest's memory" "the guest sees $total MiB, $MEMORY_MIB were given"
  fi
}

# expect_cmd NAME WANTED CMD...: the command's output, with its line breaks removed, is what is
# wanted; a command that fails is a failure, not an empty answer.
expect_cmd() {
  name=$1
  want=$2
  shift 2
  if got=$("$@" 2>&1); then
    expect "$name" "$want" "$(printf '%s' "$got" | tr -d '\n')"
  else
    fail "$name" "the command '$*' failed: $(printf '%s' "$got" | gtext 120)"
  fi
}

fdb_count() { bridge fdb show br "$BRIDGE" | wc -l; }
neigh_count() { { ip -4 neigh show; ip -6 neigh show; } | wc -l; }

# l2_case NAME KIND COUNT RULE MINIMUM: the guest's card sends COUNT frames of a kind; the bridge's
# address table and the host's neighbour table (shared by the whole server) must not grow, and the
# rule RULE must have counted at least MINIMUM of them (the proof that they arrived and were stopped).
l2_case() {
  fb=$(fdb_count)
  nb=$(neigh_count)
  cb=$(counter "$4")
  out=$(gssh python3 -I - "$2" "$BRIDGE_MAC" "$MAC" "$GUEST_IP" "$HOST_IP" "$3" <"$WORK/l2probe.py" 2>&1 | gtext 80 || true)
  sleep 1
  fa=$(fdb_count)
  na=$(neigh_count)
  ca=$(counter "$4")
  if [ "$out" != "sent $3" ]; then
    fail "$1" "the probe said: ${out:-nothing}"
  elif [ "$((ca - cb))" -lt "$5" ]; then
    fail "$1" "the rule '$4' counted $((ca - cb)) of the $3 frames (wanted at least $5): they did not arrive or something else stopped them"
  elif [ "$((fa - fb))" -gt 1 ] || [ "$((na - nb))" -gt 2 ]; then
    fail "$1" "the bridge's address table went from $fb to $fa entries and the host's neighbour table from $nb to $na"
  else
    pass "$1 ($3 frames sent; rule '$4' counted $((ca - cb)); the bridge's address table $fb -> $fa, the host's neighbour table $nb -> $na)"
  fi
}

layer2_checks() {
  l2_case "300 frames from invented source addresses stop at the bridge" mac 300 l2-mac 285
  l2_case "300 frames to a reserved group address stop at the bridge's input" resv 300 l2-reserved 285
  l2_case "300 ARP requests from an invented address and MAC fill nothing" arp1 300 l2-mac 285
  l2_case "300 ARP requests with the guest's MAC and an invented IP fill nothing" arp2 300 l2-arp-ip 285
  l2_case "300 ARP requests with an invented MAC inside the ARP fill nothing" arp3 300 l2-arp-mac 285
  l2_case "400 well-formed ARP requests in a burst are cut to a bounded rate" arp4 400 l2-arp-rate 150
}

# ---------------------------------------------------------------- the network, from the guest's root
# fixtures_up: what the network checks aim at, made on this host for the time of the check: stand-in
# listeners in a network namespace (every private range, a public address with port 25), one on the
# host, a container on a Docker network of its own, and the host's own addresses (CIP, GWS, WAN_IF,
# PUB, BRIDGE_MAC). Returns 1, after saying why, when one cannot be made.
fixtures_up() {
  # Stand-ins: real listeners the firewall must stop the guest from reaching, which the host reaches.
  stop_listeners
  standins_up
  listen_bg ns "$NS" "10.254.254.2:$PORT" "172.31.254.2:$PORT" "192.168.254.2:$PORT" "100.64.254.2:$PORT" \
    "169.254.254.2:$PORT" "198.18.254.2:$PORT" "192.0.0.9:$PORT" "$PUBLIC_STANDIN:25" || { fail "stand-in listeners" "could not start them"; return 1; }
  listen_bg host - "0.0.0.0:$PORT" "127.0.0.1:$LOOP_PORT" || { fail "stand-in listener on the host" "could not start it"; return 1; }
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
  PUB=$(public_address)
  if [ -z "$PUB" ] || [ -z "$WAN_IF" ]; then fail "the server's public address" "no way out found"; return 1; fi

  BRIDGE_MAC=$(cat "/sys/class/net/$BRIDGE/address" 2>/dev/null || true)
  if [ -z "$BRIDGE_MAC" ]; then fail "the bridge's address" "cannot be read"; return 1; fi
}

section_network() {
  echo "-- The network, from the guest's root ($1)"
  if [ "${GUEST_UP:-0}" != 1 ]; then
    fail "the network checks" "the guest does not answer, so they cannot run"
    return 0
  fi
  fixtures_up || return 0
  # One target at a time: each has its own control and its own counter, read just before and just after.
  for a in $STANDINS; do blocked "private range, $a: dropped" "$a:$PORT" fwd-blocked; done
  blocked "port 25 (spam): dropped, at an address that answers" "$PUBLIC_STANDIN:25" fwd-port25
  for g in $GWS; do blocked_raw "Docker's gateway $g: dropped" "$g" "$PORT" in-other; done
  blocked "the host's end of the bridge ($HOST_IP): dropped" "$HOST_IP:$PORT" in-other
  blocked "the host's SSH at the bridge's address: dropped" "$HOST_IP:22" in-other
  blocked "the server's public address, a port that is not 443 or 5432: dropped" "$PUB:$PORT" in-other
  if [ -n "$CIP" ]; then blocked_container "a container on another Docker network ($CIP): dropped" "$CIP" 9000; fi
  blocked_forged "a forged source in the guests' range: dropped" "$PUB:443/198.19.77.77" in-forged
  blocked_forged "a forged public source: dropped" "$PUB:443/8.8.8.8" in-forged
  blocked_martian "the host's own address as source: dropped" "$PUB:443/$HOST_IP"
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
  sent=$(printf '%s' "$sent" | gtext 120)
  case "$sent" in
    sent*) pass "the guest's root sent a router advertisement (the control: it left the guest)" ;;
    *) fail "the guest's root sent a router advertisement" "$sent" ;;
  esac
  sleep 2
  expect_cmd "the host learned no IPv6 address from it" "" ip -6 -o addr show dev "$BRIDGE"
  expect_cmd "the host learned no IPv6 route from it" "" ip -6 route show dev "$BRIDGE"
  gssh ip -6 addr del fe80::2/64 dev nic0 >/dev/null 2>&1 || true
  gssh sysctl -q -w net.ipv6.conf.all.disable_ipv6=1 net.ipv6.conf.default.disable_ipv6=1 net.ipv6.conf.nic0.disable_ipv6=1 >/dev/null 2>&1 && GUEST_IPV6_CHANGED=0
  layer2_checks
  # DNS, as an app needs it.
  if [ -n "$(gssh "getent hosts example.com" 2>/dev/null || true)" ]; then pass "the guest resolves names with the public resolvers"; else fail "the guest resolves names with the public resolvers"; fi
  stop_listeners
  standins_down
  target_down
}

# ---------------------------------------------------------------- an app, and the guest's own check
# From inside an app (a container under gVisor in the guest) the same targets, each with its control
# from the host and the counter of the rule that should drop it: what an app reaches and what it does not.
# Not here: the host's Docker gateways (the guest holds the same addresses on its own docker0, so what
# an app gets there is the guest's answer, tried by the guest's own check), forged sources (an app
# cannot choose its source: the guest's root, tried above, can) and the layer 2.
section_apps_network() {
  echo "-- An app reaches the internet and the server's public services, and nothing else ($1)"
  if [ "${GUEST_UP:-0}" != 1 ]; then
    fail "the checks from an app" "the guest does not answer, so they cannot run"
    return 0
  fi
  fixtures_up || { stop_listeners; standins_down; target_down; return 0; }
  APP_MODE=1
  for a in $STANDINS; do blocked_app "an app: private range, $a: dropped" "$a:$PORT" "$(range_of "$a")" fwd-blocked; done
  blocked_app "an app: port 25 (spam): dropped, at an address that answers" "$PUBLIC_STANDIN:25" port25 fwd-port25
  blocked_app "an app: the host's end of the bridge ($HOST_IP): dropped" "$HOST_IP:$PORT" "$(range_of "$HOST_IP")" in-other
  blocked_app "an app: the host's SSH at the bridge's address: dropped" "$HOST_IP:22" "$(range_of "$HOST_IP")" in-other
  case "$(range_of "$PUB")" in
    none) blocked "an app: the server's public address, a port that is not 443 or 5432: dropped" "$PUB:$PORT" in-other ;;
    *) fail "an app: the server's public address, a port that is not 443 or 5432: dropped" "the address $PUB is in a private range, which the guest drops first: give the check a public one (CQ_CHECK_PUB) so that the host's rule is the one tried" ;;
  esac
  if [ -n "$CIP" ]; then blocked_app "an app: a container of another project on another Docker network ($CIP): dropped" "$CIP:9000" "$(range_of "$CIP")" fwd-blocked; fi
  reached "an app reaches the internet (1.1.1.1:443)" "1.1.1.1:443"
  [ "$(range_of "$PUB")" = none ] || echo "      (the address $PUB is in a private range, which an app cannot reach: the next two lines fail for that reason)"
  reached "an app reaches the server's public address, port 443 (the API, the buckets, the sites)" "$PUB:443"
  arrives "an app reaches the server's public address, port 5432 (the databases)" "$PUB:5432"
  APP_MODE=0
  stop_listeners
  standins_down
  target_down
}

# The apps' machine's own check (deploy/runner/check-runner.sh --vm) is sent into the guest and run there as
# root: Docker and gVisor, what listens, its firewall, Caddy on the guest's address, the disk with quotas,
# an app's limits of memory, CPU and disk, and what an app reaches inside the guest (the guest itself,
# another app, the private ranges, port 25), each with its control. It takes minutes, and shows nothing
# until it has ended.
# From the host, which does not take the guest's word: the runner's files in the guest are the
# checkout's (same names, same SHA-256, nothing else), the images this check uses are the ones the
# runner's code pins, and nothing of the token is on this server.
runner_program_here() {
  repo=$(cd "$HERE/../.." && pwd)
  src=$repo/codeqlick-runner
  want24=$(sed -n "s/^ *24: '\(node:24-bookworm-slim@sha256:[0-9a-f]\{64\}\)',\$/\1/p" "$src/src/limits.ts" 2>/dev/null)
  expect "the image these checks use is the runner's Node 24 image (codeqlick-runner/src/limits.ts)" "${want24:-none}" "$NODE_IMAGE"
  mine=$(cd "$src" && for f in src/*.ts package.json; do case $f in *.test.ts) ;; *) sha256sum "$f" ;; esac; done | sort | tr '\n' ';')
  theirs=$(gssh "cd /opt/codeqlick-runner && sha256sum src/*.ts package.json" 2>/dev/null | sort | tr '\n' ';')
  if [ -n "$mine" ] && [ "$mine" = "$theirs" ]; then
    pass "the runner's program in the guest is this checkout's ($(printf '%s' "$mine" | tr -cd ';' | wc -c) files, the same SHA-256)"
  else
    fail "the runner's program in the guest is this checkout's" "the guest has $(printf '%s' "$theirs" | tr -cd ';' | wc -c) files against $(printf '%s' "$mine" | tr -cd ';' | wc -c) here, or one differs"
  fi
  expect "the guest has no other file of the program" "$(printf '%s' "$mine" | tr -cd ';' | wc -c)" \
    "$(gssh "find /opt/codeqlick-runner -type f | wc -l" 2>/dev/null | head -c 20)"
  expect "no token of the runner is anywhere on this server (it is made in the guest and stays there)" "" \
    "$(grep -rlIE 'cqr_[0-9a-f]{32}' /var/lib/codeqlick-apps /etc/codeqlick-apps 2>/dev/null | head -n 3 | tr '\n' ' ')"
}

section_runner_vm() {
  echo "-- Inside the guest: the apps' machine's own check (a few minutes; nothing is printed until it ends)"
  if [ "${GUEST_UP:-0}" != 1 ]; then
    fail "the check inside the guest" "the guest does not answer"
    return 0
  fi
  runner_program_here
  rc=0
  tar -C "$HERE/../runner" -cf - check-runner.sh check-lib.sh |
    gssh_for 1200 "d=\$(mktemp -d /var/tmp/cqchk-runner.XXXXXX) && trap 'rm -rf \"\$d\"' EXIT && tar -C \"\$d\" -xf - && CQ_CHECK_ALLOW_API_CA=${CQ_CHECK_ALLOW_API_CA:-0} CQ_CHECK_IMAGE=$NODE_IMAGE sh \"\$d/check-runner.sh\" --vm" \
      >"$WORK/runner-vm.raw" 2>"$WORK/runner-vm.err" || rc=$?
  # What came is bounded (GUEST_OUT_CAP each, by gssh_for); more than that is a failure in itself.
  rawsz=$(wc -c <"$WORK/runner-vm.raw")
  errsz=$(wc -c <"$WORK/runner-vm.err")
  [ "$errsz" -le "$rawsz" ] || rawsz=$errsz
  cat "$WORK/runner-vm.raw" "$WORK/runner-vm.err" | tr -cd '[:print:]\n' >"$WORK/runner-vm.out"
  rm -f "$WORK/runner-vm.raw" "$WORK/runner-vm.err"
  p=$(grep -c '^PASS  ' "$WORK/runner-vm.out" || true)
  f=$(grep -c '^FAIL' "$WORK/runner-vm.out" || true)
  # Its lines are shown, prefixed, but are not the host's own results: a guest that were hostile
  # could print any PASS. This part proves the machine's configuration; the isolation from a
  # hostile guest is proven by the host's checks above, which do not take the guest's word.
  sed 's/^/guest| /' "$WORK/runner-vm.out" | head -c 100000
  if [ "$rawsz" -ge "$GUEST_OUT_CAP" ]; then
    fail "the check inside the guest" "it printed $GUEST_OUT_CAP bytes or more (the cap), which a check of this size never does"
  elif [ "$rc" != 0 ] && [ "$f" = 0 ]; then
    fail "the check inside the guest" "it ended with status $rc and printed no FAIL line: it did not finish"
  elif [ "$rc" = 0 ] && [ "$p" -lt 35 ]; then
    fail "the check inside the guest" "it ended well but only $p lines passed (at least 35 were expected)"
  elif [ "$f" = 0 ]; then
    pass "the guest reports $p passed, 0 failed (its own configuration: a hostile guest could print anything, so this is not proof of isolation)"
  fi
  # Each of its failures counts as a failure here.
  if [ "$f" -gt 0 ]; then
    grep '^FAIL' "$WORK/runner-vm.out" | head -n 50 >"$WORK/guest-fails"
    while IFS= read -r line; do fail "inside the guest: ${line#FAIL  }"; done <"$WORK/guest-fails"
    rm -f "$WORK/guest-fails"
  fi
}

skipped_guest() { echo "SKIP  the check inside the guest was not run (--skip-guest-config)"; }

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

# ---------------------------------------------------------------- the guest at full load
# free_mib: the host's available memory; load_x10: its one-minute load times ten (integers only).
free_mib() { awk '/^MemAvailable:/ { print int($2 / 1024) }' /proc/meminfo; }
load_x10() { awk '{ printf "%d", $1 * 10 }' /proc/loadavg; }
latency() { python3 -I - "$LOAD_PORT" 100 <"$WORK/lat.py" 2>/dev/null || echo "0 0"; }

# A port of the server's own address is free for the connection-cap test only when nothing listens
# on it and nothing redirects it (Docker publishes some through its nat table, with no process of
# its own to see): the load must never reach a site or a database.
port_taken() {
  ss -H -ltn "sport = :$1" 2>/dev/null | grep -q . && return 0
  iptables -w -t nat -S 2>/dev/null | grep -qE -- "--dport $1( |$)" && return 0
  return 1
}

# The file the host's disk is timed with is in a folder only root enters, made for the run (a fixed
# name in /var/tmp could be a link someone else planted), and written without following links.
disk_ms() { python3 -I - "$DISK_DIR/probe" <"$WORK/disklat.py" 2>/dev/null || echo 99999; }

# The load's name is never written whole in the commands sent to the guest: `pkill -f` and `pgrep -f`
# match the command line of the shell that runs them, and would end or count that shell itself.
guest_stop_load() {
  # shellcheck disable=SC2016 # the guest's shell expands them
  gssh 'p=cqchk-stres; pkill -f "${p}[s]"; sleep 1; pkill -9 -f "${p}[s]"; rm -f "/var/tmp/${p}s"' >/dev/null 2>&1 || true
}
guest_load_left() {
  # shellcheck disable=SC2016 # the guest's shell expands them
  gssh 'p=cqchk-stres; pgrep -f "${p}[s]" | wc -l; [ -e "/var/tmp/${p}s" ] && echo 1 || echo 0' 2>/dev/null | tr '\n' ' '
}

section_load() {
  echo "-- The guest at full load: memory, CPU, a modest disk write and connections for about 30 seconds"
  if [ "${GUEST_UP:-0}" != 1 ]; then fail "the load test" "the guest does not answer"; return 0; fi
  ncpu=$(nproc)
  abort_mib=${CQ_LOAD_ABORT_BELOW_MIB:-2048}
  max_disk_ms=${CQ_LOAD_MAX_DISK_MS:-1000}
  # The checks before this one leave a load of their own behind, and the figure is an average that
  # takes a minute or two to come down: wait for it, with the same limit, before giving up.
  waited=0
  while [ "$(load_x10)" -gt "$((ncpu * 5))" ] && [ "$waited" -lt 300 ]; do
    [ "$waited" -gt 0 ] || echo "      the host's load is $(cut -d' ' -f1 /proc/loadavg), above half its $ncpu cores: waiting for it to come down (5 minutes at most)"
    sleep 5
    waited=$((waited + 5))
  done
  if [ "$(load_x10)" -gt "$((ncpu * 5))" ]; then fail "the load test" "not run: after $waited seconds the host's load ($(cut -d' ' -f1 /proc/loadavg)) is still above half its $ncpu cores"; return 0; fi
  # Read after the wait: what was free five minutes ago says nothing about now.
  avail=$(free_mib)
  if [ "$avail" -lt 2048 ]; then fail "the load test" "not run: the host has $avail MiB of memory available, below the 2048 it needs as a safety margin"; return 0; fi
  PUB=$(public_address)
  port=''
  for p in 5432 443; do
    if port_taken "$p"; then :; elif [ -z "$port" ]; then port=$p; fi
  done
  cap=$(sed -n "s/.*add @srv_$NAME { ip saddr ct count over \([0-9]*\) }.*/\1/p" /etc/codeqlick-apps/apps.nft 2>/dev/null | head -n 1)
  target=-
  conns=0
  if [ -n "$PUB" ] && [ -n "$port" ] && [ -n "$cap" ]; then
    python3 -I - "$PUB:$port" <"$WORK/hold.py" >"$WORK/hold.out" 2>&1 &
    PIDS="$PIDS $!"
    i=0
    while ! grep -qx ready "$WORK/hold.out" 2>/dev/null; do
      i=$((i + 1))
      [ "$i" -lt 50 ] || break
      sleep 0.1
    done
    target=$PUB:$port
    conns=$((cap + 60))
  fi
  listen_bg lat - "127.0.0.1:$LOAD_PORT" || { fail "the load test" "could not start its listener"; return 0; }
  base=$(latency)
  DISK_DIR=$(mktemp -d /var/tmp/.cqchk-disk.XXXXXX)
  disk0=$(disk_ms)
  guest_mem=$(gssh "free -m | awk '/^Mem:/ { print \$7 }'" 2>/dev/null || echo 0)
  use=$((guest_mem - 400))
  [ "$use" -gt 256 ] || use=256
  before_conns=$(counter in-conns)
  qcg=/sys/fs/cgroup$(systemctl show "$UNIT" -p ControlGroup --value 2>/dev/null || true)
  cpu0=$(awk '/^usage_usec/ { print $2 }' "$qcg/cpu.stat" 2>/dev/null || echo 0)
  t_start=$(date +%s)
  gssh "timeout 50 python3 -I - 30 $use $conns $target cqchk-stress" <"$WORK/stress.py" >"$WORK/stress.out" 2>"$WORK/stress.err" &
  STRESS_PID=$!
  sleep 6
  worst=0
  worst_disk=$disk0
  min_avail=$avail
  aborted=''
  stop_at=$(($(date +%s) + 24))
  while [ "$(date +%s)" -lt "$stop_at" ]; do
    a=$(free_mib)
    [ "$a" -ge "$min_avail" ] || min_avail=$a
    if [ "$a" -lt "$abort_mib" ]; then aborted="the host's available memory fell to $a MiB"; break; fi
    if [ "$(load_x10)" -gt "$((ncpu * 15))" ]; then aborted="the host's load rose above $((ncpu * 3 / 2)) ($(cut -d' ' -f1 /proc/loadavg))"; break; fi
    d=$(disk_ms)
    if awk -v d="$d" -v w="$worst_disk" 'BEGIN { exit !(d > w) }'; then worst_disk=$d; fi
    if awk -v d="$d" -v m="$max_disk_ms" 'BEGIN { exit !(d > m) }'; then aborted="the host's disk took $d ms for a small synced write (the limit is $max_disk_ms)"; break; fi
    l=$(latency)
    med=${l% *}
    if awk -v m="$med" -v w="$worst" 'BEGIN { exit !(m > w) }'; then worst=$med; fi
    sleep 1
  done
  if [ -n "$aborted" ]; then
    kill "$STRESS_PID" 2>/dev/null || true
    guest_stop_load
    STRESS_PID=''
    fail "the load test" "stopped at once: $aborted"
    left=$(guest_load_left)
    i=0
    while [ "$left" != "0 0 " ] && [ "$i" -lt 5 ]; do
      i=$((i + 1))
      sleep 2
      guest_stop_load
      left=$(guest_load_left)
    done
    if [ "$left" = "0 0 " ]; then
      pass "after the stop no load is left in the guest (no process, no file)"
    else
      # shellcheck disable=SC2016 # the guest's shell expands it
      says=$(gssh 'p=cqchk-stres; ps -eo pid,ppid,stat,args | grep "${p}[s]"' 2>&1 | gtext 300 | tr '\n' '|')
      fail "after the stop no load is left in the guest" "processes and files left: $left; the guest says: $says"
    fi
    return 0
  fi
  cpu1=$(awk '/^usage_usec/ { print $2 }' "$qcg/cpu.stat" 2>/dev/null || echo 0)
  t_end=$(date +%s)
  wait "$STRESS_PID" 2>/dev/null || true
  STRESS_PID=''
  used=$(awk -v a="$cpu0" -v b="$cpu1" -v t="$((t_end - t_start))" 'BEGIN { if (t < 1) t = 1; printf "%.1f", (b - a) / (t * 1000000) }')
  if awk -v u="$used" -v c="$CPUS" 'BEGIN { exit !(u >= 1.0 && u <= c + 0.3) }'; then
    pass "the guest's CPU load ran and stayed within its share: its machine used $used cores of the $CPUS it is allowed, over $((t_end - t_start)) seconds"
  else
    fail "the guest's CPU load" "its machine used $used cores over $((t_end - t_start)) seconds (wanted from 1.0 to $CPUS)"
  fi
  gssh 'rm -f /var/tmp/cqchk-stress' >/dev/null 2>&1 || true
  line=$(grep '^connected' "$WORK/stress.out" | gtext 80 || true)
  base_med=${base% *}
  if awk -v w="$worst" -v b="$base_med" 'BEGIN { exit !(w <= 5 * b + 2) }'; then
    pass "a listener on the host answers in ${worst} ms (median of 100 connections) while the guest fills its memory, CPU, disk and connections, against ${base_med} ms when it is idle; the host's memory available never fell below $min_avail MiB; its disk's slowest small synced write was ${worst_disk} ms (${disk0} ms before)"
  else
    fail "the host's own listener while the guest is at full load" "median ${worst} ms against ${base_med} ms idle (more than 5 times and 2 ms)"
  fi
  case "$line" in
    "connected "*) pass "the guest's own report: $line" ;;
    *) fail "the guest's load ran" "its report: '${line:-nothing}'; its errors: '$(gtext 200 <"$WORK/stress.err" | tr '\n' ' ')'" ;;
  esac
  if [ "$target" = - ]; then
    printf 'SKIP  the connection cap was not tried here: ports 443 and 5432 of the server'"'"'s address are both in use or redirected, and the load never goes near a site or a database (CI tries it where they are free)\n'
  else
    held=$(awk '/^held/ { if ($2 > m) m = $2 } END { print m + 0 }' "$WORK/hold.out")
    now_conns=$(counter in-conns)
    if [ "$held" -le "$((cap + 5))" ] && [ "$held" -ge "$((cap - 20))" ] && [ "$now_conns" -gt "$before_conns" ]; then
      pass "the connection cap: the host's listener held at most $held connections of the $((cap + 60)) the guest tried (the cap is $cap); the rule 'in-conns' counted $((now_conns - before_conns))"
    else
      fail "the connection cap" "the listener held $held connections (wanted about $cap, not more than $((cap + 5))); the rule 'in-conns' counted $((now_conns - before_conns))"
    fi
  fi
  expect "the machine is still running after the load" active "$(systemctl is-active "$UNIT" 2>/dev/null || true)"
  if [ "$(gssh echo up 2>/dev/null || true)" = up ]; then pass "the guest still answers on SSH after the load"; else fail "the guest still answers on SSH after the load"; fi
  stop_listeners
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
# What the check makes must not collide with anything of this server's (a killed run's leftovers are ours).
busy=$({ ip -4 route show; ip -4 -o addr show; } 2>/dev/null | grep -E '10\.254\.254\.|172\.31\.254\.|192\.168\.254\.|100\.64\.254\.|169\.254\.254\.|198\.18\.254\.|192\.0\.0\.9|198\.51\.100\.7' | grep -v "$NS-h" || true)
if [ -n "$busy" ]; then
  echo "Addresses the check uses are already in use on this server; it will not touch them:" >&2
  echo "$busy" >&2
  exit 2
fi
listen_bg early - "127.0.0.1:$LOOP_PORT" || { echo "Could not start a listener on 127.0.0.1:$LOOP_PORT (is the port taken?)." >&2; exit 2; }
section_host
stop_listeners
section_guest
[ -z "${CQ_CHECK_PUB:-}" ] || echo "Public address used: $CQ_CHECK_PUB (CQ_CHECK_PUB, instead of this server's own)"
section_network "now"
section_apps_network "now"
if [ "$SKIPGUEST" = 1 ]; then skipped_guest; else section_runner_vm; fi
[ "$QUICK" = 1 ] || section_speed
[ "$LOAD" = 0 ] || section_load

if [ "$RESTART" = 1 ]; then
  echo "-- Restarting the machine"
  systemctl restart "$UNIT"
  gssh_reset
  if wait_guest 600; then pass "the machine came back and answers on SSH"; else fail "the machine came back" "no SSH answer in 10 minutes"; fi
  GUEST_UP=1
  listen_bg early - "127.0.0.1:$LOOP_PORT" || true
  section_host
  stop_listeners
  section_network "after the restart"
  section_apps_network "after the restart"
  if [ "$SKIPGUEST" = 1 ]; then skipped_guest; else section_runner_vm; fi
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

finish 60
