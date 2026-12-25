import type { BrowserContext, Page } from '@playwright/test';
import { expect, test } from './fixtures';

const live = (page: Page) => expect(page.getByRole('status')).toHaveText('Connected', { timeout: 20_000 });
const number = (page: Page) => page.locator('.match-number');

async function start(baby: Page) {
  await baby.goto('/');
  await baby.getByRole('button', { name: /Baby unit/ }).click();
  await baby.getByRole('button', { name: 'Start camera & microphone' }).click();
  await expect(baby.locator('.short-code strong')).toHaveText(/^\d{4}$/);
}
async function look(context: BrowserContext) {
  const parent = await context.newPage();
  await parent.goto('/');
  await parent.getByRole('button', { name: /Parent unit/ }).click();
  return parent;
}
async function moving(parent: Page) {
  const time = () => parent.getByLabel('Live baby video').evaluate((video: HTMLVideoElement) => video.currentTime);
  const before = await time();
  await expect.poll(time).toBeGreaterThan(before);
}

test('one tap finds the baby phone, Allow pairs it, and both phones reconnect after reopening', async ({ page: baby, browser }) => {
  await baby.setViewportSize({ width: 390, height: 844 });
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  try {
    const parent = await look(context);
    await expect(parent.getByText('Looking for your baby phone')).toBeVisible();
    await start(baby);
    await baby.screenshot({ path: 'test-results/one-tap-baby.png', fullPage: true });
    await expect(parent.getByText('Baby phone found')).toBeVisible();
    await parent.screenshot({ path: 'test-results/one-tap-found.png', fullPage: true });
    await parent.getByRole('button', { name: 'Connect', exact: true }).click();
    await expect(number(parent)).toHaveText(/^\d\d$/);
    await expect(number(baby)).toHaveText((await number(parent).textContent())!);
    await parent.screenshot({ path: 'test-results/one-tap-confirm.png', fullPage: true });
    await baby.screenshot({ path: 'test-results/one-tap-allow.png', fullPage: true });
    // Nothing is handed over before someone taps Allow.
    expect(await parent.evaluate(() => localStorage.length)).toBe(0);
    expect(await baby.evaluate(() => localStorage.length)).toBe(0);
    await baby.getByRole('button', { name: 'Allow', exact: true }).click();
    await live(parent);
    await live(baby);
    await moving(parent);

    await Promise.all([baby.reload(), parent.reload()]);
    await live(parent);
    await live(baby);
    await moving(parent);

    await baby.getByRole('button', { name: 'Stop & go back' }).click();
    await baby.getByRole('button', { name: /Baby unit/ }).click();
    await live(baby);
    await live(parent);
  } finally {
    await context.close();
  }
});

test('no external discovery server is used, and the code works when the phone is not listed', async ({ page: baby, browser }) => {
  const watch = (page: Page) => page.addInitScript(() => {
    const servers: unknown[] = [];
    const Native = RTCPeerConnection;
    window.RTCPeerConnection = class extends Native {
      constructor(config?: RTCConfiguration) {
        super(config);
        servers.push(config?.iceServers);
      }
    };
    Object.assign(window, { __servers: servers });
  });
  await watch(baby);
  await start(baby);
  const context = await browser.newContext();
  try {
    const parent = await context.newPage();
    await watch(parent);
    await parent.goto('/');
    await parent.getByRole('button', { name: /Parent unit/ }).click();
    await parent.getByText('Not showing up?').click();
    await parent.getByLabel(/Enter the baby phone’s code/).fill((await baby.locator('.short-code strong').textContent())!);
    await parent.getByRole('button', { name: 'Connect with code' }).click();
    await baby.getByRole('button', { name: 'Allow', exact: true }).click();
    await live(parent);
    for (const page of [baby, parent])
      expect(await page.evaluate(() => (window as any).__servers)).toEqual([[]]);
  } finally {
    await context.close();
  }
});

test('refusing shares nothing, and a new pairing code locks out phones allowed before', async ({ page: baby, browser }) => {
  await start(baby);
  const context = await browser.newContext();
  try {
    const parent = await look(context);
    await parent.getByRole('button', { name: 'Connect', exact: true }).click();
    await baby.getByRole('button', { name: 'Don’t allow' }).click();
    await expect(parent.getByRole('alert')).toContainText('did not allow');
    expect(await parent.evaluate(() => localStorage.length)).toBe(0);
    await parent.getByRole('button', { name: 'Connect', exact: true }).click();
    await expect(number(baby)).toBeVisible();
    await parent.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(number(baby)).toHaveCount(0);
    await expect(parent.getByRole('alert')).toHaveCount(0);
    await parent.getByRole('button', { name: 'Connect', exact: true }).click();
    await baby.getByRole('button', { name: 'Allow', exact: true }).click();
    await live(parent);

    await parent.clock.install();
    await baby.getByRole('button', { name: 'Options', exact: true }).click();
    await baby.getByRole('button', { name: 'New pairing code', exact: true }).click();
    expect(await baby.evaluate(() => localStorage.length)).toBe(0);
    await expect(parent.getByRole('status')).toHaveText('Reconnecting');
    await parent.reload();
    await expect(parent.getByRole('status')).toHaveText('Waiting for the other device');
    await parent.clock.fastForward(30_000);
    await parent.getByRole('button', { name: 'Pair again' }).click();
    await expect(parent.getByText('Baby phone found')).toBeVisible();
  } finally {
    await context.close();
  }
});

test('a baby phone saved in audio only resumes without turning the camera on', async ({ page: baby, browser }) => {
  await baby.goto('/');
  await baby.getByRole('button', { name: /Baby unit/ }).click();
  await baby.getByLabel('Monitoring mode').selectOption('audio');
  await baby.getByRole('button', { name: 'Start microphone' }).click();
  const context = await browser.newContext();
  try {
    const parent = await look(context);
    await parent.getByRole('button', { name: 'Connect', exact: true }).click();
    await baby.getByRole('button', { name: 'Allow', exact: true }).click();
    await live(parent);
    await baby.reload();
    await live(baby);
    expect(await baby.getByLabel('Baby camera preview').evaluate((video: HTMLVideoElement) =>
      (video.srcObject as MediaStream).getTracks().map((track) => track.kind))).toEqual(['audio']);
  } finally {
    await context.close();
  }
});

test('both live screens are dark and say plainly when the connection is lost', async ({ page: baby, browser }) => {
  const dark = (page: Page) => page.evaluate(() => getComputedStyle(document.body).backgroundColor);
  await start(baby);
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  try {
    const parent = await look(context);
    expect(await dark(parent)).toBe('rgb(244, 242, 248)');
    await parent.getByRole('button', { name: 'Connect', exact: true }).click();
    await baby.getByRole('button', { name: 'Allow', exact: true }).click();
    await live(parent);
    const status = parent.locator('.viewer-status');
    await expect(status).toHaveText('Live');
    await expect(baby.getByRole('heading', { name: 'Parent connected' })).toBeVisible();
    for (const page of [baby, parent]) expect(await dark(page)).toBe('rgb(21, 18, 28)');

    await baby.goto('about:blank');
    await expect(status).toHaveText('Connection lost', { timeout: 20_000 });
    await expect(parent.getByRole('alert')).toContainText('You can’t see or hear your baby. Reconnecting…');
    await expect(parent.getByRole('alert')).toContainText(/Lost \d+s ago/);
    await baby.goto('/');
    await live(parent);
    await expect(status).toHaveText('Live');
    await expect(parent.getByRole('alert')).toHaveCount(0);

    await parent.getByRole('button', { name: 'Stop & go back' }).click();
    await expect(baby.getByRole('heading', { name: 'Parent disconnected' })).toBeVisible({ timeout: 20_000 });
    expect(await dark(parent)).toBe('rgb(244, 242, 248)');
  } finally {
    await context.close();
  }
});
