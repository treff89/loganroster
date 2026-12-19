// Browser test of the main flows against the live backend with the test department.
//   node tools/e2e-ui.mjs [baseUrl] [step...]
import { chromium } from 'playwright-core';
import { admin, testEmail, PASSWORD, readTestMail, waitFor, sql } from './testlib.mjs';

const BASE = process.argv[2] || 'http://127.0.0.1:8080/';
const SHOTS = '/tmp/claude-1000/s/262470353654/scratchpad/';
const browser = await chromium.launch({ executablePath: '/usr/bin/chromium', args: ['--no-sandbox'] });
const errors = [];
let shot = 0;

async function newPage() {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(`console: ${m.text()}`); });
  return page;
}
const snap = async (page, name) => { await page.screenshot({ path: `${SHOTS}ui-${String(++shot).padStart(2, '0')}-${name}.png`, fullPage: true }); };
const toastText = async (page) => (await page.waitForSelector('.toast', { timeout: 30000 })).textContent();

async function signIn(page, tag) {
  await page.goto(BASE + '#/signin');
  await page.fill('input[name=email]', testEmail(tag));
  await page.fill('input[name=password]', PASSWORD);
  sql(`delete from email_codes where user_id = (select user_id from people where email = '${testEmail(tag)}')`);
  const t0 = Date.now();
  await page.click('button[type=submit]');
  await page.waitForSelector('input[name=code]');
  const mail = await waitFor(() => { const m = readTestMail(tag, 'sign-in code'); return m && Date.parse(m.date) >= t0 - 3000 ? m : null; }, 120000, 5000);
  if (!mail) throw new Error('no code e-mail');
  await page.fill('input[name=code]', mail.subject.match(/\d{6}/)[0]);
  await page.click('button[type=submit]');
  try {
    await page.waitForSelector('nav.main a', { timeout: 20000 });
  } catch (e) {
    await snap(page, 'signin-fail');
    console.log('sign-in failed; page says:', (await page.textContent('main')).slice(0, 400), '| code mail', mail.date);
    throw e;
  }
}

async function drag(page, from, to) {
  const a = await page.$(`.d[data-date="${from}"]`);
  const b = await page.$(`.d[data-date="${to}"]`);
  await a.scrollIntoViewIfNeeded();
  const ba = await a.boundingBox();
  await page.mouse.move(ba.x + ba.width / 2, ba.y + ba.height / 2);
  await page.mouse.down();
  const bb = await b.boundingBox();
  await page.mouse.move(bb.x + bb.width / 2, bb.y + bb.height / 2, { steps: 8 });
  await page.mouse.up();
}

const steps = process.argv.slice(3);
const want = (s) => !steps.length || steps.includes(s);

const page = await newPage();
await signIn(page, 'admin');
console.log('signed in as admin:', await page.textContent('#who'));
await snap(page, 'roster-unpublished');

if (want('leave')) {
  sql(`delete from leave where person_id = (select id from people where email = '${testEmail('admin')}')`);
  await page.goto(BASE + '#/leave');
  await page.waitForSelector('.cal');
  // 1-14 Mar: p1 off, 8-12 p2 off -> book admin 10-11 Mar: allowed (2 others => full? cap 2 => full!)
  await drag(page, '2027-03-09', '2027-03-11');
  await page.waitForSelector('.panel:not(.hidden)');
  const panel = await page.textContent('.panel');
  console.log('full-day flag shown:', /Already full on 3 days/.test(panel), '| book disabled:', await page.$eval('.panel button.primary', (b) => b.disabled));
  await snap(page, 'leave-full');
  await page.click('.panel button.small'); // clear
  await drag(page, '2027-05-10', '2027-05-14');
  await page.waitForSelector('.panel:not(.hidden)');
  await page.click('.panel button.primary');
  console.log('book:', await toastText(page));
  await page.waitForTimeout(1500);
  console.log('own leave row:', (await page.textContent('main')).includes('Mon 10 May to Fri 14 May 2027'));
  await snap(page, 'leave-booked');
}

if (want('generate')) {
  await page.goto(BASE + '#/admin/roster');
  await page.waitForSelector('h3:has-text("Generate the roster"), h3:has-text("Recalculate after changes")');
  await page.locator('.panel select').last().selectOption('quick');
  await page.click('button.primary:has-text("Generate roster"), button.primary:has-text("Recalculate")');
  await page.waitForSelector('text=Independent check', { timeout: 180000 });
  const review = await page.textContent('main');
  console.log('check passed:', review.includes('Independent check passed'), '|', (review.match(/Fairness spread[^.]*\./) || [''])[0]);
  await snap(page, 'admin-review');
  await page.click('text=Save working copy');
  console.log('save:', await toastText(page));
  await page.click('button:has-text("Review and publish")');
  await page.waitForSelector('dialog');
  await snap(page, 'publish-dialog');
  await page.click('dialog button.primary');
  console.log('publish:', await toastText(page));
  await page.waitForTimeout(2000);
}

if (want('roster')) {
  await page.goto(BASE + '#/roster');
  await page.waitForSelector('h2:has-text("Tally")');
  await snap(page, 'roster-published');
  const body = await page.textContent('main');
  console.log('roster shows version:', /Version \d+/.test(body));
  const star = await page.$('table .tip');
  if (star) { await star.hover(); await page.waitForTimeout(400); console.log('swap asterisk tooltip:', (await star.textContent()).slice(0, 200)); }
  else console.log('no swap asterisk');
  await snap(page, 'tally-tip');
  await page.click('label:has-text("List")');
  await page.waitForTimeout(500);
  await snap(page, 'roster-list');
  const dl = await Promise.all([page.waitForEvent('download'), page.click('button:has-text("PDF")')]);
  await dl[0].saveAs(SHOTS + 'roster.pdf');
  const dx = await Promise.all([page.waitForEvent('download'), page.click('button:has-text("Excel")')]);
  await dx[0].saveAs(SHOTS + 'roster.xlsx');
  console.log('downloads ok');
}

if (want('pages')) {
  for (const r of ['admin/rules', 'admin/people', 'admin/leave', 'admin/holidays', 'admin/email', 'admin/settings', 'swaps', 'people', 'log', 'account']) {
    await page.goto(BASE + '#/' + r);
    await page.waitForTimeout(2500);
    const txt = await page.textContent('main');
    console.log(r.padEnd(16), txt.length, 'chars', /\bnull\b|undefined|NaN|\[object/.test(txt) ? 'SUSPECT TEXT: ' + (txt.match(/.{30}(\bnull\b|undefined|NaN|\[object).{30}/) || [''])[0] : '');
    await snap(page, r.replace('/', '-'));
  }
}

console.log(errors.length ? `ERRORS:\n${errors.join('\n')}` : 'no page errors');
await browser.close();
