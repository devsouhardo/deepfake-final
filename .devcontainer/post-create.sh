#!/usr/bin/env bash
# One-command onboarding: installs uv + pnpm, syncs all workspaces, copies env templates.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

echo "==> Installing uv..."
if ! command -v uv >/dev/null 2>&1; then
  curl -LsSf https://astral.sh/uv/install.sh | sh
fi
export PATH="$HOME/.local/bin:$PATH"

echo "==> Enabling pnpm via corepack..."
export COREPACK_ENABLE_DOWNLOAD_PROMPT=0
corepack enable pnpm 2>/dev/null || sudo corepack enable pnpm

echo "==> Copying env templates (skipped if .env already exists)..."
for dir in agent backend extension; do
  if [[ -f "$ROOT/$dir/.env.example" && ! -f "$ROOT/$dir/.env" ]]; then
    cp "$ROOT/$dir/.env.example" "$ROOT/$dir/.env"
    echo "    $dir/.env created — fill in secrets (see $dir/.env.example comments)"
  fi
done

echo "==> Syncing Python workspaces (uv)..."
(cd "$ROOT/common" && uv sync --extra dev)
(cd "$ROOT/agent" && uv sync --extra dev)
(cd "$ROOT/backend" && uv sync --extra dev)

echo "==> Installing extension dependencies (pnpm)..."
(cd "$ROOT/extension" && pnpm install)

echo
echo "Done. Next steps:"
echo "  scripts/start.sh              # run agent + backend (auto-starts Redis via docker)"
echo "  cd extension && pnpm build    # build the extension, load .output/chrome-mv3/ in your browser"
echo "  See README.md for the full guide."
