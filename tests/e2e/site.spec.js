import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const fixture = fileURLToPath(new URL('../../site/img/lil-bub.jpg', import.meta.url));

function watchForErrors(page) {
  const errors = [];
  page.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()); });
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('requestfailed', (request) => errors.push(`failed: ${request.url()}`));
  return errors;
}

// Hash of the canvas pixels, to see that the picture changed.
const canvasFingerprint = (page) => page.locator('#canvas').evaluate((canvas) => canvas.toDataURL().length + ':' + canvas.width);

test('home page loads the example picture without errors', async ({ page }) => {
  const errors = watchForErrors(page);
  await page.goto('/');
  await expect(page.locator('h1')).toHaveText('Pixelate');
  await expect.poll(() => page.locator('#canvas').evaluate((c) => c.width)).toBe(1280);
  expect(errors).toEqual([]);
});

test('slider changes the block size', async ({ page }) => {
  await page.goto('/');
  await expect.poll(() => page.locator('#canvas').evaluate((c) => c.width)).toBe(1280);
  const before = await canvasFingerprint(page);
  await page.locator('#block-size').fill('80');
  await expect(page.locator('#block-size-value')).toHaveText('80px');
  expect(await canvasFingerprint(page)).not.toBe(before);
});

test('choosing a photo pixelates it and saving downloads a PNG', async ({ page }) => {
  await page.goto('/');
  await page.locator('#file').setInputFiles({ name: 'my cat.jpg', mimeType: 'image/jpeg', buffer: await readFile(fixture) });
  await expect(page.locator('#status')).toHaveText('Pixelating my cat.jpg');
  const [download] = await Promise.all([page.waitForEvent('download'), page.locator('#download').click()]);
  // Linux WebKit swaps the space for an underscore in download names.
  expect(download.suggestedFilename()).toMatch(/^my[ _]cat-pixelated\.png$/);
  const bytes = await readFile(await download.path());
  expect(bytes.subarray(1, 4).toString()).toBe('PNG');
});

test('a file that is not an image is refused', async ({ page }) => {
  await page.goto('/');
  await page.locator('#file').setInputFiles({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('hello') });
  await expect(page.locator('#status')).toContainText("notes.txt isn't an image");
});

test('a broken image file reports an error', async ({ page }) => {
  await page.goto('/');
  await page.locator('#file').setInputFiles({ name: 'broken.png', mimeType: 'image/png', buffer: Buffer.from('not really a png') });
  await expect(page.locator('#status')).toContainText("Couldn't open broken.png");
});

for (const path of ['/', '/about.html', '/no-such-page']) {
  test(`no accessibility violations on ${path}`, async ({ page }) => {
    await page.goto(path);
    const results = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa']).analyze();
    expect(results.violations).toEqual([]);
  });
}

test('the about page carries the artist statement and is linked from the home page', async ({ page }) => {
  const errors = watchForErrors(page);
  await page.goto('/');
  await page.getByRole('link', { name: 'about Pixelate' }).click();
  await expect(page.getByRole('heading', { name: 'Artist statement' })).toBeVisible();
  await expect(page.locator('main')).toContainText('the photo never leaves your phone or computer');
  for (const sel of ['meta[property="og:image"]', 'script[type="application/ld+json"]']) await expect(page.locator(sel)).toHaveCount(1);
  JSON.parse(await page.locator('script[type="application/ld+json"]').textContent());
  expect(errors).toEqual([]);
});

test('missing pages get the 404 page, marked noindex', async ({ page }) => {
  await page.goto('/no-such-page');
  await expect(page.locator('h1')).toHaveText('Not found');
  await expect(page.locator('meta[name="robots"]')).toHaveAttribute('content', 'noindex');
});

test('metadata is complete', async ({ page, request }) => {
  await page.goto('/');
  const head = page.locator('head');
  for (const selector of [
    'link[rel="canonical"]', 'meta[name="description"]', 'meta[property="og:image"]', 'meta[name="twitter:card"]',
    'meta[name="color-scheme"][content="only dark"]', 'meta[name="darkreader-lock"]', 'link[rel="manifest"]',
  ]) {
    await expect(head.locator(selector), selector).toHaveCount(1);
  }
  expect((await head.locator('meta[name="description"]').getAttribute('content')).length).toBeLessThan(160);
  await expect(page.locator('h1')).toHaveCount(1);
  for (const path of ['/img/share.png', '/img/apple-touch-icon.png', '/img/icon-192.png', '/img/icon-512.png', '/img/favicon-32.png', '/favicon.svg', '/robots.txt', '/sitemap.xml', '/.well-known/security.txt']) {
    expect((await request.get(path)).status(), path).toBe(200);
  }
});

for (const width of [320, 390]) {
  test(`no sideways scroll at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    await page.goto('/');
    await expect.poll(() => page.locator('#canvas').evaluate((c) => c.width)).toBe(1280);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
  });
}

test('content stays in the centered column at 2560px', async ({ page }) => {
  await page.setViewportSize({ width: 2560, height: 1400 });
  await page.goto('/');
  await expect.poll(() => page.locator('#canvas').evaluate((c) => c.width)).toBe(1280);
  const left = (2560 - 1440) / 2;
  for (const selector of ['h1', '.controls', '#canvas', '.page-footer p']) {
    const box = await page.locator(selector).first().boundingBox();
    expect(box.x, selector).toBeGreaterThanOrEqual(left - 1);
    expect(box.x + box.width, selector).toBeLessThanOrEqual(left + 1440 + 1);
  }
});

// Turns a canvas into a PNG Buffer inside the page. Uses a regular canvas, not
// OffscreenCanvas, which WebKit on iOS doesn't have.
const canvasToPng = async (page) => {
  const base64 = await page.evaluate(() => {
    const canvas = window.__scratchCanvas;
    const url = canvas.toDataURL('image/png');
    return url.slice(url.indexOf(',') + 1);
  });
  return Buffer.from(base64, 'base64');
};

// Makes a PNG of the given size inside the browser, so tests don't need an image library.
async function makePng(page, width, height) {
  await page.evaluate(([w, h]) => {
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const context = canvas.getContext('2d');
    context.fillStyle = '#ff4fd8';
    context.fillRect(0, 0, w / 2, h);
    context.fillStyle = '#2050ff';
    context.fillRect(w / 2, 0, w / 2, h);
    window.__scratchCanvas = canvas;
  }, [width, height]);
  return canvasToPng(page);
}

// Width and height from a PNG's IHDR chunk.
const pngSize = (bytes) => ({ width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) });

// Makes a PNG with a diagonal gradient, so different block sizes give different pixels.
async function makeGradientPng(page, width, height) {
  await page.evaluate(([w, h]) => {
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const context = canvas.getContext('2d');
    const gradient = context.createLinearGradient(0, 0, w, h);
    gradient.addColorStop(0, '#ff0040');
    gradient.addColorStop(0.5, '#ffe000');
    gradient.addColorStop(1, '#0040ff');
    context.fillStyle = gradient;
    context.fillRect(0, 0, w, h);
    window.__scratchCanvas = canvas;
  }, [width, height]);
  return canvasToPng(page);
}

// Reads the four channels at each relative {x, y} point of a PNG.
async function pngSamples(page, bytes, points) {
  return page.evaluate(async ([base64, relativePoints]) => {
    const binary = atob(base64);
    const data = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) data[i] = binary.charCodeAt(i);
    const url = URL.createObjectURL(new Blob([data], { type: 'image/png' }));
    try {
      const image = new Image();
      image.src = url;
      await image.decode();
      const canvas = document.createElement('canvas');
      canvas.width = image.width;
      canvas.height = image.height;
      const context = canvas.getContext('2d');
      context.drawImage(image, 0, 0);
      return relativePoints.map(({ x, y }) => [
        ...context.getImageData(Math.min(image.width - 1, Math.floor(x * image.width)), Math.min(image.height - 1, Math.floor(y * image.height)), 1, 1).data,
      ]);
    } finally {
      URL.revokeObjectURL(url);
    }
  }, [bytes.toString('base64'), points]);
}

// The preview canvas's pixels at the same relative points.
async function canvasSamples(page, points) {
  return page.locator('#canvas').evaluate((canvas, relativePoints) => {
    const context = canvas.getContext('2d');
    return relativePoints.map(({ x, y }) => [
      ...context.getImageData(Math.min(canvas.width - 1, Math.floor(x * canvas.width)), Math.min(canvas.height - 1, Math.floor(y * canvas.height)), 1, 1).data,
    ]);
  }, points);
}

// Holds createImageBitmap for the named files until the test releases them, so a slow
// first pick can be made to finish after a fast second one.
const holdDecodes = async (page, names) => page.evaluate((fileNames) => {
  for (const name of fileNames) {
    window.__decodeGates[name] = new Promise((resolve) => { window.__decodeWaiters[name] = resolve; });
  }
}, names);
const releaseDecode = async (page, name) => page.evaluate((fileName) => {
  const resolve = window.__decodeWaiters[fileName];
  delete window.__decodeWaiters[fileName];
  delete window.__decodeGates[fileName];
  resolve?.();
}, name);

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    const originalCreateImageBitmap = window.createImageBitmap;
    window.__decodeGates = {};
    window.__decodeWaiters = {};
    window.__closedBitmaps = 0;
    if (window.ImageBitmap) {
      const originalClose = ImageBitmap.prototype.close;
      ImageBitmap.prototype.close = function close() {
        window.__closedBitmaps++;
        return originalClose.call(this);
      };
    }
    window.createImageBitmap = async (source, ...rest) => {
      const gate = window.__decodeGates[source.name];
      if (gate) await gate;
      return originalCreateImageBitmap(source, ...rest);
    };
  });
});

test('a slow first pick cannot overwrite the photo picked after it', async ({ page }) => {
  await page.goto('/');
  await holdDecodes(page, ['slow.png']);
  await page.locator('#file').setInputFiles({ name: 'slow.png', mimeType: 'image/png', buffer: await makeGradientPng(page, 200, 100) });
  // Save waits for the decode to settle.
  await expect(page.locator('#download')).toBeDisabled();
  // A second pick finishes first.
  await page.locator('#file').setInputFiles({ name: 'fast.png', mimeType: 'image/png', buffer: await readFile(fixture) });
  await expect(page.locator('#status')).toHaveText('Pixelating fast.png');
  await expect(page.locator('#download')).toBeEnabled();
  await expect(page.locator('#canvas')).toHaveAttribute('aria-label', 'fast.png, pixelated');
  // The slow decode lands late; it must be dropped and closed, not drawn.
  await releaseDecode(page, 'slow.png');
  await expect.poll(() => page.evaluate(() => window.__closedBitmaps)).toBe(2);
  await page.waitForTimeout(150);
  await expect(page.locator('#status')).toHaveText('Pixelating fast.png');
  await expect(page.locator('#canvas')).toHaveAttribute('aria-label', 'fast.png, pixelated');
  const [download] = await Promise.all([page.waitForEvent('download'), page.locator('#download').click()]);
  // Linux WebKit swaps the space for an underscore in download names.
  expect(download.suggestedFilename()).toMatch(/^fast-pixelated\.png$/);
});

test('a slow pick that lands after a clear file stays dropped', async ({ page }) => {
  await page.goto('/');
  await expect.poll(() => page.locator('#canvas').evaluate((c) => c.width)).toBe(1280);
  await holdDecodes(page, ['slow.png']);
  await page.locator('#file').setInputFiles({ name: 'slow.png', mimeType: 'image/png', buffer: await makeGradientPng(page, 200, 100) });
  await expect(page.locator('#download')).toBeDisabled();
  await page.locator('#file').setInputFiles({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('hello') });
  await expect(page.locator('#status')).toContainText("notes.txt isn't an image");
  await expect(page.locator('#download')).toBeDisabled();
  await expect(page.locator('#canvas')).toHaveAttribute('aria-label', 'No picture loaded');
  await releaseDecode(page, 'slow.png');
  await expect.poll(() => page.evaluate(() => window.__closedBitmaps)).toBe(1);
  await page.waitForTimeout(150);
  await expect(page.locator('#status')).toContainText("notes.txt isn't an image");
  await expect(page.locator('#download')).toBeDisabled();
  await expect(page.locator('#canvas')).toHaveAttribute('aria-label', 'No picture loaded');
});

test('saving after a slider drag uses the current block size, matching the preview', async ({ page }) => {
  await page.goto('/');
  const photo = await makeGradientPng(page, 480, 240);
  const points = [{ x: 0.08, y: 0.2 }, { x: 0.42, y: 0.5 }, { x: 0.71, y: 0.83 }, { x: 0.95, y: 0.35 }];
  await page.locator('#file').setInputFiles({ name: 'gradient.png', mimeType: 'image/png', buffer: photo });
  await expect(page.locator('#status')).toHaveText('Pixelating gradient.png');

  const saveAndSample = async () => {
    const [download] = await Promise.all([page.waitForEvent('download'), page.locator('#download').click()]);
    const bytes = await readFile(await download.path());
    return { bytes, samples: await pngSamples(page, bytes, points) };
  };

  await page.locator('#block-size').fill('120');
  await expect(page.locator('#block-size-value')).toHaveText('120px');
  const bigBlocks = await saveAndSample();
  expect(pngSize(bigBlocks.bytes)).toEqual({ width: 480, height: 240 });
  // The saved picture is the preview: same colors at the same relative points.
  const previewBig = await canvasSamples(page, points);
  bigBlocks.samples.forEach((sample, i) => sample.forEach((value, channel) => {
    expect(Math.abs(value - previewBig[i][channel]), `block 120 point ${i} channel ${channel}`).toBeLessThanOrEqual(2);
  }));

  await page.locator('#block-size').fill('12');
  await expect(page.locator('#block-size-value')).toHaveText('12px');
  const smallBlocks = await saveAndSample();
  expect(pngSize(smallBlocks.bytes)).toEqual({ width: 480, height: 240 });
  const previewSmall = await canvasSamples(page, points);
  smallBlocks.samples.forEach((sample, i) => sample.forEach((value, channel) => {
    expect(Math.abs(value - previewSmall[i][channel]), `block 12 point ${i} channel ${channel}`).toBeLessThanOrEqual(2);
  }));

  // The two block sizes really do give different pixels at these points.
  expect(smallBlocks.samples).not.toEqual(bigBlocks.samples);
});

test('saving right after a slider drag, without waiting, still uses the dragged size', async ({ page }) => {
  await page.goto('/');
  await page.locator('#file').setInputFiles({ name: 'gradient.png', mimeType: 'image/png', buffer: await makeGradientPng(page, 480, 240) });
  await expect(page.locator('#status')).toHaveText('Pixelating gradient.png');

  // Dispatch the input event and click in one go, so no rendering delay separates them.
  const points = [{ x: 0.3, y: 0.4 }];
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.evaluate(() => {
      const input = document.getElementById('block-size');
      input.value = '97';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      document.getElementById('download').click();
    }),
  ]);
  const bytes = await readFile(await download.path());
  const saved = await pngSamples(page, bytes, points);
  const preview = await canvasSamples(page, points);
  saved.forEach((sample, i) => sample.forEach((value, channel) => {
    expect(Math.abs(value - preview[i][channel]), `point ${i} channel ${channel}`).toBeLessThanOrEqual(2);
  }));
  await expect(page.locator('#block-size-value')).toHaveText('97px');
});

test('a 3000px photo saves at its full 3000px size', async ({ page }) => {
  await page.goto('/');
  const photo = await makePng(page, 3000, 2000);
  await page.locator('#file').setInputFiles({ name: 'wide.png', mimeType: 'image/png', buffer: photo });
  await expect(page.locator('#status')).toHaveText('Pixelating wide.png');
  const [download] = await Promise.all([page.waitForEvent('download'), page.locator('#download').click()]);
  expect(pngSize(await readFile(await download.path()))).toEqual({ width: 3000, height: 2000 });
  await expect(page.locator('#status')).toContainText('3000×2000');
});

test('a bad file after a good one clears the picture and disables Save', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('#download')).toBeEnabled();
  await page.locator('#file').setInputFiles({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('hello') });
  await expect(page.locator('#status')).toContainText("notes.txt isn't an image");
  await expect(page.locator('#download')).toBeDisabled();
  await expect(page.locator('#canvas')).toHaveAttribute('aria-label', 'No picture loaded');
  const blank = await page.locator('#canvas').evaluate((c) => {
    const data = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
    return data.every((value) => value === 0);
  });
  expect(blank).toBe(true);
  // A good file afterwards turns Save back on.
  await page.locator('#file').setInputFiles({ name: 'my cat.jpg', mimeType: 'image/jpeg', buffer: await readFile(fixture) });
  await expect(page.locator('#download')).toBeEnabled();
});

test('picking and saving a photo trips no Content Security Policy rule', async ({ page }) => {
  // Don't take screenshots in this test: Playwright's screenshot code injects an inline
  // stylesheet that the CSP rightly blocks, which isn't something visitors hit.
  await page.addInitScript(() => {
    window.cspViolations = [];
    document.addEventListener('securitypolicyviolation', (event) => {
      window.cspViolations.push(`${event.violatedDirective} ${event.blockedURI}`);
    });
  });
  const errors = watchForErrors(page);
  await page.goto('/');
  await page.locator('#file').setInputFiles({ name: 'my cat.jpg', mimeType: 'image/jpeg', buffer: await readFile(fixture) });
  await expect(page.locator('#status')).toHaveText('Pixelating my cat.jpg');
  await Promise.all([page.waitForEvent('download'), page.locator('#download').click()]);
  expect(await page.evaluate(() => window.cspViolations)).toEqual([]);
  expect(errors).toEqual([]);
});

test('share links open safely in a new tab and copy link works', async ({ page, context, browserName }) => {
  await page.goto('/');
  const links = page.locator('.share a');
  await expect(links).toHaveText(['Bluesky', 'Threads', 'LinkedIn', 'Reddit', 'Hacker News', 'X']);
  for (const link of await links.all()) {
    await expect(link).toHaveAttribute('rel', 'noopener noreferrer');
    await expect(link).toHaveAttribute('href', /pixelate\.joekarlsson\.com/);
    const box = await link.boundingBox();
    expect(box.height).toBeGreaterThanOrEqual(24);
    expect(box.width).toBeGreaterThanOrEqual(24);
  }
  test.skip(browserName !== 'chromium', 'clipboard permission can only be granted in Chromium');
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.locator('#copy-link').click();
  await expect(page.locator('#share-status')).toHaveText('Link copied.');
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('https://pixelate.joekarlsson.com/');
});
