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
# A checkout of the version this one replaces (the workflow makes it): the machine is first made by
# that version, then brought up to date by this one, as the real server's will be.
BASE=${APPS_TEST_BASE:-}
run_base() { sh "$BASE/deploy/production/run.sh" --tags apps "$@"; }
guest_ssh() { ssh -F /dev/null -i /etc/codeqlick-apps/owner.key -o BatchMode=yes -o UserKnownHostsFile=/etc/codeqlick-apps/owner.known_hosts -o ConnectTimeout=10 root@198.18.0.2 "$@"; }
wait_ssh() { # SECONDS
  w=0
  until guest_ssh true >/dev/null 2>&1 || [ "$w" -ge "$1" ]; do w=$((w + 5)); sleep 5; done
  guest_ssh true >/dev/null 2>&1
}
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
# The server's public address. The runners' own is private (a range the guest's firewall drops first,
# which would leave the host's rule for that address untried), so then the machine is told another,
# a documentation address that no range of ours covers, held by a dummy interface of this test: the
# real server's is public, and this makes the lines of the check that need that exercised for real.
real_src=$(ip -4 -o route get 1.1.1.1 | sed -n 's/.* src \([^ ]*\).*/\1/p')
PUBVAR=''
if python3 -I -c 'import ipaddress, sys; sys.exit(0 if ipaddress.ip_address(sys.argv[1]).is_global else 1)' "$real_src"; then
  echo "The server's address ($real_src) is public: used as it is."
else
  ip link del cqpub0 2>/dev/null || true
  ip link add cqpub0 type dummy
  ip addr add 203.0.113.10/32 dev cqpub0
  ip link set cqpub0 up
  PUBVAR=', "apps_public_ip": "203.0.113.10"'
  CQ_CHECK_PUB=203.0.113.10
  export CQ_CHECK_PUB
  echo "The server's address ($real_src) is private: 203.0.113.10 on a dummy interface stands in for the public one."
fi
# The API the runner in the machine calls is a stand-in at this address, over HTTPS with a certificate
# of its own (it trusts no token, so the runner stays "not trusted yet", a normal state), so that this
# test depends on no server of ours. apps-runner.sh proves what a trusted runner does.
PUBADDR=${CQ_CHECK_PUB:-$real_src}
mkdir -p "$LOGS/standin"
openssl req -x509 -newkey rsa:2048 -nodes -keyout "$LOGS/standin/key.pem" -out "$LOGS/standin/cert.pem" -days 2 -subj /CN=standin \
  -addext "subjectAltName=IP:$PUBADDR" -addext basicConstraints=critical,CA:TRUE >/dev/null 2>&1
chmod 600 "$LOGS/standin/key.pem"
CQ_CHECK_ALLOW_API_CA=1
export CQ_CHECK_ALLOW_API_CA
PUBVAR="$PUBVAR, \"apps_runner_api_url\": \"https://$PUBADDR/v1\", \"apps_runner_api_ca_src\": \"$LOGS/standin/cert.pem\""
cat >"$LOGS/vars.json" <<JSON
{"apps_machines": [{"name": "owner", "index": 0, "memory_mib": $MEMORY_MIB, "cpus": 2, "disk_gb": 30, "apps_gb": 10}],
 "apps_min_disk_left_gb": 5$PUBVAR}
JSON
cat >"$LOGS/vars-gb.json" <<JSON
{"apps_machines": [{"name": "owner", "index": 0, "memory_mib": $MEMORY_MIB, "cpus": 2, "disk_gb": 30, "apps_gb": 11}],
 "apps_min_disk_left_gb": 5$PUBVAR}
JSON

# --- what the machine looks like, to compare before and after -----------------------------------
snapshot() { # DIR
  d=$1
  mkdir -p "$d"
  iptables-save 2>/dev/null | grep -v '^#' | grep -v '^:' >"$d/iptables-save"
  iptables -w -S DOCKER-USER >"$d/docker-user" 2>&1 || true
  nft -s list ruleset >"$d/nft" 2>&1 || true
  sysctl -a 2>/dev/null | grep -E '^(net|vm\.(swappiness|overcommit)|kernel\.(unprivileged|yama|randomize))' |
    grep -vE 'nf_conntrack_count|nf_conntrack_buckets|tcp_available_|\.random\.|entropy|neigh/|\.docker0\.|\.veth|\.br-|\.cq-' | sort >"$d/sysctl"
  getent passwd | sort >"$d/passwd"
  getent group | sort >"$d/group"
  # Transient units (a scope the runner's log collection makes at any moment) are not files of the server.
  systemctl list-unit-files --no-legend 2>/dev/null | awk '$2 != "transient" { print $1, $2 }' | sort >"$d/unit-files"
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
docker run -d --restart unless-stopped --name cq-other-project -p 127.0.0.1:18080:9000 "$BUSYBOX" nc -lk -p 9000 -e true >/dev/null
sleep 2
other_before=$(docker inspect -f '{{.Id}} {{.State.StartedAt}}' cq-other-project)
python3 -c 'import socket; s = socket.create_connection(("127.0.0.1", 18080), 3); s.close()'
# Docker writes its own firewall tables again, in its own order, every time it starts, so the
# state compared at the end (after a scenario that restarts it) is the one after a start of it.
systemctl restart docker
i=0
until docker info >/dev/null 2>&1 || [ "$i" -ge 60 ]; do i=$((i + 1)); sleep 1; done
i=0
until [ "$(docker inspect -f '{{.State.Running}}' cq-other-project 2>/dev/null || true)" = true ] || [ "$i" -ge 30 ]; do i=$((i + 1)); sleep 1; done
sleep 5
other_before=$(docker inspect -f '{{.Id}} {{.State.StartedAt}}' cq-other-project)
python3 -c 'import socket; s = socket.create_connection(("127.0.0.1", 18080), 3); s.close()'

# What the server has at its public address: Nginx on 443. Here it is the stand-in API (it accepts the
# connection, which is all the checks of the network need of it). Port 5432 stays free: the check's load test
# opens its own listener there to try the cap on connections.
node "$HERE/standin-api.mjs" "$LOGS/standin/cert.pem" "$LOGS/standin/key.pem" 0.0.0.0 "$LOGS/standin" >"$LOGS/standin.log" 2>&1 &
listeners=$!
trap 'kill $listeners 2>/dev/null || true; ip link del cqpub0 2>/dev/null || true' EXIT
sleep 1
cat "$LOGS/standin.log"
ss -ltn | grep -E ':(443|5432) ' || true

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
printf '#!/bin/sh\necho "nginx: configuration file test failed" >&2\nexit 1\n' >/usr/local/bin/nginx
must_fail run -e apps_state=present -e "@$LOGS/vars.json"
grep -q 'nginx -T failed' "$LOGS/last.log" || fail "an Nginx that cannot print its configuration was not refused"
rm -f /usr/local/bin/nginx
snapshot "$LOGS/now"
same "$LOGS/before/files" "$LOGS/now/files" "the Nginx refusal left files"
mv /dev/kvm /dev/kvm.away
must_fail run -e apps_state=present -e "@$LOGS/vars.json"
mv /dev/kvm.away /dev/kvm
grep -q 'Refused' "$LOGS/last.log" || fail "the /dev/kvm refusal didn't say so"
nothing_changed "the refusals"

say "Install (a first boot, then Docker and gVisor inside: about ten minutes)"
DISK=/var/lib/codeqlick-apps/vm/owner/disk.qcow2
if [ -n "$BASE" ] && [ -d "$BASE/deploy/production" ]; then
  echo "The machine is made by the previous version first, then brought up to date by this one."
  [ -e "$BASE/.env" ] || : >"$BASE/.env"
  run_base -e apps_state=present -e "@$LOGS/vars.json" >"$LOGS/install-base.log" 2>&1 || { tail -n 80 "$LOGS/install-base.log"; fail "the previous version's install failed"; }
  systemctl is-active --quiet codeqlick-apps-vm@owner || fail "the previous version's machine is not running"
  # Once the previous version has them too, the update has nothing new to bring: still run, said plainly.
  if guest_ssh 'systemctl is-active caddy' >/dev/null 2>&1 || guest_ssh 'mountpoint -q /var/lib/codeqlick-runner' >/dev/null 2>&1; then
    echo "note: the previous version's machine already has Caddy or the apps' disk, so this update brings nothing new to it"
  fi
  guest_ssh 'echo kept >/root/upgrade-marker'
  # The machine as the previous version left it, kept to start the second upgrade from a stopped one.
  systemctl stop codeqlick-apps-vm@owner
  cp --sparse=always "$DISK" "$LOGS/base-disk.qcow2"
  systemctl start codeqlick-apps-vm@owner
  wait_ssh 300 || fail "the machine did not answer after its copy was made"
  inode_before=$(stat -c %i "$DISK")
  boot_before=$(guest_ssh 'cat /proc/sys/kernel/random/boot_id')

  say "Brought up to date while it runs: Caddy and the disk with quotas come, nothing is recreated"
  # A stopped run of the update left an unfinished image: it must not count as used space, nor stay.
  guest_ssh 'fallocate -l 1G /var/lib/codeqlick-runner.img.new'
  run -e apps_state=present -e "@$LOGS/vars.json" >"$LOGS/upgrade-running.log" 2>&1 || { tail -n 80 "$LOGS/upgrade-running.log"; fail "the update of the running machine failed"; }
  grep -Eq 'failed=0' "$LOGS/upgrade-running.log" || fail "the update of the running machine reported a failure"
  [ "$(stat -c %i "$DISK")" = "$inode_before" ] || fail "the machine's disk was replaced"
  [ "$(guest_ssh 'cat /root/upgrade-marker')" = kept ] || fail "what the machine kept on its disk is gone"
  [ "$(guest_ssh 'cat /proc/sys/kernel/random/boot_id')" = "$boot_before" ] || fail "the machine was restarted by the update"
  [ "$(guest_ssh 'systemctl is-active caddy')" = active ] || fail "Caddy does not run in the machine after the update"
  guest_ssh 'findmnt -no OPTIONS /var/lib/codeqlick-runner' | grep -q prjquota || fail "the apps' disk is not mounted with project quotas after the update"
  systemctl is-active --quiet codeqlick-apps-vm@owner || fail "the machine is not running after the update"
  systemctl is-enabled --quiet codeqlick-apps-vm@owner || fail "the machine does not start at boot after the update"
  run -e apps_state=present -e "@$LOGS/vars.json" >"$LOGS/upgrade-running2.log" 2>&1 || { tail -n 60 "$LOGS/upgrade-running2.log"; fail "the second run after the update failed"; }
  grep -Eq 'ok=[0-9]+ +changed=0 +unreachable=0 +failed=0' "$LOGS/upgrade-running2.log" || { grep -E 'changed:|^TASK' "$LOGS/upgrade-running2.log" | grep -B1 'changed:' | head -n 40; fail "the second run after the update changed something"; }
  [ "$(guest_ssh 'ls /var/lib/codeqlick-runner.img.new 2>/dev/null | wc -l')" = 0 ] || fail "the unfinished image of a stopped run is still in the machine"
  echo "ok: a running machine is brought up to date without being recreated or restarted, and a second run changes nothing"
  # The whole check (its guest part too) after the update, as the owner will run it.
  sh "$SRC/deploy/production/check-apps.sh" --quick >"$LOGS/after-update.log" 2>&1 || { cat "$LOGS/after-update.log"; fail "the check fails after the update of the running machine"; }
  echo "ok: the whole check, the guest's part included, passes after the update"

  say "Brought up to date while it is stopped and disabled (what the owner did before running the update)"
  systemctl disable --now codeqlick-apps-vm@owner
  cp --sparse=always "$LOGS/base-disk.qcow2" "$DISK"
  [ "$(stat -c %i "$DISK")" = "$inode_before" ] || fail "the disk's file changed when the old state was put back"
  [ "$(systemctl is-active codeqlick-apps-vm@owner || true)" != active ] || fail "the machine is still running"
  [ "$(systemctl is-enabled codeqlick-apps-vm@owner 2>/dev/null || true)" = disabled ] || fail "the machine is not disabled"
  run -e apps_state=present -e "@$LOGS/vars.json" >"$LOGS/upgrade-stopped.log" 2>&1 || { tail -n 80 "$LOGS/upgrade-stopped.log"; fail "the update of the stopped machine failed"; }
  grep -Eq 'failed=0' "$LOGS/upgrade-stopped.log" || fail "the update of the stopped machine reported a failure"
  [ "$(stat -c %i "$DISK")" = "$inode_before" ] || fail "the machine's disk was replaced"
  systemctl is-active --quiet codeqlick-apps-vm@owner || fail "the machine is not running after the update"
  systemctl is-enabled --quiet codeqlick-apps-vm@owner || fail "the machine is not enabled after the update"
  [ "$(guest_ssh 'cat /root/upgrade-marker')" = kept ] || fail "what the machine kept on its disk is gone"
  [ "$(guest_ssh 'systemctl is-active caddy')" = active ] || fail "Caddy does not run in the machine after the update of the stopped one"
  guest_ssh 'findmnt -no OPTIONS /var/lib/codeqlick-runner' | grep -q prjquota || fail "the apps' disk is not mounted with project quotas after the update of the stopped one"
  run -e apps_state=present -e "@$LOGS/vars.json" >"$LOGS/upgrade-stopped2.log" 2>&1 || { tail -n 60 "$LOGS/upgrade-stopped2.log"; fail "the second run after the update of the stopped machine failed"; }
  grep -Eq 'ok=[0-9]+ +changed=0 +unreachable=0 +failed=0' "$LOGS/upgrade-stopped2.log" || { grep -E 'changed:|^TASK' "$LOGS/upgrade-stopped2.log" | grep -B1 'changed:' | head -n 40; fail "the second run after the update of the stopped machine changed something"; }
  rm -f "$LOGS/base-disk.qcow2"
  echo "ok: a stopped and disabled machine ends enabled, started and up to date, its disk the same, and a second run changes nothing"
else
  echo "No previous version to start from: the machine is made by this version."
  run -e apps_state=present -e "@$LOGS/vars.json" >"$LOGS/install.log" 2>&1 || { tail -n 80 "$LOGS/install.log"; fail "the install failed"; }
  grep -Eq 'failed=0' "$LOGS/install.log" || fail "the install reported a failure"
  tail -n 12 "$LOGS/install.log"
fi
systemctl is-active --quiet codeqlick-apps-vm@owner || fail "the machine is not running"
systemctl is-enabled --quiet codeqlick-apps-vm@owner || fail "the machine does not start at boot"
[ "$(guest_ssh 'systemctl is-active caddy')" = active ] || fail "Caddy does not run in the machine"

say "A second run changes nothing"
run -e apps_state=present -e "@$LOGS/vars.json" >"$LOGS/second.log" 2>&1 || { tail -n 60 "$LOGS/second.log"; fail "the second run failed"; }
grep -Eq 'ok=[0-9]+ +changed=0 +unreachable=0 +failed=0' "$LOGS/second.log" || { grep -E 'changed:|^TASK' "$LOGS/second.log" | grep -B1 'changed:' | head -n 40; fail "the second run changed something"; }
run -e apps_state=present -e "@$LOGS/vars.json" --check --diff >"$LOGS/second-check.log" 2>&1 || fail "check mode of the second run failed"
grep -Eq 'ok=[0-9]+ +changed=0 +unreachable=0 +failed=0' "$LOGS/second-check.log" || { grep -B2 -A8 'changed:' "$LOGS/second-check.log" | head -n 60; fail "check mode of the second run would change something"; }

say "A different size of the apps' disk is refused, not applied"
must_fail run -e apps_state=present -e "@$LOGS/vars-gb.json"
grep -q 'never resized' "$LOGS/last.log" || { tail -n 30 "$LOGS/last.log"; fail "the refusal of another disk size did not say so"; }
[ "$(guest_ssh 'stat -c %s /var/lib/codeqlick-runner.img')" = "$((10 * 1024 * 1024 * 1024))" ] || fail "the apps' disk was changed"
echo "ok: another size for an existing apps' disk is refused with its reason"

say "What the install made: the rules read back as written, and the machine's folder is root's"
nft list chain inet codeqlick_apps forward | grep -q 'ct state invalid' || fail "no rule drops packets in state invalid"
nft list chain inet codeqlick_apps input | grep -q 'limit name "up_owner"' || fail "no bandwidth limit on what the guest sends to the host"
nft list chain inet codeqlick_apps output | grep -q 'limit name "down_owner"' || fail "no bandwidth limit on what the host sends to the guest"
nft list chain inet codeqlick_apps forward | grep -q 'limit name "up_owner"' || fail "no bandwidth limit on what the guest forwards"
nft list chain inet codeqlick_apps forward | grep -q 'limit name "down_owner"' || fail "no bandwidth limit on what is forwarded to the guest"
nft list chain inet codeqlick_apps input | grep -q 'ct count over 100' || fail "no cap on the guest's open connections to the server's port 443"
nft list limits table inet codeqlick_apps | grep -q 'rate over 25 mbytes/second' || fail "the limits are not the ones configured"
nft list limits table inet codeqlick_apps | grep -q 'rate over 20 mbytes/second' || fail "no lower limit for what is forwarded to the guest"
[ "$(nft list chain inet codeqlick_apps forward | grep -n 'fwd-limit-forwarded\|fwd-limit-down' | cut -d: -f2 | sed 's/.*comment "owner-//; s/".*//' | tr '\n' ' ')" = "fwd-limit-forwarded fwd-limit-down " ] || fail "what is forwarded to the guest is not limited before the shared bucket"
nft list chain bridge codeqlick_apps_l2 prerouting | grep -q 'arp saddr ip' || fail "no rule checks the ARP sender's address"
[ "$(stat -c '%U:%G %a' /var/lib/codeqlick-apps/vm/owner)" = "root:root 711" ] || fail "the machine's folder is not root's"
# What code that escaped QEMU (it runs as the machine's user) could do in that folder: nothing.
for attack in 'ln -s /etc/shadow /var/lib/codeqlick-apps/vm/owner/seed.iso.new' 'rm -f /var/lib/codeqlick-apps/vm/owner/seed.iso' \
  'mv /var/lib/codeqlick-apps/vm/owner/disk.qcow2 /var/lib/codeqlick-apps/vm/owner/disk.old' 'touch /var/lib/codeqlick-apps/vm/owner/anything'; do
  if setpriv --reuid cq-vm-owner --regid kvm --clear-groups sh -c "$attack" >/dev/null 2>&1; then fail "the machine's user could do: $attack"; fi
done
echo "ok: the machine's user can add, remove or replace nothing in its folder"

say "A changed rule is loaded by the next run, and the helper's check says so"
run -e apps_state=present -e "@$LOGS/vars.json" -e apps_new_per_second=123 >"$LOGS/rule-change.log" 2>&1 || { tail -n 40 "$LOGS/rule-change.log"; fail "a run with a changed rule failed"; }
nft list chain inet codeqlick_apps input | grep -q 'rate over 123/second' || fail "the changed rule was written but is not the one loaded"
/usr/local/sbin/codeqlick-apps verify | grep -qx ok || fail "the helper does not say the loaded rules are the written ones"
run -e apps_state=present -e "@$LOGS/vars.json" >"$LOGS/rule-back.log" 2>&1 || fail "putting the rule back failed"
nft list chain inet codeqlick_apps input | grep -q 'rate over 200/second' || fail "the rule is not back"
echo "ok: a changed rule reaches the firewall"

say "The check passes (also after a restart of the machine and after deleting our rules)"
# The status of the check itself is kept (a pipe into tee would lose it), and so is its last line.
check_rc=0
sh "$SRC/deploy/production/check-apps.sh" --with-restart --with-table-delete --with-load >"$LOGS/check.log" 2>&1 || check_rc=$?
cat "$LOGS/check.log"
[ "$check_rc" = 0 ] || fail "the check exited with status $check_rc"
grep -q '^FAIL' "$LOGS/check.log" && fail "the check printed a FAIL"
grep -Eq '^[0-9]+ passed, 0 failed$' "$LOGS/check.log" || fail "the check did not reach its last line"
other_now=$(docker inspect -f '{{.Id}} {{.State.StartedAt}}' cq-other-project)
[ "$other_now" = "$other_before" ] || fail "the other project's container was restarted"
python3 -c 'import socket; s = socket.create_connection(("127.0.0.1", 18080), 3); s.close()' || fail "the other project's container stopped answering"

say "The load test can be stopped, and leaves nothing running in the guest"
# A disk limit of 0 ms is always exceeded: the load must be ended at once, in the guest as well.
abort_rc=0
CQ_LOAD_MAX_DISK_MS=0 sh "$SRC/deploy/production/check-apps.sh" --quick --skip-guest-config --with-load >"$LOGS/abort.log" 2>&1 || abort_rc=$?
cat "$LOGS/abort.log"
[ "$abort_rc" != 0 ] || fail "the load test did not fail when it was stopped"
grep -q '^      stopped at once: ' "$LOGS/abort.log" || fail "the load test was not stopped by the disk limit"
grep -q '^PASS  after the stop no load is left in the guest' "$LOGS/abort.log" || fail "a load was left in the guest after the stop"
[ "$(guest_ssh "pgrep -f '[c]qchk-stress' | wc -l")" = 0 ] || fail "a process of the load is still running in the guest"
echo "ok: a stopped load test leaves nothing running"

say "A deliberately broken rule: the check must catch it"
systemctl stop codeqlick-apps-guard.timer
# One layer broken (our table accepts a private range): Docker's chain still drops it, so the guest
# still can't reach it, but the rules are no longer the ones the playbook wrote.
nft insert rule inet codeqlick_apps forward iifname cq-apps0 ip daddr 10.254.254.2 accept
if sh "$SRC/deploy/production/check-apps.sh" --quick --skip-guest-config >"$LOGS/broken1.log" 2>&1; then cat "$LOGS/broken1.log"; fail "the check passed with a rule added to our table"; fi
grep -q '^FAIL  the loaded rules are the ones the playbook wrote' "$LOGS/broken1.log" || { cat "$LOGS/broken1.log"; fail "the check failed, but not on the changed rules"; }
echo "ok: a rule added to our table is caught"
# Both layers broken: the guest reaches the private range, and the check says so.
iptables -w -I CQ-APPS-FWD 1 -i cq-apps0 -j ACCEPT
if sh "$SRC/deploy/production/check-apps.sh" --quick --skip-guest-config >"$LOGS/broken2.log" 2>&1; then cat "$LOGS/broken2.log"; fail "the check passed with a private range open"; fi
grep -q '^FAIL  private range, 10.254.254.2' "$LOGS/broken2.log" || { cat "$LOGS/broken2.log"; fail "the check failed, but not on the private range that was opened"; }
echo "ok: an opened private range is caught"
/usr/local/sbin/codeqlick-apps fw >/dev/null
iptables -w -D DOCKER-USER -j CQ-APPS-FWD
if sh "$SRC/deploy/production/check-apps.sh" --quick --skip-guest-config >"$LOGS/broken3.log" 2>&1; then cat "$LOGS/broken3.log"; fail "the check passed without the jump in DOCKER-USER"; fi
grep -q '^FAIL  DOCKER-USER jumps first' "$LOGS/broken3.log" || { cat "$LOGS/broken3.log"; fail "the check failed, but not on the missing jump"; }
echo "ok: the missing jump is caught"
/usr/local/sbin/codeqlick-apps fw >/dev/null
systemctl start codeqlick-apps-guard.timer
sh "$SRC/deploy/production/check-apps.sh" --quick --skip-guest-config >"$LOGS/fixed.log" 2>&1 || { cat "$LOGS/fixed.log"; fail "the check fails after the rules were put back"; }
echo "ok: with the rules back the check passes"

say "A deliberately broken rule inside the guest: the guest's part of the check must catch it"
handle=$(guest_ssh "nft -a list chain inet codeqlick forward" | sed -n 's/.*app-port25.* # handle \([0-9]*\).*/\1/p' | head -n 1)
[ -n "$handle" ] || fail "the guest's rule for port 25 was not found"
guest_ssh "nft delete rule inet codeqlick forward handle $handle"
if sh "$SRC/deploy/production/check-apps.sh" --quick >"$LOGS/broken4.log" 2>&1; then cat "$LOGS/broken4.log"; fail "the check passed with a forward rule of the guest deleted"; fi
grep -q '^FAIL  inside the guest: the forwarding chain has these 21 rules' "$LOGS/broken4.log" || { cat "$LOGS/broken4.log"; fail "the check failed, but not on the guest's missing rule"; }
guest_ssh 'nft --file /etc/nftables.conf'
echo "ok: a rule deleted in the guest is caught (and put back)"

say "Docker restarts: the guard puts our chain and its jump back, and the check passes"
systemctl restart docker
i=0
until docker info >/dev/null 2>&1 || [ "$i" -ge 60 ]; do i=$((i + 1)); sleep 1; done
sleep 15
# Docker itself brings the other project's container back (its restart policy): same container, new start.
[ "$(docker inspect -f '{{.State.Running}}' cq-other-project 2>/dev/null || true)" = true ] || fail "the other project's container did not come back with Docker"
other_before=$(docker inspect -f '{{.Id}} {{.State.StartedAt}}' cq-other-project)
[ "$(systemctl is-active codeqlick-apps-vm@owner || true)" = active ] || fail "the machine is not running after Docker restarted"
sh "$SRC/deploy/production/check-apps.sh" --quick --skip-guest-config >"$LOGS/docker-restart.log" 2>&1 || { cat "$LOGS/docker-restart.log"; fail "the check fails 15 seconds after Docker restarted"; }
echo "ok: after a restart of Docker the rules are in place and the check passes"

say "The guard fails closed: rules that cannot be loaded stop the machine and are not taken for the expected ones"
systemctl stop codeqlick-apps-guard.timer
echo 'this is not a rule' >>/etc/codeqlick-apps/apps.nft
nft delete table inet codeqlick_apps
if /usr/local/sbin/codeqlick-apps guard >"$LOGS/guard.log" 2>&1; then cat "$LOGS/guard.log"; fail "the guard reported success without its rules"; fi
[ -s /var/lib/codeqlick-apps/expected.nft ] || fail "the failed load emptied the expected rules"
if /usr/local/sbin/codeqlick-apps verify >/dev/null 2>&1; then fail "verify says ok with no table"; fi
i=0
while [ "$i" -lt 30 ] && [ "$(systemctl is-active codeqlick-apps-vm@owner || true)" = active ]; do i=$((i + 1)); sleep 1; done
[ "$(systemctl is-active codeqlick-apps-vm@owner || true)" != active ] || fail "the machine still runs with no firewall"
echo "ok: with rules that cannot be loaded the guard stops the machine"
systemctl stop codeqlick-apps-vm@owner || true
must_fail run -e apps_state=present -e "@$LOGS/vars.json" -e apps_min_mem_available_mib=9999999
grep -q 'Refused' "$LOGS/last.log" || fail "a machine that is not running was not asked for its memory"
echo "ok: a stopped machine whose disk exists is still asked for its memory"
run -e apps_state=present -e "@$LOGS/vars.json" >"$LOGS/repair.log" 2>&1 || { tail -n 60 "$LOGS/repair.log"; fail "the run that puts the rules back failed"; }
[ "$(systemctl is-active codeqlick-apps-vm@owner || true)" = active ] || fail "the machine is not running after the repair"
sh "$SRC/deploy/production/check-apps.sh" --quick --skip-guest-config >"$LOGS/repaired.log" 2>&1 || { cat "$LOGS/repaired.log"; fail "the check fails after the repair"; }
echo "ok: a run puts the written rules back and the machine runs again"

say "A machine that ends by itself does not start again without the rules"
systemctl stop codeqlick-apps-guard.timer
guest_ssh systemctl poweroff || true
i=0
while [ "$i" -lt 120 ] && [ "$(systemctl is-active codeqlick-apps-vm@owner || true)" != inactive ]; do i=$((i + 1)); sleep 1; done
[ "$(systemctl is-active codeqlick-apps-vm@owner || true)" = inactive ] || fail "the guest powered off but the machine's unit did not end cleanly (after 120 s: $(systemctl is-active codeqlick-apps-vm@owner || true))"
echo "ok: the guest powered off cleanly in $i seconds"
i=0
while [ "$i" -lt 20 ] && [ "$(systemctl is-active codeqlick-apps-net@owner || true)" = active ]; do i=$((i + 1)); sleep 1; done
[ "$(systemctl is-active codeqlick-apps-net@owner || true)" != active ] || fail "the network unit stayed up after the machine ended by itself"
nft delete table inet codeqlick_apps 2>/dev/null || true
systemctl start codeqlick-apps-vm@owner
nft list table inet codeqlick_apps >/dev/null 2>&1 || fail "the machine started without its rules"
nft list table bridge codeqlick_apps_l2 >/dev/null 2>&1 || fail "the machine started without the rules of its frames"
echo "ok: starting the machine loads the rules first"
systemctl start codeqlick-apps-guard.timer
i=0
until guest_ssh true >/dev/null 2>&1 || [ "$i" -ge 60 ]; do i=$((i + 1)); sleep 5; done
sh "$SRC/deploy/production/check-apps.sh" --quick >"$LOGS/restarted.log" 2>&1 || { cat "$LOGS/restarted.log"; fail "the check fails after the guest powered off and the machine was started"; }
echo "ok: the machine is back and the check passes"

say "A stop asks the guest to power off first, and waits for it"
t0=$(date +%s)
systemctl stop codeqlick-apps-vm@owner
t1=$(date +%s)
journalctl -u codeqlick-apps-vm@owner --no-pager -n 40 | grep -q 'The guest powered off after' || { journalctl -u codeqlick-apps-vm@owner --no-pager -n 40; fail "the stop did not wait for the guest to power off"; }
# Whole seconds of the clock: a guest that powers off in a second and a half shows as 1. What tells a
# shutdown from a power cut is the line only the wait for the guest prints, with the seconds it counted.
waited=$(journalctl -u codeqlick-apps-vm@owner --no-pager -n 40 | sed -n 's/.*The guest powered off after \([0-9]*\) seconds.*/\1/p' | tail -n 1)
[ -n "$waited" ] && [ "$waited" -ge 1 ] || fail "the stop did not wait for the guest: the log says '${waited:-nothing}' seconds"
[ "$((t1 - t0))" -lt 100 ] || fail "the stop took $((t1 - t0)) seconds"
echo "ok: the guest powered off by itself and the stop took $((t1 - t0)) seconds"

say "Remove it: everything the role made goes, the packages stay"
run -e apps_state=absent >"$LOGS/remove.log" 2>&1 || { tail -n 60 "$LOGS/remove.log"; fail "the removal failed"; }
nothing_changed "the removal"
run -e apps_state=absent >"$LOGS/remove2.log" 2>&1 || fail "the second removal failed"
grep -Eq 'ok=[0-9]+ +changed=0 +unreachable=0 +failed=0' "$LOGS/remove2.log" || { grep -B2 -A8 'changed:' "$LOGS/remove2.log" | head -n 40; fail "the second removal changed something"; }
dpkg -s qemu-system-x86 >/dev/null 2>&1 || fail "the packages should stay"
other_end=$(docker inspect -f '{{.Id}} {{.State.StartedAt}}' cq-other-project)
[ "$other_end" = "$other_before" ] || fail "the other project's container was restarted"
docker rm -f cq-other-project >/dev/null

say "Install again after a removal, with nothing left of the machine (about ten minutes)"
run -e apps_state=present -e "@$LOGS/vars.json" --check --diff >"$LOGS/check2.log" 2>&1 || fail "check mode after a removal failed"
run -e apps_state=present -e "@$LOGS/vars.json" >"$LOGS/reinstall.log" 2>&1 || { tail -n 80 "$LOGS/reinstall.log"; fail "the install after a removal failed"; }
grep -Eq 'failed=0' "$LOGS/reinstall.log" || fail "the install after a removal reported a failure"
wait_ssh 300 || fail "the machine does not answer after the install that follows a removal"
systemctl is-active --quiet codeqlick-apps-vm@owner || fail "the machine is not running after the install that follows a removal"
[ "$(guest_ssh 'systemctl is-active caddy')" = active ] || fail "Caddy does not run after the install that follows a removal"
guest_ssh 'findmnt -no OPTIONS /var/lib/codeqlick-runner' | grep -q prjquota || fail "the apps' disk is not mounted with project quotas after the install that follows a removal"
run -e apps_state=present -e "@$LOGS/vars.json" >"$LOGS/reinstall2.log" 2>&1 || { tail -n 60 "$LOGS/reinstall2.log"; fail "the second run after the install that follows a removal failed"; }
grep -Eq 'ok=[0-9]+ +changed=0 +unreachable=0 +failed=0' "$LOGS/reinstall2.log" || { grep -E 'changed:|^TASK' "$LOGS/reinstall2.log" | grep -B1 'changed:' | head -n 40; fail "the second run after the install that follows a removal changed something"; }
echo "ok: a full install from nothing, with this version, ends with Caddy, the disk with quotas and a second run that changes nothing"
echo
echo "ALL SCENARIOS PASSED"
