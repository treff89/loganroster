// Tally table: everyone's weekdays, weekends and public holidays, with swap asterisks.
import { h } from '../ui.js';
import { computeTally } from '../lib/tally.js';
import { fmt } from '../lib/dates.js';
import { swapText } from '../lib/roster-data.js';

// The roster as allocated, before any approved swaps were applied.
export function allocatedBeforeSwaps(assign, swaps) {
  const a = JSON.parse(JSON.stringify(assign));
  const sorted = [...swaps].filter((s) => s.status === 'approved').sort((x, y) => (y.applied_version || 0) - (x.applied_version || 0));
  for (const s of sorted) {
    for (const d of s.give || []) a[d] = (a[d] || []).map((id) => (id === s.counterpart ? s.proposer : id));
    for (const d of s.take || []) a[d] = (a[d] || []).map((id) => (id === s.proposer ? s.counterpart : id));
  }
  return a;
}

const n1 = (x) => (Math.round(x * 10) / 10).toFixed(1);
const signed = (x) => (x > 0.05 ? `+${n1(x)}` : x < -0.05 ? n1(x) : '0.0');

export function tallyTable(data, { meId, compare, showDone = true } = {}) {
  const rows = data.tally.filter((t) => t.inRoster || t.total);
  if (!rows.length) return h('p', { class: 'muted' }, 'No on-call days allocated yet.');
  const before = data.swaps.length ? computeTally(data.engineInput, allocatedBeforeSwaps(data.assign, data.swaps)) : null;
  const beforeBy = new Map((before || []).map((t) => [t.id, t]));
  const cmpBy = compare ? new Map(compare.map((t) => [t.id, t])) : null;
  const person = (id) => data.byId.get(id) || {};

  const body = rows.map((t) => {
    const p = person(t.id);
    let star = null;
    if (t.swaps.length) {
      const b = beforeBy.get(t.id);
      star = h('span', { class: 'tip', tabindex: 0, 'aria-label': 'Swap details' }, '*',
        h('span', { class: 'tipbox' },
          h('b', null, 'Swaps'),
          h('ul', { style: { margin: '4px 0 6px', paddingLeft: '18px' } }, t.swaps.map((s) => h('li', null, swapText(s, data.byId, (d) => fmt(d))))),
          b ? h('div', null, `As allocated: ${b.weekday} weekdays, ${b.weekend} weekend days, ${b.holiday} public holidays, ${b.total} total. After swaps (shown in the table): ${t.weekday}, ${t.weekend}, ${t.holiday}, ${t.total}.`) : null,
          h('div', { class: 'muted' }, 'Full history is on the Log page.')));
    }
    const cmp = cmpBy && cmpBy.get(t.id);
    const delta = (k) => (cmp && cmp[k] !== t[k] ? h('small', { class: 'muted' }, ` (was ${cmp[k]})`) : null);
    const why = h('details', null, h('summary', null, t.name, star),
      h('div', { class: 'muted', style: { fontSize: '13px', maxWidth: '520px' } },
        `Fair share ${n1(t.target)} days: FTE ${p.fte ?? 1} for the days ${t.name.split(' ')[0]} is on the roster`
          + `${p.start_date || p.end_date ? ` (${p.start_date ? 'from ' + fmt(p.start_date) : ''}${p.end_date ? ' to ' + fmt(p.end_date) : ''})` : ''}. `
          + `Split as ${n1(t.targetCat[0])} weekdays, ${n1(t.targetCat[1])} weekend days, ${n1(t.targetCat[2])} public holidays.`
          + (p.credit && Object.values(p.credit).some((x) => Number(x)) ? ` Includes a carried-over balance from earlier terms (weekdays ${p.credit.weekday || 0}, weekend days ${p.credit.weekend || 0}, public holidays ${p.credit.holiday || 0}).` : '')
          + (t.leaveDays ? ` ${t.leaveDays} leave day${t.leaveDays === 1 ? '' : 's'} in the period.` : '')));
    return h('tr', { class: t.id === meId ? 'me' : '' },
      h('td', null, why),
      h('td', null, p.role === 'pho' ? 'PHO' : 'Registrar'),
      h('td', { class: 'n' }, t.weekday, delta('weekday')),
      h('td', { class: 'n' }, t.weekend, h('small', { class: 'muted' }, ` (${t.weekends})`), delta('weekend')),
      h('td', { class: 'n' }, t.holiday, delta('holiday')),
      h('td', { class: 'n' }, h('b', null, t.total), delta('total')),
      h('td', { class: 'n muted' }, n1(t.target)),
      h('td', { class: 'n' }, signed(t.diff)),
      showDone ? h('td', { class: 'n muted' }, t.done) : null,
      h('td', { class: 'n muted' }, t.leaveDays));
  });

  const totals = rows.map((t) => t.total);
  const devs = rows.filter((t) => t.inRoster).map((t) => t.diff);
  const spread = devs.length ? Math.max(...devs) - Math.min(...devs) : 0;
  return h('div', null,
    h('div', { class: 'scroll' }, h('table', { class: 't' },
      h('thead', null, h('tr', null,
        h('th', null, 'Name'), h('th', null, 'Role'), h('th', { class: 'n' }, 'Weekdays'),
        h('th', { class: 'n', title: 'Friday to Sunday days (number of weekends)' }, 'Weekend days (weekends)'),
        h('th', { class: 'n' }, 'Public holidays'), h('th', { class: 'n' }, 'Total'), h('th', { class: 'n' }, 'Fair share'),
        h('th', { class: 'n', title: 'Total minus fair share' }, 'Difference'),
        showDone ? h('th', { class: 'n', title: 'On-call days already worked' }, 'Done') : null,
        h('th', { class: 'n' }, 'Leave days'))),
      h('tbody', null, body))),
    h('p', { class: 'muted', style: { fontSize: '13px', marginTop: '6px' } },
      `Weekdays are Monday to Thursday; weekend days are Friday to Sunday. Public holidays are counted only in their own column. `
      + `Fair share is pro-rata for FTE and dates on the roster. Spread between the most and least rostered person, relative to fair share: ${n1(spread)} days `
      + `(totals ${Math.min(...totals)} to ${Math.max(...totals)}). * marks a swap; hover or tap it for details. Click a name for how the share is worked out.`));
}
