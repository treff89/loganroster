// Screenshots of the calendar pages at laptop and desktop widths (signed in as a test registrar).
import { chromium } from 'playwright-core';
import { client } from './testlib.mjs';
const SH = '/tmp/claude-1000/s/262470353654/scratchpad/';
const c = await client(process.argv[3] || 'p3');
const { data: { session } } = await c.auth.getSession();
const browser = await chromium.launch({ executablePath: '/usr/bin/chromium', args: ['--no-sandbox'] });
const errs = [];
for (const [w, hgt] of [[1440, 900], [1920, 1080]]) {
  const ctx = await browser.newContext({ viewport: { width: w, height: hgt } });
  await ctx.addInitScript(([s]) => localStorage.setItem('loganroster-auth', s), [JSON.stringify(session)]);
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errs.push(e.message));
  for (const r of (process.argv[2] || 'roster').split(',')) {
    await page.goto('http://127.0.0.1:8080/#/' + r);
    await page.waitForTimeout(3000);
    await page.screenshot({ path: `${SH}look-${r.replace('/', '-')}-${w}.png`, fullPage: true });
    if (r === 'roster') {
      await page.click('.pchip >> nth=3');
      await page.waitForTimeout(300);
      await page.screenshot({ path: `${SH}look-focus-${w}.png` });
    }
  }
  await ctx.close();
}
console.log(errs.length ? errs : 'no page errors');
await browser.close();
