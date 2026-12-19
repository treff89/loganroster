// Prints seed SQL: default rules, QLD holidays for the period, the admin person.
import { defaultRules } from '../js/lib/rules.js';
import { holidaysBetween } from '../js/lib/holidays.js';
const q = (s) => `'${String(s).replace(/'/g, "''")}'`;
const out = [];
out.push(`insert into rules (position, type, enabled, params) select * from (values ${defaultRules().map((r) => `(${r.position}, ${q(r.type)}, true, ${q(JSON.stringify(r.params))}::jsonb)`).join(', ')}) v where not exists (select 1 from rules);`);
out.push(`insert into holidays (date, name) values ${holidaysBetween('2027-02-01', '2027-08-08').map((h) => `(${q(h.date)}, ${q(h.name)})`).join(', ')} on conflict do nothing;`);
out.push(`insert into people (first_name, surname, email, role, is_admin, status, in_roster) values ('Amy', 'L', 'amy.lablack@uqconnect.edu.au', 'registrar', true, 'invited', true) on conflict (email) do nothing;`);
console.log(out.join('\n'));
