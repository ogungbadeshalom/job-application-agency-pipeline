# Jobly SPECS.md — Autonomous Job Application Agent (Windows Desktop)

Source of truth for the Jobly product. Locked decisions (2026-12-03, all confirmed by Shalom).
Supersedes earlier applyr-drafts where they conflict.

## Product in one sentence
A Windows desktop app where the user types what they want in plain English
("get me hired", "apply to senior data engineer jobs") and an AI agent
autonomously finds matching jobs, opens each application form in a VISIBLE
Chrome window, fills it with the user's profile + resume, and submits —
all watched live. Includes an encrypted settings vault, own-Gmail verification
hook, and a local analytics report.

## Pricing (locked)
- Tier 1: 500 applications for $49
- Tier 2: 1000 applications for $89
- Running out mid-cycle → user can top up for more
- Metering: minimal usage counter PHONE-HOME (stub in v1 — get the app
  working first; accounts/license system comes after)

## Architecture (locked)
- **Shell:** Our OWN Electron shell. NEVER rebrand AnythingLLM's closed-source
  desktop wrapper — ship the MIT core (server + frontend + collector) inside
  our own wrapper. This is a license landmine: their wrapper is no-modification
  proprietary; the core is MIT.
- **Base:** AnythingLLM MIT core (fork v1.20.0 baseline) — keep their chat +
  document workspace UI (resume/profile storage = their docs feature), REBRAND
  and adapt it to feel like a job-application AI agent. CHANGE VIA ENV-FLAGS /
  DISABLE-FIRST; delete later; keep upstream-mergeable. Do not break upstream
  features (hard requirement from Shalom).
- **Driver:** Midscene.js (`@midscene/web` 1.19+, MIT, vision-driven — model
  sees the screen; no selector/captcha wars; puppeteer-core dep not playwright;
  no Rust). Drives the user's INSTALLED Chrome via CDP with a COPIED profile
  (`launch_persistent_context`) — never the live profile. Visible window.
- **Sourcing:** Job River (`/root/applyos-job-river`) + Job Pond
  (`/root/jobpond`) — the agent pulls jobs from the pool (greenhouse/ashby/lever
  board APIs + remoteok/jobicy/workingnomads/remotive/weworkremotely feeds),
  not from zero.
- **Application support:** ALL boards in the pool — reuse the job-app-filler
  extension's field adapters (greenhouse classic + react, lever, workday,
  ashby) inside the Electron app.
- **LLM:** App calls OUR gateway → freeinference.org (user chose free tier over
  DeepSeek-official despite the quota risk, with full knowledge). Keep provider
  pluggable so a paid fallback can swap in. Free inference = pennies/cents.

## Agent loop (locked)
1. User types intent in plain English.
2. Agent pulls matching jobs from Job River/Pond.
3. BEFORE starting: may ask "review the queued jobs?" — if no response in time,
   **start applying automatically** (timeout default = proceed).
4. Per job: open visible Chrome (copied profile) → read form → tailor resume +
   cover letter via gateway → fill → vision-verify → SUBMIT.
5. User watches live; can pause/skip anytime even during a submission.
6. Record application in local analytics; phone-home counter.

## Guardrails (non-negotiable, set by Shalom's acceptance)
- DO-NOT-APPLY list — employer domains (current employer!). Hard gate BEFORE
  any form opens. Missing this = career-ending bug; required setup field.
- Copy profile, never live Chrome profile.
- Human takeover anytime; pause/skip/stop always available.

## Data & accounts
- Single-user app per install. No agency/multi-user features (explicit).
- Settings vault (encrypted): personal info, resumes, career history, site
  passwords.
- Gmail hook: user connects their OWN Gmail via app password for verification
  codes (codes arrive where the user applied from — a shared mailbox can't work).
- Users own data locally (SQLite). Server hosts ONLY supply engine + gateway
  config + (later) meter/license.

## v1 scope (get the app working — accounts CAN wait)
1. Electron shell + AnythingLLM core rebranded, chat + docs working
2. Gateway call from app (freeinference), tailoring prompts (TAILOR_RESUME /
   COVER_LETTER / ANSWER_QUESTIONS / JOB_MATCH exist in applyr-electron
   scaffold)
3. Job River/Pond pull + queue UI with review-or-auto-start — DONE 2026-12-03:
   /api/jobly/jobs (pull|mark|stats) + /jobs page (search, pull, apply/skip,
   live counters), all verified live
4. Midscene driver on installed Chrome (copied profile) + extension field
   adapters — DONE (driver) 2026-12-03: jobly/agent.js launches visible Chrome
   on copied profile, vision form-detection (skips off-site boards), learns
   real input labels, aiInput fills (Linear/Ashby: Name+Email verified).
   Remaining: reuse extension field adapters as a deterministic fast-path
5. Watch-live UI, pause/skip, submit, local analytics
6. Do-not-apply gate + submission cap
7. Meter phone-home stub (no accounts yet)

## Build constraints
- Installer ~90-110MB: NO Python sidecar, NO bundled Chromium — drive the
  user's installed Chrome.
- $0 operating cost (free inference; VPS already paid for).
- Node 24+.
- **Dual target:** Windows = shipped product (Level ./electron-builder artifact).
  Linux = DEV/ITERATION build on this VPS (I run + drive it under Xvfb to test
  every change before it ships to Windows). Keep the shell and the agent loop
  platform-agnostic; only the installer target differs.

## Repos
- `jobly` working repo (to be created from AnythingLLM v1.20.0 fork)
- `/root/jobly-study/` — reference clone, never edit
- `/root/applyr-electron/` — Electron shell scaffold (llmGateway.ts prompts)
- `/root/applyos-job-river/`, `/root/jobpond/` — supply engine (read-only
  consumers, don't break them)
- `/root/job-app-filler/` — extension whose field adapters get reused
## Update & delivery model (locked 2026-12-03)
- **Auto-update is the delivery channel.** First Windows build ships with
  electron-updater wired to GitHub Releases. Whenever code changes:
  1. I commit + push (or Monday maintenance does)
  2. A tag/CI run publishes a release
  3. The user's app shows "update available" and applies it in-app — NO
     reinstall, NO manual zip, NO version confusion ever again
- Update channel: stable (default) — user just clicks Update.
- The tunnel-zip workflow becomes dev/test-only; production users update in-app.
