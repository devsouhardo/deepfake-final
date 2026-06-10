#!/usr/bin/env bash
# Start HTTP batch agent (default :8002) then orchestrator backend (default :8003).
# Matches extension defaults unless VITE_* overrides. Uses agent/start.sh and backend/.env.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
AGENT_DIR="$ROOT/agent"
BACKEND_DIR="$ROOT/backend"

if [[ ! -d "$AGENT_DIR" ]]; then
  echo "Missing agent directory: $AGENT_DIR" >&2
  exit 1
fi

if [[ ! -d "$BACKEND_DIR" ]]; then
  echo "Missing backend directory: $BACKEND_DIR" >&2
  exit 1
fi

if [[ -f "$BACKEND_DIR/.env" ]]; then
  set -a
  # shellcheck disable=SC1091
  source "$BACKEND_DIR/.env"
  set +a
fi

BACKEND_HOST="${BACKEND_HOST:-0.0.0.0}"
BACKEND_PORT="${BACKEND_PORT:-8003}"
REDIS_URL="${REDIS_URL:-redis://127.0.0.1:6379/0}"
REDIS_DOCKER_CONTAINER="${REDIS_DOCKER_CONTAINER:-deepfake-final-redis}"
REDIS_DOCKER_IMAGE="${REDIS_DOCKER_IMAGE:-redis:7-alpine}"

tcp_open() {
  local host="$1" port="$2"
  (echo >/dev/tcp/"$host"/"$port") &>/dev/null
}

redis_host_port() {
  local url="$1"
  if [[ "$url" =~ ^rediss?://([^@/]*@)?([^:/]+)(:([0-9]+))?(/|$) ]]; then
    echo "${BASH_REMATCH[2]} ${BASH_REMATCH[4]:-6379}"
  fi
}

start_redis_if_needed() {
  local host port parsed
  parsed="$(redis_host_port "$REDIS_URL")"
  if [[ -z "$parsed" ]]; then
    echo "Could not parse REDIS_URL=$REDIS_URL; assuming Redis is managed externally."
    return 0
  fi
  read -r host port <<<"$parsed"
  case "$host" in
    127.0.0.1|localhost)
      ;;
    *)
      echo "Redis host is $host; assuming Redis is managed externally."
      return 0
      ;;
  esac

  if tcp_open "$host" "$port"; then
    echo "Redis is already listening on $host:$port."
    return 0
  fi

  if ! command -v docker >/dev/null 2>&1; then
    echo "Redis is not listening on $host:$port and docker is not available." >&2
    echo "Start Redis manually or install Docker, then rerun this script." >&2
    exit 1
  fi

  if docker ps -a --format '{{.Names}}' | grep -Fxq "$REDIS_DOCKER_CONTAINER"; then
    echo "Starting existing Redis container $REDIS_DOCKER_CONTAINER on port $port..."
    docker start "$REDIS_DOCKER_CONTAINER" >/dev/null
  else
    echo "Starting Redis container $REDIS_DOCKER_CONTAINER on port $port..."
    docker run -d \
      --name "$REDIS_DOCKER_CONTAINER" \
      -p "$port:6379" \
      "$REDIS_DOCKER_IMAGE" \
      redis-server --appendonly yes >/dev/null
  fi

  local i=0
  until tcp_open "$host" "$port"; do
    i=$((i + 1))
    if (( i >= 100 )); then
      echo "Timed out waiting for Redis on $host:$port." >&2
      exit 1
    fi
    sleep 0.1
  done
}

start_redis_if_needed

# Resolve agent port for wait logic without importing agent .env into the backend process.
AGENT_PORT="$(
  set -a
  if [[ -f "$AGENT_DIR/.env" ]]; then
    # shellcheck disable=SC1091
    source "$AGENT_DIR/.env"
  fi
  set +a
  echo "${AGENT_PORT:-8002}"
)"

echo "Starting agent on port $AGENT_PORT (background)..."
(
  cd "$AGENT_DIR"
  if [[ -f .env ]]; then
    set -a
    # shellcheck disable=SC1091
    source .env
    set +a
  fi
  if command -v uv >/dev/null 2>&1; then
    exec uv run deepfake-agent serve --host "${AGENT_HOST:-127.0.0.1}" --port "$AGENT_PORT"
  fi
  if [[ -x .venv/bin/deepfake-agent ]]; then
    exec .venv/bin/deepfake-agent serve --host "${AGENT_HOST:-127.0.0.1}" --port "$AGENT_PORT"
  fi
  export PYTHONPATH="${AGENT_DIR}/src${PYTHONPATH:+:${PYTHONPATH}}"
  exec python3 -m deepfake_grid_analyzer.cli serve --host "${AGENT_HOST:-127.0.0.1}" --port "$AGENT_PORT"
) &
agent_pid=$!

wait_tcp() {
  local host="$1" port="$2" max_tries="${3:-100}"
  local i=0
  while true; do
    if tcp_open "$host" "$port"; then
      return 0
    fi
    if ! kill -0 "$agent_pid" 2>/dev/null; then
      echo "Agent exited before TCP $host:$port was accepting connections." >&2
      wait "$agent_pid" || true
      exit 1
    fi
    i=$((i + 1))
    if (( i >= max_tries )); then
      echo "Timed out waiting for $host:$port (agent PID $agent_pid)." >&2
      kill -TERM "$agent_pid" 2>/dev/null || true
      exit 1
    fi
    sleep 0.1
  done
}

wait_tcp "127.0.0.1" "$AGENT_PORT" 100

echo "Starting backend (foreground; Ctrl+C stops backend only — use scripts/stop.sh to stop agent)..."
cd "$BACKEND_DIR"

if command -v uv >/dev/null 2>&1; then
  exec uv run deepfake-backend
fi

if [[ -x .venv/bin/deepfake-backend ]]; then
  exec .venv/bin/deepfake-backend
fi

if [[ -x .venv/bin/python ]]; then
  exec .venv/bin/python -m uvicorn deepfake_backend.main:app --host "$BACKEND_HOST" --port "$BACKEND_PORT"
fi

export PYTHONPATH="${BACKEND_DIR}/src${PYTHONPATH:+:${PYTHONPATH}}"
if ! PYTHONPATH="$PYTHONPATH" python3 -c "import deepfake_backend" 2>/dev/null; then
  echo "deepfake_backend is not installed. Try one of:" >&2
  echo "  cd $BACKEND_DIR && uv sync && uv run deepfake-backend" >&2
  echo "  python3 -m venv .venv && .venv/bin/pip install -e . && $ROOT/scripts/start.sh" >&2
  kill -TERM "$agent_pid" 2>/dev/null || true
  exit 1
fi

exec python3 -m uvicorn deepfake_backend.main:app --host "$BACKEND_HOST" --port "$BACKEND_PORT"
