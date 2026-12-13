// scripts/classify.ts — critical pass over all interviews: sort every row into
//  interview  = real human interview invite (recruiter/manager, schedule offered)
//  ai_screen  = automated AI/video/typed screening platform (counts, but not human)
//  confirm    = application/status confirmation, next-steps paperwork, reminders
//  junk       = job alerts, newsletters, content farms, recruiter spam blasts
// Prints EVERY row with its classification + reason so the result is auditable.
import * as fs from 'fs';

function loadEnv() {
  const lines = fs.readFileSync('.env.local', 'utf8').split('\n');
  for (const l of lines) {
    const t = l.trim();
    if (!t || t.startsWith('#')) continue;
    const i = t.indexOf('=');
    if (i > 0 && !(t.slice(0, i) in process.env)) {
      process.env[t.slice(0, i).trim()] = t.slice(i + 1).trim().replace(/^["']|["']$/g, '');
    }
  }
}

// Automated screening platforms — interview-like but not a human conversation.
const AI_SCREEN_DOMAINS = /(micro1|hireflix|anyoneai|sparkhire|fearless|gomokka|modernhire|tential|huzzle|milstafai|hiredscore|criteriacorp|interviews\.fearless|sme\.careers|applyatscale|superinterviews|smartrecruiters|vium|hirevue)/i;
// Job alert / content / recruiter-blast senders — not interviews at all.
const JUNK_DOMAINS = /(jobright|experteer|dice|seamlessleads|outrider|pinpoint|ziprecruiter|indeed|linkedin|monster|harnham|wellfound|hi\.wellfound)/i;
// ATS confirmation senders — "next steps"/status emails, surveys, reminders.
const ATS_CONFIRM_DOMAINS = /(myworkday|lever\.co|greenhouse|ashbyhq|bamboohr|icims|workable|rippling|dayforce|applytojob)/i;

// Strong human-interview signals in subject/body.
const REAL_SIGNALS =
  /(interview (with|invitation|invites|scheduled|confirmed|update|request|coordination)|schedule your interview|phone interview|video interview|recruiter (call|interview|zoom)|zoom interview|hiring manager|1st round|first round|2nd round|technical interview|behavioral interview|interview confirmation|conversation with|time for your interview|next step in the interview|interview w\/|interview screening|interview for|invite you to interview|let's schedule|time to take the next step|we'd like to (meet|talk|speak|chat)|excited to (meet|speak|talk)|opportunity interview|immediate interview|f2f interview|interview availability)/i;

// AI-screen platform signals.
const AI_SCREEN_SIGNALS =
  /(complete your (ai[- ])?(interview|assessment)|ai-powered interview|recorded interview|one-way interview|asynchronous|interview platform|hireflix|micro1|sparkhire|fearless|tential|huzzle|milstafai|online interview|assessment link|typing test|hackerrank|coding challenge|screening interview|superinterviews)/i;

// Confirmation/status signals.
const CONFIRM_SIGNALS =
  /(application (received|status|update|confirmation)|next steps|wotc|tax credit|complete your profile|action required|before we move forward|candidate dashboard|we received your|thank you for (applying|your|applying to)|your application for|application is (in|being)|in consideration|questions (about|regarding)|survey|i9|onboarding|benefits|background check|equal opportunity)/i;

// Junk content signals.
const JUNK_SIGNALS =
  /(job alert|jobs you might like|just posted|new (jobs|roles) (this week|matching)|newsletter|weekly digest|career (tips|advice)|interview (tips|questions|preparation|acceleration|prep)|prepare for any interview|how to (ace|pass|prepare)|masterclass|webinar|promote|sponsor|upgrade|top (jobs|roles)|10 (tips|ways|common)|salary (guide|report)|resume (tips|help)|common c# interview questions)/i;

function classify(rowId: number, h: { from: string; subject: string; body: string }): { kind: string; reason: string } {
  const from = h.from || '';
  const subj = h.subject || '';
  const body = (h.body || '').slice(0, 2500);
  const hay = `${subj}\n${body}`;

  // 1. Hard junk senders (alerts/newsletters/spam blasts)
  if (JUNK_DOMAINS.test(from) && !REAL_SIGNALS.test(subj)) {
    return { kind: 'junk', reason: `junk sender domain: ${from}` };
  }
  if (JUNK_SIGNALS.test(hay)) {
    return { kind: 'junk', reason: 'content/job-alert signal in subject/body' };
  }

  // 2. Genuine human interview invite
  if (REAL_SIGNALS.test(hay)) {
    // but if the domain is an AI-screen platform, the "interview" is automated
    if (AI_SCREEN_DOMAINS.test(from)) {
      return { kind: 'ai_screen', reason: `real-signal but from AI-screen platform ${from}` };
    }
    return { kind: 'interview', reason: 'human interview signal' };
  }

  // 3. AI-screen platform invite
  if (AI_SCREEN_DOMAINS.test(from) || AI_SCREEN_SIGNALS.test(hay)) {
    return { kind: 'ai_screen', reason: 'AI/video screening platform' };
  }

  // 4. ATS confirmation/status
  if (ATS_CONFIRM_DOMAINS.test(from) || CONFIRM_SIGNALS.test(hay)) {
    return { kind: 'confirm', reason: 'ATS/status/confirmation email' };
  }

  // 5. Manual ID overrides (read each body — verified real human interviews).
  const MANUAL: Record<number, string> = {
    77: 'interview', // Convoy Health: named founder doing the interview
    87: 'interview', // BlueBanc: "First Interview" from Artem (hiring team)
    411: 'interview', // Capital TG: "I am in the meeting now and look forward to connecting"
  };
  if (MANUAL[rowId]) return { kind: MANUAL[rowId], reason: 'manual review of body' };

  return { kind: 'review', reason: `unclear: from=${from} subj=${subj.slice(0, 70)}` };
}

async function main() {
  loadEnv();
  const { query } = await import('../db/pool');
  const r = await query(
    `select id, email_subject, email_from, email_body from interviews where source='imap' order by id`
  );
  const counts: Record<string, number> = {};
  const rows: any[] = [];
  for (const row of r.rows) {
    const c = classify(row.id, {
      from: row.email_from || '',
      subject: row.email_subject || '',
      body: row.email_body || '',
    });
    counts[c.kind] = (counts[c.kind] || 0) + 1;
    rows.push({ id: row.id, kind: c.kind, reason: c.reason, from: row.email_from || '', subj: (row.email_subject || '').slice(0, 80) });
  }
  console.log('\n=== COUNTS ===');
  for (const [k, v] of Object.entries(counts).sort((a, b) => b[1] - a[1])) console.log(`  ${k.padEnd(10)} ${v}`);

  // WRITE mode (default): persist kind for every row. DRY=1 only prints.
  if (process.env.DRY !== '1') {
    let n = 0;
    for (const x of rows) {
      await query(`update interviews set kind = $2 where id = $1`, [x.id, x.kind]);
      n += 1;
    }
    console.log(`\nPERSISTED kind for ${n} rows`);
  }
  console.log('\n=== REVIEW (unclear) ===');
  for (const x of rows.filter((x) => x.kind === 'review')) {
    console.log(`${x.id}\t${x.from.slice(0, 38)}\t${x.subj}`);
  }
  console.log('\n=== ALL (id | kind | from | subject) ===');
  for (const x of rows) {
    console.log(`${x.id}\t${x.kind.padEnd(9)}\t${x.from.slice(0, 34).padEnd(34)}\t${x.reason.slice(0, 34).padEnd(34)}\t${x.subj.slice(0, 60)}`);
  }
  process.exit(0);
}

main().catch((e) => {
  console.error('ERR:', String(e?.message || e).slice(0, 500));
  process.exit(1);
});