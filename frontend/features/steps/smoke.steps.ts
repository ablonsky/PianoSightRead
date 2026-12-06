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

  await expect(page.getByTestId('engine-status')).toContainText('sightread-engine');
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
