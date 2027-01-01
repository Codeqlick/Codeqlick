#!/bin/sh
# The runner inside the apps' machine (architecture 8.5, slice 2): run as root by .github/workflows/apps.yml,
# from the checkout, next to apps.sh and in parallel with it. It creates the machine for real (a virtual
# machine inside this one) and installs the runner in it, then proves with a stand-in API (apps-runner's
# standin-api.mjs, over HTTPS) that a test app starts in the guest, answers through Caddy, and comes back
# after a killed process, a restart of the runner, a restart of Docker and a reboot of the guest, the last
# three with the API away, and goes when it leaves the list. Never run it on a machine you care about.
set -eu

HERE=$(cd "$(dirname "$0")" && pwd)
SRC=$(cd "$HERE/../../.." && pwd)
LOGS=${TEST_LOGS:-/tmp/cq-apps-runner-test}
STAND=$LOGS/standin
run() { sh "$SRC/deploy/production/run.sh" --tags apps "$@"; }
guest_ssh() { ssh -F /dev/null -i /etc/codeqlick-apps/owner.key -o BatchMode=yes -o UserKnownHostsFile=/etc/codeqlick-apps/owner.known_hosts -o ConnectTimeout=10 root@198.18.0.2 "$@"; }
wait_ssh() { # SECONDS
  w=0
  until guest_ssh true >/dev/null 2>&1 || [ "$w" -ge "$1" ]; do w=$((w + 5)); sleep 5; done
  guest_ssh true >/dev/null 2>&1
}
say() { printf '\n=== %s\n' "$*"; }
fail() { printf 'FAIL: %s\n' "$*" >&2; exit 1; }
# The test app, as a visitor reaches it: through Caddy on the guest's address, with the app's host.
answers() { curl -s --max-time 5 -H 'Host: test-app.internal' -H 'X-Forwarded-Proto: https' http://198.18.0.2:8080/ 2>/dev/null | grep -q 'Codeqlick test app'; }
wait_answers() { # SECONDS
  w=0
  until answers || [ "$w" -ge "$1" ]; do w=$((w + 3)); sleep 3; done
  answers
}
since() { curl -s --max-time 5 -H 'Host: test-app.internal' -H 'X-Forwarded-Proto: https' http://198.18.0.2:8080/ 2>/dev/null | sed -n 's/^running since //p'; }
containers() { guest_ssh "docker ps -q --no-trunc | sort | tr '\n' ' '"; }
runner_pid() { guest_ssh 'systemctl show codeqlick-runner.service -p MainPID --value'; }

[ "$(id -u)" -eq 0 ] || { echo "Run it as root." >&2; exit 1; }
[ ! -e /etc/codeqlick-runner ] || { echo "This looks like the apps' machine." >&2; exit 1; }
[ -c /dev/kvm ] || { echo "No /dev/kvm: this test needs hardware virtualisation." >&2; exit 1; }
rm -rf "$LOGS"
mkdir -p "$LOGS" "$STAND"

# What the playbook needs, as apps.sh makes it (run.sh refuses a checkout without a .env).
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y -qq python3-apt qemu-system-x86 qemu-utils xorriso iproute2 iptables nftables \
  openssh-client util-linux ca-certificates openssl >/dev/null
systemctl is-active --quiet docker || fail "Docker is not running here"
getent group kvm >/dev/null || fail "no group kvm"
chgrp kvm /dev/kvm && chmod 0660 /dev/kvm
[ -e "$SRC/.env" ] || : >"$SRC/.env"
mkdir -p /srv/cq-check-marker # something in /srv, for the check to prove that QEMU can't see it

# The server's public address, as in apps.sh: a runner of CI has a private one, which the guest's firewall
# drops first, so a documentation address on a dummy interface stands in for it.
real_src=$(ip -4 -o route get 1.1.1.1 | sed -n 's/.* src \([^ ]*\).*/\1/p')
PUBVAR=''
PUB=$real_src
if python3 -I -c 'import ipaddress, sys; sys.exit(0 if ipaddress.ip_address(sys.argv[1]).is_global else 1)' "$real_src"; then
  echo "The server's address ($real_src) is public: used as it is."
else
  ip link del cqpub0 2>/dev/null || true
  ip link add cqpub0 type dummy
  ip addr add 203.0.113.10/32 dev cqpub0
  ip link set cqpub0 up
  PUBVAR=', "apps_public_ip": "203.0.113.10"'
  PUB=203.0.113.10
  CQ_CHECK_PUB=203.0.113.10
  export CQ_CHECK_PUB
  echo "The server's address ($real_src) is private: 203.0.113.10 on a dummy interface stands in for the public one."
fi
cat >"$LOGS/vars.json" <<JSON
{"apps_machines": [{"name": "owner", "index": 0, "memory_mib": ${APPS_TEST_MEMORY_MIB:-4096}, "cpus": 2, "disk_gb": 30, "apps_gb": 10}],
 "apps_min_disk_left_gb": 5$PUBVAR}
JSON

# The stand-in API: HTTPS at the server's address, with a certificate of its own that the runner is given.
openssl req -x509 -newkey rsa:2048 -nodes -keyout "$STAND/key.pem" -out "$STAND/cert.pem" -days 2 -subj /CN=standin \
  -addext "subjectAltName=IP:$PUB" -addext basicConstraints=critical,CA:TRUE >/dev/null 2>&1
chmod 600 "$STAND/key.pem"
node "$HERE/standin-api.mjs" "$STAND/cert.pem" "$STAND/key.pem" "$PUB" "$STAND" >"$STAND/out.log" 2>&1 &
API=$!
cleanup() { kill "$API" 2>/dev/null || true; ip link del cqpub0 2>/dev/null || true; git -C "$SRC" checkout -- codeqlick-runner/src/hash.ts 2>/dev/null || true; }
trap cleanup EXIT
w=0
until grep -qx ready "$STAND/out.log" 2>/dev/null || [ "$w" -ge 20 ]; do w=$((w + 1)); sleep 1; done
grep -qx ready "$STAND/out.log" || { cat "$STAND/out.log"; fail "the stand-in API did not start"; }
EXTRA="-e apps_runner_api_url=https://$PUB/v1 -e apps_runner_api_ca_src=$STAND/cert.pem"

say "Check mode shows what would be installed and changes nothing"
# shellcheck disable=SC2086
run -e apps_state=present -e "@$LOGS/vars.json" $EXTRA --check --diff >"$LOGS/check1.log" 2>&1 || { tail -n 60 "$LOGS/check1.log"; fail "check mode failed"; }
[ ! -e /etc/codeqlick-apps/owner.key ] || fail "check mode made the machine's key"

say "Install: the machine, then Docker, gVisor, Caddy, the disk and the runner inside it (about fifteen minutes)"
# shellcheck disable=SC2086
run -e apps_state=present -e "@$LOGS/vars.json" $EXTRA >"$LOGS/install.log" 2>&1 || { tail -n 80 "$LOGS/install.log"; fail "the install failed"; }
grep -Eq 'failed=0' "$LOGS/install.log" || fail "the install reported a failure"
FP=$(sed -n "s/.*token fingerprint: \([0-9a-f]\{64\}\).*/\1/p" "$LOGS/install.log" | head -n 1)
ADDR=$(sed -n "s/.*address as the API sees it: \([0-9.]*\).*/\1/p" "$LOGS/install.log" | head -n 1)
[ -n "$FP" ] || { grep -n 'fingerprint' "$LOGS/install.log" | head; fail "the run did not print the token's fingerprint"; }
[ "$ADDR" = 198.18.0.2 ] || fail "the run printed the address '$ADDR' (the guest's, as the API sees it, is 198.18.0.2)"
echo "ok: the run printed the fingerprint and the address $ADDR"
[ "$(guest_ssh "sha256sum /etc/codeqlick-runner/token | cut -d' ' -f1")" = "$FP" ] || fail "the printed fingerprint is not the SHA-256 of the guest's token"
[ "$(guest_ssh 'stat -c "%U:%G %a" /etc/codeqlick-runner/token')" = 'root:root 600' ] || fail "the token is not root's with mode 600"
if grep -rlE 'cqr_[0-9a-f]{32}' "$LOGS" /var/lib/codeqlick-apps /etc/codeqlick-apps 2>/dev/null | grep -v '^/var/lib/codeqlick-apps/vm/'; then fail "a token was found on the host"; fi
echo "ok: the token exists only in the guest, root's, mode 600, and its SHA-256 is the fingerprint"
[ "$(guest_ssh 'systemctl is-active codeqlick-runner.service')" = active ] || fail "the runner is not running"
[ "$(guest_ssh 'systemctl is-enabled codeqlick-runner.service')" = enabled ] || fail "the runner does not start at boot"

say "Not trusted yet is a normal state: the runner waits, and the check says so"
w=0
until grep -q ' 401$' "$STAND/calls.log" 2>/dev/null || [ "$w" -ge 90 ]; do w=$((w + 3)); sleep 3; done
grep -q ' 401$' "$STAND/calls.log" || fail "the runner never called the stand-in API"
check_rc=0
CQ_CHECK_ALLOW_API_CA=1 sh "$SRC/deploy/production/check-apps.sh" --quick >"$LOGS/check-untrusted.log" 2>&1 || check_rc=$?
cat "$LOGS/check-untrusted.log"
[ "$check_rc" = 0 ] || fail "the check failed on a machine that is only not trusted yet (status $check_rc)"
grep -q 'guest| PASS  the API does not accept this runner yet (401): normal until the owner adds this machine' "$LOGS/check-untrusted.log" || fail "the check did not say, in plain words, that the runner is not trusted yet"
grep -q '^FAIL' "$LOGS/check-untrusted.log" && fail "the check printed a FAIL"
echo "ok: untrusted is a pass with its explanation"

say "The owner adds the machine: the fingerprint is trusted and the test app is on the list"
printf '%s\n' "$FP" >"$STAND/trusted"
: >"$STAND/app.on"
wait_answers 300 || { tail -n 20 "$STAND/calls.log"; guest_ssh 'journalctl -u codeqlick-runner --no-pager -n 40' || true; fail "the test app does not answer through Caddy"; }
echo "ok: the test app answers through Caddy: $(curl -s --max-time 5 -H 'Host: test-app.internal' http://198.18.0.2:8080/ | head -n 2 | tr '\n' ' ')"
[ "$(guest_ssh "docker ps -q | wc -l")" = 1 ] || fail "there is not exactly one container"
cid=$(guest_ssh 'docker ps -q --no-trunc')
[ "$(guest_ssh "docker inspect -f '{{.HostConfig.Runtime}}' $cid")" = runsc ] || fail "the app does not run under gVisor"
guest_ssh "docker inspect -f '{{.HostConfig.CgroupParent}}' $cid" | grep -q 'codeqlick-apps.slice' || fail "the app is not in the apps' slice"
[ "$(curl -s --max-time 5 -o /dev/null -w '%{http_code}' -H 'Host: other.internal' http://198.18.0.2:8080/)" = 404 ] || fail "another host did not get a 404 from Caddy"
[ "$(curl -s --max-time 5 -H 'Host: test-app.internal' http://198.18.0.2:8080/__cq_runner)" != ok ] || fail "the machine's own path hides an app's path"
echo "ok: under gVisor, in the apps' slice, one container, and other hosts get 404"

say "A second run changes nothing, and does not restart the runner or the app"
pid0=$(runner_pid)
# shellcheck disable=SC2086
run -e apps_state=present -e "@$LOGS/vars.json" $EXTRA >"$LOGS/second.log" 2>&1 || { tail -n 60 "$LOGS/second.log"; fail "the second run failed"; }
grep -Eq 'ok=[0-9]+ +changed=0 +unreachable=0 +failed=0' "$LOGS/second.log" || { grep -E 'changed:|^TASK' "$LOGS/second.log" | grep -B1 'changed:' | head -n 40; grep -E 'changed: |^TASK' /var/lib/codeqlick-apps/owner-guest.log | grep -B1 'changed: ' | tr -cd '[:print:]\n' | cut -c1-200 | head -n 40; fail "the second run changed something"; }
[ "$(runner_pid)" = "$pid0" ] || fail "the second run restarted the runner"
[ "$(containers)" = "$cid " ] || fail "the second run touched the app"
echo "ok: changed=0, the same runner and the same container"

say "A changed program restarts the runner and not the app; a new token keeps the app running until it is trusted"
printf '\n// changed by the test\n' >>"$SRC/codeqlick-runner/src/hash.ts"
# shellcheck disable=SC2086
run -e apps_state=present -e "@$LOGS/vars.json" $EXTRA >"$LOGS/program.log" 2>&1 || { tail -n 60 "$LOGS/program.log"; fail "the run with a changed program failed"; }
[ "$(runner_pid)" != "$pid0" ] || fail "a changed program did not restart the runner"
[ "$(containers)" = "$cid " ] || fail "a changed program touched the app"
answers || fail "the app does not answer after the runner was restarted by a changed program"
guest_ssh 'grep -q "changed by the test" /opt/codeqlick-runner/src/hash.ts' || fail "the changed file did not reach the guest"
git -C "$SRC" checkout -- codeqlick-runner/src/hash.ts
# shellcheck disable=SC2086
run -e apps_state=present -e "@$LOGS/vars.json" $EXTRA -e runner_new_token=true >"$LOGS/newtoken.log" 2>&1 || { tail -n 60 "$LOGS/newtoken.log"; fail "the run with a new token failed"; }
FP2=$(sed -n "s/.*token fingerprint: \([0-9a-f]\{64\}\).*/\1/p" "$LOGS/newtoken.log" | head -n 1)
[ -n "$FP2" ] && [ "$FP2" != "$FP" ] || fail "a new token did not give a new fingerprint"
guest_ssh 'grep -q "changed by the test" /opt/codeqlick-runner/src/hash.ts' && fail "the file the test changed was not put back in the guest"
[ "$(containers)" = "$cid " ] || fail "a new token touched the app"
w=0
until [ "$(guest_ssh 'journalctl -u codeqlick-runner.service --no-pager --since "-90 seconds" | grep -c "does not accept the runner (401)"')" -ge 1 ] || [ "$w" -ge 90 ]; do w=$((w + 3)); sleep 3; done
[ "$(guest_ssh 'journalctl -u codeqlick-runner.service --no-pager --since "-90 seconds" | grep -c "does not accept the runner (401)"')" -ge 1 ] || fail "the API never refused the runner with the new token (401 not in its log in 90 seconds)"
answers || fail "the app stopped answering when the runner was not trusted any more"
printf '%s\n' "$FP2" >"$STAND/trusted"
echo "ok: the program changed (runner restarted, app untouched), a new token was refused (app kept running) and is trusted now"

say "The process of the app is killed: it comes back"
before=$(since)
guest_ssh "docker kill -s KILL $cid" >/dev/null
w=0
until { answers && [ "$(since)" != "$before" ]; } || [ "$w" -ge 120 ]; do w=$((w + 3)); sleep 3; done
answers && [ "$(since)" != "$before" ] || fail "the app did not come back after its process was killed"
cid=$(guest_ssh 'docker ps -q --no-trunc')
echo "ok: back after a killed process (a new container, a new start time)"

say "The API goes away; the runner restarts; the app stays"
kill "$API"
sleep 2
before=$(since)
guest_ssh 'systemctl restart codeqlick-runner.service'
sleep 10
answers || fail "the app stopped answering when the runner restarted"
[ "$(containers)" = "$cid " ] || fail "the runner's restart replaced the app"
[ "$(since)" = "$before" ] || fail "the app was restarted by the runner's restart"
echo "ok: the runner restarted with the API away, the app was adopted untouched"

say "Docker restarts, with the API away"
before=$(since)
guest_ssh 'systemctl restart docker.service'
wait_answers 180 || { guest_ssh 'journalctl -u codeqlick-runner --no-pager -n 40' || true; fail "the app did not come back after Docker restarted"; }
[ "$(containers)" = "$cid " ] || fail "Docker's restart replaced the app's container (live-restore should keep it)"
[ "$(since)" = "$before" ] || fail "Docker's restart restarted the app (its start time changed)"
echo "ok: the app answers after Docker restarted, in the same container and without a restart"

say "The guest reboots, with the API away"
boot0=$(guest_ssh 'cat /proc/sys/kernel/random/boot_id')
guest_ssh 'systemctl reboot' || true
w=0
until [ "$(guest_ssh 'cat /proc/sys/kernel/random/boot_id' 2>/dev/null || echo none)" != "$boot0" ] && [ "$(guest_ssh 'cat /proc/sys/kernel/random/boot_id' 2>/dev/null || echo none)" != none ] || [ "$w" -ge 300 ]; do w=$((w + 5)); sleep 5; done
[ "$(guest_ssh 'cat /proc/sys/kernel/random/boot_id' 2>/dev/null || echo none)" != "$boot0" ] || fail "the guest did not reboot"
wait_answers 300 || { guest_ssh 'journalctl -u codeqlick-runner --no-pager -n 60' || true; fail "the app did not come back after the guest rebooted with the API away"; }
echo "ok: the app answers after a reboot of the guest, from the saved list, with the API away"

say "The API is back and the app leaves the list: it stops"
node "$HERE/standin-api.mjs" "$STAND/cert.pem" "$STAND/key.pem" "$PUB" "$STAND" >"$STAND/out2.log" 2>&1 &
API=$!
rm -f "$STAND/app.on"
w=0
until [ "$(guest_ssh 'docker ps -q | wc -l')" = 0 ] || [ "$w" -ge 150 ]; do w=$((w + 5)); sleep 5; done
[ "$(guest_ssh 'docker ps -aq | wc -l')" = 0 ] || fail "the app's container is still there after it left the list"
if answers; then fail "the app still answers after it left the list"; fi
[ "$(guest_ssh 'ls /var/lib/codeqlick-runner/instances 2>/dev/null | wc -l')" = 0 ] || fail "the app's folder is still there"
echo "ok: the app stopped and its container and folder are gone"

say "The runner's own check, inside the guest, now that the API accepts it"
tar -C "$SRC/deploy/runner" -cf - check-runner.sh check-lib.sh |
  guest_ssh "d=\$(mktemp -d /var/tmp/cqchk-runner.XXXXXX) && trap 'rm -rf \"\$d\"' EXIT && tar -C \"\$d\" -xf - && CQ_CHECK_ALLOW_API_CA=1 sh \"\$d/check-runner.sh\" --vm" >"$LOGS/check-accepted.log" 2>&1 || { cat "$LOGS/check-accepted.log"; fail "the runner's check failed in the guest"; }
cat "$LOGS/check-accepted.log"
grep -q '^PASS  the API accepts the runner' "$LOGS/check-accepted.log" || fail "the check did not see the runner accepted"
grep -q '^FAIL' "$LOGS/check-accepted.log" && fail "the check printed a FAIL"
echo
echo "ALL SCENARIOS PASSED"
