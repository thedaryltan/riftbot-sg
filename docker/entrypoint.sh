#!/bin/sh
# Starts as root so a bind-mounted ./data (created root-owned by Docker) can be fixed up,
# then drops to the unprivileged node user before running the app.
set -eu

DATA_DIR="${DATA_DIR:-/app/data}"

mkdir -p "$DATA_DIR/backups"
chown -R node:node "$DATA_DIR"

exec setpriv --reuid=node --regid=node --init-groups "$@"
