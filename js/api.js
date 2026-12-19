// Supabase client, session handling and the shared data store.
import { SUPABASE_URL, SUPABASE_KEY } from './config.js';
import { buildRosterData, personName } from './lib/roster-data.js';
import { todayBrisbane } from './lib/dates.js';

export const sb = window.supabase.createClient(SUPABASE_URL, SUPABASE_KEY, {
  auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: false, flowType: 'implicit', storageKey: 'loganroster-auth' },
});

export function claims(session) {
  try {
    return JSON.parse(atob(session.access_token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')));
  } catch {
    return {};
  }
}

export async function fn(name, body) {
  const { data: { session } } = await sb.auth.getSession();
  const res = await fetch(`${SUPABASE_URL}/functions/v1/${name}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', apikey: SUPABASE_KEY, Authorization: `Bearer ${session ? session.access_token : SUPABASE_KEY}` },
    body: JSON.stringify(body || {}),
  });
  const out = await res.json().catch(() => ({}));
  if (!res.ok || out.error) throw new Error(out.error || `Request failed (${res.status})`);
  return out;
}

export async function rpc(name, args) {
  const { data, error } = await sb.rpc(name, args);
  if (error) throw error;
  return data;
}

// ------------------------------------------------------------------ store

export const store = {
  session: null,
  me: null,
  raw: null,
  data: null,
  loadedAt: 0,
  listeners: new Set(),
};

export function onStore(fnc) { store.listeners.add(fnc); return () => store.listeners.delete(fnc); }

async function all(q) {
  const { data, error } = await q;
  if (error) throw error;
  return data || [];
}

export async function loadAll() {
  const [settings, people, holidays, assignments, leave, rules, swaps, publications] = await Promise.all([
    all(sb.from('settings').select('*').eq('id', 1)),
    all(sb.from('people').select('*').order('surname').order('first_name')),
    all(sb.from('holidays').select('*').order('date')),
    all(sb.from('assignments').select('*').order('date').order('slot').range(0, 4999)),
    all(sb.from('leave').select('*').order('start_date').range(0, 4999)),
    all(sb.from('rules').select('*').order('position')),
    all(sb.from('swaps').select('id, ref, proposer, counterpart, give, take, message, status, created_at, responded_at, responded_via, decided_by, applied_version, fail_reason').order('created_at', { ascending: false })),
    all(sb.from('publications').select('*').order('version', { ascending: false }).limit(200)),
  ]);
  store.raw = { settings: settings[0], people, holidays, assignments, leave, rules, swaps, publications, today: todayBrisbane() };
  store.data = buildRosterData(store.raw);
  store.me = people.find((p) => p.user_id === store.session?.user?.id) || store.me;
  store.loadedAt = Date.now();
  for (const l of store.listeners) l();
  return store;
}

export function personById(id) {
  return store.data ? store.data.byId.get(id) : null;
}

export function nameOf(id) {
  return id ? personName(personById(id)) : 'Unfilled';
}

export function isAdmin() {
  return !!(store.me && store.me.is_admin && store.me.status === 'active');
}
