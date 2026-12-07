#!/usr/bin/env bash
# Runs on every start: launch the API (:8000) and the dashboard (:5173) in the background.
# Log: /tmp/rrp-dev.log. Stop with: pkill -f uvicorn; pkill -f vite
set -euo pipefail
export PATH="$HOME/.local/bin:$PATH"
if curl -sf http://127.0.0.1:8000/api/health >/dev/null 2>&1; then
  echo "Already running."
  exit 0
fi
setsid nohup make dev > /tmp/rrp-dev.log 2>&1 < /dev/null &
echo "Starting: dashboard on port 5173, API on port 8000. Log: /tmp/rrp-dev.log"
