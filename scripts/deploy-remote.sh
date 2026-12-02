#!/usr/bin/env bash
# Runs from your laptop: installs git on the host if needed, clones (or updates) riftbot-sg there,
# then runs scripts/setup.sh in an interactive SSH session so the prompts appear on your terminal.
#
# Usage: scripts/deploy-remote.sh [-i KEYFILE] [--branch NAME] [--repo URL] [--print] [user@]host
#   --print   show the ssh command that would run, then exit (nothing is contacted)
set -euo pipefail

usage() {
  sed -n '2,7p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//' >&2
}
die() { echo "deploy-remote: $*" >&2; exit 1; }
# shq STRING -> STRING in single quotes, safe for any POSIX shell.
shq() { printf "'%s'" "${1//\'/\'\\\'\'}"; }

key="" branch="" repo="" print=0 host=""
while (($#)); do
  case $1 in
    -i) (($# >= 2)) || die "-i needs a key file"; key=$2; shift 2 ;;
    --branch) (($# >= 2)) || die "--branch needs a name"; branch=$2; shift 2 ;;
    --repo) (($# >= 2)) || die "--repo needs a URL"; repo=$2; shift 2 ;;
    --print) print=1; shift ;;
    -h | --help) usage; exit 0 ;;
    -*) usage; die "unknown option: $1" ;;
    *) [[ -z $host ]] || die "only one host may be given"; host=$1; shift ;;
  esac
done

[[ -n $host ]] || { usage; die "missing [user@]host"; }
[[ $host =~ ^([A-Za-z0-9_][A-Za-z0-9._-]*@)?[A-Za-z0-9][A-Za-z0-9._:-]*$ ]] || die "invalid host: $host"
[[ -z $key || $key != -* ]] || die "invalid key file: $key"
[[ -z $branch || $branch =~ ^[A-Za-z0-9][A-Za-z0-9._/-]*$ ]] || die "invalid branch name: $branch"

if [[ -z $repo ]]; then
  ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
  origin=$(git -C "$ROOT" remote get-url origin 2>/dev/null) || die "no git origin here; pass --repo <https URL>"
  case $origin in
    git@*:*) rest=${origin#git@}; repo="https://${rest/://}" ;;
    ssh://*) repo=$(printf '%s' "$origin" | sed -E 's#^ssh://([^@/]+@)?([^/:]+)(:[0-9]+)?/#https://\2/#') ;;
    *) repo=$origin ;;
  esac
  # never forward credentials embedded in the URL
  repo=$(printf '%s' "$repo" | sed -E 's#^(https?://)[^/@]*@#\1#')
fi
[[ $repo =~ ^(https?|git)://[^[:space:]]+$ ]] || die "invalid repo URL (use https): $repo"

# This script runs on the host under bash. Values are passed as positional parameters, never interpolated.
read -r -d '' remote_script <<'REMOTE' || true
set -euo pipefail
repo=$1 branch=$2 dir="$HOME/riftbot-sg"
SUDO=""
[ "$(id -u)" -eq 0 ] || SUDO="sudo"
if ! command -v git >/dev/null 2>&1; then
  echo "Installing git..."
  if command -v apt-get >/dev/null 2>&1; then
    $SUDO apt-get update && $SUDO apt-get install -y git
  elif command -v dnf >/dev/null 2>&1; then
    $SUDO dnf install -y git
  else
    echo "Cannot install git here: no apt-get or dnf found." >&2
    exit 1
  fi
fi
if [ -e "$dir" ] && [ ! -d "$dir/.git" ]; then
  echo "$dir exists but is not a git checkout, so it cannot be updated or cloned into." >&2
  echo "Move or remove it (for example: mv $dir $dir.old) and run this again." >&2
  exit 1
fi
if [ -d "$dir/.git" ]; then
  cd "$dir"
  if [ -n "$branch" ]; then
    git fetch origin "$branch"
    git checkout "$branch"
    git pull --ff-only origin "$branch"
  else
    git pull --ff-only
  fi
else
  if [ -n "$branch" ]; then git clone --branch "$branch" "$repo" "$dir"; else git clone "$repo" "$dir"; fi
  cd "$dir"
fi
exec scripts/setup.sh
REMOTE

ssh_args=(ssh -t)
[[ -z $key ]] || ssh_args+=(-i "$key")
# `--` after the host is not valid for ssh; the host pattern above already forbids a leading dash.
remote_cmd="bash -c $(shq "$remote_script") riftbot-deploy $(shq "$repo") $(shq "$branch")"
ssh_args+=("$host" "$remote_cmd")

if ((print == 1)); then
  out=""
  for a in "${ssh_args[@]}"; do
    if [[ $a =~ ^[A-Za-z0-9_@%+=:,./-]+$ ]]; then out+="$a "; else out+="$(shq "$a") "; fi
  done
  printf '%s\n' "${out% }"
  exit 0
fi
exec "${ssh_args[@]}"
