#!/usr/bin/env bash
# Start stack in detached mode (docker compose up -d).
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

docker compose up -d "$@"

echo ""
echo "Services (host ports):"
echo "  Redis   redis://127.0.0.1:6379"
echo "  Agent   http://127.0.0.1:8002"
echo "  Backend http://127.0.0.1:8003"
echo ""
echo "Tip: set VITE_BACKEND_BASE=http://127.0.0.1:8003 in the extension when using this stack."
echo ""
echo "After backend code changes, rebuild:"
echo "  docker compose build backend && docker compose up -d backend"
