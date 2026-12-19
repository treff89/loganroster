// Contact list for everyone on the roster.
import { store } from '../api.js';
import { h } from '../ui.js';
import { personName } from '../lib/roster-data.js';
import { fmt } from '../lib/dates.js';

export async function peopleView() {
  const people = store.data.people.filter((p) => p.status !== 'inactive' && p.status !== 'pending');
  return h('div', null,
    h('h1', null, 'People'),
    h('p', { class: 'muted' }, 'Registrars and PHOs on the roster. Contact details are only visible to signed-in, approved staff.'),
    h('div', { class: 'scroll' }, h('table', { class: 't' },
      h('thead', null, h('tr', null, h('th', null, 'Name'), h('th', null, 'Role'), h('th', null, 'Mobile'), h('th', null, 'E-mail'), h('th', null, 'On the roster'))),
      h('tbody', null, people.map((p) => h('tr', { class: p.id === store.me.id ? 'me' : '' },
        h('td', null, personName(p), p.is_admin ? h('span', { class: 'tag', style: { marginLeft: '6px' } }, 'admin') : null, p.status === 'invited' ? h('span', { class: 'tag', style: { marginLeft: '6px' } }, 'not yet signed in') : null),
        h('td', null, p.role === 'pho' ? 'PHO' : 'Registrar'),
        h('td', null, p.mobile ? h('a', { href: `tel:${p.mobile.replace(/\s/g, '')}` }, p.mobile) : ''),
        h('td', null, h('a', { href: `mailto:${p.email}` }, p.email)),
        h('td', { class: 'muted' }, p.in_roster === false ? 'No' : `${p.start_date ? 'from ' + fmt(p.start_date) + ' ' : ''}${p.end_date ? 'to ' + fmt(p.end_date) : ''}${!p.start_date && !p.end_date ? 'Whole term' : ''}${Number(p.fte) !== 1 ? `, FTE ${p.fte}` : ''}`)))))));
}
