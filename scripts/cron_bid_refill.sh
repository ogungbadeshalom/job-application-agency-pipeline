#!/bin/bash
# Daily strict bid-rules refill for Andrew Assaly (cron entry 06:00 UTC).
# Runs JobSpy boards + Job River through the full deterministic gate chain.
cd /root/job-agency || exit 1
export PATH=/usr/local/bin:/usr/bin:/bin:$PATH
export BID_PROFILE_ID=ea626c44-4f0b-442f-8464-4796016983e9
export BID_STRICT=1  # 72h Canada-only, original default rules (reverts Nov-29 bulk decision for this client)
npx tsx scripts/bid_bulk_refill.ts >> /root/job-agency/tmp/bid_refill.log 2>&1
echo "bid-refill cron run complete: $(date -u +%FT%TZ)" >> /root/job-agency/tmp/bid_refill.log