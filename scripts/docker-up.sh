#!/usr/bin/env bash
# Start stack with 4 agent replicas behind nginx LB (recommended for production).
# Override agent count: AGENT_SCALE=8 ./scripts/docker-up.sh
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

AGENT_SCALE="${AGENT_SCALE:-4}"

docker compose \
  -f docker-compose.yml \
  -f docker-compose.scale.yml \
  up -d \
  --scale agent="$AGENT_SCALE" \
  "$@"

echo ""
echo "Services (host ports):"
echo "  Redis        redis://127.0.0.1:6379"
echo "  Agent LB     internal only — http://nginx-agent-lb:8080  (${AGENT_SCALE} replicas)"
echo "  Backend      http://127.0.0.1:8003"
echo "  Landing      http://127.0.0.1:8081"
echo ""
echo "Tip: set VITE_BACKEND_BASE=http://127.0.0.1:8003 in the extension when using this stack."
echo ""
echo "After code changes, rebuild then relaunch:"
echo "  docker compose -f docker-compose.yml -f docker-compose.scale.yml build backend"
echo "  docker compose -f docker-compose.yml -f docker-compose.scale.yml build agent"
echo "  ./scripts/docker-up.sh"
