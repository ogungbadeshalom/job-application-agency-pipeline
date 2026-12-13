// scripts/rederive.ts — re-derive company/role columns from stored email fields.
// Pure DB update pass, no IMAP. Run after extractor improvements.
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

async function main() {
  loadEnv();
  const { query } = await import('../db/pool');
  const { extractDetails } = await import('../lib/imapInterviews');
  const r = await query(
    `select id, email_subject, email_from, email_body, company from interviews
      where source = 'imap' order by id`
  );
  let updated = 0;
  for (const row of r.rows) {
    const d = extractDetails({
      from: row.email_from || '',
      subject: row.email_subject || '',
      body: row.email_body || '',
    });
    if (!d.company && !d.role) continue;
    await query(
      `update interviews set company = $2, role = $3 where id = $1`,
      [row.id, d.company, d.role]
    );
    updated += 1;
  }
  console.log(`re-derived ${updated}/${r.rows.length} rows`);
  process.exit(0);
}

main().catch((e) => {
  console.error('ERR:', String(e?.message || e).slice(0, 500));
  process.exit(1);
});