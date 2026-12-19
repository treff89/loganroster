// Turns raw database rows into the view model shared by the site, the exports and the e-mails.
import { range, dow, DOW_SHORT } from './dates.js';
import { computeTally } from './tally.js';

export function personName(p) {
  return p ? `${p.first_name} ${p.surname}`.trim() : 'Unfilled';
}

// raw: { settings, people, holidays, assignments: [{date, slot, person_id}], leave, rules, swaps, publications }
export function buildRosterData(raw) {
  const s = raw.settings || {};
  const period = { start: s.period_start || '2027-02-01', end: s.period_end || '2027-08-08' };
  const people = (raw.people || []).map((p) => ({ ...p, name: personName(p) }));
  const byId = new Map(people.map((p) => [p.id, p]));
  const assign = {};
  for (const a of raw.assignments || []) {
    (assign[a.date] = assign[a.date] || [])[a.slot || 0] = a.person_id;
  }
  const holidays = raw.holidays || [];
  const holName = new Map(holidays.map((h) => [h.date, h.name]));
  const swaps = (raw.swaps || []).filter((w) => w.status === 'approved');
  const swappedDates = new Map();
  for (const w of swaps) for (const d of [...(w.give || []), ...(w.take || [])]) swappedDates.set(d, w);
  const sources = new Map((raw.assignments || []).map((a) => [`${a.date}|${a.slot || 0}`, a.source]));

  const rows = range(period.start, period.end).map((date) => {
    const ids = (assign[date] || []).filter((x) => x !== undefined);
    return {
      date,
      dow: DOW_SHORT[dow(date)],
      holiday: holName.get(date) || null,
      ids,
      names: ids.map((id) => (id ? personName(byId.get(id)) : 'Unfilled')),
      mobiles: ids.map((id) => (id && byId.get(id) ? byId.get(id).mobile || '' : '')),
      swap: swappedDates.get(date) || null,
      manual: ids.some((_, k) => sources.get(`${date}|${k}`) === 'manual'),
    };
  });

  const rosterPeople = people.filter((p) => p.in_roster !== false && p.status !== 'inactive');
  const engineInput = {
    period,
    holidays,
    weekendDays: s.weekend_days || [5, 6, 0],
    people: people.filter((p) => p.in_roster !== false || Object.values(assign).some((ids) => ids.includes(p.id))),
    leave: raw.leave || [],
    rules: raw.rules || [],
    priorityBase: Number(s.priority_base || 4),
  };
  const tally = (raw.assignments && raw.assignments.length) ? computeTally(engineInput, assign, { upTo: raw.today }) : [];
  for (const t of tally) {
    t.swaps = swaps.filter((w) => w.proposer === t.id || w.counterpart === t.id);
  }

  return {
    dept: s.dept_name || 'Logan Hospital Orthopaedics',
    period,
    version: s.published_version || 0,
    publishedAt: s.published_at || null,
    includeMobile: s.include_mobile_pdf !== false,
    people, rosterPeople, byId, assign, holidays, rows, tally, swaps, engineInput,
  };
}

export function swapText(w, byId, fmtDate) {
  const a = personName(byId.get(w.proposer));
  const b = personName(byId.get(w.counterpart));
  const parts = [];
  if (w.give && w.give.length) parts.push(`${b} took ${w.give.map(fmtDate).join(', ')} from ${a}`);
  if (w.take && w.take.length) parts.push(`${a} took ${w.take.map(fmtDate).join(', ')} from ${b}`);
  return `Swap ${w.ref}: ${parts.join('; ')}.`;
}
