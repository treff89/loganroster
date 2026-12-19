// Creates a throwaway test department (plus-addresses only). `--clean` removes it again.
import { admin, ensureUser, testEmail, sql } from './testlib.mjs';

const NAMES = [['Test', 'Admin', true], ['Alex', 'Avery'], ['Blair', 'Brook'], ['Casey', 'Cole'], ['Drew', 'Dunn'],
  ['Emery', 'Ellis'], ['Finley', 'Ford'], ['Gray', 'Grant'], ['Harper', 'Hale'], ['Indy', 'Irwin']];

if (process.argv[2] === '--clean') {
  const { data: ppl } = await admin.from('people').select('id, user_id, email').like('email', 'brisbaneserver+lrt-%');
  const ids = (ppl || []).map((p) => p.id);
  sql(`delete from swaps where proposer in (select id from people where email like 'brisbaneserver+lrt-%') or counterpart in (select id from people where email like 'brisbaneserver+lrt-%');
       delete from assignments where true; delete from draft where true; delete from publications where true;
       delete from leave where person_id in (select id from people where email like 'brisbaneserver+lrt-%');
       delete from audit where true; delete from events where true; delete from outbox where true; delete from distribution where email like 'brisbaneserver+lrt-%';
       update settings set published_version = 0, published_at = null, draft_updated_at = null, draft_report = null, draft_base_version = null,
         leave_opens_at = null, ballot_closes_at = null, ballot_resolved_at = null, priority_order = '{}' where id = 1;`);
  for (const p of ppl || []) if (p.user_id) await admin.auth.admin.deleteUser(p.user_id);
  sql(`delete from people where email like 'brisbaneserver+lrt-%'`);
  console.log('removed', ids.length, 'test people');
  process.exit(0);
}

const people = [];
for (let i = 0; i < NAMES.length; i++) {
  const [first_name, surname, isAdmin] = NAMES[i];
  const tag = i === 0 ? 'admin' : `p${i}`;
  people.push(await ensureUser(tag, { first_name, surname, mobile: `04${String(11111111 * ((i % 9) + 1)).slice(0, 8)}`, is_admin: !!isAdmin, role: i > 6 ? 'pho' : 'registrar' }));
}
const id = (tag) => people[tag === 'admin' ? 0 : Number(tag.slice(1))].id;
await admin.from('leave').delete().in('person_id', people.map((p) => p.id));
const leave = [
  ['p1', '2027-03-01', '2027-03-14', 'Annual leave'],
  ['p2', '2027-03-08', '2027-03-12', 'Conference or course'],
  ['p4', '2027-06-01', '2027-06-21', 'Annual leave'],
  ['p5', '2027-03-26', '2027-03-29', 'Annual leave'],
  ['p6', '2027-04-19', '2027-04-23', 'Exam or study leave'],
];
for (const [t, s, e, k] of leave) {
  const r = await admin.from('leave').insert({ person_id: id(t), start_date: s, end_date: e, kind: k, status: 'approved', created_by: id(t) });
  if (r.error) throw r.error;
}
console.log('seeded', people.length, 'people and', leave.length, 'leave');
