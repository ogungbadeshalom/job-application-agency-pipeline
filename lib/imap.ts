// lib/imap.ts — Gmail IMAP access for the interviews poller, via imapflow.
//
// Credentials: IMAP_USER + IMAP_APP_PASSWORD env (set in .env.local).

import { ImapFlow, type FetchMessageObject } from 'imapflow';

export interface ImapMessage {
  from: string;
  subject: string;
  body: string;
  messageId?: string;
  date?: string;
}

export class ImapClient {
  private client: ImapFlow;

  constructor(
    private host: string,
    private port: number,
    private user: string,
    private pass: string
  ) {
    this.client = new ImapFlow({
      host,
      port,
      secure: true,
      auth: { user, pass },
      logger: false,
    });
  }

  async connect(): Promise<void> {
    await this.client.connect();
  }

  async logout(): Promise<void> {
    try {
      await this.client.logout();
    } catch {}
  }

  // imapflow drops the socket when the server closes an idle connection
  // (Gmail ~10min); a cached client with a dead socket throws
  // `NoConnection: Connection not available` on the next command. Check the
  // underlying client's state so callers can rebuild instead of reusing it.
  isConnected(): boolean {
    return !this.client.isClosed && !!this.client.authenticated;
  }

  // Fetch the newest `max` messages in INBOX: envelope + text/plain body.
  async searchRecent(max: number): Promise<ImapMessage[]> {
    await this.client.mailboxOpen('INBOX');
    const lock = await this.client.getMailboxLock('INBOX');
    const out: ImapMessage[] = [];
    try {
      // get sequence numbers of all messages (cheap; 12k mailboxes ok — no UID)
      const seq: number[] = [];
      const existing = await this.client.fetch('1:*', { envelope: false }, { uid: false });
      for await (const m of existing) {
        if (m.seq !== undefined) seq.push(Number(m.seq));
      }
      const target = seq.slice(-max);
      for (const seqno of target) {
        const msg = await this.client.fetchOne(String(seqno), {
          envelope: true,
          bodyStructure: true,
        });
        if (!msg) continue;
        const env = msg.envelope;
        if (!env) continue;
        const fromAddr = env.from?.[0] ?? env.sender?.[0];
        const plain = findPlainPart(msg.bodyStructure as any);
        let body = '';
        if (plain && plain.part) {
          try {
            const d = await this.client.download(String(seqno), plain.part);
            const chunks: Buffer[] = [];
            if (d.content) {
              for await (const c of d.content) chunks.push(c as Buffer);
            }
            body = Buffer.concat(chunks).toString('utf8');
          } catch {
            body = '';
          }
        }
        // dedupe key: Gmail X-GM-MSGID (imapflow emailId) or a content hash
        const emailId = (msg.emailId as string) || '';
        const messageId =
          emailId ||
          (env.subject || '') + '|' + (fromAddr?.address || '') + '|' + body.length;
        out.push({
          from: fromAddr ? `${fromAddr.name || ''} <${fromAddr.address || ''}>` : '',
          subject: env.subject || '',
          body: body.slice(0, 8000),
          messageId,
          date: env.date ? new Date(env.date).toISOString() : '',
        });
      }
    } finally {
      lock.release();
    }
    return out.filter((x) => x.body || x.subject);
  }
}

function findPlainPart(bs: any): { part?: string; size?: number } | null {
  if (!bs || typeof bs !== 'object') return null;
  if (Array.isArray(bs)) {
    for (const p of bs) {
      const r = findPlainPart(p);
      if (r) return r;
    }
    return null;
  }
  if (bs.type === 'text' && bs.subtype === 'plain') return { part: bs.part, size: bs.size };
  if (bs.childNodes) {
    const r = findPlainPart(bs.childNodes);
    if (r) return r;
  }
  return null;
}

let cached: ImapClient | null = null;

export async function imapConnect(): Promise<ImapClient> {
  const host = process.env.IMAP_HOST || 'imap.gmail.com';
  const port = Number(process.env.IMAP_PORT || 993);
  const user = process.env.IMAP_USER || '';
  const pass = process.env.IMAP_APP_PASSWORD || '';
  if (!user || !pass) throw new Error('IMAP_USER/IMAP_APP_PASSWORD not set');
  if (!cached || !cached.isConnected()) {
    // Rebuild on a dead cached connection: Gmail closes idle sockets, so a
    // lingering cached client would fail every poll with NoConnection.
    cached = new ImapClient(host, port, user, pass);
    await cached.connect();
  }
  return cached;
}