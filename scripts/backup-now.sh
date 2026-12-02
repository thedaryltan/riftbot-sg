#!/usr/bin/env bash
# Writes a database backup to data/backups right now (the same function the nightly job uses).
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
# shellcheck source=lib/env.sh
# shellcheck source-path=SCRIPTDIR
source "$ROOT/scripts/lib/env.sh"
cd "$ROOT"

docker_run compose exec -T -u node riftbot node dist/backup.js
