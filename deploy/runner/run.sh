#!/bin/sh
# Sets up (or brings back to its described state) the apps' machine, architecture 8.5. Run it as
# root on that machine, from a checkout of the repository, never on the production VPS:
#
#   sudo git clone https://github.com/Codeqlick/Codeqlick.git /opt/codeqlick-runner
#   sudo sh /opt/codeqlick-runner/deploy/runner/run.sh --vps-ip <the production VPS's public IP>
#   ... then, once the VPS has this machine's public key (deploy/README.md):
#   sudo sh /opt/codeqlick-runner/deploy/runner/run.sh --vps-ip <ip> --vps-public-key <key>
#
# Options:
#   --vps-ip IP            the production VPS's public IPv4 address (required)
#   --vps-public-key KEY   the VPS's WireGuard PUBLIC key (a re-run without it keeps the peer)
#   --disk-gb N            size of the filesystem for apps' disks (default: 60% of the free space)
# Anything else goes to ansible-playbook: --check --diff shows what would change, -e
# runner_allow_downgrade=true accepts a pin older than what is installed.
#
# It installs Ansible (deploy/ansible-install.sh: exact version, every file checked against the
# hashes in ansible/requirements.txt) into its own virtual environment and runs the playbook on this
# machine.
set -eu

HERE=$(cd "$(dirname "$0")" && pwd)
[ "$(id -u)" -eq 0 ] || { echo "Run it as root (sudo)." >&2; exit 1; }

CQ_VPS_IP='' CQ_VPS_PUBLIC_KEY='' CQ_DISK_GB=''
n=$#
while [ "$n" -gt 0 ]; do
  case $1 in
    --vps-ip | --vps-public-key | --disk-gb)
      [ "$n" -ge 2 ] || { sed -n '3,15p' "$0" | sed 's/^# \{0,1\}//' >&2; exit 2; }
      case $1 in
        --vps-ip) CQ_VPS_IP=$2 ;;
        --vps-public-key) CQ_VPS_PUBLIC_KEY=$2 ;;
        --disk-gb) CQ_DISK_GB=$2 ;;
      esac
      shift 2
      n=$((n - 2))
      ;;
    *) set -- "$@" "$1"; shift; n=$((n - 1)) ;;
  esac
done
# Before anything is installed (the playbook checks again).
[ ! -e /srv/codeqlick ] || { echo "/srv/codeqlick exists: this looks like the production VPS. Apps never run there." >&2; exit 1; }
[ -n "$CQ_VPS_IP" ] || { echo "--vps-ip is required: the production VPS's public IPv4 address." >&2; exit 2; }
export CQ_VPS_IP CQ_VPS_PUBLIC_KEY CQ_DISK_GB

# shellcheck source=../ansible-install.sh
. "$HERE/../ansible-install.sh"
install_ansible "$HERE/ansible/requirements.txt"

cd "$HERE/ansible"
export LC_ALL=C.UTF-8
exec "$ANSIBLE_VENV/bin/ansible-playbook" site.yml "$@"
