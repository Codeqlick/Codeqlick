#!/bin/sh
# The role `apps` of the production playbook on a throwaway Ubuntu machine with /dev/kvm
# (architecture 8.5 and 8.6, part 4): run as root by .github/workflows/apps.yml, from the checkout.
# It creates the machine for real (a virtual machine inside this one), so never run it on a machine
# you care about. Docker must be installed and running, as on GitHub's Ubuntu runners.
#
# What it shows: that check mode and a run without apps_state change nothing, that each refusal
# refuses, that an install works, that a second run changes nothing, that the check passes and that
# a deliberately broken rule or a deleted jump makes it fail, and that removing the machine leaves
# the same firewall, sysctls, users, units and files as before, with another project's container
# still running.
set -eu

HERE=$(cd "$(dirname "$0")" && pwd)
SRC=$(cd "$HERE/../../.." && pwd)
LOGS=${TEST_LOGS:-/tmp/cq-apps-test}
run() { sh "$SRC/deploy/production/run.sh" --tags apps "$@"; }
BUSYBOX=busybox:1.37.0@sha256:5b0da975d434fb4475a57a353c505122dffbe8b066b7414a3a4391e20bc41028

[ "$(id -u)" -eq 0 ] || { echo "Run it as root." >&2; exit 1; }
[ ! -e /etc/codeqlick-runner ] || { echo "This looks like the apps' machine." >&2; exit 1; }
[ -c /dev/kvm ] || { echo "No /dev/kvm: this test needs hardware virtualisation." >&2; exit 1; }
rm -rf "$LOGS"
mkdir -p "$LOGS"

say() { printf '\n=== %s\n' "$*"; }
fail() { printf 'FAIL: %s\n' "$*" >&2; exit 1; }
must_fail() {
  if "$@" >"$LOGS/last.log" 2>&1; then
    cat "$LOGS/last.log" >&2
    fail "it should have failed: $*"
  fi
}
same() { cmp -s "$1" "$2" || { diff "$1" "$2" | head -n 60 >&2 || true; fail "$3"; }; }

# A smaller machine than production's (the runners have 16 GB of memory and less disk), the same
# in every other way. The refusals' thresholds are the production ones except the disk's.
MEMORY_MIB=${APPS_TEST_MEMORY_MIB:-4096}
cat >"$LOGS/vars.json" <<JSON
{"apps_machines": [{"name": "owner", "index": 0, "memory_mib": $MEMORY_MIB, "cpus": 2, "disk_gb": 20}],
 "apps_min_disk_left_gb": 5}
JSON

# --- what the machine looks like, to compare before and after -----------------------------------
snapshot() { # DIR
  d=$1
  mkdir -p "$d"
  iptables-save 2>/dev/null | grep -v '^#' | grep -v '^:' >"$d/iptables-save"
  iptables -w -S DOCKER-USER >"$d/docker-user" 2>&1 || true
  nft -s list ruleset >"$d/nft" 2>&1 || true
  sysctl -a 2>/dev/null | grep -E '^(net|vm\.(swappiness|overcommit)|kernel\.(unprivileged|yama|randomize))' |
    grep -vE 'nf_conntrack_count|nf_conntrack_buckets|\.random\.|entropy|neigh/|\.docker0\.|\.veth|\.br-|\.cq-' | sort >"$d/sysctl"
  getent passwd | sort >"$d/passwd"
  getent group | sort >"$d/group"
  systemctl list-unit-files --no-legend 2>/dev/null | awk '{ print $1, $2 }' | sort >"$d/unit-files"
  find /etc/systemd /usr/local /etc/codeqlick-apps /var/lib/codeqlick-apps /run/codeqlick-apps.lock \
    -xdev 2>/dev/null | sort >"$d/files"
  find /etc/sudoers.d /etc/sysctl.d /etc/modules-load.d /etc/udev /etc/cron.d /etc/apparmor.d /etc/nftables.conf /etc/docker /etc/ssh \
    -xdev -type f 2>/dev/null | sort | xargs sha256sum >"$d/etc-sums" 2>/dev/null || true
  ip -o link show | awk '{ print $2 }' | sed 's/@.*//' | grep -v -E '^(veth|vet)' | sort >"$d/links"
  ip -4 route show | grep -v -E 'veth' | sort >"$d/routes"
  docker ps --format '{{.ID}} {{.Names}} {{.Status}}' | sed 's/ Up .*/ Up/' | sort >"$d/containers"
  docker network ls --format '{{.Name}}' | sort >"$d/networks"
  pgrep -a -f 'qemu-system|cq-vm' | sed 's/^[0-9]* //' | sort -u >"$d/processes" || true
}
nothing_changed() { # LABEL
  snapshot "$LOGS/now"
  for b in "$LOGS"/before/*; do
    f=$(basename "$b")
    same "$b" "$LOGS/now/$f" "$1: $f is not what it was before"
  done
  echo "ok: $1: the firewall, sysctls, users, units, files, links, routes and containers are as before"
}

# --- the machine --------------------------------------------------------------------------------
say "The machine: what the playbook needs"
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
# The packages the role installs and leaves (it never removes them): installed first, so that the
# comparison is of what the role itself made. python3-apt is what Ansible's apt module needs.
apt-get install -y -qq python3-apt qemu-system-x86 qemu-utils xorriso iproute2 iptables nftables \
  openssh-client util-linux ca-certificates >/dev/null
systemctl is-active --quiet docker || fail "Docker is not running here"
getent group kvm >/dev/null || fail "no group kvm"
# The runners' /dev/kvm is for the group kvm already; if it is not, this makes it so.
chgrp kvm /dev/kvm && chmod 0660 /dev/kvm
[ -e "$SRC/.env" ] || : >"$SRC/.env"
mkdir -p /srv/cq-check-marker
# Another project on the same server: a container with a published port, which must not notice.
docker rm -f cq-other-project >/dev/null 2>&1 || true
docker pull -q "$BUSYBOX" >/dev/null
docker run -d --name cq-other-project -p 127.0.0.1:18080:9000 "$BUSYBOX" nc -lk -p 9000 -e true >/dev/null
sleep 2
other_before=$(docker inspect -f '{{.Id}} {{.State.StartedAt}}' cq-other-project)
python3 -c 'import socket; s = socket.create_connection(("127.0.0.1", 18080), 3); s.close()'

# What the server has at its public address: Nginx on 443 and Cloud's databases on 5432. Here they
# are stand-ins that accept and close, unless something already listens there.
python3 -I -c '
import selectors, socket
sel = selectors.DefaultSelector()
for port in (443, 5432):
    s = socket.socket()
    s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    try:
        s.bind(("0.0.0.0", port))
    except OSError:
        continue
    s.listen(16)
    sel.register(s, selectors.EVENT_READ)
while True:
    for key, _ in sel.select(timeout=1):
        conn, _ = key.fileobj.accept()
        conn.close()
' >/dev/null 2>&1 &
listeners=$!
trap 'kill $listeners 2>/dev/null || true' EXIT
sleep 1

say "The machine before anything"
snapshot "$LOGS/before"
test -s "$LOGS/before/iptables-save"
test -s "$LOGS/before/nft"

say "Without apps_state nothing happens, and check mode changes nothing"
run >"$LOGS/nothing.log" 2>&1 || { tail -n 40 "$LOGS/nothing.log"; fail "a run without apps_state failed"; }
grep -Eq 'ok=[0-9]+ +changed=0 +unreachable=0 +failed=0' "$LOGS/nothing.log" || fail "a run without apps_state changed something"
nothing_changed "a run without apps_state"
run -e apps_state=present -e "@$LOGS/vars.json" --check --diff >"$LOGS/check1.log" 2>&1 || { tail -n 60 "$LOGS/check1.log"; fail "check mode failed"; }
nothing_changed "check mode"
run -e apps_state=absent --check --diff >"$LOGS/check0.log" 2>&1 || { tail -n 40 "$LOGS/check0.log"; fail "check mode of the removal failed"; }
nothing_changed "check mode of the removal"
must_fail run -e apps_state=maybe
must_fail run -e apps_state=present -e '{"apps_machines": [{"name": "Owner", "index": 0, "memory_mib": 4096, "cpus": 2, "disk_gb": 20}]}'
must_fail run -e apps_state=present -e '{"apps_machines": [{"name": "a", "index": 0, "memory_mib": 4096, "cpus": 2, "disk_gb": 20}, {"name": "b", "index": 0, "memory_mib": 4096, "cpus": 2, "disk_gb": 20}]}'

say "Each refusal refuses, and leaves everything as it was"
must_fail run -e apps_state=present -e "@$LOGS/vars.json" -e apps_min_mem_available_mib=9999999
grep -q 'Refused' "$LOGS/last.log" || fail "the memory refusal didn't say so"
nothing_changed "the memory refusal"
must_fail run -e apps_state=present -e "@$LOGS/vars.json" -e apps_min_disk_left_gb=99999
grep -q 'Refused' "$LOGS/last.log" || fail "the disk refusal didn't say so"
nothing_changed "the disk refusal"
ip addr add 198.18.77.1/32 dev lo
must_fail run -e apps_state=present -e "@$LOGS/vars.json"
grep -q 'Refused' "$LOGS/last.log" || fail "the range refusal didn't say so"
ip addr del 198.18.77.1/32 dev lo
nothing_changed "the range refusal"
printf '#!/bin/sh\necho "set_real_ip_from 198.18.0.0/15;"\n' >/usr/local/bin/nginx
chmod 0755 /usr/local/bin/nginx
must_fail run -e apps_state=present -e "@$LOGS/vars.json"
grep -q 'Refused' "$LOGS/last.log" || fail "the Nginx refusal didn't say so"
rm -f /usr/local/bin/nginx
snapshot "$LOGS/now"
same "$LOGS/before/files" "$LOGS/now/files" "the Nginx refusal left files"
mv /dev/kvm /dev/kvm.away
must_fail run -e apps_state=present -e "@$LOGS/vars.json"
mv /dev/kvm.away /dev/kvm
grep -q 'Refused' "$LOGS/last.log" || fail "the /dev/kvm refusal didn't say so"
nothing_changed "the refusals"

say "Install (a first boot, then Docker and gVisor inside: about ten minutes)"
run -e apps_state=present -e "@$LOGS/vars.json" >"$LOGS/install.log" 2>&1 || { tail -n 80 "$LOGS/install.log"; fail "the install failed"; }
grep -Eq 'failed=0' "$LOGS/install.log" || fail "the install reported a failure"
systemctl is-active --quiet codeqlick-apps-vm@owner || fail "the machine is not running"
systemctl is-enabled --quiet codeqlick-apps-vm@owner || fail "the machine does not start at boot"
tail -n 12 "$LOGS/install.log"

say "A second run changes nothing"
run -e apps_state=present -e "@$LOGS/vars.json" >"$LOGS/second.log" 2>&1 || { tail -n 60 "$LOGS/second.log"; fail "the second run failed"; }
grep -Eq 'ok=[0-9]+ +changed=0 +unreachable=0 +failed=0' "$LOGS/second.log" || { grep -E 'changed:|^TASK' "$LOGS/second.log" | grep -B1 'changed:' | head -n 40; fail "the second run changed something"; }
run -e apps_state=present -e "@$LOGS/vars.json" --check --diff >"$LOGS/second-check.log" 2>&1 || fail "check mode of the second run failed"
grep -Eq 'ok=[0-9]+ +changed=0 +unreachable=0 +failed=0' "$LOGS/second-check.log" || { grep -B2 -A8 'changed:' "$LOGS/second-check.log" | head -n 60; fail "check mode of the second run would change something"; }

say "The check passes (also after a restart of the machine and after deleting our rules)"
sh "$SRC/deploy/production/check-apps.sh" --with-restart --with-table-delete | tee "$LOGS/check.log"
grep -q '^FAIL' "$LOGS/check.log" && fail "the check printed a FAIL"
other_now=$(docker inspect -f '{{.Id}} {{.State.StartedAt}}' cq-other-project)
[ "$other_now" = "$other_before" ] || fail "the other project's container was restarted"
python3 -c 'import socket; s = socket.create_connection(("127.0.0.1", 18080), 3); s.close()' || fail "the other project's container stopped answering"

say "A deliberately broken rule: the check must catch it"
systemctl stop codeqlick-apps-guard.timer
# One layer broken (our table accepts a private range): Docker's chain still drops it, so the guest
# still can't reach it, but the rules are no longer the ones the playbook wrote.
nft insert rule inet codeqlick_apps forward iifname cq-apps0 ip daddr 10.254.254.2 accept
if sh "$SRC/deploy/production/check-apps.sh" --quick >"$LOGS/broken1.log" 2>&1; then cat "$LOGS/broken1.log"; fail "the check passed with a rule added to our table"; fi
grep -q '^FAIL  the loaded rules are the ones the playbook wrote' "$LOGS/broken1.log" || { cat "$LOGS/broken1.log"; fail "the check failed, but not on the changed rules"; }
echo "ok: a rule added to our table is caught"
# Both layers broken: the guest reaches the private range, and the check says so.
iptables -w -I CQ-APPS-FWD 1 -i cq-apps0 -j ACCEPT
if sh "$SRC/deploy/production/check-apps.sh" --quick >"$LOGS/broken2.log" 2>&1; then cat "$LOGS/broken2.log"; fail "the check passed with a private range open"; fi
grep -q '^FAIL  private range, 10.254.254.2' "$LOGS/broken2.log" || { cat "$LOGS/broken2.log"; fail "the check failed, but not on the private range that was opened"; }
echo "ok: an opened private range is caught"
/usr/local/sbin/codeqlick-apps fw >/dev/null
iptables -w -D DOCKER-USER -j CQ-APPS-FWD
if sh "$SRC/deploy/production/check-apps.sh" --quick >"$LOGS/broken3.log" 2>&1; then cat "$LOGS/broken3.log"; fail "the check passed without the jump in DOCKER-USER"; fi
grep -q '^FAIL  DOCKER-USER jumps first' "$LOGS/broken3.log" || { cat "$LOGS/broken3.log"; fail "the check failed, but not on the missing jump"; }
echo "ok: the missing jump is caught"
/usr/local/sbin/codeqlick-apps fw >/dev/null
systemctl start codeqlick-apps-guard.timer
sh "$SRC/deploy/production/check-apps.sh" --quick >"$LOGS/fixed.log" 2>&1 || { cat "$LOGS/fixed.log"; fail "the check fails after the rules were put back"; }
echo "ok: with the rules back the check passes"

say "Remove it: everything the role made goes, the packages stay"
run -e apps_state=absent >"$LOGS/remove.log" 2>&1 || { tail -n 60 "$LOGS/remove.log"; fail "the removal failed"; }
nothing_changed "the removal"
run -e apps_state=absent >"$LOGS/remove2.log" 2>&1 || fail "the second removal failed"
grep -Eq 'ok=[0-9]+ +changed=0 +unreachable=0 +failed=0' "$LOGS/remove2.log" || { grep -B2 -A8 'changed:' "$LOGS/remove2.log" | head -n 40; fail "the second removal changed something"; }
dpkg -s qemu-system-x86 >/dev/null 2>&1 || fail "the packages should stay"
other_end=$(docker inspect -f '{{.Id}} {{.State.StartedAt}}' cq-other-project)
[ "$other_end" = "$other_before" ] || fail "the other project's container was restarted"
docker rm -f cq-other-project >/dev/null

say "Install again after a removal (nothing is left that stops it)"
run -e apps_state=present -e "@$LOGS/vars.json" --check --diff >"$LOGS/check2.log" 2>&1 || fail "check mode after a removal failed"
echo
echo "ALL SCENARIOS PASSED"
