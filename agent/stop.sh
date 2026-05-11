#!/usr/bin/env bash
# Stop whatever is listening on AGENT_PORT (default 8002), usually ./start.sh.
set -u

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$ROOT"

if [[ -f .env ]]; then
  set -a
  # shellcheck disable=SC1091
  source .env
  set +a
fi

AGENT_PORT="${AGENT_PORT:-8002}"

stop_port_listeners() {
  local port="$1"

  if command -v lsof >/dev/null 2>&1; then
    local pids
    pids=$(lsof -nP -iTCP:"$port" -sTCP:LISTEN -t 2>/dev/null | sort -u || true)
    if [[ -z "$pids" ]]; then
      echo "No listener on TCP port $port."
      return 0
    fi
    echo "Stopping listener(s) on TCP port $port: $(echo "$pids" | tr '\n' ' ')"
    while read -r pid; do
      [[ -n "$pid" ]] || continue
      kill -TERM "$pid" 2>/dev/null || true
    done <<<"$pids"
    sleep 1
    while read -r pid; do
      [[ -n "$pid" ]] || continue
      if kill -0 "$pid" 2>/dev/null; then
        kill -KILL "$pid" 2>/dev/null || true
      fi
    done <<<"$pids"
    return 0
  fi

  if command -v fuser >/dev/null 2>&1; then
    if ! fuser "$port/tcp" >/dev/null 2>&1; then
      echo "No listener on TCP port $port."
      return 0
    fi
    echo "Stopping processes using TCP port $port (fuser)"
    fuser -TERM -k "$port/tcp" 2>/dev/null || true
    sleep 1
    fuser -KILL -k "$port/tcp" 2>/dev/null || true
    return 0
  fi

  echo "Need lsof or fuser to stop the agent by port (install one of them, or kill the process manually)." >&2
  exit 1
}

stop_port_listeners "$AGENT_PORT"
