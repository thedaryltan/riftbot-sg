#!/usr/bin/env bash
# Interactive setup and deploy for riftbot-sg, run on the machine that will host the bot. Safe to re-run:
# each prompt defaults to the current value in .env, so only what you type changes.
#
# Usage: scripts/setup.sh [--non-interactive] [--dry-run] [--yes]
#   --non-interactive  read TELEGRAM_BOT_TOKEN, ADMIN_TELEGRAM_ID, ANTHROPIC_API_KEY, AI_MODEL,
#                      AI_DAILY_LIMIT and HEALTHCHECK_URL from the environment (falling back to .env)
#   --dry-run          write .env and print the Docker commands instead of running them (no getMe check)
#   --yes              install Docker without asking if it is missing
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
# shellcheck source=lib/env.sh
# shellcheck source-path=SCRIPTDIR
source "$ROOT/scripts/lib/env.sh"
ENV_FILE="$ROOT/.env"
OS_RELEASE_FILE="${OS_RELEASE_FILE:-/etc/os-release}"
HEALTH_POLL_SECONDS="${HEALTH_POLL_SECONDS:-5}"
HEALTH_TIMEOUT_SECONDS="${HEALTH_TIMEOUT_SECONDS:-180}"

NONINTERACTIVE=0 DRYRUN=0 YES=0
for arg in "$@"; do
  case $arg in
    --non-interactive) NONINTERACTIVE=1 ;;
    --dry-run) DRYRUN=1 ;;
    --yes) YES=1 ;;
    -h | --help) sed -n '2,10p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "setup: unknown option: $arg" >&2; exit 2 ;;
  esac
done

say() { printf '%s\n' "$*"; }
warn() { printf '%s\n' "$*" >&2; }
die() { warn "setup: $*"; exit 1; }
# Print and run a command, or only print it in --dry-run.
run() {
  if ((DRYRUN == 1)); then say "[dry-run] $*"; else "$@"; fi
}
SUDO=""
[[ $(id -u) -eq 0 ]] || SUDO="sudo"

# ---- 1. OS and architecture -------------------------------------------------------------------
FAMILY=""
detect_platform() {
  local id="" like="" arch
  if [[ -r $OS_RELEASE_FILE ]]; then
    # shellcheck disable=SC1090
    id=$(. "$OS_RELEASE_FILE" && printf '%s' "${ID:-}")
    # shellcheck disable=SC1090
    like=$(. "$OS_RELEASE_FILE" && printf '%s' "${ID_LIKE:-}")
  fi
  case " $id $like " in
    *" debian "* | *" ubuntu "* | *" raspbian "*) FAMILY=debian ;;
    *" amzn "*) FAMILY=amazon ;;
  esac
  arch=$(uname -m)
  say "Detected: ${id:-unknown} on $arch"
  if [[ -z $FAMILY ]]; then
    warn "This OS (${id:-unknown}) is unsupported. Supported: Debian, Raspberry Pi OS, Ubuntu, Amazon Linux 2023."
    ((DRYRUN == 1)) || exit 1
  fi
  case $arch in
    x86_64 | aarch64 | arm64) ;;
    *)
      warn "Architecture $arch is unsupported. Use a 64-bit (arm64 or x86_64) OS."
      ((DRYRUN == 1)) || exit 1
      ;;
  esac
}

# ---- 2. Docker and Compose --------------------------------------------------------------------
docker_ok() { docker compose version >/dev/null 2>&1; }

install_docker() {
  local tmp
  tmp=$(mktemp)
  if [[ $FAMILY == debian ]]; then
    curl -fsSL https://get.docker.com -o "$tmp"
    $SUDO sh "$tmp"
  else
    $SUDO dnf install -y docker
    $SUDO systemctl enable --now docker
    local arch plugin_dir=/usr/local/lib/docker/cli-plugins
    arch=$(uname -m)
    $SUDO mkdir -p "$plugin_dir"
    curl -fsSL "https://github.com/docker/compose/releases/latest/download/docker-compose-linux-${arch}" -o "$tmp"
    $SUDO install -m 0755 "$tmp" "$plugin_dir/docker-compose"
  fi
  rm -f "$tmp"
  if [[ -n ${USER:-} ]] && [[ $(id -u) -ne 0 ]]; then
    $SUDO usermod -aG docker "$USER" || true
    say "Added $USER to the docker group (takes effect at your next login; this run uses sudo)."
  fi
}

ensure_docker() {
  if docker_ok; then say "Docker and Compose found."; return; fi
  say "Docker with the Compose plugin is not installed."
  if ((YES == 0)); then
    ((NONINTERACTIVE == 0)) || die "Docker is missing. Re-run with --yes to install it, or install it yourself."
    local reply=""
    printf 'Install Docker now? [Y/n]: ' >&2
    read -r reply || reply=n
    [[ -z $reply || $reply =~ ^[Yy] ]] || die "Docker is required. Install it and re-run."
  fi
  install_docker
  docker_ok || docker_run compose version >/dev/null 2>&1 || die "Docker was installed but 'docker compose' still does not work."
}

# ---- 3. Configuration -------------------------------------------------------------------------
BOT_USERNAME=""

# telegram_getme TOKEN -> sets BOT_USERNAME. The token travels to curl on stdin (a --config), never in argv.
telegram_getme() {
  local resp
  resp=$(printf 'url = "https://api.telegram.org/bot%s/getMe"\n' "$1" | curl -s -m 15 --config -) || return 1
  [[ $resp == *'"ok":true'* ]] || return 1
  BOT_USERNAME=$(printf '%s' "$resp" | sed -n 's/.*"username":"\([^"]*\)".*/\1/p')
  return 0
}

# current KEY -> value from .env, else the environment variable, else empty.
current() {
  local v
  v=$(env_get "$ENV_FILE" "$1")
  [[ -n $v ]] || v=${!1:-}
  printf '%s' "$v"
}

TOKEN_RE='^[0-9]+:[A-Za-z0-9_-]{35,}$'
ID_RE='^[0-9]+$'
KEY_RE='^[^[:space:]]+$'
MODEL_RE='^[A-Za-z0-9._:-]+$'
LIMIT_RE='^[1-9][0-9]*$'
URL_RE='^https?://[^[:space:]]+$'


# resolve_noninteractive VAR PATTERN DEFAULT -> sets VAR from the environment, else .env, else DEFAULT.
resolve_noninteractive() {
  local var=$1 pattern=$2 def=$3 val
  val=${!var:-}
  [[ -n $val ]] || val=$(env_get "$ENV_FILE" "$var")
  [[ -n $val ]] || val=$def
  if [[ -z $val ]]; then
    case $var in TELEGRAM_BOT_TOKEN | ADMIN_TELEGRAM_ID) MISSING+=("$var") ;; esac
  elif ! [[ $val =~ $pattern ]]; then
    INVALID+=("$var")
  fi
  printf -v "$var" '%s' "$val"
}

collect_noninteractive() {
  MISSING=() INVALID=()
  resolve_noninteractive TELEGRAM_BOT_TOKEN "$TOKEN_RE" ""
  resolve_noninteractive ADMIN_TELEGRAM_ID "$ID_RE" ""
  resolve_noninteractive ANTHROPIC_API_KEY "$KEY_RE" ""
  resolve_noninteractive AI_MODEL "$MODEL_RE" "claude-haiku-5-5"
  resolve_noninteractive AI_DAILY_LIMIT "$LIMIT_RE" "20"
  resolve_noninteractive HEALTHCHECK_URL "$URL_RE" ""
  if ((${#MISSING[@]} > 0)); then warn "setup: missing required variables: ${MISSING[*]}"; fi
  if ((${#INVALID[@]} > 0)); then warn "setup: invalid format for: ${INVALID[*]}"; fi
  ((${#MISSING[@]} == 0 && ${#INVALID[@]} == 0)) || exit 1
}

collect_interactive() {
  local cur_token cur_ai_model cur_limit
  say ""
  say "Create a bot with @BotFather (/newbot) to get a token. Typing '-' clears an optional value."
  cur_token=$(current TELEGRAM_BOT_TOKEN)
  while true; do
    prompt TELEGRAM_BOT_TOKEN "Telegram bot token" "$cur_token" --secret --required --pattern "$TOKEN_RE" || exit 1
    if ((DRYRUN == 1)); then break; fi
    if telegram_getme "$TELEGRAM_BOT_TOKEN"; then say "Telegram accepted the token: @${BOT_USERNAME}"; break; fi
    warn "  Telegram rejected that token (or could not be reached). Try again."
  done
  say ""
  say "Your numeric Telegram ID: message @userinfobot to get it."
  prompt ADMIN_TELEGRAM_ID "Admin Telegram ID" "$(current ADMIN_TELEGRAM_ID)" --required --pattern "$ID_RE" || exit 1
  say ""
  say "Anthropic API key for the assistant (leave blank to turn the assistant off)."
  prompt ANTHROPIC_API_KEY "Anthropic API key (optional)" "$(current ANTHROPIC_API_KEY)" --secret --pattern "$KEY_RE" || exit 1
  cur_ai_model=$(current AI_MODEL)
  prompt AI_MODEL "AI model" "${cur_ai_model:-claude-haiku-5-5}" --required --pattern "$MODEL_RE" || exit 1
  cur_limit=$(current AI_DAILY_LIMIT)
  prompt AI_DAILY_LIMIT "Assistant messages per user per day" "${cur_limit:-20}" --required --pattern "$LIMIT_RE" || exit 1
  say ""
  say "healthchecks.io ping URL: you're alerted if the bot stops (optional)."
  prompt HEALTHCHECK_URL "Healthcheck URL (optional)" "$(current HEALTHCHECK_URL)" --pattern "$URL_RE" || exit 1
}

# ---- 4. Write .env and data dirs --------------------------------------------------------------
write_env() {
  umask 077
  if [[ ! -f $ENV_FILE ]]; then
    if [[ -f $ROOT/.env.example ]]; then cp "$ROOT/.env.example" "$ENV_FILE"; else : >"$ENV_FILE"; fi
  fi
  chmod 600 "$ENV_FILE"
  local k
  for k in TELEGRAM_BOT_TOKEN ADMIN_TELEGRAM_ID ANTHROPIC_API_KEY AI_MODEL AI_DAILY_LIMIT HEALTHCHECK_URL; do
    env_set "$ENV_FILE" "$k" "${!k}"
  done
  chmod 600 "$ENV_FILE"
  mkdir -p "$ROOT/data/backups"
  say "Wrote $ENV_FILE (readable only by you)."
}

# ---- 5/6. Start and wait ----------------------------------------------------------------------
start_and_wait() {
  cd "$ROOT"
  if ((DRYRUN == 1)); then
    say "[dry-run] docker compose up -d --build"
    say "[dry-run] then poll: docker inspect --format '{{.State.Health.Status}}' <container>"
    say "[dry-run] then: docker compose logs --tail 20"
    say "Dry run finished: .env written, nothing started."
    return
  fi
  docker_run compose up -d --build

  say "Waiting for the bot to become healthy (up to $((HEALTH_TIMEOUT_SECONDS / 60)) minutes)..."
  local cid status="" waited=0 ok=0 logs=""
  while ((waited <= HEALTH_TIMEOUT_SECONDS)); do
    cid=$(docker_run compose ps -q riftbot 2>/dev/null | head -n1 || true)
    if [[ -n $cid ]]; then
      status=$(docker_run inspect --format '{{.State.Health.Status}}' "$cid" 2>/dev/null || echo unknown)
      if [[ $status == healthy ]]; then ok=1; break; fi
      if [[ $status == unhealthy ]]; then break; fi
      # Docker's first healthcheck only runs after its 5 minute interval, so also accept a
      # running container whose log shows the bot has connected to Telegram.
      # Capture first: `grep -q` exiting early would SIGPIPE docker and fail the pipeline under pipefail.
      if [[ $status == starting ]]; then
        logs=$(docker_run compose logs --tail 50 riftbot 2>/dev/null || true)
        if [[ $logs == *'"bot started"'* ]]; then ok=1; break; fi
      fi
    fi
    ((HEALTH_POLL_SECONDS > 0)) && sleep "$HEALTH_POLL_SECONDS"
    waited=$((waited + (HEALTH_POLL_SECONDS > 0 ? HEALTH_POLL_SECONDS : 60)))
  done

  say ""
  docker_run compose logs --tail 20
  say ""
  if ((ok == 0)); then
    die "The bot did not become healthy (status: ${status:-unknown}). Check the logs above, or run scripts/logs.sh."
  fi
  if [[ -z $BOT_USERNAME ]]; then
    BOT_USERNAME=$(docker_run compose logs --tail 50 riftbot 2>/dev/null | sed -n 's/.*"username":"\([^"]*\)".*/\1/p' | tail -n1)
  fi
  say "✅ riftbot is running — open https://t.me/${BOT_USERNAME:-<your-bot-username>} and send /start"
}

main() {
  detect_platform
  if ((DRYRUN == 1)); then say "Dry run: skipping the Docker check."; else ensure_docker; fi
  if ((NONINTERACTIVE == 1)); then
    collect_noninteractive
    if ((DRYRUN == 0)); then
      telegram_getme "$TELEGRAM_BOT_TOKEN" || die "Telegram rejected TELEGRAM_BOT_TOKEN (getMe failed)."
      say "Telegram accepted the token: @${BOT_USERNAME}"
    fi
  else
    collect_interactive
  fi
  write_env
  start_and_wait
}

main
