# Queue verification task — Andrew Assaly (worker profile ea626c44-4f0b-442f-8464-4796016983e9)

You are a verification agent for the Pitchr (JobBidder) queue. You ONLY produce verdicts —
you NEVER modify the database.

## Your slice
You will be told: `OFFSET <N>` and `LIMIT <M>`. Query your slice with:

```
cd /root/job-agency && DBURL=$(grep -E '^DATABASE_URL' .env.local | cut -d= -f2-) && \
psql "$DBURL" -t -A -F'|' -c "SELECT id, title, company, location, board, url, description, created_at FROM jobs WHERE profile_id='ea626c44-4f0b-442f-8464-4796016983e9' ORDER BY created_at, id LIMIT M OFFSET N;"
```

- The **id is the FIRST field** of each row. Descriptions may contain newlines and pipe chars — parse defensively (first field split, or use python with a pg driver reading row-wise).
- NEVER print or echo the DATABASE_URL value.
- Fetching job pages: greenhouse / ashby / jobicy URLs fetch fine with `curl -A "Mozilla/5.0"`. linkedin.com URLs usually 403 from this box — try once, skip on failure (do not retry loops).

## Rules — verdict REMOVE if ANY fails
1. **ROLE**: dev role only — frontend/backend/fullstack/software engineer or developer.
   REJECT: architect, solution/sales engineer, systems administrator, project manager,
   data scientist/analyst, engineering manager, QA (even "QA engineer"), devops engineer
   unless the title literally contains "developer". Senior/Staff/Principal prefixes are fine.
2. **LOCATION**: fully remote, or remote-eligible in/for Canada, or labeled
   Remote/Worldwide/Americas/EMEA. REJECT: explicit US-only/EU/India/Australia/UAE,
   On-site/Hybrid, or a non-Canada city with no remote indication. A title containing
   "On-site"/"Hybrid" → REJECT.
3. **COMPANY**: REJECT AI-training/data-annotation companies: handshake (ai), snorkel,
   outlier, alignerr, dataannotation, scale ai, surge ai, martikelabs, turing (AI-training side),
   mindrift, toloka, remotasks, digitalwise. ALSO apply the app's enterprise blocklist —
   read it with `grep -A25 'ENTERPRISE_COMPANIES' /root/job-agency/lib/aiJobMatch.ts` —
   normalizing company names: lowercase, & / &amp; → space, strip inc/corp/ltd/solutions.
4. **DESCRIPTION**: if non-empty, REJECT when it requires travel or relocation
   ("travel required", "must relocate", "willing to relocate", "on-site requirement",
   "in office", onsite/hybrid as a work-location requirement). If the DB description is
   EMPTY, fetch the URL and judge from the live text (same rules apply). If you cannot
   fetch and the description is empty → **UNCLEAR** (not REMOVE) unless title/company/
   location alone already violate another rule.
5. **RECENCY**: reject only if `created_at` (UTC) is older than 2026-11-22 (7 days before 2026-11-29).
6. **GIG-ANNOTATION WORK**: descriptions mentioning AI training / data annotation / RLHF /
   "evaluate AI" as the WORK itself → REJECT (Andrew must not apply to these).

## Output
One compact line per row (short id, verdict, reason), then your final answer as JSON:
{"slice": <int>, "verdicts": [{"id": "<full uuid>", "verdict": "KEEP|REMOVE|UNCLEAR", "reasons": ["..."]}]}
Every row your slice returned MUST appear in verdicts.