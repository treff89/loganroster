import { chromium } from 'playwright-core';
import { client, env, URL } from './testlib.mjs';
const c = await client('p3');
const { data: { session } } = await c.auth.getSession();
const browser = await chromium.launch({ executablePath: '/usr/bin/chromium', args: ['--no-sandbox'] });
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1, isMobile: true, hasTouch: true });
await ctx.addInitScript(([s, t]) => { localStorage.setItem('loganroster-auth', s); if (t) localStorage.setItem('theme', t); }, [JSON.stringify(session), process.env.THEME || '']);
const page = await ctx.newPage();
const errs = []; page.on('pageerror', (e) => errs.push(e.message));
for (const r of ['roster', 'leave', 'swaps']) {
  await page.goto('http://127.0.0.1:8080/#/' + r);
  await page.waitForTimeout(3000);
  await page.screenshot({ path: `/tmp/claude-1000/s/262470353654/scratchpad/m-${r}.png`, fullPage: false });
  const m = await page.$('.month');
  if (m) await m.screenshot({ path: `/tmp/claude-1000/s/262470353654/scratchpad/m-${r}-month.png` });
  const w = await page.evaluate(() => document.documentElement.scrollWidth);
  console.log(r, 'page width', w);
}
console.log(errs);
await browser.close();
