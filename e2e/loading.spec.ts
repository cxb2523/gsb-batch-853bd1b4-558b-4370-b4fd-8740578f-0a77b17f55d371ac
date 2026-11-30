import { expect, test, type Page } from '@playwright/test';

// Second visit uses cache: assets from the Service Worker, procedural results from the bake cache.
// See docs/design-notes.md (engineering notes).
test.use({ launchOptions: { args: ['--enable-unsafe-webgpu', '--ignore-gpu-blocklist'] } });

const ready = (page: Page) =>
  expect(page.locator('#boot')).toHaveClass(/done|is-done/, { timeout: 120_000 });

test('a second visit loads from the service worker and the bake cache', async ({ page }) => {
  const bakeLines: string[] = [];
  page.on('console', (message) => {
    if (message.text().startsWith('[bake]')) bakeLines.push(message.text());
  });
  await page.goto('/?q=test&noaudio=1', { waitUntil: 'domcontentloaded' });
  await ready(page);
  await page.evaluate(() => navigator.serviceWorker.ready);
  expect(bakeLines.at(-1)).toMatch(/hits 0 misses [1-9]/);

  await page.reload({ waitUntil: 'domcontentloaded' });
  await ready(page);
  const resources = await page.evaluate(() =>
    performance.getEntriesByType('resource').map((r) => ({
      viaWorker: (r as PerformanceResourceTiming).workerStart > 0,
      bytes: (r as PerformanceResourceTiming).transferSize,
    })),
  );
  expect(resources.length).toBeGreaterThan(0);
  expect(resources.every((r) => r.viaWorker && r.bytes === 0)).toBe(true);
  expect(bakeLines.at(-1)).toMatch(/hits [1-9]\d* misses 0/);
});
