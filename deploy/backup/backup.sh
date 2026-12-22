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

# Menu photos and logos are people's own pictures, so unlike the other uploads a deleted one does
# not stay in the copy: it is set aside in uploads-deleted/ and removed after `menu_keep_days`. The
# privacy policy promises this; change both together. Set aside rather than removed at once, so a
# mistake or an older database dump can still be restored.
expire_deleted_menu_files() {
  mirror="$backups/uploads/menus"
  aside="$backups/uploads-deleted/menus"
  # A source without the folder is a missing volume, not proof that everything was deleted.
  if [ -d "$mirror" ] && [ -d "$uploads/menus" ]; then
    find "$mirror" -type f | while IFS= read -r path; do
      name="${path#"$mirror"/}"
      [ -e "$uploads/menus/$name" ] && continue
      mkdir -p "$aside/$(dirname "$name")"
      mv "$path" "$aside/$name"
      # The days count from now, not from when the photo was uploaded.
      touch "$aside/$name"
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
  if [ -d "$uploads" ]; then
    mkdir -p "$backups/uploads"
    if cp -Ru "$uploads/." "$backups/uploads/"; then
      echo "uploads mirrored: $(find "$backups/uploads" -type f | wc -l) files"
    else
      echo "uploads mirror FAILED" >&2
    fi
  fi
  expire_deleted_menu_files || echo "expiry of deleted menu files FAILED" >&2
  sleep "$((interval_hours * 3600))"
done
