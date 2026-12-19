// Admin actions that need the service key: sending account invitations, removing a login,
// sending a test e-mail.
import { db, json, cors, requestUser, sendMail, personForUser, SITE_URL, name } from '../_shared/server.ts';

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  const who = await requestUser(req);
  if (!who) return json({ error: 'Not signed in' }, 401);
  const me = await personForUser(who.user.id);
  if (!me || !me.is_admin || me.status !== 'active' || who.claims.mfa_email !== true) return json({ error: 'Admin only' }, 403);
  const body = await req.json().catch(() => ({}));

  if (body.action === 'invite') {
    const { data: p } = await db.from('people').select('*').eq('id', body.person_id).single();
    if (!p) return json({ error: 'Person not found' }, 404);
    if (p.status === 'active' && p.user_id) return json({ error: `${name(p)} already has an active account.` }, 400);
    let type = 'invite';
    let link = await db.auth.admin.generateLink({ type: 'invite', email: p.email });
    if (link.error) {
      // Already has a login (e.g. invited before): send a sign-in link instead.
      type = 'magiclink';
      link = await db.auth.admin.generateLink({ type: 'magiclink', email: p.email });
    }
    if (link.error) return json({ error: link.error.message }, 400);
    const hashed = (link.data as any).properties.hashed_token;
    const url = `${SITE_URL}?confirm=${hashed}&type=${type}`;
    // make sure the login is linked (the trigger does this for new users)
    const uid = (link.data as any).user?.id;
    if (uid && !p.user_id) await db.from('people').update({ user_id: uid }).eq('id', p.id);
    const ok = await sendMail({
      kind: 'invite', to: p.email,
      subject: 'Your Logan Ortho on-call roster account',
      text: `Hello ${p.first_name},\n\n${name(me)} has set up an account for you on the Logan Hospital Orthopaedics on-call roster for registrars and PHOs.\n\nOpen your account here:\n${url}\n\nYou will be asked to check your name, add your mobile number and choose a password. The link works for 24 hours; if it has expired, ask ${me.first_name} to send another or use "Forgot password" on the sign-in page with this e-mail address.\n\nOnce in, you can see the roster and tally, book days off and arrange swaps.\n\nLogan Hospital Orthopaedics on-call roster\n${SITE_URL}`,
      logBody: `Invitation for ${name(p)} (link not stored).`,
    });
    if (!ok) return json({ error: 'The invitation e-mail could not be sent.' }, 502);
    await db.from('people').update({ invited_at: new Date().toISOString(), status: p.status === 'inactive' ? 'invited' : p.status }).eq('id', p.id);
    await db.from('audit').insert({ actor: me.id, action: 'person.invite', summary: `Invitation e-mailed to ${name(p)} (${p.email})` });
    return json({ ok: true });
  }

  if (body.action === 'remove_login') {
    const { data: p } = await db.from('people').select('*').eq('id', body.person_id).single();
    if (!p) return json({ error: 'Person not found' }, 404);
    if (p.id === me.id) return json({ error: 'You cannot remove your own login.' }, 400);
    if (p.user_id) await db.auth.admin.deleteUser(p.user_id);
    await db.from('people').update({ user_id: null, status: 'inactive' }).eq('id', p.id);
    await db.from('audit').insert({ actor: me.id, action: 'person.remove_login', summary: `Removed the login of ${name(p)}` });
    return json({ ok: true });
  }

  if (body.action === 'test_email') {
    const to = String(body.to || me.email);
    const ok = await sendMail({ kind: 'test', to, subject: 'Roster test e-mail', text: `This is a test e-mail from the Logan Hospital Orthopaedics on-call roster, sent by ${name(me)}.\n\n${SITE_URL}` });
    return ok ? json({ ok: true }) : json({ error: 'Sending failed (see the e-mail log).' }, 502);
  }

  if (body.action === 'retry') {
    await db.from('events').update({ status: 'queued', tries: 0, error: null }).eq('status', 'error');
    return json({ ok: true });
  }

  return json({ error: 'Unknown action' }, 400);
});
