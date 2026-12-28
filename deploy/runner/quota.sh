#!/bin/sh
# Disk quota of one app instance (architecture 8.5, "Disk of an app"). Installed as
# /usr/local/sbin/codeqlick-runner-quota by setup-runner.sh; the runner (a later slice) calls it.
#
#   codeqlick-runner-quota set DIR PROJECT_ID MEGABYTES [INODES]   create or change the quota
#   codeqlick-runner-quota clear DIR PROJECT_ID                    remove it
#   codeqlick-runner-quota show                                    report every quota in use
#
# DIR must be inside the quota filesystem (/var/lib/codeqlick-runner). Everything below DIR,
# files created later included, counts towards the limit, which is a hard one. PROJECT_ID is a
# number, unique per instance, between 1000 and 4294967294. INODES defaults to 250000.
set -eu
ENV_FILE=${CQ_RUNNER_ENV:-/etc/codeqlick-runner/runner.env}
# shellcheck source=/dev/null
[ ! -r "$ENV_FILE" ] || . "$ENV_FILE"
MNT=${CQ_APPS_DIR:-/var/lib/codeqlick-runner}

usage() {
  sed -n '3,10p' "$0" | sed 's/^# \{0,1\}//' >&2
  exit 2
}
number() { printf '%s\n' "$1" | grep -Eq '^[0-9]{1,10}$'; }

inside() {
  # The folder must exist and, with links resolved, lie strictly inside the quota filesystem.
  real=$(cd "$1" 2>/dev/null && pwd -P) || {
    echo "$1 is not a folder." >&2
    exit 1
  }
  case "$real" in
    "$MNT"/?*) ;;
    *)
      echo "$real is not inside $MNT." >&2
      exit 1
      ;;
  esac
  printf '%s\n' "$real"
}

projectid() {
  number "$1" && [ "$1" -ge 1000 ] && [ "$1" -le 4294967294 ] || {
    echo "PROJECT_ID must be a number between 1000 and 4294967294." >&2
    exit 2
  }
}

# A folder on the system disk would take a quota without enforcing anything: refuse.
need_quota_fs() {
  if mountpoint -q "$MNT" && findmnt -no OPTIONS "$MNT" | grep -q prjquota; then return 0; fi
  echo "$MNT is not a mounted filesystem with project quotas (is the image mounted? see /etc/fstab)." >&2
  exit 1
}

[ $# -ge 1 ] || usage
need_quota_fs
case "$1" in
  set)
    [ $# -ge 4 ] && [ $# -le 5 ] || usage
    projectid "$3"
    number "$4" && [ "$4" -ge 1 ] && [ "$4" -le 1048576 ] || {
      echo "MEGABYTES must be a number between 1 and 1048576." >&2
      exit 2
    }
    inodes=${5:-250000}
    number "$inodes" || usage
    dir=$(inside "$2")
    xfs_quota -x -c "project -s -p $dir $3" "$MNT" >/dev/null
    xfs_quota -x -c "limit -p bhard=${4}m ihard=$inodes $3" "$MNT"
    ;;
  clear)
    [ $# -eq 3 ] || usage
    projectid "$3"
    dir=$(inside "$2")
    xfs_quota -x -c "limit -p bhard=0 ihard=0 $3" "$MNT"
    xfs_quota -x -c "project -C -p $dir $3" "$MNT" >/dev/null
    ;;
  show)
    xfs_quota -x -c 'report -p -b -i -h' "$MNT"
    ;;
  *) usage ;;
esac
