#!/bin/sh
set -eu

: "${AWS_ACCESS_KEY_ID:?Set the R2 API access key as a Worker secret}"
: "${AWS_SECRET_ACCESS_KEY:?Set the R2 API secret as a Worker secret}"
: "${R2_ACCOUNT_ID:?Set R2_ACCOUNT_ID in Wrangler variables}"
: "${R2_BUCKET_NAME:?Set R2_BUCKET_NAME in Wrangler variables}"

mkdir -p /mnt/vyline
/usr/local/bin/tigrisfs \
  --endpoint "https://${R2_ACCOUNT_ID}.r2.cloudflarestorage.com" \
  --region auto -f "${R2_BUCKET_NAME}" /mnt/vyline &
fuse_pid=$!

attempt=0
until mountpoint -q /mnt/vyline; do
  if ! kill -0 "$fuse_pid" 2>/dev/null; then
    echo "R2 filesystem exited before mounting" >&2
    exit 1
  fi
  attempt=$((attempt + 1))
  if [ "$attempt" -ge 60 ]; then
    echo "Timed out mounting the Vyline R2 bucket" >&2
    exit 1
  fi
  sleep 1
done

# SQLite lives on local disk; restore the latest replica from R2 first.
mkdir -p /app/data
/usr/local/bin/litestream restore -config /app/litestream.yml \
  -if-replica-exists /app/data/vyline.sqlite

# One-time migration from the pre-Litestream layout, where the database
# lived on the FUSE mount: only when no replica existed yet, copy the
# old database down. Under `set -e` a failed copy aborts startup
# instead of letting the backend create an empty database.
if [ ! -f /app/data/vyline.sqlite ] && [ -f /mnt/vyline/data/vyline.sqlite ]; then
  echo "Migrating the existing SQLite database from the R2 mount..."
  cp /mnt/vyline/data/vyline.sqlite /app/data/vyline.sqlite
fi

cd /app
# Litestream supervises the backend: it replicates WAL changes to R2
# while the backend runs and forwards termination signals to it.
/usr/local/bin/litestream replicate -config /app/litestream.yml \
  -exec "bun run server" &
backend_pid=$!

shutdown() {
  kill -TERM "$backend_pid" 2>/dev/null || true
  wait "$backend_pid" || true
  fusermount3 -u /mnt/vyline 2>/dev/null || fusermount -u /mnt/vyline 2>/dev/null || true
  kill -TERM "$fuse_pid" 2>/dev/null || true
  wait "$fuse_pid" 2>/dev/null || true
}
trap shutdown INT TERM EXIT

wait "$backend_pid"
