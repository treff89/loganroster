// Bootstrap, routing and navigation.
import { sb, store, loadAll, claims, isAdmin } from './api.js';
import { h, clear, toast, errText, applyTheme, setTheme, themeNow } from './ui.js';
import * as auth from './views/auth.js';
import { rosterView } from './views/roster.js';
import { leaveView } from './views/leave.js';
import { swapsView } from './views/swaps.js';
import { peopleView } from './views/people.js';
import { logView } from './views/log.js';
import { accountView } from './views/account.js';
import { adminView } from './views/admin.js';

const view = document.getElementById('view');
const nav = document.getElementById('nav');
const who = document.getElementById('who');

const ROUTES = {
  roster: rosterView,
  leave: leaveView,
  swaps: swapsView,
  people: peopleView,
  log: logView,
  account: accountView,
  admin: adminView,
};

let booted = false;

export function go(hash) {
  if (location.hash === hash) route();
  else location.hash = hash;
}

applyTheme();
document.getElementById('theme').onclick = () => setTheme(themeNow() === 'dark' ? 'light' : 'dark');

const TITLES = { roster: 'Roster', leave: 'Leave', swaps: 'Swaps', people: 'People', log: 'Log', account: 'Your account', admin: 'Admin' };

function renderNav(active) {
  clear(nav);
  clear(who);
  if (!store.me || store.me.status !== 'active' || !store.data) return;
  const myPending = store.raw.swaps.filter((s) => s.status === 'pending' && s.counterpart === store.me.id).length;
  const items = [
    ['roster', 'Roster'], ['leave', 'Leave'], ['swaps', myPending ? `Swaps (${myPending})` : 'Swaps'],
    ['people', 'People'], ['log', 'Log'],
  ];
  if (isAdmin()) items.push(['admin', 'Admin']);
  for (const [k, label] of items) nav.appendChild(h('a', { href: `#/${k}`, class: active === k ? 'on' : '' }, label));
  who.appendChild(h('a', { href: '#/account', class: active === 'account' ? 'on' : '' }, `${store.me.first_name} ${store.me.surname}`));
}

async function route() {
  const hash = location.hash.replace(/^#\/?/, '') || 'roster';
  const [name, ...rest] = hash.split('/');

  // Public pages that don't need a session
  if (['signin', 'register', 'forgot'].includes(name)) {
    renderNav(null);
    clear(view).appendChild(auth[name]({ onDone: start }));
    return;
  }
  const state = await sessionState();
  if (state !== 'ok') return showState(state);
  const v = ROUTES[name] || rosterView;
  if (name === 'admin' && !isAdmin()) { go('#/roster'); return; }
  renderNav(name in ROUTES ? name : 'roster');
  document.title = `${TITLES[name in ROUTES ? name : 'roster']}: Logan Ortho on-call roster`;
  // Calendar pages use the full screen width so all months fit side by side at a readable size.
  document.body.classList.toggle('wide', ['roster', 'leave', 'swaps'].includes(name in ROUTES ? name : 'roster') || (name === 'admin' && (!rest[0] || rest[0] === 'roster')));
  clear(view);
  try {
    const out = await v({ args: rest, refresh: async () => { await loadAll(); route(); } });
    if (out) view.appendChild(out);
  } catch (e) {
    console.error(e);
    view.appendChild(h('div', { class: 'note bad' }, errText(e)));
  }
  window.scrollTo({ top: 0 });
}

// Returns 'none' | 'code' | 'pending' | 'invited' | 'inactive' | 'missing' | 'ok'
async function sessionState() {
  const { data: { session } } = await sb.auth.getSession();
  store.session = session;
  if (!session) return 'none';
  if (claims(session).mfa_email !== true) return 'code';
  if (!store.me || store.me.user_id !== session.user.id) {
    const { data } = await sb.from('people').select('*').eq('user_id', session.user.id).maybeSingle();
    store.me = data;
  }
  if (!store.me) return 'missing';
  if (store.me.status === 'pending') return 'pending';
  if (store.me.status === 'invited') return 'invited';
  if (store.me.status === 'inactive') return 'inactive';
  if (!store.data) await loadAll();
  return 'ok';
}

function showState(state) {
  renderNav(null);
  document.body.classList.remove('wide');
  clear(view);
  if (state === 'none') { view.appendChild(auth.signin({ onDone: start })); return; }
  if (state === 'code') { view.appendChild(auth.code({ onDone: start })); return; }
  if (state === 'invited') { view.appendChild(auth.complete({ onDone: start, needPassword: false })); return; }
  view.appendChild(auth.blocked(state));
}

async function start() {
  store.data = null;
  store.me = null;
  if (!location.hash || /^#\/?(signin|register|forgot)/.test(location.hash)) location.hash = '#/roster';
  await route();
}

async function boot() {
  const q = new URLSearchParams(location.search);
  if (q.get('swap')) {
    clear(view).appendChild(await auth.swapLink(q.get('swap'), q.get('a')));
    return;
  }
  if (q.get('confirm')) {
    clear(view).appendChild(auth.confirm(q.get('confirm'), q.get('type') || 'signup', { onDone: () => {
      history.replaceState(null, '', location.pathname + '#/roster');
      start();
    } }));
    return;
  }
  booted = true;
  window.addEventListener('hashchange', route);
  sb.auth.onAuthStateChange((ev) => {
    if (ev === 'SIGNED_OUT') { store.me = null; store.data = null; route(); }
  });
  // Refresh shared data when the tab comes back after a while.
  document.addEventListener('visibilitychange', async () => {
    if (document.visibilityState === 'visible' && store.data && Date.now() - store.loadedAt > 120000) {
      try { await loadAll(); route(); } catch { /* ignore */ }
    }
  });
  await route();
}

boot().catch((e) => {
  console.error(e);
  clear(view).appendChild(h('div', { class: 'note bad' }, `The roster could not start: ${errText(e)}`));
});

export { route, booted };
