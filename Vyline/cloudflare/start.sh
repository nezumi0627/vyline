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
# old database down. A missing source just means a fresh install; any
# other read failure aborts startup, because starting empty would make
# Litestream replicate a new database over the old one's place.
old_db=/mnt/vyline/data/vyline.sqlite
if [ ! -f /app/data/vyline.sqlite ]; then
  if cp "$old_db" /app/data/vyline.sqlite 2>/tmp/migrate.err; then
    echo "Migrating the existing SQLite database from the R2 mount..."
    # A hot rollback journal left by a crashed writer must travel with
    # the database so SQLite can undo the partial transaction on open.
    cp "$old_db-journal" /app/data/vyline.sqlite-journal 2>/dev/null || true
    # Opening the copy performs the journal recovery; only a database
    # that passes integrity_check may proceed to replication.
    cat > /tmp/verify-db.ts <<'VERIFY_EOF'
import { Database } from "bun:sqlite";
const db = new Database("/app/data/vyline.sqlite");
const row = db.query("PRAGMA integrity_check").get() as {
  integrity_check?: string;
} | null;
db.close();
if (row?.integrity_check !== "ok") {
  console.error("Migrated database failed integrity_check.");
  process.exit(1);
}
VERIFY_EOF
    bun /tmp/verify-db.ts
    rm -f /tmp/verify-db.ts /tmp/migrate.err
  elif grep -qi "no such file" /tmp/migrate.err; then
    echo "No pre-Litestream database found; starting fresh."
    rm -f /tmp/migrate.err
  else
    cat /tmp/migrate.err >&2
    echo "Could not read the pre-Litestream database; aborting startup." >&2
    exit 1
  fi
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
