/* ============================================================
   Regression suite (2026-11-27): the equalizer must never stall
   playback. The original bug: eqInitGraph() built the filter chain
   but never connected the MediaElementSource into it, so turning
   the EQ ON rerouted the <audio> element into a dead end — the
   song froze (element reporting paused=false) and only a page
   refresh recovered it. These tests watch the real media clock
   through every EQ interaction.
   ============================================================ */
import { test, expect } from '@playwright/test';

async function login(page, email = 'member@example.test') {
  await page.goto('/');
  await page.fill('#login-email', email);
  await page.fill('#login-password', 'family-code');
  await page.click('#login-btn');
  await expect(page.locator('#app-screen')).toBeVisible({ timeout: 15_000 });
  await expect(page.locator('#song-list .song-row')).toHaveCount(4, { timeout: 15_000 });
}

async function audioInfo(page) {
  return page.evaluate(() => {
    const a = document.getElementById('audio');
    return {
      t: +a.currentTime.toFixed(2),
      paused: a.paused,
      ready: a.readyState,
      err: a.error ? a.error.code : null,
    };
  });
}

async function expectAdvancing(page, label, ms = 1200) {
  const i1 = await audioInfo(page);
  await page.waitForTimeout(ms);
  const i2 = await audioInfo(page);
  console.log(`[${label}]`, JSON.stringify(i1), '->', JSON.stringify(i2));
  expect(i2.t, `${label}: playback stalled (clock ${i1.t} -> ${i2.t})`).toBeGreaterThan(i1.t + 0.25);
  return i2;
}

async function playMorningWalk(page) {
  await page.locator('#song-list .song-row', { hasText: 'Morning Walk' }).click();
  await expect
    .poll(() => page.evaluate(() => document.getElementById('audio').duration), { timeout: 15_000 })
    .toBeGreaterThan(0);
  await expect
    .poll(() => page.evaluate(() => document.getElementById('audio').currentTime), { timeout: 15_000 })
    .toBeGreaterThan(0.5);
}

async function eqToggleOn(page) {
  await page.click('#btn-eq');
  await expect(page.locator('#eq-panel')).toBeVisible();
  await page.click('.eq-toggle');
  await expect(page.locator('.eq-toggle.on')).toBeVisible();
}

/* Toggle on, toggle off, close the panel — leaves the UI ready for
   further interaction (on small screens the open panel overlays the
   song list). */
async function eqCycle(page) {
  await eqToggleOn(page);
  await page.click('.eq-toggle');
  await expect(page.locator('.eq-toggle.on')).toHaveCount(0);
  await page.click('.eq-close');
  await expect(page.locator('#eq-panel')).toBeHidden();
}

test.describe('desktop (mouse pointer)', () => {
  test('EQ on then off keeps the song playing', async ({ page }) => {
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    await login(page);
    await playMorningWalk(page);
    await expectAdvancing(page, 'baseline');

    await eqToggleOn(page);
    await expectAdvancing(page, 'eq-on');

    await page.click('.eq-toggle');
    await expect(page.locator('.eq-toggle.on')).toHaveCount(0);
    await expectAdvancing(page, 'eq-off');
    expect(errors).toEqual([]);
  });

  test('after an EQ cycle the next song still loads and plays', async ({ page }) => {
    await login(page);
    // start from the FIRST row (newest first) so NEXT has somewhere to go:
    // from the last row, NEXT correctly just ends the queue (repeat off).
    await page.locator('#song-list .song-row', { hasText: 'Track 04' }).click();
    await expect
      .poll(() => page.evaluate(() => document.getElementById('audio').duration), { timeout: 15_000 })
      .toBeGreaterThan(0);
    await eqCycle(page);
    await page.click('#btn-next');
    await expect
      .poll(() => page.evaluate(() => document.getElementById('audio').currentSrc), { timeout: 15_000 })
      .toContain('stream');
    await expectAdvancing(page, 'next-after-eq-cycle');
    const title = await page.locator('#pc-title').textContent();
    expect(title).toBe('Kitchen Jam');       // the queue really advanced
  });
});

test.describe('mobile (touch — silent primer path active)', () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } });

  test('EQ on then off keeps the song playing', async ({ page }) => {
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    await login(page);
    await playMorningWalk(page);
    await expectAdvancing(page, 'baseline');

    await eqToggleOn(page);
    await expectAdvancing(page, 'eq-on');

    await page.click('.eq-toggle');
    await expect(page.locator('.eq-toggle.on')).toHaveCount(0);
    await expectAdvancing(page, 'eq-off');
    expect(errors).toEqual([]);
  });

  test('EQ toggled before the first song, then play', async ({ page }) => {
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    await login(page);
    await eqCycle(page);
    await playMorningWalk(page);
    await expectAdvancing(page, 'play-after-eq-cycle');
    expect(errors).toEqual([]);
  });
});

test('EQ saved ON is restored at the first playback after a reload', async ({ page }) => {
  await login(page);
  await eqToggleOn(page);
  await playMorningWalk(page);
  await expectAdvancing(page, 'eq-on');

  await page.reload();
  await expect(page.locator('#app-screen')).toBeVisible({ timeout: 15_000 });

  // toolbar reflects the saved state immediately
  await expect(page.locator('#btn-eq.on')).toBeVisible();

  // first playback rebuilds the graph — and the clock must keep running
  await playMorningWalk(page);
  await expectAdvancing(page, 'after-reload');
  const saved = JSON.parse(await page.evaluate(() => localStorage.getItem('om-eq')));
  expect(saved.on).toBe(true);
});
