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

async function checkPlaybook(page, edition, width) {
  const section = page.getByRole('region', { name: '애드포스트 활용 & 순차 실험 (C1-R1)' });
  const playbook = edition.adpostPlaybook;
  if (!playbook) {
    assert.equal(await section.count(), 0);
    return;
  }

  await page.getByRole('link', { name: '애드포스트 실험 보기' }).click();
  await section.waitFor();
  const cards = section.locator('details[data-experiment-id]');
  assert.deepEqual(await cards.evaluateAll(nodes => nodes.map(n => n.dataset.experimentId)),
    playbook.experiments.map(item => item.id));
  for (const [index, experiment] of playbook.experiments.entries()) {
    const card = cards.nth(index);
    const summary = card.locator('summary');
    const compact = (await summary.innerText()).replace(/\s+/g, ' ');
    for (const field of ['id', 'title', 'category', 'singleVariable', 'primaryMetric', 'duration', 'userMinutes']) {
      assert.ok(compact.includes(experiment[field].replace(/\s+/g, ' ')), 'Missing experiment summary field: ' + field);
    }
    assert.equal(await card.evaluate(node => node.open), false);
    await summary.click();
    const expanded = (await card.innerText()).replace(/\s+/g, ' ');
    for (const field of ['hypothesis', 'evidenceGrade', 'control', 'targetAndV3Hook', 'passRule', 'failRollbackRule', 'riskGuardrail']) {
      assert.ok(expanded.includes(experiment[field].replace(/\s+/g, ' ')), 'Missing experiment detail: ' + field);
    }
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), 0);
    await summary.click();
  }
  if (width === 390) {
    await section.locator('summary').filter({ hasText: '공식 규칙 TOP' }).click();
    await cards.first().locator('summary').click();
    // Capture the rules and first experiment together, without the rest of the backlog.
    await page.evaluate(() => window.scrollTo(0, 0));
    const area = await section.boundingBox();
    const card = await cards.first().boundingBox();
    await page.screenshot({ path: 'artifacts/snowball/site-snowball-adpost-390.png', fullPage: true,
      clip: { x: 0, y: Math.floor(area.y), width, height: Math.ceil(card.y + card.height - area.y) } });
  }
}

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
        await checkPlaybook(page, edition, width);
      }
      // Expand disclosures to test the longest rows at the actual device width.
      await panel.locator('details').evaluateAll(nodes => nodes.forEach(node => { node.open = true; }));
      const body = (await panel.innerText()).replace(/\s+/g, ' ');
      const expected = label === '원띵' ? [
        ...edition.oneThing.scoredCandidates.map(row => row.title),
        ...edition.oneThing.notToDoCorrected.map(row => row.resumeCondition),
        ...edition.oneThing.unknownMetrics,
        ...(edition.adpostPlaybook?.officialRulesTop5 ?? []),
        ...(edition.adpostPlaybook?.hardBansTop5 ?? []),
        ...(edition.adpostPlaybook?.setupChecklist.map(row => row.item) ?? []),
        ...(edition.adpostPlaybook?.officialExtensions.map(row => row.name) ?? []),
        ...(edition.adpostPlaybook?.mythsRejected.map(row => row.myth) ?? []),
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
