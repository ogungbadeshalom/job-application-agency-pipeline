// SCRATCH: verify filterJobsByResume consults the client blocklist (Task 2).
import { db } from '../db/repo';
import { filterJobsByResume } from '../lib/aiJobMatch';
import { query } from '../db/pool';
import { hashSync } from 'bcryptjs';

const TS = Date.now();
let profileId = '';

async function main() {
  const profile = await db.createProfile({ name: `FitTest ${TS}`, email: `fit+${TS}@jobbidder.local`, scrape_search_terms: ['data engineer'], base_resume_text: 'Data engineer. SQL, Python, dbt, Spark, Snowflake.' } as never);
  profileId = profile.id;
  const user = await db.createUser({ email: `fit+${TS}@jobbidder.local`, role: 'client', full_name: 'Fit Test', password_hash: hashSync('x', 4), profile_id: profileId });
  await db.blockCompany(profileId, 'Blockcorp Inc.', { decidedBy: user.id });

  const resume = 'Data engineer with SQL, Python, dbt, Spark, Snowflake, BigQuery, pipelines, ETL.';
  const jobs = [
    { title: 'Data Engineer', company: 'Blockcorp Inc.', site: 'test', job_url: 'https://a.example/1', description: 'remote', interval_amount: null, currency: 'USD', location: 'Remote', date_posted: null },
    { title: 'Data Engineer', company: '  Blockcorp, LLC.  ', site: 'test', job_url: 'https://a.example/2', description: 'remote', interval_amount: null, currency: 'USD', location: 'Remote', date_posted: null },
    { title: 'Data Engineer', company: 'Goodcorp Ltd', site: 'test', job_url: 'https://a.example/3', description: 'remote', interval_amount: null, currency: 'USD', location: 'Remote', date_posted: null },
    { title: 'Data Engineer', company: 'Google', site: 'test', job_url: 'https://a.example/4', description: 'remote', interval_amount: null, currency: 'USD', location: 'Remote', date_posted: null },
  ];

  const kept = await filterJobsByResume(jobs as never, resume, { profileId });
  const titles = kept.map((j) => j.company);
  console.log('kept:', JSON.stringify(titles));
  const okBlocked = !titles.some((c) => /blockcorp/i.test(String(c)));
  const okVariant = !titles.some((c) => /Blockcorp, LLC/i.test(String(c)));
  const okGood = titles.some((c) => /goodcorp/i.test(String(c)));
  const okEnterprise = !titles.some((c) => /google/i.test(String(c)));
  console.log(`blocked exact: ${okBlocked} | blocked variant: ${okVariant} | good kept: ${okGood} | enterprise dropped: ${okEnterprise}`);
  if (!(okBlocked && okVariant && okGood && okEnterprise)) process.exitCode = 1;

  // Same check via the stateless helper (what bid_bulk_refill uses).
  const { isCompanyBlocked } = await import('../lib/aiJobMatch');
  const set = new Set(['blockcorp', 'goodcorp']);
  console.log(`isCompanyBlocked helpers -> 'Blockcorp Inc.'=${isCompanyBlocked('Blockcorp Inc.', set)}, ' goodcorp ltd '=${isCompanyBlocked(' goodcorp ltd ', set)}, 'Other'=${isCompanyBlocked('Other', set)}`);
}

main().catch((e) => { console.error('ERR', e); process.exitCode = 1; })
  .finally(async () => {
    try {
      await query(`delete from client_blocked_companies where profile_id = $1`, [profileId]);
      await query(`delete from client_decisions where profile_id = $1`, [profileId]);
      await query(`delete from users where email like 'fit+%'`);
      await query(`delete from profiles where id = $1`, [profileId]);
    } catch { /* best-effort */ }
    const { pool } = await import('../db/pool');
    await pool().end();
  });