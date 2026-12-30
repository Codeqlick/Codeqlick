#!/bin/sh
# Brings Codeqlick's own Nginx sites on the production server to their described state
# (architecture 8.6, part 4). Run it as root on that server, from the checkout (/srv/codeqlick).
# The first time, and whenever you want to see what a run would do, add --check --diff: it
# changes nothing and shows every difference.
#
#   cd /srv/codeqlick && sudo sh deploy/production/run.sh --check --diff
#   cd /srv/codeqlick && sudo sh deploy/production/run.sh
#
# Anything given is passed to ansible-playbook. A release never runs this: it needs root, and
# GitHub's key has none. It is not the apps' machine's deploy/runner/run.sh; each refuses on the
# other's machine.
#
# Before the playbook it installs Ansible (deploy/ansible-install.sh: the package python3-venv if
# missing, then Ansible at an exact version in /opt/codeqlick-ansible, every file checked against
# the hashes in deploy/runner/ansible/requirements.txt). That is all it changes by itself. A second
# run while one is going is refused (a lock on /run/codeqlick-production.lock).
set -eu

HERE=$(cd "$(dirname "$0")" && pwd)
ROOT=$(cd "$HERE/../.." && pwd)
[ "$(id -u)" -eq 0 ] || { echo "Run it as root (sudo)." >&2; exit 1; }
[ ! -e /etc/codeqlick-runner ] || { echo "This is the apps' machine: use deploy/runner/run.sh." >&2; exit 1; }
[ -r "$ROOT/.env" ] || { echo "$ROOT/.env not found: this is not the production server's checkout." >&2; exit 1; }

# One run at a time, check mode included (a check during a real run would read half-written files
# and the journal). The lock is on a file descriptor the playbook inherits, so it is held until the
# whole run ends, also when the SSH session that started it dropped and the run kept going.
exec 9>/run/codeqlick-production.lock
flock -n 9 || { echo "Another run of this playbook is in progress (or still running after a dropped SSH session): wait for it to finish." >&2; exit 1; }

# shellcheck source=../ansible-install.sh
. "$ROOT/deploy/ansible-install.sh"
install_ansible "$ROOT/deploy/runner/ansible/requirements.txt"

# The checkout, to the playbook through the environment (never a file or an option).
CQ_ROOT=$ROOT
export CQ_ROOT
cd "$HERE/ansible"
export LC_ALL=C.UTF-8
exec "$ANSIBLE_VENV/bin/ansible-playbook" site.yml "$@"
