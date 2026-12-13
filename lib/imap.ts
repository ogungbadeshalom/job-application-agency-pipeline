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
        const msg = await this.fetchBySeq(seqno);
        if (msg) out.push(msg);
      }
    } finally {
      lock.release();
    }
    return out.filter((x) => x.body || x.subject);
  }

  // Whole-mailbox SEARCH by subject keyword; returns message sequence numbers.
  async searchSubject(keyword: string): Promise<number[]> {
    await this.client.mailboxOpen('INBOX');
    const lock = await this.client.getMailboxLock('INBOX');
    try {
      const hits = (await this.client.search({ subject: keyword }, { uid: false })) as number[];
      return hits;
    } finally {
      lock.release();
    }
  }

  // Fetch one message by sequence number: envelope + text/plain body + message id.
  async fetchBySeq(seq: number): Promise<ImapMessage | null> {
    await this.client.mailboxOpen('INBOX');
    const msg = await this.client.fetchOne(String(seq), {
      envelope: true,
      source: true,
    });
    if (!msg) return null;
    const env = msg.envelope;
    if (!env) return null;
    const fromAddr = env.from?.[0] ?? env.sender?.[0];
    // raw MIME -> best text body via a tiny local parser (no deps)
    const rawSrc = msg.source ? (msg.source as Buffer).toString('utf8') : '';
    const body = extractMimeText(rawSrc);
    const emailId = (msg.emailId as string) || '';
    const messageId =
      emailId ||
      (env.subject || '') + '|' + (fromAddr?.address || '') + '|' + body.length;
    return {
      from: fromAddr ? `${fromAddr.name || ''} <${fromAddr.address || ''}>` : '',
      subject: env.subject || '',
      body: body.slice(0, 8000),
      messageId,
      date: env.date ? new Date(env.date).toISOString() : '',
    };
  }
}

// Extract the best readable text body from a raw MIME source. Handles:
// nested multipart (alternative/mixed/related), text/html fallback (tags
// stripped), quoted-printable and base64 transfer encodings (utf-8 output).
export function extractMimeText(raw: string): string {
  if (!raw) return '';
  const found = walkMime(raw);
  if (found) return found;
  // last resort: strip all tags from whatever we have
  const plain = stripHtml(raw);
  if (plain.trim().length > 40) return plain.slice(0, 8000);
  return '';
}

// Recursively walk a MIME source (or sub-part) and return the best text:
// prefers text/plain, falls back to text/html.
function walkMime(raw: string): string | null {
  const boundary = raw.match(/boundary="?([^";\s]+)"?/i);
  // Only treat as multipart if the delimiter actually appears in this chunk —
  // otherwise the "boundary" is just a header on a preamble and recursing
  // into it loops forever.
  if (boundary && raw.includes(`--${boundary[1]}`)) {
    const chunks = raw.split(`--${boundary[1]}`);
    let bestHtml: string | null = null;
    for (const chunk of chunks) {
      const ct = chunk.match(/Content-Type:\s*([^;\r\n]+)/i)?.[1]?.trim().toLowerCase() || '';
      if (ct.startsWith('multipart/')) {
        const inner = walkMime(chunk);
        if (inner) return inner;
      } else if (ct.startsWith('text/plain')) {
        const t = decodePart(chunk);
        if (t.trim().length > 20) return t;
      } else if (ct.startsWith('text/html')) {
        const t = stripHtml(decodePart(chunk));
        if (t.trim().length > 20 && !bestHtml) bestHtml = t;
      }
    }
    if (bestHtml) return bestHtml;
    return null;
  }
  // single-part message
  const ct = raw.match(/Content-Type:\s*([^;\r\n]+)/i)?.[1]?.trim().toLowerCase() || '';
  if (ct.startsWith('text/plain')) {
    const t = decodePart(raw);
    if (t.trim().length > 20) return t;
  } else if (ct.startsWith('text/html')) {
    const t = stripHtml(decodePart(raw));
    if (t.trim().length > 20) return t;
  }
  return null;
}

function decodePart(chunk: string): string {
  let body = chunk.replace(/\r\n/g, '\n');
  const enc = body.match(/Content-Transfer-Encoding:\s*([a-z0-9-]+)/i)?.[1]?.toLowerCase() || '';
  // cut headers
  const hdrEnd = body.indexOf('\n\n');
  if (hdrEnd >= 0) body = body.slice(hdrEnd + 2);
  if (enc === 'base64') {
    try {
      return Buffer.from(body.replace(/\s/g, ''), 'base64').toString('utf8');
    } catch {
      return body;
    }
  }
  if (enc === 'quoted-printable') {
    return body
      .replace(/=(\r?\n|$)/g, '') // soft line breaks
      .replace(/=([0-9A-Fa-f]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16)));
  }
  return body;
}

function stripHtml(s: string): string {
  return s
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|tr|li|h[1-6]|table)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/\s+/g, ' ')
    .trim();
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