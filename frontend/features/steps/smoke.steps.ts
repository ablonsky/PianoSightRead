import { expect } from '@playwright/test';
import { createBdd } from 'playwright-bdd';

const { Given, When, Then } = createBdd();

let initialExcerptId = '';
let initialExcerptTitle = '';
let initialRatingText = '';

Given('I open the PianoSightRead app', async ({ page }) => {
  await page.goto('/');
  await page.evaluate(() => window.localStorage.clear());
  await page.reload();

  await expect(page.getByTestId('home-screen')).toBeVisible();
  await expect(page.getByTestId('engine-status')).toContainText('sightread-engine');
  await expect(page.getByTestId('home-start-practice-btn')).toBeEnabled({ timeout: 15_000 });
  await page.getByTestId('home-start-practice-btn').click();

  await expect(page.getByTestId('practice-screen')).toBeVisible();
  await expect(page.locator('[data-testid="osmd-container"] svg').first()).toBeVisible({
    timeout: 15_000,
  });
  await expect(page.getByTestId('start-count-in-btn')).toBeEnabled();

  initialExcerptId = await page.getByTestId('excerpt-select').inputValue();
  initialExcerptTitle = (await page.getByTestId('excerpt-title').textContent()) ?? '';
  initialRatingText = (await page.getByTestId('user-rating-pill').textContent()) ?? '';
});

Then('the engine status badge shows {string}', async ({ page }, text: string) => {
  await expect(page.getByTestId('engine-status')).toContainText(text);
});

Then('the sheet music container renders an SVG score', async ({ page }) => {
  const svgCount = await page.locator('[data-testid="osmd-container"] svg').count();
  expect(svgCount).toBeGreaterThan(0);
});

Then('rendered SVG notes are mapped to canonical score events', async ({ page }) => {
  const statusText = (await page.getByTestId('note-mapping-status').textContent()) ?? '';
  const match = statusText.match(/Notes mapped:\s*(\d+)\/(\d+)/);
  expect(match).not.toBeNull();
  const mapped = Number(match![1]);
  const total = Number(match![2]);
  expect(total).toBeGreaterThan(10);
  expect(mapped / total).toBeGreaterThanOrEqual(0.95);
});

Then('the excerpt displays its composer and public-domain source', async ({ page }) => {
  await expect(page.getByTestId('excerpt-composer')).toBeVisible();
  await expect(page.getByTestId('excerpt-source')).toContainText('Source:');
  await expect(page.getByTestId('excerpt-source')).toContainText(
    /Public Domain|GPL-3\.0|MIT|CC0-1\.0|CC BY 4\.0/,
  );
});

When(
  'I simulate a {string} rated sight-reading performance',
  async ({ page }, profile: string) => {
    const testId =
      profile === 'perfect'
        ? 'sim-perfect-btn'
        : profile === 'struggling'
          ? 'sim-struggling-btn'
          : 'sim-good-btn';
    await page.getByTestId(testId).click();
  },
);

Then('the review drawer displays pitch, rhythm, and updated rating', async ({ page }) => {
  await expect(page.getByTestId('review-drawer')).toBeVisible();
  await expect(page.getByTestId('review-composite')).toContainText('%');
  await expect(page.getByTestId('review-pitch')).toContainText('%');
  await expect(page.getByTestId('review-rhythm')).toContainText('%');
  await expect(page.getByTestId('review-rating-delta')).not.toHaveText('Unrated');
});

Then('rendered SVG noteheads show graded feedback', async ({ page }) => {
  const correctCount = await page
    .locator('[data-testid="osmd-container"] [data-note-grade="correct"]')
    .count();
  expect(correctCount).toBeGreaterThan(0);
});

Then('the current excerpt stays displayed while the next excerpt preloads', async ({ page }) => {
  await expect(page.getByTestId('excerpt-title')).toHaveText(initialExcerptTitle);
  await expect(page.getByTestId('preload-ready')).toBeVisible({ timeout: 10_000 });
});

When('I click Next Sight-Reading Excerpt from the review drawer', async ({ page }) => {
  await page.getByTestId('review-next-btn').click();
});

Then('a different unseen excerpt is displayed cleanly', async ({ page }) => {
  await expect(page.getByTestId('review-drawer')).toBeHidden();
  await expect(page.getByTestId('excerpt-select')).not.toHaveValue(initialExcerptId, {
    timeout: 10_000,
  });
  await expect(page.locator('[data-testid="osmd-container"] svg').first()).toBeVisible({
    timeout: 10_000,
  });
});

When('I enter unrated Wait Mode', async ({ page }) => {
  await page.getByTestId('start-wait-btn').click();
  await expect(page.getByTestId('wait-mode-banner')).toBeVisible();
});

When('I play the next Wait Mode chord via the simulator', async ({ page }) => {
  await page.getByTestId('sim-wait-chord-btn').click();
});

Then('Wait Mode advances to step 1 and colors the played notes green', async ({ page }) => {
  await expect(page.getByTestId('wait-mode-banner')).toContainText('Step 1 /');
  const greenCount = await page
    .locator('[data-testid="osmd-container"] [data-note-grade="correct"]')
    .count();
  expect(greenCount).toBeGreaterThan(0);
});

Then('my sight-reading rating remains unchanged', async ({ page }) => {
  await expect(page.getByTestId('user-rating-pill')).toHaveText(initialRatingText);
});

When('I enable the QWERTY piano simulator', async ({ page }) => {
  await page.getByTestId('qwerty-toggle').check();
  await expect(page.getByTestId('qwerty-strip')).toBeVisible();
});

When('I press keyboard key {string}', async ({ page }, code: string) => {
  await page.keyboard.press(code);
});

Then('the simulated last played note shows {string}', async ({ page }, noteName: string) => {
  await expect(page.getByTestId('sim-last-note')).toContainText(noteName);
});

When('I click Try Again in Tempo from the review drawer', async ({ page }) => {
  await page.getByTestId('review-retry-tempo-btn').click();
});

Then('the count-in banner appears on the same excerpt', async ({ page }) => {
  await expect(page.getByTestId('count-in-banner')).toBeVisible();
  await expect(page.getByTestId('excerpt-title')).toHaveText(initialExcerptTitle);
});

When('I select an excerpt matching {string}', async ({ page }, query: string) => {
  const select = page.getByTestId('excerpt-select');
  const matchingValue = await select.evaluate((el, q) => {
    const htmlSelect = el as HTMLSelectElement;
    const option = Array.from(htmlSelect.options).find((o) =>
      o.text.toLowerCase().includes(q.toLowerCase()),
    );
    return option?.value ?? null;
  }, query);
  expect(matchingValue).not.toBeNull();
  await select.selectOption(matchingValue!);
  await expect(page.getByTestId('excerpt-title')).toContainText(query, { timeout: 10_000 });
  await expect(page.locator('[data-testid="osmd-container"] svg').first()).toBeVisible({
    timeout: 15_000,
  });
});

Then(
  'the sheet music stage is scrollable and the practice action bar stays inside the viewport',
  async ({ page }) => {
    const stageOverflow = await page
      .getByTestId('paper-stage')
      .evaluate((el) => window.getComputedStyle(el).overflowY);
    expect(['auto', 'scroll']).toContain(stageOverflow);

    const actionBar = page.getByTestId('practice-action-bar');
    await expect(actionBar).toBeVisible();
    const box = await actionBar.boundingBox();
    const viewport = page.viewportSize();
    expect(box).not.toBeNull();
    expect(viewport).not.toBeNull();
    expect(box!.y + box!.height).toBeLessThanOrEqual(viewport!.height + 2);
  },
);

When('I navigate back to the Home screen', async ({ page }) => {
  await page.getByTestId('back-home-btn').click();
});

Then('the Home screen is displayed cleanly', async ({ page }) => {
  await expect(page.getByTestId('home-screen')).toBeVisible();
  await expect(page.getByTestId('home-start-practice-btn')).toBeEnabled();
});

When('I open the Progress and Skills modal', async ({ page }) => {
  await page.getByTestId('open-stats-btn').click();
  await expect(page.getByTestId('stats-modal')).toBeVisible();
});

Then('the rating trend chart and corpus summary are visible', async ({ page }) => {
  await expect(page.getByTestId('rating-trend-chart')).toBeVisible();
  await expect(page.locator('[data-testid="rating-trend-chart"] polyline')).toBeVisible();
  await expect(page.getByTestId('stats-corpus-summary')).toContainText('excerpts');
  await expect(page.getByTestId('stats-target-weaknesses-toggle')).toBeVisible();
});

Given('I open the PianoSightRead app on the Home screen', async ({ page }) => {
  await page.goto('/');
  await page.evaluate(() => window.localStorage.clear());
  await page.reload();
  await expect(page.getByTestId('home-screen')).toBeVisible();
  await expect(page.getByTestId('home-library-btn')).toBeEnabled({ timeout: 15_000 });
});

When('I open the Music Library and filter by Christmas music', async ({ page }) => {
  await page.getByTestId('home-library-btn').click();
  await expect(page.getByTestId('library-screen')).toBeVisible();
  await page.getByTestId('chip-christmas').click();
});

Then('the library lists public-domain Christmas pieces', async ({ page }) => {
  const count = await page.getByTestId('library-item').count();
  expect(count).toBeGreaterThan(0);
});

When('I open the first library piece in Practice', async ({ page }) => {
  await page.getByTestId('library-open-btn').first().click();
  await expect(page.getByTestId('practice-screen')).toBeVisible();
  await expect(page.locator('[data-testid="osmd-container"] svg').first()).toBeVisible({
    timeout: 15_000,
  });
});

Then(
  'Practice defaults to Unrated with an optional Play Rated button for unseen pieces',
  async ({ page }) => {
    await expect(page.getByTestId('start-count-in-btn')).toContainText('Unrated');
    await expect(page.getByTestId('library-play-rated-btn')).toBeVisible();
  },
);

When('I return to the Music Library and filter by Played', async ({ page }) => {
  await page.getByTestId('open-library-btn').click();
  await expect(page.getByTestId('library-screen')).toBeVisible();
  await page.getByTestId('chip-played').click();
});

Then('the played piece shows a Played badge', async ({ page }) => {
  await expect(page.getByTestId('played-badge').first()).toBeVisible();
  await expect(page.getByTestId('played-badge').first()).toContainText('Played');
});

When('I open Chord Reading mode from the Home screen', async ({ page }) => {
  await page.getByTestId('home-chord-reading-btn').click();
  await expect(page.getByTestId('chord-reading-screen')).toBeVisible();
});

Then('a Fake Book lead sheet renders an SVG chart', async ({ page }) => {
  await expect(page.getByTestId('chord-sheet-title')).toBeVisible({ timeout: 10_000 });
  await expect(page.locator('[data-testid="osmd-container"] svg').first()).toBeVisible({
    timeout: 15_000,
  });
});

When('I simulate a broken-chord Fake Book run', async ({ page }) => {
  await page.getByTestId('chord-sim-run-btn').click();
});

Then('the Chord Reading review displays melody and chord accuracy pills', async ({ page }) => {
  await expect(page.getByTestId('chord-review-drawer')).toBeVisible();
  await expect(page.getByTestId('chord-review-melody')).toContainText('%');
  await expect(page.getByTestId('chord-review-chords')).toContainText('%');
  await expect(page.getByTestId('chord-outcome-strip')).toBeVisible();
});

Then(
  'unwanted extra notes are drawn as red dots directly on the sheet music SVG',
  async ({ page }) => {
    await expect(page.getByTestId('review-extra-count')).toContainText('red dots');
    const dots = page.locator('[data-testid="osmd-container"] [data-testid="extra-note-dot"]');
    const count = await dots.count();
    expect(count).toBeGreaterThan(0);

    const svgBox = await page
      .locator('[data-testid="osmd-container"] svg')
      .first()
      .boundingBox();
    const dotBox = await dots.first().boundingBox();
    expect(svgBox).not.toBeNull();
    expect(dotBox).not.toBeNull();
    expect(dotBox!.x).toBeGreaterThanOrEqual(svgBox!.x);
    expect(dotBox!.x).toBeLessThanOrEqual(svgBox!.x + svgBox!.width);
    expect(dotBox!.y).toBeGreaterThanOrEqual(svgBox!.y);
    expect(dotBox!.y).toBeLessThanOrEqual(svgBox!.y + svgBox!.height);
  },
);
