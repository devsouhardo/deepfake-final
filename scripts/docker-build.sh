#!/usr/bin/env bash
# Build Docker images for redis-backed stack (compose build).
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

exec docker compose -f docker-compose.yml -f docker-compose.scale.yml build "$@"
