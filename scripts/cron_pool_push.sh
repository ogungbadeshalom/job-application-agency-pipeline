#!/bin/sh
# Hourly pool -> queue push (JobPond + JobRiver) for ALL worker-assigned profiles.
# The pools scrape on their own hourly daemon loop; this cron reads every
# profile's rules and inserts new matches so queues grow without anyone clicking.
cd /root/job-agency || exit 1
export PATH=/usr/local/bin:/usr/bin:/bin:$PATH
LOG=/root/job-agency/tmp/pool_push.log

log() { echo "[$(date -u +%FT%TZ)] $*" >> "$LOG"; }

timeout 590 npx tsx scripts/pool_push_all.ts >> "$LOG" 2>&1
rc=$?
log "pool push pass rc=$rc"
exit $rc