// Loads the site in headless Chromium and reports console errors.
import { chromium } from 'playwright-core';
const url = process.argv[2] || 'http://127.0.0.1:8080/';
const browser = await chromium.launch({ executablePath: '/usr/bin/chromium', args: ['--no-sandbox'] });
const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
const errs = [];
page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') errs.push(`${m.type()}: ${m.text()}`); });
page.on('pageerror', (e) => errs.push(`pageerror: ${e.message}`));
await page.goto(url, { waitUntil: 'networkidle' });
await page.waitForTimeout(1500);
console.log('title', await page.title());
console.log((await page.textContent('main')).slice(0, 300));
if (process.argv[3]) await page.screenshot({ path: process.argv[3], fullPage: true });
console.log(errs.join('\n') || 'no console errors');
await browser.close();
