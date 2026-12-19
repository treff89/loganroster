// Reads replies to swap requests from the roster mailbox (Gmail IMAP). Only messages addressed
// to the swap plus-address (brisbaneserver+swap-<token>@gmail.com), or whose subject carries a
// swap reference and that come from the person asked, are read; nothing else in the mailbox is
// opened or marked.
import { ImapFlow } from 'npm:imapflow@1.0.171';
import { simpleParser } from 'npm:mailparser@3.7.1';
import { db, GMAIL_USER, sendMail, SITE_URL } from './server.ts';

const PASS = Deno.env.get('GMAIL_APP_PASSWORD') || '';

export function decision(text: string): boolean | null {
  // First meaningful line of the reply, above any quoted original.
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith('>'));
  const first = (lines[0] || '').toLowerCase().replace(/[^a-z ]/g, ' ').trim();
  if (/^(yes|y|yep|yeah|accept|accepted|approve|approved|agree|agreed|ok|okay|sure|confirm|confirmed)\b/.test(first)) return true;
  if (/^(no|n|nope|decline|declined|reject|rejected|cannot|can t|cant|sorry)\b/.test(first)) return false;
  return null;
}

function authPass(headers: Map<string, any>) {
  const ar = String(headers.get('authentication-results') || '').toLowerCase();
  return /dmarc=pass|dkim=pass|spf=pass/.test(ar);
}

export async function pollInbox() {
  const client = new ImapFlow({
    host: 'imap.gmail.com', port: 993, secure: true,
    auth: { user: GMAIL_USER, pass: PASS }, logger: false,
  });
  const results: any[] = [];
  await client.connect();
  const lock = await client.getMailboxLock('INBOX');
  try {
    const [user, domain] = GMAIL_USER.split('@');
    const since = new Date(Date.now() - 21 * 86400_000);
    const byTo = await client.search({ seen: false, since, to: `${user}+swap-` }, { uid: true }) || [];
    const bySubject = await client.search({ seen: false, since, subject: 'Swap request' }, { uid: true }) || [];
    const uids = [...new Set([...byTo, ...bySubject])];
    for (const uid of uids) {
      const msg = await client.fetchOne(String(uid), { source: true }, { uid: true });
      if (!msg || !msg.source) continue;
      const parsed: any = await simpleParser(msg.source);
      const toText = [parsed.to?.text, parsed.cc?.text, parsed.headers.get('delivered-to')].filter(Boolean).join(' ');
      const from = String(parsed.from?.value?.[0]?.address || '').toLowerCase();
      const tokenMatch = toText.match(new RegExp(`${user}\\+swap-([0-9a-f]{20,})@${domain.replace('.', '\\.')}`, 'i'));
      let sw: any = null;
      if (tokenMatch) {
        const { data } = await db.from('swaps').select('*').eq('token', tokenMatch[1].toLowerCase()).maybeSingle();
        sw = data;
      } else {
        const ref = String(parsed.subject || '').match(/Swap request ([A-F0-9]{6})/i);
        if (ref) {
          const { data } = await db.from('swaps').select('*').eq('ref', ref[1].toUpperCase()).maybeSingle();
          sw = data;
          // Without the secret address, require the sender to be the person asked and to pass SPF/DKIM/DMARC.
          if (sw && !authPass(parsed.headers)) sw = null;
        }
      }
      if (!sw) {
        // Not ours (or not verifiable): leave it unread and untouched.
        continue;
      }
      const { data: cp } = await db.from('people').select('*').eq('id', sw.counterpart).single();
      await client.messageFlagsAdd(String(uid), ['\\Seen'], { uid: true });
      if (!cp || String(cp.email).toLowerCase() !== from) {
        results.push({ uid, ref: sw.ref, ignored: 'sender is not the person asked' });
        await db.from('audit').insert({ action: 'swap.reply_ignored', summary: `Reply to swap ${sw.ref} ignored: it came from ${from}, not ${cp?.email}.` });
        continue;
      }
      const d = decision(parsed.text || '');
      if (d === null) {
        await sendMail({
          kind: 'swap.unclear', to: cp.email,
          subject: `Swap ${sw.ref}: please reply YES or NO`,
          text: `Hello ${cp.first_name},\n\nYour reply to swap request ${sw.ref} did not start with YES or NO, so nothing has changed. Reply to the original request with YES or NO on the first line, or answer on the website: ${SITE_URL}\n\nLogan Hospital Orthopaedics on-call roster`,
        });
        results.push({ uid, ref: sw.ref, unclear: true });
        continue;
      }
      const { data: res, error } = await db.rpc('respond_swap_email', { p_token: sw.token, p_approve: d });
      results.push({ uid, ref: sw.ref, approve: d, res, error: error?.message });
    }
  } finally {
    lock.release();
    await client.logout().catch(() => {});
  }
  return results;
}
