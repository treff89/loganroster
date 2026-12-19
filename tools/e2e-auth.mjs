// 2FA path: password -> JWT without the claim -> no data; e-mailed code -> claim -> data.
import { createClient } from '@supabase/supabase-js';
import { env, URL, ensureUser, testEmail, PASSWORD, claimsOf, readTestMail, waitFor } from './testlib.mjs';

const me = await ensureUser('admin', { first_name: 'Test', surname: 'Admin', mobile: '0400000001', is_admin: true });
const c = createClient(URL, env.PUBLISHABLE_KEY, { auth: { persistSession: false } });
const { data, error } = await c.auth.signInWithPassword({ email: testEmail('admin'), password: PASSWORD });
if (error) throw error;
console.log('after password: mfa_email =', claimsOf(data.session).mfa_email);
const before = await c.from('people').select('id');
console.log('rows visible before code:', before.data?.length, before.error?.message || '');
const sent = Date.now();
const r = await fetch(`${URL}/functions/v1/mfa`, { method: 'POST', headers: { Authorization: `Bearer ${data.session.access_token}`, apikey: env.PUBLISHABLE_KEY, 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'send' }) });
console.log('send:', r.status, await r.text());
const mail = await waitFor(() => { const m = readTestMail('admin', 'sign-in code'); return m && Date.parse(m.date) > sent - 60000 ? m : null; });
const code = mail.subject.match(/\d{6}/)[0];
console.log('code mail subject ok:', /is your Logan Ortho Roster sign-in code/.test(mail.subject));
const bad = await fetch(`${URL}/functions/v1/mfa`, { method: 'POST', headers: { Authorization: `Bearer ${data.session.access_token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'verify', code: '000000' === code ? '111111' : '000000' }) });
console.log('wrong code:', bad.status, await bad.text());
const ok = await fetch(`${URL}/functions/v1/mfa`, { method: 'POST', headers: { Authorization: `Bearer ${data.session.access_token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'verify', code }) });
console.log('right code:', ok.status, await ok.text());
const { data: ref } = await c.auth.refreshSession();
console.log('after refresh: mfa_email =', claimsOf(ref.session).mfa_email);
const after = await c.from('people').select('id');
console.log('rows visible after code:', after.data?.length, after.error?.message || '');
