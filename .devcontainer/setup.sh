#!/usr/bin/env bash
# Runs once when the codespace is created: install uv, then the pinned backend and frontend packages.
set -euo pipefail
curl -LsSf https://astral.sh/uv/0.13.7/install.sh | sh
export PATH="$HOME/.local/bin:$PATH"
make setup
