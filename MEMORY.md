# Applyr Persistent Memory

**Purpose:** Durable facts, decisions, and conventions that survive across sessions. Updated when learning something that applies to ALL future work on Applyr.

---

## Project Identity

| Fact | Value |
|------|-------|
| **Project Name** | Applyr |
| **Tagline** | Consumer-grade job application automation |
| **Architecture** | Hybrid: DSH Desktop (laptop) + Single persistent runner (Hetzner VPS) |
| **Desktop Base** | DSH Desktop (anywhere-labs/dsh-desktop) — Tauri 2 + React |
| **Budget** | $0 dev, $4/mo ops (Hetzner CX22) |
| **Privacy Model** | User data never leaves their control; VPS is user's backend |
| **Target User** | Individual job seekers, small groups (friends) |
| **Repo** | `github.com/yourusername/applyr` (private) |
| **Upstream Desktop** | https://github.com/anywhere-labs/dsh-desktop |

---

## Technology Decisions (Final)

| Layer | Choice | Rationale |
|-------|--------|-----------|
| **Desktop Framework** | DSH Desktop (Tauri 2 + React) | Fork of anywhere-labs/dsh-desktop — plugin hub, profiles, tray, auto-updater built-in |
| **Gateway Framework** | FastAPI + Uvicorn | Async, type-safe, WebSocket native, easy deployment |
| **Runner Language** | Python 3.11 | Plugin ecosystem (DSH), asyncio, rich libraries |
| **Browser Automation** | Playwright via `dsh-windows-mcp` (MCP) | Reliable, headless, MCP = standard interface |
| **State Machine** | `loopx` | Durable checkpoints, quotas, recovery |
| **Verification** | `modlens` (OCR + pattern match) | Screenshot verification without brittle selectors |
| **Guardrails** | `dsh-aurabot-qq` | Command allowlist, resource limits, network allowlist |
| **Free APIs** | `treg` | 60+ free-tier APIs (CAPTCHA, proxy, email verify) |
| **Skill Runtime** | `dsh-skills-manager` | Markdown skills, versioned selectors, portal-specific |
| **Encryption** | `age` (X25519+ChaCha20Poly1305) | Simple, audited, CLI + library support |
| **Database** | SQLite → Postgres at scale | Zero config, file-based, easy backup |
| **Message Bus** | Redis pub/sub | WebSocket broadcast, runner events |
| **Reverse Proxy** | Caddy | Auto TLS (Let's Encrypt), simple config |
| **Container** | Docker + docker-compose | Reproducible VPS deploy |
| **CI/CD** | GitHub Actions | Build images, run tests, publish releases |

---

## Plugin Manifest (Canonical)

| # | Plugin ID | Category | Status | Purpose |
|---|-----------|----------|--------|---------|
| 1 | `dshplugin/dsh-plugin-hub` | Marketplace | Required | Plugin installation |
| 2 | `xmanrui/dsh-im` | Integration | Required | IM protocol |
| 3 | `t-auto/dsh-ops` | Tools | Required | Shell, file ops, processes |
| 4 | `hellohub1212/dsh-windows-mcp` | Tools | Required | Playwright MCP server |
| 5 | `accomplish07zrh-eng/dsh-aurabot-qq` | Integration | Required | Guardrails |
| 6 | `sixtysevenlf/dsh-skills-manager` | DevOps | Required | Skill loading/execution |
| 7 | `loopx-project/loopx` | Tools | Required | State machine, checkpoints |
| 8 | `superdesigndev/treg` | Tools | Required | Free API hub |
| 9 | `liustack/modlens` | Tools | Required | Vision/OCR verification |
| 10 | `shaobeichen/dsh-pocket` | Integration | Required | Local KV cache |
| 11 | `qingyuna/answer-me-with-html` | Tools | Required | Structured HTML extraction |
| 12 | `c1overzz/dsh-bili-scroll` | Optional | Low | Scroll automation (not used) |

**Applyr Plugins (Custom, in `packages/plugins/`):**
| # | Plugin ID | Category | Status | Purpose |
|---|-----------|----------|--------|---------|
| 13 | `applyr/applyr-greenhouse-apply` | Portal Skill | Required | Greenhouse applications |
| 14 | `applyr/applyr-lever-apply` | Portal Skill | Required | Lever applications |
| 15 | `applyr/applyr-workday-apply` | Portal Skill | Required | Workday applications |
| 16 | `applyr/applyr-company-portal-apply` | Portal Skill | Required | Company portal applications |
| 17 | `applyr/applyr-generic-apply` | Portal Skill | Required | Generic fallback |

**Installation:** All DSH plugins baked into `Dockerfile.runner` at image build time. Applyr plugins loaded via DSH Desktop profile (`applyr.yaml`). No runtime installs.

---

## Directory Conventions

### VPS (`/opt/applyr/`)
```
/opt/applyr/
├── vault/vault.db           # age-encrypted credentials (SQLite)
├── skills/                  # Git clone of skills repo
├── evidence/                # Screenshots (auto-pruned 30 days)
│   └── <campaign_id>/<job_id>/
├── runner.db                # loopx campaign state
├── cache.db                 # dsh-pocket KV cache
├── logs/                    # Runner logs (rotated daily)
└── config.yaml              # Runner config
```

### Laptop (`~/Applyr/`)
```
~/Applyr/
├── vault/vault.db           # age-encrypted credentials (never synced)
├── campaigns/               # Campaign JSON files
├── results/                 # Local SQLite cache of results
├── skills/                  # Git clone of skills repo (offline viewing)
├── resume.pdf               # User's resume
└── config.json              # App config (API URL, user ID, theme)
```

---

## Naming Conventions

| Entity | Pattern | Example |
|--------|---------|---------|
| Campaign ID | `cmp_<8hex>` | `cmp_a1b2c3d4` |
| Job/Application ID | `job_<8hex>` | `job_e5f6g7h8` |
| Credential ID | `cred_<8hex>` | `cred_9i0j1k2l` |
| User ID | `usr_<8hex>` | `usr_3m4n5o6p` |
| Runner ID | `runner-<name>` | `runner-main` |
| Skill Directory | `<portal>-apply` | `greenhouse-apply` |
| Selector Version | `YYYY-MM` | `2026-11` |
| Evidence File | `<label>.png` | `confirm.png`, `error.png` |

---

## API Conventions

### REST
- **Base URL:** `https://api.yourdomain.com`
- **Auth:** `Authorization: Bearer <api_key>`
- **Version:** `/v1/` prefix (future-proofing)
- **Errors:** `{error: {code, message, details}}`
- **Pagination:** `?limit=50&offset=0` → `{data: [], total: 123, limit: 50, offset: 0}`

### WebSocket
- **Endpoint:** `wss://api.yourdomain.com/campaigns/<id>/logs`
- **Auth:** `Authorization: Bearer <api_key>` (upgrade header)
- **Messages:** JSON with `type` field (see AGENTS.md)
- **Reconnection:** Client implements exponential backoff (1s, 2s, 4s, 8s, max 30s)

### Internal (Runner ↔ Gateway)
- **Base:** `https://api.yourdomain.com/internal`
- **Auth:** `Authorization: Bearer <RUNNER_API_KEY>` + mTLS (future)
- **Idempotency:** All POSTs idempotent via campaign_id + step

---

## Security Conventions

1. **Credentials** — Always `age` encrypted. Never plaintext in logs, DB, memory dumps.
2. **API Keys** — Argon2 hashed in Gateway DB. 32-byte random generation.
3. **VPS Keys** — Generated at deploy: `age-keygen` → `VPS_AGE_PUBLIC_KEY`, `VPS_AGE_PRIVATE_KEY`.
4. **Runner Memory** — Decrypted credentials exist only during campaign execution. Zeroed after.
5. **Evidence** — Screenshots stored on VPS disk. User can purge via Desktop app.
6. **Network** — Runner allowlist only job boards + Treg + Gateway + GitHub.
7. **Guardrails** — `dsh-aurabot-qq` policy enforced on every `ops.run()`.
8. **Secrets in CI** — GitHub Environments with required reviewers for production deploy.

---

## Skill Authoring Conventions

### Skill Directory Structure
```
skills/<portal>-apply/
├── SKILL.md              # Frontmatter + steps + verification
├── selectors.json        # Versioned CSS/XPath selectors
└── verify.py             # Optional custom verification logic
```

### SKILL.md Frontmatter (Required)
```yaml
---
name: <portal>-apply
description: One-line description
portal: <portal>           # greenhouse, lever, workday, company-portal, generic
selectors_version: "YYYY-MM"
version: "1.0"
---
```

### Selectors.json Format
```json
{
  "step_name": {
    "primary": "css selector",
    "fallback": ["alt selector 1", "alt selector 2"],
    "action": "click|fill|upload|wait",
    "value_source": "profile.field|static|computed"
  }
}
```

### Verification Criteria (Standard)
```python
success_criteria = {
    "url_patterns": ["*/thank-you*", "*/success*"],
    "text_patterns": ["thank you", "application received", "submitted successfully"],
    "require_all": False
}
```

---

## Error Classification (Standard)

| Type | Trigger | Retry | Action |
|------|---------|-------|--------|
| `captcha` | reCAPTCHA/hCaptcha detected | 1x (treg solver) | Solve → retry → manual_review |
| `login_required` | Login wall detected | 0 | Skip → manual_review |
| `selector_changed` | Element not found | 3x (exponential) | Screenshot → manual_review |
| `network` | Timeout/connection error | 3x (exponential) | Retry with proxy |
| `rate_limited` | 429 / "too many requests" | 3x (longer backoff) | Rotate proxy, wait |
| `unknown` | Unclassified | 3x | Screenshot → manual_review |

---

## Build & Deploy Commands

```bash
# Build runner image (on VPS or CI)
docker build -f docker/Dockerfile.runner -t applyr-runner:latest .

# Build gateway image
docker build -f docker/Dockerfile.gateway -t applyr-api:latest .

# Deploy to VPS (run on VPS)
cd /opt/applyr && docker-compose up -d --build

# Build desktop app
cd desktop && npm run tauri build

# Publish release (GitHub Actions)
# Trigger: push tag v*
# Builds: runner image, gateway image, desktop bundles
# Publishes: Docker Hub + GitHub Releases
```

---

## Testing Checkpoints

| Phase | Command | Success Criteria |
|-------|---------|------------------|
| Runner unit | `pytest runner/tests/` | All pass |
| Gateway unit | `pytest gateway/tests/` | All pass |
| Desktop unit | `cargo test` | All pass |
| Integration | `docker-compose -f docker-compose.test.yml up --abort-on-container-exit` | Full campaign runs |
| E2E Greenhouse | `python -m runner.test_single_job --url <url> --portal greenhouse` | Screenshot shows confirmation |
| E2E Lever | Same for lever | Same |
| E2E Workday | Same for workday | Same (lower bar) |
| Load | `locust -f load_test.py --users=5 --spawn-rate=1` | Gateway <200ms p99 |

---

## Known Constraints & Workarounds

| Constraint | Workaround |
|------------|------------|
| Workday heavy iframes | Explicit iframe switch in skill, wait for load |
| Company portal variety | Generic skill + careers-search discovery → delegate |
| CAPTCHA on some boards | Treg solver (free tier), fallback to manual_review |
| Rate limits | Random delays 2-5min, Treg proxy rotation |
| Selector drift | Versioned selectors.json, git history, auto-detect fallback |
| VPS disk space | Daily cron cleanup (30-day evidence retention) |
| WebSocket disconnects | Client auto-reconnect with backoff, event buffering |
| Friend onboarding | Desktop wizard: test SMTP → test Treg → create first campaign |

---

## Future Considerations (Post-v1)

| Idea | Priority | Notes |
|------|----------|-------|
| Multi-runner scaling | Medium | Add runner #2 on same VPS, queue partitioning |
| Job discovery/scraping | Low | Treg + careers-search for URL collection |
| Fit scoring/ranking | Low | ApplyOS Gaussian Process pipeline |
| Cover letter generation | Low | LLM via existing LLM API key |
| Interview scheduling | Low | Calendar integration |
| Team sharing | Low | Export/import campaign configs |
| Mobile companion app | Low | React Native + Expo, read-only view |
| Plugin marketplace UI | Low | Skills via Git sync is sufficient |
| Stripe billing | None | Explicitly NOT building |

---

## Decision Log (Chronological)

| Date | Decision | Context |
|------|----------|---------|
| 2026-11-22 | Hybrid Tauri + VPS runner | User has laptop + $4/mo Hetzner, wants privacy |
| 2026-11-22 | DSH plugins for all automation | WalkingLabs harness pattern, pre-installed in image |
| 2026-11-22 | age encryption for credentials | Simple, audited, no key management complexity |
| 2026-11-22 | Sequential runner (not parallel) | Simpler state, avoids rate limits, $4 VPS handles it |
| 2026-11-22 | Markdown skills + selectors.json | ApplyOS portal-skill contract, versionable, reviewable |
| 2026-11-22 | Screenshot verification via modlens | More robust than selector-only success detection |
| 2026-11-22 | Treg for CAPTCHA/proxy/email | Free tier covers needs, single API key |
| 2026-11-22 | loopx for state/checkpoints | Durable, SQLite, recovery after crash |
| 2026-11-22 | Guardrails via dsh-aurabot-qq | Prevent runner from damaging host |
| 2026-11-22 | Caddy for TLS | Auto Let's Encrypt, zero config |
| 2026-11-22 | SQLite → Postgres at 10 users | Simplicity first, scale when needed |

---

## Contact & References

- **User:** Shalom (badeshalom@gmail.com)
- **VPS:** Hetzner CX22, Ubuntu 24.04, Docker
- **DSH Plugin Hub:** https://dsh-plugin.org
- **WalkingLabs Harness:** https://walkinglabs.github.io/learn-harness-engineering/en/
- **ApplyOS Reference:** https://github.com/MaithreshVaddi-27/ApplyOS
- **Treg Free APIs:** https://treg.com (CAPTCHA, proxy, email verify)

---

## Session Handoff Notes

When resuming work on Applyr:
1. Read SPECS.md for system specification
2. Read INSTRUCTIONS.md for build steps
3. Read AGENTS.md for agent definitions
4. Check current phase in INSTRUCTIONS.md (Phases 1-5)
5. Run tests for the current phase before proceeding
6. Update this MEMORY.md with any new conventions learned