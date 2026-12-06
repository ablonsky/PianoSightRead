import { expect } from '@playwright/test';
import { createBdd } from 'playwright-bdd';

const { Given, When, Then } = createBdd();

Given('I open the PianoSightRead app', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByTestId('engine-status')).toContainText('sightread-engine');
});

When('I set the rating slider to {int}', async ({ page }, rating: number) => {
  const slider = page.getByTestId('rating-slider');
  await slider.fill(String(rating));
  await expect(page.getByTestId('rating-value')).toHaveText(String(rating));
});

Then('the engine status badge shows {string}', async ({ page }, text: string) => {
  await expect(page.getByTestId('engine-status')).toContainText(text);
});

Then('the displayed grade band is {string}', async ({ page }, expectedLabel: string) => {
  await expect(page.getByTestId('grade-output')).toContainText(expectedLabel);
});
