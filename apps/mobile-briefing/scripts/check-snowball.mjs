// Exercise the strategy page through the home link on the built local Worker.
import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import { chromium } from '@playwright/test';

const origin = process.env.MONITOR_TEST_ORIGIN;
assert.ok(['127.0.0.1', 'localhost'].includes(new URL(origin).hostname));
const guest = await fetch(origin + '/snowball', { redirect: 'manual' });
assert.ok([302, 303, 307, 308].includes(guest.status), `guest response: ${guest.status}`);
const signIn = new URL(guest.headers.get('location'), origin);
assert.equal(signIn.pathname, '/signin-with-chatgpt');
assert.equal(signIn.searchParams.get('return_to'), '/snowball');

const editionFile = new URL('../lib/private/snowball.json', import.meta.url);
let edition;
try {
  edition = JSON.parse(await readFile(editionFile, 'utf8'));
} catch (error) {
  if (error.code !== 'ENOENT') throw error;
}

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
    if (!edition) {
      await page.getByText('이 사이트에 등록된 전략이 없습니다.').waitFor();
      assert.deepEqual(errors, []);
      await context.close();
      continue;
    }
    for (const label of ['원띵', '문샷', '방법론', '체크리스트']) {
      const tab = page.getByRole('tab', { name: label, exact: true });
      await tab.click();
      const panel = page.getByRole('tabpanel', { name: label, exact: true });
      await panel.waitFor();
      assert.equal(await tab.getAttribute('aria-selected'), 'true');
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), 0);
      if (label === '원띵') {
        await page.screenshot({ path: `artifacts/snowball/site-snowball-${width}.png` });
      }
      // Expand disclosures to test the longest rows at the actual device width.
      await panel.locator('details').evaluateAll(nodes => nodes.forEach(node => { node.open = true; }));
      const body = (await panel.innerText()).replace(/\s+/g, ' ');
      const expected = label === '원띵' ? [
        ...edition.oneThing.scoredCandidates.map(row => row.title),
        ...edition.oneThing.notToDoCorrected.map(row => row.resumeCondition),
        ...edition.oneThing.unknownMetrics,
      ] : label === '문샷' ? [
        ...edition.moonshot.hypotheses.map(row => row.verdict),
        ...edition.moonshot.topMoonshot.corrections,
        ...edition.moonshot.mainlineBridges.map(row => row.insight),
      ] : label === '방법론' ? [
        edition.methodology.scorecard.formula,
        ...edition.methodology.crossCheckDiscrepancies.map(row => row.resolution),
      ] : edition.actions.map(row => row.title);
      for (const value of expected) {
        assert.ok(body.includes(value.replace(/\s+/g, ' ')), `Missing edition content in ${label}`);
      }
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), 0);
      if (label === '방법론') {
        const prompt = panel.locator('.snow-prompt');
        const select = prompt.getByRole('combobox');
        assert.equal(await select.locator('option').count(), edition.methodology.reusablePrompts.length);
        for (const [index, entry] of edition.methodology.reusablePrompts.entries()) {
          await select.selectOption({ index });
          await prompt.getByRole('button', { name: '프롬프트 복사' }).click();
          assert.equal(await page.evaluate(() => navigator.clipboard.readText()), entry.template);
          assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), 0);
        }
      }
    }
    assert.equal(await page.getByRole('checkbox').count(), edition.actions.length);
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
  console.log(edition
    ? 'PASS: authenticated strategy edition, home entry, four tabs, all prompts, checklist persistence/reset and two viewport widths'
    : 'PASS: guest redirect and authenticated empty strategy library at both viewport widths');
} finally {
  await browser.close();
}
