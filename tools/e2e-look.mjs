// Screenshots of the calendar pages at laptop and desktop widths (signed in as a test registrar).
import { chromium } from 'playwright-core';
import { client } from './testlib.mjs';
const SH = '/tmp/claude-1000/s/262470353654/scratchpad/';
const c = await client(process.argv[3] || 'p3');
const { data: { session } } = await c.auth.getSession();
const browser = await chromium.launch({ executablePath: '/usr/bin/chromium', args: ['--no-sandbox'] });
const errs = [];
for (const [w, hgt] of (process.env.WIDTHS || '1440x900,1920x1080').split(',').map((x) => x.split('x').map(Number))) {
  const ctx = await browser.newContext({ viewport: { width: w, height: hgt } });
  await ctx.addInitScript(([s, t]) => { localStorage.setItem('loganroster-auth', s); if (t) localStorage.setItem('theme', t); }, [JSON.stringify(session), process.env.THEME || '']);
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errs.push(e.message));
  const T = process.env.THEME || 'light';
  for (const r of (process.argv[2] || 'roster').split(',')) {
    await page.goto('http://127.0.0.1:8080/#/' + r);
    await page.waitForTimeout(3000);
    await page.screenshot({ path: `${SH}look-${T}-${r.replace(/\//g, '-')}-${w}.png`, fullPage: true });
    if (r === 'roster') {
      await page.click('.pchip >> nth=3');
      await page.waitForTimeout(300);
      await page.screenshot({ path: `${SH}look-${T}-focus-${w}.png` });
      await page.click('.note a.quiet >> nth=1');
      await page.waitForTimeout(1200);
      await page.screenshot({ path: `${SH}look-${T}-jump-${w}.png` });
      await page.click('.cal .d[data-date="2027-03-12"]');
      await page.waitForSelector('dialog');
      await page.screenshot({ path: `${SH}look-${T}-day-${w}.png` });
      await page.keyboard.press('Escape');
    }
  }
  await ctx.close();
}
console.log(errs.length ? errs : 'no page errors');
await browser.close();
