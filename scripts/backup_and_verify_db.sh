#!/usr/bin/env bash
set -euo pipefail

# OneShip Encrypted PostgreSQL Backup & Verification Script
# Creates an AES-256-CBC encrypted pg_dump (.sql.enc) + SHA-256 checksum (.sha256),
# then verifies integrity and valid SQL dump header by decrypting to stdout
# without touching or resetting the live database.

if [[ -z "${DATABASE_URL:-}" ]]; then
  echo "ERROR: DATABASE_URL environment variable is required." >&2
  exit 1
fi

if [[ -z "${BACKUP_ENCRYPTION_KEY:-}" ]]; then
  echo "ERROR: BACKUP_ENCRYPTION_KEY environment variable is required." >&2
  exit 1
fi

if [[ -n "${PG_DUMP_BIN:-}" ]]; then
  PG_DUMP="$PG_DUMP_BIN"
elif [[ -x "/Applications/Postgres.app/Contents/Versions/latest/bin/pg_dump" ]]; then
  PG_DUMP="/Applications/Postgres.app/Contents/Versions/latest/bin/pg_dump"
else
  PG_DUMP="pg_dump"
fi

for cmd in "$PG_DUMP" openssl; do
  if ! command -v "$cmd" >/dev/null 2>&1; then
    echo "ERROR: Required command '$cmd' not found." >&2
    exit 1
  fi
done

BACKUP_DIR="${1:-${BACKUP_DIR:-./backups}}"
mkdir -p "$BACKUP_DIR"

TIMESTAMP="$(date -u +"%Y%m%dT%H%M%SZ")"
BASE_NAME="oneship_db_${TIMESTAMP}"
ENC_FILE="${BACKUP_DIR}/${BASE_NAME}.sql.enc"
SHA_FILE="${ENC_FILE}.sha256"

echo "[1/3] Dumping and encrypting database to ${ENC_FILE}..."
"$PG_DUMP" "$DATABASE_URL" --no-owner --no-acl \
  | openssl enc -aes-256-cbc -pbkdf2 -salt -pass env:BACKUP_ENCRYPTION_KEY -out "$ENC_FILE"

if [[ ! -s "$ENC_FILE" ]]; then
  echo "ERROR: Encrypted backup file is empty: ${ENC_FILE}" >&2
  exit 1
fi

echo "[2/3] Generating SHA-256 checksum (${SHA_FILE})..."
if command -v sha256sum >/dev/null 2>&1; then
  sha256sum "$ENC_FILE" > "$SHA_FILE"
  sha256sum -c "$SHA_FILE" >/dev/null
elif command -v shasum >/dev/null 2>&1; then
  shasum -a 256 "$ENC_FILE" > "$SHA_FILE"
  shasum -a 256 -c "$SHA_FILE" >/dev/null
else
  openssl dgst -sha256 "$ENC_FILE" > "$SHA_FILE"
fi

echo "[3/3] Verifying encrypted backup header via non-destructive stdout decrypt..."
HEADER_PREVIEW="$(
  openssl enc -d -aes-256-cbc -pbkdf2 -pass env:BACKUP_ENCRYPTION_KEY -in "$ENC_FILE" \
    | awk 'NR<=40 { print }'
)"

if ! grep -q "PostgreSQL database dump" <<< "$HEADER_PREVIEW"; then
  echo "ERROR: Decrypted backup failed SQL header verification ('PostgreSQL database dump' not found)." >&2
  exit 1
fi

echo "SUCCESS: Encrypted backup created and verified:"
echo "  Encrypted dump : ${ENC_FILE}"
echo "  SHA-256 file   : ${SHA_FILE}"
