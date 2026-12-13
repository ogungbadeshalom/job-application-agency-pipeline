// scripts/scan_interviews.ts — deep scan: SEARCH the entire mailbox for
// interview-related email, fetch envelope, print every hit with sender+date.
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
  const client = new ImapFlow({
    host: process.env.IMAP_HOST || 'imap.gmail.com',
    port: Number(process.env.IMAP_PORT || 993),
    secure: true,
    auth: {
      user: process.env.IMAP_USER || '',
      pass: process.env.IMAP_APP_PASSWORD || '',
    },
    logger: false,
  });
  await client.connect();
  await client.mailboxOpen('INBOX');
  const lock = await client.getMailboxLock('INBOX');
  try {
    const hits = (await client.search(
      {
        or: [
          { subject: 'interview' },
          { subject: 'Interview' },
          { subject: 'schedule a time' },
          { subject: 'calendly' },
          { subject: 'Calendly' },
          { subject: 'next steps' },
          { subject: 'conversation with' },
        ],
      },
      { uid: false }
    )) as number[];
    console.log('TOTAL SEARCH HITS:', hits.length);
    for (const seq of hits) {
      const msg = await client.fetchOne(String(seq), { envelope: true }, { uid: false });
      if (!msg || !msg.envelope) continue;
      const env = msg.envelope;
      const from = env.from?.[0];
      const d = new Date(env.date || Date.now()).toLocaleDateString('en-US', {
        month: 'short',
        day: 'numeric',
        year: 'numeric',
      });
      console.log(
        `${seq}\t${d}\t${(from?.address || '').padEnd(38)}\t${(env.subject || '').slice(0, 90)}`
      );
    }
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