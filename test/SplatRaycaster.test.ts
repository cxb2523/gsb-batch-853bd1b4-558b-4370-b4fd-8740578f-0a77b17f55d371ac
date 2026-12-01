import { describe, it, expect, vi } from 'vitest';
import { SplatRaycaster } from '../src/raycast/SplatRaycaster';

describe('SplatRaycaster', () => {
  const raycaster = new SplatRaycaster();
  const boxMin: [number, number, number] = [-1, -1, -1];
  const boxMax: [number, number, number] = [1, 1, 1];

  it('intersects ray directed straight through box center', () => {
    const ray = {
      origin: new Float32Array([0, 0, -5]),
      direction: new Float32Array([0, 0, 1])
    };
    const t = raycaster.intersectBox(ray, boxMin, boxMax);
    expect(t).toBeCloseTo(4.0);
  });

  it('correctly detects parallel ray completely outside box', () => {
    const ray = {
      origin: new Float32Array([5, 0, -5]),
      direction: new Float32Array([0, 0, 1]) // x=5 is outside [-1, 1]
    };
    const t = raycaster.intersectBox(ray, boxMin, boxMax);
    expect(t).toBeNull();
  });

  it('handles ray originating inside bounding box', () => {
    const ray = {
      origin: new Float32Array([0, 0, 0]),
      direction: new Float32Array([0, 1, 0])
    };
    const t = raycaster.intersectBox(ray, boxMin, boxMax);
    expect(t).toBeCloseTo(1.0);
  });

  it('returns null when ray points away from bounding box', () => {
    const ray = {
      origin: new Float32Array([0, 0, -5]),
      direction: new Float32Array([0, 0, -1]) // pointing opposite direction
    };
    const t = raycaster.intersectBox(ray, boxMin, boxMax);
    expect(t).toBeNull();
  });

  it('handles negative ray direction coordinates', () => {
    const ray = {
      origin: new Float32Array([5, 0, 0]),
      direction: new Float32Array([-1, 0, 0])
    };
    const t = raycaster.intersectBox(ray, boxMin, boxMax);
    expect(t).toBeCloseTo(4.0);
  });
});

describe('SplatRaycaster sorted-to-original index mapping', () => {
  // Sorted traversal order positions; nearest splat sits at sorted position 0.
  const sortedPositions = new Float32Array([
    0, 0, 0,     // sorted position 0
    10, 10, 10,  // sorted position 1
    20, 20, 20   // sorted position 2
  ]);
  const ray = {
    origin: new Float32Array([0, 0, -5]),
    direction: new Float32Array([0, 0, 1])
  };

  it('translates the hit sorted position to the original splat index', async () => {
    const local = new SplatRaycaster();
    // Sorted position k holds original splat (2, 0, 1).
    local.setIndexMapping(new Uint32Array([2, 0, 1]));

    const hit = await local.intersectRay(ray, sortedPositions);
    expect(hit).not.toBeNull();
    expect(hit?.splatIndex).toBe(2); // sorted pos 0 -> original index 2
    expect(hit?.distance).toBeCloseTo(4.5);
  });

  it('accepts an explicit per-call mapping that overrides the instance one', async () => {
    const local = new SplatRaycaster();
    local.setIndexMapping(new Uint32Array([9, 9, 9]));

    const hit = await local.intersectRay(ray, sortedPositions, new Uint32Array([5, 6, 7]));
    expect(hit?.splatIndex).toBe(5);
  });

  it('falls back to traversal position when no mapping is installed', async () => {
    const local = new SplatRaycaster();
    const hit = await local.intersectRay(ray, sortedPositions);
    expect(hit?.splatIndex).toBe(0);
  });

  it('falls back to position when the mapping is shorter than the hit position', async () => {
    const local = new SplatRaycaster();
    local.setIndexMapping(new Uint32Array([42])); // only covers position 0 anyway
    const hit = await local.intersectRay(ray, sortedPositions);
    expect(hit?.splatIndex).toBe(42);

    local.setIndexMapping(new Uint32Array(0));
    const unmapped = await local.intersectRay(ray, sortedPositions);
    expect(unmapped?.splatIndex).toBe(0);
  });

  it('destroy() drops the index mapping and held buffer references', () => {
    const bvhBuffer = { destroy: vi.fn() };
    const local = new SplatRaycaster({ dummy: 'device' }, bvhBuffer);
    local.setIndexMapping(new Uint32Array([2, 0, 1]));

    local.destroy();

    expect(bvhBuffer.destroy).toHaveBeenCalledTimes(1);
    expect((local as any).sortedToOriginal).toBeNull();
    expect((local as any).bvhBuffer).toBeUndefined();
    expect((local as any).device).toBeUndefined();
  });
});
