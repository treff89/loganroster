import { test } from 'node:test';
import assert from 'node:assert/strict';
import { solve, evaluate } from '../js/lib/engine.js';
import { verifyRoster } from '../js/lib/verify.js';
import { computeTally } from '../js/lib/tally.js';
import { defaultRules, RULE_TYPES } from '../js/lib/rules.js';
import { holidaysBetween } from '../js/lib/holidays.js';
import { addDays, range, dow } from '../js/lib/dates.js';
import { baseInput, PERIOD } from './fixtures.js';

function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function randomDepartment(seed) {
  const r = rng(seed);
  const int = (a, b) => a + Math.floor(r() * (b - a + 1));
  const len = int(35, 189);
  const start = addDays(PERIOD.start, int(0, 189 - len));
  const end = addDays(start, len - 1);
  const P = int(4, 14);
  const people = [];
  for (let i = 0; i < P; i++) {
    const p = { id: `p${i}`, name: `Person ${i}`, fte: [1, 1, 1, 0.8, 0.5][int(0, 4)], in_roster: r() > 0.05 };
    if (r() < 0.15) p.start_date = addDays(start, int(0, Math.floor(len / 2)));
    if (r() < 0.15) p.end_date = addDays(start, int(Math.floor(len / 2), len - 1));
    if (r() < 0.2) p.credit = { weekday: int(-2, 2), weekend: int(-1, 1), holiday: int(-1, 1) };
    people.push(p);
  }
  const leave = [];
  for (const p of people) {
    for (let k = int(0, 3); k > 0; k--) {
      const s = addDays(start, int(-5, len));
      leave.push({ person_id: p.id, start_date: s, end_date: addDays(s, int(0, 20)), status: r() < 0.1 ? 'pending' : 'approved' });
    }
  }
  // Random subset and order of roster rules; structural rules stay.
  let rules = defaultRules().map((x, i) => ({ ...x, id: `r${i}` }));
  const cover = rules.find((x) => x.type === 'cover');
  if (r() < 0.2) cover.params = { weekday: 1, weekend: 2, holiday: 2 };
  if (r() < 0.1) cover.params = { weekday: 2, weekend: 2, holiday: 2 };
  const roster = rules.filter((x) => RULE_TYPES[x.type].kind === 'roster');
  for (const x of roster) x.enabled = r() > 0.2;
  roster.sort(() => r() - 0.5);
  if (r() < 0.4) roster.push({ id: 'rw', type: 'max_in_window', enabled: true, params: { max: int(2, 4), days: int(7, 21) } });
  if (r() < 0.4) roster.push({ id: 'ra', type: 'person_avoid_days', enabled: true, params: { person_id: `p${int(0, P - 1)}`, days: [int(0, 6)] } });
  if (r() < 0.3) roster.push({ id: 'rp', type: 'person_prefer_days', enabled: true, params: { person_id: `p${int(0, P - 1)}`, days: [int(1, 4)] } });
  rules = [...rules.filter((x) => RULE_TYPES[x.type].kind !== 'roster'), ...roster];
  return { period: { start, end }, holidays: holidaysBetween(start, end), people, leave, rules, r, int };
}

test('hard rules hold on many random departments, including locked and pinned days', () => {
  let checked = 0;
  for (let seed = 1; seed <= 60; seed++) {
    const dept = randomDepartment(seed);
    const { r, int, ...input } = dept;
    const first = solve(input, { restarts: 1, iterations: 15000, seed });
    let v = verifyRoster(input, first.assign);
    assert.ok(v.ok, `seed ${seed}: ${v.errors.slice(0, 5).join(' | ')}`);
    // engine and checker agree on what cannot be filled
    assert.deepEqual([...new Set(first.report.uncovered)].sort(), [...new Set(v.unfillable)].sort(), `seed ${seed}: uncovered mismatch`);

    // Re-solve "mid-term": past days and some pinned days must stay exactly as they were,
    // even after leave and rules change.
    const today = addDays(input.period.start, int(1, range(input.period.start, input.period.end).length - 1));
    const pinned = {};
    for (const d of range(today, input.period.end)) if (r() < 0.05) pinned[d] = true;
    const input2 = {
      ...input, today, pinned, current: first.assign, stability: ['keep', 'balanced', 'full'][seed % 3],
      leave: [...input.leave, { person_id: 'p0', start_date: today, end_date: addDays(today, 6), status: 'approved' }],
    };
    // A pinned day that clashes with new leave stays pinned (admin decision), so drop the
    // new leave on pinned days for this check.
    const second = solve(input2, { restarts: 1, iterations: 15000, seed: seed + 1 });
    v = verifyRoster(input2, second.assign);
    const real = v.errors.filter((e) => !(/on leave/.test(e) && pinned[e.slice(0, 10)]));
    assert.equal(real.length, 0, `seed ${seed} re-solve: ${real.slice(0, 5).join(' | ')}`);
    for (const d of Object.keys(first.assign)) {
      if (d < today || pinned[d]) assert.deepEqual(second.assign[d], first.assign[d], `seed ${seed}: locked ${d} changed`);
    }
    checked++;
  }
  assert.equal(checked, 60);
});

test('same inputs and seed give the same roster', () => {
  const input = baseInput();
  const a = solve(input, { restarts: 2, iterations: 20000, seed: 7 });
  const b = solve(input, { restarts: 2, iterations: 20000, seed: 7 });
  assert.deepEqual(a.assign, b.assign);
});

test('ten equal full-time people: fair, whole weekends, no back-to-back on-calls', () => {
  const input = baseInput();
  const res = solve(input, { restarts: 3, iterations: 300000, seed: 3 });
  assert.ok(verifyRoster(input, res.assign).ok);
  const tally = computeTally(input, res.assign);
  const totals = tally.map((t) => t.total);
  assert.ok(Math.max(...totals) - Math.min(...totals) <= 2, `totals ${totals}`);
  const weekends = tally.map((t) => t.weekends);
  assert.ok(Math.max(...weekends) - Math.min(...weekends) <= 1, `weekends ${weekends}`);
  const wd = tally.map((t) => t.weekday);
  assert.ok(Math.max(...wd) - Math.min(...wd) <= 2, `weekdays ${wd}`);
  const ph = tally.map((t) => t.holiday);
  assert.ok(Math.max(...ph) <= 3, `holidays ${ph}`);
  const rule = (type) => res.report.rules.find((x) => x.type === type);
  assert.equal(rule('weekend_block').items.length, 0, rule('weekend_block').items.join(' | '));
  assert.equal(rule('spacing').items.length, 0, rule('spacing').items.join(' | '));
  // No one is on call on consecutive days outside a Friday to Sunday block.
  for (const p of input.people) {
    const days = Object.keys(res.assign).filter((d) => res.assign[d].includes(p.id)).sort();
    for (let i = 1; i < days.length; i++) {
      if (addDays(days[i - 1], 1) === days[i]) assert.ok([5, 6].includes(dow(days[i - 1])), `${p.name} ${days[i - 1]} ${days[i]}`);
    }
  }
});

test('part-time and late starters get pro-rata shares', () => {
  const input = baseInput();
  input.people[0].fte = 0.5;
  input.people[1].start_date = '2027-05-03';
  const res = solve(input, { restarts: 2, iterations: 200000, seed: 5 });
  const t = computeTally(input, res.assign);
  const full = t.slice(2).map((x) => x.total);
  const avg = full.reduce((a, b) => a + b, 0) / full.length;
  assert.ok(Math.abs(t[0].total - t[0].target) <= 1.5, `half-time ${t[0].total} vs ${t[0].target}`);
  assert.ok(t[0].total < avg * 0.65, `half-time ${t[0].total} vs avg ${avg}`);
  assert.ok(Math.abs(t[1].total - t[1].target) <= 1.5, `late starter ${t[1].total} vs ${t[1].target}`);
  for (const d of Object.keys(res.assign)) if (d < '2027-05-03') assert.ok(!res.assign[d].includes('p2'), 'late starter rostered early');
});

test('leave is never rostered and max fairness holds with heavy leave', () => {
  const input = baseInput({ leave: [
    { person_id: 'p1', start_date: '2027-02-01', end_date: '2027-03-31', status: 'approved' },
    { person_id: 'p2', start_date: '2027-03-20', end_date: '2027-04-10', status: 'approved' },
    { person_id: 'p3', start_date: '2027-03-25', end_date: '2027-03-30', status: 'approved' },
  ] });
  const res = solve(input, { restarts: 2, iterations: 150000, seed: 9 });
  const v = verifyRoster(input, res.assign);
  assert.ok(v.ok, v.errors.join(' | '));
  // p1 still does a full share overall (leave does not reduce share by default)
  const t = computeTally(input, res.assign);
  assert.ok(Math.abs(t[0].total - t[0].target) <= 1.5, `p1 ${t[0].total} vs ${t[0].target}`);
});

test('leave reduces share when the rule says so', () => {
  const input = baseInput({ leave: [{ person_id: 'p1', start_date: '2027-02-01', end_date: '2027-04-30', status: 'approved' }] });
  input.rules.find((r) => r.type === 'fair_share').params = { leaveReduces: true };
  const res = solve(input, { restarts: 1, iterations: 100000, seed: 2 });
  const t = computeTally(input, res.assign);
  assert.ok(t[0].target < 14, `target ${t[0].target}`);
  assert.ok(Math.abs(t[0].total - t[0].target) <= 1.5);
});

test('a public holiday on leave can count as worked', () => {
  const leave = [{ person_id: 'p1', start_date: '2027-03-26', end_date: '2027-03-29', status: 'approved' }];
  const off = baseInput({ leave });
  const on = baseInput({ leave });
  on.rules.find((r) => r.type === 'fair_holidays').params = { leaveCounts: true };
  const a = computeTally(off, solve(off, { restarts: 1, iterations: 20000 }).assign)[0];
  const b = computeTally(on, solve(on, { restarts: 1, iterations: 20000 }).assign)[0];
  assert.ok(b.targetCat[2] < a.targetCat[2], `${b.targetCat[2]} < ${a.targetCat[2]}`);
});

test('unfillable days are reported, not filled with someone on leave', () => {
  const input = baseInput({ people: [{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }] });
  input.leave = [
    { person_id: 'a', start_date: '2027-02-10', end_date: '2027-02-12', status: 'approved' },
    { person_id: 'b', start_date: '2027-02-11', end_date: '2027-02-11', status: 'approved' },
  ];
  const res = solve(input, { restarts: 1, iterations: 5000 });
  assert.deepEqual(res.assign['2027-02-11'], [null]);
  assert.ok(res.report.uncovered.includes('2027-02-11'));
  assert.ok(verifyRoster(input, res.assign).ok);
});

test('rule priority order matters: weekend blocks first vs fairness first', () => {
  const input = baseInput();
  const ev = (inp) => solve(inp, { restarts: 1, iterations: 100000, seed: 4 }).report;
  const blockFirst = ev(input);
  const fairFirst = JSON.parse(JSON.stringify(input));
  const rr = fairFirst.rules;
  const ib = rr.findIndex((x) => x.type === 'weekend_block');
  const ifs = rr.findIndex((x) => x.type === 'fair_share');
  [rr[ib], rr[ifs]] = [rr[ifs], rr[ib]];
  const r2 = ev(fairFirst);
  const splits = (rep) => rep.rules.find((x) => x.type === 'weekend_block').items.length;
  assert.ok(splits(blockFirst) <= splits(r2));
});

test('evaluate reports a fairness spread', () => {
  const input = baseInput();
  const res = solve(input, { restarts: 1, iterations: 50000 });
  const rep = evaluate(input, res.assign);
  assert.ok(typeof rep.fairness.total === 'number');
  assert.ok(rep.fairness.total <= 3);
});

test('the checker catches broken rosters', () => {
  const input = baseInput({ leave: [{ person_id: 'p1', start_date: '2027-02-10', end_date: '2027-02-12', status: 'approved' }] });
  const res = solve(input, { restarts: 1, iterations: 5000 });
  const bad1 = { ...res.assign, '2027-02-11': ['p1'] };
  assert.ok(!verifyRoster(input, bad1).ok, 'leave not caught');
  const two = JSON.parse(JSON.stringify(input));
  two.rules.find((r) => r.type === 'cover').params = { weekday: 2, weekend: 2, holiday: 2 };
  assert.ok(!verifyRoster(two, { ...res.assign, '2027-02-15': ['p3', 'p3'] }).ok, 'double booking not caught');
  assert.ok(!verifyRoster(input, { ...res.assign, '2027-02-16': [null] }).ok, 'gap not caught');
  const locked = { ...input, today: '2027-03-01', current: res.assign };
  const changed = { ...res.assign, '2027-02-20': [res.assign['2027-02-20'][0] === 'p5' ? 'p6' : 'p5'] };
  assert.ok(!verifyRoster(locked, changed).ok, 'locked change not caught');
  const late = JSON.parse(JSON.stringify(input));
  late.people[4].start_date = '2027-06-01';
  const early = Object.keys(res.assign).find((d) => d < '2027-06-01' && res.assign[d][0] === 'p5');
  assert.ok(!verifyRoster(late, res.assign).ok || !early, 'employment dates not caught');
});

test('recalculating with nothing changed leaves the roster alone (keep and balanced)', () => {
  const input = baseInput();
  const first = solve(input, { restarts: 1, iterations: 300000, seed: 3 }).assign;
  for (const stability of ['keep', 'balanced']) {
    const again = solve({ ...input, current: first, stability }, { restarts: 2, iterations: 300000, seed: 99 }).assign;
    const changed = Object.keys(first).filter((d) => first[d].join() !== again[d].join());
    assert.equal(changed.length, 0, `${stability}: ${changed.length} days changed`);
  }
});

test('new leave: keep changes only the clashing days', () => {
  const input = baseInput();
  const first = solve(input, { restarts: 1, iterations: 300000, seed: 3 }).assign;
  const p = input.people[2].id;
  const mine = Object.keys(first).filter((d) => first[d].includes(p)).sort();
  const st = mine[5], en = addDays(st, 9);
  const clash = mine.filter((d) => d >= st && d <= en);
  const leave = [...input.leave, { person_id: p, start_date: st, end_date: en, status: 'approved' }];
  const r = solve({ ...input, leave, current: first, stability: 'keep' }, { restarts: 2, iterations: 300000, seed: 5 }).assign;
  const changed = Object.keys(first).filter((d) => first[d].join() !== r[d].join());
  assert.ok(verifyRoster({ ...input, leave }, r).ok);
  assert.deepEqual(changed.sort(), clash, 'only the days now on leave move');
});
