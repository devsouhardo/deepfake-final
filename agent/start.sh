#!/usr/bin/env bash
# Start the HTTP batch agent (matches extension default VITE_AGENT_BASE port 8002).
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$ROOT"

if [[ -f .env ]]; then
  set -a
  # shellcheck disable=SC1091
  source .env
  set +a
fi

AGENT_HOST="${AGENT_HOST:-127.0.0.1}"
# Extension expects http://127.0.0.1:8002 unless VITE_AGENT_BASE overrides.
AGENT_PORT="${AGENT_PORT:-8002}"

if command -v uv >/dev/null 2>&1; then
  exec uv run deepfake-agent serve --host "$AGENT_HOST" --port "$AGENT_PORT"
fi

if [[ -x .venv/bin/deepfake-agent ]]; then
  exec .venv/bin/deepfake-agent serve --host "$AGENT_HOST" --port "$AGENT_PORT"
fi

if [[ -x .venv/bin/python ]]; then
  exec .venv/bin/python -m deepfake_grid_analyzer serve --host "$AGENT_HOST" --port "$AGENT_PORT"
fi

export PYTHONPATH="${ROOT}/src${PYTHONPATH:+:${PYTHONPATH}}"
if ! PYTHONPATH="$PYTHONPATH" python3 -c "import deepfake_grid_analyzer" 2>/dev/null; then
  echo "deepfake_grid_analyzer is not installed. Try one of:" >&2
  echo "  uv sync && uv run deepfake-agent serve" >&2
  echo "  python3 -m venv .venv && .venv/bin/pip install -e . && ./start.sh" >&2
  exit 1
fi

exec python3 -m deepfake_grid_analyzer serve --host "$AGENT_HOST" --port "$AGENT_PORT"
