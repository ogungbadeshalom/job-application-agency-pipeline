// scripts/deep_scan.ts — one-shot: bring the whole mailbox interview history in.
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
  const { deepScanInterviews } = await import('../lib/imapInterviews');
  console.log('starting deep scan...');
  const r = await deepScanInterviews();
  console.log('DEEP SCAN RESULT:', JSON.stringify(r));
  process.exit(0);
}

main().catch((e) => {
  console.error('ERR:', String(e?.message || e).slice(0, 500));
  process.exit(1);
});