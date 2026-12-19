import { client, admin, sql, testEmail } from './testlib.mjs';
const ids = sql(`select id, email from people where email like 'brisbaneserver+lrt-p%' order by email`);
const order = ids.map((x) => x.id); // p1 first ... p9
sql(`update settings set leave_opens_at = now() - interval '1 hour', ballot_closes_at = now() + interval '1 day', ballot_resolved_at = null, priority_order = array[${order.map((x) => `'${x}'::uuid`).join(',')}] where id = 1`);
const want = ['p7', 'p3', 'p8']; // p3 has the highest priority of these, then p7, then p8
for (const t of want) {
  const c = await client(t);
  const r = await c.rpc('book_leave', { p_person: null, p_start: '2027-07-12', p_end: '2027-07-16', p_kind: 'Annual leave', p_note: 'ballot test', p_force: false });
  console.log(t, 'book:', r.error ? r.error.message : JSON.stringify(r.data));
}
console.log(sql(`select pname(person_id), status from leave where note='ballot test' order by created_at`));
const a = await client('admin');
const res = await a.rpc('resolve_ballot');
console.log('resolve:', res.error?.message || JSON.stringify(res.data));
console.log(sql(`select pname(person_id), status, decision_note from leave where note='ballot test' order by created_at`));
const po = sql(`select priority_order from settings`)[0].priority_order;
console.log('new order tail:', po.slice(-3).map((id) => ids.find((x) => x.id === id)?.email.match(/lrt-(\w+)/)[1]));
sql(`delete from leave where note='ballot test'; update settings set leave_opens_at=null, ballot_closes_at=null, ballot_resolved_at=null where id=1`);
