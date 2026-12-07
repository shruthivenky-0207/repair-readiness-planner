# Repair Readiness Planner: one container that serves the dashboard and the API on $PORT.

# 1. Build the dashboard.
FROM node:22-slim AS ui
WORKDIR /app/frontend
COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY frontend/ ./
RUN npm run build

# 2. Python API with the pinned packages, plus the built dashboard.
FROM python:3.12-slim
LABEL org.opencontainers.image.source="https://github.com/shruthivenky-0207/repair-readiness-planner" \
      org.opencontainers.image.description="Repair Readiness Planner: dashboard and API in one service. Synthetic data."
COPY --from=ghcr.io/astral-sh/uv:0.13.7 /uv /usr/local/bin/uv
ENV UV_LINK_MODE=copy UV_COMPILE_BYTECODE=1 UV_PYTHON_DOWNLOADS=never PYTHONUNBUFFERED=1
WORKDIR /app/backend
COPY backend/pyproject.toml backend/uv.lock ./
RUN uv sync --frozen --no-dev --no-install-project
COPY backend/ ./
RUN uv sync --frozen --no-dev
COPY --from=ui /app/frontend/dist /app/frontend/dist
ENV RRP_STATIC_DIR=/app/frontend/dist PORT=8000
EXPOSE 8000
# The store loads fixtures and saved results into SQLite on startup.
CMD ["sh", "-c", "exec .venv/bin/uvicorn rrp.api.main:app --host 0.0.0.0 --port ${PORT}"]
