// How many days does a recalculation change when nothing has changed? (live data, read only)
import { admin } from './testlib.mjs';
import { buildRosterData } from '../js/lib/roster-data.js';
import { solve, evaluate } from '../js/lib/engine.js';
const t = async (q) => { const { data, error } = await q; if (error) throw error; return data; };
const raw = {
  settings: (await t(admin.from('settings').select('*')))[0], people: await t(admin.from('people').select('*')),
  holidays: await t(admin.from('holidays').select('*')), assignments: await t(admin.from('assignments').select('*')),
  leave: await t(admin.from('leave').select('*')), rules: await t(admin.from('rules').select('*').order('position')),
  swaps: [], publications: [], today: '2026-12-19',
};
const data = buildRosterData(raw);
const base = { ...data.engineInput, today: '2026-12-19', current: data.assign };
if (process.argv[4]) { // simulate new approved leave: personIndex:start:end
  const [pi, st, en] = process.argv[4].split(':');
  const p = data.rosterPeople[Number(pi)];
  base.leave = [...base.leave, { person_id: p.id, start_date: st, end_date: en, status: 'approved', kind: 'Annual leave' }];
  const hit = Object.keys(data.assign).filter((d) => d >= st && d <= en && data.assign[d].includes(p.id));
  console.log('new leave for', p.first_name, st, 'to', en, '- clashes with', hit.length, 'on-call days');
}
const iters = Number(process.argv[2] || 1e6);
const before = evaluate({ ...base, stability: 'full' }, data.assign);
console.log('current roster cost (rules only):', Math.round(before.cost), before.fairness);
for (const mode of (process.argv[3] || 'keep,balanced,full').split(',')) {
  for (const seed of [1, 2]) {
    const r = solve({ ...base, stability: mode }, { restarts: 1, iterations: iters, seed });
    const ch = Object.keys(r.assign).filter((d) => (r.assign[d] || []).join() !== (data.assign[d] || []).join()).length;
    const e = evaluate({ ...base, stability: 'full' }, r.assign);
    console.log(mode.padEnd(9), 'seed', seed, 'changed days', String(ch).padStart(3), '| rule cost', Math.round(e.cost), '| spread', JSON.stringify(e.fairness));
  }
}
