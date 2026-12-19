// Admin tabs: rules, people, leave, public holidays, e-mail, settings.
import { sb, store, rpc, fn, loadAll } from '../api.js';
import { h, toast, errText, modal, confirmBox, fmtStamp, field } from '../ui.js';
import { fmt, fmtRange, diffDays, todayBrisbane, DOW_SHORT } from '../lib/dates.js';
import { personName } from '../lib/roster-data.js';
import { RULE_TYPES, describeRule, ROSTER_ORDER_HELP } from '../lib/rules.js';
import { holidaysBetween } from '../lib/holidays.js';
import { priorityList } from './leave.js';

const must = async (q) => { const { data, error } = await q; if (error) throw error; return data; };

// ------------------------------------------------------------------ rules

export async function rulesTab({ refresh }) {
  let rules = store.raw.rules.map((r) => ({ ...r, params: { ...RULE_TYPES[r.type]?.defaults, ...r.params } }));
  const removed = [];
  const root = h('div');
  const list = h('div');
  const people = store.data.people.filter((p) => p.in_roster !== false && p.status !== 'inactive');
  let dirty = false;
  const mark = () => { dirty = true; saveBtn.disabled = false; };

  const paramInput = (r, def) => {
    const v = r.params[def.key];
    if (def.type === 'int') {
      return h('label', null, h('span', null, def.label), h('input', { type: 'number', min: def.min, max: def.max, value: v, onchange: (e) => { r.params[def.key] = Math.max(def.min, Math.min(def.max, Number(e.target.value) || def.min)); mark(); draw(); } }));
    }
    if (def.type === 'bool') {
      return h('label', { class: 'inline' }, h('input', { type: 'checkbox', checked: !!v, onchange: (e) => { r.params[def.key] = e.target.checked; mark(); draw(); } }), def.label);
    }
    if (def.type === 'person') {
      return h('label', null, h('span', null, def.label), h('select', { onchange: (e) => { r.params[def.key] = e.target.value || null; mark(); draw(); } },
        h('option', { value: '' }, 'Choose'), people.map((p) => h('option', { value: p.id, selected: p.id === v }, personName(p)))));
    }
    if (def.type === 'days') {
      const order = [1, 2, 3, 4, 5, 6, 0];
      return h('div', null, h('div', { style: { fontSize: '14px', fontWeight: 600, marginBottom: '3px' } }, def.label), h('div', { class: 'days-pick' }, order.map((d) => {
        const on = (v || []).includes(d);
        return h('label', { class: on ? 'on' : '' }, h('input', { type: 'checkbox', checked: on, onchange: (e) => {
          const set = new Set(r.params[def.key] || []);
          e.target.checked ? set.add(d) : set.delete(d);
          r.params[def.key] = order.filter((x) => set.has(x));
          mark(); draw();
        } }), DOW_SHORT[d]);
      })));
    }
    return null;
  };

  function draw() {
    const groups = [
      ['structure', 'Structure'], ['booking', 'Booking limits (checked when leave is booked)'], ['roster', 'Roster preferences, in priority order'],
    ];
    list.replaceChildren();
    for (const [kind, title] of groups) {
      const items = rules.filter((r) => RULE_TYPES[r.type]?.kind === kind);
      list.appendChild(h('h3', null, title));
      if (kind === 'roster') list.appendChild(h('p', { class: 'muted' }, ROSTER_ORDER_HELP));
      items.forEach((r, idx) => {
        const t = RULE_TYPES[r.type];
        const pos = kind === 'roster' ? idx + 1 : '';
        const move = (dir) => () => {
          const all = rules.filter((x) => RULE_TYPES[x.type]?.kind === 'roster');
          const j = idx + dir;
          if (j < 0 || j >= all.length) return;
          const a = rules.indexOf(all[idx]), b = rules.indexOf(all[j]);
          [rules[a], rules[b]] = [rules[b], rules[a]];
          mark(); draw();
        };
        list.appendChild(h('div', { class: `rule${r.enabled ? '' : ' off'}` },
          h('div', { class: 'pos' }, pos),
          h('div', null,
            h('div', null, h('b', null, t.label), r.enabled ? null : h('span', { class: 'tag', style: { marginLeft: '6px' } }, 'off')),
            h('div', { class: 'muted', style: { fontSize: '13px' } }, describeRule(r, { people: people.map((p) => ({ id: p.id, name: personName(p) })) })),
            t.params.length ? h('div', { class: 'params' }, t.params.map((d) => paramInput(r, d))) : null),
          h('div', { class: 'ctl' },
            kind === 'roster' ? h('button', { class: 'small', title: 'Higher priority', onclick: move(-1), disabled: idx === 0 }, 'Up') : null,
            kind === 'roster' ? h('button', { class: 'small', title: 'Lower priority', onclick: move(1), disabled: idx === items.length - 1 }, 'Down') : null,
            r.type !== 'cover' ? h('button', { class: 'small', onclick: () => { r.enabled = !r.enabled; mark(); draw(); } }, r.enabled ? 'Turn off' : 'Turn on') : null,
            !t.single || kind === 'roster' ? h('button', { class: 'small danger', onclick: () => { rules = rules.filter((x) => x !== r); if (r.id) removed.push(r.id); mark(); draw(); } }, 'Remove') : null)));
      });
    }
  }

  const addSel = h('select', null, h('option', { value: '' }, 'Add a rule...'),
    Object.entries(RULE_TYPES).filter(([k, t]) => t.kind === 'roster').map(([k, t]) => h('option', { value: k }, t.label)));
  addSel.onchange = () => {
    const type = addSel.value;
    addSel.value = '';
    if (!type) return;
    if (RULE_TYPES[type].single && rules.some((r) => r.type === type)) { toast('That rule is already in the list; turn it on or change it there.', true); return; }
    rules.push({ type, enabled: true, params: JSON.parse(JSON.stringify(RULE_TYPES[type].defaults)) });
    mark(); draw();
  };
  const saveBtn = h('button', { class: 'primary', disabled: true }, 'Save rules');
  saveBtn.onclick = async () => {
    for (const r of rules) {
      if ((r.type === 'person_avoid_days' || r.type === 'person_prefer_days') && r.enabled && (!r.params.person_id || !(r.params.days || []).length)) {
        toast(`"${RULE_TYPES[r.type].label}" needs a person and at least one day.`, true); return;
      }
    }
    saveBtn.disabled = true;
    try {
      if (removed.length) await must(sb.from('rules').delete().in('id', removed));
      const now = new Date().toISOString();
      const rows = rules.map((r, i) => ({ ...(r.id ? { id: r.id } : {}), type: r.type, enabled: r.enabled, params: r.params, position: i + 1, updated_at: now }));
      const withId = rows.filter((r) => r.id), noId = rows.filter((r) => !r.id);
      if (withId.length) await must(sb.from('rules').upsert(withId));
      if (noId.length) await must(sb.from('rules').insert(noId));
      await loadAll();
      dirty = false;
      const go = await confirmBox('Rules saved', 'Recalculate the roster with the new rules now? (Nothing changes for staff until you publish.)', 'Go to Recalculate');
      if (go) location.hash = '#/admin/roster'; else refresh();
    } catch (e) { toast(errText(e), true); saveBtn.disabled = false; }
  };
  root.append(
    h('p', null, 'Change, turn off, add or reorder rules, then save. Saving does not change the roster by itself: recalculate on the Roster tab, review, and publish.'),
    list,
    h('div', { class: 'btns', style: { marginTop: '14px' } }, addSel, saveBtn, h('button', { onclick: refresh }, 'Undo unsaved changes')),
    h('p', { class: 'muted' }, 'Fatigue limits from the current Medical Officers\' certified agreement or local policy can be set with "Limit on-calls in a period", "Spread on-call days apart" and "Limit weekends per month". Check the figures against the agreement in force.'));
  draw();
  window.onbeforeunload = () => (dirty ? true : undefined);
  return root;
}

// ------------------------------------------------------------------ people

function personForm(p = {}) {
  const f = {
    first_name: h('input', { type: 'text', value: p.first_name || '' }),
    surname: h('input', { type: 'text', value: p.surname || '' }),
    email: h('input', { type: 'email', value: p.email || '' }),
    mobile: h('input', { type: 'tel', value: p.mobile || '' }),
    role: h('select', null, h('option', { value: 'registrar', selected: p.role !== 'pho' }, 'Registrar'), h('option', { value: 'pho', selected: p.role === 'pho' }, 'PHO')),
    fte: h('input', { type: 'number', step: '0.1', min: '0.1', max: '1', value: p.fte ?? 1 }),
    start_date: h('input', { type: 'date', value: p.start_date || '' }),
    end_date: h('input', { type: 'date', value: p.end_date || '' }),
    in_roster: h('input', { type: 'checkbox', checked: p.in_roster !== false }),
    is_admin: h('input', { type: 'checkbox', checked: !!p.is_admin }),
    c_weekday: h('input', { type: 'number', step: '1', value: p.credit?.weekday || 0 }),
    c_weekend: h('input', { type: 'number', step: '1', value: p.credit?.weekend || 0 }),
    c_holiday: h('input', { type: 'number', step: '1', value: p.credit?.holiday || 0 }),
  };
  const el = h('div', null,
    h('div', { class: 'row' }, field('First name', f.first_name), field('Surname', f.surname)),
    h('div', { class: 'row' }, field('E-mail', f.email), field('Mobile', f.mobile, 'Optional; they add it themselves.')),
    h('div', { class: 'row' }, field('Role', f.role), field('FTE', f.fte, '1 = full time')),
    h('div', { class: 'row' }, field('On the roster from', f.start_date, 'Blank = start of term'), field('Until', f.end_date, 'Blank = end of term')),
    h('label', { class: 'inline' }, f.in_roster, 'Takes part in on-call'),
    h('label', { class: 'inline' }, f.is_admin, 'Admin'),
    h('details', { style: { margin: '10px 0' } }, h('summary', null, 'Carried-over balance from earlier terms'),
      h('p', { class: 'muted' }, 'Positive numbers mean they did more than their share before, so they get fewer now; negative means fewer before.'),
      h('div', { class: 'row' }, field('Weekdays', f.c_weekday), field('Weekend days', f.c_weekend), field('Public holidays', f.c_holiday))));
  const value = () => ({
    first_name: f.first_name.value.trim(), surname: f.surname.value.trim(), email: f.email.value.trim().toLowerCase(),
    mobile: f.mobile.value.trim() || null, role: f.role.value, fte: Math.min(1, Math.max(0.1, Number(f.fte.value) || 1)),
    start_date: f.start_date.value || null, end_date: f.end_date.value || null, in_roster: f.in_roster.checked, is_admin: f.is_admin.checked,
    credit: { weekday: Number(f.c_weekday.value) || 0, weekend: Number(f.c_weekend.value) || 0, holiday: Number(f.c_holiday.value) || 0 },
  });
  return { el, value };
}

export async function peopleTab({ refresh }) {
  const root = h('div');
  const people = store.raw.people;
  const statusTag = (p) => ({
    active: h('span', { class: 'tag good' }, 'active'), invited: h('span', { class: 'tag warn' }, p.invited_at ? `invited ${fmtStamp(p.invited_at)}` : 'not invited'),
    pending: h('span', { class: 'tag bad' }, 'needs approval'), inactive: h('span', { class: 'tag' }, 'inactive'),
  }[p.status]);
  const invite = (p) => async (e) => {
    e.target.disabled = true;
    try { await fn('admin', { action: 'invite', person_id: p.id }); toast(`Invitation e-mailed to ${p.email}.`); await refresh(); } catch (err) { toast(errText(err), true); e.target.disabled = false; }
  };
  const edit = (p) => async () => {
    const form = personForm(p);
    const res = await modal(p.id ? `Edit ${personName(p)}` : 'Add a person', (close) => {
      const sendInvite = h('input', { type: 'checkbox', checked: true });
      return h('div', null, form.el,
        !p.id ? h('label', { class: 'inline' }, sendInvite, 'E-mail them an invitation now') : null,
        h('div', { class: 'btns' }, h('button', { class: 'primary', onclick: () => close({ v: form.value(), invite: !p.id && sendInvite.checked }) }, 'Save'), h('button', { onclick: () => close(null) }, 'Cancel')));
    });
    if (!res) return;
    const v = res.v;
    if (!v.first_name || !v.surname || !/@/.test(v.email)) { toast('First name, surname and e-mail are needed.', true); return; }
    try {
      let saved;
      if (p.id) saved = await must(sb.from('people').update(v).eq('id', p.id).select().single());
      else saved = await must(sb.from('people').insert({ ...v, status: 'invited' }).select().single());
      if (res.invite) { await fn('admin', { action: 'invite', person_id: saved.id }); toast(`Saved, and invitation e-mailed to ${v.email}.`); } else toast('Saved.');
      await refresh();
    } catch (e) { toast(/duplicate|unique/i.test(errText(e)) ? 'Someone already has that e-mail address.' : errText(e), true); }
  };
  const setStatus = (p, status) => async () => {
    try { await must(sb.from('people').update({ status }).eq('id', p.id)); toast('Updated.'); await refresh(); } catch (e) { toast(errText(e), true); }
  };
  const removeLogin = (p) => async () => {
    if (!(await confirmBox('Remove login', `Remove ${personName(p)}'s login? Their roster history stays; they will no longer be able to sign in or receive e-mails.`, 'Remove login', true))) return;
    try { await fn('admin', { action: 'remove_login', person_id: p.id }); toast('Login removed.'); await refresh(); } catch (e) { toast(errText(e), true); }
  };
  const del = (p) => async () => {
    const used = store.raw.assignments.some((a) => a.person_id === p.id);
    if (used) { toast('This person has roster history; take them off the roster or switch them to inactive instead.', true); return; }
    if (!(await confirmBox('Delete person', `Delete ${personName(p)} completely?`, 'Delete', true))) return;
    try {
      if (p.user_id) await fn('admin', { action: 'remove_login', person_id: p.id });
      await must(sb.from('people').delete().eq('id', p.id));
      await refresh();
    } catch (e) { toast(errText(e), true); }
  };

  const pending = people.filter((p) => p.status === 'pending');
  if (pending.length) {
    root.appendChild(h('div', { class: 'note warn' }, h('b', null, 'New registrations to approve'),
      pending.map((p) => h('div', { class: 'btns' }, `${personName(p)} (${p.email}, ${p.mobile || 'no mobile'}, ${p.role === 'pho' ? 'PHO' : 'registrar'})`,
        h('button', { class: 'small primary', onclick: setStatus(p, 'active') }, 'Approve'),
        h('button', { class: 'small', onclick: edit(p) }, 'Edit'),
        h('button', { class: 'small danger', onclick: del(p) }, 'Reject')))));
  }
  const notInvited = people.filter((p) => p.status === 'invited' && !p.invited_at);
  root.append(
    h('div', { class: 'btns' }, h('button', { class: 'primary', onclick: edit({}) }, 'Add a person'),
      notInvited.length ? h('button', { onclick: async (e) => {
        if (!(await confirmBox('Send invitations', `E-mail invitations to ${notInvited.length} people who have not been invited yet?`, 'Send'))) return;
        e.target.disabled = true;
        let n = 0;
        for (const p of notInvited) { try { await fn('admin', { action: 'invite', person_id: p.id }); n++; } catch (err) { toast(`${p.email}: ${errText(err)}`, true); } }
        toast(`${n} invitation${n === 1 ? '' : 's'} sent.`); await refresh();
      } }, `Invite all not yet invited (${notInvited.length})`) : null),
    h('p', { class: 'muted' }, 'Add people with their name and e-mail; the invitation e-mail lets them confirm the account, add their mobile and choose a password. People can also register themselves; you then approve them here.'),
    h('div', { class: 'scroll' }, h('table', { class: 't' },
      h('thead', null, h('tr', null, h('th', null, 'Name'), h('th', null, 'E-mail'), h('th', null, 'Mobile'), h('th', null, 'Role'), h('th', { class: 'n' }, 'FTE'), h('th', null, 'Dates'), h('th', null, 'Status'), h('th', null, ''))),
      h('tbody', null, people.filter((p) => p.status !== 'pending').map((p) => h('tr', { style: p.in_roster === false || p.status === 'inactive' ? { color: 'var(--muted)' } : null },
        h('td', null, personName(p), p.is_admin ? h('span', { class: 'tag', style: { marginLeft: '6px' } }, 'admin') : null, p.in_roster === false ? h('span', { class: 'tag', style: { marginLeft: '6px' } }, 'not on call') : null),
        h('td', null, p.email), h('td', null, p.mobile || ''), h('td', null, p.role === 'pho' ? 'PHO' : 'Registrar'), h('td', { class: 'n' }, p.fte),
        h('td', { style: { fontSize: '13px' } }, p.start_date || p.end_date ? `${p.start_date ? fmt(p.start_date) : 'start'} to ${p.end_date ? fmt(p.end_date) : 'end'}` : 'Whole term'),
        h('td', null, statusTag(p)),
        h('td', { style: { whiteSpace: 'nowrap' } },
          h('button', { class: 'small', onclick: edit(p) }, 'Edit'), ' ',
          p.status === 'invited' ? h('button', { class: 'small', onclick: invite(p) }, p.invited_at ? 'Resend invite' : 'Invite') : null, ' ',
          p.status === 'active' && p.id !== store.me.id ? h('button', { class: 'small', onclick: setStatus(p, 'inactive') }, 'Switch off') : null,
          p.status === 'inactive' ? h('button', { class: 'small', onclick: setStatus(p, p.user_id ? 'active' : 'invited') }, 'Switch on') : null, ' ',
          p.user_id && p.id !== store.me.id ? h('button', { class: 'small danger', onclick: removeLogin(p) }, 'Remove login') : null, ' ',
          p.id !== store.me.id ? h('button', { class: 'small danger', onclick: del(p) }, 'Delete') : null)))))));

  // priority list for leave clashes
  const order = priorityList().map((p) => p.id);
  const plBox = h('div');
  const drawPl = () => plBox.replaceChildren(h('ol', null, order.map((id, i) => h('li', null, personName(store.data.byId.get(id)), ' ',
    h('button', { class: 'small', disabled: i === 0, onclick: () => { [order[i - 1], order[i]] = [order[i], order[i - 1]]; drawPl(); } }, 'Up'), ' ',
    h('button', { class: 'small', disabled: i === order.length - 1, onclick: () => { [order[i + 1], order[i]] = [order[i], order[i + 1]]; drawPl(); } }, 'Down')))));
  drawPl();
  root.append(h('h2', null, 'Priority list for leave clashes'),
    h('p', { class: 'muted' }, 'Used only when a requests window is set (Leave tab). Everyone can see this list. Winners of a clash move to the bottom automatically.'),
    plBox,
    h('div', { class: 'btns' },
      h('button', { onclick: () => { for (let i = order.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [order[i], order[j]] = [order[j], order[i]]; } drawPl(); } }, 'Shuffle'),
      h('button', { onclick: () => { order.push(order.shift()); drawPl(); } }, 'Rotate by one'),
      h('button', { class: 'primary', onclick: async () => { try { await must(sb.from('settings').update({ priority_order: order }).eq('id', 1)); toast('Priority list saved.'); await refresh(); } catch (e) { toast(errText(e), true); } } }, 'Save priority list')));
  return root;
}

// ------------------------------------------------------------------ leave

const toLocalInput = (ts) => {
  if (!ts) return '';
  const d = new Date(new Date(ts).toLocaleString('en-US', { timeZone: 'Australia/Brisbane' }));
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
};
const fromLocalInput = (v) => (v ? new Date(`${v}:00+10:00`).toISOString() : null); // Queensland has no daylight saving

export async function leaveTab({ refresh }) {
  const s = store.raw.settings;
  const root = h('div');
  const today = todayBrisbane();
  const nm = (id) => personName(store.data.byId.get(id));
  const pending = store.raw.leave.filter((l) => l.status === 'pending');
  const decide = (l, ok) => async () => {
    try { await rpc('decide_leave', { p_id: l.id, p_approve: ok }); toast(ok ? 'Approved.' : 'Declined.'); await refresh(); } catch (e) { toast(errText(e), true); }
  };
  root.appendChild(h('h2', { style: { marginTop: 0 } }, 'Requests waiting for you'));
  root.appendChild(pending.length ? h('div', { class: 'scroll' }, h('table', { class: 't' },
    h('tbody', null, pending.map((l) => h('tr', null, h('td', null, nm(l.person_id)), h('td', null, fmtRange(l.start_date, l.end_date)), h('td', null, l.kind, l.note ? h('div', { class: 'muted' }, l.note) : null),
      h('td', { class: 'muted' }, 'Over the limit or clashes with their on-call. If you approve, recalculate the roster afterwards.'),
      h('td', { style: { whiteSpace: 'nowrap' } }, h('button', { class: 'small primary', onclick: decide(l, true) }, 'Approve'), ' ', h('button', { class: 'small', onclick: decide(l, false) }, 'Decline'))))))) : h('p', { class: 'muted' }, 'None.'));

  // requests window
  const opens = h('input', { type: 'datetime-local', value: toLocalInput(s.leave_opens_at) });
  const closes = h('input', { type: 'datetime-local', value: toLocalInput(s.ballot_closes_at) });
  const ballots = store.raw.leave.filter((l) => l.status === 'ballot');
  root.append(h('h2', null, 'Opening date and requests window'),
    h('p', null, 'Optional. Before the opening date nobody can book leave. Requests made between opening and the window closing are treated as simultaneous; when it closes, clashes over the limit are settled by the priority list (People tab), and each winner moves to the bottom. After that, first come, first served. Times are Brisbane time.'),
    h('div', { class: 'row' }, field('Leave opens', opens), field('Requests window closes', closes)),
    s.ballot_resolved_at ? h('p', { class: 'muted' }, `Last window settled ${fmtStamp(s.ballot_resolved_at)}. Setting a new closing time starts a new window.`) : null,
    h('div', { class: 'btns' },
      h('button', { class: 'primary', onclick: async () => {
        const o = fromLocalInput(opens.value), c = fromLocalInput(closes.value);
        if (o && c && c <= o) { toast('The window must close after it opens.', true); return; }
        const patch = { leave_opens_at: o, ballot_closes_at: c };
        if (c && c !== s.ballot_closes_at) patch.ballot_resolved_at = null;
        try { await must(sb.from('settings').update(patch).eq('id', 1)); toast('Saved.'); await refresh(); } catch (e) { toast(errText(e), true); }
      } }, 'Save dates'),
      h('button', { onclick: async () => { try { await must(sb.from('settings').update({ leave_opens_at: null, ballot_closes_at: null }).eq('id', 1)); await refresh(); } catch (e) { toast(errText(e), true); } } }, 'Clear (first come, first served)'),
      ballots.length ? h('button', { onclick: async () => {
        if (!(await confirmBox('Settle now', `Settle the ${ballots.length} window requests now, before the closing time?`, 'Settle now'))) return;
        try { const r = await rpc('resolve_ballot'); toast(`${r.approved} approved, ${r.declined} declined.`); await refresh(); } catch (e) { toast(errText(e), true); }
      } }, `Settle ${ballots.length} requests now`) : null));

  const all = [...store.raw.leave].sort((a, b) => a.start_date.localeCompare(b.start_date));
  root.append(h('h2', null, 'All leave'),
    h('p', { class: 'muted' }, 'To book for someone (including over the limit or in the past), use the Leave page and choose them under "Booking for".'),
    h('div', { class: 'scroll' }, h('table', { class: 't' },
      h('thead', null, h('tr', null, h('th', null, 'Name'), h('th', null, 'Dates'), h('th', { class: 'n' }, 'Days'), h('th', null, 'Type'), h('th', null, 'Status'), h('th', null, 'Booked'), h('th', null, ''))),
      h('tbody', null, all.map((l) => h('tr', { style: l.end_date < today ? { color: 'var(--muted)' } : null },
        h('td', null, nm(l.person_id)), h('td', null, fmtRange(l.start_date, l.end_date)), h('td', { class: 'n' }, diffDays(l.start_date, l.end_date) + 1),
        h('td', null, l.kind, l.note ? h('div', { class: 'muted', style: { fontSize: '12px' } }, l.note) : null),
        h('td', null, l.status, l.decision_note ? h('div', { class: 'muted', style: { fontSize: '12px' } }, l.decision_note) : null),
        h('td', { class: 'muted', style: { whiteSpace: 'nowrap' } }, fmtStamp(l.created_at)),
        h('td', { style: { whiteSpace: 'nowrap' } },
          l.status !== 'approved' ? h('button', { class: 'small', onclick: decide(l, true) }, 'Approve') : null, ' ',
          h('button', { class: 'small danger', onclick: async () => {
            if (!(await confirmBox('Delete leave', `Delete ${nm(l.person_id)}'s leave ${fmtRange(l.start_date, l.end_date)}?`, 'Delete', true))) return;
            try { await rpc('cancel_leave', { p_id: l.id }); await refresh(); } catch (e) { toast(errText(e), true); }
          } }, 'Delete'))))))));
  return root;
}

// ------------------------------------------------------------------ holidays

export async function holidaysTab({ refresh }) {
  const s = store.raw.settings;
  const root = h('div');
  const date = h('input', { type: 'date', min: s.period_start, max: s.period_end });
  const name = h('input', { type: 'text', placeholder: 'Name' });
  root.append(
    h('p', null, 'Queensland public holidays in the roster period. They count in their own column of the tally and are shared out by the public holiday rule. Edit them if Queensland Health observes a different day.'),
    h('table', { class: 't', style: { maxWidth: '560px' } }, h('tbody', null, store.raw.holidays.map((x) => h('tr', null, h('td', null, fmt(x.date)), h('td', null, x.name),
      h('td', null, h('button', { class: 'small danger', onclick: async () => { try { await must(sb.from('holidays').delete().eq('date', x.date)); await refresh(); } catch (e) { toast(errText(e), true); } } }, 'Remove')))))),
    h('div', { class: 'row', style: { maxWidth: '560px', marginTop: '12px' } }, field('Date', date), field('Name', name)),
    h('div', { class: 'btns' },
      h('button', { class: 'primary', onclick: async () => {
        if (!date.value || !name.value.trim()) { toast('Date and name, please.', true); return; }
        try { await must(sb.from('holidays').upsert({ date: date.value, name: name.value.trim() })); await refresh(); } catch (e) { toast(errText(e), true); }
      } }, 'Add'),
      h('button', { onclick: async () => {
        const list = holidaysBetween(s.period_start, s.period_end);
        if (!(await confirmBox('Reset holidays', h('div', null, h('p', null, 'Replace the list with the Queensland statewide public holidays for the period:'), h('ul', null, list.map((x) => h('li', null, `${fmt(x.date)}: ${x.name}`)))), 'Replace'))) return;
        try { await must(sb.from('holidays').delete().gte('date', '1900-01-01')); if (list.length) await must(sb.from('holidays').insert(list)); await refresh(); } catch (e) { toast(errText(e), true); }
      } }, 'Reset to Queensland holidays')),
    h('p', { class: 'muted' }, 'After changing holidays, recalculate the roster (Roster tab) so the public holiday share is updated.'));
  return root;
}

// ------------------------------------------------------------------ e-mail

export async function emailTab({ refresh }) {
  const root = h('div');
  const [dist, outbox, events] = await Promise.all([
    must(sb.from('distribution').select('*').order('created_at')),
    must(sb.from('outbox').select('id, created_at, kind, to_email, subject, status, error, sent_at, attach_pdf').order('id', { ascending: false }).limit(200)),
    must(sb.from('events').select('id, created_at, kind, status, tries, error').neq('status', 'done').order('id', { ascending: false }).limit(50)),
  ]);
  const email = h('input', { type: 'email', placeholder: 'e.g. switchboard address' });
  const label = h('input', { type: 'text', placeholder: 'Label, e.g. Switchboard' });
  root.append(
    h('h2', { style: { marginTop: 0 } }, 'Distribution list'),
    h('p', null, 'These addresses get the roster with the PDF when it is published and after every change or swap, as well as all registered staff.'),
    h('table', { class: 't', style: { maxWidth: '720px' } }, h('tbody', null, dist.map((d) => h('tr', { style: d.active ? null : { color: 'var(--muted)' } }, h('td', null, d.email), h('td', null, d.label || ''),
      h('td', { style: { whiteSpace: 'nowrap' } },
        h('button', { class: 'small', onclick: async () => { await must(sb.from('distribution').update({ active: !d.active }).eq('id', d.id)); refresh(); } }, d.active ? 'Pause' : 'Resume'), ' ',
        h('button', { class: 'small danger', onclick: async () => { await must(sb.from('distribution').delete().eq('id', d.id)); refresh(); } }, 'Remove')))))),
    h('div', { class: 'row', style: { maxWidth: '720px', marginTop: '10px' } }, field('E-mail', email), field('Label', label)),
    h('div', { class: 'btns' },
      h('button', { class: 'primary', onclick: async () => {
        if (!/@/.test(email.value)) { toast('Enter an e-mail address.', true); return; }
        try { await must(sb.from('distribution').insert({ email: email.value.trim().toLowerCase(), label: label.value.trim() || null })); refresh(); } catch (e) { toast(/duplicate|unique/i.test(errText(e)) ? 'Already on the list.' : errText(e), true); }
      } }, 'Add'),
      h('button', { onclick: async (e) => { e.target.disabled = true; try { await fn('admin', { action: 'test_email', to: store.me.email }); toast(`Test e-mail sent to ${store.me.email}.`); } catch (err) { toast(errText(err), true); } e.target.disabled = false; } }, 'Send me a test e-mail')),
    events.length ? h('div', { class: 'note warn' }, h('b', null, 'Notifications not yet sent'),
      h('ul', null, events.map((e) => h('li', null, `${fmtStamp(e.created_at)}: ${e.kind}, ${e.status}${e.tries ? `, ${e.tries} tries` : ''}${e.error ? `: ${e.error}` : ''}`))),
      h('button', { class: 'small', onclick: async () => { try { await fn('admin', { action: 'retry' }); toast('Queued again.'); } catch (err) { toast(errText(err), true); } } }, 'Retry failed')) : null,
    h('h2', null, 'Sent e-mails'),
    h('p', { class: 'muted' }, 'The last 200 e-mails. Sign-in codes and invitation links are not stored.'),
    h('div', { class: 'scroll' }, h('table', { class: 't' },
      h('thead', null, h('tr', null, h('th', null, 'When'), h('th', null, 'To'), h('th', null, 'Subject'), h('th', null, 'Status'))),
      h('tbody', null, outbox.map((o) => h('tr', null, h('td', { style: { whiteSpace: 'nowrap' } }, fmtStamp(o.created_at)), h('td', null, o.to_email),
        h('td', null, o.subject, o.attach_pdf ? h('span', { class: 'tag', style: { marginLeft: '6px' } }, 'PDF') : null),
        h('td', null, h('span', { class: `tag ${o.status === 'sent' ? 'good' : o.status === 'error' ? 'bad' : 'warn'}`, title: o.error || '' }, o.status))))))));
  return root;
}

// ------------------------------------------------------------------ settings

export async function settingsTab({ refresh }) {
  const s = store.raw.settings;
  const f = {
    dept_name: h('input', { type: 'text', value: s.dept_name }),
    period_start: h('input', { type: 'date', value: s.period_start }),
    period_end: h('input', { type: 'date', value: s.period_end }),
    priority_base: h('select', null, [[2, 'Gentle (each step counts 2 times the next)'], [4, 'Normal (4 times)'], [10, 'Strict (10 times)'], [50, 'Very strict (50 times)']].map(([v, l]) => h('option', { value: v, selected: Number(s.priority_base) === v }, l))),
    swap_needs_admin: h('input', { type: 'checkbox', checked: s.swap_needs_admin }),
    include_mobile_pdf: h('input', { type: 'checkbox', checked: s.include_mobile_pdf }),
  };
  const save = h('button', { class: 'primary' }, 'Save settings');
  save.onclick = async () => {
    if (f.period_end.value < f.period_start.value) { toast('The end is before the start.', true); return; }
    if ((f.period_start.value !== s.period_start || f.period_end.value !== s.period_end) && s.published_version > 0
      && !(await confirmBox('Change the period', 'The roster is already published. Changing the dates keeps existing days but you will need to recalculate and publish for any new days.', 'Change dates'))) return;
    try {
      await must(sb.from('settings').update({
        dept_name: f.dept_name.value.trim() || s.dept_name, period_start: f.period_start.value, period_end: f.period_end.value,
        priority_base: Number(f.priority_base.value), swap_needs_admin: f.swap_needs_admin.checked, include_mobile_pdf: f.include_mobile_pdf.checked,
        updated_at: new Date().toISOString(),
      }).eq('id', 1));
      toast('Saved.');
      await refresh();
    } catch (e) { toast(errText(e), true); }
  };
  return h('div', { style: { maxWidth: '640px' } },
    field('Department name', f.dept_name),
    h('div', { class: 'row' }, field('Roster starts', f.period_start), field('Roster ends', f.period_end)),
    field('How strongly rule order counts', f.priority_base, 'With "strict", a higher rule almost always wins over all lower ones; with "gentle", several lower-rule problems can outweigh one higher-rule problem.'),
    h('label', { class: 'inline' }, f.swap_needs_admin, 'Swaps need admin approval after the colleague accepts'),
    h('br'),
    h('label', { class: 'inline' }, f.include_mobile_pdf, 'Show mobile numbers on the PDF, text and Excel files'),
    h('div', { class: 'btns' }, save));
}
