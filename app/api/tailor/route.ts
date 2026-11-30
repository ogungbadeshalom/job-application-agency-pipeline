import { NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { getSession } from '@/lib/auth';
import { callAI, RESUME_TAILOR_SYSTEM, RESUME_ATS_GATE_SYSTEM } from '@/lib/ai';
import { parseAtsScore, fixableMissingSkills } from '@/lib/ats';
import { enforceExperienceVariation } from '@/lib/resume-variation';
import { renderResumePdf, type ResumeData, type ResumePreset } from '@/lib/resume-pdf';
import type { AtsScore } from '@/lib/types';
import { newStoragePath, writeStorage } from '@/lib/storage';
import { isUuid } from '@/lib/validate';

// POST /api/tailor  { jobId }
// Worker/admin: tailor the client's base resume to the job's JD. The AI returns
// structured JSON which we render into a properly-formatted PDF (and also store
// the plain-text resume for editing), then surface a download URL.
export async function POST(req: Request) {
  const session = await getSession();
  if (!session || !['admin', 'worker'].includes(session.user.role)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const { jobId } = await req.json().catch(() => ({} as { jobId?: string }));
  if (!isUuid(jobId)) {
    return NextResponse.json({ error: 'jobId must be a valid uuid' }, { status: 400 });
  }

  const job = await db.getJob(jobId);
  if (!job) return NextResponse.json({ error: 'Job not found' }, { status: 404 });

  if (session.user.role === 'worker') {
    if (!(await db.workerHasClient(session.user.id, job.profile_id))) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    }
  }

  const profile = await db.getProfile(job.profile_id);
  if (!profile?.base_resume_text) {
    return NextResponse.json(
      { error: 'No base resume uploaded for this client.' },
      { status: 400 }
    );
  }
  // A tailor run makes 2-4 sequential AI calls and routinely takes 60-180s —
  // longer than Cloudflare's ~100s origin timeout. Doing that inline made the
  // button fail with a 524 while the work actually completed. So POST only
  // STARTS the run and returns immediately; the UI polls GET /api/tailor.
  //
  // Guard against a second run while one is in flight. A run older than
  // STALE_MS is treated as dead (the process died mid-tailor, or pm2 restarted)
  // so the job can never be wedged in "generating" forever.
  const STALE_MS = 15 * 60 * 1000;
  if (job.tailor_status) {
    const age = Date.now() - new Date(job.updated_at).getTime();
    if (age < STALE_MS) {
      return NextResponse.json(
        { started: false, tailor_status: job.tailor_status },
        { status: 202 }
      );
    }
  }

  await db.updateJob(jobId, { tailor_status: 'generating', tailor_error: null });
  // Fire-and-forget: the Node server is long-lived (next start under pm2), so
  // the promise keeps running after the response is flushed.
  void runTailor(jobId).catch(async (e) => {
    const msg = e instanceof Error ? e.message : String(e);
    console.error('[tailor] run failed:', msg);
    await db.updateJob(jobId, { tailor_status: null, tailor_error: msg }).catch(() => {});
  });

  return NextResponse.json({ started: true, tailor_status: 'generating' }, { status: 202 });
}

// GET /api/tailor?jobId=… — poll a run's live state (stage, error, result).
export async function GET(req: Request) {
  const session = await getSession();
  if (!session || !['admin', 'worker'].includes(session.user.role)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  const jobId = new URL(req.url).searchParams.get('jobId');
  if (!isUuid(jobId)) {
    return NextResponse.json({ error: 'jobId must be a valid uuid' }, { status: 400 });
  }
  const job = await db.getJob(jobId);
  if (!job) return NextResponse.json({ error: 'Job not found' }, { status: 404 });

  if (session.user.role === 'worker') {
    if (!(await db.workerHasClient(session.user.id, job.profile_id))) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    }
  }

  // A stale in-flight run is dead — report it as such instead of hanging the UI.
  let status = job.tailor_status ?? null;
  let error = job.tailor_error ?? null;
  if (status) {
    const age = Date.now() - new Date(job.updated_at).getTime();
    if (age > 15 * 60 * 1000) {
      status = null;
      error = 'Tailoring timed out. Please try again.';
    }
  }

  return NextResponse.json({
    tailor_status: status,
    tailor_error: error,
    done: !status,
    tailored_resume: job.tailored_resume,
    tailored_resume_pdf_url: job.tailored_resume_pdf_url,
    ats_score: job.ats_score ?? null,
  });
}

// The actual tailor work. Runs detached from the HTTP request.
async function runTailor(jobId: string): Promise<void> {
  const job = await db.getJob(jobId);
  if (!job) throw new Error('Job not found');
  const profile = await db.getProfile(job.profile_id);
  if (!profile?.base_resume_text) throw new Error('No base resume uploaded for this client.');

  // Live-tailor: surface the current stage to the client so they can watch the
  // resume being written against the JD in real time. Cleared when the run ends.
  const stage = (s: string | null) =>
    db.updateJob(jobId, { tailor_status: s }).catch(() => {});
  // Build the prompt. The BASE RESUME is the critical input — it must not be
  // truncated or the model will drop/invent employers. So the JD is clipped if
  // needed, but the resume is always sent whole. (The AI call has retries, so a
  // slightly larger payload is acceptable; a truncated resume causes HALLUCINATED
  // company names — far worse.)
  function cap(s: string, n: number): string {
    return s && s.length > n ? s.slice(0, n) + '\n…' : s;
  }
  const jdInline = cap(job.description || '(no description available)', 4000);
  // If the Resume Lab has structured content (incl. per-experience bullet
  // counts), inject it as the authoritative source + tell the AI the exact
  // bullet count required for each experience entry (in order).
  const structured = profile.resume_data;
  let structuredBlock = '';
  let bulletRuleBlock = '';
  if (structured && structured.experience && structured.experience.length) {
    structuredBlock = [
      'STRUCTURED RESUME (user-edited content — use this as authoritative):',
      `Title: ${structured.contact?.title || ''}`,
      `Summary: ${structured.summary || ''}`,
    ].join('\n');
    if (structured.experience.length > 0) {
      structuredBlock += '\nExperience (keep these companies/roles; order matters):';
      structured.experience.forEach((e, i) => {
        structuredBlock += `\n  ${i + 1}. ${e.role || ''} @ ${e.company || ''} (${e.dates || ''})`;
      });
    }
    if (structured.education && structured.education.length > 0) {
      structuredBlock += '\nEducation:';
      structured.education.forEach((e) => {
        structuredBlock += `\n  - ${e.degree || ''}${e.school ? ` @ ${e.school}` : ''}${e.dates ? ` (${e.dates})` : ''}`;
      });
    }
    if (structured.certifications && structured.certifications.length > 0) {
      structuredBlock += '\nCertifications:';
      structured.certifications.forEach((cr) => {
        structuredBlock += `\n  - ${cr.name || ''}${cr.issuer ? ` (${cr.issuer})` : ''}`;
      });
    }
    // Bullet-point counts per experience entry, in order.
    const counts = structured.experience.map((e) => Math.max(0, Math.min(10, e.bullets?.length ?? 0)));
    bulletRuleBlock =
      'BULLET-POINT REQUIREMENT (STRICT — must comply exactly): ' +
      counts.map((n, i) => `experience #${i + 1} must have exactly ${n} bullet points`).join('; ') +
      '. Do not add or drop bullets beyond this count for each entry.';
  }
  const user = [
    'JOB DESCRIPTION:',
    jdInline,
    '',
    'TITLE:', job.title,
    '',
    'BASE RESUME:',
    profile.base_resume_text,
    '',
    structuredBlock,
    '',
    bulletRuleBlock,
  ].filter((l) => l.trim() !== '').join('\n');

  let raw: string;
  try {
    // 3000 tokens is NOT enough for the full ResumeData JSON on a long base
    // resume: the model hits finish_reason='length' mid-object, the brace
    // matcher returns "unbalanced braces", and the worker sees a 502 despite a
    // perfectly good (if truncated) generation. Measured on Andrew's longest
    // posting: maxTokens 3000 → truncated ~1-in-3 attempts; 6000 → finish=stop
    // with ~2480-2780 completion tokens every try. Same class as the ats-scan
    // maxTokens bug. Keep the retry ladder so a malformed response still heals.
    try {
      raw = await callAI(RESUME_TAILOR_SYSTEM, user, { maxTokens: 6000, temperature: 0.4 });
    } catch {
      raw = await callAI(RESUME_TAILOR_SYSTEM, user, { maxTokens: 6000, temperature: 0.4 });
    }
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    await stage(null);
    throw new Error(`AI call failed: ${msg}`);
  }
  if (!raw || !raw.trim()) {
    await stage(null);
    throw new Error('AI returned an empty resume.');
  }

  // Parse the model output. If the JSON is malformed (classically: the model
  // hit max_tokens mid-object, so no balanced `{...}` exists) retry ONCE — the
  // same job frequently parses cleanly on the next sample even at the same
  // maxTokens. This is the worker-facing half of the maxTokens fix above.
  let data: ResumeData;
  try {
    data = parseResumeJson(raw);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    try {
      const raw2 = await callAI(RESUME_TAILOR_SYSTEM, user, { maxTokens: 6000, temperature: 0.3 });
      data = parseResumeJson(raw2);
    } catch (e2) {
      const msg2 = e2 instanceof Error ? e2.message : String(e2);
      await stage(null);
      throw new Error(`AI returned invalid JSON: ${msg2 || msg}`);
    }
  }

  // ATS-informed quality pass (Oct 26): score the tailored output like a real
  // ATS; below the interview-credible threshold, regenerate ONCE with the
  // concrete gap feedback injected and keep the better-scoring version. This
  // closes the "relevant requirements missing / content too close to base"
  // complaint class. Entirely fail-open — never break tailoring.
  await stage('ats-scoring');
  let atsFeedback: unknown = null;
  let atsScoreFinal: number | null = null;
  try {
    const scoreResumeText = (d: ResumeData) =>
      [
        'JOB DESCRIPTION:', cap(job.description || '(no description available)', 4000), '',
        'TITLE:', job.title, '', 'RESUME:', buildResumeText(d),
      ].join('\n');
    const score1 = parseAtsScore(await callAI(RESUME_ATS_GATE_SYSTEM, scoreResumeText(data), { maxTokens: 800, temperature: 0.1 }));
    atsScoreFinal = score1.overallScore;
    atsFeedback = score1;
    const fixable = fixableMissingSkills(score1.missingSkills ?? [], profile.base_resume_text);
    if (score1.overallScore < 70 && fixable.length > 0) {
      await stage('improving');
      const gaps = fixable.slice(0, 12).join(', ') || 'keyword coverage and requirement evidence';
      const fixUser = user + '\n\nIMPROVEMENT DIRECTIVE: a previous tailored version of this resume scored ' +
        score1.overallScore + '/100 on a strict ATS scan. Regenerate, fixing these concrete gaps: ' + gaps +
        '. Cover every hard requirement the JD lists using ONLY the candidate\u2019s real experience, reworded to the job\u2019s exact terminology. All other rules unchanged.';
      try {
        const raw3 = await callAI(RESUME_TAILOR_SYSTEM, fixUser, { maxTokens: 6000, temperature: 0.5 });
        let data3 = parseResumeJson(raw3);
        // Re-apply bullet-count enforcement so a regen can't drift from the editor.
        if (profile.resume_data?.experience?.length) {
          try { data3 = enforceBulletCounts(data3, profile.resume_data.experience); } catch { /* keep */ }
        }
        const score2 = parseAtsScore(await callAI(RESUME_ATS_GATE_SYSTEM, scoreResumeText(data3), { maxTokens: 800, temperature: 0.1 }));
        atsScoreFinal = score2.overallScore;
        atsFeedback = score2;
        if (score2.overallScore > score1.overallScore) data = data3; // keep the better resume
      } catch (e3) {
        console.warn('[tailor] ATS regen pass skipped:', (e3 as Error).message);
      }
    }
  } catch (e) {
    console.warn('[tailor] ATS quality pass skipped:', (e as Error).message);
  }

  // Enforce the Resume Lab's configured bullet counts on the AI output, so a
  // tailored PDF reflects the editor (e.g. 9/8/5 bullets per experience entry).
  // Matches by company name (case-insensitive) since the model may reorder.
  if (profile.resume_data?.experience?.length) {
    try {
      data = enforceBulletCounts(data, profile.resume_data.experience);
    } catch (e) {
      // Non-fatal: if enforcement fails, keep the AI output rather than erroring.
      console.warn('[tailor] bullet-count enforcement skipped:', (e as Error).message);
    }
  }

  // EXPERIENCE VARIATION ENFORCEMENT: every resume must carry freshly-worded
  // experience bullets — no verbatim bullet reuse across this client's other
  // tailored resumes. Regenerates once (temperature 0.7) when >20% duplicate.
  try {
    const v = await enforceExperienceVariation(data, {
      profileId: profile.id,
      jobId,
      userPrompt: user,
      maxTokens: 6000,
    });
    if (v.regenerated) {
      data = v.data;
      // The regenerated resume must still honor the Resume Lab bullet counts.
      if (profile.resume_data?.experience?.length) {
        try { data = enforceBulletCounts(data, profile.resume_data.experience); } catch { /* keep */ }
      }
      console.log(`[tailor] variation regen: dup ${v.dupRateBefore.toFixed(2)} -> ${v.dupRateAfter.toFixed(2)}`);
    }
  } catch (e) {
    console.warn('[tailor] variation enforcement skipped:', (e as Error).message);
  }

  // Contact line is built from the client's REAL contact data — never the
  // AI-echoed LinkedIn URL. The RESUME's own email wins over the login email:
  // profiles.email is the account the client signs in with (which may be a
  // personal Gmail), while resume_data.contact.email is the address that must
  // appear on the generated resume.
  {
    const realContact = [
      profile.resume_data?.contact?.email || profile.email,
      profile.resume_data?.contact?.phone,
      profile.resume_data?.contact?.location,
    ]
      .filter(Boolean)
      .join(' · ');
    if (realContact) data.contact = realContact;
  }

  // Render + persist the PDF for download, honoring the client's design preset.
  await stage('finalizing');
  let pdfUrl: string | null = null;
  try {
    const preset = (profile.resume_design || 'classic') as ResumePreset;
    const buf = await renderResumePdf(data, preset);
    const rel = newStoragePath('tailored', 'pdf');
    await writeStorage(rel, buf);
    pdfUrl = rel;
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    await stage(null);
    throw new Error(`PDF render failed: ${msg}`);
  }

  const resumeText = buildResumeText(data);
  // Re-tailoring must never demote a job that has already progressed:
  // 'applied' stays 'applied' (only saved/skipped jobs become 'tailored').
  const statusPatch =
    !job.status || job.status === 'saved' || job.status === 'skipped'
      ? { status: 'tailored' as const }
      : {};
  await db.updateJob(jobId, {
    tailored_resume: resumeText,
    tailored_resume_pdf_url: pdfUrl,
    tailor_status: null,
    tailor_error: null,
    ...(atsScoreFinal != null ? { ats_score: atsScoreFinal } : {}),
    ...(atsFeedback != null ? { ats_feedback: JSON.stringify(atsFeedback) as unknown as AtsScore } : {}),
    ...statusPatch,
  });
}

// --- helpers ---------------------------------------------------------------

function buildResumeText(d: ResumeData): string {
  const lines: string[] = [d.name, d.title, d.contact, '', 'SUMMARY', ...d.summary, 'EXPERIENCE'];
  for (const e of d.experience) {
    lines.push(`${e.role} - ${e.company} (${e.dates})`);
    lines.push(...e.bullets.map((b) => `- ${b}`));
  }
  if (d.education && d.education.length) {
    lines.push('EDUCATION');
    for (const e of d.education) lines.push(`${e.degree} - ${e.school} (${e.dates})${e.detail ? ` - ${e.detail}` : ''}`);
  }
  if (d.certifications && d.certifications.length) {
    lines.push('CERTIFICATIONS');
    for (const c of d.certifications) lines.push(`${c.name}${c.issuer ? ` - ${c.issuer}` : ''}${c.year ? ` (${c.year})` : ''}`);
  }
  lines.push('SKILLS', ...d.skills);
  return lines.join('\n');
}

// Extract the first valid JSON object from the model's raw output.
function parseResumeJson(raw: string): ResumeData {
  let text = raw.trim();
  const fence = text.match(/```(?:json)?\s*([\s\S]*?)```/);
  if (fence) text = fence[1].trim();

  const start = text.indexOf('{');
  if (start === -1) throw new Error('no object found');
  let depth = 0, inStr = false, esc = false, end = -1;
  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (esc) { esc = false; continue; }
    if (ch === '\\') { esc = true; continue; }
    if (ch === '"') inStr = !inStr;
    if (!inStr) {
      if (ch === '{') depth++;
      else if (ch === '}') { depth--; if (depth === 0) { end = i + 1; break; } }
    }
  }
  if (end === -1) throw new Error('unbalanced braces');

  const obj = JSON.parse(text.slice(start, end));
  const toArr = (v: unknown): string[] =>
    Array.isArray(v) ? v.map((x) => String(x || '').trim()).filter(Boolean) : [];

  const data: ResumeData = {
    name: String(obj.name || '').trim(),
    title: String(obj.title || '').trim(),
    contact: String(obj.contact || '').trim(),
    summary: toArr(obj.summary),
    experience: Array.isArray(obj.experience)
      ? obj.experience
          .map((e: any) => ({
            role: String(e?.role || '').trim(),
            company: String(e?.company || '').trim(),
            dates: String(e?.dates || '').trim(),
            bullets: toArr(e?.bullets),
          }))
          .filter((r: any) => r.company || r.role)
      : [],
    education: Array.isArray(obj.education)
      ? obj.education
          .map((e: any) => ({
            school: String(e?.school || '').trim(),
            degree: String(e?.degree || '').trim(),
            dates: String(e?.dates || '').trim(),
            detail: String(e?.detail || '').trim(),
          }))
          .filter((r: any) => r.school || r.degree)
      : [],
    certifications: Array.isArray(obj.certifications)
      ? obj.certifications
          .map((c: any) => ({
            name: String(c?.name || '').trim(),
            issuer: String(c?.issuer || '').trim(),
            year: String(c?.year || '').trim(),
          }))
          .filter((r: any) => r.name)
      : [],
    skills: toArr(obj.skills),
  };
  if (!data.name && data.experience.length === 0) throw new Error('missing name/experience');
  return data;
}

// Force each AI-tailored experience entry to carry the exact bullet-point count
// configured in the Resume Lab (profiles.resume_data.experience[].bullets.length).
// Companies/roles are matched case-insensitively because the model may reorder
// or relabel entries; entries that can't be matched keep their current bullets.
function enforceBulletCounts(
  data: ResumeData,
  configured: { role?: string; company?: string; bullets?: string[] }[]
): ResumeData {
  // Normalize a company/role string for fuzzy matching.
  const norm = (s?: string) =>
    (s || '').toLowerCase().replace(/[^a-z0-9]/g, '').trim();
  const desiredByCompany = new Map<string, number>();
  for (const c of configured) {
    if (!c.bullets) continue;
    const key = norm(c.company) || norm(c.role);
    if (key) desiredByCompany.set(key, c.bullets.length);
  }

  const experience = data.experience.map((e) => {
    const key = norm(e.company) || norm(e.role);
    const desired = desiredByCompany.get(key);
    if (!desired || desired <= 0) return e; // no config for this entry — leave it
    const bullets = e.bullets || [];
    // Build exactly `desired` bullets: reuse existing text up to that count,
    // pad with blanks if the model gave fewer, drop extras if it gave more.
    const enforced = Array.from({ length: desired }, (_, k) => bullets[k] ?? '').filter((b) => b.trim() !== '');
    // If we trimmed blanks and dropped below desired, pad with a placeholder so
    // the count is exact and the editor can fill the blanks.
    while (enforced.length < desired) enforced.push('');
    return { ...e, bullets: enforced };
  });

  return { ...data, experience };
}