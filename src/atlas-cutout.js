// Which parts of the town need the atlas cutout (alphaTest). A part whose texture area has no
// see-through texel never discards a pixel, so it can be drawn as a plain solid: the GPU then keeps
// its early depth test (hidden pixels are skipped before shading) and its shadows don't read the
// atlas. Pines, fences and flowers keep the cutout. No three.js here, so the tests import it.

// The texels a mesh can show, from its UVs: [x0, x1] × [y0, y1], inclusive, in image pixels.
// The atlas is drawn with NearestFilter and flipY, so a UV (u, v) shows the texel
// (floor(u · width), floor((1 − v) · height)), clamped to the image like ClampToEdgeWrapping.
// A shared edge sits exactly on a texel border, so the far edge is pulled in by a hair.
export function uvTexelBox(uvs, width, height) {
  let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
  for (let i = 0; i < uvs.length; i += 2) {
    const u = uvs[i], v = uvs[i + 1];
    if (!Number.isFinite(u) || !Number.isFinite(v)) return null;
    if (u < u0) u0 = u;
    if (u > u1) u1 = u;
    if (v < v0) v0 = v;
    if (v > v1) v1 = v;
  }
  if (u0 > u1) return null;
  const EDGE = 1e-4; // in texels
  const clampX = (x) => Math.min(width - 1, Math.max(0, x));
  const clampY = (y) => Math.min(height - 1, Math.max(0, y));
  return {
    x0: clampX(Math.floor(u0 * width + EDGE)),
    x1: clampX(Math.floor(u1 * width - EDGE)),
    y0: clampY(Math.floor((1 - v1) * height + EDGE)),
    y1: clampY(Math.floor((1 - v0) * height - EDGE)),
  };
}

// true when any texel the UVs can reach is below the cutout (alpha < cutoff · 255), or when it
// can't be told (no UVs, no atlas): keeping the cutout is always safe, it is what is drawn today.
// alpha: one byte per texel, row by row from the top of the image.
export function needsCutout(uvs, alpha, width, height, cutoff = 0.5) {
  if (!uvs || !uvs.length || !alpha || alpha.length < width * height) return true;
  const box = uvTexelBox(uvs, width, height);
  // no box, or an empty one (UVs on a single texel border: the pull-in crosses over): can't tell
  if (!box || box.x0 > box.x1 || box.y0 > box.y1) return true;
  const min = cutoff * 255;
  for (let y = box.y0; y <= box.y1; y++)
    for (let x = box.x0, row = y * width; x <= box.x1; x++)
      if (alpha[row + x] < min) return true;
  return false;
}
