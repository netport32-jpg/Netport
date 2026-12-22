#!/usr/bin/env bash
# Logical Postgres dump for NetPort. Used by the Render `netport-backup` cron stub.
#
# Behaviour:
# - Always runs `pg_dump` against MIGRATION_DATABASE_URL (owner) or DATABASE_URL.
# - If S3_BUCKET + S3_ACCESS_KEY_ID + S3_SECRET_ACCESS_KEY are set, uploads the dump.
# - Without S3 it writes under ./backups/. In production that is a failure: the cron's disk is thrown
#   away after each run, so a green run would mean no backup at all.
# - Refuses a dump that holds no ISPs (an empty backup is the kind you find out about too late).
#
# Row security is forced on the owner too, and the owner of a managed database is not a superuser, so a
# plain pg_dump stops with "query would be affected by row-level security policy". The system scope below
# (same setting the API uses for cross-ISP work) lets the dump read every row.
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
PGOPTIONS="-c app.bypass_rls=on" pg_dump --no-owner --enable-row-security --format=custom --file="${FILE}" "${URL}"

ISPS="$(pg_restore --data-only --table=tenants --file=- "${FILE}" | grep -cE '^[0-9a-f]{8}-[0-9a-f]{4}-' || true)"
echo "ISPs in this backup: ${ISPS}"
if [[ "${ISPS}" == "0" && "${ALLOW_EMPTY_BACKUP:-false}" != "true" ]]; then
  echo "The dump holds no ISPs: not a usable backup." >&2
  exit 1
fi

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
    aws s3 cp "${FILE}" "s3://${S3_BUCKET}/${KEY}" ${ENDPOINT_ARGS[@]+"${ENDPOINT_ARGS[@]}"}
  rm -f "${FILE}"
  echo "Uploaded and removed local copy."
else
  echo "S3_* not fully set: left the dump at ${FILE}."
  if [[ "${NODE_ENV:-}" == "production" ]]; then
    echo "Nothing was copied off this machine. Set S3_BUCKET, S3_ACCESS_KEY_ID and S3_SECRET_ACCESS_KEY." >&2
    exit 1
  fi
fi
