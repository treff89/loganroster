// Creates a throwaway test department (plus-addresses only). `--clean` removes it again.
import { admin, ensureUser, testEmail, sql } from './testlib.mjs';

const NAMES = [['Test', 'Admin', true], ['Alex', 'Avery'], ['Blair', 'Brook'], ['Casey', 'Cole'], ['Drew', 'Dunn'],
  ['Emery', 'Ellis'], ['Finley', 'Ford'], ['Gray', 'Grant'], ['Harper', 'Hale'], ['Indy', 'Irwin']];

if (process.argv[2] === '--clean') {
  // Same database function as the admin panel's "Delete the test data" button.
  const a = sql(`select user_id from people where is_admin and status = 'active' and user_id is not null order by (email ilike 'brisbaneserver+lrt-%') limit 1`)[0];
  if (!a) { console.log('no admin account to run as'); process.exit(1); }
  console.log(sql(`select set_config('request.jwt.claims', '{"sub":"${a.user_id}","mfa_email":true,"role":"authenticated"}', false); select clear_test_data() res`));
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
