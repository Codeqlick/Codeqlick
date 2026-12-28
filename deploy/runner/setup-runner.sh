#!/bin/sh
# One-time setup of the apps' machine (architecture 8.5, slice "The machine"). Run as root on a
# fresh Ubuntu 24.04 (x86-64) server of its own, never on the production VPS:
#
#   sudo git clone https://github.com/Codeqlick/Codeqlick.git /opt/codeqlick-runner
#   sudo sh /opt/codeqlick-runner/deploy/runner/setup-runner.sh --vps-ip <the production VPS's public IP>
#   ... then, once the VPS has this machine's public key (deploy/README.md):
#   sudo sh /opt/codeqlick-runner/deploy/runner/setup-runner.sh --vps-ip <ip> --vps-public-key <key>
#
# Options:
#   --vps-ip IP            the production VPS's public IPv4 address (required)
#   --vps-public-key KEY   the VPS's WireGuard PUBLIC key (the second run; without it the tunnel
#                          is created with no peer and this machine's public key is printed; a
#                          re-run without it keeps the peer already configured)
#   --disk-gb N            size of the filesystem for apps' disks (default: 60% of the free space)
#   --allow-downgrade      install a pinned version older than the installed one (otherwise it stops)
#
# What it sets up, safe to re-run: Docker (pinned, signed repository) with the default bridge
# closed to traffic between containers and without IPv6; gVisor (runsc, Systrap platform; pinned,
# checksum verified); a filesystem with per-instance quotas; the firewall (only SSH and WireGuard
# open; apps reach the internet and nothing else), kept after reboots and Docker restarts;
# WireGuard (the private key is generated here and never printed or sent anywhere); Caddy,
# listening only on the tunnel's address. Then it runs the local half of the check.
#
# Re-run it, with the same options, before you change the SSH port: the firewall opens the ports
# sshd (or ssh.socket) listens on at that moment, and nothing else. A pin below that is raised
# is installed by the next run (held packages included).
set -eu

# Versions and checksums. Bump them by hand, together with the checksum, after reading the release
# notes. Docker and containerd are held with apt-mark: nothing upgrades them behind our back.
DOCKER_VERSION=29.10.2
CONTAINERD_VERSION=2.4.3
# Full fingerprint of Docker's repository signing key (the script refuses any other key).
DOCKER_KEY_FPR=9DC858229FC7DD38854AE2D88D81803C0EBFCD88
GVISOR_RELEASE=20261221.0
GVISOR_SHA512=d0c91b4fc45192c864f18097fbe455f475c7841c361fa1509686769693525e5eb4f3d30e1ddebc2fa3bd49aca3b9ef954c2459c108c12a290df95ba237db116f
CADDY_VERSION=2.11.9
CADDY_SHA256=bbea4aeaadc86b233c168cc33bad9daa1cbce756dc08949b783b45398f8e65cb
NODE_IMAGE=node:24-bookworm-slim

CONF_DIR=/etc/codeqlick-runner
ENV_FILE=$CONF_DIR/runner.env
IMG=/var/lib/codeqlick-runner.img
MNT=/var/lib/codeqlick-runner
WG_IF=wg0
WG_KEY=/etc/wireguard/$WG_IF.key
WG_CONF=/etc/wireguard/$WG_IF.conf
HERE=$(cd "$(dirname "$0")" && pwd)

log() { printf '\n==> %s\n' "$*"; }
die() {
  echo "$*" >&2
  exit 1
}
usage() {
  sed -n '3,17p' "$0" | sed 's/^# \{0,1\}//' >&2
  exit 2
}
POLICY_RC=0
WORK=''
on_exit() {
  rc=$?
  # Only what this run created: the temporary policy file that keeps apt from starting services,
  # and the download folder.
  [ "$POLICY_RC" != 1 ] || rm -f /usr/sbin/policy-rc.d
  [ -z "$WORK" ] || rm -rf "$WORK"
  [ "$rc" -eq 0 ] || [ "$rc" -eq 2 ] || printf "\nError: setup stopped (exit %s). It is safe to run it again.\n" "$rc" >&2
}
trap on_exit EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
trap 'exit 129' HUP

[ "$(id -u)" -eq 0 ] || die "Run it as root (sudo)."
# Four octets, 0 to 255, no leading zeros, a single line: root later sources the file they go to.
valid_ipv4() {
  case "$1" in
    '' | *[!0-9.]*) return 1 ;;
  esac
  printf '%s\n' "$1" | awk -F. '
    { ok = (NF == 4) }
    { for (i = 1; i <= 4; i++) if ($i !~ /^(0|[1-9][0-9]{0,2})$/ || $i + 0 > 255) ok = 0 }
    END { exit !ok }'
}
valid_port() {
  case "$1" in
    '' | *[!0-9]*) return 1 ;;
  esac
  [ "$1" -ge 1 ] && [ "$1" -le 65535 ]
}
valid_key() {
  case "$1" in *'
'*) return 1 ;; esac
  printf '%s\n' "$1" | grep -Eq '^[A-Za-z0-9+/]{43}=$'
}

VPS_IP=''
VPS_KEY=''
DISK_GB=''
ALLOW_DOWNGRADE=0
while [ $# -gt 0 ]; do
  case "$1" in
    --vps-ip) [ $# -ge 2 ] || usage; VPS_IP=$2; shift 2 ;;
    --vps-public-key) [ $# -ge 2 ] || usage; VPS_KEY=$2; shift 2 ;;
    --disk-gb) [ $# -ge 2 ] || usage; DISK_GB=$2; shift 2 ;;
    --allow-downgrade) ALLOW_DOWNGRADE=1; shift ;;
    *) usage ;;
  esac
done
valid_ipv4 "$VPS_IP" || die "--vps-ip is required: the production VPS's public IPv4 address."
[ -z "$VPS_KEY" ] || valid_key "$VPS_KEY" || die "--vps-public-key is not a WireGuard public key (44 characters, ends in =)."
[ -z "$DISK_GB" ] || { case "$DISK_GB" in *[!0-9]* | "") false ;; *) [ "$DISK_GB" -le 100000 ] ;; esac; } || die "--disk-gb must be a number."

log "This machine"
# shellcheck source=/dev/null
. /etc/os-release
[ "${ID:-}" = ubuntu ] && [ "${VERSION_ID:-}" = 24.04 ] || die "Only Ubuntu 24.04 is supported (this is ${PRETTY_NAME:-unknown})."
[ "$(dpkg --print-architecture)" = amd64 ] || die "Only x86-64 is supported (apps are built on x86-64, so native modules match)."
[ -d /srv/codeqlick ] && die "/srv/codeqlick exists: this looks like the production VPS. Apps never run there."
[ -f "$HERE/firewall.sh" ] || die "Run the script from a checkout of the repository (deploy/runner/ is missing next to it)."

TUNNEL_VPS=${CQ_TUNNEL_VPS:-10.77.0.1}
TUNNEL_RUNNER=${CQ_TUNNEL_RUNNER:-10.77.0.2}
TUNNEL_PORT=${CQ_TUNNEL_PORT:-51820}
CADDY_PORT=${CQ_CADDY_PORT:-8080}
for a in "$TUNNEL_VPS" "$TUNNEL_RUNNER"; do valid_ipv4 "$a" || die "CQ_TUNNEL_VPS and CQ_TUNNEL_RUNNER must be IPv4 addresses (got: $a)."; done
for p in "$TUNNEL_PORT" "$CADDY_PORT"; do valid_port "$p" || die "CQ_TUNNEL_PORT and CQ_CADDY_PORT must be ports (got: $p)."; done

log "Packages"
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y -qq ca-certificates curl gnupg iptables iproute2 python3 wireguard-tools xfsprogs zstd >/dev/null

log "SSH ports (they stay open)"
# Ubuntu 24.04 starts sshd from ssh.socket, whose Listen lines can differ from sshd_config, so
# both are read. With no port found the script stops: it will not guess and risk locking you out.
ssh_ports=$({
  sshd -T 2>/dev/null | awk '$1 == "port" { print $2 }'
  systemctl show ssh.socket -p Listen --value 2>/dev/null | sed -n 's/^.*:\([0-9][0-9]*\) (Stream)$/\1/p'
} | sort -un | tr '\n' ' ' | sed 's/ $//')
[ -n "$ssh_ports" ] || die "No SSH port found (sshd -T and ssh.socket gave none). Install and start OpenSSH first: the firewall must know which port to leave open."
for p in $ssh_ports; do valid_port "$p" || die "Unexpected SSH port '$p'."; done
echo "SSH: $ssh_ports"

log "Settings: $ENV_FILE"
install -d -m 0755 "$CONF_DIR"
tmp=$(mktemp "$ENV_FILE.XXXXXX")
cat >"$tmp" <<ENV
# Written by deploy/runner/setup-runner.sh; read by the firewall and the check. No secrets.
CQ_VPS_IP=$VPS_IP
CQ_TUNNEL_VPS=$TUNNEL_VPS
CQ_TUNNEL_RUNNER=$TUNNEL_RUNNER
CQ_TUNNEL_PORT=$TUNNEL_PORT
CQ_CADDY_PORT=$CADDY_PORT
CQ_SSH_PORTS='$ssh_ports'
CQ_WG_IF=$WG_IF
CQ_BRIDGE=docker0
CQ_APPS_DIR=$MNT
ENV
chmod 0644 "$tmp"
mv "$tmp" "$ENV_FILE"

log "Firewall (before anything else: only SSH and WireGuard from now on)"
install -m 0755 "$HERE/firewall.sh" /usr/local/sbin/codeqlick-runner-firewall
install -m 0644 "$HERE/codeqlick-runner-firewall.service" /etc/systemd/system/codeqlick-runner-firewall.service
systemctl daemon-reload
systemctl enable codeqlick-runner-firewall.service >/dev/null 2>&1
systemctl restart codeqlick-runner-firewall.service

log "Docker $DOCKER_VERSION"
suffix="~ubuntu.$VERSION_ID~$VERSION_CODENAME"
dv="5:$DOCKER_VERSION-1$suffix"
cv="$CONTAINERD_VERSION-1$suffix"
if [ ! -s /etc/apt/keyrings/docker.asc ] || [ ! -f /etc/apt/sources.list.d/docker.sources ]; then
  install -d -m 0755 /etc/apt/keyrings
  curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc.new
  # Exactly one primary key, and it must be the one we expect (a file with a second key in it
  # would be trusted for the whole repository).
  records=$(gpg --show-keys --with-colons /etc/apt/keyrings/docker.asc.new | awk -F: '$1 == "pub" { n++ } END { print n + 0 }')
  fpr=$(gpg --show-keys --with-colons /etc/apt/keyrings/docker.asc.new | awk -F: '$1 == "fpr" { print $10; exit }')
  if [ "$records" != 1 ] || [ "$fpr" != "$DOCKER_KEY_FPR" ]; then
    rm -f /etc/apt/keyrings/docker.asc.new
    die "Docker's repository key file has $records primary keys and the fingerprint '$fpr', not the one expected. Nothing installed."
  fi
  mv /etc/apt/keyrings/docker.asc.new /etc/apt/keyrings/docker.asc
  chmod a+r /etc/apt/keyrings/docker.asc
  cat >/etc/apt/sources.list.d/docker.sources <<SRC
Types: deb
URIs: https://download.docker.com/linux/ubuntu
Suites: ${UBUNTU_CODENAME:-$VERSION_CODENAME}
Components: stable
Architectures: amd64
Signed-By: /etc/apt/keyrings/docker.asc
SRC
  apt-get update -qq
fi
# What is installed must be what the pins say: raising a pin and re-running upgrades, and the
# hold (which only keeps unattended upgrades away) is lifted for that one install and put back.
have_dv=$(dpkg-query -W -f='${Version}' docker-ce 2>/dev/null || true)
have_cv=$(dpkg-query -W -f='${Version}' containerd.io 2>/dev/null || true)
# An installed version newer than the pin means somebody upgraded by hand (or the pin went back):
# stop instead of silently downgrading a Docker that runs apps.
downgrade=""
[ "$ALLOW_DOWNGRADE" != 1 ] || downgrade="--allow-downgrades"
newer() { [ -n "$1" ] && dpkg --compare-versions "$1" gt "$2"; }
if [ "$ALLOW_DOWNGRADE" != 1 ]; then
  if newer "$have_dv" "$dv" || newer "$have_cv" "$cv"; then
    die "Installed docker-ce ${have_dv:-none} / containerd.io ${have_cv:-none} is newer than the pins ($dv, $cv). Raise the pins, or pass --allow-downgrade to go back."
  fi
fi
if [ "$have_dv" != "$dv" ] || [ "$have_cv" != "$cv" ]; then
  echo "Installing docker-ce $dv and containerd.io $cv (installed: ${have_dv:-none}, ${have_cv:-none})"
  # shellcheck disable=SC2086
  apt-get install -y -qq --allow-change-held-packages $downgrade "docker-ce=$dv" "docker-ce-cli=$dv" "containerd.io=$cv" >/dev/null
fi
apt-mark hold docker-ce docker-ce-cli containerd.io >/dev/null

log "gVisor release $GVISOR_RELEASE"
if ! runsc --version 2>/dev/null | grep -q "release-$GVISOR_RELEASE\$"; then
  WORK=$(mktemp -d)
  curl -fsSL -o "$WORK/gvisor.tar.zstd" "https://storage.googleapis.com/gvisor/releases/release/$GVISOR_RELEASE/x86_64/gvisor.tar.zstd"
  echo "$GVISOR_SHA512  $WORK/gvisor.tar.zstd" | sha512sum -c - >/dev/null || die "The gVisor download does not match its checksum. Nothing installed."
  tar --zstd -xf "$WORK/gvisor.tar.zstd" -C /usr/local/bin
  rm -rf "$WORK"
  WORK=''
fi
runsc --version | head -n 1

log "Docker settings: closed bridge, no IPv6, public DNS, runsc (Systrap)"
# Docker starts only if the firewall has just been applied: without the rules it refuses to start.
install -d -m 0755 /etc/systemd/system/docker.service.d
cat >/etc/systemd/system/docker.service.d/codeqlick-firewall.conf <<'DROPIN'
# Docker never starts without the apps' firewall (architecture 8.5): if the rules can't be
# applied, Docker doesn't start, and no app runs unprotected.
[Service]
ExecStartPre=/usr/local/sbin/codeqlick-runner-firewall
DROPIN
systemctl daemon-reload
install -d -m 0755 /etc/docker
tmp=$(mktemp /etc/docker/daemon.json.XXXXXX)
cat >"$tmp" <<'JSON'
{
  "icc": false,
  "ipv6": false,
  "live-restore": true,
  "userland-proxy": false,
  "dns": ["1.1.1.1", "9.9.9.9"],
  "log-driver": "local",
  "log-opts": { "max-size": "10m", "max-file": "3" },
  "runtimes": {
    "runsc": {
      "path": "/usr/local/bin/runsc",
      "runtimeArgs": ["--platform=systrap"]
    }
  }
}
JSON
chmod 0644 "$tmp"
if cmp -s "$tmp" /etc/docker/daemon.json 2>/dev/null; then
  rm -f "$tmp"
else
  # Only this machine's own file; the first version is kept once. `icc` needs a restart: fine
  # here, where nothing runs yet (live-restore keeps containers up through later restarts).
  [ ! -f /etc/docker/daemon.json ] || [ -f /etc/docker/daemon.json.before-codeqlick ] || cp -p /etc/docker/daemon.json /etc/docker/daemon.json.before-codeqlick
  mv "$tmp" /etc/docker/daemon.json
  systemctl restart docker
fi
systemctl enable docker >/dev/null 2>&1
for _ in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15; do
  docker info >/dev/null 2>&1 && break
  sleep 1
done
docker info --format '{{json .Runtimes}}' | grep -q '"runsc"' || die "Docker did not pick up the runsc runtime."
# The restart rebuilt Docker's chains: put the firewall's jumps back on top (it also does so
# on its own, through PartOf).
systemctl restart codeqlick-runner-firewall.service

log "Filesystem with quotas: $MNT"
if [ ! -f "$IMG" ]; then
  # A leftover of a stopped run would count as used space: remove it first.
  rm -f "$IMG.new"
  avail=$(df -BG --output=avail /var/lib | tail -n 1 | tr -dc '0-9')
  [ -n "$avail" ] || die "Could not read the free space of /var/lib."
  if [ -z "$DISK_GB" ]; then
    DISK_GB=$((avail * 6 / 10))
  fi
  min=${CQ_MIN_DISK_GB:-10}
  [ "$DISK_GB" -ge "$min" ] || die "Not enough free space for the apps' disks (needs at least $min GB; $avail GB free; pass --disk-gb)."
  [ "$DISK_GB" -le $((avail - 5)) ] || die "--disk-gb $DISK_GB does not fit: $avail GB are free and 5 GB must stay free for the system."
  # Built under another name and moved into place, so a stopped run never leaves a half-made image
  # where the next run would trust it. The space is really reserved (not sparse).
  fallocate -l "${DISK_GB}G" "$IMG.new"
  chmod 600 "$IMG.new"
  mkfs.xfs -q -L cqapps "$IMG.new"
  mv "$IMG.new" "$IMG"
  echo "Created $IMG (${DISK_GB} GB)."
fi
[ -d "$MNT" ] || install -d -m 0755 "$MNT"
if ! mountpoint -q "$MNT"; then
  # While the image isn't mounted, an immutable empty folder keeps anything from being written to
  # the system disk under that name.
  [ -z "$(ls -A "$MNT")" ] || die "$MNT is not empty and nothing is mounted on it."
  chattr +i "$MNT" 2>/dev/null || echo "Note: could not mark $MNT immutable."
fi
grep -q "^$IMG " /etc/fstab || echo "$IMG $MNT xfs loop,prjquota,noatime,nodev,nosuid,nofail 0 0" >>/etc/fstab
systemctl daemon-reload
mountpoint -q "$MNT" || mount "$MNT"
mountpoint -q "$MNT" || die "$MNT is not mounted."
findmnt -no OPTIONS "$MNT" | grep -q prjquota || die "$MNT is mounted without project quotas."
install -m 0755 "$HERE/quota.sh" /usr/local/sbin/codeqlick-runner-quota

log "WireGuard ($WG_IF, $TUNNEL_RUNNER)"
install -d -m 0700 /etc/wireguard
if [ ! -s "$WG_KEY" ]; then
  (umask 077 && wg genkey >"$WG_KEY")
fi
chmod 600 "$WG_KEY"
# A re-run without --vps-public-key keeps the peer that is already configured: the tunnel must not
# lose its peer because the command was repeated.
old_key=''
if [ -f "$WG_CONF" ] && head -n 1 "$WG_CONF" | grep -q 'Managed by codeqlick'; then
  old_key=$(sed -n 's/^PublicKey = //p' "$WG_CONF" | head -n 1)
fi
if [ -z "$VPS_KEY" ] && [ -n "$old_key" ]; then
  if valid_key "$old_key"; then
    VPS_KEY=$old_key
    echo "Keeping the peer already in $WG_CONF (public key $VPS_KEY); pass --vps-public-key to replace it."
  fi
elif [ -n "$VPS_KEY" ] && [ -n "$old_key" ] && [ "$old_key" != "$VPS_KEY" ]; then
  echo "Replacing the peer $old_key with $VPS_KEY."
fi
tmp=$(mktemp "$WG_CONF.XXXXXX")
(
  umask 077
  {
    echo "# Managed by codeqlick deploy/runner/setup-runner.sh"
    echo "[Interface]"
    echo "Address = $TUNNEL_RUNNER/30"
    echo "ListenPort = $TUNNEL_PORT"
    echo "PrivateKey = $(cat "$WG_KEY")"
    if [ -n "$VPS_KEY" ]; then
      echo
      echo "[Peer]"
      echo "PublicKey = $VPS_KEY"
      echo "AllowedIPs = $TUNNEL_VPS/32"
    fi
  } >"$tmp"
)
chmod 600 "$tmp"
mv "$tmp" "$WG_CONF"
if ip link show "$WG_IF" >/dev/null 2>&1; then
  strip=$(mktemp)
  wg-quick strip "$WG_IF" >"$strip"
  wg syncconf "$WG_IF" "$strip"
  rm -f "$strip"
else
  systemctl enable --now "wg-quick@$WG_IF" >/dev/null 2>&1
fi
systemctl enable "wg-quick@$WG_IF" >/dev/null 2>&1

log "Caddy $CADDY_VERSION (only on $TUNNEL_RUNNER:$CADDY_PORT)"
caddy_changed=0
have_caddy=$(dpkg-query -W -f='${Version}' caddy 2>/dev/null || true)
if [ "$ALLOW_DOWNGRADE" != 1 ] && newer "$have_caddy" "$CADDY_VERSION"; then
  die "Installed Caddy $have_caddy is newer than the pin ($CADDY_VERSION). Raise the pin, or pass --allow-downgrade to go back."
fi
case "$have_caddy" in
  "$CADDY_VERSION" | "$CADDY_VERSION"-*) ;;
  *)
    echo "Installing Caddy $CADDY_VERSION (installed: ${have_caddy:-none})"
    WORK=$(mktemp -d)
    curl -fsSL -o "$WORK/caddy.deb" "https://github.com/caddyserver/caddy/releases/download/v$CADDY_VERSION/caddy_${CADDY_VERSION}_linux_amd64.deb"
    echo "$CADDY_SHA256  $WORK/caddy.deb" | sha256sum -c - >/dev/null || die "The Caddy download does not match its checksum. Nothing installed."
    # The package starts Caddy on port 80 when it is installed: not here (the firewall is up too).
    [ ! -e /usr/sbin/policy-rc.d ] || die "/usr/sbin/policy-rc.d already exists; remove it and run again."
    POLICY_RC=1
    printf '#!/bin/sh\nexit 101\n' >/usr/sbin/policy-rc.d
    chmod 0755 /usr/sbin/policy-rc.d
    # shellcheck disable=SC2086
    apt-get install -y -qq --allow-change-held-packages $downgrade -o Dpkg::Options::=--force-confold "$WORK/caddy.deb" >/dev/null || die "Installing Caddy failed."
    rm -f /usr/sbin/policy-rc.d
    POLICY_RC=0
    rm -rf "$WORK"
    WORK=''
    caddy_changed=1
    ;;
esac
apt-mark hold caddy >/dev/null
install -d -m 0755 /etc/caddy
if ! head -n 1 /etc/caddy/Caddyfile 2>/dev/null | grep -q 'Managed by codeqlick'; then
  [ ! -f /etc/caddy/Caddyfile ] || [ -f /etc/caddy/Caddyfile.package ] || cp -p /etc/caddy/Caddyfile /etc/caddy/Caddyfile.package
fi
tmp=$(mktemp /etc/caddy/Caddyfile.XXXXXX)
cat >"$tmp" <<CADDY
# Managed by codeqlick deploy/runner/setup-runner.sh. The runner changes the routes through the
# admin API (localhost only); this file is only where Caddy starts from.
{
	auto_https off
	admin 127.0.0.1:2019
	servers {
		trusted_proxies static $TUNNEL_VPS/32
	}
}

http://$TUNNEL_RUNNER:$CADDY_PORT {
	bind $TUNNEL_RUNNER
	respond /__cq_runner "ok" 200
	respond "No app is running here." 404
}
CADDY
chmod 0644 "$tmp"
/usr/bin/caddy validate --config "$tmp" --adapter caddyfile >/dev/null 2>&1 || {
  rm -f "$tmp"
  die "Caddy rejects its own configuration."
}
changed=$caddy_changed
cmp -s "$tmp" /etc/caddy/Caddyfile 2>/dev/null || changed=1
mv "$tmp" /etc/caddy/Caddyfile
install -d -m 0755 /etc/systemd/system/caddy.service.d
cat >/etc/systemd/system/caddy.service.d/codeqlick.conf <<'DROPIN'
# Caddy listens on the tunnel's address, so it starts after wg0 and restarts with it.
[Unit]
Wants=wg-quick@wg0.service
After=wg-quick@wg0.service
PartOf=wg-quick@wg0.service
DROPIN
systemctl daemon-reload
systemctl enable caddy >/dev/null 2>&1
if systemctl is-active --quiet caddy; then
  [ "$changed" = 0 ] || systemctl restart caddy
else
  systemctl start caddy
fi

log "Image of the apps and checks"
docker pull -q "$NODE_IMAGE" >/dev/null
if ! sh "$HERE/check-runner.sh" --local; then
  echo "The local check failed: do not use this machine yet." >&2
  exit 1
fi

pub=$(wg pubkey <"$WG_KEY")
echo
echo "This machine's WireGuard PUBLIC key (the private one never leaves it):"
echo
echo "  $pub"
echo
if [ -z "$VPS_KEY" ]; then
  echo "Next, on the production VPS:"
  echo "  sudo sh /srv/codeqlick/deploy/runner/vps-tunnel.sh install --runner-ip <this machine's public IP> --runner-public-key $pub"
  echo "It prints the VPS's public key; then run this script here again with --vps-public-key <that key>."
else
  echo "Tunnel configured. Prove it, here: sudo sh $HERE/check-runner.sh"
fi
