// Account: own details, password, calendar feed, sign out.
import { sb, store, rpc, loadAll } from '../api.js';
import { SUPABASE_URL } from '../config.js';
import { h, set, toast, errText, field, confirmBox, themeChoice, setTheme } from '../ui.js';

export async function accountView({ refresh }) {
  const me = store.me;
  const first = h('input', { type: 'text', value: me.first_name });
  const last = h('input', { type: 'text', value: me.surname });
  const mobile = h('input', { type: 'tel', value: me.mobile || '' });
  const save = h('button', { class: 'primary' }, 'Save details');
  save.onclick = async () => {
    save.disabled = true;
    try { store.me = await rpc('complete_profile', { p_first: first.value, p_surname: last.value, p_mobile: mobile.value }); toast('Saved.'); await refresh(); } catch (e) { toast(errText(e), true); } finally { save.disabled = false; }
  };
  const pw = h('input', { type: 'password', autocomplete: 'new-password', minlength: 8 });
  const pwBtn = h('button', null, 'Change password');
  pwBtn.onclick = async () => {
    if (pw.value.length < 8) { toast('At least 8 characters.', true); return; }
    pwBtn.disabled = true;
    const { error } = await sb.auth.updateUser({ password: pw.value });
    pwBtn.disabled = false;
    if (error) toast(errText(error), true); else { pw.value = ''; toast('Password changed.'); }
  };

  const feedBox = h('div', null, h('p', { class: 'muted' }, 'Loading...'));
  const showFeed = async (reset) => {
    try {
      const t = await rpc('my_feed_token', { p_reset: !!reset });
      const mine = `${SUPABASE_URL}/functions/v1/ics?t=${t}`;
      const all = `${mine}&all=1`;
      const line = (label, url) => h('div', { style: { margin: '6px 0' } }, h('b', null, label), h('br'),
        h('input', { type: 'text', readonly: true, value: url, onclick: (e) => e.target.select(), class: 'mono' }),
        h('div', { class: 'btns', style: { margin: '4px 0' } },
          h('button', { class: 'small', onclick: async () => { await navigator.clipboard.writeText(url); toast('Copied.'); } }, 'Copy'),
          h('a', { class: 'btn small', href: url.replace(/^https:/, 'webcal:') }, 'Open in calendar app')));
      set(feedBox, 
        h('p', null, 'Subscribe to these addresses in Outlook ("Add calendar", "From internet"), Google Calendar ("Other calendars", "From URL") or Apple Calendar. They update automatically after swaps and changes. Keep them private.'),
        line('My on-call days', mine), line('Everyone on call', all),
        h('button', { class: 'small', onclick: async () => {
          if (await confirmBox('New feed address', 'Make new addresses? The old ones stop working and you will need to subscribe again.', 'Make new addresses')) showFeed(true);
        } }, 'Make new addresses'));
    } catch (e) { set(feedBox, h('div', { class: 'note bad' }, errText(e))); }
  };
  showFeed(false);

  return h('div', { class: 'narrow', style: { maxWidth: '640px' } },
    h('h1', null, 'Your account'),
    h('p', { class: 'muted' }, `${me.email}. ${me.role === 'pho' ? 'PHO' : 'Registrar'}${me.is_admin ? ', admin' : ''}.`),
    h('div', { class: 'row' }, field('First name', first), field('Surname', last)),
    field('Mobile', mobile),
    h('div', { class: 'btns' }, save),
    h('p', { class: 'muted' }, 'To change your e-mail address, role, FTE or roster dates, ask the admin.'),
    h('h2', null, 'Password'),
    field('New password', pw),
    h('div', { class: 'btns' }, pwBtn),
    h('h2', null, 'Calendar feed'),
    feedBox,
    h('h2', null, 'Colours'),
    h('div', { class: 'btns' }, [['system', 'Match this device'], ['light', 'Day'], ['dark', 'Night']].map(([v, l]) =>
      h('label', { class: 'inline' }, h('input', { type: 'radio', name: 'theme', checked: themeChoice() === v, onchange: () => setTheme(v) }), l))),
    h('p', { class: 'muted' }, 'Saved on this device. "Match this device" follows your phone or computer\'s dark mode.'),
    h('h2', null, 'Sign out'),
    h('div', { class: 'btns' },
      h('button', { onclick: () => sb.auth.signOut() }, 'Sign out on this device'),
      h('button', { onclick: async () => { await sb.auth.signOut({ scope: 'global' }); } }, 'Sign out everywhere')));
}
