// Builds a solved sample roster from the fixtures (shared by export tests and previews).
import { solve } from '../js/lib/engine.js';
import { buildRosterData } from '../js/lib/roster-data.js';
import { baseInput, PERIOD } from './fixtures.js';

export function sampleRaw(opts = {}) {
  const input = baseInput({ leave: [
    { person_id: 'p1', start_date: '2027-03-01', end_date: '2027-03-14', status: 'approved' },
    { person_id: 'p4', start_date: '2027-06-01', end_date: '2027-06-30', status: 'approved' },
  ] });
  const res = solve(input, { restarts: 1, iterations: opts.iterations || 60000 });
  const assignments = [];
  for (const [date, ids] of Object.entries(res.assign)) ids.forEach((id, slot) => assignments.push({ date, slot, person_id: id, source: 'auto' }));
  const people = input.people.map((p, i) => ({ ...p, first_name: p.name.split(' ')[0], surname: p.name.split(' ')[1], mobile: `04${String(10000000 + i * 1234567).slice(0, 8)}`, email: `${p.name.split(' ')[0].toLowerCase()}@example.org`, role: i < 6 ? 'registrar' : 'pho', status: 'active' }));
  // one approved swap
  const a = assignments.find((x) => x.date === '2027-04-13');
  const b = assignments.find((x) => x.date >= '2027-04-20' && x.date <= '2027-04-22' && x.person_id !== a.person_id);
  const swaps = [{ ref: 'AB12CD', status: 'approved', proposer: a.person_id, counterpart: b.person_id, give: ['2027-04-13'], take: [b.date], responded_at: '2027-04-01T03:00:00Z' }];
  [a.person_id, b.person_id] = [b.person_id, a.person_id];
  return {
    settings: { period_start: PERIOD.start, period_end: PERIOD.end, published_version: 3, published_at: '2027-01-10T01:00:00Z', include_mobile_pdf: true },
    people, holidays: input.holidays, assignments, leave: input.leave, rules: input.rules, swaps,
  };
}
export function sampleData(opts) { return buildRosterData(sampleRaw(opts)); }
