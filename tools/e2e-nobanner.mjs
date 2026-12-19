// After clearing: a real admin sees no test-data banner. Uses a temporary non-test account, then removes it.
import { createClient } from '@supabase/supabase-js';
import { chromium } from 'playwright-core';
import { admin, env, URL, PASSWORD } from './testlib.mjs';
const email = 'brisbaneserver+check-admin@gmail.com';
const { data: p } = await admin.from('people').insert({ first_name: 'Check', surname: 'Admin', email, status: 'active', is_admin: true, in_roster: false }).select().single();
const { data: u } = await admin.auth.admin.createUser({ email, password: PASSWORD, email_confirm: true });
try {
  const c = createClient(URL, env.PUBLISHABLE_KEY, { auth: { persistSession: false } });
  const { data } = await c.auth.signInWithPassword({ email, password: PASSWORD });
  const sid = JSON.parse(Buffer.from(data.session.access_token.split('.')[1], 'base64url')).session_id;
  await admin.from('verified_sessions').upsert({ session_id: sid, user_id: data.user.id, expires_at: new Date(Date.now() + 3600e3).toISOString() });
  const { data: r } = await c.auth.refreshSession();
  const browser = await chromium.launch({ executablePath: '/usr/bin/chromium', args: ['--no-sandbox'] });
  const ctx = await browser.newContext();
  await ctx.addInitScript(([s]) => localStorage.setItem('loganroster-auth', s), [JSON.stringify(r.session)]);
  const page = await ctx.newPage();
  await page.goto((process.argv[2] || 'http://127.0.0.1:8080/') + '#/admin/roster');
  await page.waitForSelector('.tabs', { timeout: 20000 });
  console.log('banner shown for real admin after clearing:', !!(await page.$('.note.testdata')));
  await browser.close();
} finally {
  await admin.from('people').delete().eq('id', p.id);
  if (u?.user) await admin.auth.admin.deleteUser(u.user.id);
}
