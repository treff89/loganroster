// Rule catalogue: what each rule type means, its parameters and its default settings.
// "structure" and "booking" rules are hard limits; "roster" rules are preferences that the
// allocator weighs against each other in the priority order set by the admin.

export const RULE_TYPES = {
  cover: {
    kind: 'structure',
    label: 'People on call per day',
    describe: (p) => `${p.weekday} on weekdays, ${p.weekend} on weekend days, ${p.holiday} on public holidays.`,
    params: [
      { key: 'weekday', label: 'Weekdays', type: 'int', min: 0, max: 5 },
      { key: 'weekend', label: 'Weekend days', type: 'int', min: 0, max: 5 },
      { key: 'holiday', label: 'Public holidays', type: 'int', min: 0, max: 5 },
    ],
    defaults: { weekday: 1, weekend: 1, holiday: 1 },
    single: true,
  },
  max_off: {
    kind: 'booking',
    label: 'Maximum people off at once',
    describe: (p) => `No more than ${p.max} people can book the same day off. First come, first served; later requests that would exceed this are refused (the admin can override).`,
    params: [{ key: 'max', label: 'Maximum off per day', type: 'int', min: 0, max: 20 }],
    defaults: { max: 2 },
    single: true,
  },
  weekend_block: {
    kind: 'roster',
    label: 'Same person Friday to Sunday',
    describe: (p) => `One person covers ${p.days.map(dayName).join(', ')} as a single block.${p.withHolidays ? ' Adjacent public holidays (e.g. Easter Monday) join the block.' : ''}`,
    params: [
      { key: 'days', label: 'Days in the block', type: 'days' },
      { key: 'withHolidays', label: 'Add adjacent public holidays to the block', type: 'bool' },
    ],
    defaults: { days: [5, 6, 0], withHolidays: false },
    single: true,
  },
  fair_share: {
    kind: 'roster',
    label: 'Fair share of weekdays and weekends',
    describe: (p) => `Each person's weekday, weekend and total on-call counts are kept as close as possible to their pro-rata share (FTE times days on the roster${p.leaveReduces ? ', less leave' : ''}), and the gap between the most and least rostered person is kept small.`,
    params: [
      { key: 'leaveReduces', label: 'Leave reduces a person\'s share', type: 'bool' },
      { key: 'compensate', label: 'Even out totals: fewer weekends means more weekdays', type: 'bool' },
    ],
    defaults: { leaveReduces: false, compensate: false },
    single: true,
  },
  fair_holidays: {
    kind: 'roster',
    label: 'Fair share of public holidays',
    describe: (p) => `Public holiday shifts are spread as evenly as possible (pro-rata), including any carried-over balance from earlier terms. ${p.leaveCounts ? 'A public holiday spent on leave counts as one worked.' : 'A public holiday spent on leave does not count, so that person is due a later one.'}`,
    params: [{ key: 'leaveCounts', label: 'A public holiday on leave counts as worked', type: 'bool' }],
    defaults: { leaveCounts: false },
    single: true,
  },
  max_weekends_month: {
    kind: 'roster',
    label: 'Limit weekends per month',
    describe: (p) => `Avoid a person doing more than ${p.max} weekend${p.max === 1 ? '' : 's'} starting in the same calendar month.`,
    params: [{ key: 'max', label: 'Maximum weekends per month', type: 'int', min: 1, max: 5 }],
    defaults: { max: 1 },
    single: true,
  },
  regular_weekday: {
    kind: 'roster',
    label: 'Regular weekday for each person',
    describe: () => 'Each person\'s weekday on-calls fall on the same day of the week where possible.',
    params: [],
    defaults: {},
    single: true,
  },
  spacing: {
    kind: 'roster',
    label: 'Spread on-call days apart',
    describe: (p) => `Avoid a person being on call again within ${p.minGap - 1} day${p.minGap - 1 === 1 ? '' : 's'} of a previous on-call (the Friday to Sunday block counts as one). For example, the weekend person is not rostered on the following Monday or the Thursday before.`,
    params: [{ key: 'minGap', label: 'Minimum days between on-calls', type: 'int', min: 2, max: 14 }],
    defaults: { minGap: 4 },
    single: true,
  },
  weekend_gap: {
    kind: 'roster',
    label: 'Space out weekends',
    describe: (p) => `Avoid a person doing two weekends less than ${p.minWeeks} weeks apart.`,
    params: [{ key: 'minWeeks', label: 'Minimum weeks between weekends', type: 'int', min: 1, max: 12 }],
    defaults: { minWeeks: 3 },
    single: true,
  },
  max_in_window: {
    kind: 'roster',
    label: 'Limit on-calls in a period',
    describe: (p) => `No more than ${p.max} on-call days in any ${p.days}-day period.`,
    params: [
      { key: 'max', label: 'Maximum on-call days', type: 'int', min: 1, max: 31 },
      { key: 'days', label: 'In any period of (days)', type: 'int', min: 2, max: 60 },
    ],
    defaults: { max: 4, days: 14 },
    single: false,
  },
  leave_buffer: {
    kind: 'roster',
    label: 'Not on call next to leave',
    describe: (p) => `Avoid rostering someone on call ${p.before} day(s) before their leave starts or ${p.after} day(s) after it ends.`,
    params: [
      { key: 'before', label: 'Days before leave', type: 'int', min: 0, max: 7 },
      { key: 'after', label: 'Days after leave', type: 'int', min: 0, max: 7 },
    ],
    defaults: { before: 1, after: 0 },
    single: true,
  },
  person_avoid_days: {
    kind: 'roster',
    label: 'Person not on certain weekdays',
    describe: (p, ctx) => `${personName(ctx, p.person_id)} is not rostered on ${(p.days || []).map(dayName).join(', ') || '(no days chosen)'}.`,
    params: [
      { key: 'person_id', label: 'Person', type: 'person' },
      { key: 'days', label: 'Days', type: 'days' },
    ],
    defaults: { person_id: null, days: [] },
    single: false,
  },
  person_prefer_days: {
    kind: 'roster',
    label: 'Person prefers certain weekdays',
    describe: (p, ctx) => `${personName(ctx, p.person_id)}'s weekday on-calls are put on ${(p.days || []).map(dayName).join(', ') || '(no days chosen)'} where possible.`,
    params: [
      { key: 'person_id', label: 'Person', type: 'person' },
      { key: 'days', label: 'Days', type: 'days' },
    ],
    defaults: { person_id: null, days: [] },
    single: false,
  },
};

export const ROSTER_ORDER_HELP = 'Preferences higher in the list win when two of them conflict. Each step up the list counts several times more than the one below it.';

export function dayName(d) {
  return ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][d];
}

function personName(ctx, id) {
  const p = ctx && ctx.people && ctx.people.find((x) => x.id === id);
  return p ? p.name : 'A person';
}

export function describeRule(rule, ctx) {
  const t = RULE_TYPES[rule.type];
  if (!t) return '';
  return t.describe({ ...t.defaults, ...(rule.params || {}) }, ctx);
}

// Rules installed on a fresh database, in priority order.
export function defaultRules() {
  const order = ['cover', 'max_off', 'weekend_block', 'fair_share', 'fair_holidays', 'spacing',
    'weekend_gap', 'max_weekends_month', 'regular_weekday', 'leave_buffer'];
  return order.map((type, i) => ({
    type, position: i + 1, enabled: true, params: { ...RULE_TYPES[type].defaults },
  }));
}
