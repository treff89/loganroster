import { holidaysBetween } from '../js/lib/holidays.js';
import { defaultRules } from '../js/lib/rules.js';

export const PERIOD = { start: '2027-02-01', end: '2027-08-08' };

export function people(n = 10) {
  const names = ['Alex Avery', 'Blair Brook', 'Casey Cole', 'Drew Dunn', 'Emery Ellis', 'Finley Ford',
    'Gray Grant', 'Harper Hale', 'Indy Irwin', 'Jordan Judd', 'Kai Kerr', 'Lee Lane'];
  return names.slice(0, n).map((name, i) => ({ id: `p${i + 1}`, name, fte: 1, in_roster: true }));
}

export function baseInput(extra = {}) {
  return {
    period: PERIOD,
    holidays: holidaysBetween(PERIOD.start, PERIOD.end),
    people: people(),
    leave: [],
    rules: defaultRules().map((r, i) => ({ ...r, id: `r${i}` })),
    ...extra,
  };
}
