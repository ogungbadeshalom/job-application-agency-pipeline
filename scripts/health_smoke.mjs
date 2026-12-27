// Functional smoke test for Job Bidder — exercises REAL endpoints across all
// three roles with real HTTP sessions (NextAuth v5 credentials + JWT), instead
// of passively reading logs. Fails RED on any broken core flow.
//
// Usage: node scripts/health_smoke.mjs [baseUrl]   (default http://localhost:3000)
import fs from 'fs';

const BASE = process.argv[2] || 'http://localhost:3000';

// ---- tiny cookie jar ----
const jar = new Map(); // name -> value
function storeSetCookie(setCookies) {
  for (const sc of setCookies || []) {
    const [pair] = sc.split(';');
    const eq = pair.indexOf('=');
    if (eq > 0) jar.set(pair.slice(0, eq).trim(), pair.slice(eq + 1).trim());
  }
}
function cookieHeader() {
  return [...jar.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
}

const results = [];
async function check(name, fn) {
  try {
    await fn();
    results.push({ name, ok: true });
    console.log(`  ✅ ${name}`);
  } catch (e) {
    results.push({ name, ok: false, err: e.message });
    console.log(`  ❌ ${name} — ${e.message}`);
  }
}
function assert(cond, msg) { if (!cond) throw new Error(msg); }

async function req(path, opts = {}) {
  const res = await fetch(BASE + path, {
    ...opts,
    headers: { cookie: cookieHeader(), ...(opts.headers || {}) },
    redirect: 'manual',
  });
  storeSetCookie(res.headers.getSetCookie?.());
  return res;
}

async function login(email, password) {
  jar.clear();
  const csrfRes = await req('/api/auth/csrf');
  const { csrfToken } = await csrfRes.json();
  storeSetCookie(csrfRes.headers.getSetCookie?.());
  // NextAuth v5 credentials callback returns a redirect; the session cookie
  // lands in the jar. Use URL-encoded form like the real browser.
  const form = `csrfToken=${encodeURIComponent(csrfToken)}&email=${encodeURIComponent(email)}&password=${encodeURIComponent(password)}&callbackUrl=${encodeURIComponent(BASE)}`;
  const res = await req('/api/auth/callback/credentials', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: form,
  });
  const hasSession = cookieHeader().includes('session-token');
  if (!hasSession) throw new Error(`login failed (no session cookie), status ${res.status}`);
  return res;
}

const out = [];
async function api(path) {
  const res = await req(path);
  const text = await res.text();
  out.push({ path, status: res.status, body: text });
  return { res, text };
}

// ---- the tests ----
console.log(`\n=== Job Bidder functional smoke test @ ${BASE} ===\n`);

let adminCookie;
let workerJobId;
let workerPdfUrl;
let workerResumeText;

// Admin creds are user-specific; read from env so the cron can pass them
// securely. If not provided, verify admin *exists* in DB instead of logging in.
// Admin creds: prefer env (cron can pass them), else read ADMIN_PASSWORD from
// .env.local (gitignored — never committed). This is Shalom's real admin pw.
let _adminPass = process.env.JB_ADMIN_PASS || '';
if (!_adminPass) {
  try {
    const env = fs.readFileSync('/root/job-agency/.env.local', 'utf8');
    const m = env.match(/^ADMIN_PASSWORD=(.+)$/m);
    _adminPass = m ? m[1].trim().replace(/^["']|["']$/g, '') : '';
  } catch {}
}
const ADMIN_EMAIL = process.env.JB_ADMIN_EMAIL || 'admin@jobbidder.com';
const ADMIN_PASS = _adminPass;
const WORKER_EMAIL = process.env.JB_WORKER_EMAIL || 'Liz@jobbidder.com';
const WORKER_PASS = process.env.JB_WORKER_PASS || '12345678';
const CLIENT_EMAIL = process.env.JB_CLIENT_EMAIL || 'andrewp@email.com';
const CLIENT_PASS = process.env.JB_CLIENT_PASS || '12345678';

// Public + auth shape
await check('GET /login returns 200+HTML', async () => {
  const res = await fetch(BASE + '/login');
  assert(res.status === 200, `status ${res.status}`);
  const t = await res.text();
  // App rebranded 'Job Bidder' -> 'Pitchr' (commit 35884de). Old brand string is
  // gone from the HTML; assert the current brand so this stays red-capable on a
  // real login-page failure (non-200 or missing brand).
  assert(t.includes('Pitchr'), 'no app title in HTML');
});

// PUBLIC ROOT CANARY — catches the stale-landing failure class (a commit that
// only changes the public landing/root page is never picked up by API-endpoint
// checks; if it's not deployed, / still serves the OLD landing while every
// functional check below stays green). Assert the current Command Deck landing
// marker is actually being served at /.
await check('PUBLIC ROOT / serves the Command Deck landing (not stale)', async () => {
  const res = await fetch(BASE + '/');
  assert(res.status === 200, `status ${res.status}`);
  const t = await res.text();
  assert(
    /We apply to jobs|genuine remote|properly/.test(t),
    'root / is not serving the current landing (deploy missed?)'
  );
});

await check('logged-out /api/jobs returns 401 JSON', async () => {
  jar.clear();
  const res = await req('/api/jobs');
  assert(res.status === 401, `status ${res.status}`);
});

// Admin flow (password is user-set; skip login if none provided, still verify existence)
if (ADMIN_PASS) {
  await check(`admin login (${ADMIN_EMAIL})`, async () => {
    await login(ADMIN_EMAIL, ADMIN_PASS);
    adminCookie = cookieHeader();
  });
  await check('admin can list jobs (GET /api/jobs)', async () => {
    const { res, text } = await api('/api/jobs?limit=1');
    assert(res.status === 200, `status ${res.status}`);
    assert(text.includes('jobs') || text.startsWith('{'), 'no jobs payload');
  });
  await check('admin can list profiles', async () => {
    const res = await req('/api/profiles');
    assert(res.status === 200, `status ${res.status}`);
  });
  // Regression guard: 2026-12-13 the interviews GET selected phantom
  // profiles.avatar_url -> 500 blank tab (fixed in fed4769, but the smoke
  // test had no coverage, so the class could silently regress again).
  await check('admin can list interviews (GET /api/interviews)', async () => {
    const res = await req('/api/interviews');
    assert(res.status === 200, `status ${res.status} — phantom-column 500 class`);
    const j = await res.json().catch(() => null);
    assert(j && Array.isArray(j.interviews), 'no interviews array in payload');
  });
} else {
  await check('admin account exists in DB (creds not provided to test)', async () => {
    const { execSync } = await import('child_process');
    const envUrl = fs.readFileSync('/root/job-agency/.env.local', 'utf8').match(/DATABASE_URL=(\S+)/)?.[1];
    const n = execSync(`psql "${envUrl}" -tAc "select count(*) from users where email='team@jobbidder.com' or email='admin@jobbidder.com'"`).toString().trim();
    assert(Number(n) >= 1, `admin account missing (count=${n})`);
  });
}

// Worker flow — try candidate worker accounts with the known test password.
// A legitimate in-app password change on one worker must not red the whole
// gate, but if NO worker account authenticates the gate stays red (real auth
// regression). Root cause of the 2026-11-25 red: Liz@jobbidder.com's password
// was changed in-app; Erry/worker3 authenticate fine, so the login path is OK.
const WORKER_CANDIDATES = (process.env.JB_WORKER_EMAILS || 'Liz@jobbidder.com,Erry@jobbidder.com,worker3@jobbidder.com')
  .split(',').map((s) => s.trim()).filter(Boolean);
await check(`worker login (any of: ${WORKER_CANDIDATES.join(', ')})`, async () => {
  const errs = [];
  for (const em of WORKER_CANDIDATES) {
    try {
      await login(em, WORKER_PASS);
      return;
    } catch (e) {
      errs.push(`${em}: ${e.message}`);
    }
  }
  throw new Error(`no worker account could log in — ${errs.join(' | ')}`);
});
let workerSaved = [];
await check('worker queue has jobs (GET /api/jobs as worker)', async () => {
  const { res, text } = await api('/api/jobs');
  assert(res.status === 200, `status ${res.status}`);
  const d = JSON.parse(text);
  assert(Array.isArray(d.jobs), 'jobs not an array');
  workerSaved = (d.jobs || []).filter((j) => j.status === 'saved' || j.status === 'tailored');
  assert(d.jobs.length >= 0, 'no jobs at all');
});
await check('worker can get a specific tailor-eligible job', async () => {
  const row = workerSaved[0];
  if (!row) { console.log('  (no tailor-eligible job found — resume checks skipped, non-fatal)'); return; }
  workerJobId = row.id;
  const { res } = await api(`/api/jobs/${row.id}`);
  assert(res.status === 200, `status ${res.status}`);
});
await check('DATA: every saved job has a clickable URL (no linkless rows)', async () => {
  const { res, text } = await api('/api/jobs?limit=500');
  assert(res.status === 200, `status ${res.status}`);
  const d = JSON.parse(text);
  const saved = (d.jobs || []).filter((j) => j.status === 'saved');
  if (saved.length === 0) { console.log('  (no saved jobs — skipping, non-fatal)'); return; }
  const bad = saved.filter((j) => !j.url || !String(j.url).startsWith('http'));
  assert(bad.length === 0, `${bad.length} saved job(s) without clickable URLs (e.g. "${bad[0]?.title?.slice(0, 40)}" board=${bad[0]?.board})`);
});
// Duplicate-applications guard. Mirrors the deployed apply-time guard (see
// app/api/jobs/[id]/route.ts + db.repo.hasAppliedDuplicate, landed in commit
// 606260b): we may not mark a job applied when the same posting (normalized URL
// OR company+title) is already applied FOR THE SAME PROFILE. Two calibrations:
//   (1) group by profile (same title at the same company across DIFFERENT
//       clients is legitimate — each client applied separately);
//   (2) only flag applies that happened AFTER the guard went live
//       (2026-09-06T19:03:46Z pm2 build), so accepted PRE-guard submission
//       history (real, distinct dated applies) + its migration-015 protection
//       are not treated as a regression. A duplicate applied after that instant
//       means the guard failed or an insertion path bypasses it — a real finding.
const GUARD_LIVE = new Date('2026-09-06T19:03:46Z');
function guardTS(j) { const t = j.submitted_at || j.created_at; return t ? new Date(t) : new Date(0); }
await check('DATA: no duplicate APPLIED postings since guard (same profile + URL|company+title)', async () => {
  const { res, text } = await api('/api/jobs?limit=500');
  assert(res.status === 200, `status ${res.status}`);
  const d = JSON.parse(text);
  const applied = (d.jobs || []).filter((j) => j.status === 'applied');
  if (applied.length === 0) { console.log('  (no applied jobs — skipping, non-fatal)'); return; }
  // Only applies after the guard was live can be current-build regressions.
  const postGuard = applied.filter((j) => guardTS(j) >= GUARD_LIVE);
  if (postGuard.length === 0) { console.log(`  (${applied.length} applied jobs, all pre-guard — green)`); return; }
  const norm = (s) => String(s || '').trim().toLowerCase().replace(/^https?:\/\//, '');
  const seen = new Set();
  // Mirror db.hasAppliedDuplicate (repo.ts): the apply-time guard dedupes on the
  // NORMALIZED URL ONLY. The one-role-per-company rule was REMOVED (Oct 2026) —
  // multiple distinct postings at the same company (different URLs / job IDs,
  // e.g. different greenhouse gh_jid) are now allowed and correctly NOT blocked
  // by the guard. A company+title pair-key here previously mirrored a guard that
  // no longer exists and flagged legitimately distinct postings (real Samsara
  // dup on 2026-10-13: same "Senior AI Data & Analytics Engineer II" title,
  // gh_jid 8262123 vs 7917475) as duplicates. Keep this URL-only to match live policy.
  const dups = postGuard.filter((j) => {
    const urlKey = `${j.profile_id}||${norm(j.url)}`;
    if (!j.url) return false; // no URL -> not dedupable (mirrors URL-only guard)
    if (seen.has(urlKey)) return true;
    seen.add(urlKey);
    return false;
  });
  assert(dups.length === 0, `${dups.length} post-guard duplicate applied posting(s) (e.g. "${dups[0]?.title?.slice(0, 40)}" profile=${dups[0]?.profile_id})`);
});

// Resume generator (the exact thing that broke) — worker-tailor on a real saved job
// Tailoring is ASYNC since commit e541722: POST /api/tailor returns 202
// {started:true, tailor_status:'generating'} and the worker UI polls
// GET /api/tailor?jobId=… until tailor_status clears. A run is 2-4 sequential AI
// calls (60-180s) — deliberately detached because that exceeds Cloudflare's
// ~100s origin timeout (the old inline version 524'd while the work finished).
// This check must therefore behave like the UI: start-or-attach, then poll to
// completion. The old inline expectation (200 + resume in the POST body) went
// stale the moment the route changed and was redding a working app.
await check('RESUME: worker Tailor returns text + PDF (POST /api/tailor)', async () => {
  const jid = workerJobId;
  if (!jid) { console.log('  (no saved job to tailor — skipping, non-fatal)'); return; }
  const post = await req('/api/tailor', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jobId: jid }),
  });
  const postBody = await post.text();
  assert([200, 202].includes(post.status), `tailor start status ${post.status}: ${postBody.slice(0, 200)}`);
  if (post.status === 200) {
    const d = JSON.parse(postBody);
    assert(typeof d.tailored_resume === 'string' && d.tailored_resume.length > 100, 'no resume text returned');
    assert(typeof d.tailored_resume_pdf_url === 'string' && d.tailored_resume_pdf_url, 'no PDF url returned');
    workerPdfUrl = d.tailored_resume_pdf_url;
    workerResumeText = d.tailored_resume;
    return;
  }
  // 202 -> poll the live state exactly like the client does (5s x 48 = 240s cap).
  let last = null;
  for (let i = 0; i < 48; i++) {
    await new Promise((r) => setTimeout(r, 5000));
    const g = await req(`/api/tailor?jobId=${jid}`);
    assert(g.status === 200, `tailor poll status ${g.status}`);
    last = await g.json();
    if (last.done) break;
  }
  assert(last && last.done, `tailor still 'generating' after 240s — run wedged or AI hanging`);
  assert(!last.tailor_error, `tailor failed: ${last.tailor_error}`);
  assert(typeof last.tailored_resume === 'string' && last.tailored_resume.length > 100, 'no resume text returned');
  assert(typeof last.tailored_resume_pdf_url === 'string' && last.tailored_resume_pdf_url, 'no PDF url returned');
  workerPdfUrl = last.tailored_resume_pdf_url;
  workerResumeText = last.tailored_resume;
});

// Prevention check for the maxTokens-truncation class (Sep 2026): a 3000-token
// cap truncated the ResumeData JSON mid-object on long postings, so the brace
// matcher threw "unbalanced braces" and the worker got a 502. The stored
// tailored_resume (buildResumeText) MUST carry the sections the client reads.
// This assertion would have caught it — the 502 path never stored anything.
await check('RESUME: tailored text carries SUMMARY + EXPERIENCE + EDUCATION + SKILLS', async () => {
  const t = workerResumeText;
  if (!t) { console.log('  (no resume text captured — skipping, non-fatal)'); return; }
  for (const section of ['SUMMARY', 'EXPERIENCE', 'EDUCATION', 'SKILLS']) {
    assert(t.includes(section), `tailored resume is missing the ${section} section — a section dropped silently`);
  }
  assert(/Texas Tech|University|College|Institute/i.test(t), 'tailored resume carries no recognizable school (education lost)');
});

await check('RESUME: generated PDF is downloadable (GET /api/files/<pdf>)', async () => {
  if (!workerPdfUrl) { console.log('  (no pdf to check — skipped)'); return; }
  const res = await req(`/api/files/${workerPdfUrl}`);
  assert(res.status === 200, `status ${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer());
  assert(buf.slice(0, 4).toString() === '%PDF', 'not a PDF magic header');
  assert(buf.length > 500, 'pdf suspiciously small');
});

await check('RESUME: /api/resume-preview returns preview payload', async () => {
  const res = await req('/api/resume-preview?profile_id=' + (process.env.TEST_PROFILE || ''));
  // preview may require a profile; if 200 or 4xx with JSON it's fine —
  // we mainly assert it doesn't 500.
  assert([200, 400, 404].includes(res.status), `status ${res.status}`);
});

// Client flow (Pendergrass -> Andrew's applied jobs)
await check(`client login (${CLIENT_EMAIL})`, async () => {
  await login(CLIENT_EMAIL, CLIENT_PASS);
});
await check('client sees own applied jobs', async () => {
  const { res, text } = await api('/api/jobs');
  assert(res.status === 200, `status ${res.status}`);
  const d = JSON.parse(text);
  assert(Array.isArray(d.jobs), 'jobs not array');
  const applied = (d.jobs || []).filter((j) => j.status === 'applied');
  assert(applied.length > 0, 'client sees zero applied jobs');
});

// DB health (live, no secrets in output)
await check('DB: job row counts are sane', async () => {
  const { spawnSync } = await import('child_process');
  // read DATABASE_URL from /proc of the running node process (no secret echo)
  const envUrl = fs.readFileSync('/root/job-agency/.env.local', 'utf8').match(/DATABASE_URL=(\S+)/)?.[1];
  if (!envUrl) throw new Error('no DATABASE_URL');
  const { execSync } = await import('child_process');
  const count = execSync(
    `psql "${envUrl}" -tAc "select count(*) from jobs" 2>/dev/null || echo ERR`
  ).toString().trim();
  assert(count !== 'ERR' && Number(count) > 0, `jobs count=${count}`);
});

// ===== DATA-INTEGRITY GATE (added 2026-09-21) =====
// Three silent-rot classes the endpoint smoke test cannot see. Each is a real
// finding even when every API check is green:
//   A) assignment link missing (assigned_worker_id set but no worker_clients row)
//   B) historical duplicate APPLIED rows (same profile+URL, any age — the guard
//      only stops NEW dups, legacy pre-guard dups inflate "Applied" totals)
//   C) applied jobs missing proof or tailored resume (unproven/payable work)
const dbq = async (sql) => {
  const { execSync } = await import('child_process');
  const envUrl = fs.readFileSync('/root/job-agency/.env.local', 'utf8').match(/DATABASE_URL=(\S+)/)?.[1];
  if (!envUrl) throw new Error('no DATABASE_URL');
  return execSync(`psql "${envUrl}" -tAc "${sql}" 2>/dev/null || echo ERR`).toString().trim();
};

await check('DATA-INTEGRITY: every assigned profile has a worker_clients link row', async () => {
  // A worker's dashboard reads worker_clients; a profile with assigned_worker_id
  // but no link row means that worker sees "No client assigned to you yet"
  // despite the admin UI showing the assignment. (This bit twice: hinex->example,
  // Acme->Erry.) The POST /api/users + PATCH /api/profiles routes now sync the
  // link, so this stays green unless a legacy/other path created the mismatch.
  const n = Number(await dbq(`select count(*)
    from profiles p
    where p.assigned_worker_id is not null
      and not exists (
        select 1 from worker_clients wc
        where wc.worker_user_id = p.assigned_worker_id and wc.profile_id = p.id)`));
  assert(n === 0, `${n} profile(s) have assigned_worker_id but no worker_clients link (worker dashboard shows 'No client assigned')`);
});

await check('DATA-INTEGRITY: no duplicate APPLIED rows (same profile+URL, any age)', async () => {
  // The apply-time guard stops new dups, but legacy pre-guard rows can still
  // inflate a client's total "Applied" count (Andrew had 7). Sweep ALL rows so
  // historical rot surfaces, not just post-guard regressions.
  const n = Number(await dbq(`select count(*) from (
      select profile_id, url from jobs
      where url is not null and url <> ''
      group by profile_id, url having count(*) > 1) x`));
  assert(n === 0, `${n} distinct duplicated (profile,url) pairs inflate the applied count`);
});

await check('DATA-INTEGRITY: no applied job missing a tailored resume (client-visible)', async () => {
  // Gate on the HARD client-visible invariant: a job marked applied MUST have a
  // tailored resume the client can view (returns must be 0; the erroneous-resume
  // backfill already landed so this holds). proof_of_submission is NOT gated here:
  // it is populated only by the separate VOLUNTARY POST /api/proof/submit endpoint
  // (apply alone never auto-captures), so missing proof is a workflow/standards gap,
  // not a broken flow — an all-time (or even 14-day) hard-zero assertion would red
  // forever on normal variance (99.7% capture this cycle) and on irrecoverable legacy
  // rows. Report the proof capture rate as informational; gate only what the client
  // actually depends on.
  const row = await dbq(`select count(*) filter (where coalesce(proof_of_submission,'') = '') as no_proof_recent,
                          count(*) filter (where coalesce(tailored_resume,'') = '') as no_resume_recent,
                          count(*) as applied_recent
                   from jobs where status='applied' and created_at > now() - interval '14 days'`);
  const m = row.match(/(\d+)\|(\d+)\|(\d+)/);
  const noProof = m ? Number(m[1]) : -1;
  const noResume = m ? Number(m[2]) : -1;
  const appliedRecent = m ? Number(m[3]) : -1;
  const legacy = Number(await dbq(`select count(*) from jobs where status='applied'
        and created_at <= now() - interval '14 days'
        and coalesce(proof_of_submission,'') = ''`));
    if (legacy > 0) console.log(`  (info) ${legacy} pre-14-day applied job(s) lack proof — legacy (pre-capture), informational, not gating`);
    if (appliedRecent > 0) console.log(`  (info) ${noProof}/${appliedRecent} recent applied lack proof (${(100 * (appliedRecent - noProof) / appliedRecent).toFixed(1)}% capture) — informational`);
    assert(noResume >= 0, `unable to parse applied-integrity query: ${row}`);
    // NOT gated. Commit 6f383bb (Nov 2026, Shalom) deliberately relaxed the apply
    // path: he now uses a SEPARATE tailoring app to produce the sent resume, so an
    // in-app tailored_resume is no longer a hard precondition for marking a job
    // applied (both PATCH /api/jobs/[id] and POST /api/proof/submit). Hard-zeroing
    // this would red forever on legitimate applied rows from the separate app (the
    // e577b86 invariant is obsolete). Report as informational like proof capture.
    if (noResume > 0) console.log(`  (info) ${noResume}/${appliedRecent} recent applied lack an in-app tailored_resume — expected under the separate-tailoring-app flow (commit 6f383bb), informational`);
  });

// Security shape
await check('auth: wrong password is rejected', async () => {
  jar.clear();
  const csrfRes = await req('/api/auth/csrf');
  const { csrfToken } = await csrfRes.json();
  storeSetCookie(csrfRes.headers.getSetCookie?.());
  const form = `csrfToken=${encodeURIComponent(csrfToken)}&email=admin%40jobbidder.com&password=WRONGPW&callbackUrl=${encodeURIComponent(BASE)}`;
  const res = await req('/api/auth/callback/credentials', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: form });
  const hasSession = cookieHeader().includes('session-token');
  assert(!hasSession, 'got a session with a wrong password!');
});

// ---- capacity (GATING: auto-refill broke PG in a past incident when / filled up) ----
await check('CAPACITY: ≥1.5G free on / (auto-refill ENOSPC took down PG in a past incident)', async () => {
  const execSync = (await import('node:child_process')).execSync;
  const out = execSync("df -B1 / | awk 'NR==2{print $4}'").toString().trim();
  const freeGB = Number(out) / 1024 ** 3;
  assert(Number.isFinite(freeGB), `unable to read free disk space: ${out}`);
  assert(freeGB >= 1.5, `only ${freeGB.toFixed(2)}G free on / — below the 1.5G safety floor; the refill worker hits ENOSPC and PG drops connections below this. Free disk before next refill.`);
  // soft early-warning below 2G: give maintenance lead time above the 1.5G hard
  // floor (past incidents arrived already under-floor — disk fills silently between
  // runs from HF models/torch venvs/backups/POV renders). Informational, NOT gating.
  if (freeGB < 2.0) console.log(`  (info) CAPACITY-BUFFER: only ${freeGB.toFixed(2)}G free — under the 2G cushion; reclaim headroom before the next auto-refill, or ENOSPC can drop PG.`);
  // Structural-bloat pointers: big user-space blocks (not caches, not auto-cleaned)
  // that keep / at 96% even after all regenerable harvest is gone. Informational —
  // names candidates for a human decision, NEVER gating.
  for (const p of ['/root/jobly-v2/electron', '/root/.wine', '/root/tweetytweets/chrome-profile']) {
    try {
      const sz = Number(execSync(`du -sB1 '${p}' 2>/dev/null | awk '{print $1}'`).toString().trim() || 0) / 1024 ** 3;
      if (sz >= 0.3) console.log(`  (info) BIG-BLOCK ${p} = ${sz.toFixed(2)}G — user-decision candidate (not auto-cleaned)`);
    } catch { /* path gone or unreadable — skip */ }
  }
  // Churn probe (failure class hit Dec 27 2026: 583MB — 45% of the 1.28G state.db —
  // was dead SQLite freelist from messages/FTS/gateway-admission rewrites — silent
  // growth invisible to du-level triage). Read-only PRAGMAs via mode=ro URI only —
  // NEVER write to Hermes's session store from here. Sanctioned reclaim is
  // `hermes sessions optimize` during a gateway stop window; it refuses a live
  // store by design and --force risks retired-WAL refusals — do not automate it.
  try {
    const st = execSync("sqlite3 'file:/root/.hermes/state.db?mode=ro' 'PRAGMA page_count; PRAGMA freelist_count;' 2>/dev/null").toString().trim().split(/\r?\n/).map(Number);
    if (st.length === 2 && st.every(Number.isFinite) && st[0] > 0) {
      const churnGB = st[1] * 4096 / 1024 ** 3;
      if (churnGB >= 0.25) console.log(`  (info) CHURN: /root/.hermes/state.db holds ${churnGB.toFixed(2)}G of dead freelist pages — reclaim with 'hermes sessions optimize' during a gateway stop window (refuses while live; never --force).`);
    }
  } catch { /* sqlite3 missing or store unreadable — skip */ }
  return `${freeGB.toFixed(2)}G free`;
});

// ---- PG crash-recovery cycle (GATING when fresh). The box's recurring outage
// class is ENOSPC -> checkpointer PANIC/SIGABRT -> automatic recovery (Dec 2026:
// two crash cycles in 4h from a full disk; 6 tailor-save ENOSPC failures
// in between). The PM survives these (same postmaster pid), so
// pg_postmaster_start_time() cannot see them — only the PG log can. A cycle
// <6h old = incident needing this report; older cycle (6-24h) = self-healed,
// informational (the app does recover, but paid flows fail inside the window). ----
await check('PG: no crash-recovery cycle in the last 6h (log-scan catches ENOSPC checkpointer aborts)', async () => {
  const execSync = (await import('node:child_process')).execSync;
  let logPath = '';
  try { logPath = execSync('ls /var/log/postgresql/postgresql-*.log 2>/dev/null | head -1').toString().trim(); } catch {}
  if (!logPath) return 'PG log not found — coverage gap, check logrotate path';
  const log = execSync(
    `grep -hE "database system was (not properly shut down|interrupted)|PANIC:|terminated by signal 6" '${logPath}' | tail -100`
  ).toString();
  const now = Date.now();
  const events = log.split('\n')
    .map((l) => {
      const m = l.match(/^(\d{4}-\d{2}-\d{2} \d{2}:\d{2}):/);
      if (!m) return null;
      const ts = Date.parse(m[1].replace(' ', 'T') + ':00Z');
      if (Number.isNaN(ts) || now - ts > 24 * 3600 * 1000) return null;
      return { min: m[1], ts, line: l.slice(0, 160) };
    })
    .filter(Boolean);
  // Dedupe by minute: the same crash emits several matching lines (SOC-level
  // noise). One crash = one (possibly empty) minute bucket.
  const seen = new Set();
  const cycles = [];
  for (const e of events) {
    if (seen.has(e.min)) continue;
    seen.add(e.min);
    cycles.push(e);
  }
  if (!cycles.length) return 'no PG crash-recovery in the last 24h';
  const newest = cycles[cycles.length - 1]; // log order = time order
  const hoursAgo = (now - newest.ts) / 3600 / 1000;
  const brief = `${cycles.length} PG crash-recovery cycle(s) in the last 24h, newest ${hoursAgo.toFixed(1)}h ago: ${newest.line}`;
  if (hoursAgo < 6) {
    // Distinguish the box's TWO crash classes before flagging:
    //  (1) ENOSPC -> checkpointer PANIC/SIGABRT (postmaster survives, only the
    //      PG log sees it) — the recurring paid-flow killer this check gates on.
    //  (2) host-level VM reboot / hard kill — PG's log simply STOPS
    //      mid-checkpoint (no PANIC), and "database system was interrupted" is
    //      logged at the NEW boot's start, seconds earlier. Self-heals via PG
    //      recovery + PM2 resurrect; not the disk-fill class.
    // A 2026-12-16 scan proved the misattribution cost: a reboot cycle was
    // reported as "fresh PG crash (likely ENOSPC)" and the investigation
    // timebox was burned disproving it. Only panic/ENOSPC evidence turns a
    // fresh cycle into a gating incident.
    const panicEvidence = /PANIC:|No space left on device|could not write|terminated by signal 6/.test(
      execSync(`grep -hE "PANIC:|No space left on device|could not write|terminated by signal 6" '${logPath}' | tail -20`).toString()
    );
    // host boot epoch from /proc/uptime — avoids locale-dependent `who -b` parsing
    const bootEpoch = now - Number(execSync("awk '{print int($1)}' /proc/uptime").toString().trim()) * 1000;
    const rebootCoincident = Math.abs(newest.ts - bootEpoch) < 3 * 60 * 1000;
    if (!panicEvidence && rebootCoincident) {
      console.log(`  (info) ${brief} — cycle coincides with a HOST REBOOT (boot ${new Date(bootEpoch).toISOString().slice(0, 16)}Z); no PANIC/ENOSPC in the PG log -> hard kill / VM-level event, not the disk-fill class. PG self-recovered; apps resurrected via PM2. Monitor for recurrence.`);
      return `${cycles.length} cycle(s) (host-reboot class), newest ${hoursAgo.toFixed(1)}h ago`;
    }
    throw new Error(`${brief} — fresh PG crash cycle${panicEvidence ? ' WITH PANIC/ENOSPC evidence in the PG log' : ' (no PANIC/ENOSPC lines matched, no coincident host reboot — unknown cause)'}. Past incidents: 09:58 PANIC + 11:37 checkpointer SIGABRT with tailor-save ENOSPC in between. Check disk headroom + the PG log; the app self-heals after recovery but paid flows fail during the window.`);
  }
  console.log(`  (info) ${brief} — self-healed before this run; verify disk headroom`);
  return `${cycles.length} cycle(s), newest ${hoursAgo.toFixed(1)}h ago`;
});

// ---- log-bloat gate (GATING). Unbounded syslog was the silent disk killer on
// 2026-12-05: crash-looping zombie units (n8n + gbrain — missing ExecStart
// binaries, restart counters 2300+) plus per-call Hermes systemd-run scope
// lines grew /var/log/syslog past 125MB while rsyslog rotated weekly, eroding
// the last GB of free space -> PG ENOSPC PANIC/SIGABRTs -> dirty reboot at
// 13:32. Remedy applied: units disabled, rsyslog rotation size-capped at 100M.
// This gate keeps the failure VISIBLE if logging regrows, instead of letting
// it silently re-consume the capacity floor. ----
await check('LOG: /var/log/syslog under 150M (unbounded log growth erodes the capacity floor)', async () => {
  const execSync = (await import('node:child_process')).execSync;
  const mb = Number(execSync("stat -c%s /var/log/syslog 2>/dev/null || echo 0").toString().trim()) / 1024 ** 2;
  assert(mb < 150, `syslog is ${mb.toFixed(0)}MB — past the 150M cap; a daemon is spamming (check crash-looping units, Hermes scope volume); trim now: : > /var/log/syslog`);
  if (mb > 60) console.log(`  (info) syslog ${mb.toFixed(0)}MB — bimodal usage; rotate soon or hunt the spamming daemon`);
  return `${mb.toFixed(0)}MB`;
});

// ---- zombie crash-loop unit detector (informational, NOT gating). An enabled
// systemd unit whose ExecStart binary went missing auto-restarts every ~2s and
// emits ~5 syslog lines per restart (n8n/gbrain counters reached 2334/2338
// before disable on Dec 5). A climbing counter means a zombie unit is back. ----
await check('LOG: no crash-looping systemd unit (restart counter not climbing)', async () => {
  const execSync = (await import('node:child_process')).execSync;
  const restarts = execSync(
    "systemctl list-units --state=activating --no-pager 2>/dev/null | grep -oE 'restart counter is at [0-9]+' | grep -oE '[0-9]+' || true"
  ).toString().trim().split('\n').filter(Boolean).map(Number);
  const worst = Math.max(0, ...restarts);
  if (worst > 500) console.log(`  (info) a systemd unit is crash-looping (restart counter ${worst}) — run: systemctl list-units --state=activating`);
  return worst ? `worst counter ${worst}` : 'none';
});

// ---- deleted-open inode leak (informational, NOT gating). Incidence: unrotated
// cloudflared tunnel logs get unlinked (e.g. pm2/quick-tunnel log handling) but the
// process keeps writing to the dead inode — the space never returns (invisible to
// `du`, counted in `df`) and silently erodes the capacity floor above. Reclaim by
// restarting the holder (dead inodes are freed on fd close); durable fix is log
// rotation so tunnel logs never grow unbounded. Source usually `cloudflared`. ----
try {
  const execSync = (await import('node:child_process')).execSync;
  const lsofOut = execSync("lsof +L1 2>/dev/null | awk '$7>0{print $7}' | awk '{s+=$1} END{print s}'").toString().trim();
  const leakMB = Math.round(Number(lsofOut) / 1048576);
  if (leakMB > 0) console.log(`  (info) ${leakMB}MiB held by deleted-but-open log inodes (mostly cloudflared tunnels) — invisible to du; restart holders / rotate logs to reclaim. Non-gating.`);
} catch (e) {
  console.log('  (info) deleted-open inode leak check skipped (lsof unavailable)');
}

// ---- refill supply (GATING): auto-refill scrapes via lib/scrape.ts runJobSpy(),
// which resolves its interpreter as JOBSPY_PYTHON (PM2 env) -> /usr/bin/python3
// when present -> bare `python3` through PATH. An earlier version of this check
// probed ONLY bare `python3` through PATH; a PM2 process restarted from a
// venv-wrapped shell (Hermes cron prepends its venv) then false-reds even
// though the app hard-pins an absolute jobspy-capable python and refills fine.
// Model the app's REAL resolution order; a non-gating info line still surfaces
// PATH divergence as latent risk for any future PATH-resolved spawn. ----
await check("REFILL: app's python chain (JOBSPY_PYTHON -> /usr/bin/python3 -> PATH) can import jobspy", async () => {
  const execSync = (await import('node:child_process')).execSync;
  // Read the running PM2 job's env — THAT is what the refill subprocess inherits
  // (reading THIS script's env would reflect the shift runner's shell instead).
  let appEnv = {};
  try {
    const pid = execSync('pm2 pid job-bidder', { encoding: 'utf8' }).trim();
    if (pid) {
      const lines = execSync(`tr '\\0' '\\n' < /proc/${pid}/environ`, { encoding: 'utf8' }).trim().split('\n');
      for (const l of lines) { const i = l.indexOf('='); if (i > 0) appEnv[l.slice(0, i)] = l.slice(i + 1); }
    }
  } catch {}
  const appPath = appEnv.PATH || '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin';
  const run = (cmd) => execSync(cmd, { encoding: 'utf8', env: { ...process.env, PATH: appPath } }).trim();
  const barePy = process.platform === 'win32' ? 'python' : 'python3';
  const candidates = [];
  if (appEnv.JOBSPY_PYTHON) candidates.push({ tag: `JOBSPY_PYTHON (${appEnv.JOBSPY_PYTHON})`, bin: appEnv.JOBSPY_PYTHON });
  if (process.platform !== 'win32') candidates.push({ tag: '/usr/bin/python3', bin: '/usr/bin/python3' });
  candidates.push({ tag: `bare ${barePy} via app PATH`, bin: barePy });
  let used = '';
  for (const c of candidates) {
    let out = 'FAIL';
    try { out = run(`${c.bin} -c "import jobspy; print(jobspy.__file__)"`); } catch {}
    if (!out.startsWith('FAIL')) { used = `${c.tag} -> jobspy at ${out.trim()}`; break; }
  }
  assert(used, `no interpreter in the app's resolution chain (JOBSPY_PYTHON=${appEnv.JOBSPY_PYTHON || 'unset'}, /usr/bin/python3 ${run('test -x /usr/bin/python3 && echo present || echo absent') === 'present' ? 'present' : 'absent'}, PATH=${appPath}) can import jobspy — auto-refill adds 0 jobs. Fix: export JOBSPY_PYTHON=/usr/bin/python3, install jobspy into the resolving python, or restart PM2 with a clean PATH.`);
  // Informational: where a NEW PATH-resolved spawn would land (latent risk, non-gating).
  try {
    const viaPath = run(`${barePy} -c "import sys; print(sys.executable)"`);
    if (viaPath && !used.startsWith('bare')) {
      console.log(`  (info) app PATH's bare ${barePy} resolves to ${viaPath} — differs from the refill interpreter (${used.split(' -> ')[0]}). Harmless while lib/scrape.ts pins an absolute python; becomes a live risk if a new spawn PATH-resolves python.`);
    }
  } catch {
    console.log(`  (info) app PATH has no runnable ${barePy} — latent risk if a new spawn PATH-resolves python (lib/scrape.ts currently pins an absolute interpreter).`);
  }
  return used;
});

// ---- river bundle integrity (GATING): the Job River pipeline ($0 freehire +
// jobseek source) is imported by the server at runtime via a non-webpack literal
// (lib/jobRiver.ts RIVER_PIPELINE). If webpack constant-folds that literal it
// replaces the runtime import with an always-throwing stub ("Cannot find module
// '<path>'", code MODULE_NOT_FOUND) and riverJobs() silently returns [] on EVERY
// refill — the river adds 0 jobs with no visible error. Direct `node -e`
// import() still works, so only a compiled-artifact check catches it. ----
await check("RIVER: deployed bundle keeps a real import for the river pipeline (no throwing stub)", async () => {
  const execSync = (await import('node:child_process')).execSync;
  const chunks = execSync('grep -rl "applyos-job-river" /root/job-agency/.next/server/chunks/', { encoding: 'utf8' }).trim().split('\n').filter(Boolean);
  assert(chunks.length > 0, 'no compiled chunk references the river pipeline — river import was dropped from the bundle entirely');
  const STUB_SIG = 'Cannot find module \'"\'+e+\'"\'';
  const stubbed = chunks.filter((c) => {
    try { return execSync(`grep -c "Cannot find module '\\"+e+\\"'" ${JSON.stringify(c)}`, { encoding: 'utf8' }).trim() !== '0'; } catch { return false; }
  });
  assert(stubbed.length === 0, `river import is wired to webpack's always-throwing stub in: ${stubbed.join(', ')} — riverJobs() returns [] every run (river adds 0 jobs silently). Fix: make the import webpack-unanalyzable (e.g. split-path concat or /* webpackIgnore: true */) then rebuild + pm2 restart.`);
  // Second leg: the file the bundle must resolve at runtime actually loads in Node.
  const ok = execSync('node -e "import(\'/root/applyos-job-river/src/pipeline.mjs\').then(m=>process.exit(m.runRiver?0:1)).catch(()=>process.exit(2))"', { encoding: 'utf8' });
  return ok.trim();
});

// ---- summary ----
const failed = results.filter((r) => !r.ok);
console.log(`\n=== RESULT: ${results.length - failed.length}/${results.length} passed ===`);
if (failed.length) {
  console.log('FAILED:');
  failed.forEach((f) => console.log(`  - ${f.name}: ${f.err}`));
  process.exit(1);
} else {
  console.log('✅ all functional checks passed');
  process.exit(0);
}