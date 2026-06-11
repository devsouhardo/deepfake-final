#!/usr/bin/env bash
set -euo pipefail

AGENT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$AGENT_DIR"

if [[ -f .env ]]; then
  set -a
  # shellcheck disable=SC1091
  source .env
  set +a
fi

AGENT_HOST="${AGENT_HOST:-0.0.0.0}"
AGENT_PORT="${AGENT_PORT:-8002}"

if command -v uv >/dev/null 2>&1; then
  exec uv run deepfake-agent serve --host "$AGENT_HOST" --port "$AGENT_PORT"
fi

if [[ -x .venv/bin/deepfake-agent ]]; then
  exec .venv/bin/deepfake-agent serve --host "$AGENT_HOST" --port "$AGENT_PORT"
fi

export PYTHONPATH="${AGENT_DIR}/src${PYTHONPATH:+:${PYTHONPATH}}"
exec python3 -m deepfake_grid_analyzer.cli serve --host "$AGENT_HOST" --port "$AGENT_PORT"
