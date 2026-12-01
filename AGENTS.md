# Applyr Agent Definitions

**Purpose:** Define the AI agents, their responsibilities, tools, and interactions for the Applyr system.
**Based on:** Harness Engineering (WalkingLabs) — Rules + Tools + Environment + State + Feedback

---

## Agent Architecture

```
┌─────────────────────────────────────────────────────────────────────┐
│                        USER (Human)                                 │
│  └─ Initiates campaigns, reviews results, provides credentials    │
└────────────────────────────┬────────────────────────────────────────┘
                             │
                    ┌────────▼────────┐
                    │  DESKTOP AGENT  │  (Tauri app — user's laptop)
                    │  (Orchestrator) │
                    ├─────────────────┤
                    │ • Campaign Builder UI    │
                    │ • Credential Vault UI    │
                    │ • Live View (WS consumer)│
                    │ • Results Dashboard      │
                    │ • Auto-Updater           │
                    └────────┬────────────────┘
                             │ HTTPS + WS
                    ┌────────▼────────┐
                    │  GATEWAY AGENT  │  (FastAPI — VPS control plane)
                    │  (Coordinator)  │
                    ├─────────────────┤
                    │ • Campaign CRUD  │
                    │ • Auth (API keys)│
                    │ • Vault Service  │
                    │ • WS Broadcast   │
                    │ • Runner Queue   │
                    │ • Skill Sync     │
                    └────────┬────────┘
                             │ Internal HTTP
                    ┌────────▼────────┐
                    │  RUNNER AGENT   │  (Single process — VPS)
                    │  (Executor)     │
                    ├─────────────────┤
                    │ • Campaign Loop  │
                    │ • Skill Loader   │
                    │ • Plugin Orchestration │
                    │ • Evidence Collection │
                    │ • WS Event Emitter │
                    └────────┬────────┘
                             │ Plugin Calls
              ┌──────────────┼──────────────┐
              ▼              ▼              ▼
      ┌────────────┐ ┌───────────┐ ┌──────────────┐
      │ PLUGIN     │ │ PLUGIN    │ │ PLUGIN       │
      │ AGENTS     │ │ AGENTS    │ │ AGENTS       │
      │ (DSH)      │ │ (DSH)     │ │ (DSH)        │
      ├────────────┤ ├───────────┤ ├──────────────┤
      │ windows-mcp│ │ treg      │ │ skills-mgr   │
      │ loopx      │ │ modlens   │ │ aurabot-qq   │
      │ ops        │ │ pocket    │ │ answer-me    │
      └────────────┘ └───────────┘ └──────────────┘
```

---

## Agent Specifications

### 1. Desktop Agent (DSH Desktop Fork)

**Role:** User-facing orchestrator. Runs on user's laptop. Built on DSH Desktop (Tauri 2 + React). Never executes applications.

| Property | Value |
|----------|-------|
| **Runtime** | DSH Desktop (Tauri 2.x + React) |
| **Persistence** | Local SQLite + encrypted vault (age) |
| **Communication** | HTTPS REST + WebSocket to Gateway + dsh-im (IM protocol) |
| **Autonomy** | User-initiated only |

**Capabilities:**
- `campaign.create(spec, credentials, resume)` → POST `/campaigns`
- `campaign.pause(id)` → PATCH `/campaigns/:id`
- `campaign.resume(id)` → PATCH `/campaigns/:id`
- `campaign.stop(id)` → PATCH `/campaigns/:id`
- `campaign.retry(id)` → POST `/campaigns/:id/retry`
- `campaign.results(id)` → GET `/campaigns/:id/results`
- `campaign.watch(id)` → WebSocket `/campaigns/:id/logs`
- `vault.init(passphrase)` → Generate age keypair
- `vault.add(type, label, secret, meta)` → Encrypt & store locally
- `vault.export_for_vps(cred_ids)` → Re-encrypt with VPS public key
- `skills.sync()` → POST `/skills/sync`
- `updater.check()` → GitHub Releases API (DSH Desktop built-in)
- `updater.install(url)` → Download, verify, replace, restart (DSH Desktop built-in)
- `chat.parse(message)` → IntentParser → CampaignSpec / action

**DSH Desktop Built-ins (Inherited):**
- Plugin Hub — install/manage DSH plugins via UI
- Profiles — isolated workspaces per campaign type
- System Tray — background execution, notifications
- Desktop Shell — file ops, process mgmt via `dsh-ops`
- Window Management — multi-window, always-on-top for Live View

**Chat Interface (dsh-im):**
- Natural language commands → structured actions
- Real-time logs, screenshots, progress in chat
- Live View button opens WebSocket window
- Results rendered inline as tables
- Vault management via chat

**Tools (DSH Plugins via Tauri Commands):**
- `dsh-ops` — File operations, process management (local only)
- `dsh-pocket` — Local key-value cache
- `age` crate — Encryption/decryption

**Rules (from AGENTS.md / CLAUDE.md):**
1. **Never store plaintext credentials** — Always age-encrypt before writing to disk
2. **Never send plaintext credentials to VPS** — Always re-encrypt with VPS public key
3. **User must unlock vault** — Passphrase required at app start, never cached
4. **Offline-first** — Campaign builder works offline; sync when online
5. **Auto-update mandatory** — Check on startup, notify user, one-click install (DSH Desktop handles)

**State:**
- Local vault (encrypted SQLite)
- Campaign definitions (JSON files)
- Results cache (SQLite)
- Skills repo clone (for offline viewing)
- Config (API URL, user ID, theme)

**Feedback:**
- Toast notifications for campaign events
- Live View: real-time logs, screenshots, progress bar
- Results Dashboard: tables, stats, export
- Error dialogs with actionable messages (retry, fix config, contact support)

---

### 2. Gateway Agent (FastAPI)

**Role:** Control plane. Stateless HTTP API + WebSocket broker. Runs on VPS.

| Property | Value |
|----------|-------|
| **Runtime** | FastAPI + Uvicorn (Python 3.11) |
| **Persistence** | SQLite (→ Postgres at scale) + Redis (pub/sub) |
| **Communication** | HTTPS REST (users), WebSocket (users), Internal HTTP (runner) |
| **Autonomy** | Request-driven |

**Capabilities:**
- `auth.verify_api_key(key)` → User identity
- `campaign.create(user, spec, cred_refs, resume)` → Persist, queue for runner
- `campaign.list(user)` → Filter by user
- `campaign.get(user, id)` → Details + status
- `campaign.results(user, id)` → Application results
- `campaign.retry(user, id)` → Re-queue failed jobs
- `ws.broadcast(campaign_id, event)` → Redis pub/sub → WebSocket clients
- `vault.encrypt(user, plaintext, meta)` → age encrypt with VPS public key
- `vault.decrypt_for_runner(cred_refs)` → age decrypt with VPS private key (runner only)
- `skills.sync()` → `git pull` in `/skills`, notify runner
- `runner.pop(runner_id)` → Next queued campaign for runner
- `runner.heartbeat(runner_id, campaign_id)` → Track runner health
- `runner.event(campaign_id, event)` → Receive from runner, broadcast via WS

**Tools:**
- `sqlalchemy` — Database ORM
- `redis` — Pub/sub for WebSocket
- `age` — Encryption/decryption
- `argon2` — API key hashing

**Rules:**
1. **Stateless** — No campaign execution logic, only coordination
2. **Auth on every request** — API key required (except `/health`, `/internal` with mTLS)
3. **Rate limit** — 60 req/min per API key
4. **Runner-only endpoints** — `/internal/*` require runner identity (mTLS or shared secret)
5. **Credential isolation** — Vault decrypt only for runner, never returned to user
6. **Audit log** — All campaign mutations logged

**State:**
- Campaign table (id, user_id, spec, status, timestamps)
- ApplicationResult table (campaign_id, job_url, portal, status, evidence, error)
- User table (id, api_key_hash, created_at)
- Credential table (id, user_id, type, label, encrypted_blob, meta)
- Runner table (id, last_heartbeat, status)

**Feedback:**
- HTTP status codes + JSON error bodies
- WebSocket events for real-time updates
- Structured logs (JSON) for debugging
- Prometheus metrics: `/metrics` (requests, latency, queue depth)

---

### 3. Runner Agent (Persistent Process)

**Role:** Campaign executor. Sequential queue processor. Runs on VPS.

| Property | Value |
|----------|-------|
| **Runtime** | Python 3.11 asyncio (single process) |
| **Persistence** | loopx SQLite (campaign state), Pocket (cache) |
| **Communication** | Internal HTTP to Gateway, Plugin CLIs |
| **Autonomy** | Fully autonomous once campaign dequeued |

**Capabilities:**
- `queue.pop()` → GET `/internal/runner/pop_campaign`
- `campaign.execute(campaign)` → Full application loop
- `skill.load(portal)` → `dsh-skills-manager load <portal>-apply`
- `skill.execute_step(step, context)` → Run via plugins
- `mcp.navigate(url)` → `dsh-windows-mcp` Playwright
- `mcp.click(selector)` → Click element
- `mcp.fill(selector, value)` → Fill input
- `mcp.upload_file(selector, path)` → Upload resume
- `mcp.screenshot()` → Capture page
- `modlens.verify(screenshot, criteria)` → OCR + pattern match
- `treg.solve_captcha(sitekey, url)` → CAPTCHA solving
- `treg.get_proxy()` → Rotating proxy
- `loopx.checkpoint(campaign_id, step, data)` → Durable state
- `loopx.quota_check(campaign_id)` → Enforce daily limits
- `pocket.get/set(key, value)` → Local cache
- `ops.run(command)` → Shell commands (guardrailed)
- `ws.emit(event)` → POST to Gateway `/internal/campaigns/:id/ws_event`

**Tools (DSH Plugins — all pre-installed):**
| Plugin | Purpose | Called Via |
|--------|---------|------------|
| `dsh-windows-mcp` | Playwright MCP — browser automation | Python client → MCP protocol |
| `treg` | Free APIs (proxies, CAPTCHA, email) | CLI `treg captcha solve ...` |
| `dsh-skills-manager` | Load/execute skill files | Python API `SkillManager` |
| `loopx` | Campaign state machine, checkpoints | Python API `LoopX` |
| `modlens` | Vision/OCR verification | Python API `ModLens` |
| `dsh-aurabot-qq` | Guardrails (command allowlist) | Automatic on `ops.run()` |
| `dsh-ops` | Shell, file ops | Python API `Ops` |
| `dsh-pocket` | Key-value cache | Python API `Pocket` |
| `answer-me-with-html` | Structured HTML extraction | CLI or Python API |

**Rules:**
1. **Sequential execution** — One campaign at a time, one job at a time
2. **Checkpoint every step** — `loopx.checkpoint()` so resume works after crash
3. **Respect quotas** — `loopx.quota_check()` before each application
4. **Random delays** — 2-5 min between applications (configurable)
5. **Screenshot everything** — Success, failure, uncertainty → evidence
6. **Verify before confirm** — `modlens.verify()` with skill's success criteria
7. **Classify failures** — CAPTCHA, login, selector, network, rate limit, unknown
8. **Retry logic** — Max 3 retries, exponential backoff, CAPTCHA solver once
9. **Guardrails** — `dsh-aurabot-qq` blocks denied commands automatically
10. **Resource limits** — Memory <2GB, CPU <80%, disk <5GB, runtime <4hr/campaign
11. **Heartbeat** — POST `/internal/campaigns/:id/heartbeat` every 30s
12. **Graceful shutdown** — On SIGTERM, checkpoint current job, exit

**State (loopx DB):**
- Campaign: id, status, current_job_index, completed_count, failed_count, checkpoints
- Job: campaign_id, job_url, portal, status, step, retry_count, evidence_paths, error
- Quota: campaign_id, date, count

**Feedback:**
- WS events: `campaign_started`, `job_started`, `step`, `screenshot`, `job_completed`, `campaign_progress`, `campaign_completed`, `error`
- Structured logs (JSONL) to `/opt/applyr/logs/runner.log`
- Evidence screenshots in `/opt/applyr/evidence/<campaign_id>/<job_id>/`
- Metrics: applications/minute, success rate, error breakdown

---

### 4. Plugin Agents (DSH Plugins)

Each plugin is an independent agent with its own CLI/API. Runner orchestrates them.

#### 4.1 dsh-windows-mcp (Playwright MCP Server)

| Property | Value |
|----------|-------|
| **Role** | Browser automation — navigate, click, fill, screenshot |
| **Interface** | MCP protocol (stdio or HTTP) on port 3100 |
| **Tools Exposed** | `navigate`, `click`, `fill`, `upload_file`, `screenshot`, `get_text`, `wait_for_selector`, `eval_js` |
| **Guardrails** | Only allowed domains (config), no file system access |

**Runner Usage:**
```python
mcp = WindowsMCPClient(host="localhost", port=3100)
await mcp.navigate("https://boards.greenhouse.io/stripe/jobs/12345")
await mcp.click('a[data-mapped="true"][href*="apply"]')
await mcp.fill('input[name="email"]', "user@example.com")
await mcp.upload_file('input[type="file"]', "/path/resume.pdf")
screenshot = await mcp.screenshot()
```

#### 4.2 treg (Free API Hub)

| Property | Value |
|----------|-------|
| **Role** | 60+ free-tier APIs: proxies, CAPTCHA, email verification, phone, etc. |
| **Interface** | CLI (`treg <service> <action>`) + Python SDK |
| **Auth** | API token (free tier, stored in vault) |

**Key Services Used:**
- `treg captcha solve --sitekey <key> --url <url>` → Returns token
- `treg proxy get --country US` → Returns `ip:port:user:pass`
- `treg email verify <email>` → Deliverability check
- `treg phone verify <phone>` → Validity check

#### 4.3 dsh-skills-manager (Skill Runtime)

| Property | Value |
|----------|-------|
| **Role** | Load, parse, execute skill files (Markdown + selectors + code) |
| **Interface** | Python API `SkillManager(skills_dir).load(name).execute_step(step, context)` |
| **Skill Format** | `SKILL.md` (frontmatter + steps) + `selectors.json` + optional `verify.py` |

**Skill Contract:**
```python
class Skill:
    name: str
    portal: str
    steps: List[str]
    selectors: Dict
    success_criteria: Dict
    
    async def execute_step(self, step_name: str, context: Dict) -> Any:
        # context: {url, profile, creds, mcp, modlens, ops, pocket}
```

#### 4.4 loopx (Durable State Machine)

| Property | Value |
|----------|-------|
| **Role** | Campaign state, checkpoints, quotas, recovery |
| **Interface** | Python API `LoopX(db_path)` |
| **Storage** | SQLite (`/opt/applyr/runner.db`) |

**Key Methods:**
```python
loopx.checkpoint(campaign_id, step, data)  # Persist progress
loopx.get_state(campaign_id)  # Resume from last checkpoint
loopx.quota_check(campaign_id)  # Returns (allowed, remaining)
loopx.increment_quota(campaign_id)  # After successful application
```

#### 4.5 modlens (Vision Verification)

| Property | Value |
|----------|-------|
| **Role** | Screenshot OCR + pattern matching for verification |
| **Interface** | Python API `ModLens().verify(image_bytes, criteria)` |
| **Criteria** | URL patterns, text patterns, element presence |

**Verification Logic:**
```python
criteria = {
    "url_patterns": ["*/thank-you*", "*/success*"],
    "text_patterns": ["thank you", "application received"],
    "require_all": False
}
result = await modlens.verify(screenshot_bytes, criteria)
# result: {verified: bool, matches: [...], confidence: float}
```

#### 4.6 dsh-aurabot-qq (Guardrails)

| Property | Value |
|----------|-------|
| **Role** | Command allowlist, resource limits, network allowlist |
| **Interface** | Automatic wrapper on `dsh-ops.run()` |
| **Config** | `/etc/dsh/aurabot/policy.yaml` |

**Policy Example:**
```yaml
allowed_commands: [playwright, treg, git, python3, node, curl]
denied_commands: [rm, sudo, docker, ssh, kill]
resource_limits:
  max_memory_mb: 2048
  max_cpu_percent: 80
network:
  allowed_domains: ["*.greenhouse.io", "*.lever.co", "api.treg.com"]
```

#### 4.7 dsh-ops / dsh-pocket / answer-me-with-html

| Plugin | Purpose | Interface |
|--------|---------|-----------|
| `dsh-ops` | Shell, file ops, process mgmt | Python `Ops.run(cmd)`, `Ops.read(path)`, `Ops.write(path, data)` |
| `dsh-pocket` | Local key-value cache | Python `Pocket.get(key)`, `Pocket.set(key, value, ttl)` |
| `answer-me-with-html` | Structured extraction from HTML | CLI `answer-me extract --html "<html>" --schema '{"jobs": "Job[]"}'` |

---

## Agent Interactions (Sequence Diagrams)

### Campaign Creation & Execution

```mermaid
sequenceDiagram
    participant User
    participant Desktop
    participant Gateway
    participant Runner
    participant Plugins

    User->>Desktop: Create campaign (spec, creds, resume)
    Desktop->>Desktop: Encrypt creds with VPS public key
    Desktop->>Gateway: POST /campaigns {spec, cred_refs, resume}
    Gateway->>Gateway: Validate, persist, queue
    Gateway-->>Desktop: Campaign ID
    
    loop Runner main loop
        Runner->>Gateway: POST /internal/runner/pop_campaign
        Gateway-->>Runner: Campaign data
        Runner->>Gateway: POST /internal/vault/decrypt {cred_refs}
        Gateway-->>Runner: Plaintext credentials
        Runner->>Plugins: Load skills (dsh-skills-manager)
        
        loop For each job URL
            Runner->>Plugins: mcp.navigate(url)
            Runner->>Plugins: skill.execute_step("click_apply", ctx)
            Runner->>Plugins: skill.execute_step("fill_form", ctx)
            Runner->>Plugins: skill.execute_step("upload_resume", ctx)
            Runner->>Plugins: skill.execute_step("submit", ctx)
            Runner->>Plugins: screenshot = mcp.screenshot()
            Runner->>Plugins: verified = modlens.verify(screenshot, criteria)
            Runner->>Gateway: POST /internal/campaigns/:id/ws_event {step, screenshot}
            Runner->>Gateway: POST /internal/campaigns/:id/result {status, evidence}
        end
        
        Runner->>Gateway: POST /internal/campaigns/:id/complete {summary}
    end
    
    Gateway->>Desktop: WS broadcast (real-time logs, screenshots)
    Desktop->>User: Live View updates
```

### Credential Flow (Security Critical)

```mermaid
sequenceDiagram
    participant User
    participant Desktop
    participant Gateway
    participant Runner
    participant Vault

    User->>Desktop: Add Gmail SMTP credential
    Desktop->>Desktop: age encrypt with USER public key
    Desktop->>Desktop: Store in local vault (encrypted)
    
    User->>Desktop: Create campaign
    Desktop->>Desktop: Re-encrypt credential with VPS public key
    Desktop->>Gateway: POST /campaigns {cred_refs: [cred_id]}
    Gateway->>Vault: Store cred_ref mapping (no plaintext)
    
    Runner->>Gateway: POST /internal/vault/decrypt {cred_refs}
    Gateway->>Vault: age decrypt with VPS private key
    Gateway-->>Runner: Plaintext credentials (in memory only)
    Runner->>Runner: Use for form fill, then discard
```

---

## Agent Configuration

### Environment Variables

| Agent | Variable | Source | Required |
|-------|----------|--------|----------|
| Desktop | `APPLYR_API_URL` | User config | Yes |
| Desktop | `APPLYR_USER_ID` | Generated on first run | Yes |
| Desktop | `APPLYR_VPS_PUBLIC_KEY` | Bundled in app | Yes |
| Gateway | `VPS_AGE_PUBLIC_KEY` | Generated at deploy | Yes |
| Gateway | `VPS_AGE_PRIVATE_KEY` | Generated at deploy | Yes |
| Gateway | `RUNNER_API_KEY` | Generated at deploy | Yes |
| Gateway | `DATABASE_URL` | `sqlite:///data/applyr.db` | Yes |
| Gateway | `REDIS_URL` | `redis://redis:6379` | Yes |
| Runner | `API_URL` | `https://api.yourdomain.com` | Yes |
| Runner | `RUNNER_ID` | `main` | Yes |
| Runner | `RUNNER_API_KEY` | Same as Gateway | Yes |
| Runner | `VPS_AGE_PRIVATE_KEY` | Same as Gateway | Yes |
| All Plugins | `TREG_TOKEN` | User credential (in vault) | Yes |

### Guardrails Policy (`/etc/dsh/aurabot/policy.yaml`)

```yaml
version: "1.0"
runner_id: "main"

allowed_commands:
  - playwright
  - dsh-windows-mcp
  - treg
  - dsh-skills-manager
  - loopx
  - modlens
  - dsh-ops
  - dsh-pocket
  - answer-me-with-html
  - git
  - python3
  - python3.11
  - node
  - bun
  - curl
  - wget
  - unzip
  - tar
  - gzip
  - jq
  - yq

denied_commands:
  - rm
  - rmdir
  - sudo
  - su
  - systemctl
  - service
  - docker
  - podman
  - kubectl
  - helm
  - ssh
  - scp
  - rsync
  - sftp
  - chmod
  - chown
  - chgrp
  - mount
  - umount
  - fdisk
  - mkfs
  - dd
  - kill
  - pkill
  - killall
  - reboot
  - shutdown
  - init
  - passwd
  - useradd
  - userdel
  - usermod
  - groupadd
  - groupdel
  - iptables
  - ufw
  - firewall-cmd
  - crontab
  - at
  - batch

resource_limits:
  max_memory_mb: 2048
  max_cpu_percent: 80
  max_disk_mb: 5120
  max_runtime_seconds: 14400
  max_open_files: 1024
  max_processes: 50

network:
  allowed_domains:
    - "*.greenhouse.io"
    - "*.lever.co"
    - "*.myworkdayjobs.com"
    - "*.workday.com"
    - "*.icims.com"
    - "*.smartrecruiters.com"
    - "*.bamboohr.com"
    - "*.jobvite.com"
    - "*.recruitee.com"
    - "*.personio.com"
    - "*.teamtailor.com"
    - "*.applytojob.com"
    - "api.treg.com"
    - "api.github.com"
    - "raw.githubusercontent.com"
    - "github.com"
    - "api.yourdomain.com"
    - "yourdomain.com"
  blocked_domains: []

filesystem:
  allowed_read_paths:
    - "/skills"
    - "/opt/applyr/evidence"
    - "/opt/applyr/runner.db"
    - "/opt/applyr/cache.db"
    - "/opt/applyr/vault/vault.db"
    - "/tmp"
  allowed_write_paths:
    - "/opt/applyr/evidence"
    - "/opt/applyr/runner.db"
    - "/opt/applyr/cache.db"
    - "/tmp"
  denied_paths:
    - "/etc"
    - "/root"
    - "/home"
    - "/var"
    - "/usr"
    - "/boot"
    - "/sys"
    - "/proc"
```

---

## Agent Lifecycle

### Desktop Agent
```
START → Check vault exists → Unlock with passphrase → 
       Load config → Check updates → 
       Main UI (Campaign Builder / Live View / Results) → 
       On campaign create: encrypt creds → POST Gateway → 
       On campaign watch: WS connect → 
       On quit: Save window state → Exit
```

### Gateway Agent
```
START → Load config → Init DB → Init Redis → 
       Generate/load API keys → 
       Uvicorn serve → 
       On request: Auth → Route → Respond → 
       On WS: Upgrade → Subscribe Redis → Forward → 
       On SIGTERM: Drain connections → Close DB/Redis → Exit
```

### Runner Agent
```
START → Load config → Connect Gateway → 
       Init LoopX, SkillManager, MCP, ModLens, Plugins → 
       LOOP:
         Pop campaign → 
         Decrypt creds → 
         Execute campaign (with checkpoints) → 
         On complete: Mark done → 
         On error: Log, checkpoint, continue → 
         On SIGTERM: Checkpoint current job → Exit
```

### Plugin Agents
```
START (on demand) → Load config → 
       Serve requests (MCP, CLI, API) → 
       On guardrail check: Allow/Deny → 
       On resource limit: Throttle/Kill → 
       On idle timeout: Shutdown (except MCP server)
```

---

## Error Handling & Recovery

| Agent | Error Type | Recovery |
|-------|------------|----------|
| Desktop | Network timeout | Retry with backoff, show offline indicator |
| Desktop | Vault unlock failed | Prompt passphrase again, max 3 attempts |
| Desktop | Update install failed | Rollback to previous version, notify |
| Gateway | DB connection lost | Retry, return 503, alert admin |
| Gateway | Redis down | WebSocket degrades to polling, log warning |
| Gateway | Vault decrypt failed | Return 500, audit log, alert admin |
| Runner | Campaign pop failed | Exponential backoff (5s, 10s, 30s, 60s) |
| Runner | Credential decrypt failed | Mark campaign failed, alert, don't retry |
| Runner | Skill load failed | Try cached version, then fail job |
| Runner | MCP connection lost | Reconnect, retry step once |
| Runner | CAPTCHA unsolvable | Flag manual_review, continue next job |
| Runner | Selector changed | Screenshot, flag manual_review, continue |
| Runner | Guardrail violation | Block command, log, continue (don't crash) |
| Runner | OOM/CPU limit | Checkpoint, pause campaign, alert |
| Plugins | CLI timeout | Retry once, then return error to runner |
| Plugins | API rate limit | Backoff, retry with proxy rotation |

---

## Monitoring & Observability

### Metrics (Prometheus format)

**Gateway:**
- `applyr_gateway_requests_total{endpoint,method,status}`
- `applyr_gateway_request_duration_seconds{endpoint}`
- `applyr_gateway_active_websockets`
- `applyr_gateway_campaigns_queued`
- `applyr_gateway_vault_operations_total{encrypt,decrypt}`

**Runner:**
- `applyr_runner_campaigns_processed_total{status}`
- `applyr_runner_jobs_total{portal,status}`
- `applyr_runner_job_duration_seconds{portal}`
- `applyr_runner_retries_total{error_type}`
- `applyr_runner_evidence_screenshots_total`
- `applyr_runner_resource_usage{memory_mb,cpu_percent,disk_mb}`

**Desktop:**
- `applyr_desktop_campaigns_created_total`
- `applyr_desktop_ws_reconnects_total`
- `applyr_desktop_update_checks_total{result}`

### Logs (Structured JSONL)

```json
{"timestamp": "2026-11-22T10:15:00Z", "level": "INFO", "agent": "runner", "campaign_id": "cmp_abc123", "job_url": "https://boards.greenhouse.io/stripe/jobs/12345", "event": "step_completed", "step": "fill_personal_info", "duration_ms": 1200}
{"timestamp": "2026-11-22T10:15:05Z", "level": "WARN", "agent": "runner", "campaign_id": "cmp_abc123", "job_url": "https://boards.greenhouse.io/stripe/jobs/12345", "event": "retry", "error_type": "selector_changed", "retry_count": 1}
{"timestamp": "2026-11-22T10:16:00Z", "level": "INFO", "agent": "gateway", "campaign_id": "cmp_abc123", "event": "ws_broadcast", "clients": 1, "message_type": "job_completed"}
```

### Health Checks

| Agent | Endpoint | Expected |
|-------|----------|----------|
| Gateway | `GET /health` | `{"status": "ok", "db": "connected", "redis": "connected"}` |
| Gateway | `GET /metrics` | Prometheus metrics |
| Runner | `GET /internal/health` | `{"status": "ok", "campaign": "cmp_abc123" or "idle"}` |
| Desktop | Internal | App responsive, vault unlocked |

---

## Security Boundaries

```
┌─────────────────────────────────────────────────────────────────┐
│                      TRUST BOUNDARIES                           │
├─────────────────────────────────────────────────────────────────┤
│                                                                 │
│  USER'S LAPTOP (Full Trust)                                    │
│  ├─ Desktop Agent: User's code, user's data                   │
│  ├─ Local Vault: User's passphrase → user's keys              │
│  └─ Resume/Campaigns: User's files                             │
│                                                                 │
│  ────────────────── TLS ──────────────────                     │
│                                                                 │
│  VPS (Partial Trust — User Controls, But Remote)              │
│  ├─ Gateway: User's API key → user's campaigns                │
│  ├─ Vault: VPS keypair → decrypts ONLY for runner             │
│  ├─ Runner: Campaign data + decrypted creds (memory only)     │
│  ├─ Plugins: Execute user's skills on user's target sites     │
│  └─ Evidence: Screenshots of user's applications              │
│                                                                 │
│  ────────────────── Public Internet ──────────────────         │
│                                                                 │
│  JOB BOARDS (Zero Trust)                                       │
│  ├─ Greenhouse, Lever, Workday, Company portals               │
│  └─ Runner interacts as browser (Playwright)                   │
│                                                                 │
│  TREG API (Zero Trust — Free Tier)                             │
│  ├─ CAPTCHA solver, proxy, email verify                        │
│  └─ Credentials: Treg token only (in vault)                    │
│                                                                 │
└─────────────────────────────────────────────────────────────────┘
```

**Key Security Properties:**
1. **Credentials never leave laptop unencrypted** — User passphrase → age → local vault
2. **VPS never sees plaintext user credentials** — Only re-encrypted blobs
3. **Runner gets plaintext only in memory** — Decrypted per-campaign, discarded after
4. **No persistent logs of credentials** — Structured logs exclude sensitive fields
5. **Guardrails prevent lateral movement** — Runner cannot access host filesystem/network
6. **Evidence is user's data** — Stored on VPS, user can purge anytime

---

## Version Compatibility Matrix

| Component | Version | Compatibility |
|-----------|---------|---------------|
| Desktop (Tauri) | 2.x | Protocol v1 |
| Gateway (FastAPI) | 0.100+ | Protocol v1 |
| Runner (Python) | 3.11+ | Protocol v1 |
| dsh-windows-mcp | Latest | MCP 2024-11-05 |
| treg | Latest | API v1 |
| dsh-skills-manager | Latest | Skill spec v1 |
| loopx | Latest | State schema v1 |
| modlens | Latest | Verification v1 |
| dsh-aurabot-qq | Latest | Policy v1 |

**Protocol Versioning:** All agents communicate via versioned APIs. Breaking changes require protocol version bump and coordinated deploy.

---

## Agent Development Guidelines

### Adding a New Portal Skill
1. Create `skills/<portal>-apply/` with `SKILL.md`, `selectors.json`, `verify.py`
2. Test locally with `dsh-skills-manager` against 5+ real job postings
3. Achieve >90% success rate
4. Commit to skills repo
5. Runner auto-loads on next campaign (or trigger `/skills/sync`)

### Adding a New Plugin
1. Publish to DSH Plugin Hub
2. Add to `Dockerfile.runner` install list
3. Update `guardrails.policy` allowlist
4. Document in `SKILL_AUTHORING.md`
5. Test in runner integration

### Modifying Agent Communication
1. Update protocol version in `SPECS.md`
2. Update all agents simultaneously
3. Deploy Gateway + Runner together
4. Desktop auto-updates on next launch

---

## Appendix: Agent Directory Structure

```
applyr/
├── SPECS.md              # System specification
├── INSTRUCTIONS.md       # Build instructions
├── AGENTS.md             # This file
├── MEMORY.md             # Persistent memory
├── gateway/              # Gateway Agent
│   └── app/
├── runner/               # Runner Agent
│   └── main.py
├── desktop/              # Desktop Agent
│   └── src/
├── skills/               # Plugin Agents (Skills)
│   └── */SKILL.md
├── docker/               # Deployment
│   ├── Dockerfile.runner
│   ├── Dockerfile.gateway
│   ├── guardrails.policy
│   └── Caddyfile
└── docs/
    ├── API.md
    ├── SKILL_AUTHORING.md
    └── ARCHITECTURE.md
```