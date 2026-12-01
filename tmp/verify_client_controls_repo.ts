// SCRATCH verification for client job controls repo methods (Task 2).
// Creates a scratch profile + client user + jobs, exercises every new method,
// asserts behavior, then cleans up ALL scratch rows. Never committed.
import { db } from '../db/repo';
import { query, one } from '../db/pool';
import { hashSync } from 'bcryptjs';
import { normalizeCompany } from '../lib/aiJobMatch';
import type { ClientDecisionAction } from '../lib/types';

const TS = Date.now();
const EMAIL = `ctrltest+${TS}@jobbidder.local`;
let profileId = '';
let userId = '';
const jobIds: string[] = [];
let pass = 0;
let fail = 0;

function ok(cond: boolean, label: string, extra = '') {
  if (cond) { pass++; console.log(`  PASS ${label}${extra ? ' — ' + extra : ''}`); }
  else { fail++; console.log(`  FAIL ${label}${extra ? ' — ' + extra : ''}`); }
}

async function main() {
  const profile = await db.createProfile({
    name: `CtrlTest ${TS}`,
    email: EMAIL,
    scrape_search_terms: ['software engineer'],
    scrape_location: 'Remote',
    base_resume_text: 'Data engineer with SQL, Python, dbt. Backend APIs in Go.',
  } as never);
  profileId = profile.id;
  console.log(`scratch profile: ${profileId}`);

  const user = await db.createUser({ email: EMAIL, role: 'client', full_name: 'Ctrl Test', password_hash: hashSync('testpass123', 10), profile_id: profileId });
  userId = user.id;
  console.log(`scratch client user: ${userId}`);

  const mk = (company: string, status: 'saved' | 'tailored' | 'applied', title: string) =>
    ({ profile_id: profileId, title, company, board: 'linkedin', url: `https://scratch.example/${TS}/${status}/${Math.random()}`, description: 'scratch', compensation_min: null, compensation_max: null, compensation_currency: 'USD', location: 'Remote', status, tailored_resume: null, tailored_resume_pdf_url: null, submitted_at: status === 'applied' ? new Date().toISOString() : null, proof_of_submission: null, notes: null, scrape_run_id: null, verified_remote: true, easy_apply: false } as never);

  const [saved1, saved2, tailored1, applied1] = await db.createJobs([
    mk('Acme Inc.', 'saved', 'Data Engineer'),
    mk('Beta LLC', 'saved', 'Backend Engineer'),
    mk('Gamma Corp', 'tailored', 'ML Engineer'),
    mk('Delta Ltd', 'applied', 'Data Analyst'),
  ] as never);
  jobIds.push(saved1.id, saved2.id, tailored1.id, applied1.id);
  console.log(`scratch jobs: ${jobIds.join(', ')}`);

  // --- listQueuedForClient ---
  const queued = await db.listQueuedForClient(profileId);
  ok(queued.length === 3 && queued.every((j) => ['saved', 'tailored'].includes(j.status)), 'listQueuedForClient returns saved+tailored', `got ${queued.length}`);

  // --- vetoJob ---
  const vetoed = await db.vetoJob(profileId, saved1.id, { note: 'client said no', decidedBy: userId });
  ok(vetoed?.client_vetoed_at != null && vetoed.vetoed === true, 'vetoJob sets client_vetoed_at', `vetoed=${vetoed?.vetoed}`);
  ok(!(await db.vetoJob(profileId, applied1.id)), 'vetoJob refuses applied rows (null)');
  ok(!(await db.vetoJob('00000000-0000-4000-8000-000000000000', saved2.id)), 'vetoJob refuses foreign profile (null)');

  // --- vetoed default exclusion ---
  const afterVeto = await db.listJobs({ profile_id: profileId, status: ['saved', 'tailored'] });
  ok(afterVeto.length === 2 && !afterVeto.some((j) => j.id === saved1.id), 'listJobs excludes vetoed by default', `got ${afterVeto.length}`);
  const withVeto = await db.listJobs({ profile_id: profileId, status: ['saved', 'tailored'], vetoed: true });
  ok(withVeto.some((j) => j.id === saved1.id && j.vetoed), 'listJobs vetoed:true includes vetoed rows');
  const slimWithVeto = await db.listJobsSlim({ profile_id: profileId, vetoed: true });
  ok(slimWithVeto.some((j) => j.id === saved1.id && j.client_vetoed_at), 'listJobsSlim exposes client_vetoed_at');

  // --- unvetoJob ---
  const restored = await db.unvetoJob(profileId, saved1.id, { decidedBy: userId });
  ok(restored?.client_vetoed_at == null && restored?.vetoed === false, 'unvetoJob clears flag');

  // --- removeJob: saved -> hard delete ---
  const remSaved = await db.removeJob(profileId, saved1.id, { decidedBy: userId });
  ok(remSaved.removed === true && remSaved.job === null, 'removeJob hard-deletes saved rows');
  ok((await db.getJob(saved1.id)) === null, 'saved row is really gone after removeJob');

  // --- removeJob: tailored -> soft veto ---
  const remTailored = await db.removeJob(profileId, tailored1.id, { decidedBy: userId });
  ok(remTailored.removed === true && remTailored.job?.client_vetoed_at != null, 'removeJob soft-vetoes tailored rows', `status stays ${remTailored.job?.status}`);
  ok((await db.getJob(tailored1.id))?.status === 'tailored', 'tailored row still exists (soft veto)');

  // --- removeJob: applied refused ---
  const remApplied = await db.removeJob(profileId, applied1.id, { decidedBy: userId });
  ok(remApplied.removed === false && remApplied.reason === 'not_removable', 'removeJob refuses applied rows', remApplied.reason ?? '');

  // --- blockCompany normalization (same as ENTERPRISE matcher) ---
  const b1 = await db.blockCompany(profileId, '  Acme Inc. ', { decidedBy: userId });
  ok(b1.normalized_company === 'acme' && b1.normalized_company === normalizeCompany(' Acme, Inc. '), 'blockCompany normalizes trailing space + Inc', `norm=${b1.normalized_company}`);
  const b2 = await db.blockCompany(profileId, 'ACME LLC', { decidedBy: userId });
  ok(b2.id === b1.id && b2.normalized_company === 'acme', 'blockCompany upserts same normalized company', 'same row id');
  const listed = await db.listBlockedCompanies(profileId);
  ok(listed.length === 1 && listed[0].normalized_company === 'acme', 'listBlockedCompanies returns deduped rows');

  // --- unblockCompany ---
  const unblocked = await db.unblockCompany(profileId, 'acme', { decidedBy: userId });
  ok(unblocked === true && (await db.listBlockedCompanies(profileId)).length === 0, 'unblockCompany removes row');

  // --- vetoQueuedByCompany sweep ---
  const [s3, s4] = await db.createJobs([mk('Zeta Works Ltd', 'saved', 'Data Engineer'), mk('zeta works ltd.', 'saved', 'Data Engineer 2')] as never);
  jobIds.push(s3.id, s4.id);
  const n = await db.vetoQueuedByCompany(profileId, '  Zeta Works, Ltd.  ', { decidedBy: userId });
  ok(n === 2, 'vetoQueuedByCompany vetoes queued rows of the company', `swept ${n}`);
  const z1 = await db.getJob(s3.id);
  const z2 = await db.getJob(s4.id);
  ok(z1?.client_vetoed_at != null && z2?.client_vetoed_at != null, 'sweep matches Ltd / punctuation / whitespace variants (matcher normalization)');

  // --- decisions audit ---
  const decisions = await db.listClientDecisions(profileId);
  const actions = decisions.map((d) => d.action);
  const have = (a: ClientDecisionAction) => actions.includes(a);
  ok(have('vetoed') && have('restored') && have('removed') && have('unblocked'), 'all four decision actions recorded', actions.join(','));
  ok(decisions[0].created_at >= decisions[decisions.length - 1].created_at, 'listClientDecisions newest-first');
  const vetoDecs = decisions.filter((d) => d.action === 'vetoed');
  ok(vetoDecs.some((d) => d.note?.includes('blocklist')), 'sweep records a veto decision with note');

  // --- history-delete guard still raises on applied rows ---
  let guardRaised = false;
  try {
    await query(`delete from jobs where id = $1::uuid`, [applied1.id]);
  } catch (e) {
    guardRaised = /Refusing to delete|protected/.test(String((e as Error).message));
  }
  ok(guardRaised, 'BEFORE DELETE trigger guard still raises on applied rows');
  ok((await db.getJob(applied1.id)) !== null, 'applied row survives the guard');

  console.log(`\nRESULT: ${pass} passed, ${fail} failed`);
  process.exitCode = fail ? 1 : 0;
}

main()
  .catch((e) => { console.error('SCRATCH ERROR:', e); process.exitCode = 1; })
  .finally(async () => {
    // Cleanup: everything created above, plus any leftovers.
    try {
      await query(`delete from client_blocked_companies where profile_id = $1`, [profileId]);
      await query(`delete from client_decisions where profile_id = $1`, [profileId]);
      await query(`SET jobbidder.allow_history_delete = '1'`);
      await query(`delete from jobs where profile_id = $1`, [profileId]);
      await query(`delete from users where id = $1`, [userId]);
      await query(`delete from profiles where id = $1`, [profileId]);
      console.log('cleanup done');
    } catch (e) {
      console.error('cleanup error:', String((e as Error).message).slice(0, 200));
    }
    const { pool } = await import('../db/pool');
    await pool().end();
  });