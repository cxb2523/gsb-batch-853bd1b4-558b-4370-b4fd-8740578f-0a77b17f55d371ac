import { test } from 'node:test';
import assert from 'node:assert/strict';
import { averageBlocks, blockGrid, blockSizeBucket, clampBlockSize, fitWithin, MAX_BLOCK_SIZE, MAX_SAVE_SIDE, MIN_BLOCK_SIZE, pixelatedFileName, saveSize } from '../../site/js/pixelate-math.js';

test('fitWithin leaves small images alone', () => {
  assert.deepEqual(fitWithin(1280, 853, 2000), { width: 1280, height: 853 });
});

test('fitWithin scales the longest side down to the limit', () => {
  assert.deepEqual(fitWithin(4000, 3000, 2000), { width: 2000, height: 1500 });
  assert.deepEqual(fitWithin(3000, 6000, 2000), { width: 1000, height: 2000 });
});

test('fitWithin keeps a sliver at least one pixel wide', () => {
  assert.deepEqual(fitWithin(10000, 1, 2000), { width: 2000, height: 1 });
});

test('fitWithin rejects empty images', () => {
  assert.throws(() => fitWithin(0, 100), RangeError);
});

test('blockGrid counts blocks across and down', () => {
  assert.deepEqual(blockGrid(1280, 853, 24), { columns: 53, rows: 36 });
});

test('blockGrid at block size 1 keeps every pixel', () => {
  assert.deepEqual(blockGrid(1280, 853, 1), { columns: 1280, rows: 853 });
});

test('blockGrid never drops below one block', () => {
  assert.deepEqual(blockGrid(40, 30, 120), { columns: 1, rows: 1 });
});

test('blockGrid rejects block sizes under one', () => {
  assert.throws(() => blockGrid(100, 100, 0), RangeError);
  assert.throws(() => blockGrid(100, 100, Number.NaN), RangeError);
});

test('clampBlockSize holds block sizes to the slider range', () => {
  assert.equal(MIN_BLOCK_SIZE, 1);
  assert.equal(MAX_BLOCK_SIZE, 120);
  assert.equal(clampBlockSize(0), 1);
  assert.equal(clampBlockSize(-40), 1);
  assert.equal(clampBlockSize(1), 1);
  assert.equal(clampBlockSize(120), 120);
  assert.equal(clampBlockSize(121), 120);
  assert.equal(clampBlockSize(9999), 120);
});

test('clampBlockSize reads the slider string and falls back to one', () => {
  assert.equal(clampBlockSize('24'), 24);
  assert.equal(clampBlockSize('120'), 120);
  assert.equal(clampBlockSize(''), 1);
  assert.equal(clampBlockSize('nope'), 1);
  assert.equal(clampBlockSize(Number.NaN), 1);
});

test('the slider range gives a grid of one block to every pixel', () => {
  // Smallest block: one block per pixel of the working canvas.
  assert.deepEqual(blockGrid(1280, 853, clampBlockSize(MIN_BLOCK_SIZE)), { columns: 1280, rows: 853 });
  // Largest block: a single flat block at the top of the range.
  assert.deepEqual(blockGrid(1280, 853, clampBlockSize(MAX_BLOCK_SIZE)), { columns: 11, rows: 7 });
  // Anything past the range is clamped, not passed through as an empty grid.
  assert.deepEqual(blockGrid(1280, 853, clampBlockSize(5000)), blockGrid(1280, 853, 120));
});

test('pixelatedFileName swaps the extension for -pixelated.png', () => {
  assert.equal(pixelatedFileName('holiday photo.JPG'), 'holiday photo-pixelated.png');
  assert.equal(pixelatedFileName('archive.tar.gz'), 'archive.tar-pixelated.png');
  assert.equal(pixelatedFileName('noext'), 'noext-pixelated.png');
  assert.equal(pixelatedFileName(''), 'image-pixelated.png');
});

test('averageBlocks averages each block on its own', () => {
  // 2x2 image: red, blue / red, blue -> 2 columns, 1 row
  const pixels = new Uint8ClampedArray([255,0,0,255, 0,0,255,255, 255,0,0,255, 0,0,255,255]);
  assert.deepEqual([...averageBlocks(pixels, 2, 2, 2, 1)], [255,0,0,255, 0,0,255,255]);
  assert.deepEqual([...averageBlocks(pixels, 2, 2, 1, 1)], [128,0,128,255]);
});

test('averageBlocks keeps uneven edge blocks the same color as the image', () => {
  const white = new Uint8ClampedArray(5 * 3 * 4).fill(255);
  assert.ok(averageBlocks(white, 5, 3, 2, 2).every((value) => value === 255));
});

test('averageBlocks rejects a buffer of the wrong size', () => {
  assert.throws(() => averageBlocks(new Uint8ClampedArray(4), 2, 2, 1, 1), RangeError);
});

test('saveSize keeps a 3000px photo at full size', () => {
  assert.deepEqual(saveSize(3000, 2000), { width: 3000, height: 2000, capped: false });
});

test('saveSize caps the longest side', () => {
  assert.deepEqual(saveSize(16000, 2000, 8000, Infinity), { width: 8000, height: 1000, capped: true });
});

test('saveSize caps the area for iOS canvases', () => {
  const { width, height, capped } = saveSize(8000, 6000);
  assert.ok(capped);
  assert.ok(width * height <= 16_777_216, `${width}x${height}`);
  assert.ok(Math.abs(width / height - 8000 / 6000) < 0.01);
});

test('saveSize at the side limit stays capped or not exactly on the boundary', () => {
  // Exactly at the longest-side limit: saved as-is, not marked capped.
  assert.deepEqual(saveSize(MAX_SAVE_SIDE, 4000, MAX_SAVE_SIDE, Infinity), { width: 8000, height: 4000, capped: false });
  // One pixel over: scaled down and marked capped.
  assert.deepEqual(saveSize(MAX_SAVE_SIDE + 1, 4000, MAX_SAVE_SIDE, Infinity), { width: 8000, height: 4000, capped: true });
});

test('saveSize never returns a zero side for a sliver photo', () => {
  const size = saveSize(20000, 1);
  assert.deepEqual(size, { width: 8000, height: 1, capped: true });
  const area = saveSize(20000, 20000);
  assert.ok(area.width >= 1 && area.height >= 1, `${area.width}x${area.height}`);
  assert.ok(area.width * area.height <= 16_777_216);
});

test('blockSizeBucket groups block sizes at their edges', () => {
  assert.deepEqual([1, 9, 10, 24, 25, 49, 50, 120].map(blockSizeBucket), ['1-9', '1-9', '10-24', '10-24', '25-49', '25-49', '50+', '50+']);
});
