#!/bin/sh
# ATS sweeper rotation cron: 4 passes/day over all eligible boards (8,968).
# Each run covers a quarter (2250 boards) via offset rotation, so every board
# is refreshed ~once per 6h = 4x full coverage per day. ~25 min/pass.
# Also refreshes the board list from upstream each run.
cd /root/job-agency || exit 1
export PATH=/usr/local/bin:/usr/bin:/bin:$PATH
LOG=/root/job-agency/tmp/ats_sweep.log
export DATABASE_URL=$(grep -E '^DATABASE_URL' .env.local | cut -d= -f2- | tr -d '"')

log() { echo "[$(date -u +%FT%TZ)] $*" >> "$LOG"; }

# refresh board list quietly (keep going if upstream is unreachable)
git -C scripts/ats-job-boards pull --quiet 2>/dev/null || log "board list pull failed (stale list ok)"

# pick quarter by UTC hour: 0-5 -> 0, 6-11 -> 1, 12-17 -> 2, 18-23 -> 3
H=$(date -u +%H)
Q=$(( H / 6 ))
OFF=$(( Q * 2250 ))

log "rotation pass q=$Q offset=$OFF"
timeout 1750 npx tsx scripts/ats_sweep.ts --limit=2250 --offset="$OFF" >> "$LOG" 2>&1
rc=$?
log "rotation pass rc=$rc"
exit $rc