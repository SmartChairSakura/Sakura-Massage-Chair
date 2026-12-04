#!/usr/bin/env bash
set -euo pipefail

# Daily PostgreSQL backup script for Hostinger KVM 2 (replaces Supabase Pro PITR).
# Supports either Docker Supabase (`supabase-db` container) or direct `DATABASE_URL`.
# Optionally uploads encrypted/compressed backups to Cloudflare R2 / S3 via `rclone`.
# Example crontab entry (daily at 03:15 WIB = 20:15 UTC):
# 15 20 * * * BACKUP_DIR=/opt/sakura/backups DB_CONTAINER=supabase-db RCLONE_REMOTE=r2:sakura-backups /opt/sakura/scripts/vps/backup-supabase-r2.sh >> /var/log/sakura-backup.log 2>&1

BACKUP_DIR="${BACKUP_DIR:-/var/backups/sakura}"
RETENTION_DAYS="${RETENTION_DAYS:-14}"
DB_CONTAINER="${DB_CONTAINER:-supabase-db}"
PGUSER="${PGUSER:-postgres}"
PGDATABASE="${PGDATABASE:-postgres}"
DATABASE_URL="${DATABASE_URL:-}"
RCLONE_REMOTE="${RCLONE_REMOTE:-}"

mkdir -p "$BACKUP_DIR"

STAMP=$(date -u +"%Y%m%d_%H%M%SZ")
OUT_FILE="${BACKUP_DIR}/sakura_pg_${STAMP}.sql.gz"

if [[ -n "$DATABASE_URL" ]]; then
  echo "[${STAMP}] Dumping PostgreSQL via DATABASE_URL -> ${OUT_FILE}"
  pg_dump "$DATABASE_URL" --no-owner --no-privileges | gzip -9 > "$OUT_FILE"
else
  echo "[${STAMP}] Dumping PostgreSQL from Docker container '${DB_CONTAINER}' -> ${OUT_FILE}"
  docker exec "$DB_CONTAINER" pg_dump -U "$PGUSER" -d "$PGDATABASE" --no-owner --no-privileges | gzip -9 > "$OUT_FILE"
fi

if [[ ! -s "$OUT_FILE" ]]; then
  echo "[${STAMP}] ERROR: Backup file is empty: ${OUT_FILE}" >&2
  rm -f "$OUT_FILE"
  exit 1
fi

SIZE_BYTES=$(wc -c < "$OUT_FILE")
echo "[${STAMP}] Backup created (${SIZE_BYTES} bytes): ${OUT_FILE}"

if [[ -n "$RCLONE_REMOTE" ]]; then
  if command -v rclone >/dev/null 2>&1; then
    echo "[${STAMP}] Syncing ${OUT_FILE} to ${RCLONE_REMOTE}..."
    rclone copy "$OUT_FILE" "$RCLONE_REMOTE"
    echo "[${STAMP}] Offsite upload complete."
  else
    echo "[${STAMP}] WARNING: RCLONE_REMOTE is set but 'rclone' is not installed; skipping offsite upload." >&2
  fi
fi

# Prune local archives older than RETENTION_DAYS
find "$BACKUP_DIR" -type f -name "sakura_pg_*.sql.gz" -mtime "+${RETENTION_DAYS}" -delete
echo "[${STAMP}] Cleanup complete (retained last ${RETENTION_DAYS} days)."
