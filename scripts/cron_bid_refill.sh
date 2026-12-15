#!/bin/bash
# Daily strict bid-rules refill for Andrew Assaly (cron entry 06:00 UTC).
# Runs JobSpy boards + Job River through the full deterministic gate chain.
cd /root/job-agency || exit 1
export PATH=/usr/local/bin:/usr/bin:/bin:$PATH
export BID_PROFILE_ID=ea626c44-4f0b-442f-8464-4796016983e9
export BID_STRICT=1  # 72h Canada-only, original default rules (reverts Nov-29 bulk decision for this client)
# Disk pre-flight guard: past incident = refill hit ENOSPC and PG dropped connections
# (multi-tenant paid service). Skip this refill rather than crash PG. Floor matches the
# health_smoke.mjs CAPACITY check (1.5G). Healthy days behave identically — one df call.
FREE_KB=$(df -Pk / | awk 'NR==2 {print $4}')
if [ "$FREE_KB" -lt 1572864 ]; then
  echo "bid-refill SKIPPED $(date -u +%FT%TZ): only $((FREE_KB/1024))M free on / (floor 1.5G) — refill would risk ENOSPC/PG drop. Free disk, then re-run." >> /root/job-agency/tmp/bid_refill.log
  exit 0
fi
npx tsx scripts/bid_bulk_refill.ts >> /root/job-agency/tmp/bid_refill.log 2>&1
echo "bid-refill cron run complete: $(date -u +%FT%TZ)" >> /root/job-agency/tmp/bid_refill.log