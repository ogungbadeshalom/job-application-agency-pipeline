// scripts/backfill_dates.ts — fetch the real send date (envelope Date header)
// for every staged interview email and store it in email_date.
import * as fs from 'fs';
import { ImapFlow } from 'imapflow';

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
  const client = new ImapFlow({
    host: process.env.IMAP_HOST || 'imap.gmail.com',
    port: Number(process.env.IMAP_PORT || 993),
    secure: true,
    auth: { user: process.env.IMAP_USER || '', pass: process.env.IMAP_APP_PASSWORD || '' },
    logger: false,
  });
  await client.connect();
  await client.mailboxOpen('INBOX');
  const lock = await client.getMailboxLock('INBOX');
  try {
    const r = await query(
      `select id, email_id from interviews where source='imap' and email_id is not null and email_date is null`
    );
    console.log('rows to backfill:', r.rows.length);
    let done = 0;
    let miss = 0;
    for (const row of r.rows) {
      // Gmail X-GM-MSGID search (imapflow maps emailId -> X-GM-MSGID)
      const hits = (await client.search({ emailId: String(row.email_id) }, { uid: false })) as number[];
      if (hits.length === 0) {
        miss += 1;
        continue;
      }
      const msg = await client.fetchOne(String(hits[0]), { envelope: true }, { uid: false });
      if (!msg) { miss += 1; continue; }
      if (msg?.envelope?.date) {
        await query(`update interviews set email_date = $2 where id = $1`, [row.id, msg.envelope.date]);
        done += 1;
      } else {
        miss += 1;
      }
      if ((done + miss) % 40 === 0) console.log(`  ...${done + miss}/${r.rows.length}`);
    }
    console.log(`DONE: ${done} dated, ${miss} missed`);
  } finally {
    lock.release();
    await client.logout();
  }
  process.exit(0);
}

main().catch((e) => {
  console.error('ERR:', String(e?.message || e).slice(0, 500));
  process.exit(1);
});