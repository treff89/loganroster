// Swap by e-mail: p1 proposes, p2 replies YES from their address, the mailer reads the inbox,
// the roster changes and everyone gets the change lines.
import nodemailer from 'nodemailer';
import { admin, client, env, URL, testEmail, readTestMail, waitFor, sql } from './testlib.mjs';

const ppl = sql(`select id, email, first_name from people where email in ('${testEmail('p1')}','${testEmail('p2')}') order by email`);
const [p1, p2] = ppl;
const days = (id) => sql(`select date::text d from assignments where person_id='${id}' and extract(dow from date) between 1 and 4 and date not in (select date from holidays) order by date`).map((r) => r.d);
const d1 = days(p1.id), d2 = days(p2.id);
const c1 = await client('p1');
let res = null;
outer: for (const give of d1.slice(3)) for (const take of d2.slice(3)) {
  const r = await c1.rpc('propose_swap', { p_counterpart: p2.id, p_give: [give], p_take: [take], p_message: 'Test swap' });
  if (!r.error) { res = { ...r.data, give, take }; break outer; }
  if (!/leave|next to|in a row|on call/i.test(r.error.message)) { console.log('propose error', r.error.message); process.exit(1); }
}
console.log('proposed', res);
const t0 = Date.now();
const mail = await waitFor(() => { const m = readTestMail('p2', 'Swap request'); return m && Date.parse(m.date) >= t0 - 5000 ? m : null; }, 120000, 5000);
console.log('request mail:', mail?.subject, '| reply-to has token:', /\+swap-[0-9a-f]+@/.test(mail?.replyTo || ''));
console.log(mail?.text.split('\n').slice(0, 12).join('\n'));

const tx = nodemailer.createTransport({ host: 'smtp.gmail.com', port: 465, secure: true, auth: { user: env.GMAIL_USER, pass: env.GMAIL_APP_PASSWORD } });
await tx.sendMail({ from: `"${p2.first_name}" <${p2.email}>`, to: mail.replyTo, subject: `Re: ${mail.subject}`, text: `Yes, happy to.\n\nSent from my phone\n\n> ${mail.text.split('\n').join('\n> ')}` });
console.log('replied YES');
await new Promise((r) => setTimeout(r, 15000));
const status = await waitFor(async () => {
  await fetch(`${URL}/functions/v1/mailer`, { method: 'POST', headers: { 'x-cron-secret': env.CRON_SECRET, 'Content-Type': 'application/json' }, body: JSON.stringify({ reason: 'inbox' }) });
  const s = sql(`select status, responded_via from swaps where ref='${res.ref}'`)[0];
  return s.status !== 'pending' ? s : null;
}, 120000, 10000);
console.log('swap now:', status);
const who = sql(`select date::text, pname(person_id) from assignments where date in ('${res.give}','${res.take}') order by date`);
console.log('assignments:', who);
const changed = await waitFor(() => { const m = readTestMail('p5', 'changed'); return m && Date.parse(m.date) >= t0 ? m : null; }, 150000, 10000);
console.log('change mail to others:', changed?.subject, changed?.attachments);
console.log(changed?.text.split('\n').slice(0, 8).join('\n'));
