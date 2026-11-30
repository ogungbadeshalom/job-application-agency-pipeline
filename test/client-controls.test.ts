// Client job-controls backend tests: repo methods + normalization consistency.
//
// Run: npm test   (tsx --test test/client-controls.test.ts)
//
// These tests hit a real Postgres (DATABASE_URL from .env.local, same as the
// app). Every run creates a scratch profile/user/jobs, exercises the methods,
// and cleans up after itself (including on failure). The history-delete guard
// (migration 015) is asserted at the DB level: a bare DELETE on an applied row
// must keep raising.
import test from 'node:test';
import assert from 'node:assert/strict';
import { hashSync } from 'bcryptjs';
import { db } from '../db/repo';
import { query } from '../db/pool';
import { normalizeCompany } from '../lib/aiJobMatch';

const TS = Date.now();
const EMAIL = `ctrltest+${TS}@jobbidder.local`;
let profileId = '';
let userId = '';
const jobIds: string[] = [];

const mk = (company: string, status: 'saved' | 'tailored' | 'applied', title: string) =>
  ({
    profile_id: profileId,
    title,
    company,
    board: 'linkedin',
    url: `https://scratch.example/${TS}/${status}/${Math.random()}`,
    description: 'scratch',
    compensation_min: null,
    compensation_max: null,
    compensation_currency: 'USD',
    location: 'Remote',
    status,
    tailored_resume: null,
    tailored_resume_pdf_url: null,
    submitted_at: status === 'applied' ? new Date().toISOString() : null,
    proof_of_submission: null,
    notes: null,
    scrape_run_id: null,
    verified_remote: true,
    easy_apply: false,
  }) as Parameters<typeof db.createJobs>[0][number];

test('client job controls', async (t) => {
  const profile = await db.createProfile({
    name: `CtrlTest ${TS}`,
    email: EMAIL,
    scrape_search_terms: ['software engineer'],
    scrape_location: 'Remote',
    base_resume_text: 'Data engineer with SQL, Python, dbt. Backend APIs in Go.',
  } as never);
  profileId = profile.id;
  const user = await db.createUser({
    email: EMAIL,
    role: 'client',
    full_name: 'Ctrl Test',
    password_hash: hashSync('testpass123', 10),
    profile_id: profileId,
  });
  userId = user.id;

  await t.test('listQueuedForClient returns saved+tailored only', async () => {
    const [saved1, saved2, tailored1, applied1] = await db.createJobs([
      mk('Acme Inc.', 'saved', 'Data Engineer'),
      mk('Beta LLC', 'saved', 'Backend Engineer'),
      mk('Gamma Corp', 'tailored', 'ML Engineer'),
      mk('Delta Ltd', 'applied', 'Data Analyst'),
    ]);
    jobIds.push(saved1.id, saved2.id, tailored1.id, applied1.id);
    const queued = await db.listQueuedForClient(profileId);
    assert.equal(queued.length, 3);
    assert.ok(queued.every((j) => ['saved', 'tailored'].includes(j.status)));
  });

  await t.test('vetoJob sets flag, refuses applied/foreign rows', async () => {
    const queued = await db.listQueuedForClient(profileId);
    const acme = queued.find((j) => j.company === 'Acme Inc.')!;
    const applied = (await db.listJobs({ profile_id: profileId, status: 'applied' }))[0];
    const vetoed = await db.vetoJob(profileId, acme.id, { note: 'client said no', decidedBy: userId });
    assert.ok(vetoed?.client_vetoed_at != null && vetoed.vetoed === true);
    assert.equal(await db.vetoJob(profileId, applied.id), null, 'applied rows cannot be vetoed');
    assert.equal(
      await db.vetoJob('00000000-0000-4000-8000-000000000000', acme.id),
      null,
      'foreign profile cannot veto'
    );
  });

  await t.test('vetoed rows are excluded by default, included with vetoed:true', async () => {
    const vetoed = (await db.listJobs({ profile_id: profileId, status: 'saved', vetoed: true })).find(
      (j) => j.vetoed
    )!;
    assert.ok(vetoed, 'a vetoed saved row exists');
    const hidden = await db.listJobs({ profile_id: profileId, status: ['saved', 'tailored'] });
    assert.ok(!hidden.some((j) => j.id === vetoed.id));
    const shown = await db.listJobs({ profile_id: profileId, status: ['saved', 'tailored'], vetoed: true });
    assert.ok(shown.some((j) => j.id === vetoed.id && j.vetoed));
    const slim = await db.listJobsSlim({ profile_id: profileId, vetoed: true });
    assert.ok(slim.some((j) => j.id === vetoed.id && j.client_vetoed_at));
  });

  await t.test('unvetoJob restores', async () => {
    const vetoed = (await db.listJobs({ profile_id: profileId, status: ['saved', 'tailored'], vetoed: true })).find(
      (j) => j.company === 'Acme Inc.'
    )!;
    const restored = await db.unvetoJob(profileId, vetoed.id, { decidedBy: userId });
    assert.equal(restored?.client_vetoed_at, null);
    assert.equal(restored?.vetoed, false);
  });

  await t.test('removeJob: saved -> hard delete, tailored -> soft veto, applied refused', async () => {
    const q = await db.listQueuedForClient(profileId);
    const saved = q.find((j) => j.status === 'saved')!;
    const tailored = q.find((j) => j.status === 'tailored')!;
    const applied = (await db.listJobs({ profile_id: profileId, status: 'applied' }))[0];

    const remSaved = await db.removeJob(profileId, saved.id, { decidedBy: userId });
    assert.equal(remSaved.removed, true);
    assert.equal(remSaved.job, null);
    assert.equal(await db.getJob(saved.id), null, 'saved row hard-deleted');

    const remTailored = await db.removeJob(profileId, tailored.id, { decidedBy: userId });
    assert.equal(remTailored.removed, true);
    assert.ok(remTailored.job?.client_vetoed_at != null, 'tailored row soft-vetoed');
    assert.equal((await db.getJob(tailored.id))?.status, 'tailored', 'tailored row still exists');

    const remApplied = await db.removeJob(profileId, applied.id, { decidedBy: userId });
    assert.equal(remApplied.removed, false);
    assert.equal(remApplied.reason, 'not_removable');
  });

  await t.test('blockCompany normalizes like the ENTERPRISE matcher + upserts', async () => {
    const b1 = await db.blockCompany(profileId, '  Acme Inc. ', { decidedBy: userId });
    assert.equal(b1.normalized_company, 'acme');
    assert.equal(b1.normalized_company, normalizeCompany(' Acme, Inc. '));
    const b2 = await db.blockCompany(profileId, 'ACME LLC', { decidedBy: userId });
    assert.equal(b2.id, b1.id, 'same normalized company upserts');
    const listed = await db.listBlockedCompanies(profileId);
    assert.equal(listed.length, 1);
    assert.equal(listed[0].normalized_company, 'acme');
  });

  await t.test('unblockCompany removes the row', async () => {
    assert.equal(await db.unblockCompany(profileId, 'acme', { decidedBy: userId }), true);
    assert.equal((await db.listBlockedCompanies(profileId)).length, 0);
  });

  await t.test('vetoQueuedByCompany sweep matches normalization variants', async () => {
    const [s3, s4] = await db.createJobs([
      mk('Zeta Works Ltd', 'saved', 'Data Engineer'),
      mk('zeta works ltd.', 'saved', 'Data Engineer 2'),
    ]);
    jobIds.push(s3.id, s4.id);
    const n = await db.vetoQueuedByCompany(profileId, '  Zeta Works, Ltd.  ', { decidedBy: userId });
    assert.equal(n, 2);
    assert.ok((await db.getJob(s3.id))?.client_vetoed_at != null);
    assert.ok((await db.getJob(s4.id))?.client_vetoed_at != null);
  });

  await t.test('decision audit records all four actions, newest first', async () => {
    const decisions = await db.listClientDecisions(profileId);
    const actions = new Set(decisions.map((d) => d.action));
    assert.ok(actions.has('vetoed') && actions.has('restored') && actions.has('removed') && actions.has('unblocked'));
    for (let i = 1; i < decisions.length; i++) {
      assert.ok(decisions[i - 1].created_at >= decisions[i].created_at);
    }
    assert.ok(decisions.some((d) => d.action === 'vetoed' && d.note?.includes('blocklist')));
  });

  await t.test('history-delete guard still raises on applied rows', async () => {
    const applied = (await db.listJobs({ profile_id: profileId, status: 'applied' }))[0];
    await assert.rejects(
      async () => {
        await query(`delete from jobs where id = $1::uuid`, [applied.id]);
      },
      /Refusing to delete|protected/,
      'applied-row delete must raise the 015 guard'
    );
    assert.ok((await db.getJob(applied.id)) !== null);
  });
});

// Cleanup: everything created above, plus any leftovers from a failed run.
test.after(async () => {
  try {
    if (profileId) {
      await query(`delete from client_blocked_companies where profile_id = $1`, [profileId]);
      await query(`delete from client_decisions where profile_id = $1`, [profileId]);
      await query(`SET jobbidder.allow_history_delete = '1'`);
      await query(`delete from jobs where profile_id = $1`, [profileId]);
    }
    if (userId) await query(`delete from users where id = $1`, [userId]);
    if (profileId) await query(`delete from profiles where id = $1`, [profileId]);
    const { pool } = await import('../db/pool');
    await pool().end();
    console.log('client-controls test cleanup done');
  } catch (e) {
    console.error('client-controls test cleanup error:', String((e as Error).message).slice(0, 200));
  }
});