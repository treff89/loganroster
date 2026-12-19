// Admin edits two weekdays (swaps the people) and publishes; check the "For you" line someone gets.
import { client, sql, readTestMail, waitFor, testEmail } from './testlib.mjs';
const rows = sql(`select date::text, slot, person_id from assignments order by date, slot`);
const wd = rows.filter((r) => { const d = new Date(r.date + 'T00:00:00Z').getUTCDay(); return d >= 1 && d <= 4 && r.date > '2027-07-01'; });
const a = wd[0], b = wd.find((r) => r.person_id !== a.person_id && r.date > a.date);
const draft = rows.map((r) => ({ date: r.date, slot: r.slot, person_id: r === a ? b.person_id : r === b ? a.person_id : r.person_id, pinned: false }));
const c = await client('admin');
let x = await c.rpc('save_draft', { p_rows: draft, p_report: null, p_note: null }); if (x.error) throw x.error;
const t0 = Date.now();
x = await c.rpc('publish_draft', { p_summary: 'Test of change e-mails', p_notify: true }); if (x.error) throw x.error;
const who = sql(`select email from people where id = '${a.person_id}'`)[0].email.match(/lrt-(\w+)@/)[1];
const m = await waitFor(() => { const mm = readTestMail(who, 'update'); return mm && Date.parse(mm.date) >= t0 - 5000 ? mm : null; }, 150000, 8000);
console.log(m?.subject); console.log(m?.text);
