// lib/imapInterviews.ts — poll the owner's Gmail for interview invitations and
// stage them as pending interviews in the dashboard, with every advertisable
// detail extracted: sender, subject, date, company, role, location, and any
// calendar/meet links.
//
// Two entry points:
//   pollInterviews(max)      — scan the newest `max` inbox messages (cheap, for
//                              the 30-min scheduler).
//   deepScanInterviews()     — IMAP SEARCH the whole mailbox for interview
//                              subjects ("interview", "calendly", "next steps",
//                              "schedule a time", "conversation with"...) and
//                              stage them all. This is the bring-the-history-in
//                              pass — run it once from the admin dashboard.
//
// Strategy (deliberately conservative — false positives pollute the stat):
//   - An email "looks like an interview" when a subject/body signal matches AND
//     it is NOT a known alert/content-farm sender.
//   - Dedupe on the Gmail Message-Id (email_id unique in the table).
//   - Insert only; NEVER delete or mark-read mail.

import { query } from '@/db/pool';
import { imapConnect, type ImapMessage } from './imap';

const INTERVIEW_RE =
  /(interview|recruiter|recruiting|schedule a (?:time|call|meeting)|next steps|talent acquisition|hiring manager|panel|onsite|phone screen|zoom invite|google meet|meet\.google|calendly|cal\.com|calendars|available for|availability)/i;

const ALERT_SENDERS =
  /(jobright|indeed|linkedin|simplify|hiresweetie|ziprecruiter|glassdoor|monster|wellfound|builtin|himalayas|remoteok|weworkremotely|dice|careerbuilder|talent\.com|clearbit|apollo|aced\.io|tryexponent|hackerrank)/i;

// Subjects from alert senders that contain "interview" but are content farms.
const ALERT_SUBJECTS =
  /(interview (tips|questions|preparation|answers|success|mistakes|skills)|how to (ace|pass|prepare)|masterclass|template|common|real interview questions|rate limiter|live coding)/i;

// Senders that are newsletters/content masquerading as interviews.
const CONTENT_SENDERS =
  /(jobright|hackerrank|tryexponent|aced\.io|hireflix)/i;

const COMPANY_RE =
  /(?:from|at|with|join|for)\s+([A-Z][A-Za-z0-9&.\-' ]{2,40}?)(?:\s|,|:|$)/;
const ROLE_RE =
  /(?:role|position|title|as)\s*(?:a|an|a |an )?\s*:?\s*([A-Za-z0-9&+.\-/ ]{3,60}?)(?:\s+at\s+|\s+(?:remote|onsite|hybrid)|,|:|$)/i;
const LINK_RE =
  /https?:\/\/(?:calendly|cal\.com|calendar(?:\.google)?\.com|calendars|meet\.google|zoom\.us|teams|myworkday|doodle|savvycal|hireright|maxwellhealth|app\.)[^\s"'<>()]+/gi;
const DATE_RE =
  /((?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\.?\s+\d{1,2}(?:st|nd|rd|th)?(?:,?\s+\d{4})?|tomorrow|this (?:week|month)|Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday)/i;
const LOCATION_RE =
  /(remote|fully remote|onsite|hybrid|(?:in|based in|located in)\s+([A-Z][A-Za-z .'-]{2,30})(?:,\s*([A-Z]{2}))?)/i;

const TITLE_ORG_RE = /([A-Za-z0-9&.'-]{2,30}?)\s*[,|:]?\s*(?:invites|interview|recruiting)/i;

export function looksLikeInterview(h: {
  from: string;
  subject: string;
  body: string;
}): boolean {
  const from = h.from || '';
  const subject = h.subject || '';
  const body = h.body || '';
  if (CONTENT_SENDERS.test(from) && ALERT_SUBJECTS.test(subject)) return false;
  if (ALERT_SENDERS.test(from)) {
    if (ALERT_SUBJECTS.test(subject)) return false;
  }
  const hay = `${subject}\n${body.slice(0, 4000)}`;
  return INTERVIEW_RE.test(hay);
}

export function extractDetails(h: {
  from: string;
  subject: string;
  body: string;
  date?: string;
}): {
  company: string;
  role: string;
  location: string;
  links: string[];
  interviewDate: string | null;
  from: string;
  body: string;
} {
  const subject = h.subject || '';
  const body = h.body || '';
  const hay = `${subject}\n${body.slice(0, 4000)}`;
  const from = h.from || '';

  let company = '';
  let role = '';

  // subject-first: "Chainlink Labs invites you to a video interview" / "Interview with COMPANY"
  const BAD_COMPANY_WORDS =
    /^(schedule|complete|reminder|next|your|application|status|time|action|thank|welcome|confirm|invite|are|it'?s|its|let'?s|update|hello|celebrate|just|still|last|all|top|job|new|apply|final|quick|follow|view|important|wanted|great|your|video|phone|recruiter|interview|opportunity|hiring|available|about|join|learn|request|review|notice|pending|check|find|here|see|thanks|reply|forward|immediate|open|how)\b/i;
  const t = subject.match(/^([A-Za-z0-9&.'\- ]{2,35}?)\s+(?:invites|invitation|interview|recruiter|hiring|recruiting)/i);
  if (t && !ALERT_SENDERS.test(t[1]) && !BAD_COMPANY_WORDS.test(t[1]) && /\b[A-Z][a-z]/.test(t[1])) {
    company = t[1].trim();
  }
  if (!company || company.length < 2) {
    const w = subject.match(/interview with\s+([A-Z][A-Za-z0-9&.'\- ]{2,35}?)(?:$|,|\s+for)/i);
    if (w) company = w[1].trim();
  }
  // body fallbacks
  if (!company || company.length < 2) {
    const cm = body.match(/from\s+([A-Z][A-Za-z0-9&.\-' ]{2,40}?)(?:\s*[,:.]|\n|$)/);
    if (cm && !ALERT_SENDERS.test(cm[1])) company = cm[1].trim();
  }
  // sender-domain fallback — recruiter@company.com is reliable when nothing
  // above matched (e.g. "Application Status and Next Steps" subjects).
  const dm = (from || '').match(/@([a-z0-9-]+(?:\.[a-z0-9-]+)+)/i);
  const GENERIC_DOMAINS = /(gmail|yahoo|hotmail|outlook|googlemail|live|aol|protonmail)\./i;
  if ((!company || company.length < 2) && dm && !GENERIC_DOMAINS.test(dm[1])) {
    const host = dm[1].split('.');
    let name = host[0];
    if (host.length > 2 && host[host.length - 1].length === 2) name = host[0];
    company = name.charAt(0).toUpperCase() + name.slice(1);
  }
  // last resort: known-ATS domain words to skip
  if (/^(ats|app|myworkday|workday|notification|no-?reply)$/i.test(company)) company = '';

  // role from subject "for the Job Title" / "for X position"
  const BAD_ROLE_WORDS =
    /^(your|the|a|an|this|next|interview|application|schedule|complete|reminder|upcoming|start|about|with|for|and|to|of|in|on|at|please|click|join|video|phone|online|new|more|need|check|time|date|what|how|are|you)(\s+(interview|application|schedule|complete|reminder|upcoming|start|please|click|video|phone|online|more|need|check|what|how))?/i;
  const cleanRole = (s: string) => {
    let r = s.trim();
    if (BAD_ROLE_WORDS.test(r) || /^(schedule|complete|your|next|upcoming|start|it'?s|please|click|the|a|an)/i.test(r)) {
      // strip leading junk word by word
      const parts = r.split(/\s+/);
      while (parts.length && BAD_ROLE_WORDS.test(parts[0])) parts.shift();
      r = parts.join(' ');
    }
    if (r.length < 3 || r.length > 60) return '';
    if (/^(schedule|complete|your|next|upcoming|please|click|start|the|a|an|interview|application|status|time|action)$/i.test(r)) return '';
    return r;
  };
  const r1 = subject.match(/for\s+(?:the\s+)?([A-Za-z0-9&+.\-/ ]{3,55}?)(?:\s+position|\s+role|\s+at\s+|$)/i);
  if (r1 && !/(interview|application|job|position$)/i.test(r1[1])) role = cleanRole(r1[1]);
  if (!role) {
    const r2 = subject.match(/([A-Z][A-Za-z0-9&+.\-/ ]{3,55}?)\s+(?:Interview|Position|Role)/i);
    if (r2) role = cleanRole(r2[1]);
  }
  if (!role) {
    const r3 = body.match(/(?:for|about|regarding|on)\s+(?:the\s+)?([A-Z][A-Za-z0-9&+.\-/ ]{3,50}?)(?:\s+position|\s+role|\s+at|\.|,)/i);
    if (r3) role = cleanRole(r3[1]);
  }

  let location = '';
  const lc = (body + '\n' + subject).match(
    /(?:remote|fully remote|onsite|hybrid|in (?:person|office|person,?\s*)?([A-Z][A-Za-z .'-]{2,30}?)(?:,?\s*([A-Z]{2}))?)/i
  );
  if (lc) location = lc[0].trim().slice(0, 60);

  const links = Array.from(new Set((body.match(LINK_RE) || []).slice(0, 6)));

  let interviewDate: string | null = null;
  const dv = (body + '\n' + subject).match(/\b(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\.?\s+(\d{1,2})(?:st|nd|rd|th)?(?:,?\s+(\d{4}))?\b/i);
  if (dv) {
    const [, mon, day, yr] = dv;
    const year = yr ? Number(yr) : new Date().getFullYear();
    const md = new Date(`${mon} ${day}, ${year}`);
    if (!isNaN(md.getTime())) interviewDate = md.toISOString().slice(0, 10);
  }

  return {
    company: company.slice(0, 80),
    role: role.slice(0, 80),
    location: location.slice(0, 60),
    links,
    interviewDate,
    from: from.slice(0, 160),
    body: body.slice(0, 6000),
  };
}

async function upsertStaged(
  h: { from: string; subject: string; body: string; date?: string },
  messageId: string
): Promise<void> {
  const d = extractDetails(h);
  const kind = classifyKind(h.from || '', h.subject || '', h.body || '');
  await query(
    `insert into interviews
       (client_name, company, role, interview_at, status, source,
        email_id, email_subject, email_from, email_body, email_links, location,
        interview_at_parsed, kind)
     values ($1, $2, $3, $4, 'landed', 'imap', $5, $6, $7, $8, $9, $10, $11, $12)
     on conflict (email_id) do update set
       email_subject = excluded.email_subject,
       email_from    = coalesce(interviews.email_from, excluded.email_from),
       email_body    = coalesce(interviews.email_body, excluded.email_body),
       email_links   = coalesce(interviews.email_links, excluded.email_links),
       location      = coalesce(nullif(interviews.location, ''), excluded.location),
       interview_at  = coalesce(interviews.interview_at, excluded.interview_at),
       interview_at_parsed = interviews.interview_at_parsed or excluded.interview_at_parsed,
       kind          = coalesce(interviews.kind, excluded.kind)`,
    [
      null,
      d.company,
      d.role,
      d.interviewDate ? new Date(d.interviewDate) : null,
      messageId,
      (h.subject || '').slice(0, 300),
      d.from,
      d.body,
      d.links,
      d.location,
      !!d.interviewDate,
      kind,
    ]
  );
}

// Classify a staged email into a type bucket:
//   interview = real human interview invite/confirmation
//   ai_screen = automated AI/video/typed screening platform
//   confirm   = application/status confirmation, next-steps, reminders
//   junk      = job alerts, newsletters, content farms, spam blasts
const AI_SCREEN_DOMAINS = /(micro1|hireflix|anyoneai|sparkhire|fearless|gomokka|modernhire|tential|huzzle|milstafai|hiredscore|criteriacorp|sme\.careers|applyatscale|superinterviews|smartrecruiters)/i;
const JUNK_DOMAINS = /(jobright|experteer|dice|seamlessleads|outrider|pinpoint|ziprecruiter|indeed|linkedin|monster|harnham|wellfound)/i;
const ATS_CONFIRM_DOMAINS = /(myworkday|lever\.co|greenhouse|ashbyhq|bamboohr|icims|workable|rippling|dayforce|applytojob)/i;
const REAL_SIGNALS =
  /(interview (with|invitation|invites|scheduled|confirmed|update|request|coordination)|schedule your interview|phone interview|recruiter (call|interview|zoom)|zoom interview|hiring manager|1st round|first round|2nd round|technical interview|behavioral interview|interview confirmation|conversation with|time for your interview|next step in the interview|interview w\/|interview screening|interview for|invite you to interview|let's schedule|time to take the next step|we'd like to (meet|talk|speak|chat)|excited to (meet|speak|talk)|opportunity interview|immediate interview|f2f interview|interview availability)/i;
const AI_SCREEN_SIGNALS =
  /(complete your (ai[- ])?(interview|assessment)|ai-powered interview|recorded interview|one-way interview|asynchronous|interview platform|hireflix|micro1|sparkhire|fearless|tential|huzzle|milstafai|online interview|assessment link|typing test|hackerrank|coding challenge|screening interview|superinterviews)/i;
const CONFIRM_SIGNALS =
  /(application (received|status|update|confirmation)|next steps|wotc|tax credit|complete your profile|action required|before we move forward|candidate dashboard|we received your|thank you for (applying|your|applying to)|your application for|application is (in|being)|in consideration|questions (about|regarding)|survey|i9|onboarding|benefits|background check|equal opportunity)/i;
const JUNK_SIGNALS =
  /(job alert|jobs you might like|just posted|new (jobs|roles) (this week|matching)|newsletter|weekly digest|career (tips|advice)|interview (tips|questions|preparation|acceleration|prep)|prepare for any interview|how to (ace|pass|prepare)|masterclass|webinar|promote|sponsor|upgrade|top (jobs|roles)|10 (tips|ways|common)|salary (guide|report)|resume (tips|help)|common c# interview questions)/i;

export function classifyKind(from: string, subject: string, body: string): 'interview' | 'ai_screen' | 'confirm' | 'junk' {
  const hay = `${subject}\n${body.slice(0, 2500)}`;
  if (JUNK_DOMAINS.test(from) && !REAL_SIGNALS.test(subject)) return 'junk';
  if (JUNK_SIGNALS.test(hay)) return 'junk';
  if (REAL_SIGNALS.test(hay)) {
    if (AI_SCREEN_DOMAINS.test(from)) return 'ai_screen';
    return 'interview';
  }
  if (AI_SCREEN_DOMAINS.test(from) || AI_SCREEN_SIGNALS.test(hay)) return 'ai_screen';
  if (ATS_CONFIRM_DOMAINS.test(from) || CONFIRM_SIGNALS.test(hay)) return 'confirm';
  return 'interview';
}

export async function pollInterviews(
  maxMessages = 120
): Promise<{ scanned: number; staged: number; skipped: number }> {
  const mail = await imapConnect();
  let scanned = 0;
  let staged = 0;
  let skipped = 0;
  try {
    const msgs = await mail.searchRecent(maxMessages);
    for (const m of msgs) {
      const h = { from: m.from, subject: m.subject, body: m.body, date: m.date };
      if (!looksLikeInterview(h)) {
        skipped += 1;
        continue;
      }
      scanned += 1;
      if (!m.messageId) continue;
      await upsertStaged(h, m.messageId);
      staged += 1;
    }
  } finally {
    mail.logout().catch(() => {});
  }
  return { scanned, staged, skipped };
}

// Deep scan: SEARCH every interview-ish subject in the mailbox and stage all
// of them. Used once to bring the full history in; re-runs just dedupe.
export async function deepScanInterviews(): Promise<{
  hits: number;
  staged: number;
  skipped: number;
}> {
  const mail = await imapConnect();
  let hits = 0;
  let staged = 0;
  let skipped = 0;
  try {
    const keywords = [
      'interview',
      'Interview',
      'schedule a time',
      'Calendly',
      'calendly',
      'next steps',
      'conversation with',
      'screening call',
      'phone interview',
    ];
    // imap SEARCH per keyword (imapflow: one call, or — repeated — joins results)
    const seqs = new Set<number>();
    for (const kw of keywords) {
      const r = (await mail.searchSubject(kw)) as number[];
      for (const s of r) seqs.add(Number(s));
    }
    hits = seqs.size;
    for (const seq of Array.from(seqs).sort((a, b) => a - b)) {
      const m = await mail.fetchBySeq(seq);
      if (!m) continue;
      const h = { from: m.from, subject: m.subject, body: m.body, date: m.date };
      if (!looksLikeInterview(h)) {
        skipped += 1;
        continue;
      }
      if (!m.messageId) continue;
      await upsertStaged(h, m.messageId);
      staged += 1;
    }
  } finally {
    mail.logout().catch(() => {});
  }
  return { hits, staged, skipped };
}