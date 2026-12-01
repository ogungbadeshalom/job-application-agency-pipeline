# Applyr System Specification

**Version:** 1.0
**Status:** Active Development
**Last Updated:** 2026-11-22

---

## Overview

Applyr is a consumer-grade job application automation system built **on top of DSH Desktop** (anywhere-labs/dsh-desktop). It uses a hybrid architecture:
- **Desktop App (DSH Desktop)** — Runs on user's laptop. Campaign builder, credential vault, live view, plugin hub, profiles, tray, auto-updater.
- **Gateway API (FastAPI)** — Runs on VPS. Control plane, auth, queue, WebSocket broker.
- **Runner Agent (Python)** — Runs on VPS. Executes campaigns via DSH plugins.
- **Plugin Agents (DSH)** — Browser automation, CAPTCHA solving, skill execution, verification, guardrails.

**Upstream:** https://github.com/anywhere-labs/dsh-desktop

---

## 1. System Overview

```
┌─────────────────────────────────────────────────────────────────────┐
│                        USER'S LAPTOP (DSH Desktop)                  │
│  ┌─────────────────────────────────────────────────────────────┐   │
│  │                   CHAT INTERFACE (Primary UI)               │   │
│  │  ┌─────────────────────────────────────────────────────┐    │   │
│  │  │ Applyr Assistant                                    │    │   │
│  │  ├─────────────────────────────────────────────────────┤    │   │
│  │  │ 🤖: "Hi! I've loaded your resume. What kind of      │    │   │
│  │  │      roles should I apply to today?"                │    │   │
│  │  │ 👤: "apply to 50 senior backend roles, remote,      │    │   │
│  │  │      Python/Go, Greenhouse + Lever"                 │    │   │
│  │  │ 🤖: "Campaign created. Start now?"                  │    │   │
│  │  │ 👤: "yes"                                           │    │   │
│  │  │ 🤖: "🚀 Started! Applied to Stripe ✅ | Vercel ✅"  │    │   │
│  │  │ 🤖: "⚠️ Datadog (Workday) needs manual review"      │    │   │
│  │  │ 👤: "stop after 20"                                 │    │   │
│  │  │ 🤖: "Stopped. 18 confirmed, 2 manual review."       │    │   │
│  │  └─────────────────────────────────────────────────────┘    │   │
│  │  [Live View]  [Results]  [Vault]  [Settings]                │   │
│  └─────────────────────────────────────────────────────────────┘   │
│         │                              │                              │
│         ▼                              ▼                              │
│  ┌──────────────┐              ┌──────────────┐                      │
│  │ Local Vault  │              │ Skill Cache  │  (DSH Desktop built- │
│  │ (age-encrypted)           │  (git-synced)  │   ins: profiles,     │
│  └──────────────┘              └──────────────┘   tray, shell, etc.) │
└────────────────────────────┬────────────────────────────────────────┘
                             │ HTTPS + WebSocket
                             ▼
┌─────────────────────────────────────────────────────────────────────┐
│                      VPS BACKEND (Hetzner CX22)                     │
│  ┌──────────────────┐  ┌──────────────────┐  ┌──────────────────┐  │
│  │ FastAPI Gateway  │  │ Runner Process   │  │ Encrypted Vault  │  │
│  │ (Control Plane)  │  │ (Sequential Queue)│ │ (age-encrypted)  │  │
│  ├──────────────────┤  ├──────────────────┤  ├──────────────────┤  │
│  │ POST /campaigns  │  │ Pop campaign     │  │ Decrypt creds    │  │
│  │ GET /campaigns/  │  │ Load skill       │  │ Per-campaign     │  │
│  │   :id/logs (WS)  │  │ Run via plugins  │  │ Keys never in    │  │
│  │ GET /results     │  │ Stream logs/SS   │  │ memory > run     │  │
│  │ POST /skills/sync│  │ Write evidence   │  │                  │  │
│  └──────────────────┘  └──────────────────┘  └──────────────────┘  │
```

---

## 2. Component Specifications

### 2.1 DSH Desktop App (Laptop)

Built on **DSH Desktop** (Tauri 2 + React). Extends upstream with Applyr-specific modules.

| Module | Responsibility | Tech |
|--------|---------------|------|
| **Chat Interface (Primary)** | Natural language campaign creation, control, results — dsh-im protocol | React + TypeScript + dsh-im |
| **Intent Parser** | Maps user messages → structured CampaignSpec / actions | Local LLM (Ollama/LM Studio) or cloud |
| **Credential Manager** | Encrypt/decrypt Gmail SMTP, LinkedIn, API keys locally (age) | age-encryption crate |
| **Live View** | WebSocket consumer — real-time logs, screenshots, progress (opened from chat) | Tauri WebSocket + React |
| **Results Dashboard** | Applied list, status filters, per-portal stats, export CSV/HTML | SQLite (local) + React |
| **Skill Cache** | Pull skills repo on startup, cache locally for offline viewing | git2-rs + serde |
| **Auto-Updater** | Check GitHub releases, download/apply update | tauri-updater |

**DSH Desktop Built-ins (Inherited):**
- Plugin Hub (install/manage DSH plugins)
- Profiles (isolated workspaces per campaign type)
- System Tray (background execution, notifications)
- Desktop Shell (file ops, process mgmt via `dsh-ops`)
- Window Management (multi-window, always-on-top for Live View)

**Data Stored Locally Only:**
- Encrypted credentials (age, passphrase from user)
- Campaign definitions (JSON)
- Results cache (SQLite)
- Skills repo clone (~50MB)

### 2.2 FastAPI Gateway (VPS)

| Endpoint | Method | Auth | Purpose |
|----------|--------|------|---------|
| `/campaigns` | POST | Bearer | Create campaign (spec + cred_refs) |
| `/campaigns` | GET | Bearer | List campaigns |
| `/campaigns/:id` | GET | Bearer | Get campaign status |
| `/campaigns/:id/logs` | GET (WS) | Bearer | Stream live logs/screenshots |
| `/campaigns/:id/results` | GET | Bearer | Get final results |
| `/campaigns/:id/retry` | POST | Bearer | Retry failed applications |
| `/skills/sync` | POST | Bearer | Trigger `git pull` on skills repo |
| `/vault/decrypt` | POST | Internal | Runner-only: decrypt creds for campaign |
| `/health` | GET | None | Health check |

**Auth:** API key per user (generated on first desktop app setup, stored in local vault)
**Rate Limits:** 60 req/min per key
**Database:** SQLite → Postgres when >10 users

### 2.3 Runner Process (VPS — Single Persistent Process)

```python
# Pseudocode: main loop
while True:
    campaign = queue.pop()  # blocking, FIFO
    if not campaign:
        await asyncio.sleep(5)
        continue
    
    runner = CampaignRunner(campaign)
    await runner.execute()  # streams logs via WS, writes evidence
    
    # Sequential — one campaign at a time
    # Scale: add runner #2 on same VPS later
```

**CampaignRunner.execute():**
1. Decrypt credentials via `/vault/decrypt` (runner-only endpoint)
2. `git pull` skills repo (or use cached)
3. Load portal skills for campaign's target portals
4. For each job URL in campaign:
   - Detect portal type (Greenhouse, Lever, Workday, company portal)
   - Load matching skill from `dsh-skills-manager`
   - Run skill via `dsh-windows-mcp` (Playwright + MCP)
   - Stream each step: `NAVIGATING → FILLING → SUBMITTING → CONFIRMED/FAILED`
   - Screenshot confirmation/error page via `modlens`
   - Write result to campaign DB (loopx)
   - Respect quotas, random delays (2-5min between apps)
5. Mark campaign complete, notify via WS

### 2.4 DSH Plugin Runtime (Pre-installed on VPS Image)

| Plugin | Repo | Purpose | Config |
|--------|------|---------|--------|
| `dsh-windows-mcp` | `hellohub1212/dsh-windows-mcp` | Playwright MCP server — click, type, navigate, screenshot | Port 3100 |
| `treg` | `treg-project/treg` | 60+ free-tier APIs (proxies, CAPTCHA, email, phone) | API keys in vault |
| `dsh-skills-manager` | `walkinglabs/dsh-skills-manager` | Load/execute skill files (markdown + code) | Skills repo path |
| `loopx` | `loopx-org/loopx` | Durable state machine, checkpoints, quotas | SQLite DB |
| `modlens` | `modlens-org/modlens` | Vision/OCR — read screenshots, verify text | — |
| `dsh-aurabot-qq` | `aurabot/dsh-aurabot-qq` | Guardrails — command allowlist, resource limits | Policy file |
| `dsh-ops` | `dsh-plugins/dsh-ops` | Shell, file ops, process management | — |
| `dsh-pocket` | `dsh-plugins/dsh-pocket` | Local key-value cache | — |
| `answer-me-with-html` | `answer-me/answer-me-with-html` | Structured extraction from HTML | — |
| `hellohub1212/dsh-windows-mcp` | (alt) | Alternative Windows MCP | Optional |

**Installation:** All baked into VPS Docker image at build time. No runtime install.

### 2.5 Portal Skills (Git-Synced Repo)

**Structure:**
```
skills/
├── greenhouse-apply/
│   ├── SKILL.md          # Instructions + selectors + verification
│   ├── selectors.json    # Portal-specific selectors (versioned)
│   └── verify.py         # Custom verification logic
├── lever-apply/
├── workday-apply/
├── company-portal-apply/  # Uses careers-search logic
├── generic-apply/
└── common/
    ├── base.py           # Shared base class
    ├── selectors/        # Shared selector utilities
    └── utils.py          # Common helpers
```

**Skill Contract (per ApplyOS portal-skill pattern):**
```markdown
---
name: greenhouse-apply
description: Apply to Greenhouse-hosted job postings
portal: greenhouse
selectors_version: "2026-11"
---
# Greenhouse Apply Skill

## Detection
URL pattern: `*boards.greenhouse.io*`, `*greenhouse.io/jobs/*`

## Steps
1. Navigate to job URL
2. Wait for `#apply-button` or `a[href*="apply"]`
3. Click apply → redirects to Greenhouse application form
4. Fill form fields from candidate profile
5. Upload resume (PDF)
6. Answer custom questions (map from profile)
7. Click submit
8. Verify: wait for URL containing `/thank-you` or `.greenhouse.io/success`
9. Screenshot confirmation page

## Selectors (in selectors.json)
- apply_button: `a[data-mapped="true"][href*="apply"]`
- first_name: `input[name="first_name"]`
- email: `input[name="email"]`
- resume_upload: `input[type="file"][accept=".pdf"]`
- submit: `button[type="submit"]`
- success_url_pattern: `*/thank-you*`

## Verification
- HTTP 200 on success URL
- Page contains "thank you" or "application received"
- Screenshot saved as evidence
```

---

## 3. Data Models

### Campaign (API + Local)
```json
{
  "id": "cmp_abc123",
  "user_id": "usr_xyz",
  "name": "Senior Backend - Remote",
  "spec": {
    "role": "Senior Backend Engineer",
    "seniority": "senior",
    "locations": ["Remote", "US", "EU"],
    "keywords": ["Python", "Go", "PostgreSQL", "AWS"],
    "portals": ["greenhouse", "lever", "workday", "company-portal"],
    "exclude_keywords": ["onsite", "hybrid", "visa sponsorship required"],
    "daily_quota": 20,
    "delay_range_min": 120,
    "delay_range_max": 300
  },
  "resume_path": "local://resume.pdf",
  "cred_refs": {
    "gmail_smtp": "cred_gmail_1",
    "linkedin": "cred_li_1",
    "treg_api": "cred_treg_1"
  },
  "status": "pending|running|paused|completed|failed",
  "created_at": "2026-11-22T10:00:00Z",
  "started_at": null,
  "completed_at": null
}
```

### Application Result (per job)
```json
{
  "campaign_id": "cmp_abc123",
  "job_url": "https://boards.greenhouse.io/stripe/jobs/12345",
  "portal": "greenhouse",
  "company": "Stripe",
  "role": "Senior Backend Engineer",
  "status": "confirmed|failed|manual_review",
  "started_at": "2026-11-22T10:15:00Z",
  "completed_at": "2026-11-22T10:18:30Z",
  "evidence": {
    "screenshots": ["s3://applyr-evidence/cmp_abc123/job_12345/confirm.png"],
    "logs": ["Navigating...", "Filling form...", "Submitted", "Confirmed"],
    "final_url": "https://boards.greenhouse.io/stripe/jobs/12345/thank-you"
  },
  "error": null,
  "retry_count": 0
}
```

### Credential (Encrypted in Local Vault)
```json
{
  "id": "cred_gmail_1",
  "type": "gmail_smtp",
  "label": "Primary Gmail",
  "encrypted": "age-encrypted-blob",
  "meta": {
    "email": "user@gmail.com",
    "smtp_host": "smtp.gmail.com",
    "smtp_port": 587
  }
}
```

---

## 4. Communication Protocol

### WebSocket Events (VPS → Laptop)
```typescript
type WSMessage =
  | { type: "campaign_started"; campaign_id: string; timestamp: string }
  | { type: "job_started"; campaign_id: string; job_url: string; portal: string }
  | { type: "step"; campaign_id: string; job_url: string; step: "navigating" | "filling" | "submitting" | "verifying"; message: string }
  | { type: "screenshot"; campaign_id: string; job_url: string; image_base64: string; label: string }
  | { type: "job_completed"; campaign_id: string; job_url: string; result: JobResult }
  | { type: "campaign_progress"; campaign_id: string; completed: number; total: number; failed: number }
  | { type: "campaign_completed"; campaign_id: string; summary: CampaignSummary }
  | { type: "error"; campaign_id: string; job_url?: string; message: string; fatal: boolean };
```

### Runner → Gateway (Internal HTTP)
- `POST /internal/campaigns/:id/heartbeat` — every 30s
- `POST /internal/campaigns/:id/step` — step update (batched)
- `POST /internal/campaigns/:id/result` — job result
- `POST /internal/campaigns/:id/complete` — campaign done

---

## 5. Security & Privacy

| Layer | Mechanism |
|-------|-----------|
| **Laptop Vault** | age encryption (X25519+ChaCha20Poly1305), passphrase from user, never written to disk unencrypted |
| **Credential Transfer** | Laptop encrypts with VPS public key → sends `cred_refs` → VPS decrypts per-campaign only in runner memory |
| **VPS Vault** | age-encrypted SQLite, decrypted via `/vault/decrypt` (runner-only, mTLS) |
| **API Auth** | Per-user API key (32 bytes, generated on first setup), hashed in DB (argon2) |
| **WebSocket** | Same API key, upgrade header |
| **Network** | VPS: UFW allow 443 (Caddy) + 22 (SSH key only). Caddy handles TLS (Let's Encrypt). |
| **Runner Isolation** | `dsh-aurabot-qq` guardrails: allowlist = Playwright, `treg` CLIs, `git`, `python`, `node`. Deny all else. |
| **Data Retention** | Evidence screenshots: 30 days auto-delete. Campaign results: 1 year. User can purge anytime. |

---

## 6. Harness Engineering Checklist (WalkingLabs)

Every component must have:

| Subsystem | Applyr Implementation |
|-----------|----------------------|
| **Rules** | `SKILL.md` per portal + `AGENTS.md` for runner + `CLAUDE.md` for desktop |
| **Tools** | `dsh-windows-mcp` (click/type), `treg` (APIs), `dsh-ops` (shell), `modlens` (vision) |
| **Environment** | VPS Docker image (locked versions: Playwright 1.48, Python 3.11, Node 20, Bun 1.1) |
| **State** | `loopx` campaign DB (SQLite) + `dsh-pocket` cache + WebSocket event log |
| **Feedback** | Screenshot verification → `modlens` OCR → explicit "confirmed/failed" → retry logic |

**Verification at Every Step:**
- Portal detection: `careers-search discover` → confirms board type
- Form fill: each field verified after input (read back value)
- Submit: wait for success URL pattern + screenshot + OCR "thank you"
- Failure: screenshot error, classify (CAPTCHA, login, selector changed, network)
- Retry: max 3, exponential backoff, then `manual_review`

---

## 7. Deployment

### VPS Setup (One-Time)
```bash
# Hetzner CX22: 2 vCPU, 4GB RAM, 40GB SSD, 20TB/mo ~$4/mo
# OS: Ubuntu 24.04 LTS

# 1. Install Docker + Caddy
# 2. Build runner image (Dockerfile bakes all plugins)
# 3. Run: docker run -d --name applyr-runner \
#      -v /opt/applyr/vault:/vault \
#      -v /opt/applyr/skills:/skills \
#      -v /opt/applyr/evidence:/evidence \
#      -e API_URL=https://api.yourdomain.com \
#      -e RUNNER_ID=main \
#      applyr-runner:latest

# 4. Run Gateway: docker run -d --name applyr-api \
#      -p 8000:8000 \
#      -v /opt/applyr/db:/data \
#      -v /opt/applyr/vault:/vault \
#      applyr-api:latest

# 5. Caddy reverse proxy: api.yourdomain.com → localhost:8000 (TLS auto)
```

### Desktop App Distribution
- **Build:** `cargo tauri build` → `.dmg` (macOS), `.msi` (Windows), `.AppImage` (Linux)
- **Update:** GitHub Releases + `tauri-updater` (check on startup)
- **First Run:** Generate API key → save to local vault → register with VPS

---

## 8. Build Phases

| Phase | Duration | Deliverable |
|-------|----------|-------------|
| **1. VPS Runner Core** | 1 week | Runner executes Greenhouse apply skill end-to-end on real job |
| **2. FastAPI Gateway** | 3 days | Campaign CRUD, WebSocket streaming, vault decrypt |
| **3. Tauri Desktop** | 1 week | Campaign builder, live view, results dashboard, vault |
| **4. Portal Skills** | 1 week | Greenhouse, Lever, Workday, Company Portal, Generic |
| **5. Polish & Harden** | 1 week | Retry logic, guardrails, auto-update, error reporting |
| **Total** | **~4 weeks solo** | Usable by friends |

---

## 9. What We Explicitly DON'T Build (v1)

- Multi-tenant SaaS (single user → small group)
- Mobile app
- Stripe/billing
- Job discovery/scraping (user provides URLs or simple keyword search via `treg`)
- Fit scoring/ranking (ApplyOS does this; we focus on *application*)
- Interview prep
- Cover letter generation
- Team/collaboration features
- Plugin marketplace UI (skills via Git sync only)

---

## 10. Success Criteria (v1)

- Apply to 50+ jobs across Greenhouse/Lever/Workday/Company portals
- >90% confirmation rate (screenshot verified)
- <5% manual review rate
- Desktop app stays responsive during 4-hour campaign
- VPS costs stay <$5/mo
- Zero credential leaks
- Friend can install, configure, run campaign in <15 min

---

## Appendix: Plugin Install Commands (VPS Image Build)

```dockerfile
# Base: ubuntu:24.04 + python3.11 + node20 + bun + playwright deps
# Install DSH Plugin Hub
RUN curl -fsSL https://dsh-plugin.org/install.sh | bash

# Required plugins (baked into image)
RUN dsh plugin install hellohub1212/dsh-windows-mcp --version latest
RUN dsh plugin install treg-project/treg --version latest
RUN dsh plugin install walkinglabs/dsh-skills-manager --version latest
RUN dsh plugin install loopx-org/loopx --version latest
RUN dsh plugin install modlens-org/modlens --version latest
RUN dsh plugin install aurabot/dsh-aurabot-qq --version latest
RUN dsh plugin install dsh-plugins/dsh-ops --version latest
RUN dsh plugin install dsh-plugins/dsh-pocket --version latest
RUN dsh plugin install answer-me/answer-me-with-html --version latest

# Optional alternative
# RUN dsh plugin install hellohub1212/dsh-windows-mcp --version latest --alias windows-mcp-alt

# Configure guardrails policy
COPY guardrails.policy /etc/dsh/aurabot/policy.yaml

# Verify all plugins load
RUN dsh plugin list --verify
```

---

## Appendix: Directory Structure (VPS)

```
/opt/applyr/
├── vault/              # age-encrypted SQLite (credentials)
│   └── vault.db
├── skills/             # Git clone of skills repo
│   └── .git/
├── evidence/           # Screenshots (auto-pruned 30 days)
│   └── cmp_abc123/
│       └── job_12345/
│           ├── confirm.png
│           └── error.png
├── runner.db           # loopx campaign state (SQLite)
├── logs/               # Runner logs (rotated daily)
└── config.yaml         # Runner config
```

---

## Appendix: Directory Structure (Laptop)

```
~/Applyr/
├── vault/              # age-encrypted credentials (never synced)
│   └── vault.db
├── campaigns/          # Campaign JSON files
├── results/            # Local SQLite cache of results
├── skills/             # Git clone of skills repo (for offline viewing)
├── resume.pdf          # User's resume
└── config.json         # App config (API URL, user ID, theme)
```

---

## Appendix: Original Plugin Manifest (Preserved)

### 📋 Plugin Manifest

| # | Plugin ID | Category | Priority | Install Command |
|---|-----------|----------|----------|-----------------|
| 1 | `dshplugin/dsh-plugin-hub` | Marketplace | **Required** | Settings → Plugin Market |
| 2 | `xmanrui/dsh-im` | Integration | **Required** | `dsh plugin install xmanrui/dsh-im` |
| 3 | `t-auto/dsh-ops` | Tools | **Required** | `dsh plugin install t-auto/dsh-ops` |
| 4 | `hellohub1212/dsh-windows-mcp` | Tools | **Required** | `dsh plugin install hellohub1212/dsh-windows-mcp` |
| 5 | `accomplish07zrh-eng/dsh-aurabot-qq` | Integration | **Required** | `dsh plugin install accomplish07zrh-eng/dsh-aurabot-qq` |
| 6 | `sixtysevenlf/dsh-skills-manager` | DevOps | **Required** | `dsh plugin install sixtysevenlf/dsh-skills-manager` |
| 7 | `loopx-project/loopx` | Tools | **Required** | `dsh plugin install loopx-project/loopx` |
| 8 | `superdesigndev/treg` | Tools | **Required** | `dsh plugin install superdesigndev/treg` |
| 9 | `liustack/modlens` | Tools | **Required** | `dsh plugin install liustack/modlens` |
| 10 | `shaobeichen/dsh-pocket` | Integration | **Required** | `dsh plugin install shaobeichen/dsh-pocket` |
| 11 | `qingyuna/answer-me-with-html` | Tools | **Required** | `dsh plugin install qingyuna/answer-me-with-html` |
| 12 | `c1overzz/dsh-bili-scroll` | Optional | Low | `dsh plugin install c1overzz/dsh-bili-scroll` |

---

## Appendix: Environment Variables Required

```bash
# Core
TREG_TOKEN=                    # Treg/OpenRouter token (free tier)
TG_BOT_TOKEN=                  # Telegram bot token
TG_CHAT_ID=                    # Your Telegram chat ID
WEBHOOK_URL=                   # Optional: n8n/webhook endpoint
WEBHOOK_SECRET=                # Webhook HMAC secret

# Email (already configured)
SMTP_HOST=smtp.gmail.com
SMTP_PORT=587
SMTP_USER=badeshalom@gmail.com
SMTP_PASS=${GMAIL_APP_PASSWORD}  # In .env.local

# Applyr paths
APPLYR_ROOT=~/applyr
LOOPX_DB=~/applyr/loopx.db
SKILLS_DIR=~/applyr/skills
REPORTS_DIR=~/applyr/reports
```