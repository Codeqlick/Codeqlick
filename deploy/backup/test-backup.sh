#!/bin/sh
# Checks what backup.sh keeps in its copy of the uploads and what expires, with stand-ins for
# pg_dump and sleep, so it runs one cycle and needs no database. CI runs it ("Shell scripts").
set -eu

here=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
mkdir "$work/bin" "$work/backups" "$work/uploads"

cat >"$work/bin/pg_dump" <<'STUB'
#!/bin/sh
for arg in "$@"; do
  case "$arg" in --file=*) : >"${arg#--file=}" ;; esac
done
STUB
# The script sleeps between cycles; failing here ends it after the first one.
printf '#!/bin/sh\nexit 1\n' >"$work/bin/sleep"
chmod +x "$work/bin/pg_dump" "$work/bin/sleep"

run_once() {
  PATH="$work/bin:$PATH" BACKUP_PATH="$work/backups" UPLOADS_PATH="$work/uploads" \
    sh "$here/backup.sh" >"$work/log" 2>&1 || true
  if grep -q FAILED "$work/log"; then
    cat "$work/log"
    exit 1
  fi
}

fail() {
  echo "FAIL: $1" >&2
  cat "$work/log" >&2
  find "$work/backups" >&2
  exit 1
}

up="$work/uploads"
copy="$work/backups/uploads"
aside="$work/backups/uploads-deleted"

mkdir -p "$up/menus/a" "$up/menus/b"
: >"$up/picture.webp"
: >"$up/menus/a/kept.webp"
: >"$up/menus/a/removed.webp"
: >"$up/menus/b/gone.webp"
# Uploaded long ago: the days must count from the deletion, not from the upload.
touch -t 202001010000 "$up/menus/a/removed.webp"
run_once
[ -f "$copy/menus/a/removed.webp" ] || fail "a menu photo is copied"
[ -f "$copy/picture.webp" ] || fail "an upload is copied"

rm -r "$up/picture.webp" "$up/menus/a/removed.webp" "$up/menus/b"
run_once
[ -f "$copy/menus/a/kept.webp" ] || fail "a photo still in use stays"
[ ! -e "$copy/menus/a/removed.webp" ] || fail "a deleted menu photo leaves the copy"
[ -f "$aside/menus/a/removed.webp" ] || fail "a deleted menu photo is set aside, not lost at once"
[ -f "$aside/menus/b/gone.webp" ] || fail "a deleted menu's photos are set aside"
[ ! -e "$copy/menus/b" ] || fail "the empty folder of a deleted menu goes"
[ -f "$copy/picture.webp" ] || fail "other deleted uploads stay recoverable"

# Twenty days on it is still there; after thirty-one it is gone.
age() { # age <days> <file>; BusyBox touch has no "days ago"
  touch -t "$(date -d "@$(($(date +%s) - $1 * 86400))" +%Y%m%d%H%M)" "$2"
}
age 20 "$aside/menus/a/removed.webp"
age 31 "$aside/menus/b/gone.webp"
run_once
[ -f "$aside/menus/a/removed.webp" ] || fail "kept while inside the 30 days"
[ ! -e "$aside/menus/b" ] || fail "removed after 30 days, with its folder"

# A source without the menus folder (a volume that didn't mount) moves nothing.
rm -r "$up/menus"
run_once
[ -f "$copy/menus/a/kept.webp" ] || fail "a missing source folder must not empty the copy"

echo "backup copy: all checks passed"
