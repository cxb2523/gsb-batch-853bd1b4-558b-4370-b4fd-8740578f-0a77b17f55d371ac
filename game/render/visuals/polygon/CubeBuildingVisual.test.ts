/**
 * Lifecycle + footprint-rebuild tests for CubeBuildingVisual, run against the
 * REAL Pixi classes (the node environment can instantiate Container/Graphics/
 * GraphicsContext headlessly — only the WebGL renderer needs a canvas).
 *
 * The pure geometry/massing math has its own coverage; this file pins the render
 * glue that the coverage gate deliberately excludes:
 *
 *  1. A footprint / structureRect change (merge, structure-grow, rebuild) must
 *     rebuild BOTH the faces and the drop shadow from the new extent — the
 *     GraphicsContext cache is keyed on the structure rect, not just the lot, so
 *     an in-place grow can never reuse a stale outline.
 *  2. The shadow offset follows the building's own massing height (taller massing
 *     → longer shadow, never below the min length).
 *  3. Same building id → identical cached context across repeated renders
 *     (determinism); different ids of identical stats may differ via their seed.
 *  4. Releasing a building (unmount) or dropping it to level 0 removes every
 *     display object — faces AND the sibling shadow — from the parent.
 */

import { describe, it, expect, beforeEach } from 'vitest';
import { Container, Graphics, GraphicsContext } from 'pixi.js';
import { CubeBuildingVisual, SHADOW_Z_OFFSET } from './CubeBuildingVisual';
import { SHADOW_MIN_LENGTH, cubeShadowPolygon } from './cubeDropShadow';
import { shadowOffsetScreen } from '../lighting';
import { buildMassingPlan, massingSeed } from './buildingMassing';
import { cubeBodyHeightPx } from './cubeLift';
import { massingBoxFaces } from './massingGeometry';
import type { BuildingVisualInput } from '../TileVisual';

type Caches = {
  facesCache: Map<string, GraphicsContext>;
  shadowCache: Map<string, GraphicsContext>;
};

function asCaches(visual: CubeBuildingVisual): Caches {
  return visual as unknown as Caches;
}

function rectCells(x: number, y: number, w: number, h: number): { x: number; y: number }[] {
  const cells: { x: number; y: number }[] = [];
  for (let yy = y; yy < y + h; yy++) {
    for (let xx = x; xx < x + w; xx++) cells.push({ x: xx, y: yy });
  }
  return cells;
}

function input(overrides: Partial<BuildingVisualInput> = {}): BuildingVisualInput {
  return {
    buildingId: 1,
    type: 'residential',
    anchor: { x: 0, y: 0 },
    footprint: [{ x: 0, y: 0 }],
    level: 1,
    density: 0,
    frontage: 'S',
    structureRect: { x: 0, y: 0, w: 1, h: 1 },
    abandoned: false,
    ...overrides,
  };
}

/** Bounding box of everything drawn into a GraphicsContext, in anchor-local px. */
function contextBounds(ctx: GraphicsContext): {
  minX: number; minY: number; maxX: number; maxY: number;
} {
  const b = (ctx as unknown as {
    bounds: { minX: number; minY: number; maxX: number; maxY: number };
  }).bounds;
  return { minX: b.minX, minY: b.minY, maxX: b.maxX, maxY: b.maxY };
}

function planFor(inp: BuildingVisualInput) {
  return buildMassingPlan({
    type: inp.type,
    level: inp.level,
    density: inp.density,
    w: inp.structureRect.w,
    h: inp.structureRect.h,
    bodyHeightPx: cubeBodyHeightPx(inp.level, inp.density, inp.type),
    seed: massingSeed(inp.buildingId),
  });
}

/**
 * Expected shadow length for one massing box, mirroring cubeShadowPolygon's
 * height-derived offset (with the SHADOW_MIN_LENGTH floor).
 */
function expectedShadowLength(topHeightPx: number): number {
  const z = topHeightPx / 12; // ELEVATION_HEIGHT = 12 screen px per world-z
  const unit = shadowOffsetScreen(1);
  const unitLen = Math.hypot(unit.dx, unit.dy);
  return Math.max(SHADOW_MIN_LENGTH, unitLen * z);
}

describe('CubeBuildingVisual — mount/unmount lifecycle (shadow sibling cleanup)', () => {
  let visual: CubeBuildingVisual;
  let parent: Container;

  beforeEach(() => {
    visual = new CubeBuildingVisual();
    parent = new Container();
  });

  it('level > 0 mounts faces + shadow (two children); unmount leaves the parent empty', () => {
    const wrapper = visual.mount(input({ level: 2 }), parent);
    expect(parent.children.length).toBe(2);

    visual.unmount(wrapper);
    expect(parent.children.length).toBe(0);
    // Both children were destroyed, not just detached.
    expect(wrapper.destroyed).toBe(true);
  });

  it('level 0 mounts only the faces placeholder (no shadow); unmount removes it', () => {
    const wrapper = visual.mount(input({ level: 0 }), parent);
    expect(parent.children.length).toBe(1);

    visual.unmount(wrapper);
    expect(parent.children.length).toBe(0);
  });

  it('level -> 0 releases the shadow Graphics so no orphan shadow remains in the parent', () => {
    const wrapper = visual.mount(input({ level: 3 }), parent);
    expect(parent.children.length).toBe(2);

    visual.update(input({ level: 3 }), wrapper);
    expect(parent.children.length).toBe(2);

    // Building effectively disappears (e.g. downgrade): its shadow must be freed.
    visual.update(input({ level: 0 }), wrapper);
    expect(parent.children.length).toBe(1);
    expect(parent.children.every((c) => !c.destroyed)).toBe(true);

    // Growing back recreates a fresh shadow.
    visual.update(input({ level: 3 }), wrapper);
    expect(parent.children.length).toBe(2);

    visual.unmount(wrapper);
    expect(parent.children.length).toBe(0);
    visual.dispose();
  });

  it('repeated level 0 -> N -> 0 cycles never accumulate shadow objects', () => {
    const wrapper = visual.mount(input({ level: 3 }), parent);
    for (let i = 0; i < 4; i++) {
      visual.update(input({ level: 0 }), wrapper);
      expect(parent.children.length).toBe(1);
      visual.update(input({ level: 3 }), wrapper);
      expect(parent.children.length).toBe(2);
    }
    visual.unmount(wrapper);
    expect(parent.children.length).toBe(0);
    visual.dispose();
  });
});

describe('CubeBuildingVisual — footprint / structureRect rebuilds', () => {
  let visual: CubeBuildingVisual;
  let parent: Container;

  beforeEach(() => {
    visual = new CubeBuildingVisual();
    parent = new Container();
  });

  it('1x1 lot: faces and shadow contexts exist and are keyed on the structure rect', () => {
    const wrapper = visual.mount(
      input({ level: 3, density: 1, type: 'commercial' }),
      parent,
    );
    const caches = asCaches(visual);
    expect(caches.facesCache.size).toBe(1);
    expect(caches.shadowCache.size).toBe(1);
    const key = [...caches.facesCache.keys()][0];
    expect(key).toContain('r0,0,1,1');
    visual.unmount(wrapper);
    visual.dispose();
  });

  it('4x2 lot produces distinct faces + shadow contexts whose bounds span the larger extent', () => {
    const small = input({
      buildingId: 2,
      type: 'commercial',
      level: 5,
      density: 2,
      footprint: rectCells(0, 0, 1, 1),
      anchor: { x: 0, y: 0 },
      structureRect: { x: 0, y: 0, w: 1, h: 1 },
    });
    const big = input({
      buildingId: 2,
      type: 'commercial',
      level: 5,
      density: 2,
      footprint: rectCells(0, 0, 4, 2),
      anchor: { x: 0, y: 0 },
      structureRect: { x: 0, y: 0, w: 4, h: 2 },
    });

    const wSmall = visual.mount(small, parent);
    const caches = asCaches(visual);
    const smallFaceKey = [...caches.facesCache.keys()][0];
    const smallFaceBounds = contextBounds(caches.facesCache.get(smallFaceKey)!);

    // Merge into a 4x2 lot — same building identity, new extent.
    visual.update(big, wSmall);
    const keys = [...caches.facesCache.keys()];
    expect(keys).toHaveLength(2);
    const bigKey = keys.find((k) => k !== smallFaceKey)!;
    expect(bigKey).toContain('r0,0,4,2');
    const bigFaceBounds = contextBounds(caches.facesCache.get(bigKey)!);

    // The rebuilt outline covers a strictly wider ground footprint than the 1x1.
    const span = (b: typeof bigFaceBounds) => b.maxX - b.minX;
    expect(span(bigFaceBounds)).toBeGreaterThan(span(smallFaceBounds));

    // Shadow cache likewise rebuilt for the 4x2 structure.
    const shadowKeys = [...caches.shadowCache.keys()];
    expect(shadowKeys.some((k) => k.includes('r0,0,4,2'))).toBe(true);

    visual.unmount(wSmall);
    visual.dispose();
  });

  it('in-place structure-grow (same id, unchanged lot) rebuilds instead of reusing the stale context', () => {
    // A fixed 1x2 lot with a W frontage: structure grows 1x1 -> 1x2 without the
    // lot footprint, anchor, or id changing — the exact World.tick structure-grow.
    const lot = rectCells(0, 0, 1, 2);
    const before = input({
      buildingId: 7,
      type: 'commercial',
      anchor: { x: 0, y: 0 },
      footprint: lot,
      level: 3,
      density: 1,
      frontage: 'W',
      structureRect: { x: 0, y: 0, w: 1, h: 1 },
    });
    const after = input({
      ...before,
      structureRect: { x: 0, y: 0, w: 1, h: 2 },
    });

    const wrapper = visual.mount(before, parent) as Container;
    const facesGfx = wrapper.children[0] as Graphics;
    const caches = asCaches(visual);
    const beforeKey = [...caches.facesCache.keys()][0];
    const beforeCtx = facesGfx.context;
    const beforeBounds = contextBounds(caches.facesCache.get(beforeKey)!);

    visual.update(after, wrapper);

    const afterKey = [...caches.facesCache.keys()].find((k) => k !== beforeKey)!;
    expect(afterKey).toContain('r0,0,1,2');
    // The live Graphics now points at the rebuilt context, not the old one.
    expect(facesGfx.context).not.toBe(beforeCtx);
    const afterBounds = contextBounds(caches.facesCache.get(afterKey)!);
    expect(JSON.stringify(afterBounds)).not.toBe(JSON.stringify(beforeBounds));

    visual.unmount(wrapper);
    visual.dispose();
  });

  it('two buildings with identical lot shape but different structure sizes never share a context', () => {
    const lotA = rectCells(0, 0, 1, 2);
    const lotB = rectCells(9, 0, 1, 2);
    const a = input({
      buildingId: 5,
      anchor: { x: 0, y: 0 },
      footprint: lotA,
      level: 3,
      density: 1,
      frontage: 'W',
      structureRect: { x: 0, y: 0, w: 1, h: 1 },
    });
    const b = input({
      buildingId: 5, // same seed as a — only the structure size differs
      anchor: { x: 9, y: 0 },
      footprint: lotB,
      level: 3,
      density: 1,
      frontage: 'W',
      structureRect: { x: 9, y: 0, w: 1, h: 2 },
    });

    const wA = visual.mount(a, parent);
    const wB = visual.mount(b, parent);
    const caches = asCaches(visual);
    const keys = [...caches.facesCache.keys()];
    expect(keys).toHaveLength(2);
    const bounds = keys.map((k) => contextBounds(caches.facesCache.get(k)!));
    expect(JSON.stringify(bounds[0])).not.toBe(JSON.stringify(bounds[1]));

    visual.unmount(wA);
    visual.unmount(wB);
    visual.dispose();
  });
});

describe('CubeBuildingVisual — determinism across re-renders', () => {
  it('the same building id reuses one cached faces context across repeated mounts', () => {
    const visual = new CubeBuildingVisual();
    const parent = new Container();
    const caches = asCaches(visual);

    const w1 = visual.mount(input({ buildingId: 11, level: 4, density: 1, type: 'commercial' }), parent);
    const key1 = [...caches.facesCache.keys()];
    visual.unmount(w1);

    const w2 = visual.mount(input({ buildingId: 11, level: 4, density: 1, type: 'commercial' }), parent);
    const key2 = [...caches.facesCache.keys()];
    visual.unmount(w2);

    expect(key2).toEqual(key1);
    visual.dispose();
  });

  it('repeated update() with identical input does not allocate new contexts', () => {
    const visual = new CubeBuildingVisual();
    const parent = new Container();
    const caches = asCaches(visual);
    const wrapper = visual.mount(input({ buildingId: 13, level: 3 }), parent);

    visual.update(input({ buildingId: 13, level: 3 }), wrapper);
    visual.update(input({ buildingId: 13, level: 3 }), wrapper);
    const faceCount = caches.facesCache.size;
    const shadowCount = caches.shadowCache.size;
    visual.update(input({ buildingId: 13, level: 3 }), wrapper);
    expect(caches.facesCache.size).toBe(faceCount);
    expect(caches.shadowCache.size).toBe(shadowCount);

    visual.unmount(wrapper);
    visual.dispose();
  });
});

describe('CubeBuildingVisual — shadow length tracks massing height', () => {
  /**
   * Build the ground-shadow polygon the visual casts for one massing box and
   * measure its light-direction offset length. cubeShadowPolygon moves the top
   * diamond down by `mainLift` (grounding) and then by the height-derived light
   * vector; subtract the grounding term so only the shadow cast length remains.
   */
  function shadowOffsetLengthForBox(rect: Parameters<typeof massingBoxFaces>[0], top: number): number {
    const faces = massingBoxFaces(rect, 0, top);
    const poly = cubeShadowPolygon(faces);
    const mainLift = faces.left[2].y - faces.left[1].y;
    const top0 = faces.top[0];
    // poly[0] = top0 + (dx, mainLift + dy); strip the vertical mainLift term.
    const dx = poly[0].x - top0.x;
    const dy = poly[0].y - top0.y - mainLift;
    return Math.hypot(dx, dy);
  }

  /** Largest per-box shadow cast length across the whole massing plan. */
  function shadowLengthFor(inp: BuildingVisualInput): number {
    const plan = planFor(inp);
    expect(plan.boxes.length).toBeGreaterThan(0);
    let longest = 0;
    for (const box of plan.boxes) {
      const top =
        box.baseLiftPx +
        box.wallHeightPx +
        (box.roof.kind === 'gable' ? box.roof.risePx : 0);
      longest = Math.max(longest, shadowOffsetLengthForBox(box.rect, top));
    }
    return longest;
  }

  it('a tall high-level massing casts a longer shadow than a short low-level one', () => {
    const low = input({
      buildingId: 21,
      type: 'commercial',
      level: 1,
      density: 0,
      footprint: rectCells(0, 0, 2, 2),
      structureRect: { x: 0, y: 0, w: 2, h: 2 },
    });
    const high = input({
      buildingId: 21,
      type: 'commercial',
      level: 5,
      density: 2,
      footprint: rectCells(0, 0, 2, 2),
      structureRect: { x: 0, y: 0, w: 2, h: 2 },
    });

    const lowLen = shadowLengthFor(low);
    const highLen = shadowLengthFor(high);
    expect(highLen).toBeGreaterThan(lowLen);
  });

  it('every massing-box shadow is at least the minimum visible length and tracks its own height', () => {
    const cases: BuildingVisualInput[] = [];
    for (const type of ['residential', 'commercial', 'industrial'] as const) {
      for (const level of [1, 3, 5]) {
        for (const density of [0, 1, 2] as const) {
          cases.push(
            input({
              buildingId: 31,
              type,
              level,
              density,
              footprint: rectCells(0, 0, 1, 1),
              structureRect: { x: 0, y: 0, w: 1, h: 1 },
            }),
          );
        }
      }
    }
    for (const inp of cases) {
      const plan = planFor(inp);
      for (const box of plan.boxes) {
        const top =
          box.baseLiftPx +
          box.wallHeightPx +
          (box.roof.kind === 'gable' ? box.roof.risePx : 0);
        const len = shadowOffsetLengthForBox(box.rect, top);
        expect(len).toBeGreaterThanOrEqual(SHADOW_MIN_LENGTH - 1e-9);
        // And it matches the height-derived expectation (no fixed offset).
        expect(len).toBeCloseTo(expectedShadowLength(top), 6);
      }
    }
  });

  it('mounted shadow sibling sits below every face via SHADOW_Z_OFFSET', () => {
    const visual = new CubeBuildingVisual();
    const parent = new Container();
    const wrapper = visual.mount(input({ level: 4 }), parent) as Container;
    const shadow = parent.children.find((c) => c !== wrapper)!;
    expect(shadow.zIndex).toBe(SHADOW_Z_OFFSET + wrapper.zIndex);
    expect(shadow.zIndex).toBeLessThan(wrapper.zIndex);
    visual.unmount(wrapper);
    visual.dispose();
  });
});
