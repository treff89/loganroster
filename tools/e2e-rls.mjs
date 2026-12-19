// Row-level security: anonymous, signed-in-without-code and pending users see nothing.
import { createClient } from '@supabase/supabase-js';
import { env, URL, admin, ensureUser, testEmail, PASSWORD, client } from './testlib.mjs';
const TABLES = ['settings', 'people', 'rules', 'holidays', 'leave', 'assignments', 'draft', 'publications', 'swaps', 'audit', 'outbox', 'distribution', 'email_codes', 'verified_sessions', 'feeds', 'events'];
async function probe(label, c) {
  const out = [];
  for (const t of TABLES) {
    const { data, error } = await c.from(t).select('*').limit(5);
    out.push(`${t}:${error ? 'denied' : data.length}`);
  }
  console.log(label.padEnd(12), out.join(' '));
}
const anon = createClient(URL, env.PUBLISHABLE_KEY, { auth: { persistSession: false } });
await probe('anon', anon);
const nocode = createClient(URL, env.PUBLISHABLE_KEY, { auth: { persistSession: false } });
await nocode.auth.signInWithPassword({ email: testEmail('p3'), password: PASSWORD });
await probe('no code', nocode);
// pending person: verified session but status pending
await ensureUser('pend', { first_name: 'Pending', surname: 'Person' });
await admin.from('people').update({ status: 'pending' }).eq('email', testEmail('pend'));
const pend = await client('pend');
await probe('pending', pend);
const member = await client('p3');
await probe('member', member);
// member writes that must fail
const w1 = await member.from('assignments').update({ person_id: (await member.from('people').select('id').limit(1)).data[0].id }).eq('date', '2027-07-01').select();
console.log('member edit roster:', w1.error ? 'denied' : `${w1.data.length} rows changed`);
const w2 = await member.from('people').update({ is_admin: true }).eq('email', testEmail('p3')).select();
console.log('member make self admin:', w2.error ? 'denied' : `${w2.data.length} rows changed`);
const w3 = await member.rpc('publish_draft', { p_summary: 'x', p_notify: false });
console.log('member publish:', w3.error ? `denied (${w3.error.message})` : 'ALLOWED');
const w4 = await member.from('swaps').select('token').limit(1);
console.log('member read swap tokens:', w4.error ? 'denied' : 'ALLOWED');
await admin.from('people').delete().eq('email', testEmail('pend'));
const { data: u } = await admin.auth.admin.listUsers();
const pu = u.users.find((x) => x.email === testEmail('pend')); if (pu) await admin.auth.admin.deleteUser(pu.id);
