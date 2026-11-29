# Dependency Update Policy

Auto-discover, auto-notify, manual-act. Dependabot opens PRs; the box-side
watchdog (`scripts/dep_watchdog.sh`, daily) pings drift on git clones,
toolchains and browser alignment; nothing merges without a smoke test.

## Layers
1. **Dependabot** (`.github/dependabot.yml`) — npm + pip + GitHub Actions PRs.
   Merging is manual; every PR ships with a test pass (`npm run build`,
   `npx tsc --noEmit`, `scripts/river-smoke.ts`).
2. **Watchdog cron** — `scripts/dep_watchdog.sh --quiet` daily 06:15 UTC
   (Hermes cron). Green = one short line; drift = full report in Telegram.
3. **Manual updates only for the pin-list below.**

## Pin-list — never auto-update, ALWAYS test after
| Package | Pinned at | Why |
|---|---|---|
| `jobspy` (pip) | **1.5.0** upstream main build (speedyapply/JobSpy git) | Pinned to upstream main build 1.5.0 from `/root/jobspy-src` (git clone of github.com/speedyapply/JobSpy main, installed via pip). PyPI `jobspy` only has 0.31.x — 1.x is NOT published there. Update: `git pull` in `/root/jobspy-src` → `pip install --break-system-packages` → `scripts/run_jobspy.py` smoke. |
| `mcp-server-linkedin` (uvx) | **4.31.0** (pinned in mcporter.json), never `@latest` | `@latest` drift broke it twice (fastmcp 3.4.7 pin, then fastmcp>=4.0.10 requirement). Uv cache self-wipes too. |
| `mcporter` (global npm) | 0.9.0 | 0.17.1+ requires node>=24; the box runs node 22. Upgrade only together with a node upgrade + full app test pass. |
| `patchright` + browsers | align `browser-install.json` | Version mismatch stalls the LinkedIn MCP ("setup not complete"). Update browser + metadata TOGETHER (see `references/linkedin-descriptions-and-remote-filter.md` Blocker #1). |
| `playwright` (npm) | deliberate install | Added for `scripts/wwr_canada_refill.ts`; browser download is ~126MB and PLAYWRIGHT_BROWSERS_PATH must be unset for it (else it points at the linkedin patchright dir). |

## Update runbook (when something drifts)
1. `bash scripts/dep_watchdog.sh` — see what moved.
2. Apply the update (npm/pip/git).
3. Verify: `npx tsc --noEmit && npm run build`, `scripts/river-smoke.ts`,
   one `linkedin.search_jobs` call if the MCP was touched, one JobSpy pass for jobspy.
4. Commit + push to main, watch the pm2 app restart clean.