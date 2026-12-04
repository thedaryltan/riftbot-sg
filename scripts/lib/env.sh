#!/usr/bin/env bash
# Shared helpers for the riftbot-sg scripts. Source this file; do not run it.
# Nothing here ever prints a secret value or puts one on a command line.

# env_get FILE KEY -> prints the value of KEY (empty if the file or key is missing).
# Understands the three forms env_set writes: raw, 'single quoted' and "double quoted".
env_get() {
  local file=$1 key=$2 line val
  [[ -f $file ]] || return 0
  line=$(grep -m1 -E "^${key}=" "$file" || true)
  [[ -n $line ]] || return 0
  val=${line#*=}
  if [[ $val == \'*\' && ${#val} -ge 2 ]]; then
    val=${val:1:${#val}-2}
  elif [[ $val == \"*\" && ${#val} -ge 2 ]]; then
    val=${val:1:${#val}-2}
    local out="" i c
    for ((i = 0; i < ${#val}; i++)); do
      c=${val:i:1}
      if [[ $c == "\\" && $((i + 1)) -lt ${#val} ]]; then
        i=$((i + 1))
        c=${val:i:1}
      fi
      out+=$c
    done
    val=$out
  fi
  printf '%s' "$val"
}

# env_format VALUE -> the text to put after KEY= (raw when safe, else quoted for Docker Compose).
env_format() {
  local v=$1
  if [[ $v =~ ^[A-Za-z0-9_.:/@%+=,-]*$ ]]; then
    printf '%s' "$v"
  elif [[ $v != *\'* ]]; then
    printf "'%s'" "$v"
  else
    v=${v//\\/\\\\}
    v=${v//\"/\\\"}
    v=${v//\$/\\\$}
    printf '"%s"' "$v"
  fi
}

# env_set FILE KEY VALUE -> replaces KEY's line (or appends it); every other line is untouched.
# The file is rewritten through a 600 temp file in the same directory, so a secret is never world-readable.
env_set() {
  local file=$1 key=$2 value=$3 tmp formatted done_=0 line
  formatted=$(env_format "$value")
  [[ -f $file ]] || (umask 077 && : >"$file")
  tmp=$(umask 077 && mktemp "${file}.XXXXXX")
  while IFS= read -r line || [[ -n $line ]]; do
    if [[ $line == "${key}="* ]]; then
      if ((done_ == 0)); then
        printf '%s=%s\n' "$key" "$formatted" >>"$tmp"
        done_=1
      fi
    else
      printf '%s\n' "$line" >>"$tmp"
    fi
  done <"$file"
  ((done_ == 1)) || printf '%s=%s\n' "$key" "$formatted" >>"$tmp"
  chmod 600 "$tmp"
  mv "$tmp" "$file"
}

# mask SECRET -> ••••1234
mask() {
  local s=$1
  if ((${#s} > 4)); then printf '••••%s' "${s: -4}"; else printf '••••'; fi
}

# prompt VAR "Label" DEFAULT [--secret] [--required] [--pattern REGEX]
# Reads from stdin (hidden for --secret), shows prompts on stderr, and sets VAR.
# Enter keeps DEFAULT; typing "-" clears an optional value. Re-asks until the answer is valid.
prompt() {
  local var=$1 label=$2 default=$3
  shift 3
  local secret=0 required=0 pattern="" shown answer
  while (($#)); do
    case $1 in
      --secret) secret=1 ;;
      --required) required=1 ;;
      --pattern) pattern=$2; shift ;;
      *) echo "prompt: unknown option $1" >&2; return 2 ;;
    esac
    shift
  done
  if ((secret == 1)) && [[ -n $default ]]; then shown=$(mask "$default"); else shown=$default; fi
  while true; do
    if [[ -n $shown ]]; then printf '%s [%s]: ' "$label" "$shown" >&2; else printf '%s: ' "$label" >&2; fi
    if ((secret == 1)); then
      read -rs answer || { echo >&2; echo "Input ended before '$label' was answered." >&2; return 1; }
      echo >&2
    else
      read -r answer || { echo >&2 "Input ended before '$label' was answered."; return 1; }
    fi
    if [[ -z $answer ]]; then answer=$default; fi
    if [[ $answer == "-" && $required -eq 0 ]]; then answer=""; fi
    if [[ -z $answer ]]; then
      if ((required == 1)); then echo "  A value is required." >&2; continue; fi
    elif [[ -n $pattern ]] && ! [[ $answer =~ $pattern ]]; then
      echo "  That doesn't look right for $label. Try again." >&2
      continue
    fi
    printf -v "$var" '%s' "$answer"
    return 0
  done
}

# docker_run ARGS... -> docker, falling back to sudo when a non-root user is not in the docker group yet.
docker_run() {
  if [ "$(id -u)" -eq 0 ] || docker info >/dev/null 2>&1; then docker "$@"; else sudo docker "$@"; fi
}
