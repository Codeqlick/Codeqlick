#!/bin/sh
# Installs Ansible for the machine's playbook (architecture 8.6): sourced by deploy/runner/run.sh
# (the apps' machine) and deploy/production/run.sh (production), which share one set of pins.
#   . deploy/ansible-install.sh; install_ansible <requirements file with hashes>
# Exact version, into its own virtual environment; pip refuses any file whose hash isn't listed.
ANSIBLE_VENV=/opt/codeqlick-ansible

install_ansible() {
  # Only python3-venv, only if missing, and only if installing it touches nothing already installed:
  # apt-get -s first, and the run stops when the plan would upgrade or remove any package (the
  # dependencies of the package may be upgraded even with --no-upgrade). needrestart is suspended,
  # so no service is restarted on a live server.
  dpkg -s python3-venv >/dev/null 2>&1 || {
    echo "Installing the package python3-venv (first time only)..."
    apt-get update -qq
    plan=$(apt-get -s install --no-upgrade python3-venv) || { echo "apt-get can't plan the install of python3-venv." >&2; return 1; }
    if printf '%s\n' "$plan" | grep -qE '^Remv |^Inst [^ ]+ \['; then
      echo "Installing python3-venv would upgrade or remove packages already installed. Run 'apt-get -s install python3-venv' to see which, deal with them yourself, and run this again." >&2
      return 1
    fi
    NEEDRESTART_SUSPEND=1 DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --no-upgrade python3-venv >/dev/null
  }
  [ -x "$ANSIBLE_VENV/bin/pip" ] || {
    echo "Making Ansible's own folder, $ANSIBLE_VENV..."
    python3 -m venv "$ANSIBLE_VENV"
  }
  # Installed again only when the pins change.
  cmp -s "$1" "$ANSIBLE_VENV/requirements.txt" || {
    echo "Installing Ansible (about 60 MB; it can take a few minutes and shows nothing until it ends)..."
    "$ANSIBLE_VENV/bin/pip" install -q --require-hashes --only-binary :all: -r "$1"
    cp "$1" "$ANSIBLE_VENV/requirements.txt"
    echo "Ansible is installed."
  }
}
