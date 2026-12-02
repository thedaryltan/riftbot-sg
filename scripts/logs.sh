#!/usr/bin/env bash
# Follows the bot's logs. Press Ctrl+C to stop.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
# shellcheck source=lib/env.sh
# shellcheck source-path=SCRIPTDIR
source "$ROOT/scripts/lib/env.sh"
cd "$ROOT"

docker_run compose logs -f --tail 100
