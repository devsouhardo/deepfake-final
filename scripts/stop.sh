#!/usr/bin/env bash
# Stop listeners on agent and backend ports (defaults 8002 and 8003).
set -u

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

if [[ -f "$ROOT/agent/.env" ]]; then
  set -a
  # shellcheck disable=SC1091
  source "$ROOT/agent/.env"
  set +a
fi
AGENT_PORT="${AGENT_PORT:-8002}"

if [[ -f "$ROOT/backend/.env" ]]; then
  set -a
  # shellcheck disable=SC1091
  source "$ROOT/backend/.env"
  set +a
fi
BACKEND_PORT="${BACKEND_PORT:-8003}"
REDIS_DOCKER_CONTAINER="${REDIS_DOCKER_CONTAINER:-deepfake-final-redis}"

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

  echo "Need lsof or fuser to stop services by port (install one of them, or kill the processes manually)." >&2
  exit 1
}

stop_port_listeners "$AGENT_PORT"
stop_port_listeners "$BACKEND_PORT"

if command -v docker >/dev/null 2>&1; then
  if docker ps --format '{{.Names}}' | grep -Fxq "$REDIS_DOCKER_CONTAINER"; then
    echo "Stopping Redis container $REDIS_DOCKER_CONTAINER."
    docker stop "$REDIS_DOCKER_CONTAINER" >/dev/null || true
  fi
fi
