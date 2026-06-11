#!/usr/bin/env bash
# Stop and remove compose containers (volumes kept unless you pass -v).
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

exec docker compose -f docker-compose.yml -f docker-compose.scale.yml down "$@"
