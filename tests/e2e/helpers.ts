import type { Page } from '@playwright/test';
import { expect } from './fixtures';

/** Open the QR fallback if needed and copy the link it encodes. */
export async function copyLink(page: Page) {
  const copy = page.getByRole('button', { name: 'Copy pairing link', exact: true });
  const summary = page.getByText('Use a QR code instead', { exact: true });
  await expect(summary).toBeVisible();
  if (!(await copy.isVisible())) await summary.click();
  await copy.click();
  return page.evaluate(() => navigator.clipboard.readText());
}

export async function startBaby(page: Page) {
  await page.goto('/');
  await page.getByRole('button', { name: /Baby unit/ }).click();
  await page.getByRole('button', { name: 'Start camera & microphone' }).click();
  await expect(page.getByRole('status')).toHaveText('Waiting for the other device');
  const link = await copyLink(page);
  await expect(page.getByRole('img', { name: /Scan this pairing code/ })).toBeVisible();
  return link;
}
