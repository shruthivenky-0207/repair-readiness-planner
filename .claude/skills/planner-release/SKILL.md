---
name: planner-release
description: Release checklist for Repair Readiness Planner. Use before committing, pushing, or handing off: clean startup, browser checks, GitHub milestone pushes, README verification.
---

# Planner release

## Before each commit
```bash
make check            # backend tests, frontend typecheck, production build
make e2e              # Playwright, starts servers if needed
git diff --cached --stat
git diff --cached | grep -nP '[\x{2013}\x{2014}]|Co-authored|Anthropic' || true   # en dash, em dash, trailers
```
- Stage project files only. Never stage `.env`, `backend/var/`, `*.sqlite`, `CHECKPOINT.local.md`, `frontend/dist`, `test-results`, or raw external data under `backend/var/external/`.
- Commit messages: plain sentence, no trailers, no assistant names, no dashes used as punctuation.

## Push
- Remote `origin` = github.com/shruthivenky-0207/repair-readiness-planner (private). Branch `main`. Never force push.
- `git fetch && git status -sb` before pushing. Push with `git push origin main`.
- The active `gh` token lacks the `workflow` scope, so `.github/workflows/ci.yml` lives on local branch `ci-probe`. After `gh auth refresh -h github.com -s workflow`, cherry-pick it onto main, push, and watch `gh run list`.

## Clean clone check
```bash
rm -rf /tmp/rrp-clean && git clone https://github.com/shruthivenky-0207/repair-readiness-planner.git /tmp/rrp-clean
cd /tmp/rrp-clean && make setup && make check && make dev   # then make e2e in another shell
```
Follow the README commands exactly. Confirm the Lab loads without retraining, the donor transfer drops from 3 to 2, and the comparison replay jumps to the first difference.

## Handoff
URL, branch, final SHA (`git rev-parse HEAD` equals `git rev-parse origin/main`), CI status, startup commands, screenshots under `docs/screenshots/`, verified numbers, open items, and which checks actually ran.
