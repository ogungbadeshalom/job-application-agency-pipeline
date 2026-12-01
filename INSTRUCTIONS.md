# Applyr Build Instructions

**Based on:** DSH Desktop (anywhere-labs/dsh-desktop) + custom Applyr plugins

---

## Phase 1: DSH Desktop Setup & Applyr Plugins (Chat-First)

### 1.1 Get DSH Desktop
```bash
git clone https://github.com/anywhere-labs/dsh-desktop.git applyr-desktop
cd applyr-desktop
```

### 1.2 Install Dependencies
```bash
# Requires: Node.js 20+, pnpm 9+, Rust 1.80+
pnpm install
```

### 1.3 Add Applyr Plugins
Create `packages/plugins/applyr-*` for each portal:
```
packages/plugins/
├── applyr-greenhouse-apply/
├── applyr-lever-apply/
├── applyr-workday-apply/
├── applyr-company-portal-apply/
└── applyr-generic-apply/
```

Each plugin: `SKILL.md` + `selectors.json` + optional `verify.py` (DSH skill format).

### 1.4 Custom Applyr Profile
Edit `packages/desktop/src/profiles/applyr.yaml`:
```yaml
name: "Applyr"
description: "Job application automation"
plugins:
  - applyr-greenhouse-apply
  - applyr-lever-apply
  - applyr-workday-apply
  - applyr-company-portal-apply
  - applyr-generic-apply
  # Plus required DSH plugins:
  - dsh-ops
  - dsh-pocket
  - dsh-windows-mcp
  - dsh-skills-manager
  - loopx
  - modlens
  - dsh-aurabot-qq
  - treg
  - answer-me-with-html
  - dsh-im                    # IM protocol for chat interface
```

### 1.5 Build Chat Interface Components
```
packages/desktop/src/components/
├── ChatInterface.tsx          # Main chat window (dsh-im)
├── MessageBubble.tsx          # User/assistant messages
├── IntentParser.ts            # Natural language → CampaignSpec
├── CampaignActions.ts         # Tool calls: create, pause, retry, export
├── LiveViewButton.tsx         # Opens WebSocket live view from chat
├── ResultsTable.tsx           # Rendered inline in chat
└── VaultPanel.tsx             # Credential management
```

### 1.6 Intent Parser (Natural Language → Structured)
```typescript
// packages/desktop/src/intent/parser.ts
interface ParsedIntent {
  action: 'create_campaign' | 'pause' | 'resume' | 'stop' | 'retry' | 'results' | 'export' | 'vault';
  campaignSpec?: CampaignSpec;
  campaignId?: string;
  params?: Record<string, any>;
}

// Examples:
// "apply to 50 senior backend roles remote python go" 
//   → { action: 'create_campaign', campaignSpec: { role, seniority, locations, keywords, quota: 50, portals } }
// "stop after 20" 
//   → { action: 'stop', campaignId: 'active', params: { newQuota: 20 } }
// "show results" 
//   → { action: 'results', campaignId: 'active' }
```

### 1.7 Build Desktop App
```bash
pnpm tauri build
# Output: applyr-desktop/target/release/bundle/
```

---

## Phase 2: VPS Backend (Gateway + Runner)

### 2.1 Directory Structure
```
/opt/applyr/
├── docker/
│   ├── Dockerfile.gateway
│   ├── Dockerfile.runner
│   ├── guardrails.policy
│   └── Caddyfile
├── docker-compose.yml
├── vault/vault.db
├── skills/          # Git clone of skills repo
├── evidence/
├── runner.db
├── cache.db
├── logs/
└── config.yaml
```

### 2.2 Build & Deploy
```bash
# On VPS
cd /opt/applyr
docker-compose up -d --build

# Verify
curl https://api.yourdomain.com/health
```

### 2.3 Runner Image (Dockerfile.runner)
Pre-installs ALL DSH plugins at build time:
```dockerfile
FROM python:3.11-slim
RUN pip install dsh-windows-mcp treg dsh-skills-manager loopx modlens dsh-aurabot-qq dsh-ops dsh-pocket answer-me-with-html
# Copy guardrails policy
COPY guardrails.policy /etc/dsh/aurabot/policy.yaml
```

---

## Phase 3: Skills Repo

### 3.1 Structure
```
skills/
├── greenhouse-apply/
│   ├── SKILL.md
│   ├── selectors.json
│   └── verify.py
├── lever-apply/
├── workday-apply/
├── company-portal-apply/
└── generic-apply/
```

### 3.2 Sync
```bash
# Runner auto-pulls on campaign start
# Or manually: POST /skills/sync
```

---

## Phase 4: Testing

| Test | Command | Pass Criteria |
|------|---------|---------------|
| Desktop build | `pnpm tauri build` | Bundle created |
| Gateway health | `curl /health` | `{"status":"ok"}` |
| Runner loop | `docker logs runner` | "Waiting for campaigns" |
| Greenhouse E2E | `python -m runner.test_single_job --url <url> --portal greenhouse` | Screenshot shows confirmation |
| Lever E2E | Same for lever | Same |
| Load | `locust -f load_test.py --users=5` | Gateway <200ms p99 |

---

## Phase 5: Release

```bash
# Tag triggers GitHub Actions
git tag v0.1.0 && git push origin v0.1.0

# Actions builds:
# - Docker images → Docker Hub
# - Desktop bundles → GitHub Releases
# - Auto-updater manifest updated
```

---

## Directory Conventions

### VPS (`/opt/applyr/`)
```
/opt/applyr/
├── vault/vault.db
├── skills/
├── evidence/<campaign_id>/<job_id>/
├── runner.db
├── cache.db
├── logs/
└── config.yaml
```

### Laptop (`~/Applyr/`)
```
~/Applyr/
├── vault/vault.db
├── campaigns/
├── results/
├── skills/
├── resume.pdf
└── config.json
```

---

## Key Commands

```bash
# Start dev desktop
cd applyr-desktop && pnpm tauri dev

# View runner logs
docker logs -f applyr-runner

# Manual skill test
dsh-skills-manager load greenhouse-apply --url <url> --step click_apply

# Purge evidence (30-day retention)
find /opt/applyr/evidence -mtime +30 -delete
```
