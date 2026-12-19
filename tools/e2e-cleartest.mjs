// Admin banner "Delete the test data": shows while test people exist, confirm needs DELETE, then gone.
//   node tools/e2e-cleartest.mjs [baseUrl] [--really]
import { chromium } from 'playwright-core';
import { client, sql } from './testlib.mjs';
const BASE = process.argv[2] && !process.argv[2].startsWith('--') ? process.argv[2] : 'http://127.0.0.1:8080/';
const really = process.argv.includes('--really');
const SH = '/tmp/claude-1000/s/262470353654/scratchpad/';
const c = await client('admin');
const { data: { session } } = await c.auth.getSession();
const browser = await chromium.launch({ executablePath: '/usr/bin/chromium', args: ['--no-sandbox'] });
const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
await ctx.addInitScript(([s]) => { if (!sessionStorage.getItem('seeded')) { localStorage.setItem('loganroster-auth', s); sessionStorage.setItem('seeded', '1'); } }, [JSON.stringify(session)]);
const page = await ctx.newPage();
const errs = []; page.on('pageerror', (e) => errs.push(e.message));
page.on('dialog', async (d) => { console.log('alert:', d.message()); await d.accept(); });
for (const tab of ['roster', 'settings']) {
  await page.goto(BASE + '#/admin/' + tab);
  await page.waitForSelector('.tabs', { timeout: 20000 });
  console.log(tab, 'banner shown:', !!(await page.$('.note.testdata')));
}
await page.screenshot({ path: SH + 'cleartest-banner.png' });
await page.click('.note.testdata button');
await page.waitForSelector('dialog');
console.log('confirm disabled before typing:', await page.$eval('dialog button.danger-fill', (b) => b.disabled));
await page.fill('dialog input', 'delete');
console.log('confirm disabled after typing:', await page.$eval('dialog button.danger-fill', (b) => b.disabled));
await page.screenshot({ path: SH + 'cleartest-dialog.png' });
if (really) {
  await page.click('dialog button.danger-fill');
  await page.waitForTimeout(6000);
  console.log('after: url', page.url(), '| db', sql(`select count(*) people, (select count(*) from assignments) asg, (select count(*) from auth.users) users, (select count(*) from swaps) swaps, (select string_agg(summary, ' | ') from audit) audit from people`));
} else {
  await page.click('dialog button:has-text("Cancel")');
}
console.log(errs.length ? errs : 'no page errors');
await browser.close();
