// scripts/debug_imap.ts — print raw IMAP responses to find the parse bug.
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
  const m = await imapConnect();
  const msgs = await m.searchRecent(5);
  console.log('RESULT COUNT:', msgs.length);
  for (const x of msgs) {
    console.log('- FROM:', (x.from || '').slice(0, 40), '| SUBJ:', (x.subject || '').slice(0, 55), '| id:', (x.messageId || '').slice(0, 24));
    console.log('  BODY[0:80]:', (x.body || '').replace(/\s+/g, ' ').slice(0, 80));
  }
  await m.logout();
  process.exit(0);
}

main().catch((e) => {
  console.error('ERR:', String(e?.message || e).slice(0, 600));
  process.exit(1);
});