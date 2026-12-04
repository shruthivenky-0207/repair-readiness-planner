# Repair Readiness Planner

A service center can have six door actuators on the shelf and still start only one repair, because each repair also needs an $18 mounting kit and there is only one kit. This project plans service parts by the repairs they make possible, not by the units on hand.

Independent portfolio project. All locations, parts, costs, demand, and results are synthetic. It is not affiliated with Tesla.

Work in progress. Full documentation is added in the final phase.

## Quick start

Requires Python 3.12 (installed by uv), uv 0.13 or newer, and Node 22 or newer.

```bash
make setup
make dev
```

Dashboard: http://localhost:5173. API health: http://127.0.0.1:8000/api/health. API docs: http://127.0.0.1:8000/docs.
