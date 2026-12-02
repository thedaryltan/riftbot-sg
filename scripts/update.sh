#!/usr/bin/env bash
# Pulls the latest code, rebuilds and restarts the bot, and removes old images.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
# shellcheck source=lib/env.sh
# shellcheck source-path=SCRIPTDIR
source "$ROOT/scripts/lib/env.sh"
cd "$ROOT"

git pull --ff-only
docker_run compose up -d --build
docker_run image prune -f
