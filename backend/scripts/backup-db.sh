#!/usr/bin/env bash
# Logical Postgres dump for NetPort. Used by the Render `netport-backup` cron stub.
#
# Behaviour:
# - Always runs `pg_dump` against MIGRATION_DATABASE_URL (owner) or DATABASE_URL.
# - If S3_BUCKET + S3_ACCESS_KEY_ID + S3_SECRET_ACCESS_KEY are set, uploads the dump.
# - Otherwise writes under ./backups/ and exits 0 (so the cron stays green while you wire S3).
#
# Render managed Postgres also offers PITR on paid plans — prefer enabling that in the
# dashboard (see docs/DEPLOYMENT.md). This script is an extra offsite copy.

set -euo pipefail

URL="${MIGRATION_DATABASE_URL:-${DATABASE_URL:-}}"
if [[ -z "${URL}" ]]; then
  echo "MIGRATION_DATABASE_URL or DATABASE_URL is required" >&2
  exit 1
fi

STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
OUT_DIR="${BACKUP_DIR:-./backups}"
mkdir -p "${OUT_DIR}"
FILE="${OUT_DIR}/netport-${STAMP}.dump"

echo "Dumping database → ${FILE}"
pg_dump --no-owner --format=custom --file="${FILE}" "${URL}"

if [[ -n "${S3_BUCKET:-}" && -n "${S3_ACCESS_KEY_ID:-}" && -n "${S3_SECRET_ACCESS_KEY:-}" ]]; then
  KEY="db-backups/netport-${STAMP}.dump"
  ENDPOINT_ARGS=()
  if [[ -n "${S3_ENDPOINT:-}" ]]; then
    ENDPOINT_ARGS+=(--endpoint-url "${S3_ENDPOINT}")
  fi
  REGION="${S3_REGION:-auto}"
  echo "Uploading s3://${S3_BUCKET}/${KEY}"
  AWS_ACCESS_KEY_ID="${S3_ACCESS_KEY_ID}" \
  AWS_SECRET_ACCESS_KEY="${S3_SECRET_ACCESS_KEY}" \
  AWS_DEFAULT_REGION="${REGION}" \
    aws s3 cp "${FILE}" "s3://${S3_BUCKET}/${KEY}" "${ENDPOINT_ARGS[@]}"
  rm -f "${FILE}"
  echo "Uploaded and removed local copy."
else
  echo "S3_* not fully set — left dump at ${FILE}. Configure S3 for offsite retention."
fi
