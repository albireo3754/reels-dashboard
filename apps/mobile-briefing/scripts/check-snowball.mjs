// Exercise the strategy page through the home link on the built local Worker.
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { chromium } from '@playwright/test';

const origin = process.env.MONITOR_TEST_ORIGIN;
assert.ok(['127.0.0.1', 'localhost'].includes(new URL(origin).hostname));
const guest = await fetch(origin + '/snowball', { redirect: 'manual' });
assert.ok([302, 303, 307, 308].includes(guest.status), `guest response: ${guest.status}`);
const signIn = new URL(guest.headers.get('location'), origin);
assert.equal(signIn.pathname, '/signin-with-chatgpt');
assert.equal(signIn.searchParams.get('return_to'), '/snowball');

await mkdir('artifacts/snowball', { recursive: true });
const browser = await chromium.launch({ headless: true });
try {
  for (const width of [390, 1280]) {
    const context = await browser.newContext({ viewport: { width, height: 844 } });
    await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin });
    await context.route('https://fonts.googleapis.com/**', route => route.fulfill({ contentType: 'text/css', body: '' }));
    await context.route(origin + '/**', route => route.continue({ headers: {
      ...route.request().headers(),
      'oai-authenticated-user-id': 'local-qa',
      'oai-authenticated-user-email': 'qa@example.invalid',
      'x-reels-bridge-key': process.env.BRIEFING_QA_KEY,
    } }));
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
    await page.goto(origin);
    await page.getByRole('link', { name: '스노우볼 전략' }).click();
    await page.getByRole('heading', { name: '스노우볼 전략' }).waitFor();
    assert.equal(new URL(page.url()).pathname, '/snowball');
    for (const label of ['원띵', '문샷', '방법론', '체크리스트']) {
      const tab = page.getByRole('tab', { name: label, exact: true });
      await tab.click();
      const panel = page.getByRole('tabpanel', { name: label, exact: true });
      await panel.waitFor();
      assert.equal(await tab.getAttribute('aria-selected'), 'true');
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), 0);
      if (label === '원띵') await page.screenshot({ path: `artifacts/snowball/site-snowball-${width}.png` });
      if (label === '방법론') {
        const prompt = panel.locator('.snow-prompt');
        await prompt.getByRole('button', { name: '프롬프트 복사' }).click();
        assert.equal(await page.evaluate(() => navigator.clipboard.readText()), await prompt.locator('p').textContent());
      }
    }
    const checkbox = page.getByRole('checkbox').first();
    await checkbox.check();
    await page.reload();
    await page.getByRole('tab', { name: '체크리스트' }).click();
    await page.waitForFunction(() => document.querySelector('input[type="checkbox"]:checked'));
    await page.getByRole('button', { name: '초기화' }).click();
    await page.reload();
    await page.getByRole('tab', { name: '체크리스트' }).click();
    await page.waitForFunction(() => document.querySelector('input[type="checkbox"]:enabled'));
    assert.equal(await checkbox.isChecked(), false);
    assert.deepEqual(errors, []);
    await context.close();
  }
  console.log('PASS: Snowball guest redirect, home entry, four tabs, clipboard, persisted checklist/reset, 390/1280 layout and console');
} finally {
  await browser.close();
}
