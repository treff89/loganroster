// Shared server helpers for the edge functions: database client, SMTP, CORS, auth.
import { createClient } from 'npm:@supabase/supabase-js@2.57.4';
import nodemailer from 'npm:nodemailer@6.9.16';

export const SITE_URL = Deno.env.get('SITE_URL') || 'https://treff89.github.io/loganroster/';
export const GMAIL_USER = Deno.env.get('GMAIL_USER') || '';
const GMAIL_PASS = Deno.env.get('GMAIL_APP_PASSWORD') || '';
export const CRON_SECRET = Deno.env.get('CRON_SECRET') || '';
export const FROM_NAME = 'Logan Ortho Roster';

export const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
  auth: { persistSession: false, autoRefreshToken: false },
});

export const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

export function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } });
}

let transport: any = null;
function mailer() {
  if (!transport) {
    transport = nodemailer.createTransport({
      host: 'smtp.gmail.com', port: 465, secure: true,
      auth: { user: GMAIL_USER, pass: GMAIL_PASS },
      pool: true, maxConnections: 1,
    });
  }
  return transport;
}

// Plus-address on the roster mailbox, e.g. brisbaneserver+swap-abc@gmail.com
export function plusAddress(tag: string) {
  const [u, d] = GMAIL_USER.split('@');
  return `${u}+${tag}@${d}`;
}

export interface Mail {
  to: string;
  subject: string;
  text: string;
  replyTo?: string;
  attachments?: { filename: string; content: Uint8Array; contentType: string }[];
  kind: string;
  logBody?: string; // what to record in outbox if the body must not be stored (codes)
}

// Sends one e-mail and records it in outbox. Returns true when sent.
export async function sendMail(m: Mail): Promise<boolean> {
  const { data: row } = await db.from('outbox').insert({
    kind: m.kind, to_email: m.to, subject: m.logBody ? m.subject.replace(/\d{6}/, '######') : m.subject,
    body: m.logBody ?? m.text, attach_pdf: !!(m.attachments && m.attachments.length), reply_to: m.replyTo || null,
    status: 'sending', tries: 1,
  }).select('id').single();
  try {
    await mailer().sendMail({
      from: { name: FROM_NAME, address: GMAIL_USER },
      to: m.to, subject: m.subject, text: m.text, replyTo: m.replyTo,
      headers: { 'X-Loganroster': m.kind, 'Auto-Submitted': 'auto-generated' },
      attachments: (m.attachments || []).map((a) => ({ filename: a.filename, content: a.content, contentType: a.contentType })),
    });
    if (row) await db.from('outbox').update({ status: 'sent', sent_at: new Date().toISOString() }).eq('id', row.id);
    return true;
  } catch (e) {
    if (row) await db.from('outbox').update({ status: 'error', error: String((e as Error).message || e).slice(0, 500) }).eq('id', row.id);
    return false;
  }
}

// The signed-in user for a request (verifies the JWT with the auth server).
export async function requestUser(req: Request) {
  const auth = req.headers.get('Authorization') || '';
  const jwt = auth.replace(/^Bearer\s+/i, '');
  if (!jwt) return null;
  const { data, error } = await db.auth.getUser(jwt);
  if (error || !data.user) return null;
  let claims: any = {};
  try {
    claims = JSON.parse(atob(jwt.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')));
  } catch { /* ignore */ }
  return { user: data.user, claims, jwt };
}

export async function personForUser(userId: string) {
  const { data } = await db.from('people').select('*').eq('user_id', userId).maybeSingle();
  return data;
}

export function name(p: any) {
  return p ? `${p.first_name} ${p.surname}`.trim() : 'Unknown';
}
