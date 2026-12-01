import { averageBlocks, blockGrid, blockSizeBucket, clampBlockSize, fitWithin, pixelatedFileName, saveSize } from './pixelate-math.js?v=5';

const canvas = document.getElementById('canvas');
const context = canvas.getContext('2d');
const fileInput = document.getElementById('file');
const blockSizeInput = document.getElementById('block-size');
const blockSizeOutput = document.getElementById('block-size-value');
const downloadButton = document.getElementById('download');
const status = document.getElementById('status');

// The source picture, already scaled to the working size, drawn smooth.
const source = document.createElement('canvas');
const sourceContext = source.getContext('2d', { willReadFrequently: true });
let sourcePixels = null;

// The small grid of blocks, one pixel per block, stretched back up without smoothing.
// Preview and Save PNG both draw from this one canvas, and it is rebuilt as soon as the
// block size changes, so a download never uses a grid left over from an earlier render.
const grid = document.createElement('canvas');
const gridContext = grid.getContext('2d');
// The block size grid was built for, so Save can tell if the slider moved since.
let renderedBlockSize = 0;

let fileName = 'lil-bub.jpg';
// The original picture's size, so Save PNG can write it at full resolution.
let originalWidth = 0;
let originalHeight = 0;

// Every pick or clear bumps this. A load whose number is not the newest must not touch the
// canvas, file name, original size or status; it only releases its decoded bitmap.
let loadId = 0;
// The id of the load still decoding, or null. Save stays off until it settles.
let pendingLoadId = null;

function updateDownloadButton() {
  downloadButton.disabled = !sourcePixels || pendingLoadId !== null;
}

function render() {
  const blockSize = clampBlockSize(blockSizeInput.value);
  blockSizeInput.value = String(blockSize);
  blockSizeOutput.value = `${blockSize}px`;
  if (!sourcePixels) return;
  const { columns, rows } = blockGrid(source.width, source.height, blockSize);
  const blocks = averageBlocks(sourcePixels, source.width, source.height, columns, rows);
  grid.width = columns;
  grid.height = rows;
  gridContext.putImageData(new ImageData(blocks, columns, rows), 0, 0);
  // Only claim the new size once the grid it describes is fully written.
  renderedBlockSize = blockSize;
  canvas.width = source.width;
  canvas.height = source.height;
  context.imageSmoothingEnabled = false;
  context.drawImage(grid, 0, 0, columns, rows, 0, 0, canvas.width, canvas.height);
}

function useImage(image, name) {
  const { width, height } = fitWithin(image.width, image.height);
  source.width = width;
  source.height = height;
  sourceContext.drawImage(image, 0, 0, width, height);
  sourcePixels = sourceContext.getImageData(0, 0, width, height).data;
  originalWidth = image.width;
  originalHeight = image.height;
  fileName = name;
  canvas.setAttribute('aria-label', `${name}, pixelated`);
  render();
  updateDownloadButton();
}

// After a file that can't be used: drop the old picture so Save can't write it by mistake.
function clearImage(message) {
  pendingLoadId = null;
  sourcePixels = null;
  renderedBlockSize = 0;
  context.clearRect(0, 0, canvas.width, canvas.height);
  canvas.setAttribute('aria-label', 'No picture loaded');
  updateDownloadButton();
  status.textContent = message;
}

async function loadFile(file) {
  const requestId = ++loadId;
  if (!file.type.startsWith('image/')) {
    clearImage(`${file.name} isn't an image. Pick a JPEG, PNG, WebP or GIF.`);
    return;
  }
  pendingLoadId = requestId;
  updateDownloadButton();
  try {
    // Decodes the file as an image only; nothing in it is ever run or uploaded.
    const image = await createImageBitmap(file);
    if (requestId !== loadId) {
      // A newer pick (or a clear) came in while this one decoded. Drop it.
      image.close();
      return;
    }
    useImage(image, file.name);
    image.close();
    pendingLoadId = null;
    updateDownloadButton();
    status.textContent = `Pixelating ${file.name}`;
    window.plausible?.('Photo Loaded');
  } catch (error) {
    if (requestId !== loadId) return;
    clearImage(`Couldn't open ${file.name} as an image (${error.message}).`);
  }
}

fileInput.addEventListener('change', () => {
  const [file] = fileInput.files;
  if (file) loadFile(file);
});

blockSizeInput.addEventListener('input', render);

// Saves at the original photo's size: the block grid is stretched up without smoothing,
// so the blocks look the same as on screen, just with more pixels each.
downloadButton.addEventListener('click', () => {
  if (!sourcePixels) return;
  // If the slider was changed without an input event, catch the grid up first.
  if (renderedBlockSize !== clampBlockSize(blockSizeInput.value)) render();
  const { width, height, capped } = saveSize(originalWidth, originalHeight);
  const output = document.createElement('canvas');
  output.width = width;
  output.height = height;
  const outputContext = output.getContext('2d');
  outputContext.imageSmoothingEnabled = false;
  outputContext.drawImage(grid, 0, 0, grid.width, grid.height, 0, 0, width, height);
  output.toBlob((blob) => {
    if (!blob) {
      status.textContent = 'Saving failed: the browser could not encode the image.';
      return;
    }
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = pixelatedFileName(fileName);
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    status.textContent = capped
      ? `Saved at ${width}×${height}, the largest size this page saves (your photo is ${originalWidth}×${originalHeight}).`
      : `Saved ${link.download} at ${width}×${height}.`;
    window.plausible?.('Download', { props: { block_size: blockSizeBucket(renderedBlockSize) } });
  }, 'image/png');
});

const demo = new Image();
// The example picture only fills the page if no pick has superseded it.
const demoLoadId = loadId;
demo.addEventListener('load', () => {
  if (loadId === demoLoadId) useImage(demo, 'lil-bub.jpg');
});
demo.addEventListener('error', () => {
  if (loadId === demoLoadId) status.textContent = 'The example picture failed to load. Choose your own photo above.';
});
demo.src = 'img/lil-bub.jpg';

// Copy link, for the share row in the footer.
const copyLinkButton = document.getElementById('copy-link');
const shareStatus = document.getElementById('share-status');
copyLinkButton.addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText('https://pixelate.joekarlsson.com/');
    shareStatus.textContent = 'Link copied.';
    window.plausible?.('Share', { props: { method: 'copy' } });
  } catch (error) {
    shareStatus.textContent = `Couldn't copy the link (${error.message}). It's https://pixelate.joekarlsson.com/`;
  }
});
