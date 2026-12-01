#!/bin/bash
# Start script for job-bidder Next.js app
# Bypasses PM2 ProcessContainerFork issues

set -a
source /root/job-agency/.env.local
set +a

export NODE_ENV=production
export PORT=3000
export NODE_PATH=/root/.hermes/node/.npm-global/lib/node_modules

cd /root/job-agency
/root/.hermes/node/bin/node node_modules/next/dist/cli/next-start.js -p 3000
