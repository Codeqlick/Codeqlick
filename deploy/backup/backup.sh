#!/bin/sh
# Dumps the database to /backups on start and then every BACKUP_INTERVAL_HOURS, deleting dumps
# older than BACKUP_KEEP_DAYS, and copies the uploaded files to /backups/uploads. Runs as the
# `backup` service of docker-compose.prod.yml; the connection comes from the standard PG*
# variables. deploy/backup/test-backup.sh checks what stays in the copy and what leaves it.
set -eu
umask 077

backups="${BACKUP_PATH:-/backups}"
uploads="${UPLOADS_PATH:-/uploads}"

interval_hours="${BACKUP_INTERVAL_HOURS:-24}"
keep_days="${BACKUP_KEEP_DAYS:-14}"
menu_keep_days="${MENU_DELETED_KEEP_DAYS:-30}"

# Whether the uploads are still the volume the copy was made from. The API writes the volume's id
# (uploads/.volume-id); a different one means it was replaced, so what is missing from it was lost,
# not deleted, and only a person can say when the copy is safe to compare again.
same_uploads_volume() {
  [ -f "$uploads/.volume-id" ] || return 1
  if [ ! -f "$backups/uploads-volume-id" ]; then
    cp "$uploads/.volume-id" "$backups/uploads-volume-id" || return 1
  fi
  if ! cmp -s "$uploads/.volume-id" "$backups/uploads-volume-id"; then
    # deploy/monitor/monitor.sh alerts while this file exists. Not the container's healthcheck:
    # that would fail every release.
    : >"$backups/expiry-blocked"
    echo "uploads volume replaced: nothing expires until uploads-volume-id is removed from the backups (deploy/README.md)" >&2
    return 1
  fi
  rm -f "$backups/expiry-blocked"
}

# Menu photos and logos are people's own pictures, so unlike the other uploads a deleted one does
# not stay in the copy: it is set aside in uploads-deleted/ and removed after `menu_keep_days`. The
# privacy policy promises this; change both together. Set aside rather than removed at once, so a
# mistake or an older database dump can still be restored.
# $1: whether this cycle's copy succeeded; a source that can't be read proves nothing.
expire_deleted_menu_files() {
  mirror="$backups/uploads/menus"
  aside="$backups/uploads-deleted/menus"
  if [ "$1" = true ] && [ -d "$mirror" ] && [ -d "$uploads/menus" ] && same_uploads_volume; then
    find "$mirror" -type f | while IFS= read -r path; do
      name="${path#"$mirror"/}"
      [ -e "$uploads/menus/$name" ] && continue
      mkdir -p "$aside/$(dirname "$name")"
      # The days count from now, not from when the photo was uploaded.
      mv "$path" "$aside/$name" && touch "$aside/$name"
    done
  fi
  if [ -d "$aside" ]; then
    find "$aside" -type f -mtime +"$((menu_keep_days - 1))" -delete
  fi
  # Folders left empty; rmdir refuses the others.
  for dir in "$mirror"/* "$aside"/*; do
    [ -d "$dir" ] && rmdir "$dir" 2>/dev/null || true
  done
}

while true; do
  file="$backups/codeqlick-$(date -u +%Y%m%dT%H%M%SZ).dump"
  if pg_dump --format=custom --file="$file.tmp"; then
    mv "$file.tmp" "$file"
    echo "backup written: $file ($(du -h "$file" | cut -f1))"
    # Old dumps are only removed after a new one succeeded, so a failing database never
    # leaves the folder empty.
    find "$backups" -name 'codeqlick-*.dump' -mtime +"$keep_days" -delete
  else
    rm -f "$file.tmp"
    echo "backup FAILED" >&2
  fi

  # Uploaded files (images, and project files in project-files/) never change once written, so
  # new ones are added to a mirror instead of being archived again every day. A file deleted from
  # the admin panel stays recoverable here; menu photos and logos expire (above). No `-p`: this
  # container runs as another user than the API that owns the files, so preserving ownership
  # would print a warning per file; a copy is always newer than its source, which `-u` needs.
  copied=false
  if [ -d "$uploads" ]; then
    mkdir -p "$backups/uploads"
    if cp -Ru "$uploads/." "$backups/uploads/"; then
      copied=true
      echo "uploads mirrored: $(find "$backups/uploads" -type f | wc -l) files"
    else
      echo "uploads mirror FAILED" >&2
    fi
  fi
  expire_deleted_menu_files "$copied" || echo "expiry of deleted menu files FAILED" >&2
  sleep "$((interval_hours * 3600))"
done
