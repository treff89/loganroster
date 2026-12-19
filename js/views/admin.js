// Admin area. Roster tab: generate a working copy, review it (rule report, independent hard-rule
// check, fairness, differences from the published roster), edit days, then publish.
import { sb, store, rpc, loadAll } from '../api.js';
import { h, set, toast, errText, modal, confirmBox, fmtStamp } from '../ui.js';
import { calendar } from '../calendar.js';
import { fmt, fmtRange, todayBrisbane, addDays } from '../lib/dates.js';
import { buildRosterData, personName } from '../lib/roster-data.js';
import { verifyRoster } from '../lib/verify.js';
import { evaluate } from '../lib/engine.js';
import { RULE_TYPES } from '../lib/rules.js';
import { runSolver, THOROUGHNESS } from '../solver.js';
import { tallyTable } from './tally.js';
import { downloadButtons } from '../exports.js';
import { rulesTab, peopleTab, leaveTab, holidaysTab, emailTab, settingsTab } from './admin-more.js';

const TABS = [
  ['roster', 'Roster'], ['rules', 'Rules'], ['people', 'People'], ['leave', 'Leave'],
  ['holidays', 'Public holidays'], ['email', 'E-mail'], ['settings', 'Settings'],
];

export async function adminView({ args, refresh }) {
  const tab = args[0] || 'roster';
  const root = h('div');
  root.appendChild(h('h1', null, 'Admin'));
  const banner = testDataBanner();
  if (banner) root.appendChild(banner);
  root.appendChild(h('div', { class: 'tabs' }, TABS.map(([k, l]) => h('a', { href: `#/admin/${k}`, class: k === tab ? 'on' : '' }, l))));
  const body = h('div');
  root.appendChild(body);
  const fnTab = { roster: rosterTab, rules: rulesTab, people: peopleTab, leave: leaveTab, holidays: holidaysTab, email: emailTab, settings: settingsTab }[tab] || rosterTab;
  body.appendChild(await fnTab({ refresh }));
  return root;
}

// ------------------------------------------------------------------ test data

// The trial department used while the site was built (brisbaneserver+lrt-...@gmail.com).
export const isTestPerson = (p) => /^brisbaneserver\+lrt-.*@gmail\.com$/i.test(p.email || '');

// Shown on every admin tab while test people exist; gone once they have been removed.
function testDataBanner() {
  const test = store.raw.people.filter(isTestPerson);
  if (!test.length) return null;
  const btn = h('button', { class: 'primary danger-fill' }, 'Delete the test data');
  btn.onclick = async () => {
    const ok = await modal('Delete the test data', (close) => {
      const typed = h('input', { type: 'text', autocomplete: 'off', placeholder: 'DELETE' });
      const go = h('button', { class: 'primary danger-fill', disabled: true, onclick: () => close(true) }, 'Delete for good');
      typed.oninput = () => { go.disabled = typed.value.trim().toUpperCase() !== 'DELETE'; };
      return h('div', { style: { maxWidth: '560px' } },
        h('p', null, 'This removes:'),
        h('ul', null,
          h('li', null, `the ${test.length} test people (${test.map(personName).join(', ')}), their logins and their leave;`),
          h('li', null, 'the trial roster with all its versions, swaps and working copy;'),
          h('li', null, 'the activity log and the sent e-mail log.')),
        h('p', null, 'It keeps real people, their leave, the rules, public holidays, settings and the distribution list. It cannot be undone.'),
        isTestPerson(store.me) ? h('div', { class: 'note warn' }, 'You are signed in with a test account, so you will be signed out afterwards. Sign in again with a real admin account.') : null,
        h('label', null, h('span', null, 'Type DELETE to confirm'), typed),
        h('div', { class: 'btns' }, go, h('button', { onclick: () => close(false) }, 'Cancel')));
    });
    if (!ok) return;
    btn.disabled = true;
    try {
      const r = await rpc('clear_test_data');
      if (r.self) {
        // The signed-in account was itself a test account.
        alert('Test data deleted. The account you were using was a test account, so you are now signed out.');
        await sb.auth.signOut();
        location.hash = '#/signin';
        location.reload();
        return;
      }
      await loadAll();
      toast(`Test data deleted (${r.removed} test people). Add the real team on the People tab.`);
      location.hash = '#/admin/people';
    } catch (e) { toast(errText(e), true); btn.disabled = false; }
  };
  return h('div', { class: 'note bad testdata' },
    h('div', null, h('b', null, 'This site still holds test data. '),
      `${test.length} made-up people and a trial roster were used to test it. Delete them before setting up the real roster.`),
    h('div', { class: 'btns', style: { marginBottom: 0 } }, btn));
}

// ------------------------------------------------------------------ engine input

export function rosterPeople(extraIds = []) {
  return store.data.people
    .filter((p) => (p.in_roster !== false && ['active', 'invited'].includes(p.status)) || extraIds.includes(p.id))
    .map((p) => ({
      id: p.id, name: personName(p), fte: Number(p.fte || 1), start_date: p.start_date, end_date: p.end_date, credit: p.credit || {},
      in_roster: p.in_roster !== false && ['active', 'invited'].includes(p.status),
    }));
}

export function engineInput({ current = {}, pinned = {}, stability = 'full', freezeUntil = null, today = todayBrisbane() } = {}) {
  const s = store.raw.settings;
  const usedIds = [...new Set(Object.values(current).flat().filter(Boolean))];
  return {
    period: { start: s.period_start, end: s.period_end },
    today, freezeUntil, pinned, current, stability,
    weekendDays: s.weekend_days || [5, 6, 0],
    priorityBase: Number(s.priority_base || 4),
    people: rosterPeople(usedIds),
    holidays: store.raw.holidays,
    leave: store.raw.leave,
    rules: store.raw.rules,
  };
}

function assignFromRows(rows) {
  const a = {};
  for (const r of rows) (a[r.date] = a[r.date] || [])[r.slot || 0] = r.person_id;
  return a;
}

function rowsFromAssign(assign, pinned) {
  const rows = [];
  for (const [date, ids] of Object.entries(assign)) ids.forEach((id, slot) => rows.push({ date, slot, person_id: id || null, pinned: !!pinned[date] }));
  return rows;
}

function diff(published, draft) {
  const out = [];
  const dates = [...new Set([...Object.keys(published), ...Object.keys(draft)])].sort();
  for (const d of dates) {
    const a = published[d] || [], b = draft[d] || [];
    const n = Math.max(a.length, b.length);
    for (let k = 0; k < n; k++) if ((a[k] || null) !== (b[k] || null)) out.push({ date: d, slot: k, from: a[k] || null, to: b[k] || null });
  }
  return out;
}

// ------------------------------------------------------------------ roster tab

async function rosterTab({ refresh }) {
  const s = store.raw.settings;
  const today = todayBrisbane();
  const published = assignFromRows(store.raw.assignments);
  const isPublished = s.published_version > 0;
  const root = h('div');

  const { data: draftRows, error } = await sb.from('draft').select('*').order('date').range(0, 4999);
  if (error) throw error;
  const state = {
    assign: draftRows.length ? assignFromRows(draftRows) : JSON.parse(JSON.stringify(published)),
    pinned: Object.fromEntries(draftRows.filter((r) => r.pinned).map((r) => [r.date, true])),
    dirty: false,
    report: s.draft_report || null,
    saved: draftRows.length > 0,
  };

  const status = h('div');
  const genBox = h('div', { class: 'panel' });
  const reviewBox = h('div');
  const calBox = h('div');
  root.append(status, genBox, reviewBox, calBox);

  const rulesChangedSince = () => {
    const latest = store.raw.rules.reduce((m, r) => (r.updated_at > m ? r.updated_at : m), '');
    return s.draft_updated_at && latest && latest > s.draft_updated_at;
  };

  function drawStatus() {
    const ch = diff(published, state.assign);
    set(status, 
      h('p', null, isPublished
        ? `Published: version ${s.published_version}, ${fmtStamp(s.published_at)}.`
        : 'Not published yet. Staff can see booked leave but not the roster.'),
      Object.keys(state.assign).length
        ? h('p', null, `Working copy: ${state.saved && !state.dirty ? `saved ${fmtStamp(s.draft_updated_at)}` : 'not saved'}; ${isPublished ? `${ch.length} change${ch.length === 1 ? '' : 's'} from the published roster` : `${Object.keys(state.assign).length} days filled`}.`)
        : h('p', { class: 'muted' }, 'No working copy yet. Generate one below.'),
      rulesChangedSince() ? h('div', { class: 'note warn' }, 'The rules have changed since this working copy was made. Generate again to apply them.') : null,
      store.raw.leave.some((l) => l.status === 'ballot') ? h('div', { class: 'note warn' }, 'There are leave requests in an open requests window. Generate after the window closes so the roster includes the outcome.') : null,
      store.raw.leave.some((l) => l.status === 'pending') ? h('div', { class: 'note warn' }, h('a', { href: '#/admin/leave' }, 'Leave requests are waiting for your decision.'), ' Until decided, the allocator avoids rostering those people on those days.') : null);
  }

  // ---- generate
  const modeSel = h('select', null,
    h('option', { value: 'keep' }, 'Keep the published roster; change only what has to change'),
    h('option', { value: 'balanced', selected: isPublished }, 'Keep changes small, but apply the rules'),
    h('option', { value: 'full', selected: !isPublished }, 'Start again (re-optimise every future day)'));
  const freeze = h('input', { type: 'date', min: s.period_start, max: s.period_end });
  const level = h('select', null, Object.entries(THOROUGHNESS).map(([k, t]) => h('option', { value: k, selected: k === 'standard' }, t.label)));
  const progress = h('div', { class: 'progress hidden' }, h('div'));
  const genBtn = h('button', { class: 'primary' }, isPublished ? 'Recalculate' : 'Generate roster');
  let job = null;
  genBtn.onclick = async () => {
    if (state.dirty && !(await confirmBox('Replace working copy', 'Your unsaved edits will be replaced by the new result. Days you pinned stay as they are.', 'Continue'))) return;
    genBtn.disabled = true;
    progress.classList.remove('hidden');
    const bar = progress.firstChild;
    bar.style.width = '0%';
    const input = engineInput({
      current: state.assign, pinned: state.pinned, stability: isPublished ? modeSel.value : 'full',
      freezeUntil: freeze.value || null,
    });
    const t0 = Date.now();
    try {
      job = runSolver(input, level.value, (f) => { bar.style.width = `${Math.round(f * 100)}%`; });
      const res = await job;
      state.assign = res.assign;
      state.report = { ...res.report, verify: res.verify, seconds: Math.round((Date.now() - t0) / 1000), level: level.value, at: new Date().toISOString() };
      state.dirty = true;
      toast(res.verify.ok ? 'Done. Review the result, then save or publish.' : 'Done, but the hard-rule check found problems. See below.', !res.verify.ok);
      drawAll();
    } catch (e) {
      toast(errText(e), true);
    } finally {
      genBtn.disabled = false;
      progress.classList.add('hidden');
      job = null;
    }
  };
  genBox.append(
    h('h3', { style: { marginTop: 0 } }, isPublished ? 'Recalculate after changes' : 'Generate the roster'),
    h('p', { class: 'muted' }, `Uses everyone's booked leave and the rules in their priority order. Days before today (${fmt(today)}) and pinned days are never changed, but still count in the tally.`),
    h('div', { class: 'row' },
      isPublished ? h('label', { style: { flex: '2 1 320px' } }, h('span', null, 'How much may change'), modeSel) : null,
      h('label', null, h('span', null, 'Also keep days up to'), freeze, h('small', null, 'Optional notice period, e.g. two weeks from today.')),
      h('label', null, h('span', null, 'Search'), level)),
    h('div', { class: 'btns' }, genBtn), progress);

  // ---- review
  function drawReview() {
    if (!Object.keys(state.assign).length) { set(reviewBox); return; }
    const input = engineInput({ current: state.assign });
    const ver = verifyRoster({ ...input, today: null }, state.assign);
    const rep = evaluate(input, state.assign);
    const draftData = buildRosterData({ ...store.raw, assignments: rowsFromAssign(state.assign, state.pinned), swaps: store.raw.swaps });
    draftData.version = isPublished ? `${s.published_version + 1} (draft)` : '1 (draft)';
    draftData.publishedAt = null;
    const pubTally = isPublished ? store.data.tally : null;
    const ch = diff(published, state.assign);

    const ruleRows = rep.rules.map((r) => h('details', null,
      h('summary', null, `${r.label}: `, r.items.length ? h('span', { class: 'tag warn' }, `${r.items.length} to note`) : h('span', { class: 'tag good' }, 'met')),
      r.items.length ? h('ul', { style: { fontSize: '13px', margin: '4px 0 8px' } }, r.items.slice(0, 60).map((x) => h('li', null, x)), r.items.length > 60 ? h('li', null, `and ${r.items.length - 60} more`) : null) : null));

    const save = h('button', null, 'Save working copy');
    save.onclick = async () => {
      save.disabled = true;
      try {
        await rpc('save_draft', { p_rows: rowsFromAssign(state.assign, state.pinned), p_report: state.report, p_note: null });
        state.dirty = false; state.saved = true;
        await loadAll();
        s.draft_updated_at = store.raw.settings.draft_updated_at;
        toast('Working copy saved. Only you can see it until it is published.');
        drawAll();
      } catch (e) { toast(errText(e), true); } finally { save.disabled = false; }
    };
    const pub = h('button', { class: 'primary', disabled: isPublished && !ch.length }, isPublished ? `Review and publish ${ch.length} change${ch.length === 1 ? '' : 's'}` : 'Review and publish');
    pub.onclick = () => publishDialog({ ch, ver, draftData, refresh, rows: rowsFromAssign(state.assign, state.pinned), report: state.report });
    const discard = h('button', { class: 'danger' }, 'Discard working copy');
    discard.onclick = async () => {
      if (!(await confirmBox('Discard working copy', isPublished ? 'Go back to the published roster? Unpublished changes are lost.' : 'Delete the working copy?', 'Discard', true))) return;
      try {
        if (isPublished) await rpc('discard_draft');
        else await sb.from('draft').delete().gte('date', '1900-01-01');
        await refresh();
      } catch (e) { toast(errText(e), true); }
    };

    const spread = rep.fairness;
    set(reviewBox, 
      h('h2', null, 'Review'),
      ver.ok
        ? h('div', { class: 'note good' }, `Independent check passed: every day is covered${ver.unfillable.length ? ' where anyone is available' : ''}, nobody is rostered on leave or outside their dates, nobody twice in a day, and past days are unchanged.`)
        : h('div', { class: 'note bad' }, h('b', null, 'The hard-rule check found problems:'), h('ul', null, ver.errors.slice(0, 30).map((e) => h('li', null, e)))),
      ver.unfillable.length ? h('div', { class: 'note bad' }, `Nobody is available on ${ver.unfillable.map((d) => fmt(d)).join(', ')}. Change leave or the cover rule, or fill these days by hand.`) : null,
      h('p', null, `Fairness spread (most minus least rostered, against fair share): total ${spread.total}, weekdays ${spread.weekday}, weekend days ${spread.weekend}, public holidays ${spread.holiday}.`
        + (state.report && state.report.seconds != null ? ` Search took ${state.report.seconds} s.` : '')),
      h('h3', null, 'Rules, in priority order'),
      ...ruleRows,
      h('h3', null, 'Tally for this working copy'),
      tallyTable(draftData, { compare: pubTally, showDone: false }),
      isPublished && ch.length ? h('details', null, h('summary', null, `Changes from the published roster (${ch.length})`),
        h('ul', { style: { fontSize: '13px' } }, ch.map((c) => h('li', null, `${fmt(c.date)}${c.date < today ? ' (past, correction)' : ''}: ${c.to ? personName(store.data.byId.get(c.to)) : 'unfilled'} (was ${c.from ? personName(store.data.byId.get(c.from)) : 'unfilled'})`)))) : null,
      h('div', { class: 'btns' }, save, pub, discard),
      downloadButtons(draftData, { draft: true }));
  }

  // ---- calendar editor
  function drawCal() {
    if (!Object.keys(state.assign).length) { set(calBox); return; }
    const offBy = new Map();
    for (const l of store.raw.leave) {
      if (l.status !== 'approved') continue;
      for (let d = l.start_date; d <= l.end_date; d = addDays(d, 1)) (offBy.get(d) || offBy.set(d, []).get(d)).push(l.person_id);
    }
    const cal = calendar({
      start: s.period_start, end: s.period_end,
      onPick: (d) => editDay(d),
      render: (d, el) => {
        const ids = state.assign[d] || [];
        const hol = store.raw.holidays.find((x) => x.date === d);
        if (hol) { el.classList.add('ph'); el.appendChild(h('span', { class: 'phn' }, hol.name.replace(' (observed)', ''))); }
        if (state.pinned[d]) el.classList.add('pinned');
        const pub = published[d] || [];
        if (isPublished && JSON.stringify(pub) !== JSON.stringify(ids)) el.classList.add('changed');
        for (const id of ids) {
          el.appendChild(h('div', { class: `oc${id ? ' pc' : ' none'}`, style: id ? { '--pc': store.data.colours.get(id) } : null }, id ? (store.data.labels.get(id) || personName(store.data.byId.get(id))) : 'Unfilled'));
          if (id && (offBy.get(d) || []).includes(id)) el.classList.add('conflict');
        }
        const off = (offBy.get(d) || []).filter((x) => !ids.includes(x));
        if (off.length) el.appendChild(h('div', { class: 'off' }, 'Off: ', off.map((x) => store.data.byId.get(x)).filter(Boolean).map((p) => store.data.labels.get(p.id) || `${p.first_name[0]}. ${p.surname}`).join(', ')));
      },
    });
    set(calBox, h('h2', null, 'Working copy'),
      h('p', { class: 'muted' }, 'Click a day to change who is on call or to pin it. Pinned days are kept by Recalculate. Past days can be corrected here if the worked roster differed; corrections are listed when you publish.'),
      h('div', { class: 'legend' },
        h('span', null, h('i', { style: { boxShadow: 'inset 0 -3px 0 var(--warn)' } }), 'Different from published'),
        h('span', null, h('i', { style: { background: 'var(--bad-soft)' } }), 'Rostered while on leave'),
        h('span', null, 'pinned: kept by Recalculate')),
      cal.el);
  }

  async function editDay(d) {
    const ids = [...(state.assign[d] || [])];
    const cover = Math.max(ids.length, 1);
    const people = rosterPeople(ids.filter(Boolean));
    const isOff = (pid) => store.raw.leave.some((l) => l.person_id === pid && l.status === 'approved' && l.start_date <= d && l.end_date >= d);
    const res = await modal(`${fmt(d)}${d < today ? ' (past)' : ''}`, (close) => {
      const sels = [];
      for (let k = 0; k < cover; k++) {
        sels.push(h('select', null, h('option', { value: '' }, 'Unfilled'),
          people.map((p) => {
            const dp = store.data.byId.get(p.id);
            const outside = (dp.start_date && d < dp.start_date) || (dp.end_date && d > dp.end_date) || !p.in_roster;
            return h('option', { value: p.id, selected: ids[k] === p.id }, `${p.name}${isOff(p.id) ? ' (on leave)' : ''}${outside ? ' (not on roster then)' : ''}`);
          })));
      }
      const pin = h('input', { type: 'checkbox', checked: true });
      return h('div', null,
        ...sels.map((sel, k) => h('label', null, h('span', null, cover > 1 ? `On call ${k + 1}` : 'On call'), sel)),
        h('label', { class: 'inline' }, pin, 'Pin this day (Recalculate keeps it)'),
        d < today ? h('p', { class: 'muted' }, 'This day has passed. Change it only to record what was actually worked.') : null,
        h('div', { class: 'btns' },
          h('button', { class: 'primary', onclick: () => close({ ids: sels.map((x) => x.value || null), pin: pin.checked }) }, 'Apply'),
          state.pinned[d] ? h('button', { onclick: () => close({ ids, pin: false }) }, 'Unpin') : null,
          h('button', { onclick: () => close(null) }, 'Cancel')));
    });
    if (!res) return;
    state.assign[d] = res.ids;
    if (res.pin) state.pinned[d] = true; else delete state.pinned[d];
    state.dirty = true;
    drawAll();
  }

  function drawAll() { drawStatus(); drawReview(); drawCal(); }
  drawAll();
  return root;
}

async function publishDialog({ ch, ver, draftData, refresh, rows, report }) {
  const s = store.raw.settings;
  const isPublished = s.published_version > 0;
  const today = todayBrisbane();
  const name = (id) => (id ? personName(store.data.byId.get(id)) : 'unfilled');
  const recipients = store.data.people.filter((p) => p.status === 'active').length;
  const { count: distCount } = await sb.from('distribution').select('id', { count: 'exact', head: true }).eq('active', true);
  await modal(isPublished ? 'Publish changes' : 'Publish the roster', (close) => {
    const note = h('input', { type: 'text', maxlength: 300, placeholder: isPublished ? 'Reason, shown in the e-mail (e.g. leave approved for X)' : 'Optional note' });
    const notify = h('input', { type: 'checkbox', checked: true });
    const anyway = h('input', { type: 'checkbox' });
    const go = h('button', { class: 'primary' }, 'Publish');
    go.onclick = async () => {
      if (!ver.ok && !anyway.checked) { toast('Tick the box to publish despite the check results.', true); return; }
      go.disabled = true;
      try {
        await rpc('save_draft', { p_rows: rows, p_report: report, p_note: null });
        const v = await rpc('publish_draft', { p_summary: note.value || null, p_notify: notify.checked });
        close(true);
        toast(`Version ${v} published${notify.checked ? '; e-mails are on their way' : ''}.`);
        await refresh();
      } catch (e) { toast(errText(e), true); go.disabled = false; }
    };
    return h('div', null,
      isPublished
        ? h('div', null, h('p', null, `${ch.length} change${ch.length === 1 ? '' : 's'}:`),
          h('div', { style: { maxHeight: '240px', overflow: 'auto', border: '1px solid var(--line)', padding: '6px 10px', fontSize: '13px' } },
            ch.map((c) => h('div', null, `${fmt(c.date)}${c.date < today ? ' (past, correction)' : ''}: now ${name(c.to)} (was ${name(c.from)})`))))
        : h('p', null, `${draftData.rows.length} days, ${draftData.tally.filter((t) => t.total).length} people. Everyone signed in will see the roster and tally.`),
      ver.ok ? h('div', { class: 'note good' }, 'Independent hard-rule check passed.') : h('div', { class: 'note bad' }, `Hard-rule check: ${ver.errors.length} problem${ver.errors.length === 1 ? '' : 's'} (see Review). `, h('label', { class: 'inline' }, anyway, 'Publish anyway')),
      h('label', null, h('span', null, 'Note'), note),
      h('label', { class: 'inline' }, notify, `E-mail the ${isPublished ? 'update' : 'roster'} with the PDF to ${recipients} registered staff and ${distCount || 0} distribution address${distCount === 1 ? '' : 'es'}`),
      h('div', { class: 'btns' }, go, h('button', { onclick: () => close(false) }, 'Cancel')));
  });
}

export { RULE_TYPES, fmtRange };
