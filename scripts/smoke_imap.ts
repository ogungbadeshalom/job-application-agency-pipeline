// scripts/smoke_imap.ts — manual poll test: loads .env.local, connects,
// scans the last N mailbox messages, prints what matches.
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
  const { imapConnect } = await import('../lib/imap');
  const { pollInterviews, looksLikeInterview } = await import('../lib/imapInterviews');

  const mode = process.argv[2] || 'poll';
  if (mode === 'poll') {
    const r = await pollInterviews(120);
    console.log('POLL RESULT:', JSON.stringify(r));
  } else {
    const m = await imapConnect();
    const msgs = await m.searchRecent(120);
    let hit = 0;
    for (const x of msgs) {
      const h = { from: x.from, subject: x.subject, body: x.body };
      if (looksLikeInterview(h)) {
        hit += 1;
        console.log('MATCH FROM:', (h.from || '').slice(0, 45), '| SUBJ:', (h.subject || '').slice(0, 75));
      }
    }
    console.log('matches:', hit, '/', msgs.length);
    await m.logout();
  }
  process.exit(0);
}

main().catch((e) => {
  console.error('ERR:', String(e?.message || e).slice(0, 400));
  process.exit(1);
});