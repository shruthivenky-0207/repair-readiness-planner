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
- CI: `.github/workflows/ci.yml` on main runs backend tests, the frontend typecheck and build, and the Playwright suite. After pushing, `gh run list --branch main --limit 3` and `gh run watch <id> --exit-status`.
- Verify the remote: `git rev-parse HEAD` must equal `git ls-remote origin refs/heads/main`.

## Clean clone check
```bash
rm -rf /tmp/rrp-clean && gh repo clone shruthivenky-0207/repair-readiness-planner /tmp/rrp-clean   # plain git clone fails for this private repo
cd /tmp/rrp-clean && make setup && make check && make dev   # then make e2e in another shell
```
Follow the README commands exactly. Confirm the Lab loads without retraining, selecting bay J3 opens the kit trace, the donor label reads `6 on hand − 3 committed − 1 protected = 2 transferable`, Break-even shows a tie, and the benchmark loss case opens on day 41. Run the dev servers on free ports if 8000 or 5173 are taken.

## Handoff
URL, branch, final SHA (`git rev-parse HEAD` equals `git rev-parse origin/main`), CI status, startup commands, screenshots under `docs/screenshots/`, verified numbers, open items, and which checks actually ran.
