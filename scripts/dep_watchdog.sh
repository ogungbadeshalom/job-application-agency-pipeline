#!/bin/bash
# Dependency watchdog — checks every moving part against its source.
# Usage: dep_watchdog.sh [--quiet]   (--quiet prints nothing when all green,
# used by the daily cron; manual runs always print full status)
set -u
QUIET=0
[ "${1:-}" = "--quiet" ] && QUIET=1

DRIFT=""
note() { DRIFT="${DRIFT}${1}"$'\n'; }

# --- jobspy (upstream build from /root/jobspy-src) -----------------------------
# 1.5.0 build of speedyapply/JobSpy main; PyPI `jobspy` only carries 0.31.x so
# NEVER compare against PyPI. Report installed version (importlib.metadata) and
# flag unpulled upstream commits in /root/jobspy-src instead.
JPY_INST=$(/usr/bin/python3 -c "import importlib.metadata as m; print(m.version('python-jobspy'))" 2>/dev/null)
[ -z "$JPY_INST" ] && JPY_INST=$(/usr/bin/python3 -c "import importlib.metadata as m; print(m.version('jobspy'))" 2>/dev/null)
if [ -d /root/jobspy-src/.git ]; then
  (cd /root/jobspy-src && git fetch origin -q 2>/dev/null)
  SBEHIND=$(git -C /root/jobspy-src rev-list --count HEAD..origin/main 2>/dev/null || echo "?")
  case "$SBEHIND" in
    "?") note "jobspy-src: sync check failed (rev-list HEAD..origin/main)" ;;
    0) : ;;
    *) note "jobspy-src: $SBEHIND commit(s) behind origin/main (speedyapply/JobSpy) — git pull + pip install --break-system-packages + run_jobspy.py smoke" ;;
  esac
fi

# --- mcporter (global npm) ----------------------------------------------------
# 0.17.1+ requires node>=24; box runs node 22 so the upgrade is BLOCKED, not
# missed. Report as INFO (manual runs only), not as drift.
MC_INST=$(/usr/local/bin/mcporter --version 2>/dev/null | head -1)
MC_LATEST=$(npm view mcporter version 2>/dev/null || echo "?")
NODE_MAJOR=$(node --version 2>/dev/null | sed 's/^v//' | cut -d. -f1)
INFO=""
if [ -n "$MC_INST" ] && [ "$MC_LATEST" != "?" ] && [ "$MC_INST" != "$MC_LATEST" ]; then
  if [ "${NODE_MAJOR:-0}" -ge 24 ]; then
    note "mcporter: $MC_INST vs latest $MC_LATEST (node>=24 satisfied — safe to upgrade)"
  else
    INFO="mcporter pinned $MC_INST (latest $MC_LATEST needs node>=24; box on node $NODE_MAJOR)"
  fi
fi

# --- cloudflared --------------------------------------------------------------
CF_INST=$(/usr/local/bin/cloudflared --version 2>/dev/null | awk '{print $2}' | head -1)
if ! command -v cloudflared >/dev/null; then
  note "cloudflared: BINARY MISSING"
fi

# --- cloned-repo sync ----------------------------------------------------------
# applyos-job-river (own repo — must stay in sync with origin)
if [ -d /root/applyos-job-river/.git ]; then
  (cd /root/applyos-job-river && git fetch origin -q 2>/dev/null)
  BEHIND=$(cd /root/applyos-job-river && git rev-list --count HEAD..origin/main 2>/dev/null || echo "?")
  [ "${BEHIND:-?}" != "0" ] && note "applyos-job-river: $BEHIND commit(s) behind origin/main"
  [ -z "${BEHIND:-}" ] && note "applyos-job-river: sync check failed"
fi
# JobSpy fork vs upstream (josiahcarlson/jobs)
if [ -d /root/JobSpy-improved/.git ]; then
  (cd /root/JobSpy-improved && git fetch upstream -q 2>/dev/null)
  UPSTREAM=$(git -C /root/JobSpy-improved remote | grep -c '^upstream$')
  if [ "$UPSTREAM" = "0" ]; then
    note "JobSpy-improved: no 'upstream' remote (josiahcarlson/jobs) configured"
  else
    FBEHIND=$(cd /root/JobSpy-improved && git rev-list --count HEAD..upstream/main 2>/dev/null || echo "?")
    [ "${FBEHIND:-?}" != "0" ] && note "JobSpy fork: $FBEHIND commit(s) behind upstream/josiahcarlson/jobs"
  fi
fi
# job-agency main repo
if [ -d /root/job-agency/.git ]; then
  (cd /root/job-agency && git fetch origin -q 2>/dev/null)
  JBEHIND=$(cd /root/job-agency && git rev-list --count HEAD..origin/main 2>/dev/null || echo "?")
  [ "${JBEHIND:-?}" != "0" ] && note "job-agency: $JBEHIND commit(s) behind origin/main (unpulled work)"
  UNCOMMITTED=$(cd /root/job-agency && git status --porcelain 2>/dev/null | wc -l)
  [ "${UNCOMMITTED:-0}" -gt 0 ] && note "job-agency: $UNCOMMITTED uncommitted file(s)"
fi

# --- patchright browser alignment ----------------------------------------------
BI=/root/.linkedin-mcp/browser-install.json
if [ -f "$BI" ]; then
  REQ=$(grep -oP '"chromium_headless_shell-": "\K[0-9]+' "$BI" | head -1)
  HAVE=$(ls -d /root/.linkedin-mcp/patchright-browsers/chromium_headless_shell-* 2>/dev/null | grep -oP '\d+$' | head -1)
  if [ -n "${REQ:-}" ] && [ "${REQ}" != "${HAVE:-}" ]; then
    note "patchright: browser-install.json wants headless-shell $REQ, have ${HAVE:-none}"
  fi
  [ -z "${HAVE:-}" ] && note "patchright: no headless-shell installed at all"
fi

# --- linkedin MCP pin (must stay pinned, never @latest) -------------------------
if [ -f /root/.mcporter/mcporter.json ] && grep -q "mcp-server-linkedin@latest" /root/.mcporter/mcporter.json; then
  note "linkedin MCP: still on @latest — PIN IT (fastmcp drift breaks it; see DEPENDENCY-UPDATES.md)"
fi

# --- output -------------------------------------------------------------------
if [ -n "$DRIFT" ]; then
  echo "DEP WATCHDOG — ${HOSTNAME} $(date -u +%FT%TZ)"
  echo "$DRIFT"
  exit 1
fi
if [ "$QUIET" = "0" ]; then
  echo "ALL GREEN — jobspy $JPY_INST | mcporter $MC_INST | cloudflared ${CF_INST:-missing} | node $(node --version 2>/dev/null)"
  [ -n "$INFO" ] && echo "INFO: $INFO"
fi
exit 0