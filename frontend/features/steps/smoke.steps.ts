import { expect } from '@playwright/test';
import { createBdd } from 'playwright-bdd';

const { Given, When, Then } = createBdd();

let previousTitle = '';

Given('I open the PianoSightRead app', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByTestId('engine-status')).toContainText('sightread-engine');
  await expect(page.locator('[data-testid="osmd-container"] svg').first()).toBeVisible({
    timeout: 15_000,
  });
  await expect(page.getByTestId('simulate-grading-btn')).toBeEnabled();
  previousTitle = (await page.getByTestId('excerpt-title').textContent()) ?? '';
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
  // Expect high deterministic alignment between Python score_events and OSMD SVG noteheads
  expect(mapped / total).toBeGreaterThanOrEqual(0.95);
});

When('I click the Simulate Grading button', async ({ page }) => {
  await page.getByTestId('simulate-grading-btn').click();
});

Then(
  'rendered noteheads include {string}, {string}, and {string} grades',
  async ({ page }, g1: string, g2: string, g3: string) => {
    for (const grade of [g1, g2, g3]) {
      const count = await page
        .locator(`[data-testid="osmd-container"] [data-note-grade="${grade}"]`)
        .count();
      expect(count, `Expected rendered noteheads with grade "${grade}"`).toBeGreaterThan(0);
    }
  },
);

When('I click the Reset Colors button', async ({ page }) => {
  await page.getByTestId('reset-colors-btn').click();
});

Then('no rendered noteheads have active error grades', async ({ page }) => {
  const coloredCount = await page
    .locator(
      '[data-testid="osmd-container"] [data-note-grade="correct"], [data-testid="osmd-container"] [data-note-grade="timing_off"], [data-testid="osmd-container"] [data-note-grade="missed"]',
    )
    .count();
  expect(coloredCount).toBe(0);
});

When('I click the Next Excerpt button', async ({ page }) => {
  await page.getByTestId('next-excerpt-btn').click();
});

Then('the displayed excerpt title changes and renders an SVG score', async ({ page }) => {
  await expect(page.getByTestId('excerpt-title')).not.toHaveText(previousTitle, {
    timeout: 10_000,
  });
  await expect(page.locator('[data-testid="osmd-container"] svg').first()).toBeVisible({
    timeout: 10_000,
  });
});
