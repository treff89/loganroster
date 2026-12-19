// Second sign-in factor: a six-digit code e-mailed after the password step.
// POST {action: 'send'}            -> e-mails a code for the caller's session
// POST {action: 'verify', code}    -> marks the session verified (client then refreshes its token)
import { db, json, cors, requestUser, sendMail, personForUser } from '../_shared/server.ts';

async function sha(s: string) {
  const b = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return Array.from(new Uint8Array(b)).map((x) => x.toString(16).padStart(2, '0')).join('');
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  const who = await requestUser(req);
  if (!who) return json({ error: 'Not signed in' }, 401);
  const sid = who.claims.session_id;
  if (!sid) return json({ error: 'No session' }, 400);
  const body = await req.json().catch(() => ({}));

  if (body.action === 'send') {
    const since = new Date(Date.now() - 3600_000).toISOString();
    const { count } = await db.from('email_codes').select('id', { count: 'exact', head: true }).eq('user_id', who.user.id).gte('created_at', since);
    if ((count || 0) >= 10) return json({ error: 'Too many codes requested. Try again in an hour.' }, 429);
    const n = crypto.getRandomValues(new Uint32Array(1))[0] % 1000000;
    const code = String(n).padStart(6, '0');
    await db.from('email_codes').insert({
      user_id: who.user.id, session_id: sid, code_hash: await sha(`${sid}:${code}`),
      expires_at: new Date(Date.now() + 10 * 60_000).toISOString(),
    });
    const p = await personForUser(who.user.id);
    const ok = await sendMail({
      kind: 'code', to: who.user.email!,
      subject: `${code} is your Logan Ortho Roster sign-in code`,
      text: `Hello${p ? ' ' + p.first_name : ''},\n\nYour sign-in code is ${code}\n\nIt expires in 10 minutes. If you did not just try to sign in, change your password.\n\nLogan Hospital Orthopaedics on-call roster`,
      logBody: 'Sign-in code (not stored).',
    });
    return ok ? json({ ok: true }) : json({ error: 'The code e-mail could not be sent. Try again shortly.' }, 502);
  }

  if (body.action === 'verify') {
    const code = String(body.code || '').replace(/\D/g, '');
    // Any unexpired code sent for this session works (several may be in flight).
    const { data: rows } = await db.from('email_codes').select('*').eq('session_id', sid).gt('expires_at', new Date().toISOString())
      .order('created_at', { ascending: false }).limit(5);
    if (!rows || !rows.length) return json({ error: 'The code has expired. Send a new one.' }, 400);
    const attempts = Math.max(...rows.map((r: any) => r.attempts));
    if (attempts >= 5) return json({ error: 'Too many attempts. Send a new code.' }, 400);
    const hash = await sha(`${sid}:${code}`);
    if (!rows.some((r: any) => r.code_hash === hash)) {
      await db.from('email_codes').update({ attempts: attempts + 1 }).eq('session_id', sid);
      return json({ error: 'That code is not right.' }, 400);
    }
    await db.from('email_codes').delete().eq('session_id', sid);
    await db.from('verified_sessions').upsert({
      session_id: sid, user_id: who.user.id, expires_at: new Date(Date.now() + 30 * 86400_000).toISOString(),
    });
    return json({ ok: true });
  }
  return json({ error: 'Unknown action' }, 400);
});
