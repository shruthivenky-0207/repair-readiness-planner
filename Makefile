# Repair Readiness Planner. Run `make help` for targets.
API_PORT ?= 8000
UI_PORT ?= 5173

.PHONY: help setup seed dev api ui test typecheck build e2e check train benchmark clean-db

help:
	@echo "make setup      Install pinned backend (uv, Python 3.12) and frontend (npm ci) dependencies"
	@echo "make seed       Load fixtures and saved benchmark results into backend/var/rrp.sqlite"
	@echo "make dev        Start API on :$(API_PORT) and dashboard on :$(UI_PORT)"
	@echo "make test       Backend tests"
	@echo "make check      Backend tests, frontend typecheck, production build"
	@echo "make e2e        Browser walkthrough (starts both servers if they are not running)"
	@echo "make train      Retrain the Q-learning policy (about 2 minutes)"
	@echo "make benchmark  Re-evaluate saved policies on 300 held-out scenarios (about 10 seconds)"

setup:
	cd backend && uv sync --python 3.12 --frozen
	cd frontend && npm ci

seed:
	cd backend && uv run python -m rrp.cli seed

api:
	cd backend && uv run uvicorn rrp.api.main:app --host 127.0.0.1 --port $(API_PORT)

ui:
	cd frontend && RRP_API_URL=http://127.0.0.1:$(API_PORT) npx vite --port $(UI_PORT) --strictPort

dev: seed
	@echo "Dashboard: http://localhost:$(UI_PORT)   API: http://127.0.0.1:$(API_PORT)/api/health   Docs: http://127.0.0.1:$(API_PORT)/docs"
	@trap 'kill 0' INT TERM EXIT; \
	  (cd backend && uv run uvicorn rrp.api.main:app --host 127.0.0.1 --port $(API_PORT)) & \
	  (cd frontend && RRP_API_URL=http://127.0.0.1:$(API_PORT) npx vite --port $(UI_PORT) --strictPort) & \
	  wait

test:
	cd backend && uv run pytest -q

typecheck:
	cd frontend && npm run typecheck

build:
	cd frontend && npm run build

check: test typecheck build

e2e:
	cd frontend && npx playwright test

train:
	cd backend && uv run python -m rrp.cli train

benchmark:
	cd backend && uv run python -m rrp.cli benchmark

clean-db:
	rm -f backend/var/rrp.sqlite
