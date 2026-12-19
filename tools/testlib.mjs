// Helpers for end-to-end tests against the live project, using throwaway test accounts on
// plus-addresses of the roster mailbox (brisbaneserver+lrt-...@gmail.com). Never real staff.
import { createClient } from '@supabase/supabase-js';
import { readFileSync } from 'fs';
import { execFileSync } from 'child_process';

export const env = Object.fromEntries(readFileSync(`${process.env.HOME}/.config/loganroster/secrets.env`, 'utf8')
  .split('\n').filter((l) => l.includes('=')).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]));
export const URL = env.SUPABASE_URL;
export const admin = createClient(URL, env.SERVICE_ROLE_KEY, { auth: { persistSession: false } });
export const testEmail = (tag) => `brisbaneserver+lrt-${tag}@gmail.com`;
export const PASSWORD = 'Test-roster-2027!';

export function sql(q) {
  return JSON.parse(execFileSync(`${process.env.HOME}/claude/loganroster/tools/sql.sh`, ['-c', q]).toString());
}

export async function ensureUser(tag, person) {
  const email = testEmail(tag);
  let { data: p } = await admin.from('people').select('*').eq('email', email).maybeSingle();
  if (!p) {
    const ins = await admin.from('people').insert({ first_name: person.first_name, surname: person.surname, email, mobile: person.mobile, role: person.role || 'registrar', status: 'invited', is_admin: !!person.is_admin, fte: person.fte || 1 }).select().single();
    if (ins.error) throw ins.error;
    p = ins.data;
  }
  if (!p.user_id) {
    const c = await admin.auth.admin.createUser({ email, password: PASSWORD, email_confirm: true });
    if (c.error && !/already/i.test(c.error.message)) throw c.error;
  }
  await admin.from('people').update({ status: 'active', is_admin: !!person.is_admin }).eq('email', email);
  const { data } = await admin.from('people').select('*').eq('email', email).single();
  return data;
}

// Signs in with password and marks the session verified directly (skips the e-mailed code).
export async function client(tag) {
  const c = createClient(URL, env.PUBLISHABLE_KEY, { auth: { persistSession: false } });
  const { data, error } = await c.auth.signInWithPassword({ email: testEmail(tag), password: PASSWORD });
  if (error) throw error;
  const claims = JSON.parse(Buffer.from(data.session.access_token.split('.')[1], 'base64url'));
  await admin.from('verified_sessions').upsert({ session_id: claims.session_id, user_id: data.user.id, expires_at: new Date(Date.now() + 3600e3).toISOString() });
  await c.auth.refreshSession();
  return c;
}

export function claimsOf(session) {
  return JSON.parse(Buffer.from(session.access_token.split('.')[1], 'base64url'));
}

// Reads the newest unread message sent to a test plus-address (subject + text only).
export function readTestMail(tag, subjectHas = '') {
  const py = `
import imaplib, email, sys, json
from email.header import decode_header
u, p, to, sub = sys.argv[1:5]
m = imaplib.IMAP4_SSL('imap.gmail.com', 993); m.login(u, p); m.select('INBOX')
typ, ids = m.search(None, '(TO "%s")' % to)
out = None
for i in reversed(ids[0].split()[-10:]):
    typ, d = m.fetch(i, '(BODY.PEEK[])')
    msg = email.message_from_bytes(d[0][1])
    s = ''.join((t.decode(c or 'utf8') if isinstance(t, bytes) else t) for t, c in decode_header(msg.get('Subject', '')))
    if sub and sub not in s: continue
    body = ''
    for part in msg.walk():
        if part.get_content_type() == 'text/plain':
            body = part.get_payload(decode=True).decode('utf8', 'replace'); break
    att = [part.get_filename() for part in msg.walk() if part.get_filename()]
    out = {'subject': s, 'text': body, 'attachments': att, 'replyTo': msg.get('Reply-To'), 'date': msg.get('Date')}
    break
print(json.dumps(out))
`;
  return JSON.parse(execFileSync('python3', ['-c', py, env.GMAIL_USER, env.GMAIL_APP_PASSWORD, testEmail(tag), subjectHas]).toString());
}

export async function waitFor(fn, ms = 90000, step = 4000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    const v = await fn();
    if (v) return v;
    await new Promise((r) => setTimeout(r, step));
  }
  return null;
}
